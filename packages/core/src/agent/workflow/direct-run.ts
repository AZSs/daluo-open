/**
 * 「直跑注册流程」的执行体（`daluo run --workflow <name>`）：**没有模型回合**的一次编排。
 *
 * 为什么单列一个文件而不是塞进 `runner.ts`：这段逻辑不依赖 runner 的任何内部态（只吃一个已装配好的
 * 工具），而 `runner.ts` 顶在源码预算 ceiling 上（红线 800 行、多次显式入账）——能搬出来的就搬出来。
 *
 * **形态**：CLI 把 `--workflow <name>` 递成 `RunInput.runWorkflow`，runner 在**装配好 workflow 工具之后、
 * 进入 scheduler 之前**调本函数直接执行 —— 不 append `message/user`（没有模型看的 prompt）、
 * 不烧主控 token。日志里留下的是编排轨迹本身（`workflow/start` → `subagent/*` → `workflow/end`），
 * 与模型自己调 `workflow` 工具时逐字同形 ⇒ 回放器不需要认得第二种形状。
 *
 * **失败语义**：工具返回 error（流程未注册 / 定义非法）⇒ **抛**。直跑没有「模型看到错误再决定」
 * 这一层，静默返回一段文本会让脚本把它读成成功（本仓最忌讳的失败形态）。
 * node 级失败不抛：那是**编排的结果**（回显里带 ✗，退出码由入口按日志里的 `workflow/end` 判）。
 */
import type { Tool } from '../tool.ts'
import type { RunOutput } from '../run-output.ts'

export interface DirectWorkflowRunInput {
  /** 已装配的 workflow 工具（deps 里带着 runSubagent / annotate / definitionsFile）。 */
  tool: Tool
  /** 注册表里的流程名。 */
  name: string
  logFile: string
  sessionId: string
  /** 中断传播（同工具调用那条路）：Ctrl-C 要能停掉正在跑的 node。 */
  signal?: AbortSignal
}

/** 执行注册流程并包成一次 run 的产物（`turns: 0`——确实一次模型请求都没发）。 */
export async function runRegisteredWorkflow(input: DirectWorkflowRunInput): Promise<RunOutput> {
  const out = await input.tool.run(
    { action: 'run', name: input.name },
    input.signal,
  )
  if (out.kind === 'error') throw new Error(out.message)
  // `ToolOutcome.output` 是 `unknown`（各工具自己决定产物类型）；workflow 工具的 success 恒为一段
  // **给模型看的人读汇总**（renderResults + 门摘要），故这里按契约取字符串——不是猜，是工具自己的约定。
  return { reply: typeof out.output === 'string' ? out.output : String(out.output), logFile: input.logFile, sessionId: input.sessionId, turns: 0 }
}
