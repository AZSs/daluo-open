import { describe, expect, it } from 'vitest'

import type { 遥测, 遥测Span } from '@daluo/core'
import { 带遥测工具, 跑一轮, type Session } from '../src/tui/session.ts'

/**
 * **[AC-5] CLI/TUI 与 server 同一套遥测语义（`D-26`）**：一次 run 包一条 trace、工具回调包 tool span；
 * 没有遥测时行为与从前一字不差（直接 runner.run、不建 span）。
 */
const 空span: 遥测Span = {
  setAttribute: () => undefined, setAttributes: () => undefined, setInput: () => undefined,
  setOutput: () => undefined, markFirstToken: () => undefined, markRetry: () => undefined,
  startAttempt: () => 空span, end: () => undefined,
}

function 假遥测(): { telemetry: 遥测; 记录: string[] } {
  const 记录: string[] = []
  const telemetry: 遥测 = {
    run: async (info, fn) => { 记录.push(`run:${info.sessionId}:${info.model ?? ''}`); return fn() },
    startGeneration: () => 空span,
    startTool: (info) => { 记录.push(`tool:${info.toolName}`); return 空span },
    endTool: (id, info) => { 记录.push(`end:${id}:${info?.status ?? 'ok'}`) },
    flush: async () => undefined,
    shutdown: async () => undefined,
  }
  return { telemetry, 记录 }
}

const 会话 = (telemetry: 遥测 | null, 记录: string[]): Session => ({
  telemetry,
  sessionId: 's-1',
  logFile: 's-1.jsonl',
  llm: { model: 'm' },
  runner: { run: async () => { 记录.push('runner'); return { reply: 'ok' } } },
}) as unknown as Session

describe('[AC-5] CLI/TUI 遥测接线', () => {
  it('★ 跑一轮：run 包 trace（sessionId/模型），内部照常 runner.run', async () => {
    const { telemetry, 记录 } = 假遥测()
    const s = 会话(telemetry, 记录)
    const r = await 跑一轮(s, {} as never)
    expect(r).toMatchObject({ reply: 'ok' })
    expect(记录).toEqual(['run:s-1:m', 'runner'])
  })

  it('★ 没有遥测：直接 runner.run（零开销、行为不变）', async () => {
    const 记录: string[] = []
    const s = 会话(null, 记录)
    await 跑一轮(s, {} as never)
    expect(记录).toEqual(['runner'])
  })

  it('★ 工具回调：start/end span 之外，原 UI 回调照旧各调一次', () => {
    const { telemetry, 记录 } = 假遥测()
    const s = 会话(telemetry, 记录)
    const ui: string[] = []
    const 工具 = 带遥测工具(
      s,
      (e: { toolCallId: string; toolName: string }) => { ui.push(`call:${e.toolName}`) },
      (e: { toolCallId: string; ok: boolean }) => { ui.push(`result:${String(e.ok)}`) },
    )
    工具.onToolCall({ toolCallId: 'c1', toolName: 'bash' })
    工具.onToolResult({ toolCallId: 'c1', ok: true })
    expect(ui).toEqual(['call:bash', 'result:true'])
    expect(记录).toEqual(['tool:bash', 'end:c1:ok'])
  })
})
