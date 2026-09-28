/** abort 判定/构造（error-classify.ts / client.ts / retry.ts 共用）——DOMException AbortError 跨 Node 版本形态统一。 */

export function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true
  return err instanceof DOMException && err.name === 'AbortError'
}

export function abortError(): Error {
  return new DOMException('Aborted', 'AbortError')
}
