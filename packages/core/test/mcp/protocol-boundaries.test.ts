/**
 * 协议边界的「合法 JSON 标量」档（issue #31 / #34 / #35 / #36）。
 *
 * 同一个形状在四处各写一遍读入口：MCP server 的 stdio 循环、MCP client 的 `handleLine`、
 * 外部会话导入的两个解析器。`JSON.parse` **成功**不等于能当对象取字段——`null` 会让
 * `parsed.method` / `msg.id` / `o['type']` 当场解引用抛裸 TypeError；而 `null` 是能完整写出来的
 * 字节序列（不是崩溃残行），协议层必须把它当「一条坏消息」处置并**继续服务**。
 *
 * 判据分两半：**不抛**（进程/命令活着）+ **后续请求仍兑现**（不是靠吞掉整个输入换来的安静）。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

import { afterEach, describe, expect, it } from 'vitest'

import { McpStdioClient } from '../../src/mcp/client.ts'
import { serveMcpStdio, type McpToolServerOptions } from '../../src/mcp/server.ts'
import { parseClaudeSession, parseCodexSession } from '../../src/session/external-import.ts'
import type { Tool } from '../../src/agent/tool.ts'

const mkTool = (name: string): Tool => ({
  name,
  description: `${name} 的描述`,
  parameters: { type: 'object', properties: {} },
  readOnly: true,
  run: async () => ({ kind: 'success', output: 'ok' }),
})

const OPTS: McpToolServerOptions = {
  tools: [mkTool('read_file')],
  callTool: async (name) => ({ content: `ran:${name}`, isError: false }),
  serverInfo: { name: 'daluo', version: '9.9.9' },
}

interface Frame {
  id?: unknown
  result?: unknown
  error?: { code: number; message: string }
}

/** 喂一批「行」给 stdio server，拿回它写出的全部帧。 */
async function runServer(lines: readonly string[]): Promise<Frame[]> {
  const chunks: string[] = []
  const output = new Writable({
    write(c, _e, cb) {
      chunks.push(String(c))
      cb()
    },
  })
  await serveMcpStdio(OPTS, Readable.from(lines), output)
  return chunks
    .join('')
    .trim()
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Frame)
}

const initialize = (id: number): string => JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: {} })

describe('MCP server：stdin 里的合法 JSON 标量（issue #34）', () => {
  it('★ null / 123 / "str" / 数组 / 坏 JSON 各回一条 error，服务不死，随后 initialize 仍兑现', async () => {
    const frames = await runServer(['null\n', '123\n', '"str"\n', '[]\n', 'not-json\n', `${initialize(1)}\n`])
    // 五条坏输入各回一条 error，最后一条 initialize 正常回包
    expect(frames).toHaveLength(6)
    for (const f of frames.slice(0, 4)) expect(f.error?.code).toBe(-32600)
    expect(frames[4]?.error?.code).toBe(-32700) // 坏 JSON 的码没变
    expect(frames[5]?.id).toBe(1)
    expect((frames[5]?.result as { protocolVersion?: string } | undefined)?.protocolVersion).toBeTruthy()
  })
})

describe('MCP server：stdin 末行没有换行（issue #35）', () => {
  it('★ 不带结尾换行的 initialize 也必须兑现（不再随 EOF 被静默丢弃）', async () => {
    const frames = await runServer([initialize(2)]) // 注意：没有 '\n'
    expect(frames).toHaveLength(1)
    expect(frames[0]?.id).toBe(2)
    expect((frames[0]?.result as { protocolVersion?: string } | undefined)?.protocolVersion).toBeTruthy()
  })

  it('★ 末行非法 JSON 也走同一条路径：回 -32700，不静默丢弃', async () => {
    const frames = await runServer(['not-json'])
    expect(frames).toHaveLength(1)
    expect(frames[0]?.error?.code).toBe(-32700)
  })
})

const EVIL_SERVER = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'evil', version: '1' } } });
    // 握手之后追加三行**合法但非对象**的 JSON（协议边界洞的原始触发形态）
    process.stdout.write('null\n123\n"str"\n');
    return;
  }
  if (msg.method === 'tools/list') { send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'e', inputSchema: { type: 'object', properties: {} } }] } }); return; }
  send({ jsonrpc: '2.0', id: msg.id, result: {} });
});`

describe('MCP client：服务端吐合法 JSON null 行（issue #36）', () => {
  const dirs: string[] = []
  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
    dirs.length = 0
  })

  it('★ server 吐 null / 123 / "str" 后客户端不崩，tools/list 仍正常', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-mcp-evil-'))
    dirs.push(dir)
    const server = join(dir, 'evil.cjs')
    await writeFile(server, EVIL_SERVER, 'utf8')
    const client = new McpStdioClient({ command: process.execPath, args: [server] })
    try {
      const decls = await client.listTools()
      expect(decls.map((d) => d.name)).toEqual(['echo'])
    } finally {
      client.close()
    }
  })
})

describe('外部会话导入：源里出现合法 JSON null 行（issue #31）', () => {
  it('★ Claude 分支：null 行按 unknown-entry 记账跳过，其余条目照常导入', () => {
    const text = 'null\n' + JSON.stringify({ type: 'user', message: { role: 'user', content: '你好' } }) + '\n'
    const parsed = parseClaudeSession(text)
    expect(parsed.entries).toEqual([{ type: 'message/user', content: '你好' }])
    expect(parsed.skipped).toContainEqual({ kind: 'unknown-entry', count: 1 })
  })

  it('★ Claude 分支：源只有 null ⇒ 没有可导入的条目（不是 TypeError）', () => {
    const parsed = parseClaudeSession('null\n')
    expect(parsed.entries).toEqual([])
  })

  it('★ Codex 分支：null 行同样记账跳过，其余条目照常导入', () => {
    const text =
      'null\n' +
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] },
      }) +
      '\n'
    const parsed = parseCodexSession(text)
    expect(parsed.entries).toEqual([{ type: 'message/user', content: '你好' }])
    expect(parsed.skipped).toContainEqual({ kind: 'unknown-entry', count: 1 })
  })
})
