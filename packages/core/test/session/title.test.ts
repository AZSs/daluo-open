import { describe, expect, it } from 'vitest'

import {
  cleanTitleText, fallbackSessionTitle, sessionTitleOf, truncateTitleUtf8, TITLE_MAX_BYTES,
} from '../../src/session/title.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 会话显示名（spec/session-lifecycle.md 决策 4 + 演进「显示层兜底」）。
 *
 * 两条不变量：①用户起的名字**永远优先**；②兜底是**读时派生**——洗得干净、截得不断码点、取不到就不造名字。
 */

const ev = (over: Record<string, unknown>): SessionEvent =>
  ({ sessionId: 's', seq: 1, ts: '2026-09-16T00:00:00.000Z', ...over }) as unknown as SessionEvent

describe('兜底标题：洗净 + 截断（口径照 dsh 的 normalize）', () => {
  it('★ 洗掉终端转义与控制字符（标题能被它们显示成假的）', () => {
    expect(cleanTitleText('\u001B[31m红字\u001B[0m 提问')).toBe('红字 提问')
    expect(cleanTitleText('响铃\u0007 与零宽\u200B符')).toBe('响铃 与零宽符')
    // OSC 序列（设有标题的那种）整段去掉，不是只去 ESC
    expect(cleanTitleText('\u001B]0;假标题\u0007真内容')).toBe('真内容')
    // 阳性对照：正常中文原样留着（不是「什么都被洗掉了」）
    expect(cleanTitleText('正常的中文标题')).toBe('正常的中文标题')
  })

  it('★ 压空白：多行/多空格折成一行（侧栏是一行）', () => {
    expect(cleanTitleText('第一行\n\n  第二行   还有空格')).toBe('第一行 第二行 还有空格')
    expect(cleanTitleText('  \n\t  ')).toBe('')
  })

  it('★ 按 UTF-8 字节截断但**不切断码点**（中文一字 3 字节）', () => {
    const cjk = '中'.repeat(50) // 150 字节
    const cut = truncateTitleUtf8(cjk, 96)
    expect(Buffer.byteLength(cut, 'utf8')).toBeLessThanOrEqual(96)
    expect(cut, '截出来必须还是完整的「中」').toBe('中'.repeat(32))
    expect(cut, '不许出现替换字符（切断了码点）').not.toContain('\uFFFD')
    // 阳性对照：预算够就原样返回
    expect(truncateTitleUtf8('短', 96)).toBe('短')
  })

  it('★ 派生：字符上限与字节上限同时生效；洗空了就**不造名字**（不返回空串）', () => {
    expect(fallbackSessionTitle('帮我把登录页的报错修掉，顺便加上重试')).toBe('帮我把登录页的报错修掉，顺便加上重试')
    expect(fallbackSessionTitle('a'.repeat(80))).toBe('a'.repeat(40)) // 字符上限先到
    expect(fallbackSessionTitle('中'.repeat(80))).toBe('中'.repeat(32)) // 中文字符上限内撞字节上限
    expect(fallbackSessionTitle('\u0007\u0000   '), '洗空了就不给名字（宁可不显示）').toBeUndefined()
    expect(fallbackSessionTitle(undefined)).toBeUndefined()
    expect(Buffer.byteLength(fallbackSessionTitle('中'.repeat(80))!, 'utf8')).toBeLessThanOrEqual(TITLE_MAX_BYTES)
  })
})

describe('会话显示名：用户起的名字优先，否则首条用户消息派生', () => {
  it('★ 有 session/renamed 的投影 → 用它（派生不覆盖用户的名字）', () => {
    const events = [ev({ type: 'message/user', content: '首条消息' })]
    expect(sessionTitleOf({ title: '我起的名字' }, events)).toBe('我起的名字')
    expect(sessionTitleOf({}, events)).toBe('首条消息')
  })

  it('★ 从**原始事件**取首条用户消息——压缩后的会话（fold.messages 已被重写）也要取得到', () => {
    // 压缩把 state.messages 换成 [摘要] + 最近若干条，首条用户消息在 fold 态里没了；
    // 但原始事件流里它一直在，所以派生必须读 events（判据：只给 events、不给 messages）。
    const events = [
      ev({ type: 'session/created', seq: 1 }),
      ev({ type: 'message/user', seq: 2, content: '最早的提问：为什么构建失败' }),
      ev({ type: 'compaction/summary', seq: 9, summary: '…' }),
    ]
    expect(sessionTitleOf({}, events)).toBe('最早的提问：为什么构建失败')
  })

  it('★ 取不到就不造名字（调用方回落成文件名，比显示空串诚实）', () => {
    expect(sessionTitleOf({}, [ev({ type: 'session/created' })])).toBeUndefined()
    expect(sessionTitleOf({}, [ev({ type: 'message/user', content: '\u0007  ' })])).toBeUndefined()
    expect(sessionTitleOf({ title: '' }, [ev({ type: 'message/user', content: '有内容' })]), '空 title 不算名字，继续派生').toBe('有内容')
  })
})
