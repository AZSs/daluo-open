/**
 * 桌面壳注入的最小桥（`spec/web-desktop-shell.md` AC-8）。
 *
 * 为什么要有这一层：原生目录选择只能由 Electron 主进程做（`dialog.showOpenDialog`），
 * 页面通过 preload 的 `contextBridge` 拿到它。Web 载体上这个对象**不存在**——所以检测必须是
 * 纯函数：形状不对就当作「没有桥」，绝不因为用户的 `window` 上多了个同名垃圾而崩页面。
 */
export interface 桌面桥 {
  /** 打开系统目录选择器；用户取消返回 `null`。 */
  pickDirectory(): Promise<string | null>
  /**
   * **可选能力**（`D-10`）：老 preload 没有它们 —— 所以逐个是可选的，
   * 缺了就是"这台/这一版不支持"，而不是"整个桥不可信"（那会把目录选择一起废掉）。
   */
  /** 拖入兜底通道：`text/uri-list` → 绝对路径（与主进程共用同一个解析器）。 */
  拖入路径?(uriList: string): string[]
  /** 拖入主通道：真 `File` → 路径（Electron 32 起 `File.path` 已移除）。 */
  pathForFile?(file: File): string
  /**
   * 这个桌面窗口连的是**远端**（`V-09`）：由 preload 从 `--daluo-remote` 得出，**只读布尔**。
   * 远端窗口的本机路径入口（拖入绝对路径 / 选择目录 / Finder）必须关掉。
   */
  远程?: boolean
  /**
   * 宿主平台（`darwin` / `win32` / `linux`）。页面**自绘标题栏只在 macOS 上画**：
   * 别的系统窗口控制区布局不同（帧 11 只定义了 macOS 形态），硬套会画出没有关闭按钮的窗口。
   * 老 preload 没有这个字段 ⇒ 当作非 macOS，保留系统标题栏。
   */
  平台?: string
  /** 打开一个独立的新窗口（另一个项目）。缺 = 这版壳不支持，页面不画这个入口。 */
  新窗口?(): Promise<boolean>
}

export function 取桌面桥(scope: unknown): 桌面桥 | null {
  if (typeof scope !== 'object' || scope === null) return null
  const 候选 = (scope as { daluoDesktop?: unknown }).daluoDesktop
  if (typeof 候选 !== 'object' || 候选 === null) return null
  const 选目录 = (候选 as { pickDirectory?: unknown }).pickDirectory
  if (typeof 选目录 !== 'function') return null
  const 候选2 = 候选 as Record<string, unknown>
  const 拖入 = 候选2['拖入路径']
  const 取路径 = 候选2['pathForFile']
  /**
   * 远端标记：**形状校验别把它当未知键丢掉**（`V-09`）。只认布尔值——
   * `'true'`/`1` 之类的垃圾值当作没有（缺省 = 本地），避免误关本地入口。
   */
  const 远程 = 候选2['远程']
  const 平台 = 候选2['平台']
  const 开新窗 = 候选2['新窗口']
  return {
    ...(typeof 远程 === 'boolean' ? { 远程 } : {}),
    ...(typeof 平台 === 'string' && 平台 !== '' ? { 平台 } : {}),
    ...(typeof 开新窗 === 'function'
      ? {
        新窗口: async (): Promise<boolean> => {
          try {
            const r: unknown = await (开新窗 as () => Promise<unknown>)()
            return r === true
          } catch {
            return false
          }
        },
      }
      : {}),
    ...(typeof 拖入 === 'function'
      ? {
        拖入路径: (uriList: string): string[] => {
          try {
            const r: unknown = (拖入 as (s: string) => unknown)(uriList)
            return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string' && x !== '') : []
          } catch {
            return []
          }
        },
      }
      : {}),
    ...(typeof 取路径 === 'function'
      ? {
        pathForFile: (file: File): string => {
          try {
            const r: unknown = (取路径 as (f: File) => unknown)(file)
            return typeof r === 'string' ? r : ''
          } catch {
            return ''
          }
        },
      }
      : {}),
    pickDirectory: async (): Promise<string | null> => {
      const 结果: unknown = await (选目录 as () => Promise<unknown>)()
      // 只接受非空字符串：主进程返回 null 表示取消；别的形状（数字 / 空串）一律当取消，
      // 不把非法值送进 `POST /workspace`（那会变成一条「没有这个目录」的假错误）。
      return typeof 结果 === 'string' && 结果 !== '' ? 结果 : null
    },
  }
}
