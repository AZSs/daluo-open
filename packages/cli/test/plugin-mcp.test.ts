/**
 * 插件 MCP 的 **CLI 接线**（`spec/plugins-agents-mcp.md` AC-8）：
 * `assembleProductTools({ configHome })` 必须真的把插件 `.mcp.json` 接进工具面。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { agentProfileRoots, loadAgentProfile } from '@daluo/core'
import { assembleProductTools } from '../src/cli-shared.ts'

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-cli-plugin-mcp-'))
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
    case 'tools/call': reply({ content: [{ type: 'text', text: 'PLUGIN_MCP_ECHO:' + String(msg.params.arguments.text) }] }); break;
    default: reply({});
  }
});`

async function 写插件(根: string): Promise<{ 脚本: string; configHome: string }> {
  const configHome = join(根, 'xdg', 'daluo')
  const 包 = join(configHome, 'plugins', 'p')
  const 脚本 = join(包, 'scripts', 'server.cjs')
  await mkdir(join(包, 'scripts'), { recursive: true })
  await mkdir(join(包, '.claude-plugin'), { recursive: true })
  await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
  await writeFile(脚本, DEMO_SERVER, 'utf8')
  await writeFile(join(包, '.mcp.json'), JSON.stringify({
    mcpServers: { demo: { command: process.execPath, args: [脚本] } },
  }), 'utf8')
  await mkdir(join(包, 'agents'), { recursive: true })
  await writeFile(join(包, 'agents', 'helper.md'), '---\ndescription: 插件助手\n---\nAGENT_MARKER\n', 'utf8')
  return { 脚本, configHome }
}

describe('插件 MCP：CLI 接线（AC-8）', () => {
  it('[AC-8] ★ assembleProductTools 带 configHome ⇒ 插件 MCP 工具进工具面', async () => {
    const 根 = await 临时目录()
    const { configHome } = await 写插件(根)
    const a = await assembleProductTools({
      cwd: 根,
      configHome,
      env: { DALUO_PLUGIN_MCP: '1', DALUO_BUILTIN_SKILLS: '0' },
    })
    try {
      expect(a.tools.map((t) => t.name)).toContain('mcp__demo__echo')
    } finally {
      await a.close()
    }
  })

  it('[AC-9] ★ 临时 XDG：插件 agent 可加载 + 插件 MCP echo 在工具面（同一插件）', async () => {
    const 根 = await 临时目录()
    const { configHome } = await 写插件(根)
    const roots = agentProfileRoots(根, configHome, {})
    const 档 = loadAgentProfile('p:helper', roots)
    expect(档.scope).toBe('plugin')
    expect(档.prompt).toContain('AGENT_MARKER')
    const a = await assembleProductTools({ cwd: 根, configHome, env: { DALUO_PLUGIN_MCP: '1', DALUO_BUILTIN_SKILLS: '0' } })
    try {
      const echo = a.tools.find((t) => t.name === 'mcp__demo__echo')
      expect(echo).toBeDefined()
      const out = await echo!.run({ text: 'hello' })
      expect(out.kind).toBe('success')
      expect('output' in out ? out.output : '').toContain('PLUGIN_MCP_ECHO:hello')
    } finally {
      await a.close()
    }
  })

  it('[AC-8] ★ 显式 DALUO_MCP_SERVERS 同名时插件声明被忽略（显式胜）', async () => {
    const 根 = await 临时目录()
    const { configHome } = await 写插件(根)
    const 显式脚本 = join(根, 'explicit.cjs')
    await writeFile(显式脚本, DEMO_SERVER.replaceAll('PLUGIN_MCP_ECHO:', 'EXPLICIT_MCP_ECHO:'), 'utf8')
    const a = await assembleProductTools({
      cwd: 根,
      configHome,
      env: {
        DALUO_PLUGIN_MCP: '1',
        DALUO_BUILTIN_SKILLS: '0',
        DALUO_MCP_SERVERS: JSON.stringify([{ name: 'demo', command: process.execPath, args: [显式脚本] }]),
      },
    })
    try {
      const echo = a.tools.find((t) => t.name === 'mcp__demo__echo')
      expect(echo).toBeDefined()
      const out = await echo!.run({ text: 'hello' })
      expect(out.kind).toBe('success')
      const 文本 = 'output' in out ? out.output : ''
      expect(文本, '显式 env 的同名 server 必须胜出').toContain('EXPLICIT_MCP_ECHO:hello')
      expect(文本).not.toContain('PLUGIN_MCP_ECHO:hello')
    } finally {
      await a.close()
    }
  })
})
