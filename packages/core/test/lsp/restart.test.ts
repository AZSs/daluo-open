import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createLspAssembly, LspServer } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER_CRASH_ONCE, DEMO_LSP_SERVER_DYING } from './demo-server.ts'

/**
 * 健康三态 + 会话内重启（`G2-59`，spec/c3-lsp.md 演进）。
 *
 * 判据钉四句：①**「没起过」与「起过又死了」分得开**（折成一个布尔的话，懒起的常态会被当成故障
 * 反复重启）；②崩过的连接**不再被当成连接**（`ensure()` 会换一个新的，且**同步状态一起清** ——
 * 新进程里一份文档都没开过，不清的话后续只发 `didChange`，查询永远回空）；③语言服务器崩掉之后
 * **这一轮还能继续**（工具自动重启一次 + 重试，用户不必重开会话）；④只重启**一次**，
 * 第二次失败如实说「已重启并重试过一次」。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lsprestart-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

function 写服务(dir: string, 源码: string, 名: string): string {
  const p = join(dir, 名)
  writeFileSync(p, 源码, 'utf8')
  return p
}

/** 等一个条件成立（真进程的退出是异步的，别跟事件循环赛跑）。 */
async function 等到(条件: () => boolean, 毫秒 = 5000): Promise<boolean> {
  const 线 = Date.now() + 毫秒
  while (Date.now() < 线) {
    if (条件()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return 条件()
}

describe('健康三态与会话内重启（LspServer）', () => {
  it('★ 未起 → 就绪 → 死了（带原因）→ 重启 → 又就绪，且**同步状态被清**（查询仍有结果）', async () => {
    const dir = tempDir()
    const 服务 = 写服务(dir, DEMO_LSP_SERVER_DYING, 'dying.cjs')
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'function hello() {}\n', 'utf8')
    // DIE_AFTER 数的是**收到的消息**：initialize + initialized + didOpen 三条之后，第 4 条
    // （这次查询）答完即退 —— 于是「答得出来」与「跑完就死」两件事都验得到。
    // `DEMO_LSP_DIE_MARK`：**只死一次** —— 崩过之后（标记文件在）重启起来的那一个一切正常，
    // 这条判据才验得到「重启真的把状态清干净了」而不是「又崩了一次」。
    const server = new LspServer({ command: process.execPath, args: [服务], extensions: ['.ts'], env: { DEMO_LSP_DIE_AFTER: '3', DEMO_LSP_DIE_MARK: join(dir, 'died') } })
    expect(server.健康().kind, '还没人用过它 ⇒ 未起（不是故障）').toBe('未起')
    await server.ensure()
    expect(server.健康().kind).toBe('就绪')
    await server.syncText(文件)
    // 第 4 条消息（这次查询）开始**不回**了：server 直接退 —— 在飞的请求如实失败，不是超时
    const 失败 = await (await server.ensure())
      .request('textDocument/documentSymbol', { textDocument: { uri: `file://${文件}` } })
      .then(() => undefined, (e: Error) => e.message)
    expect(失败, '在飞的请求随进程一起失败（而不是等到 15s 超时）').toContain('子进程退出')
    expect(await 等到(() => server.健康().kind === '死了'), '崩了要说得出「死了」').toBe(true)
    expect(server.健康()).toMatchObject({ kind: '死了' })
    const 果 = await server.重启()
    expect(果.重启前, '重启前那一刻的状态要说得出来').toBe('子进程退出 code=0')
    expect(server.健康().kind).toBe('就绪')
    // 关键：重启之后**再查一次仍有结果** —— 证明 didOpen 又发了（同步状态清干净了）
    await server.syncText(文件)
    const 符号 = (await (await server.ensure()).request('textDocument/documentSymbol', { textDocument: { uri: `file://${文件}` } })) as { name?: string }[]
    expect(符号.map((s) => s.name)).toContain('hello')
    await server.close()
  }, 30_000)
})

describe('工具侧：崩一次就自动重启一次再试（会话内不用重开）', () => {
  it('★ 第一次启动崩在握手上 ⇒ 工具重启后照样答出来（spawn log 有两条）', async () => {
    const dir = tempDir()
    const 服务 = 写服务(dir, DEMO_LSP_SERVER_CRASH_ONCE, 'crash-once.cjs')
    const spawnLog = join(dir, 'spawns.log')
    const mark = join(dir, 'crashed')
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'function once() {}\n', 'utf8')
    const assembly = createLspAssembly(
      [{ command: process.execPath, args: [服务], extensions: ['.ts'], env: { DEMO_LSP_CRASH_MARK: mark, DEMO_LSP_SPAWN_LOG: spawnLog } }],
      { timeoutMs: 4000 },
    )!
    try {
      const 果 = await assembly.tool.run({ operation: 'documentSymbol', path: 文件 })
      expect(果.kind, `崩一次之后这一轮还能继续：${JSON.stringify(果).slice(0, 300)}`).toBe('success')
      expect(String((果 as { output?: unknown }).output)).toContain('once')
      expect(readFileSync(spawnLog, 'utf8').trim().split('\n'), '真重启过（起了两个进程）').toHaveLength(2)
    } finally {
      await assembly.close()
    }
  }, 30_000)

  it('★ 每次都崩 ⇒ 只重试**一次**，且第二次失败如实说「已重启并重试过一次」', async () => {
    const dir = tempDir()
    const 服务 = 写服务(dir, DEMO_LSP_SERVER_CRASH_ONCE, 'crash-always.cjs')
    const spawnLog = join(dir, 'spawns.log')
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'function x() {}\n', 'utf8')
    // 标记文件指向一个**不存在的目录**：`writeFileSync` 每次都抛 ⇒ 每次启动都崩 —— 模拟「重启也救不了」
    const assembly = createLspAssembly(
      [{ command: process.execPath, args: [服务], extensions: ['.ts'], env: { DEMO_LSP_CRASH_MARK: join(dir, '没有这个目录', 'crashed'), DEMO_LSP_SPAWN_LOG: spawnLog } }],
      { timeoutMs: 4000 },
    )!
    try {
      const 果 = await assembly.tool.run({ operation: 'hover', path: 文件, line: 1 })
      expect(果.kind).toBe('error')
      // 这一次连**重启都没成**（新进程照样崩）⇒ 说「重启也失败」，不许说成「重启并重试过一次」
      expect(String((果 as { message?: unknown }).message)).toContain('重启也失败')
      expect(readFileSync(spawnLog, 'utf8').trim().split('\n').length, '只重启一次（不是无限重试）').toBeLessThanOrEqual(2)
    } finally {
      await assembly.close()
    }
  }, 30_000)
})
