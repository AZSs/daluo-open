/** 最小 HTML 转义（只用于服务端注入的静态文本；页面渲染一律 textContent）。 */
export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/**
 * 属性值转义：`escapeHtml` 只覆盖文本节点需要的那三个字符（`& < >`），
 * 而写进 `src="..."` 时**引号同样能提前闭合并注入属性**。注册表侧已经拒了引号/尖括号/空白，
 * 这里是模板拼接层的最后一道——两道都成立才叫门，只靠一道就是「另一个调用方忘转义」的伏笔。
 *
 * 旧页面骨架（`./ui/html.ts`）与 Vite 产物注入（`./web.ts`）**共用这一份**：同一类门
 * 抄两份就会漂（`static.ts` 里 URL 路径门那条纪律同理）。
 */
export function escapeAttr(text: string): string {
  return escapeHtml(text).replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}
