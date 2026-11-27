/**
 * 桌面壳的纯决策（`spec/web-desktop-shell.md` 决策 4）：导航锁、外链归属、一次性收尾。
 *
 * 与 Electron 分开的理由同 `carrier.ts`：这些规则错了不会让窗口白屏，而是**把页面带离本应用**
 * （导航锁失效 = 任意网页在握着 bash 权限的进程里执行），所以要有配阴性样本的单测。
 */
import { 是桌面请求 } from './carrier.ts'

/** 只允许留在本应用 origin 内（`will-navigate` / `will-redirect` 用）。 */
export function 允许导航(url: string): boolean {
  try {
    return 是桌面请求(new URL(url))
  } catch {
    return false
  }
}

/** 该不该交给系统浏览器（`http(s)` 外链）；`file:` / `javascript:` 之类一律不交。 */
export function 该交给系统浏览器(url: string): boolean {
  try {
    const 协议 = new URL(url).protocol
    return 协议 === 'http:' || 协议 === 'https:'
  } catch {
    return false
  }
}

/**
 * 把异步收尾包成**只执行一次**（AC-6）：退出流程会被 `before-quit` / 窗口全关 / second-instance
 * 多条路径触发，重复 dispose 会让 `close()` 里的单写者收口跑两遍（SSE 断开两次、子进程收两轮）。
 */
export function 一次性收尾(收尾: () => Promise<void>): () => Promise<void> {
  let 已跑: Promise<void> | undefined
  return () => {
    if (已跑 !== undefined) return 已跑
    已跑 = 收尾()
    return 已跑
  }
}

/**
 * IPC 发送方校验（`spec/web-desktop-shell.md` AC-9）：只接受**主窗口顶层文档**发起的调用。
 *
 * 为什么不是「能收到就信」：原生目录对话框会把用户选中的绝对路径带回来，而这个进程里有 bash 写权限。
 * 别的窗口、子框架、或被导航走的页面都不该有这个能力——所以发送者 id 与文档 URL 两道都查。
 */
export function 可信调用(
  input: {
    发送者: number
    文档地址: string
    /**
     * 发送方是不是**顶层 frame**（`U-32` 审查 P1-3）：只有顶层文档算数 ——
     * 子 iframe 与主窗口共享 webContents id，只比 id 等于「子 frame 也能弹原生对话框」。
     * 缺省 `true` 是为了老调用点（它们没有 frame 概念）；主进程侧必须显式传。
     */
    顶层frame?: boolean
  },
  主窗口: { webContentsId: number },
): boolean {
  if (input.顶层frame === false) return false
  return input.发送者 === 主窗口.webContentsId && 允许导航(input.文档地址)
}
