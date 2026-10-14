import { describe, expect, it } from 'vitest'

import { htmlToText } from '../../src/net/html.ts'

/**
 * HTML → 文本（`G2-03`，spec/web-fetch.md 演进节）：**保住 `<pre>` 的空白**。
 *
 * 缺口：所有 `\s+` 一律折成一个空格 ⇒ `<pre>` 里的代码/目录树/ASCII 图**被压成一行**，
 * 而「读网页拿到一段代码」正是 `web_fetch` 最常见的用法（模型再照着一行挤在一起的代码改，
 * 就是照着错格式改）。消费方：`web_fetch`（`text/html` 走 `htmlToText`）。
 */

describe('htmlToText：保住 `<pre>` 的空白（G2-03）', () => {
  it('★ `<pre>` 里的换行与缩进**逐字保留**（这是它存在的全部意义）', () => {
    const html = '<p>看这段：</p><pre>function f() {\n    if (x) {\n        return 1;\n    }\n}</pre><p>完</p>'
    const 文本 = htmlToText(html)
    expect(文本).toContain('function f() {\n    if (x) {\n        return 1;\n    }\n}')
    expect(文本, '正文照旧被折叠/去标签').toContain('看这段：')
    expect(文本).not.toContain('<p>')
  })

  it('★ `<pre><code>`（最常见的那种代码块）也保：标签去掉、空白留下', () => {
    const html = '<pre><code>a\n  b\n    c</code></pre>'
    expect(htmlToText(html)).toBe('a\n  b\n    c')
  })

  it('★ 行内 `<code>` **不**特殊对待（浏览器在行内同样折叠空白 —— 替它保留是造出假的格式）', () => {
    expect(htmlToText('<p>用 <code>npm   run   build</code> 跑</p>')).toBe('用 npm run build 跑')
  })

  it('★ 零回归：普通正文照旧去标签 + 折叠空白 + 解基本实体', () => {
    expect(htmlToText('<div> 甲 &amp; 乙\n\n 丙 </div>')).toBe('甲 & 乙 丙')
    expect(htmlToText('<!-- 藏起来 --><p>可见</p>')).toBe('可见')
    expect(htmlToText('<script>var x = 1;</script><style>p{color:red}</style><p>只剩我</p>')).toBe('只剩我')
  })

  it('★ 多个 `<pre>` 各自保留，且与正文**分开**（不会被拼成一坨）', () => {
    const 文本 = htmlToText('<pre>一\n  二</pre><p>中间</p><pre>三\n  四</pre>')
    expect(文本).toContain('一\n  二')
    expect(文本).toContain('中间')
    expect(文本).toContain('三\n  四')
    expect(文本.indexOf('一')).toBeLessThan(文本.indexOf('中间'))
    expect(文本.indexOf('中间')).toBeLessThan(文本.indexOf('三'))
  })

  it('★ `<pre>` 里的实体也解，但**换行/缩进不动**（`&nbsp;` 变普通空格：它不是缩进的来源）', () => {
    const 文本 = htmlToText('<pre>a &lt;b&gt;\n&nbsp;&nbsp;缩进</pre>')
    expect(文本).toContain('a <b>')
    expect(文本).toContain('\n  缩进')
  })
})
