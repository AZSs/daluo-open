import { describe, expect, it } from 'vitest'

import type { BackgroundTask } from '../../src/agent/background.ts'
import {
  backgroundNoticeParts, MAX_BACKGROUND_NOTICES, renderTaskNotice, 重置后台通知记忆,
} from '../../src/agent/background-notice.ts'

/**
 * **后台任务完成通知**（`N-01`）：任务在两次请求之间结束时，下一次请求注入一条通知（只一次、只发本会话）。
 * 钉四件事：归属性（别的会话的任务不许漏进来）/ 只通知已结束的 / 只说一次 / 只给摘要 + 怎么读全量。
 */
const 任务 = (o: Partial<BackgroundTask> & { taskId: string }): BackgroundTask => ({
  command: 'npm test', status: 'completed', output: '全部通过\n', startedAt: '2026-11-26T00:00:00.000Z',
  exitCode: 0, sessionId: 's1', cwd: '/repo', ...o,
})

describe('renderTaskNotice（摘要长什么样）', () => {
  it('★ 给状态 + 退出码 + 首行 + 指向 task_list（不给全文）', () => {
    const t = renderTaskNotice(任务({ taskId: 'task-1', output: '\n\n第一行有意义\n第二行\n' }))
    expect(t).toContain('task-1')
    expect(t).toContain('exit 0')
    expect(t, '首行要挑**第一个非空**行').toContain('第一行有意义')
    expect(t).not.toContain('第二行')
    expect(t).toContain('npm test')
  })

  it('★ 状态措辞走唯一来源：已完成 / 失败 / 已停止三态分得开（`error` 不许与 `completed` 同形）', () => {
    // 标签来自 `task-status.ts` 的 `TASK_STATUS_LABEL`（唯一文案来源），不在这里另写一套
    expect(renderTaskNotice(任务({ taskId: 'ok' }))).toContain('已完成')
    expect(renderTaskNotice(任务({ taskId: 'bad', status: 'error', exitCode: 1 }))).toContain('失败')
    expect(renderTaskNotice(任务({ taskId: 'kill', status: 'stopped' }))).toContain('已停止')
    expect(renderTaskNotice(任务({ taskId: 'no-code', exitCode: undefined }))).not.toContain('exit')
    expect(renderTaskNotice(任务({ taskId: 'trunc', truncated: true }))).toContain('已截断')
  })

  it('★ 长命令与长首行都截断（通知不是日志）', () => {
    const t = renderTaskNotice(任务({ taskId: 'd', command: 'x'.repeat(500), output: 'y'.repeat(500) }))
    expect(t.length, '整条通知不该被一行撑爆').toBeLessThan(500)
  })
})

describe('backgroundNoticeParts（归属性与去重）', () => {
  it('★ 本会话已结束的任务 ⇒ 一条通知；**running 的不通知**', () => {
    重置后台通知记忆()
    const parts = backgroundNoticeParts({
      sessionId: 's1',
      tasks: [任务({ taskId: 't1' }), 任务({ taskId: 't2', status: 'running' })],
    })
    expect(parts).toHaveLength(1)
    const 文 = parts[0]!.text
    expect(文).toContain('t1')
    expect(文).not.toContain('t2')
  })

  it('★ **别的会话**的任务不许漏进来（进程内共享 registry，必须按 sessionId 过滤）', () => {
    重置后台通知记忆()
    const parts = backgroundNoticeParts({
      sessionId: 's1',
      tasks: [任务({ taskId: 'other', sessionId: 's2', command: '别的会话的秘密命令' })],
    })
    expect(parts).toEqual([])
  })

  it('★ 没有归属（sessionId undefined）的历史任务不通知（宁可漏，不可错发）', () => {
    重置后台通知记忆()
    const 无主 = 任务({ taskId: 'x' })
    delete (无主 as { sessionId?: string }).sessionId
    expect(backgroundNoticeParts({ sessionId: 's1', tasks: [无主] })).toEqual([])
  })

  it('★ **只说一次**：同一批任务第二次调用返回空（进程内记住）', () => {
    重置后台通知记忆()
    const tasks = [任务({ taskId: 'once' })]
    expect(backgroundNoticeParts({ sessionId: 's1', tasks })).toHaveLength(1)
    expect(backgroundNoticeParts({ sessionId: 's1', tasks }), '同一条不许每次请求都说').toEqual([])
  })

  it('★ 条数有上限：多到几十条时只显示前 N 条 + 一句「还有几条」', () => {
    重置后台通知记忆()
    const tasks = Array.from({ length: MAX_BACKGROUND_NOTICES + 3 }, (_, i) => 任务({ taskId: `t${i}` }))
    const 文 = backgroundNoticeParts({ sessionId: 's1', tasks })[0]!.text
    expect(文).toContain('还有 3 条')
  })

  it('★ 空列表 ⇒ 空数组；全在跑 ⇒ 也空数组（零回归）', () => {
    重置后台通知记忆()
    expect(backgroundNoticeParts({ sessionId: 's1', tasks: [] })).toEqual([])
    expect(backgroundNoticeParts({ sessionId: 's1', tasks: [任务({ taskId: 'r1', status: 'running' })] })).toEqual([])
  })
})

/**
 * **端到端**（`N-01` 的核心判据）：真起一个后台 bash，等它结束，再发第二次请求 ⇒ 请求体里有通知。
 * 这条同时钉住「请求边界」与「会话归属」两处接线（只测纯函数抓不到接线丢没丢）。
 */
describe('端到端：后台任务结束后，下一次请求体里带通知', () => {
  it('★ 第一轮起后台 `echo` + 前台等一下 ⇒ **第二轮请求体**里出现完成通知（且只一次）', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { AgentRunner } = await import('../../src/agent/runner.ts')
    const { LlmClient } = await import('../../src/llm/client.ts')
    const { Context } = await import('@daluo/cordis')
    const { bashTool } = await import('../../src/agent/tools/index.ts')
    重置后台通知记忆()
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bgnotice-'))
    try {
      const 请求体s: string[] = []
      let n = 0
      const fetchMock = (async (_u: string, init: RequestInit) => {
        n += 1
        请求体s.push(String(init.body))
        const message = n === 1
          ? {
              role: 'assistant',
              content: '',
              tool_calls: [
                { id: 'c1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo 后台结果', run_in_background: true }) } },
                // 前台等一下：让后台那条在**第二次请求之前**结束（否则它还在 running，按纪律不通知）
                { id: 'c2', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'sleep 0.3' }) } },
              ],
            }
          : { role: 'assistant', content: '好' }
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }), { status: 200 })
      }) as unknown as typeof fetch
      await new AgentRunner().run({
        prompt: '后台跑一下', sessionId: 's-bg-notice', logFile: join(dir, 's.jsonl'),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        tools: [bashTool], env: { cwd: dir }, decision: new Context(),
      })
      const 第二轮 = 请求体s[1]
      expect(第二轮, '该有第二轮请求').toBeDefined()
      expect(第二轮!, '第二轮请求体里要有完成通知').toContain('后台任务有结果了')
      expect(第二轮!, '要带 taskId').toMatch(/task-\d+/)
      expect(第二轮!, '并且告诉模型不用轮询').toContain('不用再去轮询')
      // **恰好一次**：同一个请求体里不许出现两遍（只断言 toContain 会让「注入两次」也绿）
      expect(第二轮!.split('后台任务有结果了').length - 1, '同一条通知只能出现一次').toBe(1)
      // 同一件事只说一次：第二轮之后它已被记过，纯函数入口再问就是空
      const { backgroundRegistry } = await import('../../src/agent/background.ts')
      expect(backgroundNoticeParts({ sessionId: 's-bg-notice', tasks: backgroundRegistry().list() })).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/** **第二轮审查 H1**：`bash` 为 `S-01` 加的 shell 快照 prelude 不许出现在通知里（那不是用户写的命令）。 */
describe('通知里显示的是**用户那条命令**（不带 shell 快照 prelude）', () => {
  it('★ 真起一条后台任务：registry 里记的是原文命令', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { bashTool } = await import('../../src/agent/tools/index.ts')
    const { backgroundRegistry } = await import('../../src/agent/background.ts')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-bgcmd-'))
    try {
      const r = await bashTool.run({ command: 'echo 原始命令', run_in_background: true, cwd: dir })
      expect(r.kind).toBe('success')
      const task = backgroundRegistry().list().at(-1)!
      expect(task.command, '显示给模型的是原文，不是 prelude + 原文').toBe('echo 原始命令')
      expect(task.command).not.toContain('shell-snapshot')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 30_000)
})

/**
 * **[AC-50] 通知按 host 收窄（`D-18` 技术债）**：只按 `sessionId` 不够 ——
 * 两个 host 用**同一个会话名**（同一项目开两个窗口）时，A 起的任务会把通知投进 B 的模型上下文，
 * 而 `N-01` 要防的正是「别人的命令文本进了我的上下文」。
 */
describe('[AC-50] 通知：同一会话名下按 host 分开', () => {
  /**
   * `backgroundNoticeParts` 带一个**模块级去重集**（「已通知」），所以每个用例必须用**唯一的
   * taskId + startedAt** —— 复用同一对会被当成「已经通知过」而静默吞掉（第一版就是这么假红的）。
   */
  let 序号 = 0
  const 任务 = (id: string, owner: string | undefined): { taskId: string; command: string; status: 'completed'; output: string; startedAt: string; sessionId: string; owner?: string } => ({
    taskId: id,
    command: `cmd-${id}`,
    status: 'completed',
    output: '',
    startedAt: `2026-11-28T00:00:${String(序号++).padStart(2, '0')}.000Z`,
    sessionId: 's1',
    ...(owner === undefined ? {} : { owner }),
  })

  it('★ 只通知**自己 host** 的（别人的命令文本不许进我的上下文）', () => {
    const 出 = backgroundNoticeParts({ tasks: [任务('a', 'host-A'), 任务('b', 'host-B')], sessionId: 's1', owner: 'host-A' })
    const 文 = JSON.stringify(出)
    expect(文).toContain('cmd-a')
    expect(文, '★ B 的命令不许出现在 A 的通知里').not.toContain('cmd-b')
  })

  it('★ 无归属的两边都通知（与 list/clear 同一口径）', () => {
    const 出 = backgroundNoticeParts({ tasks: [任务('c', undefined)], sessionId: 's1', owner: 'host-A' })
    expect(JSON.stringify(出)).toContain('cmd-c')
  })

  it('★ 不给 owner 时与从前逐字一致（CLI / 单窗口）', () => {
    // `max` 放开：这条测的是「归属不参与过滤」，不是「最多通知几条」
    const 出 = backgroundNoticeParts({ tasks: [任务('a', 'host-A'), 任务('b', 'host-B')], sessionId: 's1', max: 5 })
    const 文 = JSON.stringify(出)
    expect(文).toContain('cmd-a')
    expect(文).toContain('cmd-b')
  })
})
