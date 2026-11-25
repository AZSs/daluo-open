import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { editTool } from '../../src/agent/tools/edit.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { planRevert, planRevertAnchors, revertToMessage } from '../../src/session/revert.ts'
import { compactSession } from '../../src/session/compaction.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * **回退计划的事先可查**（`G3-44`，`spec/workspace-rewind.md` 演进「事先可查」）。
 *
 * 此前用户**只能按下去才知道**能不能回 —— 越界 / 落在回合中间 / 快照缺失都是**抛错**。
 * 这一片给一份**只读**的计划（本仓的三态：`boundary` / `mid-turn` / `out-of-range`；
 * 上游的 `covered_by_compact` 在本仓**不可达**：真相 append-only、压缩只改投影，见 spec）。
 */
const run = promisify(execFile)
const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rplan-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

async function 跑一轮改文件(cwd: string, logFile: string, from: string, to: string, prompt: string): Promise<void> {
  const target = join(cwd, 'a.txt')
  const llm = sequencedLlm([
    { toolCalls: [call(`r-${from}`, 'read_file', { path: target })] },
    { toolCalls: [call(`e-${from}`, 'edit', { path: target, old_string: from, new_string: to })] },
    { content: '改好了' },
  ])
  await new AgentRunner().run({ prompt, sessionId: 's1', logFile, llm, decision: new Context(), tools: [readFileTool, editTool], env: { cwd } })
}

describe('planRevert：只读地答「能不能回、文件侧会怎样」', () => {
  it('★ 合法锚点 + 有后继快照 ⇒ boundary / restore-to-checkpoint（带快照与它的会话位置）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')

    const anchors = await planRevertAnchors({ sourceFile: logFile, cwd })
    const 可回 = anchors.filter((a) => a.status === 'boundary')
    expect(可回.length, '至少有一个合法锚点').toBeGreaterThan(0)
    // 取一个「之后有快照」的锚点：它必须给出 restore-to-checkpoint 与快照信息
    const 有计划 = 可回.find((a) => a.strategy === 'restore-to-checkpoint')
    expect(有计划, '改过文件的会话必有 restore-to-checkpoint 锚点').toBeDefined()
    expect(有计划!.checkpoint?.hash).toMatch(/^[0-9a-f]{8,}$/)
    expect(有计划!.detail).toContain('恢复到快照')
  })

  it('★ 中间态：越界 / 落在回合中间都给**闭集状态**而不是抛错（mid-turn 附最近合法锚点）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')

    expect((await planRevert({ sourceFile: logFile, toSeq: 9999, cwd })).status).toBe('out-of-range')
    expect((await planRevert({ sourceFile: logFile, toSeq: 0, cwd })).status).toBe('out-of-range')

    const anchors = await planRevertAnchors({ sourceFile: logFile, cwd })
    const 中段 = anchors.find((a) => a.status === 'mid-turn')
    expect(中段, '工具调用那一轮中间必有非锚点 seq').toBeDefined()
    expect(中段!.detail).toContain('回合中间')
    expect(中段!.nearestAnchor, '给最近的合法锚点，直接改 --to 就能用').toBeDefined()
  })

  it('★ 影子快照不可用 ⇒ boundary / shadow-unavailable（能回对话，但**文件不动**要说清）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    // 一轮**没有工具调用**的会话 ⇒ 从没打过点 ⇒ 影子仓库根本不存在（`listCheckpoints` 会 `ok:false`）
    await new AgentRunner().run({
      prompt: '只是聊一句', sessionId: 's1', logFile, llm: sequencedLlm([{ content: '好' }]),
      decision: new Context(), tools: [], env: { cwd },
    })
    const 可回 = (await planRevertAnchors({ sourceFile: logFile, cwd })).filter((a) => a.status === 'boundary')
    expect(可回.length).toBeGreaterThan(0)
    expect(可回.every((a) => a.strategy === 'shadow-unavailable'), '一律如实报「影子快照不可用」').toBe(true)
    expect(可回[0]!.detail).toContain('文件不动')
  })

  it('★ 只读：查计划**不造任何文件**（同目录下的文件清单前后逐字相同）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')
    const 前 = (await readdir(cwd)).sort()
    await planRevert({ sourceFile: logFile, toSeq: 1, cwd })
    await planRevertAnchors({ sourceFile: logFile, cwd })
    expect((await readdir(cwd)).sort(), '查计划不该造会话文件 / 不该动工作区').toEqual(前)
  })
})

/**
 * **压缩之后还能回吗**（`W-01`，2026-11-26 对照调研的落点判据）。
 *
 * 上游（wave/CC）用「压缩边界 + 可寻址尾页」：压缩会把旧消息折进摘要，于是「回到压缩前某一轮」
 * 在**转录式**存储里会变成 `covered_by_compact`（回不去）。本仓是 append-only 事件日志 ⇒
 * 压缩只**追加**一条 `compaction/summary` 并改投影，**原文仍在日志里** ⇒ 锚点应当照样可解析。
 *
 * 这条判据把「应当」变成「实测」：压缩三次之后，**压缩之前**的回合边界仍然是 `boundary`。
 */
describe('压缩后锚点仍可达（W-01）', () => {
  it('★ 连压 3 次之后：原文逐条未变、真实回合边界仍可**真回退**、checkpoint 同一份', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd }) // 快照要 git 仓（`listCheckpoints` 依赖）
    const logFile = join(cwd, 's.jsonl')
    // 每轮真的改文件：old_string 必须等于**上一轮写进去的内容**（第一版写成 `t1`/`v1` 不匹配 ⇒ edit 全失败，
    // 「每轮都改文件」是假的，于是既没有快照、也让下面的 checkpoint 断言变成 `undefined === undefined`）
    let 当前 = 'v0'
    await writeFile(join(cwd, 'a.txt'), `${当前}\n`, 'utf8')
    for (let i = 1; i <= 4; i += 1) {
      const 下一个 = `v${i}`
      await 跑一轮改文件(cwd, logFile, 当前, 下一个, `第 ${i} 轮`)
      当前 = 下一个
    }
    expect(await readFile(join(cwd, 'a.txt'), 'utf8'), '四轮编辑都真的生效了').toBe('v4\n')

    const 压缩前事件 = (await EventLog.restore(logFile)).snapshot()
    const 压缩前锚点 = (await planRevertAnchors({ sourceFile: logFile, cwd })).filter((a) => a.status === 'boundary')
    // 取**真实回合边界**（assistant 收尾）且**不是 seq 1**（那是会话创建）
    const 真实锚点 = 压缩前锚点.filter((a) => a.toSeq > 1 && 压缩前事件.some((e) => e.seq === a.toSeq && e.type === 'message/assistant'))
    const 最早 = 真实锚点.find((a) => a.strategy === 'restore-to-checkpoint')
    expect(最早, '该有带快照的回合边界').toBeDefined()
    const 压缩前计划 = await planRevert({ sourceFile: logFile, cwd, toSeq: 最早!.toSeq })
    expect(压缩前计划.status).toBe('boundary')
    // **写实**：必须真是 `restore-to-checkpoint` 且 hash 有值（否则下面的比较是 `undefined === undefined`）
    expect(压缩前计划.strategy, '这条锚点之后必须真有工具改过文件').toBe('restore-to-checkpoint')
    const 压缩前哈希 = 压缩前计划.status === 'boundary' ? 压缩前计划.checkpoint?.hash : undefined
    expect(压缩前哈希, '快照哈希要有值').toMatch(/^[0-9a-f]{8,}$/)
    // 连压 3 次（`force`：`reclaim-gate` 的绝对地板让小会话压不动；它对应生产里「撞窗口/溢出恢复」那条路）
    for (let i = 0; i < 3; i += 1) {
      const log = await EventLog.restore(logFile)
      const v = await compactSession(log, { keepMessages: 2, summarize: async () => `第 ${i + 1} 次压缩摘要`, force: true })
      expect(v.committed, `第 ${i + 1} 次压缩没提交（reason=${v.reason}）`).toBe(true)
      const 下 = `c${i}`
      await 跑一轮改文件(cwd, logFile, 当前, 下, `压缩后第 ${i + 1} 轮`)
      当前 = 下
    }

    // ① 压缩真发生了
    const 压后事件 = (await EventLog.restore(logFile)).snapshot()
    const 摘要s = 压后事件.filter((e) => e.type === 'compaction/summary')
    expect(摘要s.length, '三次压缩都要真落事件').toBe(3)
    // ② 原文逐条未变
    for (const 旧 of 压缩前事件) {
      const 新 = 压后事件.find((e) => e.seq === 旧.seq)
      expect(新, `seq ${旧.seq} 在压缩后还该在`).toEqual(旧)
    }
    // ③ 锚点确实在**压缩之前**
    expect(最早!.toSeq, '锚点必须早于第一条压缩摘要').toBeLessThan(摘要s[0]!.seq)
    // ④ 压缩后计划仍可回、且是同一份快照
    const 压后计划 = await planRevert({ sourceFile: logFile, cwd, toSeq: 最早!.toSeq })
    expect(压后计划.status).toBe('boundary')
    expect(压后计划.status === 'boundary' ? 压后计划.checkpoint?.hash : undefined).toBe(压缩前哈希)
    // ⑤ **真回退一次**：新会话含原始前缀，且源日志**逐字节不变**（planRevert 只证明「计划说是 boundary」）
    // **基线取在回退之前**：压缩本身会**追加**事件（那正是 append-only），所以「源日志不变」指的是
    // 「回退不改源日志」，不是「整段过程不改」——第一版把基线取在压缩前，等于要求压缩别落盘，那是错的
    const 回退前字节 = await readFile(logFile)
    const newFile = join(cwd, 'revert.jsonl')
    const r = await revertToMessage({ sourceFile: logFile, toSeq: 最早!.toSeq, newFile, cwd })
    expect(r.toSeq).toBe(最早!.toSeq)
    const 新会话 = (await EventLog.restore(newFile)).snapshot()
    expect(新会话.length, '新会话该有非空前缀').toBeGreaterThan(0)
    expect(新会话.every((e) => e.seq <= 最早!.toSeq), '新会话只含该锚点**之前**的事件').toBe(true)
    expect(await readFile(logFile), '回退不许改源日志一个字节').toEqual(回退前字节)
  }, 90_000)
})
