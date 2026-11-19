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
import {
  EXTERNAL_HOOKS_SERVICE,
  type HookReceipts,
  runPostToolUseHooks,
  runPreToolUseHooks,
  type ExternalHookConfig,
} from './external.ts'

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
  /** 会话 id（`P1-j` 回执身份的一部分；缺省 = 不写回执，旧行为）。 */
  sessionId?: string
  /** 幂等回执（`P1-j`）：同一次调用重检/重放时不再触发外部副作用。 */
  receipts?: HookReceipts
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

/**
 * 派发 tools/pre-execute（默认 allow 放行原 input）。
 *
 * **异步**：外部命令 hook（`hooks/external.ts`，`spec/external-hooks.md`）要 await 一个子进程。
 * 它排在水位线最前（不是 cordis listener——cordis 的 waterfall 是同步组合，await 会把它变成
 * 「listener 返回 Promise 当值」，见该文件头），于是：**外部 hook 先表态 → 改写后的 input 再进
 * waterfall**。这顺序是「hook 不是绕过权限的后门」的实现方式——政策读到的就是改写后的入参。
 */
export async function dispatchPreExecute(ctx: Context, exec: ToolPreExecution): Promise<PreExecuteOutcome> {
  const 配置们 = ctx.get(EXTERNAL_HOOKS_SERVICE) as readonly ExternalHookConfig[] | undefined
  const 外部 = await runPreToolUseHooks(配置们, {
    cwd: exec.工作目录 ?? process.cwd(),
    toolName: exec.toolName,
    toolCallId: exec.toolCallId,
    input: exec.input,
    ...(exec.sessionId !== undefined ? { sessionId: exec.sessionId } : {}),
    ...(exec.receipts !== undefined ? { receipts: exec.receipts } : {}),
  })
  if (外部?.kind === 'deny') return { kind: 'deny', reason: 外部.reason }
  const 入 = 外部?.kind === 'allow' ? 外部.input : exec.input
  return ctx.waterfall('tools/pre-execute', { ...exec, input: 入 }, () => ({ kind: 'allow', input: 入 }))
}

/** 派发 tools/execute（innermost = schema 校验 + tool.run）。 */
export function dispatchExecute(ctx: Context, exec: ToolExecution, next: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  return ctx.waterfall('tools/execute', exec, next)
}

/**
 * 派发 tools/post-execute（默认 accept 原 output；可 async——后置诊断 await probe）。
 *
 * 外部命令 hooks 的 `additional_context` 在这里并入结果末尾（与后置诊断同款：只在 output 是
 * 字符串时追加，别的形状不动——`lsp/diagnostics.ts` 的先例）。**不让 hook 改判成功/失败**：
 * 那是 `block` 的语义，属后置诊断，两套判据互相覆盖会比谁都没写好（`spec/external-hooks.md` 决策 4）。
 */
export async function dispatchPostExecute(
  ctx: Context,
  result: ToolPostResult,
  hookContext: { sessionId?: string; receipts?: HookReceipts } = {},
): Promise<PostExecuteOutcome> {
  const 配置们 = ctx.get(EXTERNAL_HOOKS_SERVICE) as readonly ExternalHookConfig[] | undefined
  const 追加 = await runPostToolUseHooks(配置们, {
    cwd: process.cwd(),
    toolName: result.toolName,
    toolCallId: result.toolCallId,
    input: result.input,
    output: result.output,
    ...(hookContext.sessionId !== undefined ? { sessionId: hookContext.sessionId } : {}),
    ...(hookContext.receipts !== undefined ? { receipts: hookContext.receipts } : {}),
  })
  const out = await ctx.waterfall('tools/post-execute', result, () => Promise.resolve({ kind: 'accept', output: result.output }))
  if (追加 === undefined) return out
  if (out.kind === 'block') return { kind: 'block', feedback: `${out.feedback}\n${追加}` }
  if (typeof out.output !== 'string') return out
  return { kind: 'accept', output: `${out.output}\n\n${追加}` }
}

/** 派发 on/error 决策点（默认 propagate 原错误）。 */
export function dispatchErrorPoint(ctx: Context, error: Error): ErrorDisposition {
  return ctx.waterfall('on/error', error, () => ({ kind: 'propagate', error }))
}
