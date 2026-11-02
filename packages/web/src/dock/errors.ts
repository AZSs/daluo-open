/**
 * 服务端失败 → 画在面板里的那句文案（**只说服务端说了什么**，不在 UI 猜措辞）。
 *
 * 旧页每条读面都是同一个形状：`前缀 + 服务端 error + （code || HTTP 状态）`，其中
 * `code` 是稳定词表（`payload-too-large` / `not-text` / `not-directory` …，见
 * `spec/web-errors.md`），所以「太大」和「不是文本」不会显示成同一句话。
 */
import { ApiError } from '../lib/api.ts'

export interface FailureInfo {
  /** 服务端 error 原文（拿不到才退回 `Error.message`）。 */
  message: string
  /** 稳定错误码；不是 ApiError 时为空串。 */
  code: string
}

export function failureInfo(error: unknown): FailureInfo {
  if (error instanceof ApiError) {
    return { message: error.message, code: error.code ?? '' }
  }
  return { message: error instanceof Error ? error.message : String(error), code: '' }
}

/**
 * `前缀：消息（code）`。`withCode=false` 用于旧页本来就不带 code 的两处（搜索 / git 状态）。
 */
export function failureText(prefix: string, error: unknown, withCode = true): string {
  const info = failureInfo(error)
  if (!withCode || info.code === '') return `${prefix}：${info.message}`
  return `${prefix}：${info.message}（${info.code}）`
}
