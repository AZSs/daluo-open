import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../../src/lsp/client.ts'
import { createLspTool } from '../../src/lsp/tools.ts'

/** LSP 客户端/工具（spec/c3-lsp.md）：真 spawn Content-Length 分帧 demo LSP server，验证分帧/握手/didOpen/publishDiagnostics/四操作。 */

const DEMO_SERVER = String.raw`function send(msg){ const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body); }
let buf = '';
const texts = new Map();
function readBody(chunk){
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
}
function handle(body){
  let msg; try { msg = JSON.parse(body); } catch { return; }
  if (msg.id !== undefined) {
    const id = msg.id;
    const reply = (result) => send({ jsonrpc: '2.0', id, result });
    const err = (message) => send({ jsonrpc: '2.0', id, error: { code: -32601, message } });
    switch (msg.method) {
      case 'initialize': reply({ capabilities: { textDocumentSync: 1 } }); break;
      case 'shutdown': reply(null); break;
      case 'textDocument/documentSymbol': {
        const text = texts.get(msg.params.textDocument.uri) || '';
        const names = [...text.matchAll(/function\s+([A-Za-z0-9_]+)/g)].map((m) => ({ name: m[1], kind: 12, range: { start: { line: 0, character: 0 } } }));
        reply(names); break;
      }
      case 'textDocument/hover': reply({ contents: { kind: 'markdown', value: 'demo hover' } }); break;
      case 'textDocument/definition': reply({ uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } }); break;
      case 'textDocument/references': reply([]); break;
      default: err('unknown ' + msg.method);
    }
  } else if (msg.method === 'textDocument/didOpen') {
    const uri = msg.params.textDocument.uri;
    texts.set(uri, msg.params.textDocument.text || '');
    if ((msg.params.textDocument.text || '').includes('BROKEN')) {
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [{ message: 'demo syntax broken', severity: 1 }] } });
    }
  } else if (msg.method === 'textDocument/didChange') {
    texts.set(msg.params.textDocument.uri, msg.params.contentChanges[0].text);
  } else if (msg.method === 'exit') { process.exit(0); }
}
process.stdin.on('data', readBody);`

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lsp-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('LSP stdio client（真进程 / Content-Length 分帧）', () => {
  it('握手 + didOpen 含 BROKEN → 收到 publishDiagnostics 通知', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const file = join(dir, 'bad.ts')
    await writeFile(file, 'const BROKEN = 1;\n', 'utf8')

    let diagMessages: string[] = []
    const gotDiag = new Promise<void>((resolve) => {
      const client = new LspStdioClient(
        { command: process.execPath, args: [server] },
        {
          onDiagnostics: (d) => {
            diagMessages = d.diagnostics.map((x) => x.message)
            resolve()
          },
        },
      )
      void (async () => {
        await client.open()
        const text = await readFile(file, 'utf8')
        client.notify('textDocument/didOpen', { textDocument: { uri: `file://${file}`, languageId: 'typescript', version: 1, text } })
      })()
      setTimeout(() => resolve(), 3000) // 超时兜底（不应发生）
    })
    await gotDiag
    expect(diagMessages.some((m) => m.includes('syntax broken'))).toBe(true)
  }, 8000)
})

describe('lsp 工具四操作（真 demo server）', () => {
  it('documentSymbol / goToDefinition / hover / findReferences 经 createLspTool 可调', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const file = join(dir, 'a.ts')
    await writeFile(file, 'function foo() {}\nfoo();\n', 'utf8')
    const handle = createLspTool([{ command: process.execPath, args: [server], extensions: ['.ts'] }])
    try {
      const sym = await handle.tool.run({ operation: 'documentSymbol', path: file })
      expect(String(sym.kind === 'success' ? sym.output : '')).toContain('foo')
      const def = await handle.tool.run({ operation: 'goToDefinition', path: file, line: 2, character: 1 })
      expect(String(def.kind === 'success' ? def.output : '')).toContain(`${file}:1:1`)
      const hover = await handle.tool.run({ operation: 'hover', path: file, line: 1, character: 1 })
      expect(String(hover.kind === 'success' ? hover.output : '')).toContain('demo hover')
      const refs = await handle.tool.run({ operation: 'findReferences', path: file, line: 1, character: 1 })
      expect(String(refs.kind === 'success' ? refs.output : '')).toContain('无引用')
    } finally {
      handle.close()
    }
  })

  it('未配置 server → 清晰 error（防误用）', async () => {
    const handle = createLspTool([])
    const out = await handle.tool.run({ operation: 'hover', path: '/tmp/x.go' })
    expect(out.kind).toBe('error')
    expect(String(out.kind === 'error' ? out.message : '')).toContain('未配置')
    handle.close()
  })
})
