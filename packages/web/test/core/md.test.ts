import { describe, expect, it } from 'vitest'

import { mdInline, mdParse } from '../../src/core/md.ts'

/**
 * 对话区呈现（spec/web-ui.md 决策 5）：assistant 文本走 Markdown 子集（迁移自
 * `packages/server/test/ui-markdown.test.ts`；旧判据按 `md-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 判据直接 import 页面用的同一份模块，于是「页面上的解析行为」与「这里断言的行为」是同一份
 * 字节——不靠「另写一份等价实现」来自证（那种自证会漂移）。
 */
describe('对话区：Markdown 子集（spec/web-ui.md 决策 5）', () => {
  it('★ 块级：标题按层级、列表分有序无序、引用/分隔线成块', () => {
    const blocks = mdParse(
      ['# 一级', '#### 四级', '', '- 甲', '- 乙', '', '1. 第一步', '2. 第二步', '', '> 引用一句', '', '---'].join('\n'),
    )
    expect(blocks.map((b) => b.kind)).toEqual(['h', 'h', 'ul', 'ol', 'quote', 'hr'])
    expect(blocks[0]).toMatchObject({ kind: 'h', level: 1 })
    expect(blocks[1]).toMatchObject({ kind: 'h', level: 4 })
    expect(blocks[2]!.items!.length).toBe(2)
    expect(blocks[3]!.items!.length).toBe(2)
    // 井号后面没空格不算标题（`#hashtag` 是正文）
    expect(mdParse('#hashtag')[0]).toMatchObject({ kind: 'p' })
  })

  it('★ 围栏代码：带语言标签，且**块内不解析行内**（代码就是代码）', () => {
    const blocks = mdParse(['```ts', 'const a = **不是粗体**', '```'].join('\n'))
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'code', lang: 'ts', text: 'const a = **不是粗体**' })
    expect(blocks[0]!.inline).toBeUndefined()
  })

  it('★ 未闭合的围栏吃到结尾——**不丢内容**（模型流式输出经常来不及收尾）', () => {
    const blocks = mdParse(['说明：', '', '```', 'line1', 'line2'].join('\n'))
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'code'])
    expect(blocks[1]!.text).toBe('line1\nline2')
  })

  it('★ 行内：代码 / 粗体 / 斜体；相邻纯文本合并成一段（DOM 节点不碎成一地）', () => {
    expect(mdInline('a **b** c')).toEqual([
      { t: 'text', v: 'a ' },
      { t: 'b', v: 'b' },
      { t: 'text', v: ' c' },
    ])
    expect(mdInline('混合 **粗** 与 *斜* 与 `码`')).toEqual([
      { t: 'text', v: '混合 ' },
      { t: 'b', v: '粗' },
      { t: 'text', v: ' 与 ' },
      { t: 'i', v: '斜' },
      { t: 'text', v: ' 与 ' },
      { t: 'code', v: '码' },
    ])
  })

  it('★ 落单的反引号当普通字符：不能吃掉后面一整段（旧实现在这里会吞内容）', () => {
    expect(mdInline('cost is 5` here')).toEqual([{ t: 'text', v: 'cost is 5` here' }])
  })

  it('★ 链接只认 http/https：javascript:/data: **不生成 href**，但目标原样留在文本里', () => {
    expect(mdInline('[站点](https://example.com/a)')).toEqual([
      { t: 'a', v: '站点', href: 'https://example.com/a' },
    ])
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', './rel.md']) {
      const segs = mdInline(`[点我](${bad})`)
      expect(segs.some((s) => s.href !== undefined), `${bad} 不得产出 href`).toBe(false)
      // 内容不丢：目标作为纯文本可见（不给出站面，也不偷偷吞掉）
      expect(segs.map((s) => s.v).join('')).toContain('点我')
    }
  })

  it('★ 空白/纯空白 → 零块（页面据此不留空气泡）', () => {
    expect(mdParse('')).toEqual([])
    expect(mdParse('   \n\n  \n')).toEqual([])
  })
})

/**
 * GFM 表格形态（迁移自 `packages/server/test/ui.test.ts` 判据 31；旧判据按 `md-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。钉：对齐由分隔行定义、列数按分隔行
 * 截/补、单元格里仍走行内、散文里的竖线不是表格、段落接表格必须断开。
 */
type Seg = { t: string; v: string }
type Block = { kind: string; head?: Seg[][]; align?: string[]; rows?: Seg[][][]; inline?: Seg[] }

describe('Markdown 块解析：GFM 表格（md-core）', () => {
  it('★ GFM 表格：对齐 / 列数按分隔行 / 单元格走行内 / 散文竖线不误判 / 段落断开', () => {
    const core: { mdParse: (t: string) => Block[] } = { mdParse: mdParse as (t: string) => Block[] }
    const text = (segs: Seg[]): string => segs.map((x) => x.v).join('')

    // 基本形态 + 对齐（分隔行定义列数与对齐）
    const t1 = core.mdParse('| 名字 | 数量 |\n| --- | ---: |\n| 甲 | 2 |')
    expect(t1.length).toBe(1)
    expect(t1[0]!.kind, '三段应当解析成**一个**表格块').toBe('table')
    expect(t1[0]!.align).toEqual(['', 'right'])
    expect(t1[0]!.head!.map(text)).toEqual(['名字', '数量'])
    expect(t1[0]!.rows!.map((r) => r.map(text))).toEqual([['甲', '2']])

    // 居中 / 左对齐
    expect(core.mdParse('| a |\n| :--: |\n| 1 |')[0]!.align).toEqual(['center'])
    expect(core.mdParse('| a |\n| :-- |\n| 1 |')[0]!.align).toEqual(['left'])

    // 列数按**分隔行**对齐：多的截掉、少的补空（GFM 口径）
    const ragged = core.mdParse('| a | b | c |\n| - | - |\n| 1 |')
    expect(ragged[0]!.head!.length, '表头多出的列按分隔行截掉').toBe(2)
    expect(ragged[0]!.rows![0]!.map(text), '缺的列补空').toEqual(['1', ''])

    // 单元格里仍然走行内（粗体在前几十行里就有）
    expect(core.mdParse('| **粗** |\n| - |')[0]!.head![0]!.some((x) => x.t === 'b'), '单元格内行内格式照常').toBe(true)

    // **阳性对照**：散文里出现竖线（没有分隔行）**不是**表格——只看竖线就会把这类文本吃掉
    const prose = core.mdParse('a | b 这种写法\n下一行也有 | 竖线')
    expect(prose.length).toBe(1)
    expect(prose[0]!.kind).toBe('p')
    // 段落后面接表格：段落必须在这里断开（否则表格被吞进段落文本里）
    const split = core.mdParse('上面是正文\n| a |\n| - |\n| 1 |')
    expect(split.map((b) => b.kind)).toEqual(['p', 'table'])
  })
})
