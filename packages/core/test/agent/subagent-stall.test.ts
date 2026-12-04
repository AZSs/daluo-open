import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { Context } from '@daluo/cordis'

import { createSubagentTool } from '../../src/agent/tools/subagent.ts'
import type { StallLimits } from '../../src/agent/stall-watchdog.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

/**
 * 子代理的**停顿看门狗**（`spec/stall-watchdog.md`；`P0-03` 第三件的消费方）。
 *
 * 缺陷对象（本笔亲读）：前台子代理**既没有墙钟上限、也没有可用的中止信号**——
 * 卡住时父级只能一直等，用户看到一个冻结的 `⚙ subagent`。所以这里做两件事：
 * ①判死（有界次数的提示）；②到顶**真中止**（`signal` → LLM fetch / 工具全链）。
 *
 * 判据用**极小阈值**让「真定时器」跑得完，但每一步都不靠竞速：
 * 永不 resolve 的 run 只可能因为中止而返回 ⇒ 事件的**因果**是确定的，不是「等够了大概就会」。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sub-stall-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** 极紧的配额（判据要秒级跑完）。 */
const 紧: StallLimits = { noLivenessMs: 30, consecutive: 1, sessionTotal: 12, denseWindowMs: 10 }

describe('★ 子代理停顿看门狗（G5-15 之一）', () => {
  it('★ 一直没进展 ⇒ 判死 + **真中止**（signal.aborted），并如实返回 error（不谎报完成）', async () => {
    const dir = await tempDir()
    let 收到的信号: AbortSignal | undefined
    const tool = createSubagentTool({
      cwd: dir,
      stallLimits: 紧,
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ signal }) => {
        收到的信号 = signal
        // 永不 resolve——**只有被中止**才会走到 catch（所以这条判据的因果是确定的）
        await new Promise<void>((_res, reject) => {
          if (signal === undefined) return
          if (signal.aborted) {
            reject(new Error('aborted'))
            return
          }
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
        return { reply: '不该到这里', logFile: 'x', sessionId: 'x' }
      },
    })

    const r = await tool.run({ task: '卡住' })
    expect(收到的信号, '前台子代理现在有信号了（此前没有）').toBeDefined()
    expect(收到的信号!.aborted, '看门狗到顶要真中止').toBe(true)
    expect(r.kind, '被中止 ≠ 完成').toBe('error')
    const msg = r.kind === 'error' ? r.message : ''
    expect(msg).toContain('停顿')
    expect(msg).toContain('没有实质进展')
  }, 20_000)

  /**
   * ★ 阈值**按任务规模推导**（`P0-03` 第一件：静默阈值不得低于合法等待）。
   * 判据看的是**真路径**：文案里的阈值必须与推导值一致——只写个纯函数没人用等于没做。
   */
  it('★ 正在等人（询问挂起）⇒ 不判停顿；人答完才重新计时（2026-12-04 审计 `agent-loop.md`）', async () => {
    const dir = await tempDir()
    let 已结束 = false
    let 收到信号: AbortSignal | undefined
    let 答人!: () => void
    const 人答 = new Promise<void>((res) => {
      答人 = res
    })
    const tool = createSubagentTool({
      cwd: dir,
      stallLimits: 紧, // noLivenessMs 30 / consecutive 1：不抑制的话 30ms 就判死
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ signal, onAwaitingHuman }) => {
        收到信号 = signal
        // 模拟「继承了 askUser，人正在看确认条」：告诉看门狗我在等人，然后挂住
        onAwaitingHuman?.(true)
        await new Promise<void>((_res, rej) => {
          const 中止 = () => rej(new Error('aborted'))
          if (signal?.aborted === true) return 中止()
          signal?.addEventListener('abort', 中止, { once: true })
          // 人答完 = 询问返回：runner 的包装在 `finally` 里调 `false` ⇒ 解除抑制、重新计时。
          // 中止监听器**保留**，所以「解除后照旧被判死」这条也一并钉住。
          void 人答.then(() => {
            已结束 = true
            onAwaitingHuman?.(false)
          })
        })
        return { reply: '不该到中止', logFile: 'x', sessionId: 'x' }
      },
    })
    const 跑 = tool.run({ task: '要人批一下' })
    // 等人期间跑满 5 倍阈值：若抑制没接上，30ms 就判死并中止
    await new Promise((r) => setTimeout(r, 150))
    expect(收到信号!.aborted, '人在看确认条时不该被判成「卡住」').toBe(false)
    expect(已结束).toBe(false)
    答人() // 人答完 ⇒ 解除抑制 ⇒ 后面照常计时
    const r = await 跑
    expect(收到信号!.aborted, '答完之后没有进展，仍要判死（抑制不是永久豁免）').toBe(true)
    expect(r.kind).toBe('error')
  }, 20_000)

  it('★ 「在等人」的抑制有上界：超时后恢复判死（否则永不 settle 的 askUser 会让看门狗永久失效）', async () => {
    const dir = await tempDir()
    let 收到信号: AbortSignal | undefined
    const tool = createSubagentTool({
      cwd: dir,
      stallLimits: 紧, // noLivenessMs 30 / consecutive 1
      stallSuppressionMaxMs: 80, // 判据把上界压到 80ms
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ signal, onAwaitingHuman }) => {
        收到信号 = signal
        // 宿主**永不 settle**（用户关掉界面 / 通道挂死）：这就是审计点的那条形状
        onAwaitingHuman?.(true)
        await new Promise<void>((_res, rej) => {
          if (signal?.aborted === true) return rej(new Error('aborted'))
          signal?.addEventListener('abort', () => rej(new Error('aborted')), { once: true })
        })
        return { reply: '不该到这里', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '要人批一下' })
    // 改前：抑制永久生效 ⇒ 这条 run 永远不返回（也就永远不判死）
    expect(收到信号!.aborted, '超过抑制上界后必须恢复判死').toBe(true)
    expect(r.kind).toBe('error')
  }, 20_000)

  it('★ 任务越大 ⇒ 判死阈值越长（大任务不再被小阈值误杀；文案里带推导）', async () => {
    const dir = await tempDir()
    /** 极小配置：基础 40ms + 每桶 40ms（每 10 token 一桶）+ 0 重试窗 ⇒ 3 桶封顶 = 160ms。 */
    const 配置 = { baseMs: 40, slowBaseMs: 80, perBucketTokens: 10, perBucketMs: 40, maxBuckets: 3, retryWindowMs: 0, ceilingMs: 100_000, graceMs: 30_000 }
    let 收到的信号: AbortSignal | undefined
    const tool = createSubagentTool({
      cwd: dir,
      stallThresholdConfig: 配置,
      stallInnerTimeoutsMs: [],
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ signal }) => {
        收到的信号 = signal
        await new Promise<void>((_res, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
        return { reply: 'x', logFile: 'x', sessionId: 'x' }
      },
    })
    // 任务 200 字符 ⇒ 50 token ⇒ 5 桶 → 封顶 3 桶 ⇒ 40 + 120 + 0 = 160ms
    const r = await tool.run({ task: 'x'.repeat(200) })
    expect(收到的信号!.aborted).toBe(true)
    const msg = r.kind === 'error' ? r.message : ''
    expect(msg, `推导值要出现在文案里：${msg}`).toContain('160ms')
    expect(msg).toContain('规模上浮（3 桶')
  }, 20_000)

  /**
   * ★ **阶梯下限真的参与推导**（`P0-03` 第四件接线）：内层报得比公式值大 ⇒ 阈值被抬到
   * `内层 + grace`，且这件事**出现在文案里**（否则接线坏了没人知道）。
   */
  it('★ 内层超时把阈值抬起来（阶梯下限参与推导，文案带分项）', async () => {
    const dir = await tempDir()
    /** 极小配置 + grace 0：公式值 40ms，而内层 500ms ⇒ 阈值应为 500ms。 */
    const 配置 = { baseMs: 40, slowBaseMs: 80, perBucketTokens: 10, perBucketMs: 40, maxBuckets: 3, retryWindowMs: 0, ceilingMs: 100_000, graceMs: 0 }
    let 收到的信号: AbortSignal | undefined
    const tool = createSubagentTool({
      cwd: dir,
      stallThresholdConfig: 配置,
      stallInnerTimeoutsMs: [500],
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async ({ signal }) => {
        收到的信号 = signal
        await new Promise<void>((_res, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
        return { reply: 'x', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '小任务' })
    expect(收到的信号!.aborted, '阈值被抬到 500ms ⇒ 到点仍会中止').toBe(true)
    const msg = r.kind === 'error' ? r.message : ''
    expect(msg, `阶梯下限要出现在文案里：${msg}`).toContain('500ms')
    expect(msg).toContain('阶梯下限')
  }, 20_000)

  it('★ 有进展就不判死（工具调用是进展；模型增量只算活着）', async () => {
    const dir = await tempDir()
    let 被中止 = false
    const sawNotice: string[] = []
    const tool = createSubagentTool({
      cwd: dir,
      stallLimits: 紧,
      annotate: async () => {},
      subagentTools: [],
      onWatchdogNotice: (text) => sawNotice.push(text),
      runSubagent: async ({ signal, onToolCall }) => {
        signal?.addEventListener('abort', () => {
          被中止 = true
        })
        // 每 10ms 报一次进展（< 30ms 阈值）⇒ 一直不算卡住
        for (let i = 0; i < 8; i += 1) {
          onToolCall?.({ toolCallId: `c${i}`, toolName: 'read', summary: `第${i}次` })
          await new Promise((r) => setTimeout(r, 10))
        }
        return { reply: '干完了', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '有进展' })
    expect(r.kind).toBe('success')
    expect(String(r.kind === 'success' ? r.output : '')).toContain('干完了')
    expect(被中止).toBe(false)
    expect(sawNotice, '有进展就不该外发「卡住」提示').toEqual([])
  }, 20_000)

  it('跑得快 ⇒ 看门狗一次都不吭声（不打扰正常路径）', async () => {
    const dir = await tempDir()
    const sawNotice: string[] = []
    const tool = createSubagentTool({
      cwd: dir,
      stallLimits: 紧,
      annotate: async () => {},
      subagentTools: [],
      onWatchdogNotice: (text) => sawNotice.push(text),
      runSubagent: async () => ({ reply: '秒回', logFile: 'x', sessionId: 'x' }),
    })
    const r = await tool.run({ task: '快活' })
    expect(r.kind).toBe('success')
    expect(sawNotice).toEqual([])
  }, 20_000)

  /**
   * ★ 回调**组合**（`G5-15` 的接线性质）：看门狗要拿子代理的进度当「有进展」的信号，
   * 而**父级自己的实时显示不能被吞掉**——两者必须同时收到。判据走真 `AgentRunner`：
   * 子代理调一次工具，父级那个 `onToolCall` 得照样看到它。
   */
  it('★ 子代理的工具活动**同时**喂给父级回调与看门狗（组合，不是二选一）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const 父级看到的: string[] = []
    const probe: Tool = {
      name: 'probe_tool',
      readOnly: true,
      description: '测试用探针工具',
      parameters: { type: 'object', properties: {} },
      run: async () => ({ kind: 'success', output: 'ok' }),
    }
    let i = 0
    const fetchMock = vi.fn(async () => {
      i += 1
      const 响应 = i === 1
        ? { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ task: '探一下' }) } }] } }] }
        : i === 2
          ? { choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'probe_tool', arguments: '{}' } }] } }] }
          : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '收工' } }] }
      return new Response(JSON.stringify(响应), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const runner = new AgentRunner()
    await runner.run({
      prompt: '派个子代理',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      env: { cwd: dir },
      enableSubagent: true,
      tools: [probe],
      onToolCall: (e) => 父级看到的.push(e.toolName),
    })
    await decision.fiber.dispose()

    expect(父级看到的, '父级要看到子代理里的那次工具调用').toContain('probe_tool')
  }, 20_000)
})
