/**
 * 主会话中断控制器（spec/agent-complete.md G1）：把 SIGINT 语义收敛成「一次中断当前 turn，两次退出」。
 *
 * 背景：核心侧 signal 早已贯通（runner → scheduler → request-step 的 LLM 调用 + tool-dispatch 的工具执行），
 * 但 CLI 三个入口都不传 signal，且只有 tui 注册了 SIGINT（且是直接退出）——长 turn 无法优雅中断。
 *
 * 关键契约：**signal 每 turn 换新**。AbortSignal 一旦 aborted 永不复位，跨 turn 复用会让
 * 第一次中断之后的所有 turn 一开始就 aborted、直接空跑结束。
 */

/** 中断时传给 AbortController.abort 的原因（上层可用 err.name === 'AbortError' 辨识）。 */
const INTERRUPT_REASON = 'user-interrupt'

export interface InterruptControllerOptions {
  /** 退出动作（由调用方提供——CLI 里是 `process.exit(0)`；测试里是 spy）。 */
  exit: () => void
  /** 中断发生时的提示回调（供 UI 打印「已中断」）。 */
  onInterrupt?: () => void
}

export class InterruptController {
  private readonly opts: InterruptControllerOptions
  /** 当前 turn 的 controller；undefined = 空闲（无进行中的 turn）。 */
  private current: AbortController | undefined
  /** 当前 turn 是否已被中断过（用于「第二次 SIGINT 退出」判定）。 */
  private interrupted = false

  constructor(opts: InterruptControllerOptions) {
    this.opts = opts
  }

  /** 开始一个 turn，返回该 turn 专用的 AbortSignal（每 turn 新对象）。 */
  beginTurn(): AbortSignal {
    this.current = new AbortController()
    this.interrupted = false
    return this.current.signal
  }

  /** 结束 turn（幂等）。结束后 SIGINT 回到「空闲态 → 退出」。 */
  endTurn(): void {
    this.current = undefined
    this.interrupted = false
  }

  /**
   * SIGINT 处理：
   * - turn 进行中且未中断过 → 中断该 turn（abort signal + onInterrupt），不退出；
   * - turn 进行中且已中断过 → 退出（用户连按两次）；
   * - 空闲（无 turn）→ 退出。
   */
  handleSigint(): void {
    if (!this.current) {
      this.opts.exit()
      return
    }
    if (this.interrupted) {
      this.opts.exit()
      return
    }
    this.interrupted = true
    this.current.abort(INTERRUPT_REASON)
    this.opts.onInterrupt?.()
  }

  /**
   * **扩展触发的中断**（`$.turn.abort`，spec/mods.md AC-34）：只收**进行中**的轮，不退出进程。
   * 空闲时返回 false（no-op）；同一轮已中断过返回 false（幂等，不会重复 abort / 重复 onInterrupt）。
   */
  abort(reason: string = 'mod-abort'): boolean {
    if (!this.current || this.interrupted) return false
    this.interrupted = true
    this.current.abort(reason)
    this.opts.onInterrupt?.()
    return true
  }

  /**
   * 注册到进程信号（SIGINT/SIGTERM）。返回解绑函数（测试/清理用）。
   * 用 `on` 而非 `once`——需要多次响应用户按键（第一次中断、第二次退出）。
   */
  attach(proc: NodeJS.Process = process): () => void {
    const handler = (): void => this.handleSigint()
    proc.on('SIGINT', handler)
    return () => proc.off('SIGINT', handler)
  }
}
