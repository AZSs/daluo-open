import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createLspAssembly } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER } from './demo-server.ts'

/** LSP 装配（spec/c3-lsp.md 演进）：lsp 工具 + 后置诊断 probe 共享单 manager → 同 config 只 spawn 一个 server 进程。 */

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

describe('createLspAssembly（单 manager 两消费者）', () => {
  it('configs 空 → undefined（特性关）', () => {
    expect(createLspAssembly([])).toBeUndefined()
  })

  it('lsp 工具 + probe 共享同 server 进程：只 spawn 一次（防双 spawn）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const spawnLog = join(dir, 'spawns.log')
    const file = join(dir, 'a.ts')
    await writeFile(file, 'const BROKEN = 1;\n', 'utf8')

    const assembly = createLspAssembly(
      [{ command: process.execPath, args: [server], extensions: ['.ts'], env: { DEMO_LSP_SPAWN_LOG: spawnLog } }],
      { timeoutMs: 4000 },
    )!
    try {
      // 1) lsp 工具（pick → syncText didOpen）触发懒 spawn
      const sym = await assembly.tool.run({ operation: 'documentSymbol', path: file })
      expect(sym.kind).toBe('success')
      // 2) 后置诊断 probe 复用同一 server（不再 spawn）
      const block = await assembly.probe(file)
      expect(block).toContain('<lsp-diagnostics')
      expect(block).toContain('demo syntax broken')

      const spawns = (await readFile(spawnLog, 'utf8')).trim().split('\n').filter(Boolean)
      expect(spawns).toHaveLength(1) // 工具 + probe 共用一个进程
    } finally {
      await assembly.close()
    }
  })

  it('close 后 server 进程退出（无孤儿）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const file = join(dir, 'b.ts')
    await writeFile(file, 'const x = 1;\n', 'utf8')
    const assembly = createLspAssembly([{ command: process.execPath, args: [server], extensions: ['.ts'] }], { timeoutMs: 2000 })!
    await assembly.tool.run({ operation: 'hover', path: file, line: 1, character: 1 })
    await assembly.close() // 幂等关全部 server；无孤儿（smoke：能正常返回不挂）
    await assembly.close() // 重复 close 无害
  })
})
