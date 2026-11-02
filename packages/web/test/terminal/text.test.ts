import { describe, expect, it } from 'vitest'

import { TOKEN_BY_BASIC } from '../../src/core/ansi.ts'
import { appendText, emptyText, lineSpans, replaceText } from '../../src/terminal/text.ts'

/**
 * 管道档的**文本缓冲**判据：增量 → 「已完成的行 + 活行」，以及页面侧上限从前面丢。
 *
 * 与旧页 `termAppend` 同一套语义（`page.js` 的 `termAppend`/`termRedrawLive`）：换行切行、
 * 没换行的那一行留活行、超上限从头丢、快照整段覆盖。
 */
describe('lineSpans：一行原始文本 → 带样式的段（复用 core 的 ANSI 状态机）', () => {
  it('★ 纯文本一段；ANSI 上色映射到语义 token；\\r 原地重画、\\b 退格、ESC[K 擦行', () => {
    expect(lineSpans('hello')).toEqual([{ text: 'hello', style: {} }])
    const red = lineSpans('\x1b[31mred\x1b[0m')
    expect(red[0]?.style?.fg).toBe(TOKEN_BY_BASIC['187,0,0'])
    expect(red.some((span) => span.text === 'red')).toBe(true)
    // 进度条靠 \r 原地重画：abc 之后回到行首写 xy ⇒ 行内容 xyc（尾空格被裁掉）
    expect(lineSpans('abc\rxy').map((span) => span.text).join('')).toBe('xyc')
    // \b 退一格再写：abc\bX ⇒ abX
    expect(lineSpans('abc\bX').map((span) => span.text).join('')).toBe('abX')
    // ESC[2K 整行清掉
    expect(lineSpans('abc\x1b[2K').map((span) => span.text).join('')).toBe('')
  })

  it('空行 / 只有控制码：给空段列表（不硬造可见内容）', () => {
    expect(lineSpans('')).toEqual([])
    expect(lineSpans('\x1b[0m')).toEqual([])
  })
})

describe('appendText：增量 → 行/活行（旧页 termAppend 的同一套拆法）', () => {
  it('★ 没换行只长活行；来换行才落成已完成行；多行一次进来逐行落', () => {
    const first = appendText(emptyText(), 'motd')
    expect(first.state).toEqual({ lines: [], live: 'motd' })
    const second = appendText(first.state, ' 继续')
    expect(second.state).toEqual({ lines: [], live: 'motd 继续' })
    const third = appendText(second.state, '\nnext\n')
    expect(third.state).toEqual({ lines: ['motd 继续', 'next'], live: '' })
  })

  it('空 chunk 不改缓冲（返回同一个对象，别白重画）', () => {
    const state = { lines: ['a'], live: 'b' }
    expect(appendText(state, '').state).toBe(state)
    expect(appendText(state, '').trimmed).toBe(false)
  })

  it('超上限从头丢（先丢整行；单行本身超上限才切头），并如实回 trimmed', () => {
    const big = appendText({ lines: [], live: '' }, `${'a'.repeat(10)}\n${'b'.repeat(10)}\n${'c'.repeat(10)}`, 25)
    // 三条各 10 字符 + 换行：总 32 > 25 ⇒ 丢第一行（11）⇒ 21 ≤ 25
    expect(big.state.lines).toEqual(['b'.repeat(10)])
    expect(big.state.live).toBe('c'.repeat(10))
    expect(big.trimmed).toBe(true)
    const single = appendText({ lines: [], live: '' }, 'x'.repeat(40), 10)
    expect(single.state).toEqual({ lines: [], live: 'x'.repeat(10) })
    expect(single.trimmed).toBe(true)
    const under = appendText({ lines: [], live: '' }, 'abc\n', 100)
    expect(under.trimmed).toBe(false)
    expect(under.state).toEqual({ lines: ['abc'], live: '' })
  })
})

describe('replaceText：快照帧整段覆盖（重连/重开幂等）', () => {
  it('★ 旧内容不保留：整段替换成快照那一段', () => {
    const stale = { lines: ['旧的一行', '旧的二行'], live: '旧活行' }
    const replaced = replaceText('滚\n回来\n', undefined)
    expect(replaced.state.lines).toEqual(['滚', '回来'])
    expect(replaced.state.live).toBe('')
    // 与 stale 无关（快照是服务端真相，不在旧内容上叠加）
    expect(stale.lines).toEqual(['旧的一行', '旧的二行'])
  })
})
