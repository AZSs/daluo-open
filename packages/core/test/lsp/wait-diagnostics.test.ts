import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../../src/lsp/client.ts'
import { DEMO_LSP_SERVER, DEMO_LSP_SERVER_SILENT } from './demo-server.ts'

/** client.waitForDiagnostics（spec/c3-lsp.md 演进）：真 spawn demo LSP server，验证 publishDiagnostics 等待/匹配/FIFO/超时/close。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-waitdiag-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function spawnDemo(variant: 'normal' | 'silent' = 'normal'): Promise<{ client: LspStdioClient; dir: string }> {
  const dir = await tempDir()
  const server = join(dir, 'demo-lsp.cjs')
  await writeFile(server, variant === 'silent' ? DEMO_LSP_SERVER_SILENT : DEMO_LSP_SERVER, 'utf8')
  const client = new LspStdioClient({ command: process.execPath, args: [server] })
  await client.open()
  return { client, dir }
}

const BROKEN_TEXT = 'const BROKEN = 1;\n'
const uriOf = (p: string): string => `file://${p}`

describe('waitForDiagnostics（真 demo server）', () => {
  it('didOpen 含 BROKEN → resolve 到 publishDiagnostics', async () => {
    const { client, dir } = await spawnDemo()
    const file = join(dir, 'bad.ts')
    const p = client.waitForDiagnostics(file, 4000)
    client.notify('textDocument/didOpen', { textDocument: { uri: uriOf(file), languageId: 'typescript', version: 1, text: BROKEN_TEXT } })
    const d = await p
    expect(d).not.toBeNull()
    expect(d!.diagnostics.some((x) => x.message.includes('syntax broken'))).toBe(true)
    client.close()
  })

  it('不同 uri 的两个 waiter 各自 resolve（不串台）', async () => {
    const { client, dir } = await spawnDemo()
    const a = join(dir, 'a.ts')
    const b = join(dir, 'b.ts')
    const pa = client.waitForDiagnostics(a, 4000)
    const pb = client.waitForDiagnostics(b, 4000)
    client.notify('textDocument/didOpen', { textDocument: { uri: uriOf(a), languageId: 'typescript', version: 1, text: BROKEN_TEXT } })
    client.notify('textDocument/didOpen', { textDocument: { uri: uriOf(b), languageId: 'typescript', version: 1, text: BROKEN_TEXT } })
    const [da, db] = await Promise.all([pa, pb])
    expect(da).not.toBeNull()
    expect(db).not.toBeNull()
    expect(da!.uri).toContain('a.ts')
    expect(db!.uri).toContain('b.ts')
    client.close()
  })

  it('同 uri FIFO：一次 push 只解一个 waiter，第二次 push 解第二个', async () => {
    const { client, dir } = await spawnDemo()
    const file = join(dir, 'one.ts')
    const uri = uriOf(file)
    const w1 = client.waitForDiagnostics(file, 4000)
    const w2 = client.waitForDiagnostics(file, 4000)
    let w1Done = false
    let w2Done = false
    void w1.then(() => { w1Done = true })
    void w2.then(() => { w2Done = true })
    // 第一次 push（didOpen BROKEN）只应解 w1
    client.notify('textDocument/didOpen', { textDocument: { uri, languageId: 'typescript', version: 1, text: BROKEN_TEXT } })
    const d1 = await w1
    expect(d1!.diagnostics.some((x) => x.message.includes('syntax broken'))).toBe(true)
    await new Promise((r) => setTimeout(r, 100))
    expect(w2Done).toBe(false) // 一次 push 解一个（FIFO），w2 仍未决
    // 第二次 push（didChange 为 clean → 空诊断）解 w2
    client.notify('textDocument/didChange', { textDocument: { uri, version: 2 }, contentChanges: [{ text: 'const ok = 1;\n' }] })
    const d2 = await w2
    expect(d2).not.toBeNull()
    expect(d2!.diagnostics.length).toBe(0) // clean → 空数组（清除语义）
    expect(w1Done && w2Done).toBe(true)
    client.close()
  })

  it('server 不推诊断 → 超时 resolve null（不 reject）', async () => {
    const { client, dir } = await spawnDemo('silent')
    const file = join(dir, 'x.ts')
    const started = Date.now()
    const d = await client.waitForDiagnostics(file, 300)
    expect(d).toBeNull()
    expect(Date.now() - started).toBeGreaterThanOrEqual(250)
    client.close()
  })

  it('close 期间未决 waiter → resolve null（不悬挂不 reject）', async () => {
    const { client, dir } = await spawnDemo('silent')
    const file = join(dir, 'y.ts')
    const p = client.waitForDiagnostics(file, 5000)
    client.close() // 在 push 到达前关闭
    await expect(p).resolves.toBeNull()
  })

  it('子进程 exit 期间未决 waiter → failAll 清空 resolve null（不等自身超时）', async () => {
    const { client, dir } = await spawnDemo() // normal demo：正常走 notify exit 让子进程退出
    const file = join(dir, 'z.ts')
    const p = client.waitForDiagnostics(file, 5000)
    client.notify('exit', {}) // demo server 收到 exit → process.exit(0) → client child 'exit' → failAll 清 waiter
    const started = Date.now()
    await expect(p).resolves.toBeNull()
    expect(Date.now() - started).toBeLessThan(5000) // 立即解，而非等 waiter 自身超时
  })
})
