/** `daluo serve` 的 HTTP 颗粒：同一个 `请求`/`JSON_POST`（cookie 同源；错误把服务端 `{error}` 原话抛出）。 */

export async function 请求<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  const text = await response.text()
  const body: unknown = text === '' ? undefined : (JSON.parse(text) as unknown)
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `HTTP ${String(response.status)}`
    throw new Error(message)
  }
  return body as T
}

export const JSON_POST = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

