/**
 * DALUO_MCP_SERVERS 环境解析（spec/mcp-client.md 演进）：JSON 数组，stdio + http + sse + ws 混合多 server。
 * 与 lsp/env.ts 的「整段放弃」**有意识区分**：多 server 语义下一条坏不应杀全——逐条校验，
 * 坏项进 issues（产品 helper warn 跳过），好项保留。env 缺省/坏 JSON/非数组 → undefined（特性关）。
 * item：{ name(必填, ^[A-Za-z0-9_-]{1,32}$), transport?('stdio'|'http'|'sse'|'ws', 缺省 stdio),
 *         stdio→command(必填); http→url(必填 http(s)); headers?, timeoutMs?, effects? }。未知键忽略。
 * `effects`（副作用档，spec/mcp-client.md 演进节）：`none|local|world`，**缺省 world（fail-closed）**——
 * 没声明能力的 server 按「可能动世界」处理；非法值进 issues（与其他字段同一处置）。
 */
import type { McpServerConfig } from './client.ts'
import type { McpHttpConfig } from './http.ts'
import type { McpSseConfig } from './sse.ts'
import type { McpWsConfig } from './ws.ts'
import { 解析McpHeaders } from './headers.ts'

/** env 声明的某条 MCP server（合法项，校验后产物）。 */
export type McpEnvServer = McpServerConfig | McpHttpConfig | McpSseConfig | McpWsConfig

export interface McpEnvIssue {
  index: number
  reason: string
}

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/

/**
 * 解析 DALUO_MCP_SERVERS。缺省/空/坏 JSON/非数组 → undefined（特性关）；
 * '[]' → { servers: [], issues: [] }。逐 item 宽松校验：坏项进 issues、好项保留；重名 name → issue。
 */
export function parseMcpServersEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): { servers: McpEnvServer[]; issues: McpEnvIssue[] } | undefined {
  const raw = env.DALUO_MCP_SERVERS
  if (raw === undefined || raw.trim() === '') return undefined
  let arr: unknown
  try {
    arr = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!Array.isArray(arr)) return undefined

  const servers: McpEnvServer[] = []
  const issues: McpEnvIssue[] = []
  const seen = new Set<string>()
  arr.forEach((item, index) => {
    const pushIssue = (reason: string): void => {
      issues.push({ index, reason })
    }
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      pushIssue('非对象项')
      return
    }
    const it = item as Record<string, unknown>
    const name = typeof it.name === 'string' ? it.name.trim() : ''
    if (!name) return pushIssue('缺 name')
    if (!NAME_RE.test(name)) return pushIssue(`name 非法（仅允许 [A-Za-z0-9_-]{1,32}）：${name}`)
    if (seen.has(name)) return pushIssue(`name 重复：${name}`)
    // 注：name 占位（seen.add）放在完整校验之后（P5）——否则坏项会先占名、遮蔽后面对应合法同名项
    const reserveName = (): void => {
      seen.add(name)
    }

    const rawTransport = it.transport === undefined ? 'stdio' : it.transport
    const transport = rawTransport === 'sse-ide' ? 'sse' : rawTransport
    const hasCommand = typeof it.command === 'string' && it.command.trim() !== ''
    const hasUrl = typeof it.url === 'string' && it.url.trim() !== ''
    if (transport !== 'stdio' && transport !== 'http' && transport !== 'sse' && transport !== 'ws') return pushIssue(`transport 未知：${String(it.transport)}`)
    if (hasCommand && hasUrl) return pushIssue('command 与 url 同时提供（须二选一）')
    if (hasUrl && transport !== 'http' && transport !== 'sse' && transport !== 'ws') return pushIssue('给 url 但 transport 非 http/sse/ws')
    if (hasCommand && transport !== 'stdio') return pushIssue('给 command 但 transport 非 stdio')
    // 副作用档：缺省 world（见 McpToolEffects）；给了非法值就按坏项处置（不静默当缺省）
    let effects: 'none' | 'local' | 'world' | undefined
    if (it.effects !== undefined) {
      if (it.effects !== 'none' && it.effects !== 'local' && it.effects !== 'world') {
        return pushIssue(`effects 未知（none|local|world）：${String(it.effects)}`)
      }
      effects = it.effects
    }
    const common = { serverName: name, ...(effects === undefined ? {} : { effects }) } as {
      serverName: string
      effects?: 'none' | 'local' | 'world'
      timeoutMs?: number
    }
    if (typeof it.timeoutMs === 'number' && Number.isFinite(it.timeoutMs) && it.timeoutMs > 0) {
      common.timeoutMs = it.timeoutMs
    }
    if (transport === 'ws') {
      if (it.headers !== undefined) return pushIssue('ws 不支持 headers（浏览器 WebSocket API 不能设 header）')
      const url = it.url as string
      if (!/^wss?:\/\//i.test(url)) return pushIssue(`ws url 非法（须 ws(s)://）：${url}`)
      if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return pushIssue('ws url 含控制字符')
      reserveName()
      servers.push({ transport: 'ws', url, ...common })
      return
    }
    if (transport === 'sse') {
      const url = it.url as string
      if (!/^https?:\/\//i.test(url)) return pushIssue(`sse url 非法（须 http(s)://）：${url}`)
      if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return pushIssue('sse url 含控制字符')
      const h = 解析McpHeaders(it.headers)
      if (h.reason !== undefined) return pushIssue(h.reason)
      reserveName()
      servers.push({
        transport: 'sse',
        url,
        ...common,
        ...(h.headers === undefined ? {} : { headers: h.headers }),
      })
      return
    }
    if (transport === 'http') {
      const url = it.url as string
      if (!/^https?:\/\//i.test(url)) return pushIssue(`http url 非法（须 http(s)://）：${url}`)
      if (/[\u0000-\u001f\u007f-\u009f]/.test(url)) return pushIssue('http url 含控制字符')
      const h = 解析McpHeaders(it.headers)
      if (h.reason !== undefined) return pushIssue(h.reason)
      reserveName()
      servers.push({
        transport: 'http',
        url,
        ...common,
        ...(h.headers === undefined ? {} : { headers: h.headers }),
      })
      return
    }
    const command = it.command as string
    if (!command) return pushIssue('transport=stdio 但缺 command')
    reserveName()
    const env = typeof it.env === 'object' && it.env !== null && !Array.isArray(it.env)
      ? Object.fromEntries(Object.entries(it.env as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>
      : undefined
    const cwd = typeof it.cwd === 'string' && it.cwd.trim() !== '' ? it.cwd : undefined
    servers.push({
      command,
      ...common,
      ...(Array.isArray(it.args) ? { args: (it.args as unknown[]).filter((a) => typeof a === 'string') } : {}),
      ...(env === undefined ? {} : { env }),
      ...(cwd === undefined ? {} : { cwd }),
    })
  })
  return { servers, issues }
}
