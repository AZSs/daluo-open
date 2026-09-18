import { describe, expect, it } from 'vitest'

import {
  CONTROLLED_PROMPT,
  PROMPT_MARKER_PREFIX,
  TerminalSanitizer,
  normalizeTerminalText,
} from '../../src/terminal/sanitize.ts'

/**
 * 终端输出净化器（spec/web-terminal.md；逐字移植 dsh `terminal-bash/src/sanitize.ts`）。
 *
 * 判据的输入全是**真终端会吐的字节**（颜色、清行、OSC 标题、被切断的序列、CRLF），
 * 不是随手编的字符串——这一层的价值就在这些边角上，编出来的输入证明不了什么。
 */

/** 我们那枚提示符标记（受控 bash 在每次提示符前吐的 OSC）——判据里按真实字节拼。 */
const MARKER = `\u001b]${PROMPT_MARKER_PREFIX}\u0007`

describe('TerminalSanitizer：摘掉控制序列、留下可打印文本', () => {
  it('★ 颜色/清行等 CSI 全摘掉（终端会吐 \x1b[31m 这种，页面里不能出现）', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('\u001b[31mred\u001b[0m').text).toBe('red')
    expect(s.push('\u001b[2K\u001b[1Gprogress').text).toBe('progress')
    // 双字节转义族（保存/恢复光标）也要吃掉
    expect(s.push('a\u001b7b\u001b8c').text).toBe('abc')
  })

  it('★ 被切断的序列要**跨块接着吞**（块边界与序列边界无关）', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('\u001b[3').text, '半截 CSI 不许当文本吐出来').toBe('')
    expect(s.push('1mred').text).toBe('red')
    // OSC 断在中间：连 BEL 都还没到
    const s2 = new TerminalSanitizer(64 * 1024)
    expect(s2.push('\u001b]0;my tit').text).toBe('')
    expect(s2.push('le\u0007after').text).toBe('after')
    // 块尾一个孤零零的 ESC：留到下一块再判
    const s3 = new TerminalSanitizer(64 * 1024)
    expect(s3.push('x\u001b').text).toBe('x')
    expect(s3.push('[31my').text).toBe('y')
  })

  it('★ OSC 两种终止符（BEL 与 ST）都认', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('\u001b]0;title\u0007hello').text).toBe('hello')
    const s2 = new TerminalSanitizer(64 * 1024)
    expect(s2.push('\u001b]0;title\u001b\\hello').text).toBe('hello')
  })

  it('★ 认自己那枚提示符标记：吃掉它、报 prompt、并给出标记后的尾巴', () => {
    const s = new TerminalSanitizer(64 * 1024)
    const only = s.push(MARKER)
    expect(only.text, '标记本身不是给读者看的文本').toBe('')
    expect(only.prompt, '看见了标记 = shell 回到等输入').toBe(true)
    expect(only.promptTail, '标记后还没东西').toBe('')
    // 真实流里紧跟着的是可打印提示符（bash 打完 PROMPT_COMMAND 就打印 PS1）——它算正文
    const withPrompt = s.push(CONTROLLED_PROMPT)
    expect(withPrompt.text).toBe(CONTROLLED_PROMPT)
    expect(withPrompt.prompt, '这一段里没有新标记').toBe(false)
    const again = s.push(`${MARKER}${CONTROLLED_PROMPT}`)
    expect(again.text, '同一块里又来了一个标记：标记吃掉、提示符留下').toBe(CONTROLLED_PROMPT)
    expect(again.prompt).toBe(true)
    expect(again.promptTail).toBe(CONTROLLED_PROMPT)
  })

  it('★ 行归一：CRLF / 裸 CR 都算换行、BEL 丢掉；块尾的裸 CR 要等下一块确认', () => {
    expect(normalizeTerminalText('a\r\nb\rc\u0007')).toBe('a\nb\nc')
    const s = new TerminalSanitizer(64 * 1024)
    // 进度条式输出：\r 覆盖同一行 ⇒ 我们按「一行一次」呈现
    expect(s.push('50%\r').text).toBe('50%')
    expect(s.push('100%').text, 'CRLF 的一半不能被当成两次换行').toBe('\n100%')
  })

  it('★ 超长未结束的序列是有界的（不能无限攒）', () => {
    const s = new TerminalSanitizer(64)
    s.push(`\u001b]0;${'x'.repeat(500)}`) // 没有终止符
    // 攒到上限就开始丢，直到看见终止符；之后的文本照常出来
    expect(s.push(`still-dropped\u0007after-bound`).text).toBe('after-bound')
  })

  it('★ flush：退出时只冲「还没吐出去的」，半截转义丢掉、块尾的裸 CR 补一个换行', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('last words').text, '可打印的部分当场就出去了').toBe('last words')
    expect(s.flush(), '没有挂着的，退出时不补').toBe('')
    const s2 = new TerminalSanitizer(64 * 1024)
    expect(s2.push('half\u001b[3').text).toBe('half')
    expect(s2.flush(), '半截转义丢掉，不当文本冲出来').toBe('')
    const s3 = new TerminalSanitizer(64 * 1024)
    expect(s3.push('no newline yet\r').text, '块尾裸 CR 先不吐（可能是 CRLF 的一半）').toBe('no newline yet')
    expect(s3.flush(), '进程退出了就补上这个换行').toBe('\n')
  })
})

/**
 * 变异对照走**外置脚本**（`.scratch/mutate-terminal.mjs`）：把 `sanitize.ts` 里 CSI 那支的
 * 「没结束就承接」改成「跳过 ESC 继续当文本」，再跑本文件——**跨块判据必须红**。
 * 不写在用例里是因为这里要的是「改产品源码那一行会不会被发现」，手搓一个「假的不承接」证明不了它。
 */
