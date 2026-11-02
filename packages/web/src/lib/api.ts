/**
 * HTTP 薄层：只做三件事——同源凭据、非 2xx 抛**服务端原话**、JSON 解析。
 *
 * **不做重试、不做缓存、不做乐观状态**：重连语义归各数据面（SSE 自己重连；列表按 revision
 * 增量），乐观状态归 store。旧页面是 `fetch(...).then(r => r.json())` 裸写法，错误文案靠各处
 * 手拼；这里收成一处，保证「失败必须说出服务端说了什么」这条口径只有一份。
 */

/** 非 2xx 的响应。message 就是服务端 `{error}` 的原文（拿不到才回落到状态码）。 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string | undefined

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, { credentials: 'same-origin', ...init })
  if (response.ok) return response
  let message = `HTTP ${response.status}`
  let code: string | undefined
  try {
    const body = (await response.json()) as { error?: string; code?: string }
    if (typeof body.error === 'string' && body.error !== '') message = body.error
    code = typeof body.code === 'string' ? body.code : undefined
  } catch {
    // 非 JSON 错误体（极少）：保留状态码，不吞成空串
  }
  throw new ApiError(message, response.status, code)
}

export async function getJson<T>(path: string): Promise<T> {
  return (await (await request(path)).json()) as T
}

export async function postJson<T>(path: string, body: unknown): Promise<T> {
  return (await (
    await request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).json()) as T
}

/** 原始字节 POST（附件上传：body 就是文件内容，不套 JSON）。 */
export async function postBytes<T>(path: string, body: Blob): Promise<T> {
  return (await (await request(path, { method: 'POST', body })).json()) as T
}

/** 有的端点回 204/空体（如部分 stop 接口）：只关心是否成功。 */
export async function postOk(path: string, body: unknown): Promise<void> {
  await request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** 会话导出链接（`GET /sessions/export?session=` 回原始 JSONL 附件；页面只负责给 `<a download>`）。 */
export function sessionExportUrl(name: string): string {
  return `/sessions/export?session=${encodeURIComponent(name)}`
}
