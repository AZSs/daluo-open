import { describe, expect, it } from 'vitest'

import {
  CONTROLLED_PROMPT,
  PROMPT_MARKER_PREFIX,
  SENTINEL_MARKER_PREFIX,
  TerminalSanitizer,
  normalizeTerminalText,
} from '../src/sanitize.ts'

/**
 * 终端输出净化器（spec/web-terminal.md；逐字移植 dsh `terminal-bash/src/sanitize.ts`）。
 *
 * 判据的输入全是**真终端会吐的字节**（颜色、清行、OSC 标题、被切断的序列、CRLF），
 * 不是随手编的字符串——这一层的价值就在这些边角上，编出来的输入证明不了什么。
 */

/** 我们那枚提示符标记（受控 bash 在每次提示符前吐的 OSC）——判据里按真实字节拼。 */
const MARKER = `\u001b]${PROMPT_MARKER_PREFIX}\u0007`

describe('TerminalSanitizer：摘掉渲染层不认识的控制序列，留下颜色与可打印文本', () => {
  it('★ 2026-09-18 翻面：**颜色与擦行留下**（页面要按段上色），光标寻址/清屏照旧摘掉', () => {
    // 用户口径「终端要这种真实的哦」：上色与 `ESC[K` 是渲染层认识的（ansi.ts 逐行重放），
    // 光标寻址（`ESC[2K`/`ESC[1G` 这类要屏幕模型才有意义）与双字节转义族仍要摘掉。
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('\u001b[31mred\u001b[0m').text, 'SGR 原样留下（含复位码）').toBe('\u001b[31mred\u001b[0m')
    expect(s.push('\u001b[K').text, '擦到行尾也留下').toBe('\u001b[K')
    expect(s.push('\u001b[2K\u001b[1Gprogress').text, '擦整行留下、光标定位（要屏幕模型）摘掉').toBe('\u001b[2Kprogress')
    expect(s.push('a\u001b7b\u001b8c').text, '双字节转义族也摘').toBe('abc')
  })

  it('★ 被切断的序列要**跨块接着吞**（块边界与序列边界无关）', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('\u001b[3').text, '半截 CSI 不许当文本吐出来').toBe('')
    expect(s.push('1mred').text, '拼上之后**整条**出来（一个字节都不少）').toBe('\u001b[31mred')
    // OSC 断在中间：连 BEL 都还没到
    const s2 = new TerminalSanitizer(64 * 1024)
    expect(s2.push('\u001b]0;my tit').text).toBe('')
    expect(s2.push('le\u0007after').text).toBe('after')
    // 块尾一个孤零零的 ESC：留到下一块再判
    const s3 = new TerminalSanitizer(64 * 1024)
    expect(s3.push('x\u001b').text).toBe('x')
    expect(s3.push('[31my').text, '拼上之后整条 SGR 出来').toBe('\u001b[31my')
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

  it('★ 哨兵带本次 send 的 token：吃掉标记并原样报出 token（归属判定用）', () => {
    const s = new TerminalSanitizer(64 * 1024)
    const 块 = s.push(`\u001b]${SENTINEL_MARKER_PREFIX}42\u0007after`)
    expect(块.text).toBe('after')
    expect(块.sentinel).toBe(true)
    expect(块.sentinelTokens, 'token 必须原样保留，不能被前缀吞掉').toEqual(['42'])
    expect(块.sentinelOffsets, '哨兵在净化文本里的偏移要带上（切“哨兵之后”的正文用）').toEqual([0])
    const 多枚 = s.push(`\u001b]${SENTINEL_MARKER_PREFIX}43\u0007A\u001b]${SENTINEL_MARKER_PREFIX}44\u0007B`)
    expect(多枚.sentinelTokens, '同块多枚都要保留（后一枚不能覆盖真哨兵）').toEqual(['43', '44'])
    expect(多枚.sentinelOffsets).toEqual([0, 1])
    expect(多枚.text.slice(多枚.sentinelOffsets![1]!), '第二枚哨兵之后只剩 B').toBe('B')
    const crlf = s.push(`A\r\n\u001b]${SENTINEL_MARKER_PREFIX}45\u0007B-CODE\r\n`)
    expect(crlf.text).toBe('A\nB-CODE\n')
    expect(crlf.sentinelOffsets).toEqual([2])
    expect(crlf.text.slice(crlf.sentinelOffsets![0]!), 'CRLF 归一后切点也要准，不能丢 B 首字符').toBe('B-CODE\n')
  })

  it('★ 行归一：**CRLF 算换行、裸 CR 留着**（行内重画）、BEL 丢掉；块尾的 CR 要等下一块确认', () => {
    // 翻面（2026-09-18）：裸 CR 不再变成换行——渲染层要拿它做「回行首重画」（进度条的命根子）。
    // 模型那一侧的行式契约另有其人（工具结果），这里只服务页面。
    expect(normalizeTerminalText('a\r\nb\rc\u0007')).toBe('a\nb\rc')
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('50%\r').text, '块尾的 CR 先不判（可能是 CRLF 的一半）').toBe('50%')
    expect(s.push('100%').text, '下一块不是换行 ⇒ 那个 CR 是行内重画，原样留下').toBe('\r100%')
    const s2 = new TerminalSanitizer(64 * 1024)
    s2.push('50%\r')
    expect(s2.push('\nnext').text, '下一块是换行 ⇒ 这个 CR 是 CRLF 的一半，合成一个换行').toBe('\nnext')
  })

  it('★ 超长未结束的序列是有界的（不能无限攒）', () => {
    const s = new TerminalSanitizer(64)
    s.push(`\u001b]0;${'x'.repeat(500)}`) // 没有终止符
    // 攒到上限就开始丢，直到看见终止符；之后的文本照常出来
    expect(s.push(`still-dropped\u0007after-bound`).text).toBe('after-bound')
  })

  it('★ flush：退出时只冲「还没吐出去的」，半截转义丢掉、挂着的 CR 原样吐出（不凭空补行）', () => {
    const s = new TerminalSanitizer(64 * 1024)
    expect(s.push('last words').text, '可打印的部分当场就出去了').toBe('last words')
    expect(s.flush(), '没有挂着的，退出时不补').toBe('')
    const s2 = new TerminalSanitizer(64 * 1024)
    expect(s2.push('half\u001b[3').text).toBe('half')
    expect(s2.flush(), '半截转义丢掉，不当文本冲出来').toBe('')
    const s3 = new TerminalSanitizer(64 * 1024)
    expect(s3.push('no newline yet\r').text, '块尾裸 CR 先不吐（可能是 CRLF 的一半）').toBe('no newline yet')
    expect(s3.flush(), '进程退出了就把挂着的 CR 吐出来——它是行内语义，**不补换行**（补了凭空多一行）').toBe('\r')
  })
})

/**
 * 变异对照走**外置脚本**（`.scratch/mutate-terminal.mjs`）：把 `sanitize.ts` 里 CSI 那支的
 * 「没结束就承接」改成「跳过 ESC 继续当文本」，再跑本文件——**跨块判据必须红**。
 * 不写在用例里是因为这里要的是「改产品源码那一行会不会被发现」，手搓一个「假的不承接」证明不了它。
 */
