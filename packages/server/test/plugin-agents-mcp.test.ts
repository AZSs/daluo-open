/** 插件 MCP 的 **server 接线**（`spec/plugins-agents-mcp.md` AC-8）：buildTools 走 configDir。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createToolAssembly } from '../src/tool-assembly.ts'

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-server-plugin-mcp-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

const DEMO_SERVER = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const id = msg.id;
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  switch (msg.method) {
    case 'initialize': reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'demo', version: '1' } }); break;
    case 'tools/list': reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] }); break;
    case 'tools/call': reply({ content: [{ type: 'text', text: String(msg.params.arguments.text) }] }); break;
    default: reply({});
  }
});`

describe('插件 MCP：开关（AC-7）', () => {
  it('[AC-7] ★ 坏 DALUO_PLUGIN_MCP 在 createToolAssembly 构造时 fail loud', async () => {
    const 根 = await 临时目录()
    expect(() => createToolAssembly({
      opts: { env: { DALUO_PLUGIN_MCP: 'abc' }, configHome: 根 } as never,
      root: () => 根,
      configDir: () => 根,
      llm: () => ({}) as never,
      profile: () => 'danger-full',
      singleActiveChannel: () => undefined,
    })).toThrow(/DALUO_PLUGIN_MCP/)
  })
})

describe('插件 MCP：server 接线（AC-8）', () => {
  it('[AC-8] ★ buildTools 用 configDir 发现插件 .mcp.json 并接出工具', async () => {
    const 根 = await 临时目录()
    const configHome = join(根, 'cfg')
    const 包 = join(configHome, 'plugins', 'p')
    await mkdir(join(包, '.claude-plugin'), { recursive: true })
    await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
    const 脚本 = join(包, 'scripts', 'server.cjs')
    await mkdir(join(包, 'scripts'), { recursive: true })
    await writeFile(脚本, DEMO_SERVER, 'utf8')
    await writeFile(join(包, '.mcp.json'), JSON.stringify({
      mcpServers: { demo: { command: process.execPath, args: [脚本] } },
    }), 'utf8')
    const bridge = createToolAssembly({
      opts: { env: { DALUO_PLUGIN_MCP: '1' }, configHome } as never,
      root: () => 根,
      configDir: () => configHome,
      llm: () => ({}) as never,
      profile: () => 'danger-full',
      singleActiveChannel: () => undefined,
    })
    const built = await bridge.buildTools()
    try {
      expect(built.tools.map((t) => t.name)).toContain('mcp__demo__echo')
    } finally {
      await bridge.close()
    }
  })
})
