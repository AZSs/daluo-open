/**
 * 工具 run 的 **dispatch 级截止**（`spec/tool-registry.md`「演进：`timeoutMs` 接线」+「修订（`P1-18`）」）。
 *
 * 为什么单独一个文件：这段是**自洽的取消/超时语义**（deadline + 外层取消 + 监听清理），与 dispatch 的
 * 三阶段 waterfall **不共享状态**；而 `tool-dispatch.ts` 已经贴到 800 行红线，拆它比给它入账更治本。
 */
import type { Tool, ToolOutcome } from './tool.ts'

/** 外层取消 / 未执行（`P1-18`）：**不能说成「工具超时」**——模型据此的动作完全不同（换策略 vs 调超时）。 */
function 中断结算(name: string, 未执行: boolean): ToolOutcome {
  return {
    kind: 'error',
    message: 未执行
      ? `tool-dispatch: ${name} 未执行——本轮已取消`
      : `tool-dispatch: ${name} 被中断（外层取消：用户停止或预算到点，不是工具自己超时）——已停止等待`,
  }
}

/** 工具 run 抛错时的统一结算（`tool.ts:3`「工具错误是结果不是崩溃」）。 */
function 抛错结算(tool: Tool, error: unknown): ToolOutcome {
  const message = error instanceof Error ? error.message : String(error)
  return { kind: 'error', message: `tool-dispatch: ${tool.name} 执行抛错（已转成错误结果，未崩溃）：${message}` }
}

/**
 * **dispatch 执行面的唯一 `tool.run` 入口**（②）：无 `timeoutMs` 与带超时两条路径都从这里走
 * （`workflow/direct-run.ts` 有意直调 `run` 以保证 fail-loud，不走这里）。
 *
 * 为什么兜底必须在这一层：`Tool.run` 的契约是返回 `ToolOutcome`，但工具（或它调用的库）真抛时，
 * 以前异常会穿过 `tool-dispatch` → `Scheduler.run`（那里也没有兜底）把**整个会话 run** 崩掉——
 * 模型只看到「这一轮没了」。放在这里能惠及所有工具（含 REPL 内层调用），不用每个工具各写一份。
 * 只包 run 不包 policy/ask（用户的思考时间不该被这套收口改写，见函数头注）。
 */
async function 安全run(
  tool: Tool,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  try {
    return await tool.run(input, signal)
  } catch (error) {
    return 抛错结算(tool, error)
  }
}

/**
 * **只包 run**，不包 policy 与 `askUser`——用户在权限确认上思考几分钟是正常的，不该被工具超时打断。
 * **用 race 而非只 abort**：Node 的 `fs/promises` 不认 AbortSignal，只 abort 的话那次读永远不会返回
 * （FIFO 探针见 spec/compat-guards.md §3）；race 让 dispatch 先拿到 error result，
 * 同时仍把 abort 传给工具——**响应信号的工具会被真停**，不响应的会留一个悬空 promise
 * （进程内运行态，进程死即灭；诚实标注：杀不掉它，只是不再阻塞 run）。
 * 未声明 `timeoutMs` → 原样调用（零回归）。
 *
 * **外层先取消**（`P1-18`）：只转发 abort 时，不响应 signal 的工具会一直跑到自己的 `timeoutMs`——
 * 于是「用户停了 / 外层预算到点」被报成「工具执行超时」，界面在按下停止后还要吊住一整个工具超时。
 * 现在外层取消**立刻**结算，归因如实（实测：外层 50ms 取消，此前要等满 3000ms 才报「超时」）。
 */
export async function runToolWithDeadline(
  tool: Tool,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  const timeoutMs = tool.timeoutMs
  if (timeoutMs === undefined) return 安全run(tool, input, signal)
  if (signal?.aborted === true) return 中断结算(tool.name, true) // 已取消：工具根本不用起
  const ctrl = new AbortController()
  const forward = (): void => ctrl.abort(signal?.reason)
  /** 外层的取消结算（与 `forward` 两个 listener 各自 {once}，`finally` 里都摘掉——同一 signal 上会挂几十次）。 */
  let 取消结算: (() => void) | undefined
  const 外层取消 = new Promise<ToolOutcome>((resolve) => {
    if (signal === undefined) return
    取消结算 = (): void => resolve(中断结算(tool.name, false))
    signal.addEventListener('abort', 取消结算, { once: true })
  })
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason)
    else signal.addEventListener('abort', forward, { once: true })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<ToolOutcome>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort(new Error(`工具 ${tool.name} 超时 ${timeoutMs}ms`))
        resolve({
          kind: 'error',
          message: `tool-dispatch: ${tool.name} 执行超时（${timeoutMs}ms）——已停止等待（工具可能仍在后台运行）`,
        })
      }, timeoutMs)
    })
    const racers = [安全run(tool, input, ctrl.signal), deadline]
    if (signal !== undefined) racers.push(外层取消)
    return await Promise.race(racers)
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    signal?.removeEventListener('abort', forward)
    if (signal !== undefined && 取消结算 !== undefined) signal.removeEventListener('abort', 取消结算)
  }
}
