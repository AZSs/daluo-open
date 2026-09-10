import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MemoryLog } from '@daluo/core'
import { assembleTools } from '../src/cli-shared.ts'

/** 产品工具装配（spec/c3-lsp.md 演进）：assembleTools 把 LSP 工具 + 后置诊断 probe + MCP + 记忆一处收口；未配 env 零回归。 */

const DEMO_LSP = String.raw`function send(msg){ const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body); }
let buf = '';
function handle(body){
  let msg; try { msg = JSON.parse(body); } catch { return; }
  if (msg.id !== undefined) {
    const id = msg.id;
    const reply = (result) => send({ jsonrpc: '2.0', id, result });
    switch (msg.method) {
      case 'initialize': reply({ capabilities: { textDocumentSync: 1 } }); break;
      case 'textDocument/documentSymbol': reply([{ name: 'demoFn', kind: 12, range: { start: { line: 0, character: 0 } } }]); break;
      default: reply(null);
    }
  } else if (msg.method === 'textDocument/didOpen') {
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: msg.params.textDocument.uri, diagnostics: [] } });
  } else if (msg.method === 'textDocument/didChange') {
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: msg.params.textDocument.uri, diagnostics: [] } });
  } else if (msg.method === 'exit') { process.exit(0); }
}
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  for (;;) {
    const m = /\r?\n\r?\n/.exec(buf);
    if (!m) return;
    const head = buf.slice(0, m.index);
    const lm = /content-length:\s*(\d+)/i.exec(head);
    if (!lm) return;
    const len = Number(lm[1]);
    const start = m.index + m[0].length;
    if (buf.length < start + len) return;
    const body = buf.slice(start, start + len); buf = buf.slice(start + len);
    handle(body);
  }
});`

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lspasm-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function memory(dir: string): Promise<MemoryLog> {
  return MemoryLog.restore(join(dir, 'memory.jsonl'))
}

describe('assembleTools（产品工具装配）', () => {
  it('未配 LSP/MCP env → 工具集无 lsp、probe 空（零回归），close 可调', async () => {
    const dir = await tempDir()
    const assembly = await assembleTools({ cwd: dir, env: {}, memory: { projects: await memory(dir) } })
    try {
      expect(assembly.tools.some((t) => t.name === 'lsp')).toBe(false)
      expect(assembly.probe).toBeUndefined()
      // 未配 MCP env 同样不挂（assembleTools 四类装配收口护栏）
      expect(assembly.tools.some((t) => t.name.startsWith('mcp__'))).toBe(false)
    } finally {
      await assembly.close()
    }
  })

  it('配 DALUO_LSP_SERVERS → lsp 工具进工具集 + probe 可用 + 真调（单 manager）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP, 'utf8')
    const file = join(dir, 'a.ts')
    await writeFile(file, 'const x = 1;\n', 'utf8')
    const env = {
      DALUO_LSP_SERVERS: JSON.stringify([{ command: process.execPath, args: [server], extensions: ['.ts'] }]),
    }
    const assembly = await assembleTools({ cwd: dir, env, memory: { projects: await memory(dir) } })
    try {
      const lsp = assembly.tools.find((t) => t.name === 'lsp')
      expect(lsp).toBeDefined()
      expect(assembly.probe).toBeDefined()
      // 真调 lsp 工具（真 demo server 进程）
      const out = await lsp!.run({ operation: 'documentSymbol', path: file })
      expect(String(out.kind === 'success' ? out.output : '')).toContain('demoFn')
      // 后置诊断 probe（同 manager，不额外 spawn）
      await expect(assembly.probe!(file)).resolves.toBe('')
    } finally {
      await assembly.close()
    }
  })

  it('DALUO_LSP_SERVERS 坏 JSON → warn + 不挂 lsp（零回归）', async () => {
    const dir = await tempDir()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const assembly = await assembleTools({ cwd: dir, env: { DALUO_LSP_SERVERS: '{oops' }, memory: { projects: await memory(dir) } })
    try {
      expect(assembly.tools.some((t) => t.name === 'lsp')).toBe(false)
      expect(assembly.probe).toBeUndefined()
      expect(warn).toHaveBeenCalled()
    } finally {
      await assembly.close()
      warn.mockRestore()
    }
  })
})
