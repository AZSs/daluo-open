/**
 * 文件身份的判定层（`spec/web-desktop-shell.md` 决策 16，`D-10`）。
 *
 * 三件事：**在 Finder 中显示**、**用本机应用打开**、**从 Finder 拖进来拿到真实路径**。
 * 前两件都要过一道**路径闸**——不做的话，页面上一段脚本就能让应用「用本机应用打开 /etc/xxx」
 * 或把任意路径的父目录弹到 Finder 里。**闸的语义与其它工具一致：只认工作区之内。**
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'

/**
 * 目标是否落在根之内。`根` 与 `目标` 都按 `resolve` 归一（`..` 会被吃掉），
 * 然后用**相对路径**判：相对结果是 `..` 开头或绝对路径（跨盘符）就算出界。
 *
 * 为什么不用 `startsWith(根 + sep)`：那条在大小写不敏感的文件系统上会把 `/A/b` 与 `/a/b` 判成不同，
 * 而这里要的是「语义上在里头」；`relative` 已经处理了分隔符与 `..`。
 */
export function 在界内(根: string, 目标: string, 真身?: { 根?: string; 目标?: string }): boolean {
  /**
   * **软链要穿透后再判**（`U-32` 审查 P2）：`/repo/link -> /etc` 时，字面路径在界内、
   * 真身却在界外。纯函数不碰 `fs`，所以真身由调用方用 `realpath` 取好传进来（取不到就不传）。
   */
  const 基线 = resolve(真身?.根 ?? 根)
  const 目标基 = 真身?.目标 ?? 目标
  const 绝对 = isAbsolute(目标基) ? resolve(目标基) : resolve(基线, 目标基)
  const 相对 = relative(基线, 绝对)
  if (相对 === '') return true
  return !相对.startsWith(`..${sep}`) && 相对 !== '..' && !isAbsolute(相对)
}

/** 「在 Finder 中显示」能不能做：要出界就拒（并且说清拒绝的是哪个路径）。 */
export function 可揭示(
  根: string,
  目标: string,
  真身?: { 根?: string; 目标?: string },
): { ok: true; 路径: string } | { ok: false; 原因: string } {
  const 绝对 = isAbsolute(目标) ? resolve(目标) : resolve(resolve(根), 目标)
  if (!在界内(根, 绝对, 真身)) return { ok: false, 原因: `不在工作区内：${绝对}` }
  return { ok: true, 路径: 绝对 }
}

/**
 * 从拖拽的 `text/uri-list` 里取文件路径（`D-10` 的**兜底通道**）。
 *
 * 主通道是 `webUtils.getPathForFile(file)`；但那条在 Electron 版本差异下未必可用，
 * 而 Finder 拖进来的 `text/uri-list` 里就是 `file://` URL —— 多一条兜底通道，少一类"拖进来没反应"。
 *
 * 只认 `file://` 且**必须是绝对路径**；其它 scheme（http/data/javascript）一律**丢掉**——
 * 拖一个链接进来不该变成"打开某个远程资源"。
 */
export function 解析拖入路径(uriList: string): string[] {
  const 出: string[] = []
  for (const 行 of uriList.split(/\r?\n/u)) {
    const 干净 = 行.trim()
    if (干净 === '' || 干净.startsWith('#')) continue
    if (!干净.toLowerCase().startsWith('file://')) continue
    try {
      const u = new URL(干净)
      /**
       * **`file://` 带主机名不是本地路径**（`U-32` 审查 P2）：`file://evil.com/etc/passwd`
       * 的 pathname 是 `/etc/passwd`，直接取就等于把「远端主机上的路径」当成本机路径处理。
       * 只认空 host 与 `localhost`（macOS Finder 拖拽给的是空 host）。
       */
      if (u.hostname !== '' && u.hostname.toLowerCase() !== 'localhost') continue
      const 路径 = decodeURIComponent(u.pathname)
      if (路径 === '' || 路径 === '/') continue // 拖整个磁盘根没有意义
      出.push(路径)
    } catch {
      // 坏 URL 丢掉（不是错误：拖拽里常混着别的格式）
    }
  }
  return 出
}
