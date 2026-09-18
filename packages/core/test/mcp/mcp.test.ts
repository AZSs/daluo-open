import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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

/**
 * 非文本内容块（spec/mcp-client.md 决策 6「image/其它 → **忽略并注明**」，2026-09-18 才真的做到）。
 *
 * **为什么要单列**：这条承诺从 C2 起就写在 spec 里，实现里却只有 `filter(type==='text')`——
 * 截图/音频/资源块**一个字节都不说地被丢掉**，「只有图的调用」回给模型四个字 `(无输出)`。
 * computer use 这类 server 的主要产出**就是截图**，在这条上是彻底瞎的。
 * 样本形状取自上游 MCP 结果契约（`content[]` 里混 text / image(data+mimeType) / audio / resource）。
 */
// 1x1 真实 PNG（测试与假 server 共用同一份 base64 —— 占位符注入，避免两处漂移）
const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
const BLOCKS_SERVER = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
// 1x1 PNG（真实字节，用来核对落盘内容一模一样）
const PNG = '__PNG_1X1__';
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const id = msg.id;
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  switch (msg.method) {
    case 'initialize': reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'blocks', version: '1' } }); break;
    case 'tools/list': reply({ tools: [
      { name: 'text_and_shot', description: '文本 + 截图', inputSchema: { type: 'object', properties: {} } },
      { name: 'shot_only', description: '只有截图', inputSchema: { type: 'object', properties: {} } },
      { name: 'other_blocks', description: '音频 + 资源', inputSchema: { type: 'object', properties: {} } },
      { name: 'shot_big', description: '超大图', inputSchema: { type: 'object', properties: {} } },
      { name: 'silent', description: '真的没内容', inputSchema: { type: 'object', properties: {} } }
    ] }); break;
    case 'tools/call': {
      const name = (msg.params || {}).name;
      if (name === 'text_and_shot') reply({ content: [{ type: 'text', text: '窗口已找到' }, { type: 'image', data: PNG, mimeType: 'image/png' }] });
      else if (name === 'shot_only') reply({ content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] });
      else if (name === 'other_blocks') reply({ content: [
        { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' },
        { type: 'resource', resource: { uri: 'file:///tmp/x.txt', mimeType: 'text/plain' } }
      ] });
      else if (name === 'shot_big') reply({ content: [{ type: 'image', data: Buffer.alloc(4096).toString('base64'), mimeType: 'image/png' }] });
      else if (name === 'silent') reply({ content: [] });
      break;
    }
    default: break;
  }
});`.replace('__PNG_1X1__', PNG_1X1)

describe('MCP 非文本内容块：不静默丢、说明里点名、图片落盘可核对', () => {
  it('★ 文本+图片：文本保留、图落盘**字节一模一样**、说明如实（模型看不到图）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const imageDir = join(dir, 'mcp-images')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks', artifactDir: imageDir })
    try {
      const tool = h.tools.find((t) => t.name === 'mcp__blocks__text_and_shot')!
      const out = await tool.run({})
      expect(out.kind).toBe('success')
      const text = String((out as { output: unknown }).output)
      expect(text, '文本块照旧给模型').toContain('窗口已找到')
      expect(text, '图片必须被点名（含类型与体积）').toMatch(/\[图片块 1：image\/png，约 \d+\.\dKB/)
      expect(text, '说清它落了哪个盘').toContain(imageDir)
      expect(text, '如实说清模型这一版看不到图，不许写成「见截图」').toContain('本版本不把图给模型看')
      // **决定性的一条**：落盘内容与 server 发出来的 base64 **字节一致**（不是「打印了个路径」就算过）
      const files = await readdir(imageDir)
      expect(files, '真写了一个文件').toHaveLength(1)
      expect(files[0]).toMatch(/^blocks-text_and_shot-\d+-1\.png$/)
      const bytes = await readFile(join(imageDir, files[0]!))
      const expected = Buffer.from(PNG_1X1, 'base64')
      expect(createHash('md5').update(bytes).digest('hex'), '落盘字节与上游发的图完全一致').toBe(createHash('md5').update(expected).digest('hex'))
      // 1x1 PNG 的魔数也在（防止「写了个空文件」也算过）
      expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    } finally {
      h.close()
    }
  })

  it('★ 只有图片：**不许**退化成「(无输出)」（修复前正是这四个字）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks', artifactDir: join(dir, 'imgs') })
    try {
      const tool = h.tools.find((t) => t.name === 'mcp__blocks__shot_only')!
      const out = await tool.run({})
      const text = String((out as { output: unknown }).output)
      expect(text, '修复前这里恒为 (无输出)').not.toBe('(无输出)')
      expect(text).toContain('image/png')
    } finally {
      h.close()
    }
  })

  it('★ 音频/资源块也点名类型；真的空内容才回「(无输出)」', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks' })
    try {
      const other = String((await h.tools.find((t) => t.name === 'mcp__blocks__other_blocks')!.run({}) as { output: unknown }).output)
      expect(other, '音频点名').toContain('type=audio')
      expect(other, '资源点名').toContain('type=resource')
      const silent = await h.tools.find((t) => t.name === 'mcp__blocks__silent')!.run({})
      expect(String((silent as { output: unknown }).output), '真没内容时 (无输出) 才是对的').toBe('(无输出)')
    } finally {
      h.close()
    }
  })

  it('★ 没给目录：照样点名（只注明不落盘），不许静默', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks' })
    try {
      const text = String((await h.tools.find((t) => t.name === 'mcp__blocks__shot_only')!.run({}) as { output: unknown }).output)
      expect(text).toContain('image/png')
      expect(text, '说清为什么没落盘').toContain('没有可写目录')
      expect(existsSync(join(dir, 'blocks-shot_only-1.png')), '没给目录就不该凭空写文件').toBe(false)
    } finally {
      h.close()
    }
  })

  it('★ 超上限的图：**照样点名 + 说明未落盘的原因**（不许因为超限就退回静默）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    // 上限压到 1KB：server 那张 4KB 的图必须被拒
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks', artifactDir: join(dir, 'imgs'), imageMaxBytes: 1024 })
    try {
      const text = String((await h.tools.find((t) => t.name === 'mcp__blocks__shot_big')!.run({}) as { output: unknown }).output)
      expect(text).toContain('image/png')
      expect(text, '说清是超上限没落盘').toContain('超过每次')
      expect(existsSync(join(dir, 'imgs')), '被拒的图不该落盘').toBe(false)
    } finally {
      h.close()
    }
  })
})
