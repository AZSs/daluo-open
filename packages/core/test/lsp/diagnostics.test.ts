import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createDiagnosticsProbeFromManager, formatDiagnosticsBlock } from '../../src/lsp/diagnostics.ts'
import { createLspAssembly, LspServerManager } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER } from './demo-server.ts'

/** diagnostics probe + 块格式化（spec/c3-lsp.md 演进）：severity 过滤/截断纯函数 + 真 demo server probe 语义。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-diag-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

type TestDiag = { message: string; severity?: number; range?: unknown }
const diag = (d: TestDiag): TestDiag => d

describe('formatDiagnosticsBlock（纯函数）', () => {
  it('severity 1/2 显示，3/4 滤除', () => {
    const out = formatDiagnosticsBlock('/a.ts', [
      diag({ message: 'err', severity: 1, range: { start: { line: 0, character: 2 } } }),
      diag({ message: 'warn', severity: 2 }),
      diag({ message: 'info', severity: 3 }),
      diag({ message: 'hint', severity: 4 }),
    ])
    expect(out).toContain('/a.ts:1:3 error: err')
    expect(out).toContain('/a.ts:1:1 warning: warn')
    expect(out).not.toContain('info')
    expect(out).not.toContain('hint')
  })

  it('缺省 severity/range 按 error + 1:1（宁可多报不静默漏）', () => {
    const out = formatDiagnosticsBlock('/a.ts', [diag({ message: 'bare' })])
    expect(out).toContain('/a.ts:1:1 error: bare')
  })

  it('无可显示（全部 info/空）→ 空串', () => {
    expect(formatDiagnosticsBlock('/a.ts', [diag({ severity: 3, message: 'i' })])).toBe('')
    expect(formatDiagnosticsBlock('/a.ts', [])).toBe('')
  })

  it('maxDiagnostics 截断 + 尾注', () => {
    const many = Array.from({ length: 25 }, (_, i) => diag({ message: `e${i}`, severity: 1 }))
    const out = formatDiagnosticsBlock('/a.ts', many, { maxDiagnostics: 5 })
    expect(out).toContain('/a.ts:1:1 error: e0')
    expect(out).not.toContain('e5')
    expect(out).toContain('另有 20 条省略')
  })

  it('maxChars 截断 + 注记', () => {
    const out = formatDiagnosticsBlock('/a.ts', [diag({ message: 'x'.repeat(300), severity: 1 })], { maxChars: 60 })
    expect(out).toContain('[诊断已截断]')
    expect(out.length).toBeLessThan(120)
  })

  it('带角标包层（path 可见）', () => {
    const out = formatDiagnosticsBlock('/abs/f.ts', [diag({ message: 'm', severity: 1 })])
    expect(out.startsWith('<lsp-diagnostics path="/abs/f.ts">')).toBe(true)
    expect(out.endsWith('</lsp-diagnostics>')).toBe(true)
  })
})

describe('createDiagnosticsProbeFromManager（真 demo server）', () => {
  it('未配置 LSP → createLspAssembly undefined；空 manager 的 probe 恒空串', async () => {
    expect(createLspAssembly([])).toBeUndefined()
    const probe = createDiagnosticsProbeFromManager(new LspServerManager([]))
    expect(await probe('/tmp/x.ts')).toBe('')
  })

  it('文件含 BROKEN → probe 返回含 error 的块', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const file = join(dir, 'bad.ts')
    await writeFile(file, 'const BROKEN = 1;\n', 'utf8')
    const manager = new LspServerManager([{ command: process.execPath, args: [server], extensions: ['.ts'] }])
    const probe = createDiagnosticsProbeFromManager(manager, { timeoutMs: 4000 })
    try {
      const block = await probe(file)
      expect(block).toContain('<lsp-diagnostics')
      expect(block).toContain('error: demo syntax broken')
    } finally {
      await manager.close()
    }
  })

  it('clean 文件（server 推空）→ probe 返回空串', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const file = join(dir, 'ok.ts')
    await writeFile(file, 'const ok = 1;\n', 'utf8')
    const manager = new LspServerManager([{ command: process.execPath, args: [server], extensions: ['.ts'] }])
    const probe = createDiagnosticsProbeFromManager(manager, { timeoutMs: 4000 })
    try {
      const block = await probe(file)
      expect(block).toBe('')
    } finally {
      await manager.close()
    }
  })

  it('扩展名不匹配 → 空串（pickStrict 不兜底 spawn）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'demo-lsp.cjs')
    await writeFile(server, DEMO_LSP_SERVER, 'utf8')
    const file = join(dir, 'notes.md')
    await writeFile(file, '# hi\n', 'utf8')
    const manager = new LspServerManager([{ command: process.execPath, args: [server], extensions: ['.ts'] }])
    const probe = createDiagnosticsProbeFromManager(manager, { timeoutMs: 1000 })
    try {
      const block = await probe(file)
      expect(block).toBe('')
    } finally {
      await manager.close()
    }
  })
})
