import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mcpAssemblyFromEnv } from '../src/cli-shared.ts'

/** 产品 MCP 多 server 装配（spec/mcp-client.md 演进）：DALUO_MCP_SERVERS → mcp__<server>__<tool>；坏 server warn 跳过不杀全。 */

const DEMO_STDIO = String.raw`const readline = require('node:readline');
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
    case 'tools/call': {
      const { name, arguments: args } = msg.params || {};
      if (name === 'echo') reply({ content: [{ type: 'text', text: String(args.text) }] });
      else reply({ content: [{ type: 'text', text: 'unknown' }], isError: true });
      break;
    }
    default: reply({ content: [{ type: 'text', text: 'unknown method' }], isError: true });
  }
});`

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mcpassy-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function demoServerPath(): Promise<string> {
  const dir = await tempDir()
  const p = join(dir, 'demo-mcp.cjs')
  await writeFile(p, DEMO_STDIO, 'utf8')
  return p
}

describe('mcpAssemblyFromEnv（产品多 server 装配）', () => {
  it('env 缺省 → undefined（零回归）', async () => {
    const out = await mcpAssemblyFromEnv({})
    expect(out).toBeUndefined()
  })

  it('合法 stdio demo → tools 含 mcp__demo__echo，run 成功，close 可调', async () => {
    const server = await demoServerPath()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handle = await mcpAssemblyFromEnv({
      DALUO_MCP_SERVERS: JSON.stringify([{ name: 'demo', command: process.execPath, args: [server] }]),
    })
    expect(handle).toBeDefined()
    try {
      const names = handle!.tools.map((t) => t.name)
      expect(names).toContain('mcp__demo__echo')
      const echo = handle!.tools.find((t) => t.name === 'mcp__demo__echo')!
      const ok = await echo.run({ text: 'assemble ok' })
      expect(ok).toEqual({ kind: 'success', output: 'assemble ok' })
      expect(warn).not.toHaveBeenCalled()
    } finally {
      handle!.close()
      warn.mockRestore()
    }
  })

  it('混合好 + 坏 stdio + 坏 item → warn 跳过坏项，只留好 server 工具，close 仍关好句柄', async () => {
    const server = await demoServerPath()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handle = await mcpAssemblyFromEnv({
      DALUO_MCP_SERVERS: JSON.stringify([
        { name: 'demo', command: process.execPath, args: [server] },
        { name: 'ghost', command: '/nonexistent/daluo-nope' },
        { transport: 'stdio' }, // 缺 name
      ]),
    })
    expect(handle).toBeDefined()
    try {
      const names = handle!.tools.map((t) => t.name)
      expect(names).toContain('mcp__demo__echo')
      expect(names.some((n) => n.startsWith('mcp__ghost'))).toBe(false)
      expect(warn).toHaveBeenCalled() // 坏 server + 坏 item 各 warn
      // close 幂等可调（好句柄关掉）
      expect(() => handle!.close()).not.toThrow()
    } finally {
      warn.mockRestore()
    }
  })

  it('全部失败 → undefined + warn（特性关不崩）', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const handle = await mcpAssemblyFromEnv({
      DALUO_MCP_SERVERS: JSON.stringify([{ name: 'ghost', command: '/nonexistent/daluo-nope' }]),
    })
    expect(handle).toBeUndefined()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
