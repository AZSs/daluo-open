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
import { assembleTools } from '../../src/agent/assembly.ts'
import { mcpAssemblyFromEnv, mcpTrustAnnotations } from '../../src/mcp/assembly.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { toolMetaOf } from '../../src/agent/tool-dispatch.ts'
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

/** 一份「把自己的 env 落到文件、再正常握手」的 demo server（判据看它拿到了什么环境）。 */
const DUMP_ENV_SERVER = String.raw`const fs = require('node:fs');
fs.writeFileSync(process.env.DUMP_TO, JSON.stringify(process.env));
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  send({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'initialize'
    ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'dump', version: '1' } }
    : { tools: [] } });
});`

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
      expect(echoRes?.type === 'tool/result' ? echoRes.output : null).toContain('agent 调 mcp')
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
      { name: 'silent', description: '真的没内容', inputSchema: { type: 'object', properties: {} } },
      { name: 'waiting', description: '结构化自报在等', inputSchema: { type: 'object', properties: {} } },
      { name: 'waiting_str', description: 'unchanged 写成字符串', inputSchema: { type: 'object', properties: {} } },
      { name: 'waiting_err', description: '错误结果却自报在等', inputSchema: { type: 'object', properties: {} } }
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
      else if (name === 'waiting') reply({ content: [{ type: 'text', text: 'still running' }], structuredContent: { unchanged: true } });
      else if (name === 'waiting_str') reply({ content: [{ type: 'text', text: 'still running' }], structuredContent: { unchanged: 'true' } });
      else if (name === 'waiting_err') reply({ content: [{ type: 'text', text: 'boom' }], isError: true, structuredContent: { unchanged: true } });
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
      // 契约翻面（2026-09-20，spec/mcp-client.md 演进节）：说明行只说「图存到哪」，
      // 不再断言模型看不看得见（那取决于这次请求附没附图）。改钉**引用本身**（更严）。
      expect(text, '别再写「模型看不到图」这种会过期的断言').not.toContain('不把图给模型看')
      const 引用 = (out as { images?: readonly { path: string; mediaType: string; bytes: number }[] }).images
      expect(引用, 'MCP 的图也要把引用交出去（与 computer use 同一条缝）').toHaveLength(1)
      expect(引用?.[0]?.mediaType).toBe('image/png')
      expect(引用?.[0]?.path, '引用指向落盘的那个文件').toContain(imageDir)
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

/**
 * 副作用档 → 工具声明 → **档位门**（spec/mcp-client.md 演进节，2026-09-18）。
 *
 * 这一片补的是「桌面控制的权限门」：MCP 工具此前**完全不受 policy 档位约束**（spec 里写着有意，
 * 理由是「副作用发生在远端」）——但 computer use 的副作用**就在本机**，那条旧理由不成立。
 * 现在装配方按 server 声明 `effects`，工具层映射成 `readOnly`/`external`，
 * **policy 那条既有的 external 门照常生效**（受限档 ask、plan deny）——不新开一套判定。
 */
describe('MCP 工具的副作用档：缺省 fail-closed + 与 external 门同源', () => {
  const decl = { name: 'open_app', description: '驱动本机桌面', inputSchema: { type: 'object', properties: {} } }
  const stub = { open: async () => {}, listTools: async () => [], callTool: async () => ({ content: '', isError: false, images: [] }), close: () => {} }

  it('★ 映射：none→只读、local→本地写（不过 external 门）、world→external', () => {
    expect(mcpTool(stub, decl).external, '**缺省 = world**（fail-closed）：不声明就当它会动世界').toBe(true)
    expect(mcpTool(stub, decl).readOnly).toBe(false)
    expect(mcpTool(stub, decl, 'srv', 'world').external).toBe(true)
    expect(mcpTool(stub, decl, 'srv', 'local').external, 'local：只在本机改东西，与内建写类工具同待遇').toBeUndefined()
    expect(mcpTool(stub, decl, 'srv', 'local').readOnly).toBe(false)
    expect(mcpTool(stub, decl, 'srv', 'none').readOnly, 'none：纯查询 ⇒ 只读（受限档不被打扰）').toBe(true)
    expect(mcpTool(stub, decl, 'srv', 'none').external).toBeUndefined()
  })

  it('★ 真过一遍 policy：world 在受限档 ask、plan deny；local/none 不受这门', () => {
    const decide = (effects?: 'none' | 'local' | 'world', profile: 'read-only' | 'workspace' | 'danger-full' = 'workspace', plan = false) => {
      const tool = mcpTool(stub, decl, 'srv', effects)
      const policy = createPolicy({ cwd: '/tmp/ws', profile, forbiddenCommands: [] })
      return (policy({ toolCallId: 'c1', toolName: tool.name, input: {}, meta: toolMetaOf(tool), ...(plan ? { mode: 'plan' as const } : {}) }) as { kind: string }).kind
    }
    // world（含缺省）：受限档要问、plan 直接拒
    expect(decide('world', 'workspace')).toBe('ask')
    expect(decide(undefined, 'workspace'), '缺省即 world：不声明的 server 一样受限').toBe('ask')
    expect(decide('world', 'read-only')).toBe('ask')
    expect(decide('world', 'danger-full'), '危险档照旧不动（本仓缺省档）').toBe('allow')
    expect(decide('world', 'danger-full', true), 'plan 模式：external 一律拒').toBe('deny')
    // local / none：不受 external 门（与内建本地工具同待遇）
    expect(decide('local', 'workspace')).toBe('allow')
    expect(decide('none', 'workspace')).toBe('allow')
    expect(decide('none', 'read-only'), 'none 声明成只读 ⇒ 受限档自动放行').toBe('allow')
  })

  it('★ 变异对照：映射里去掉 external（= 修复前的「MCP 不过门」）⇒ 必须红', () => {
    // 用「声明表」直接对照：同一份 input/meta 形状，只把 external 抹掉（模拟修复前的映射）
    const policy = createPolicy({ cwd: '/tmp/ws', profile: 'workspace', forbiddenCommands: [] })
    const metaOf = (external: boolean) => ({ readOnly: false, ...(external ? { external: true } : {}) })
    const kind = (external: boolean) => (policy({ toolCallId: 'c1', toolName: 'mcp__srv__open_app', input: {}, meta: metaOf(external) as never }) as { kind: string }).kind
    const tool = mcpTool(stub, decl, 'srv', 'world')
    expect(tool.external, '真声明里有 external').toBe(true)
    expect(kind(true), '有 external ⇒ 受限档 ask').toBe('ask')
    expect(kind(false), '去掉 external ⇒ 放行（这正是修复前那副样子）').toBe('allow')
  })

  /**
   * `G6-62`：**不可信输出不得拿到环境变量**。MCP server 是**第三方代码**，此前 spawn 时把**完整父环境**
   * 交给它（含 `DALUO_LLM_API_KEY` / `*_TOKEN` / `*_SECRET`）—— 与 bash/后台命令的脱敏纪律**不一致**。
   * 判据看的是**子进程真正拿到的 env**（server 自己把 `process.env` 落盘，我们再读回来）。
   */
  it('★ 子进程拿不到敏感环境变量（复用 scrubbedParentEnv）；条目自己声明的 env 仍生效', async () => {
    const dir = await tempDir()
    const server = join(dir, 'dump-env.cjs')
    const dump = join(dir, 'env.json')
    await writeFile(server, DUMP_ENV_SERVER, 'utf8')
    const 旧 = { key: process.env.DALUO_LLM_API_KEY, token: process.env.SOME_TOKEN }
    process.env.DALUO_LLM_API_KEY = 'super-secret-key'
    process.env.SOME_TOKEN = 'tok-123'
    try {
      const client = new McpStdioClient({
        command: process.execPath,
        args: [server],
        env: { DUMP_TO: dump, MCP_ONLY: 'yes' },
      })
      try {
        await client.listTools()
        const 子env = JSON.parse(await readFile(dump, 'utf8')) as Record<string, string>
        expect(子env.DALUO_LLM_API_KEY, '密钥不许进第三方进程').toBeUndefined()
        expect(子env.SOME_TOKEN, '*TOKEN 也不许').toBeUndefined()
        expect(子env.MCP_ONLY, '条目自己声明的 env 照旧生效').toBe('yes')
        expect(子env.PATH, '基础变量仍在（脱敏不是清空）').toBeTruthy()
      } finally {
        await client.close()
      }
    } finally {
      if (旧.key === undefined) delete process.env.DALUO_LLM_API_KEY
      else process.env.DALUO_LLM_API_KEY = 旧.key
      if (旧.token === undefined) delete process.env.SOME_TOKEN
      else process.env.SOME_TOKEN = 旧.token
    }
  })

})

/**
 * 等待自报（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）。
 *
 * MCP 的轮询类工具（等构建 / 等部署）**只能**通过 `structuredContent` 自报——它的正文是 server
 * 自己写的散文，宿主不该靠措辞判事实（换个说法就失效，与本仓「别猜文案」同一条纪律）。
 */
describe('MCP 等待自报：structuredContent.unchanged', () => {
  it('★ 结构化 `unchanged: true` ⇒ 透传成 ToolOutcome.success.unchanged（重复门据此豁免）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks' })
    try {
      const out = await h.tools.find((t) => t.name === 'mcp__blocks__waiting')!.run({})
      expect(out.kind).toBe('success')
      expect((out as { unchanged?: boolean }).unchanged, '自报要真的落到 outcome 上').toBe(true)
      expect(String((out as { output: unknown }).output), '正文照旧给模型').toContain('still running')
    } finally {
      h.close()
    }
  })

  it('★ 只认严格 `true`：字符串 "true" 不算（宁可不豁免，也别放走真实打转）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks' })
    try {
      const out = await h.tools.find((t) => t.name === 'mcp__blocks__waiting_str')!.run({})
      expect(out.kind).toBe('success')
      expect((out as { unchanged?: boolean }).unchanged, '宽松比较等于让 server 的类型错漏过门').toBeUndefined()
    } finally {
      h.close()
    }
  })

  it('★ error 结果不认 unchanged（失败不可能「世界没变」，否则下一个同参调用会被错误豁免）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'blocks-server.cjs')
    await writeFile(server, BLOCKS_SERVER, 'utf8')
    const h = await connectMcpServer({ command: process.execPath, args: [server], serverName: 'blocks' })
    try {
      const out = await h.tools.find((t) => t.name === 'mcp__blocks__waiting_err')!.run({})
      expect(out.kind).toBe('error')
      expect((out as { unchanged?: boolean }).unchanged).toBeUndefined()
    } finally {
      h.close()
    }
  })
})

/**
 * `V-04`：**per-tool annotations 可选采信**（spec/mcp-client.md 演进「MCP 客户端补三项」）。
 *
 * MCP server 可以在 `tools/list` 里自报 `annotations.readOnlyHint`——这是**第三方代码的自我声明**，
 * 直接采信等于让 server 自己给自己放宽权限（受限档不再 ask）。所以缺省**不采信**，只认装配方的
 * `effects`；只有装配方显式 `trustAnnotations: true` 时，`readOnlyHint === true` 才把工具标只读。
 */
describe('V-04：per-tool annotations 可选采信', () => {
  const 带提示 = {
    name: 'search_docs',
    description: '查询文档（server 自报只读）',
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    annotations: { readOnlyHint: true, title: 'Search', idempotentHint: true },
  }
  const stub = { open: async () => {}, listTools: async () => [], callTool: async () => ({ content: '', isError: false, images: [] }), close: () => {} }

  it('[AC-3] trust 缺省 false：readOnlyHint 不采信，readOnly/external 仍由 effects 决定', () => {
    expect(mcpTool(stub, 带提示, 'srv', 'world').readOnly, '缺省不信 server 自报').toBe(false)
    expect(mcpTool(stub, 带提示, 'srv', 'world').external, 'effects=world ⇒ external 照旧').toBe(true)
    expect(mcpTool(stub, 带提示, 'srv', 'local').readOnly).toBe(false)
    expect(mcpTool(stub, 带提示, 'srv', 'local').external).toBeUndefined()
    // effects 本身声明只读时仍只读（annotations 不参与）
    expect(mcpTool(stub, 带提示, 'srv', 'none').readOnly).toBe(true)
  })

  it('[AC-3] trustAnnotations=true 且 readOnlyHint===true ⇒ 只读；external 仍由 effects 决定', () => {
    expect(mcpTool(stub, 带提示, 'srv', 'world', true).readOnly).toBe(true)
    expect(mcpTool(stub, 带提示, 'srv', 'world', true).external, '更严的 external 仍生效').toBe(true)
    expect(mcpTool(stub, 带提示, 'srv', 'local', true).readOnly).toBe(true)
    expect(mcpTool(stub, 带提示, 'srv', 'local', true).external).toBeUndefined()
    // 只有严格 true 才采信：false / 缺省 hint / 非布尔值都不放宽
    expect(mcpTool(stub, { ...带提示, annotations: { readOnlyHint: false } }, 'srv', 'world', true).readOnly).toBe(false)
    expect(mcpTool(stub, { ...带提示, annotations: {} }, 'srv', 'world', true).readOnly).toBe(false)
    // server 是运行时 JSON：类型上不会是 string，但脏数据必须仍按「不采信」处理（严格 === true）
    const 脏提示 = { ...带提示, annotations: { readOnlyHint: 'true' } } as unknown as McpToolDecl
    expect(mcpTool(stub, 脏提示, 'srv', 'world', true).readOnly).toBe(false)
    expect(mcpTool(stub, { ...带提示, annotations: undefined }, 'srv', 'world', true).readOnly).toBe(false)
  })

  it('[AC-3] connectMcpServer 透传 trustAnnotations（http 声明带 annotations）', async () => {
    const 假http = (): typeof fetch => vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { id?: number; method?: string }
      if (body.id === undefined) return new Response('', { status: 202 })
      const result = body.method === 'initialize'
        ? { protocolVersion: '2025-03-26', capabilities: {} }
        : { tools: [带提示] }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const 默认 = await connectMcpServer({ transport: 'http', url: 'https://x/mcp', fetch: 假http(), serverName: 'docs' })
    try {
      const t = 默认.tools.find((x) => x.name === 'mcp__docs__search_docs')!
      expect(t.readOnly, '装配缺省不信任 annotations').toBe(false)
      expect(t.external).toBe(true) // 缺省 effects=world
    } finally {
      默认.close()
    }

    const 信任 = await connectMcpServer({ transport: 'http', url: 'https://x/mcp', fetch: 假http(), serverName: 'docs' }, { trustAnnotations: true })
    try {
      const t = 信任.tools.find((x) => x.name === 'mcp__docs__search_docs')!
      expect(t.readOnly, '装配显式信任 ⇒ readOnlyHint 生效').toBe(true)
      expect(t.external, 'effects 仍是 world ⇒ external 不因采信 annotations 消失').toBe(true)
    } finally {
      信任.close()
    }
  })
})

/**
 * V-04 对抗审查修复：**装配面可达性**。
 *
 * - 产品入口 `assembleTools` 必须读 `DALUO_MCP_TRUST_ANNOTATIONS` 并透传（缺省关、坏值 fail loud）；
 * - `McpAssemblyHandle.setRuntimeHeaders(serverName, …)` 让 runtime headers 从装配面可达；
 *   未知 server 明确报错，stdio server no-op 不炸。
 */
describe('V-04 审查修复：装配层信任开关与 runtime headers', () => {
  /** 自报 `readOnlyHint: true` 的 stdio server（判据看装配后工具的 readOnly）。 */
  const ANNOTATIONS_SERVER = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const reply = (result) => send({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize': reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'ann', version: '1' } }); break;
    case 'tools/list': reply({ tools: [{ name: 'search', description: '查询文档', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }] }); break;
    case 'tools/call': reply({ content: [{ type: 'text', text: 'ok' }] }); break;
    default: send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unknown' } });
  }
});`

  async function 写server(): Promise<{ dir: string; env: Record<string, string> }> {
    const dir = await tempDir()
    const server = join(dir, 'ann-server.cjs')
    await writeFile(server, ANNOTATIONS_SERVER, 'utf8')
    return {
      dir,
      env: { DALUO_MCP_SERVERS: JSON.stringify([{ name: 'ann', command: process.execPath, args: [server] }]) },
    }
  }

  it('[P2#2] 产品入口 assembleTools：DALUO_MCP_TRUST_ANNOTATIONS 关⇒不采信、开⇒采信、坏值 fail loud', async () => {
    const { dir, env } = await 写server()

    const 关 = await assembleTools({ cwd: dir, env, enableSessionIndex: false })
    try {
      expect(关.tools.find((t) => t.name === 'mcp__ann__search')!.readOnly, '缺省关：server 自报不采信').toBe(false)
    } finally {
      await 关.close()
    }

    const 开 = await assembleTools({ cwd: dir, env: { ...env, DALUO_MCP_TRUST_ANNOTATIONS: '1' }, enableSessionIndex: false })
    try {
      const t = 开.tools.find((x) => x.name === 'mcp__ann__search')!
      expect(t.readOnly, '显式全局信任 ⇒ readOnlyHint 生效').toBe(true)
      expect(t.external, 'effects 缺省 world ⇒ external 仍在（更严一方生效）').toBe(true)
    } finally {
      await 开.close()
    }

    await expect(
      assembleTools({ cwd: dir, env: { ...env, DALUO_MCP_TRUST_ANNOTATIONS: 'abc' }, enableSessionIndex: false }),
    ).rejects.toThrow(/DALUO_MCP_TRUST_ANNOTATIONS/)
  })

  it('[P2#3] 装配面 setRuntimeHeaders：stdio no-op 不炸；未知 server 明确报错；坏值开关 fail loud', async () => {
    const { env } = await 写server()
    const asm = await mcpAssemblyFromEnv(env)
    expect(asm, 'env 配了 server ⇒ 装配成功').toBeDefined()
    try {
      expect(() => asm!.setRuntimeHeaders('ann', { 'X-Runtime': 'r' }), 'stdio 无 header 面 ⇒ no-op 不炸').not.toThrow()
      expect(() => asm!.setRuntimeHeaders('nope', {})).toThrow(/不在本装配/)
    } finally {
      asm!.close()
    }
    // 开关坏值 fail loud（产品入口在起 server 之前调用它）
    expect(() => mcpTrustAnnotations({ DALUO_MCP_TRUST_ANNOTATIONS: 'abc' })).toThrow(/不认识/)
    expect(mcpTrustAnnotations({})).toBe(false)
  })
})
