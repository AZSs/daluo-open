/**
 * **窗口槽**（`D-18` 多窗口）：一个窗口 = 一份 session 分区 + 一份 host + 一个 BrowserWindow。
 *
 * ## 为什么每窗口一份 host（用户 2026-11-28 拍板）
 *
 * 「每窗口一个项目」只有在**各自有独立 workspace** 时才成立。而 workspace 根是服务端启动时定的
 * （`activeRoot` 是 `createDaluoFetch` 工厂内的 `let`），所以两个窗口要开两个不同项目，
 * 就必须**两个 host**。代价如实记：内存与启动成本翻倍（各自 LSP/MCP）。
 *
 * ## 为什么每窗口一份 `session` 分区
 *
 * `protocol.handle` 是**按 session 注册**的。同一个 `defaultSession` 上注册两次，后一个会覆盖前一个 ——
 * 于是所有窗口的 `app://` 请求都会打到同一份 host（两个窗口就都看同一个项目了）。
 * `session.fromPartition('persist:win-N')` 各有一份 handler，才真能各走各的 host。
 *
 * ## 生命周期（用户选 (a)：关窗**立刻**收那份 host）
 *
 * `dispose()` 幂等：关窗、退出、装配失败三条路都会调它。
 */
import { session, BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

import { 桌面请求 } from './carrier.ts'

export interface 窗口槽依赖 {
  /** 已有窗口的序号（用来派生稳定的分区名与标题）。 */
  readonly 序号: number
  /** 前端产物目录（`webUiDir()`）。 */
  readonly webDir: string
  /** 壳资源（图标等）。 */
  readonly 资源: { 图标Icns: string; 图标Png: string; preload: string }
  /** 造 host（`createDesktopHost` 的注入版：判据用假实现）。 */
  readonly 造host: () => Promise<{ fetch(request: Request): Promise<Response>; dispose(): Promise<void> }>
  /** 造窗口（Electron 的 `new BrowserWindow`，测试注入假实现）。 */
  readonly 造窗: (opts: BrowserWindowConstructorOptions) => BrowserWindow
  /** 窗口状态（x/y/w/h/maximized）——由调用方算好（它懂屏幕与落盘）。 */
  readonly 窗口选项?: BrowserWindowConstructorOptions
  /** 页面地址（缺省 `app://daluo/`）。 */
  readonly 地址?: string
  /**
   * 这个窗口连的是**远端**（`D-19` 远程入口 / 远端 client 的 `V-09` 边界）。
   * 只影响「本机路径入口」的判定与 preload 的一个只读标记，不影响协议/窗口装配。
   */
  readonly 远程?: boolean
}

export interface 窗口槽 {
  readonly 序号: number
  /** 这个窗口专属的分区名（`persist:win-N`）。 */
  readonly 分区: string
  readonly 窗口: BrowserWindow
  readonly host: { fetch(request: Request): Promise<Response>; dispose(): Promise<void> }
  /** 幂等：只收一次（关窗 / 退出 / 装配失败都走它）。 */
  dispose(): Promise<void>
}

/** 分区名：`persist:` 前缀让它跨重启保留（cookie/缓存不每次丢）。 */
export function 分区名(序号: number): string {
  return `persist:win-${String(序号)}`
}

/**
 * 造一个窗口槽。
 *
 * 注意顺序：**先造 host、再注册协议、最后开窗口** —— 窗口一开始加载时 handler 必须已经就绪，
 * 否则会撞上「没有为 app:// 注册 handler」（页面白屏，而错误只在主进程日志里）。
 */
export async function 造窗口槽(依赖: 窗口槽依赖): Promise<窗口槽> {
  const 分区 = 分区名(依赖.序号)
  const 该分区 = session.fromPartition(分区)

  // ① 先注册协议（只服务自己；非 app:// 一律拒，见 carrier 的 `桌面请求` 契约）
  const host = await 依赖.造host()
  let handled = false
  let 窗口: BrowserWindow
  try {
    该分区.protocol.handle('app', async (request: Request): Promise<Response> => {
      const 内部 = 桌面请求(request)
      if (内部 === null) return new Response('forbidden', { status: 403 })
      return host.fetch(内部)
    })
    handled = true

    // ② 再开窗口（带上这个分区）
    窗口 = 依赖.造窗({
      ...(依赖.窗口选项 ?? {}),
      webPreferences: {
        preload: 依赖.资源.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        session: 该分区,
        // 远端窗口给 preload 一个只读标记（页面据此禁用「本机路径」入口）；本地窗口保持逐字不变。
        ...(依赖.远程 === true ? { additionalArguments: ['--daluo-remote'] } : {}),
      },
    })
  } catch (error) {
    // 装配半路失败：返回对象里的幂等 dispose 还不存在，必须在这里回滚，且原错误优先抛回。
    if (handled) {
      try {
        该分区.protocol.unhandle('app')
      } catch {
        // 注销失败不能掩盖原始装配错误
      }
    }
    try {
      await host.dispose()
    } catch {
      // 收尾失败也不能掩盖原始装配错误
    }
    throw error
  }

  let 已收: Promise<void> | undefined
  return {
    序号: 依赖.序号,
    分区,
    窗口,
    host,
    dispose(): Promise<void> {
      // **幂等**：三条路都会调；重复 dispose 会让 host 的收尾跑两遍（SSE 断两次、子进程收两轮）
      if (已收 !== undefined) return 已收
      已收 = (async (): Promise<void> => {
        try {
          该分区.protocol.unhandle('app')
        } catch {
          // 没注册上（装配半路失败）也允许收
        }
        await host.dispose()
      })()
      return 已收
    },
  }
}

/** 远端窗口尝试用本机 Finder 时的说明（`V-09` AC-3）。 */
export const 远端Finder提示 = '远端项目不能在本机 Finder 中打开'

/** 找不到聚焦窗口对应的槽时的说明（fail-closed：不确定就不揭示）。 */
export const 未知窗口提示 = '无法确定这个窗口是不是远端：为安全起见不在本机 Finder 中打开'

/**
 * 聚焦窗口的槽能不能用**本机 Finder** 揭示项目（纯函数，`V-09` AC-3）。
 *
 * 远端窗口的项目在远端机器上，本机 `showItemInFolder` 揭示的是本机（错的）路径；
 * 这里只做判定与文案，`main.ts` 负责弹框——可测策略不写在 Electron 分支里。
 */
export function 可揭示本机项目(
  槽: { 远程?: boolean } | undefined,
): { ok: true } | { ok: false; message: string } {
  // **fail-closed**：找不到槽（例如聚焦的是启动窗/未知窗口）就不揭示——不确定是否远端时按远端口径拒绝。
  if (槽 === undefined) return { ok: false, message: 未知窗口提示 }
  if (槽.远程 === true) return { ok: false, message: 远端Finder提示 }
  return { ok: true }
}
