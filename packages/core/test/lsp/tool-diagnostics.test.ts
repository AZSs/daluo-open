import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createLspAssembly } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER, DEMO_LSP_SERVER_SILENT } from './demo-server.ts'

/**
 * `lsp` 工具的**按需诊断**（`G2-57`/`G2-62`，spec/c3-lsp.md 演进）。
 *
 * 缺口：诊断以前只在「模型刚写完一个文件」时被**后置注入**一次（`applyPostExecuteDiag`）——
 * 模型**没法主动问**「这个文件现在有没有问题」（读别人的代码、或几轮之后回来复查时最典型）。
 * 这条判据钉四档各说各的：有诊断 ⇒ 块；干净 ⇒ 明说无 error/warning；超时 ⇒ 明说「没拿到」；
 * 没配这个扩展名 ⇒ 指路怎么配。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lspdiag-tool-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

/** 装一个 demo server（`源码` 可换成「永不推诊断」那个变体）。 */
function 装配(dir: string, 源码 = DEMO_LSP_SERVER, extensions = ['.ts']) {
  const 服务 = join(dir, 'demo.cjs')
  writeFileSync(服务, 源码, 'utf8')
  return createLspAssembly([{ command: process.execPath, args: [服务], extensions }], { timeoutMs: 2000 })!
}

describe('lsp 工具 · diagnostics（G2-62）', () => {
  it('★ 有诊断 ⇒ 出块（severity + 行号 + 消息）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'const BROKEN = 1;\n', 'utf8')
    const assembly = 装配(dir)
    try {
      const 果 = await assembly.tool.run({ operation: 'diagnostics', path: 文件 })
      expect(果.kind).toBe('success')
      expect(String((果 as { output?: unknown }).output)).toContain('demo syntax broken')
    } finally { await assembly.close() }
  }, 30_000)

  it('★ 干净文件 ⇒ **明说**「无 error/warning」（不是空串：模型要能分清「没有」与「没查」）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'ok.ts')
    writeFileSync(文件, 'const ok = 1;\n', 'utf8')
    const assembly = 装配(dir)
    try {
      const 果 = await assembly.tool.run({ operation: 'diagnostics', path: 文件 })
      expect(果.kind).toBe('success')
      expect(String((果 as { output?: unknown }).output)).toBe('(无 error/warning)')
    } finally { await assembly.close() }
  }, 30_000)

  it('★ server 不答 ⇒ 说「超时：这次没拿到」，并点名**别当成无问题**', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'quiet.ts')
    writeFileSync(文件, 'const q = 1;\n', 'utf8')
    const assembly = 装配(dir, DEMO_LSP_SERVER_SILENT)
    try {
      const 果 = await assembly.tool.run({ operation: 'diagnostics', path: 文件 })
      expect(果.kind).toBe('success')
      const 正文 = String((果 as { output?: unknown }).output)
      expect(正文).toContain('超时')
      expect(正文).toContain('别把它当成「无问题」')
    } finally { await assembly.close() }
  }, 30_000)

  it('★ 这个扩展名没有 server ⇒ error **指路**（配显式，或让它对上探测的标记文件）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.xyz')
    writeFileSync(文件, 'whatever\n', 'utf8')
    const assembly = 装配(dir, DEMO_LSP_SERVER, ['.ts'])
    try {
      const 果 = await assembly.tool.run({ operation: 'diagnostics', path: 文件 })
      expect(果.kind).toBe('error')
      const msg = String((果 as { message?: unknown }).message)
      expect(msg).toContain('没有对应的语言服务器')
      expect(msg).toContain('DALUO_LSP_SERVERS')
    } finally { await assembly.close() }
  }, 30_000)
})
