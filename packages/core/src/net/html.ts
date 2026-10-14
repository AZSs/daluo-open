/**
 * HTML → 文本最小化（spec/web-fetch.md）：尽力而为，非解析器。
 * 去 script/style/注释 → **保住 `<pre>` 的空白** → 去标签 → 折叠空白 → 解码 5 个基本实体。
 *
 * **`<pre>` 为什么要单独保**（`G2-03`）：它是 HTML 里**唯一**在渲染时真的保留空白的元素 ——
 * 代码示例、目录树、ASCII 图、对齐过的表格都在里面。此前所有 `\s+` 一律折成一个空格，
 * 于是"读网页拿到一段代码"这条最常见的用法**拿到的是被压成一行的代码**（缩进全丢，
 * 模型再据此改代码就是照着错格式改）。
 *
 * **行内 `<code>` 为什么不一并保**：浏览器在行内同样**折叠**空白（`<code>` 的保留语义只在
 * `<pre>` 里成立）—— 替它保留空白反而是**造出正文里没有的格式**。这里只按浏览器真实渲染走。
 */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  /**
   * ① 先把每个 `<pre>…</pre>`（含 `<pre><code>`）**挖出来**存进数组，正文里留一个占位符：
   *    - 里面只去标签、解实体，**不折叠空白**（那是它的全部意义）；
   *    - 占位符用 `\u0000` 包裹的编号（正常 HTML 正文里不会出现 NUL；挖完之后正文才折叠空白，
   *      所以占位符不会被折成一团）。
   */
  const 块们: string[] = []
  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_整个, 内: string) => {
    块们.push(解码实体(内.replace(/<[^>]+>/g, '')))
    return `\u0000PRE${块们.length - 1}\u0000`
  })
  s = 解码实体(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
  // ② 把块换回去：前后各留一个换行（它与正文是两段不同的东西），块内逐字保留
  return s.replace(/\u0000PRE(\d+)\u0000/g, (_整个, i: string) => `\n${块们[Number(i)] ?? ''}\n`).trim()
}

/** 5 个基本实体（够用就好：这不是解析器）。 */
function 解码实体(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}
