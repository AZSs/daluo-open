/**
 * 决策点可插拔体系（spec/decision-points.md + 演进 tool-registry.md）。
 * 三原则②：决策点经 @daluo/cordis 的 ctx（原生事件 waterfall），零自研分发器。
 * 工具执行生命周期三阶段（对齐 dsh tools/pre-execute·execute·post-execute）：
 *  - tools/pre-execute：policy 挂这，返回 PreExecuteOutcome（allow/deny/ask/complete）
 *  - tools/execute：around-dispatch，可换执行（innermost = schema 校验 + tool.run）
 *  - tools/post-execute：后置诊断挂这，返回 PostExecuteOutcome（accept/block）
 * 事件签名按 cordis 惯例带 next 尾参；waterfall 改值靠 return（非 next 传参）。
 */
import type { Context } from '@daluo/cordis'
import type { ChatMessage } from '../llm/client.ts'
import type { Tool, ToolMetadata, ToolOutcome } from '../agent/tool.ts'
import type { PermissionOption, RiskLevel } from '../agent/permission-options.ts'

/** 请求前待定/可改的 LLM 请求承载（messages 复用 transport ChatMessage 单一类型源）。 */
export interface PendingRequest {
  messages: readonly ChatMessage[]
  model: string
}

/** 工具 pre-execute 载荷（meta = 工具执行元数据；mode = 计划模式开关，供 policy 只读约束，非按名 if）。 */
export interface ToolPreExecution {
  toolCallId: string
  toolName: string
  input: unknown
  meta?: ToolMetadata
  /** 计划模式（fold state.planMode 镜像）——plan 活跃时 policy 只读约束。 */
  mode?: 'plan' | 'normal'
  /**
   * **当前工作目录**（`G3-43`，fold state.workingDirectory 镜像；由 dispatch 从会话日志注入，
   * 与 `mode` 同款：都取自 fold、都不由调用方手填）。policy 用它当**执行基点**——
   * 相对路径按谁解析、bash 在哪跑；**权限边界不跟它走**（越界候选 fail-closed 落回边界根）。
   */
  工作目录?: string
}

/**
 * pre-execute 结果：allow 放行（可改写 input）/ deny 拒 / ask 问用户（可带允许后 input）/ complete 短路带结果。
 *
 * ask 的两个新字段（`spec/permission-response.md`）都是**请求方给**的，不是呈现方猜的：
 * `options` = 这次该给哪几个按钮（含选中效果，见 `agent/permission-options.ts`）；
 * `allowModify` = 是否允许「改后批准」（应答带改写后的输入，**且必须重过 policy**）。
 */
export type PreExecuteOutcome =
  | { kind: 'allow'; input: unknown }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; question: string; input?: unknown; options?: PermissionOption[]; allowModify?: boolean; riskLevel?: RiskLevel }
  | { kind: 'complete'; output: unknown }

/** 工具 execute 载荷（input 已经 pre 改写）。 */
export interface ToolExecution {
  toolCallId: string
  toolName: string
  input: unknown
  meta?: ToolMetadata
}

/** 工具 post-execute 载荷（input = execute 最终 input，diag 从中提 path；output = execute 结果）。 */
export interface ToolPostResult {
  toolCallId: string
  toolName: string
  input: unknown
  output: unknown
  meta?: ToolMetadata
}

/** post-execute 结果：accept（可改写 output）/ block（变 error 反馈）。 */
export type PostExecuteOutcome =
  | { kind: 'accept'; output: unknown }
  | { kind: 'block'; feedback: string }

/** 错误上抛前的错误承载：listener 可改 err 或吞（返回 undefined 表示已处理，不再上抛）。 */
export type ErrorDisposition =
  | { kind: 'propagate'; error: Error }
  | { kind: 'handled' }

declare module '@daluo/cordis' {
  interface Events {
    /** 请求发出前：listener (req, next) => 改值或 return；next() 走默认。 */
    'before/request'(req: PendingRequest, next: () => PendingRequest): PendingRequest
    /** 工具执行前（pre-execute）：listener 返回 PreExecuteOutcome；next() 走默认 allow。 */
    'tools/pre-execute'(exec: ToolPreExecution, next: () => PreExecuteOutcome): PreExecuteOutcome
    /** 工具执行（execute）：around-dispatch，innermost next 是 schema 校验 + tool.run。 */
    'tools/execute'(exec: ToolExecution, next: () => Promise<ToolOutcome>): Promise<ToolOutcome>
    /** 工具执行后（post-execute）：listener 返回 PostExecuteOutcome（可 async——后置诊断需 await probe）；next() 走默认 accept。 */
    'tools/post-execute'(result: ToolPostResult, next: () => Promise<PostExecuteOutcome>): Promise<PostExecuteOutcome>
    /** 错误上抛前：listener (err, next) => ErrorDisposition 决定上抛/吞。 */
    'on/error'(err: Error, next: () => ErrorDisposition): ErrorDisposition
  }
}

/** 派发 before/request 决策点（waterfall：listener 改值或 throw 短路；无拦截走 fallback 原值）。 */
export function dispatchRequestPoint(ctx: Context, request: PendingRequest): PendingRequest {
  return ctx.waterfall('before/request', request, () => request)
}

/** 派发 tools/pre-execute（默认 allow 放行原 input）。 */
export function dispatchPreExecute(ctx: Context, exec: ToolPreExecution): PreExecuteOutcome {
  return ctx.waterfall('tools/pre-execute', exec, () => ({ kind: 'allow', input: exec.input }))
}

/** 派发 tools/execute（innermost = schema 校验 + tool.run）。 */
export function dispatchExecute(ctx: Context, exec: ToolExecution, next: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  return ctx.waterfall('tools/execute', exec, next)
}

/** 派发 tools/post-execute（默认 accept 原 output；可 async——后置诊断 await probe）。 */
export function dispatchPostExecute(ctx: Context, result: ToolPostResult): Promise<PostExecuteOutcome> {
  return ctx.waterfall('tools/post-execute', result, () => Promise.resolve({ kind: 'accept', output: result.output }))
}

/** 派发 on/error 决策点（默认 propagate 原错误）。 */
export function dispatchErrorPoint(ctx: Context, error: Error): ErrorDisposition {
  return ctx.waterfall('on/error', error, () => ({ kind: 'propagate', error }))
}
