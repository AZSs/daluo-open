import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { connectMcpServer, mcpTool } from '../../src/mcp/tools.ts'
import { McpStdioClient } from '../../src/mcp/client.ts'
import type { McpToolDecl } from '../../src/mcp/client.ts'

/** MCP 客户端（spec/mcp-client.md）：真 spawn 一个内联 demo stdio server，验证全链路（非 mock）。 */

const DEMO_SERVER = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return; // notification
  const id = msg.id;
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  const err = (message) => send({ jsonrpc: '2.0', id, error: { code: -32000, message } });
  switch (msg.method) {
    case 'initialize': reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'demo', version: '1' } }); break;
    case 'tools/list': reply({ tools: [
      { name: 'echo', description: '回显文本', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'add', description: '两数相加', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a','b'] } },
      { name: 'fail', description: '故意报错', inputSchema: { type: 'object', properties: {} } }
    ] }); break;
    case 'tools/call': {
      const { name, arguments: args } = msg.params || {};
      if (name === 'echo') reply({ content: [{ type: 'text', text: String(args.text) }] });
      else if (name === 'add') reply({ content: [{ type: 'text', text: String(args.a + args.b) }] });
      else if (name === 'fail') reply({ content: [{ type: 'text', text: '演示失败' }], isError: true });
      else err('unknown tool ' + name);
      break;
    }
    default: err('unknown method ' + msg.method);
  }
});`

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mcp-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('MCP stdio client（真进程）', () => {
  it('握手 + tools/list 返回声明；callTool echo/add；server error → isError', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-server.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const client = new McpStdioClient({ command: process.execPath, args: [server] })
    try {
      const decls = await client.listTools()
      const names = decls.map((d) => d.name)
      expect(names).toContain('echo')
      expect(names).toContain('add')
      const echo = await client.callTool('echo', { text: 'hi-42' })
      expect(echo.content).toBe('hi-42')
      expect(echo.isError).toBe(false)
      const add = await client.callTool('add', { a: 2, b: 3 })
      expect(add.content).toBe('5')
      const fail = await client.callTool('fail', {})
      expect(fail.isError).toBe(true)
    } finally {
      client.close()
    }
  })

  it('connectMcpServer → 工具注册为 daluo Tool，run 可调（含 isError → error result）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-server.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const handle = await connectMcpServer({ command: process.execPath, args: [server] })
    try {
      const names = handle.tools.map((t) => t.name)
      expect(names).toContain('echo')
      const echoTool = handle.tools.find((t) => t.name === 'echo')!
      const ok = await echoTool.run({ text: 'hello mcp' })
      expect(ok).toEqual({ kind: 'success', output: 'hello mcp' })
      const failTool = handle.tools.find((t) => t.name === 'fail')!
      const bad = await failTool.run({})
      expect(bad.kind).toBe('error')
    } finally {
      handle.close()
    }
  })

  it('子进程启动失败 → connect fail loud（清晰 error）', async () => {
    await expect(
      connectMcpServer({ command: '/nonexistent/daluo-nope', args: [] }),
    ).rejects.toThrow(/spawn|ENOENT|MCP/)
  })

  it('MCP 工具经 AgentRunner 被 LLM 调用（mock LLM 触发 echo → tool/result 正确）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-server.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const handle = await connectMcpServer({ command: process.execPath, args: [server] })
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const responses: { toolCalls?: LlmToolCall[]; content?: string }[] = [
        { toolCalls: [{ id: 'call_e', type: 'function' as const, name: 'echo', arguments: JSON.stringify({ text: 'agent 调 mcp' }) }] },
        { content: '回显成功' },
      ]
      let i = 0
      const fetchMock = vi.fn(async () => {
        const r = responses[Math.min(i, responses.length - 1)]!
        i += 1
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop', message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) } }],
        }), { status: 200 })
      }) as unknown as typeof fetch
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
      const runner = new AgentRunner()
      const result = await runner.run({
        prompt: '调用 mcp echo 回显 agent 调 mcp',
        sessionId: 's1', logFile, llm, decision,
        tools: handle.tools,
      })
      expect(result.reply).toContain('回显成功')
      const log = await EventLog.restore(logFile)
      const echoRes = log.snapshot().find((e) => e.type === 'tool/result' && e.toolCallId === 'call_e')
      expect(echoRes?.type === 'tool/result' ? echoRes.output : null).toBe('agent 调 mcp')
      await decision.fiber.dispose()
    } finally {
      handle.close()
    }
  })

  it('mcpTool 包装保留 description/schema（无 serverName → raw 名）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-server.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const decl: McpToolDecl = { name: 'echo', description: '回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
    const client = new McpStdioClient({ command: process.execPath, args: [server] })
    const tool = mcpTool(client, decl)
    expect(tool.name).toBe('echo')
    expect((tool.parameters as Record<string, unknown>).required).toContain('text')
    expect(tool.description).toContain('回显')
    // 显式 serverName → mcp__<serverName>__<tool> 命名空间
    const nsTool = mcpTool(client, decl, 'demo')
    expect(nsTool.name).toBe('mcp__demo__echo')
    const run = await nsTool.run({ text: 'hi' })
    expect(run).toEqual({ kind: 'success', output: 'hi' })
  })
})
