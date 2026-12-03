/**
 * MCP header 的解析期校验（http/sse 共用；ws 不支持 headers）。
 *
 * - key 必须是 HTTP token（拒绝空格/冒号/控制字符）；
 * - value 允许 SP/HTAB 与可见字符，拒绝 CR/LF 与其它 C0/C1/DEL（防头注入）；
 * - 非对象/非字符串值 ⇒ reason，由调用方逐条 issue，不让 fetch 在连接期才炸。
 */
export function 解析McpHeaders(v: unknown): { headers?: Record<string, string>; reason?: string } {
  if (v === undefined) return {}
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { reason: 'headers 须为对象' }
  const out: Record<string, string> = {}
  for (const [k, x] of Object.entries(v)) {
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(k)) return { reason: `headers.${k} 不是合法 header 名` }
    if (typeof x !== 'string') return { reason: `headers.${k} 须为字符串` }
    if (/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/.test(x)) return { reason: `headers.${k} 含控制字符` }
    out[k] = x
  }
  return { headers: out }
}
