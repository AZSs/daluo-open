import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import {
  closeInterruptedTurn,
  interruptedTurnNotice,
  TOOL_NOT_STARTED,
  TOOL_NOT_STARTED_MESSAGE,
  TOOL_OUTCOME_UNKNOWN,
  TOOL_OUTCOME_UNKNOWN_MESSAGE,
} from '../../src/session/recovery.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 撕裂 turn 的**语义级闭合**（`spec/session-lifecycle.md` 演进：P0-5）。
 * 字节级容错（末行 torn tail）解决的是「读不进来的残行」；本节解决的是**每一行都合法、折出来却是半截
 * turn**：进程死在「append assistant(tool-call)」与「append tool/result」之间，或被 Ctrl-C 打断。
 */

const ISO = '2026-09-07T00:00:00.000Z'
const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-recover-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 撕裂日志：assistant 声明了两个 tool-call，事件到此为止（后半截没落盘）。 */
async function tornLog(): Promise<EventLog> {
  const log = await EventLog.create(await tempLogFile())
  await log.append({ sessionId: 's1', seq: 1, ts: ISO, type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: ISO, type: 'message/user', content: '帮我清理构建产物' })
  await log.append({
    sessionId: 's1', seq: 3, ts: ISO, type: 'message/assistant',
    content: [
      { type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'rm -rf build' } },
      { type: 'tool-call', toolCallId: 'c2', toolName: 'edit', input: { path: '/tmp/a.txt' } },
    ],
  })
  return log
}

/** 平衡日志：两个 tool-call 都有结果。 */
async function balancedLog(): Promise<EventLog> {
  const log = await tornLog()
  await log.append({ sessionId: 's1', seq: 4, ts: ISO, type: 'tool/result', toolCallId: 'c1', output: '已删除' })
  await log.append({ sessionId: 's1', seq: 5, ts: ISO, type: 'tool/result', toolCallId: 'c2', output: '已改' })
  return log
}

const toolMessagesOf = (log: EventLog): { role: string; tool_call_id?: string; content?: unknown }[] =>
  foldToLlmMessages(log.state).filter((m) => m.role === 'tool') as { role: string; tool_call_id?: string; content?: unknown }[]

/**
 * 给撕裂日志补 `tool/intent`（`P0-1`）：有意图 = 执行真的开始过 ⇒ 闭合写 `tool-outcome-unknown`；
 * 没意图 = 没开始 ⇒ `tool-not-started`。`ids` 只给部分调用时，另一条仍是「未开始」。
 */
async function withIntents(log: EventLog, ids: readonly string[]): Promise<EventLog> {
  let seq = log.nextSeq()
  for (const id of ids) {
    await log.append({
      sessionId: 's1', seq: seq++, ts: ISO, type: 'tool/intent',
      toolCallId: id, toolName: id === 'c1' ? 'bash' : 'edit',
      inputDigest: 'a'.repeat(64), inputChars: 10,
    })
  }
  return log
}

describe('撕裂 turn 的语义级闭合（P0-5 / P0-1）', () => {
  it('★ 闭合前请求**非法**（有 tool_calls 却无 tool 响应）→ 闭合后每个调用都有响应', async () => {
    const log = await tornLog()

    // 先证明洞真实存在 —— **在日志里量**：assistant 声明了 2 个 tool_calls，而日志里一条 `tool/result` 都没有
    // ⇒ 闭合前那种形状到 provider 那里就是 400。
    // **注意别在投影上量**（`G2-64` 之后投影已经不会产出非法形状了：它为断头调用补一条**说明性**的 tool 消息，
    // 所以 `toolMessagesOf(log)` 在闭合前就是 2 条 —— 那是**补偿**，不是「洞不存在」）。
    expect(log.snapshot().filter((e) => e.type === 'tool/result'), '日志里没有结果 = 洞是真的').toHaveLength(0)
    const before = foldToLlmMessages(log.state) as unknown as { role: string; tool_calls?: unknown[] }[]
    expect(before.filter((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))).toHaveLength(1)
    // 投影层的补偿（`G2-64`）：闭合之前它也已经给出 2 条 tool 消息，内容如实说「没有结果」
    const 补偿 = toolMessagesOf(log)
    expect(补偿).toHaveLength(2)
    for (const m of 补偿) expect(String(m.content)).toContain('没有结果')

    await closeInterruptedTurn(log)

    const after = toolMessagesOf(log)
    expect(after.map((m) => m.tool_call_id).sort()).toEqual(['c1', 'c2'])
    // 没有 `tool/intent` ⇒ 观测不到执行迹象 ⇒ 按「未开始」闭合（`P0-1`；旧日志不凭空升级成结果未知）
    for (const m of after) expect(String(m.content)).toContain(TOOL_NOT_STARTED)
  })

  it('幂等：第二次闭合是 no-op（一个事件都不追加）', async () => {
    const log = await tornLog()
    const first = await closeInterruptedTurn(log)
    const afterFirst = log.snapshot().length

    const second = await closeInterruptedTurn(log)

    expect(first.closedToolCallIds).toEqual(['c1', 'c2'])
    expect(second.closedToolCallIds).toEqual([])
    expect(second.closedToolNames).toEqual([])
    expect(log.snapshot().length).toBe(afterFirst)
  })

  it('已平衡的日志 → no-op，连中断提示都不注入（否则每个新会话都带一条噪音）', async () => {
    const log = await balancedLog()
    const before = log.snapshot().length

    const r = await closeInterruptedTurn(log)

    expect(r.closedToolCallIds).toEqual([])
    expect(log.snapshot().length).toBe(before)
    expect(log.snapshot().filter((e) => e.type === 'context/injected')).toEqual([])
  })

  it('★ 闭合结果带回**原调用**（id / 工具名 / 参数原样）——`G3-16` 的「重新提议」依据', async () => {
    const log = await tornLog()
    const r = await closeInterruptedTurn(log)

    // 单一来源 = fold 的 toolCalls（不从日志文本再抽一遍），参数**原样**（重跑/修改都得靠它）
    expect(r.calls).toEqual([
      { toolCallId: 'c1', toolName: 'bash', input: { command: 'rm -rf build' }, started: false },
      { toolCallId: 'c2', toolName: 'edit', input: { path: '/tmp/a.txt' }, started: false },
    ])
    expect(r.closedToolCallIds).toEqual(['c1', 'c2'])
  })

  it('中断提示：三条要点齐 + 点名被闭合的工具 + **摊出原参数**（人类与模型都能据此选重跑/修改/忽略）', async () => {
    const log = await tornLog()
    await closeInterruptedTurn(log)

    const injected = log.snapshot().filter((e) => e.type === 'context/injected')
    expect(injected).toHaveLength(1)
    const text = injected[0]!.type === 'context/injected' ? injected[0]!.content : ''
    expect(text).toContain('bash')
    expect(text).toContain('edit')
    // 没有执行意图 ⇒ 明说「没有开始执行」（不再对所有情况一律说「可能已部分执行」）
    expect(text).toContain('没有开始执行')
    expect(text).toContain('可以安全重试')
    expect(text).toContain('自己查')
    expect(text, '没开始过就不该声称已部分执行').not.toContain('可能已部分执行')
    // ★ 原参数（「重新提议」的依据）：两条调用的参数都要能看见，逐条对它自己的工具名
    expect(text).toContain('rm -rf build')
    expect(text).toContain('/tmp/a.txt')
    expect(text).toContain('c1')
    expect(text).toContain('c2')
  })

  it('★ 参数有界：超大参数被截断且**如实标注**（不静默截、不假装完整）', async () => {
    const log = await EventLog.create(await tempLogFile())
    await log.append({ sessionId: 's1', seq: 1, ts: ISO, type: 'session/created' })
    await log.append({ sessionId: 's1', seq: 2, ts: ISO, type: 'message/user', content: '写个大文件' })
    await log.append({
      sessionId: 's1', seq: 3, ts: ISO, type: 'message/assistant',
      content: [{ type: 'tool-call', toolCallId: 'big', toolName: 'write_file', input: { path: '/tmp/big.txt', content: 'A'.repeat(4000) } }],
    })

    const r = await closeInterruptedTurn(log)
    const text = log.snapshot().filter((e) => e.type === 'context/injected')[0]!
    const notice = text.type === 'context/injected' ? text.content : ''

    expect(r.calls[0]!.input).toEqual({ path: '/tmp/big.txt', content: 'A'.repeat(4000) }) // 结果里是**原样**（不截）
    expect(notice).toContain('已截断') // 提示里是有界的 + 如实标
    expect(notice.length).toBeLessThan(1200) // 上限生效（不把提示灌成几 KB）
  })

  it('正控：已平衡日志 ⇒ calls 为空（不吵）', async () => {
    const log = await balancedLog()
    const r = await closeInterruptedTurn(log)
    expect(r.calls).toEqual([])
  })

  it('★ 没有意图 ⇒ 写 `tool-not-started`，措辞明说「没有执行、可安全重试」', async () => {
    const log = await tornLog()
    const r = await closeInterruptedTurn(log)

    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    for (const e of results) {
      const out = e.type === 'tool/result' ? (e.output as { code?: string; error?: string }) : {}
      expect(out.code).toBe(TOOL_NOT_STARTED)
      expect(out.error).toBe(TOOL_NOT_STARTED_MESSAGE)
    }
    expect(TOOL_NOT_STARTED_MESSAGE).toContain('没有执行')
    expect(TOOL_NOT_STARTED_MESSAGE).toContain('可以安全重试')
    expect(r.calls.every((c) => c.started === false), '调用结果带着「未开始」迹象').toBe(true)
  })

  it('★ 有意图 ⇒ 写 `tool-outcome-unknown`，措辞如实覆盖两种可能（不假装知道）', async () => {
    const log = await withIntents(await tornLog(), ['c1', 'c2'])
    const r = await closeInterruptedTurn(log)

    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    for (const e of results) {
      const out = e.type === 'tool/result' ? (e.output as { code?: string; error?: string }) : {}
      expect(out.code).toBe(TOOL_OUTCOME_UNKNOWN)
      expect(out.error).toBe(TOOL_OUTCOME_UNKNOWN_MESSAGE)
    }
    expect(TOOL_OUTCOME_UNKNOWN_MESSAGE).toContain('可能根本没执行')
    expect(TOOL_OUTCOME_UNKNOWN_MESSAGE).toContain('也可能已部分执行')
    expect(r.calls.every((c) => c.started === true), '调用结果带着「已开始」迹象').toBe(true)
  })

  it('★ 混合：只有部分调用有意图 ⇒ 两码各归各（一条结果未知、一条未开始）', async () => {
    const log = await withIntents(await tornLog(), ['c1'])
    const r = await closeInterruptedTurn(log)

    const byId = new Map<string, { code?: string }>()
    for (const e of log.snapshot()) {
      if (e.type === 'tool/result') byId.set(e.toolCallId, e.output as { code?: string })
    }
    expect(byId.get('c1')?.code, '有意图 ⇒ 结果未知').toBe(TOOL_OUTCOME_UNKNOWN)
    expect(byId.get('c2')?.code, '没意图 ⇒ 未开始').toBe(TOOL_NOT_STARTED)
    expect(r.calls).toEqual([
      expect.objectContaining({ toolCallId: 'c1', started: true }),
      expect.objectContaining({ toolCallId: 'c2', started: false }),
    ])
  })

  it('闭合写进日志（不是只改内存）：restore 后重放同态', async () => {
    const log = await tornLog()
    const file = log.file
    await closeInterruptedTurn(log)

    const restored = await EventLog.restore(file)
    expect(restored.snapshot().filter((e) => e.type === 'tool/result')).toHaveLength(2)
    expect(restored.snapshot().filter((e) => e.type === 'context/injected')).toHaveLength(1)
    expect(toolMessagesOf(restored)).toHaveLength(2)
    // 重放后仍是平衡的 ⇒ 再闭合一次是 no-op
    expect((await closeInterruptedTurn(restored)).closedToolCallIds).toEqual([])
  })

  it('悬空判定只认「没有结果」：有结果（哪怕内容是 placeholder）不算悬空', async () => {
    const log = await tornLog()
    // 只补一个：另一个仍悬空 ⇒ 只闭合那一个
    await log.append({ sessionId: 's1', seq: 4, ts: ISO, type: 'tool/result', toolCallId: 'c1', output: '（工具没有返回内容）' })
    const r = await closeInterruptedTurn(log)
    expect(r.closedToolCallIds).toEqual(['c2'])
    expect(r.closedToolNames).toEqual(['edit'])
  })

  it('interruptedTurnNotice：数量报**调用数**、工具名**去重**（可行动的数字 + 不啰嗦的名单）', () => {
    const text = interruptedTurnNotice([{ toolName: 'bash' }, { toolName: 'bash' }, { toolName: 'edit' }])
    expect(text).toContain('3 个工具调用') // 调用数（要查的是这 3 次）
    expect(text).toContain('bash、edit') // 名字去重
    expect(text).not.toContain('bash、bash')
    // 纯函数：同输入同输出
    expect(interruptedTurnNotice([{ toolName: 'bash' }])).toBe(interruptedTurnNotice([{ toolName: 'bash' }]))
  })
})
