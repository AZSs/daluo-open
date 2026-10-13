import { describe, expect, it } from 'vitest'

import type { SessionEvent } from '@daluo/core'

import { debugLine } from '../src/debug-channel.ts'

/**
 * `--debug` 的调试通道（`TODO.md` 的 `G8-09`）：`spec/b1-cli.md` 演进节。
 *
 * 三条纪律在这里钉住：① **只出已有信号**（模型名 / 计数 / 指纹），不新增真相；
 * ② **不出正文**（调试通道不该成为内容泄漏面）；③ 不认识的事件**不发声**（别长成第二条日志）。
 */

const 基 = { sessionId: 's', ts: '2026-10-13T00:00:00.000Z' } as const

describe('debugLine（纯函数）', () => {
  it('★ assistant：出模型与这一轮的计数（含缓存命中）', () => {
    const line = debugLine({
      ...基, seq: 4, type: 'message/assistant',
      content: [{ type: 'text', text: '正文不该出现在这里' }],
      usage: { promptTokens: 1200, completionTokens: 80, cachedTokens: 900 },
      model: 'deepseek-v4-flash',
    } as SessionEvent)
    expect(line).toContain('deepseek-v4-flash')
    expect(line).toContain('1200')
    expect(line).toContain('900')
    expect(line).toContain('80')
  })

  it('★ 不出正文（调试通道不是内容出口）', () => {
    const line = debugLine({
      ...基, seq: 4, type: 'message/assistant',
      content: [{ type: 'text', text: 'SECRET_TEXT_MARKER' }],
      usage: { promptTokens: 1, completionTokens: 1 },
    } as SessionEvent)
    expect(line).not.toContain('SECRET_TEXT_MARKER')
  })

  it('没账也没模型 ⇒ undefined（不编造）', () => {
    expect(debugLine({ ...基, seq: 2, type: 'message/assistant', content: [{ type: 'text', text: 'x' }] } as SessionEvent)).toBeUndefined()
  })

  it('模型切换 / 缓存断裂 ⇒ 各出一行', () => {
    expect(debugLine({ ...基, seq: 3, type: 'session/model-changed', model: 'm-2' } as SessionEvent)).toContain('m-2')
    const 断裂 = debugLine({
      ...基, seq: 9, type: 'prompt/cache-break',
      findings: [{ field: 'tools', before: 'abc123', after: 'def456', detail: '加了 read_file' }],
    } as SessionEvent)
    expect(断裂).toContain('tools')
    expect(断裂).toContain('abc123')
    expect(断裂).toContain('def456')
  })

  it('其余事件 ⇒ undefined（否则调试通道会长成第二条日志）', () => {
    expect(debugLine({ ...基, seq: 1, type: 'session/created' } as SessionEvent)).toBeUndefined()
    expect(debugLine({ ...基, seq: 2, type: 'message/user', content: 'hi' } as SessionEvent)).toBeUndefined()
  })
})
