import { describe, expect, it } from 'vitest'

import { messageText, stampOf } from '../../src/core/copy.ts'

/**
 * 消息头时间戳与「复制只拿正文」的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 13；旧判据按 `copy-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 两条不变量：① 时间戳按「今天/今年/跨年」三档退化（当天不该被年份噪音淹没）；② **复制只拿正文**
 * ——工具参数混进剪贴板只会更看不懂（assistant 的多段文本按空行拼）。
 */
describe('消息头：时间戳与复制正文（copy-core）', () => {
  it('★ 消息头时间戳三档退化；复制只拿正文（不混工具参数）', () => {
    const now = new Date(2026, 8, 16, 15, 30, 0) // 本地时间固定，避免判据随运行时刻漂
    const at = (y: number, m: number, d: number, h: number, min: number) => new Date(y, m - 1, d, h, min).toISOString()
    expect(stampOf(at(2026, 9, 16, 9, 5), now)).toBe('09:05') // 今天：只有时分
    expect(stampOf(at(2026, 8, 3, 8, 7), now)).toBe('8/3 08:07') // 今年：月/日 + 时分
    expect(stampOf(at(2025, 12, 31, 23, 59), now)).toBe('2025/12/31') // 跨年才带年份
    expect(stampOf('不是时间', now)).toBe('') // 坏时间戳不炸、留空
    // 阳性对照：真时间戳必须给得出东西（否则上面几条可能是「恒空」蒙对的）
    expect(stampOf(at(2026, 9, 16, 0, 0), now)).not.toBe('')
    // 复制口径
    expect(messageText({ type: 'message/user', content: '把这段拿走' })).toBe('把这段拿走')
    expect(messageText({
      type: 'message/assistant',
      content: [
        { type: 'text', text: '第一段' },
        { type: 'tool-call', toolCallId: 't1', name: 'bash', arguments: { command: 'rm -rf /' } },
        { type: 'text', text: '   ' }, // 纯空白不当一段
        { type: 'text', text: '第二段' },
      ],
    })).toBe('第一段\n\n第二段')
    expect(messageText({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 't1', name: 'bash' }] })).toBe('')
  })
})
