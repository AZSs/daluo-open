import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionEvent } from '@daluo/core'
import { measureSync, resetSlowProbe, slowProbeThresholdMs } from '@daluo/core/internal'

import { DEBUG_PREFIX, debugLine, enableSlowProbe, SLOW_OP_DEBUG_DEFAULT_MS } from '../src/debug-channel.ts'

/**
 * `--debug` 的调试通道（`TODO.md` 的 `G8-09`）：`spec/b1-cli.md` 演进节。
 *
 * 三条纪律在这里钉住：① **只出已有信号**（模型名 / 计数 / 指纹），不新增真相；
 * ② **不出正文**（调试通道不该成为内容泄漏面）；③ 不认识的事件**不发声**（别长成第二条日志）。
 */

const 基 = { sessionId: 's', ts: '2026-10-13T00:00:00.000Z' } as const

/** 同步忙等（探针只测同步段）。 */
function busy(ms: number): void {
  const end = Date.now() + ms
  while (Date.now() < end) void 0
}

describe('慢操作探针的开关（G8-31，spec/perf-probe.md）', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resetSlowProbe()
  })

  it('★ `--debug` 打开：阈值来自 DALUO_SLOW_OP_MS；产物走 stderr 且带 [debug] 前缀（不碰 stdout）', () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    enableSlowProbe({ DALUO_SLOW_OP_MS: '5' })
    expect(slowProbeThresholdMs()).toBe(5)
    measureSync('x', () => busy(12))
    const 写的 = err.mock.calls.map((c) => String(c[0])).join('')
    expect(写的).toContain(`${DEBUG_PREFIX}慢操作 · x`)
    expect(out, '探针绝不往 stdout 写（那会污染结构化输出）').not.toHaveBeenCalled()
  })

  it('坏值 / 缺省 ⇒ 100ms（既不是 0 也不是 NaN —— 配错了应该按缺省，不乱报）', () => {
    enableSlowProbe({ DALUO_SLOW_OP_MS: 'abc' })
    expect(slowProbeThresholdMs()).toBe(SLOW_OP_DEBUG_DEFAULT_MS)
    enableSlowProbe({})
    expect(slowProbeThresholdMs()).toBe(SLOW_OP_DEBUG_DEFAULT_MS)
  })
})

describe('debugLine（纯函数）', () => {
  it('★ 压缩**降级**才出声：`rule-degraded` 报一行；正常规则兜底 / LLM 摘要 / 老事件都不报（G1-43）', () => {
    const 事件 = (summarySource?: 'explicit' | 'llm' | 'rule' | 'rule-degraded'): SessionEvent => ({
      ...基, seq: 9, type: 'compaction/summary', summary: '摘要正文不该进调试通道',
      keepMessages: 1, shadowedToolCallIds: [], ...(summarySource === undefined ? {} : { summarySource }),
    } as SessionEvent)
    const 降级 = debugLine(事件('rule-degraded'))
    expect(降级, '降级必须被披露').toContain('压缩降级')
    expect(降级, '调试通道不出正文').not.toContain('摘要正文不该进调试通道')
    expect(debugLine(事件('rule'))).toBeUndefined()   // 常规路径：别刷屏
    expect(debugLine(事件('llm'))).toBeUndefined()
    expect(debugLine(事件('explicit'))).toBeUndefined()
    expect(debugLine(事件()), '老事件没有这个字段 —— 不知道就不报，不猜').toBeUndefined()
  })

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

  /**
   * **耗时与 finish_reason**（GitHub issue #9）：issue 明确要求 `--debug` 顺手带上这两个数。
   * 判据分两句：①两个数各自出现在行里；②**只有**这两个字段时也出一行（不因为「没 usage、没 model」就吞掉）。
   */
  it('★ assistant：带上本轮耗时与上游 finish_reason（只给这两个字段也出）', () => {
    const line = debugLine({
      ...基, seq: 7, type: 'message/assistant',
      content: [{ type: 'text', text: 'x' }],
      durationMs: 2907,
      finishReason: 'length',
    } as SessionEvent)
    expect(line).toContain('2907ms')
    expect(line).toContain('length')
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
