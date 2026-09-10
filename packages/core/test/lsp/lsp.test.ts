import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../../src/lsp/client.ts'
import { createLspToolFromManager } from '../../src/lsp/tools.ts'
import { createLspAssembly, LspServerManager } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER as DEMO_SERVER } from './demo-server.ts'

/** LSP 客户端/工具（spec/c3-lsp.md）：真 spawn Content-Length 分帧 demo LSP server，验证分帧/握手/didOpen/publishDiagnostics/四操作。 */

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
  it('documentSymbol / goToDefinition / hover / findReferences 经 lsp 工具可调', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_SERVER, 'utf8')
    const file = join(dir, 'a.ts')
    await writeFile(file, 'function foo() {}\nfoo();\n', 'utf8')
    const assembly = createLspAssembly([{ command: process.execPath, args: [server], extensions: ['.ts'] }])!
    try {
      const sym = await assembly.tool.run({ operation: 'documentSymbol', path: file })
      expect(String(sym.kind === 'success' ? sym.output : '')).toContain('foo')
      const def = await assembly.tool.run({ operation: 'goToDefinition', path: file, line: 2, character: 1 })
      expect(String(def.kind === 'success' ? def.output : '')).toContain(`${file}:1:1`)
      const hover = await assembly.tool.run({ operation: 'hover', path: file, line: 1, character: 1 })
      expect(String(hover.kind === 'success' ? hover.output : '')).toContain('demo hover')
      const refs = await assembly.tool.run({ operation: 'findReferences', path: file, line: 1, character: 1 })
      expect(String(refs.kind === 'success' ? refs.output : '')).toContain('无引用')
    } finally {
      await assembly.close()
    }
  })

  it('未配置 server → createLspAssembly 返回 undefined；工具本体给清晰 error（防误用）', async () => {
    expect(createLspAssembly([])).toBeUndefined() // 装配门：未配置特性关
    const tool = createLspToolFromManager(new LspServerManager([]))
    const out = await tool.run({ operation: 'hover', path: '/tmp/x.go' })
    expect(out.kind).toBe('error')
    expect(String(out.kind === 'error' ? out.message : '')).toContain('未配置')
  })
})
