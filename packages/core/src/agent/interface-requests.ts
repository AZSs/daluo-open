/**
 * **界面请求流**（GitHub issue #89 的「模型主动请求打开」通道，spec/open-file-request.md）。
 *
 * **要解决什么**：模型在回复里说「看 `packages/x.ts:120`」时，用户得自己在文件树里找；它也没有任何
 * 「请求界面展示」的出口。这里给一条**进程内**的单向通道：工具（`open_file`）发出「打开某文件某行」的
 * 请求，宿主 UI（Web 的 `/live`、TUI 的预览面）订阅并展示。
 *
 * **为什么是进程内流**（同 `命令流` 的豁免语义）：这是**过程态**、进程死即灭、不进日志；「模型请求过
 * 展示」这件事本身由工具的 `tool/result` 落日志（模型可见 ⟺ 已记录），流只负责把请求送到 UI。
 *
 * **为什么没有待发队列**：进程内流只做扇出；「目标会话不可见时排队、切回时只展示一次」是**会话级**的
 * 生命周期问题，由持有 `/live` 订阅表的 `LiveHub` 负责（那里才知道谁在听哪个会话）。TUI 自己订阅、
 * 自己决定展示——它只有一个当前会话。
 */

/** 一条「打开文件」请求（dispatch 盖章后的形状）。 */
export interface 打开文件请求 {
  /** 发起这次请求的工具调用 id（同一次调用只该被展示一次）。 */
  requestId: string
  /** **会话日志文件的绝对路径**（与 `/live`、`/events` 同一个键）。 */
  会话: string
  /** 已校验过的绝对路径（工具侧保证在工作目录内且是普通文件）。 */
  path: string
  /** 会话工作目录相对的 POSIX 路径（Web 的 `/file?path=` 只收相对路径；工具侧顺手算好，避免客户端拿 root 的竞态）。 */
  相对路径?: string
  /** 1-based 行号；缺省 = 只打开文件。 */
  line?: number
  at: string
}

/** 注入给工具（`input.界面请求通道`）的通道；工具只知道自己那部分（path/line），盖章由 dispatch 做。 */
/**
 * 一条「交付文件」请求（`T-02`，与「打开文件」**同一个通道、不同的流**）。
 *
 * 为什么不是复用 `打开文件请求` 加个 `kind`：两种请求的**生命周期不同**——打开文件是「顺便看一眼」，
 * 交付文件是「这次活儿的产物，用户要拿走」。混成一个流，订阅方就得在同一个回调里判两种语义
 * （而 Web 的 `/live` 帧、TUI 的预览面恰恰按语义分流）。分成两条流，接线处各认各的。
 */
export interface 交付文件请求 {
  requestId: string
  会话: string
  /** 已校验过的绝对路径（工具侧保证在工作目录内且是普通文件）。 */
  path: string
  相对路径?: string
  /** 字节数（界面显示「1.2 MB」用；缺省 = 没算）。 */
  大小?: number
  at: string
}

export interface 界面请求通道 {
  /**
   * 请求界面打开文件。返回 `false` = **当前没有任何 UI 订阅者**（SDK/headless 或页面没连上）——
   * 工具据此如实报错，而不是假装「已经打开了」。
   */
  打开文件(req: { path: string; line?: number; 相对路径?: string }): boolean
  /**
   * 请求界面**把文件交付给用户**（预览 / 下载）。返回 `false` = 没有任何 UI 订阅者——
   * 工具据此如实报错，**不假装已经交付**（同 `打开文件` 的口径）。
   */
  交付文件(req: { path: string; 相对路径?: string; 大小?: number }): boolean
}

/** 造一个绑在 `(toolCallId, 会话日志)` 上的通道（dispatch 每次调用建一个）。 */
export function 建界面请求通道(
  toolCallId: string,
  会话: string,
  集: 界面请求流集 = 界面请求流(),
  交付集: 交付流集 = 界面交付流(),
): 界面请求通道 {
  return {
    交付文件: (req) => 交付集.发布({
      requestId: toolCallId,
      会话,
      path: req.path,
      ...(req.相对路径 === undefined ? {} : { 相对路径: req.相对路径 }),
      ...(req.大小 === undefined ? {} : { 大小: req.大小 }),
      at: new Date().toISOString(),
    }),
    打开文件: (req) => 集.发布({
      requestId: toolCallId,
      会话,
      path: req.path,
      ...(req.相对路径 === undefined ? {} : { 相对路径: req.相对路径 }),
      ...(req.line === undefined ? {} : { line: req.line }),
      at: new Date().toISOString(),
    }),
  }
}

/** 进程内单例（同 `命令流`/`backgroundRegistry` 的形状：多入口共用一个广播面）。 */
export class 界面请求流集 {
  readonly #订阅者们 = new Set<(req: 打开文件请求) => void>()

  /** 发一条请求；返回**是否有订阅者收到**（无订阅者 ⇒ false，工具据此 fail loud）。 */
  发布(req: 打开文件请求): boolean {
    let 有 = false
    for (const 收到 of [...this.#订阅者们]) {
      try {
        收到(req)
        有 = true
      } catch {
        /* 一个订阅者炸了不该带走别人（同 `命令流`） */
      }
    }
    return 有
  }

  订阅(收到: (req: 打开文件请求) => void): () => void {
    this.#订阅者们.add(收到)
    return () => { this.#订阅者们.delete(收到) }
  }

  /** 测试隔离用（进程内单例的 reset，同 `命令流().reset()`）。 */
  reset(): void {
    this.#订阅者们.clear()
  }
}

let 单例: 界面请求流集 | undefined

/** 进程级单例。 */
export function 界面请求流(): 界面请求流集 {
  return (单例 ??= new 界面请求流集())
}

/** 「交付文件」的扇出面（与 `界面请求流集` 同形，只是事件类型不同——理由见 `交付文件请求` 的注释）。 */
export class 交付流集 {
  readonly #订阅者们 = new Set<(req: 交付文件请求) => void>()

  /** 发一条交付请求；返回**是否有订阅者收到**（无订阅者 ⇒ false，工具据此 fail loud）。 */
  发布(req: 交付文件请求): boolean {
    let 有 = false
    for (const 收到 of [...this.#订阅者们]) {
      try {
        收到(req)
        有 = true
      } catch {
        /* 一个订阅者炸了不该带走别人 */
      }
    }
    return 有
  }

  订阅(收到: (req: 交付文件请求) => void): () => void {
    this.#订阅者们.add(收到)
    return () => { this.#订阅者们.delete(收到) }
  }

  /** 测试隔离用。 */
  reset(): void {
    this.#订阅者们.clear()
  }
}

let 交付单例: 交付流集 | undefined

/** 进程级单例（与 `界面请求流()` 并列，各自扇出）。 */
export function 界面交付流(): 交付流集 {
  return (交付单例 ??= new 交付流集())
}
