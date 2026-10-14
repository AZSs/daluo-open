import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { foldToLlmMessages } from '../../src/agent/to-llm.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { closeInterruptedTurn, interruptedTurnNotice, TOOL_OUTCOME_UNKNOWN, TOOL_OUTCOME_UNKNOWN_MESSAGE } from '../../src/session/recovery.ts'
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

describe('撕裂 turn 的语义级闭合（P0-5）', () => {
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
    for (const m of after) expect(String(m.content)).toContain(TOOL_OUTCOME_UNKNOWN)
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
      { toolCallId: 'c1', toolName: 'bash', input: { command: 'rm -rf build' } },
      { toolCallId: 'c2', toolName: 'edit', input: { path: '/tmp/a.txt' } },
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
    expect(text).toContain('可能已部分执行')
    expect(text).toContain('可能仍在运行')
    expect(text).toContain('自己查')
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

  it('闭合 payload **不假装知道**执行没执行（如实覆盖两种可能）', async () => {
    const log = await tornLog()
    await closeInterruptedTurn(log)

    const results = log.snapshot().filter((e) => e.type === 'tool/result')
    expect(results).toHaveLength(2)
    const out = results[0]!.type === 'tool/result' ? (results[0]!.output as { code?: string; error?: string }) : {}
    expect(out.code).toBe(TOOL_OUTCOME_UNKNOWN)
    expect(out.error).toBe(TOOL_OUTCOME_UNKNOWN_MESSAGE)
    // 措辞如实：可能没执行，也可能已部分执行（本仓无法分辨——没有独立 tool/call 事件）
    expect(TOOL_OUTCOME_UNKNOWN_MESSAGE).toContain('可能根本没执行')
    expect(TOOL_OUTCOME_UNKNOWN_MESSAGE).toContain('也可能已部分执行')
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
