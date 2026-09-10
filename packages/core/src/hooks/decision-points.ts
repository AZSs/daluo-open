/**
 * 决策点可插拔体系 v1（spec/decision-points.md）。
 * 三原则②：决策点经 @daluo/cordis 的 ctx（原生事件 waterfall），零自研分发器。
 * 事件签名按 cordis 惯例带 next 尾参（同 internal/config(config, next)）——
 * typed waterfall 的 Parameters<Events[K]> 即 [value, next]，dispatch 直调无 cast。
 */
import type { Context } from '@daluo/cordis'
import type { ChatMessage } from '../llm/client.ts'
import type { ToolMetadata } from '../agent/tool.ts'

/** 请求前待定/可改的 LLM 请求承载（messages 复用 transport ChatMessage 单一类型源）。 */
export interface PendingRequest {
  messages: readonly ChatMessage[]
  model: string
}

/** 工具执行前待定/可改的工具调用（meta = 工具执行元数据，供 policy/file-gate 判别，非按名 if）。 */
export interface PendingToolCall {
  toolCallId: string
  toolName: string
  input: unknown
  /** 工具执行元数据（dispatch 从注册工具提取；未注册工具 → undefined，policy fallthrough）。 */
  meta?: ToolMetadata
}

/** 错误上抛前的错误承载：listener 可改 err 或吞（返回 undefined 表示已处理，不再上抛）。 */
export type ErrorDisposition =
  | { kind: 'propagate'; error: Error }
  | { kind: 'handled' }

declare module '@daluo/cordis' {
  interface Events {
    /** 请求发出前：listener (req, next) => 改值或 return；next() 走默认。 */
    'before/request'(req: PendingRequest, next: () => PendingRequest): PendingRequest
    /** 工具执行前：listener (call, next) => 改值或 return；next() 走默认。 */
    'before/tool'(call: PendingToolCall, next: () => PendingToolCall): PendingToolCall
    /** 错误上抛前：listener (err, next) => ErrorDisposition 决定上抛/吞。 */
    'on/error'(err: Error, next: () => ErrorDisposition): ErrorDisposition
  }
}

/** 派发 before/request 决策点（waterfall：listener 改值或 throw 短路；无拦截走 fallback 原值）。 */
export function dispatchRequestPoint(ctx: Context, request: PendingRequest): PendingRequest {
  return ctx.waterfall('before/request', request, () => request)
}

/** 派发 before/tool 决策点。 */
export function dispatchToolPoint(ctx: Context, call: PendingToolCall): PendingToolCall {
  return ctx.waterfall('before/tool', call, () => call)
}

/** 派发 on/error 决策点（默认 propagate 原错误）。 */
export function dispatchErrorPoint(ctx: Context, error: Error): ErrorDisposition {
  return ctx.waterfall('on/error', error, () => ({ kind: 'propagate', error }))
}
