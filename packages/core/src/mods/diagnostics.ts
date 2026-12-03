/**
 * 插件来源诊断文本的**单行净化**。
 *
 * 插件文件名、manifest.name、MCP server 名都可能带 ESC/换行等控制字符；它们会进
 * `console.warn` / TUI / issue 列表。原样输出可伪造日志行或注入终端序列。
 * 这里只做两件事：控制字符压成空格、折叠空白、截断；正常文案逐字不变。
 */
export function 诊断单行(s: string, max = 240): string {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  let cut = t.slice(0, max)
  // 不把代理对切一半（否则会产出孤立代理）
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}…`
}
