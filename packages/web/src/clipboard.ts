/**
 * 复制文本到剪贴板（带旧式兜底）。
 *
 * `navigator.clipboard` 在非安全上下文、无用户手势、或浏览器策略下会拒；这时用隐藏 textarea +
 * `document.execCommand('copy')` 兜一次（仍是同步用户手势内的调用）。两者都失败返回 false——
 * 调用方如实显示「复制失败」，不假装成功。
 */
export async function 复制文本(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 落到旧式兜底
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', 'readonly')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
