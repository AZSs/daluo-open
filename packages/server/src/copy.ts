/** 最小 HTML 转义（只用于服务端注入的静态文本；页面渲染一律 textContent）。 */
export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
