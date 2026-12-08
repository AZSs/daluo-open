/**
 * **路由错误的统一分类**（issue #28 / #32；spec/web-errors.md 的 R3 演进节）。
 *
 * 为什么要这一层：`spec/web-errors.md` R3 要求产品按 `code` 分支、**不解析 `error` 那句人话**。
 * 但有四类**已知的、用户可触发的状态**此前一路冒到派发兜底 ⇒ `500 { code: 'internal' }`：
 *
 * | 真实现场 | 改前 | 改后 |
 * |---|---|---|
 * | 会话在跑，`POST /chat` 撞上写者锁 | 500 internal | 409 `busy` |
 * | 会话日志损坏/截头（`null` 行、首条 seq≠1） | 500 internal | 409 `corrupt-session` |
 * | 日志格式比本 build 新 | 500 internal | 409 `unsupported-format` |
 * | 用户输入大到单个事件超限（1MB title / objective） | 500 internal | 413 `payload-too-large` |
 *
 * 两种错法都别犯：①「什么都不做」——500 的语义是**服务端 bug**，客户端会重试，而对一份坏日志
 * 重试永远不会成功；②「让每条路由自己 catch」——同一条策略抄 N 份，下次新增端点必漏。
 * 所以分类**只在这里**，`createFetchHandler` 的兜底 catch 调它（`provider-routes.ts` 里那条
 * 显式写 500 的 `写会话日志失败` 也调它——那一处自己拼过一次状态码）。
 *
 * **按类认，不按文案认**：四个类都是 core 的具名错误（`WriterBusyError` / `CorruptLogError` /
 * `SessionFormatUnsupportedError` / `EventTooLargeError`）。文案是给人读的、会改；类名是给机器认的。
 * 这条正是 R3 的立场——我们自己也不该靠 `startsWith('corrupt session log')` 这种判据。
 *
 * 未命中的错误 **返回 `undefined`**，兜底照旧 500 `internal`：真 bug 不该被包成领域错误。
 */
import { EventTooLargeError } from '@daluo/core'
import { CorruptLogError, LogExternallyModifiedError, SessionFormatUnsupportedError, WriterBusyError, 锁占用错误 } from '@daluo/core/internal'

import type { ErrorCode } from './error-codes.ts'
import { json } from './http-primitives.ts'

/** 分类结果：直接喂 `json(status, { error, code })`（`code` 已在词表里）。 */
export interface ClassifiedRouteError {
  readonly status: number
  readonly code: ErrorCode
  readonly error: string
}

export function classifyRouteError(error: unknown): ClassifiedRouteError | undefined {
  // 顺序无关（四个类互不继承），按「服务端最常撞上」排：写者忙 > 日志损坏 > 格式过新 > 事件过大。
  if (error instanceof WriterBusyError) return { status: 409, code: 'busy', error: error.message }
  // 侧文件读改写锁等超时：另一个写者正持有；等它结束再重试，不是服务端 bug。
  if (error instanceof 锁占用错误) return { status: 409, code: 'busy', error: error.message }
  // 并发写者冲突的另一种形态（文件被别的写者改过）：等那一轮结束就能重试，不是 500
  if (error instanceof LogExternallyModifiedError) return { status: 409, code: 'busy', error: error.message }
  if (error instanceof CorruptLogError) return { status: 409, code: 'corrupt-session', error: error.message }
  if (error instanceof SessionFormatUnsupportedError) {
    return { status: 409, code: 'unsupported-format', error: error.message }
  }
  if (error instanceof EventTooLargeError) return { status: 413, code: 'payload-too-large', error: error.message }
  return undefined
}

/**
 * 分类结果直接变成响应；未命中返回 `undefined`（调用方继续它自己的 500）。
 *
 * 为什么给这一层：路由的 `catch` 有十几处都长成
 * `if (error instanceof <某个用户错误>) return json(400, …)` + `return json(500, {…, code: 'internal' })`——
 * 光改派发兜底接不住它们（它们自己 return，不 rethrow）。这里把「先分类、再兜底」收成一行，
 * 于是那十几处是**同一个判据**，不是十几份手抄（issue #28 的抱怨就是"同一条策略抄 N 份"）。
 */
export function classifiedErrorResponse(error: unknown): Response | undefined {
  const 分类 = classifyRouteError(error)
  return 分类 === undefined ? undefined : json(分类.status, { error: 分类.error, code: 分类.code })
}
