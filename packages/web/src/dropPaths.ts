/**
 * 拖入的**绝对路径**怎么进输入框（`spec/web-desktop-shell.md` 决策 17，`D-10`）。
 *
 * **为什么是纯函数**：这是「同名两份实现必然漂」的典型位置 —— Web 载体上没有桥（拿不到真实路径，
 * 只能走上传），桌面载体上有。判定与拼接放进纯函数，判据能同时喂「有桥/没桥」两种世界。
 */
import { 取桌面桥 } from './desktopBridge.ts'

/**
 * 从一次拖拽里取**绝对路径**（桌面载体）。
 *
 * 两条通道，主通道优先：
 * 1. 真 `File` → `桥.pathForFile(file)`（Electron 32 起 `File.path` 已移除，官方替代是 `webUtils`）；
 * 2. 兜底：`text/uri-list` → `桥.拖入路径(uri)`。
 *
 * **只在桌面载体上返回非空**；Web 载体返回空数组，调用方据此走原来的「上传」路径 ——
 * 也就是说**浏览器行为一个字不变**。
 */
export function 拖入绝对路径(
  输入: {
    文件们: readonly File[]
    uriList: string
  },
  scope: unknown = typeof window === 'undefined' ? undefined : window,
): string[] {
  const 桥 = 取桌面桥(scope)
  if (桥 === null) return []
  // **远端窗口不返回本机路径**（`V-09` AC-1）：本机绝对路径对远端 run 无意义、还会被当路径发给远端。
  // 返回空数组 ⇒ 调用方回落到原有的「上传」路径——这是正确行为，不是拒绝。
  if (桥.远程 === true) return []
  const 出: string[] = []
  for (const f of 输入.文件们) {
    const p = 桥.pathForFile?.(f) ?? ''
    if (p !== '') 出.push(p)
  }
  if (出.length === 0 && 桥.拖入路径 !== undefined) 出.push(...桥.拖入路径(输入.uriList))
  // 去重但保序（同一次拖拽里文件与 uri-list 可能都给了同一份）
  return [...new Set(出)]
}

/**
 * 把路径追加到输入框文本：每行一条，**前面留空行**（避免和前一句粘在一起）。
 * 已经是最后一句里的路径就不重复追加（拖两次同一个文件不该出现两行）。
 */
export function 追加路径(旧: string, 路径们: readonly string[]): string {
  const 已有 = new Set(旧.split(/\r?\n/u).map((l) => l.trim()))
  const 新的 = 路径们.map((p) => p.trim()).filter((p) => p !== '' && !已有.has(p))
  if (新的.length === 0) return 旧
  const 前缀 = 旧 === '' || 旧.endsWith('\n') ? 旧 : `${旧}\n`
  return `${前缀}${新的.join('\n')}\n`
}
