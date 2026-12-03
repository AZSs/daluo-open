import { describe, expect, it } from 'vitest'
import { parseMcpServersEnv } from '../../src/mcp/env.ts'

/** DALUO_MCP_SERVERS 解析（spec/mcp-client.md 演进）：宽松——坏 JSON/非数组 → undefined；逐条跳过坏 entry + issues（多 server 一条坏不杀全）。 */

describe('parseMcpServersEnv', () => {
  it('缺省/空/坏 JSON/非数组 → undefined（特性关）', () => {
    expect(parseMcpServersEnv({})).toBeUndefined()
    expect(parseMcpServersEnv({ DALUO_MCP_SERVERS: '' })).toBeUndefined()
    expect(parseMcpServersEnv({ DALUO_MCP_SERVERS: '{oops' })).toBeUndefined()
    expect(parseMcpServersEnv({ DALUO_MCP_SERVERS: '{"a":1}' })).toBeUndefined()
  })

  it('合法空 "[]" → 空 servers 无 issues', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: '[]' })!
    expect(out.servers).toEqual([])
    expect(out.issues).toEqual([])
  })

  it('stdio（transport 缺省）+ http 混合 + headers/timeoutMs 透传 + 未知键忽略', () => {
    const out = parseMcpServersEnv({
      DALUO_MCP_SERVERS: JSON.stringify([
        { name: 'math', command: '/bin/mcp-math', args: ['--x'], extra: 1 },
        { name: 'gitlab', transport: 'http', url: 'https://gl/mcp', headers: { Authorization: 'Bearer t' }, timeoutMs: 5000 },
      ]),
    })!
    expect(out.issues).toEqual([])
    expect(out.servers).toHaveLength(2)
    const a = out.servers[0] as { command: string; args?: string[]; serverName: string }
    expect(a.command).toBe('/bin/mcp-math')
    expect(a.serverName).toBe('math')
    expect(a.args).toEqual(['--x'])
    const b = out.servers[1] as { transport: string; url: string; headers: Record<string, string>; timeoutMs: number }
    expect(b.transport).toBe('http')
    expect(b.url).toBe('https://gl/mcp')
    expect(b.headers).toEqual({ Authorization: 'Bearer t' })
    expect(b.timeoutMs).toBe(5000)
  })

  it('[AC-1] ★ sse：http url + headers + timeout 透传；sse-ide 归一为 sse', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([
      { name: 's', transport: 'sse', url: 'https://x/sse', headers: { Authorization: 'Bearer t' }, timeoutMs: 7000 },
      { name: 'ide', transport: 'sse-ide', url: 'https://x/ide' },
    ]) })!
    expect(out.issues).toEqual([])
    expect(out.servers[0]).toMatchObject({ transport: 'sse', url: 'https://x/sse', headers: { Authorization: 'Bearer t' }, timeoutMs: 7000 })
    expect((out.servers[1] as { transport: string }).transport).toBe('sse')
  })

  it('[AC-1] ★ headers 在解析期拒绝非字符串/CRLF，不让 fetch 连接期才炸', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([
      { name: 'a', transport: 'sse', url: 'https://x', headers: { X: 'a\r\nInjected: 1' } },
      { name: 'b', transport: 'http', url: 'https://x', headers: { X: 1 } },
      { name: 'ok', transport: 'http', url: 'https://x', headers: { 'X-OK': 'a\tb' } },
    ]) })!
    expect(out.servers.map((x) => x.serverName)).toEqual(['ok'])
    expect(out.issues.map((i) => i.reason).join('|')).toMatch(/headers\.X 含控制字符|headers\.X 须为字符串/)
  })

  it('[AC-1] ★ ws：ws(s) url 透传；headers/http url 逐条 issue', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([
      { name: 'w', transport: 'ws', url: 'wss://x/ws' },
      { name: 'h', transport: 'ws', url: 'wss://x', headers: { a: 'b' } },
      { name: 'bad', transport: 'ws', url: 'https://x' },
    ]) })!
    expect((out.servers[0] as { transport: string }).transport).toBe('ws')
    expect(out.servers).toHaveLength(1)
    expect(out.issues.map((i) => i.reason).join('|')).toMatch(/ws 不支持 headers|ws url 非法/)
  })

  it('[AC-1] sse 缺 url / 非 http(s) / 带 command ⇒ 逐条 issue', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([
      { name: 'a', transport: 'sse' },
      { name: 'b', transport: 'sse', url: 'ftp://x' },
      { name: 'c', transport: 'sse', url: 'https://x', command: 'nope' },
    ]) })!
    expect(out.servers).toEqual([])
    expect(out.issues.map((i) => i.reason).join('|')).toMatch(/sse 缺合法 url|url 非法|二选一/)
  })

  it('逐条：坏项进 issues、好项保留（一条坏不杀全）', () => {
    const out = parseMcpServersEnv({
      DALUO_MCP_SERVERS: JSON.stringify([
        { name: 'good', command: '/ok' },
        { name: '', command: '/x' }, // 缺 name
        { transport: 'http', url: 'https://x' }, // 缺 name
        { name: 'bad name', command: '/x' }, // name 非法
        { name: 'dup', command: '/a' },
        { name: 'dup', command: '/b' }, // 重名
        { name: 'nourl', transport: 'http' }, // http 缺 url
        { name: 'nocmd', transport: 'stdio' }, // stdio 缺 command
        { name: 'both', command: '/a', url: 'https://x' }, // 双给
        { name: 'weird', transport: 'udp', command: '/a' }, // transport 未知
      ]),
    })!
    // good + dup#1（首现合法）有效；其余全进 issues（一条坏不杀全、重名二次 issue）
    expect(out.servers).toHaveLength(2)
    expect((out.servers[0] as { serverName: string }).serverName).toBe('good')
    expect((out.servers[1] as { serverName: string }).serverName).toBe('dup')
    const reasons = out.issues.map((i) => i.reason)
    expect(reasons.some((r) => r.includes('缺 name'))).toBe(true)
    expect(reasons.some((r) => r.includes('非法'))).toBe(true)
    expect(reasons.some((r) => r.includes('重复'))).toBe(true)
    expect(reasons.some((r) => r.includes('http') && r.includes('url'))).toBe(true)
    expect(reasons.some((r) => r.includes('stdio') && r.includes('command'))).toBe(true)
    expect(reasons.some((r) => r.includes('同时'))).toBe(true)
    expect(reasons.some((r) => r.includes('未知'))).toBe(true)
    expect(out.issues.every((i) => i.index > 0)).toBe(true) // 合法项 index0 无 issue
  })

  it('http url 非 http(s):// → issue', () => {
    const out = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([{ name: 'x', transport: 'http', url: 'ftp://x' }]) })!
    expect(out.servers).toHaveLength(0)
    expect(out.issues.some((i) => i.reason.includes('url 非法'))).toBe(true)
  })
})

/**
 * `effects`（副作用档，spec/mcp-client.md 演进节「per-server 信任档」，2026-09-18）：
 * MCP 工具是**不透明能力**，所以「会不会动世界」只能由装配方声明；**没声明就按 world 处理**
 * （fail-closed）——否则「配了个桌面控制 server」在受限档里会悄悄全权可用。
 */
describe('parseMcpServersEnv：effects（副作用档）', () => {
  it('★ 三种值都透传；缺省**不带**该字段（由工具层补 world）', () => {
    const parsed = parseMcpServersEnv({
      DALUO_MCP_SERVERS: JSON.stringify([
        { name: 'q', command: 'x', effects: 'none' },
        { name: 'l', command: 'x', effects: 'local' },
        { name: 'w', command: 'x', effects: 'world' },
        { name: 'd', command: 'x' },
      ]),
    })
    expect(parsed?.issues).toEqual([])
    expect(parsed?.servers.map((s) => (s as { effects?: string }).effects)).toEqual(['none', 'local', 'world', undefined])
  })

  it('★ 非法值按坏项处置（不静默当缺省）', () => {
    const parsed = parseMcpServersEnv({ DALUO_MCP_SERVERS: JSON.stringify([{ name: 'a', command: 'x', effects: 'desktop' }]) })
    expect(parsed?.servers).toEqual([])
    expect(parsed?.issues[0]?.reason).toContain('effects')
    expect(parsed?.issues[0]?.reason, '错里要给出合法值').toContain('none|local|world')
  })
})
