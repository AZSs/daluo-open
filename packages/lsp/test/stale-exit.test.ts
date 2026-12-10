import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../src/client.ts'

/**
 * GitHub #136：同一个 LspStdioClient 上 close() → open() 后，旧 child 的延迟 exit
 * 不得把新连接标成「死了」。用真实 stdio server + SIGTERM 延迟 300ms 退出复现。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lsp-stale-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const DELAYED_EXIT_SERVER = String.raw`
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
}
let inbox = ''
process.stdin.on('data', (c) => {
  inbox += c.toString('utf8')
  for (;;) {
    const m = /\r?\n\r?\n/.exec(inbox)
    if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index))
    if (!lm) return
    const len = Number(lm[1])
    const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len)
    inbox = inbox.slice(start + len)
    let msg
    try { msg = JSON.parse(body) } catch { continue }
    if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
// 故意延迟退出，并在退出前写半帧：旧 child 的 data 不能污染新连接的收流缓冲。
process.on('SIGTERM', () => {
  setTimeout(() => process.stdout.write('Content-Length: 100\r\n\r\nSTALE'), 100)
  setTimeout(() => process.exit(0), 300)
})
setInterval(() => {}, 1000)
`

function readFileSyncSafe(path: string): boolean {
  try {
    return existsSync(path)
  } catch {
    return false
  }
}

const SLOW_INIT_SERVER = String.raw`
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
}
let inbox = ''
process.stdin.on('data', (c) => {
  inbox += c.toString('utf8')
  for (;;) {
    const m = /\r?\n\r?\n/.exec(inbox)
    if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index))
    if (!lm) return
    const len = Number(lm[1])
    const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len)
    inbox = inbox.slice(start + len)
    let msg
    try { msg = JSON.parse(body) } catch { continue }
    if (msg.id !== undefined) setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }), 150)
  }
})
setInterval(() => {}, 1000)
`

const FIRST_INIT_HANGS_SERVER = String.raw`
const fs = require('node:fs')
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
}
const marker = process.env.FIRST_INIT_MARK
let inbox = ''
process.stdin.on('data', (c) => {
  inbox += c.toString('utf8')
  for (;;) {
    const m = /\r?\n\r?\n/.exec(inbox)
    if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index))
    if (!lm) return
    const len = Number(lm[1])
    const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len)
    inbox = inbox.slice(start + len)
    let msg
    try { msg = JSON.parse(body) } catch { continue }
    if (msg.id === undefined) continue
    // 第一代：写标记后永不回 initialize（open 会一直等）；第二代：正常应答。
    if (marker && !fs.existsSync(marker)) {
      fs.writeFileSync(marker, '1')
      continue
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
  }
})
setInterval(() => {}, 1000)
`

const PARTIAL_AFTER_INIT_SERVER = String.raw`
const fs = require('node:fs')
function send(msg) {
  const body = JSON.stringify(msg)
  process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
}
const marker = process.env.PARTIAL_MARK
let inbox = ''
process.stdin.on('data', (c) => {
  inbox += c.toString('utf8')
  for (;;) {
    const m = /\r?\n\r?\n/.exec(inbox)
    if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index))
    if (!lm) return
    const len = Number(lm[1])
    const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len)
    inbox = inbox.slice(start + len)
    let msg
    try { msg = JSON.parse(body) } catch { continue }
    if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
      if (marker && !fs.existsSync(marker)) {
        fs.writeFileSync(marker, '1')
        // 第一代 child 在握手应答后留一个永远不完整的帧在客户端 buf 里。
        setTimeout(() => process.stdout.write('Content-Length: 100\r\n\r\nHALF'), 20)
      }
    }
  }
})
setInterval(() => {}, 1000)
`

describe('LSP 客户端：旧 child 延迟 exit / 旧半帧（GitHub #136）', () => {
  it('★ 并发 open() 共享同一在飞握手：第二个不能提前返回成功', async () => {
    const dir = await tempDir()
    const server = join(dir, 'slow-init.cjs')
    await writeFile(server, SLOW_INIT_SERVER, 'utf8')
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 2000 })
    try {
      const 一 = client.open()
      const 二 = client.open()
      const 二起 = Date.now()
      await 二
      expect(Date.now() - 二起, '第二次 open 必须等到同一个 initialize 应答').toBeGreaterThan(100)
      expect(client.健康.kind).toBe('就绪')
      await 一
      await expect(client.request('textDocument/hover', {})).resolves.toEqual({ ok: true })
    } finally {
      client.close()
    }
  }, 15_000)

  it('★ 第一代 open 失败只关自己：不得把并发重开的新 child 一起关掉', async () => {
    const dir = await tempDir()
    const server = join(dir, 'first-init-hangs.cjs')
    const marker = join(dir, 'first-init-started')
    await writeFile(server, FIRST_INIT_HANGS_SERVER, 'utf8')
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 1200, env: { FIRST_INIT_MARK: marker } })
    try {
      // 立刻挂 catch：close() 会让第一代 reject，不能留成未处理 rejection。
      const 第一代 = client.open().then(() => undefined, (error: unknown) => error)
      // 等第一代真的把 initialize 发出去并留下标记。
      const 线 = Date.now() + 2000
      while (!readFileSyncSafe(marker) && Date.now() < 线) await new Promise((r) => setTimeout(r, 20))
      expect(readFileSyncSafe(marker), '第一代必须真的开始握手').toBe(true)

      client.close()
      const 第二代 = client.open()
      await 第二代
      const 第一错误 = await 第一代
      expect(第一错误, '第一代 open 应因 close 失败').toBeInstanceOf(Error)
      expect((第一错误 as Error).message).toMatch(/关闭/)
      // 第一代的 catch 已经在第二代建立后跑过；这里新连接必须还活着。
      expect(client.健康.kind, '第一代失败不能关掉第二代').toBe('就绪')
      await expect(client.request('textDocument/hover', {})).resolves.toEqual({ ok: true })
    } finally {
      client.close()
    }
  }, 15_000)

  it('★ 重开时清空旧连接留下的半帧：新连接仍能握手并请求', async () => {
    const dir = await tempDir()
    const server = join(dir, 'partial-after-init.cjs')
    const marker = join(dir, 'partial-written')
    await writeFile(server, PARTIAL_AFTER_INIT_SERVER, 'utf8')
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 1500, env: { PARTIAL_MARK: marker } })
    try {
      await client.open()
      // 等第一代 child 把半帧写进 client.buf。
      await new Promise((resolve) => setTimeout(resolve, 100))
      client.close()
      await client.open()
      expect(client.健康.kind).toBe('就绪')
      await expect(client.request('textDocument/hover', {})).resolves.toEqual({ ok: true })
    } finally {
      client.close()
    }
  }, 15_000)

  it('★ close → open 后旧 exit 不改写新连接；新连接仍可 request', async () => {
    const dir = await tempDir()
    const server = join(dir, 'delayed-exit.cjs')
    await writeFile(server, DELAYED_EXIT_SERVER, 'utf8')
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 3000 })
    try {
      await client.open()
      const 第一 = client.健康
      expect(第一.kind).toBe('就绪')
      const 第一pid = 第一.kind === '就绪' ? 第一.pid : undefined

      client.close()
      await client.open()
      const 第二 = client.健康
      expect(第二.kind).toBe('就绪')
      const 第二pid = 第二.kind === '就绪' ? 第二.pid : undefined
      expect(第二pid).not.toBe(第一pid)

      // 旧 child 在 ~300ms 后 exit：发生之后新连接必须仍是就绪，且还能兑现请求。
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(client.健康, '旧 child 的延迟 exit 不许把新连接标成死了').toMatchObject({ kind: '就绪', pid: 第二pid })
      await expect(client.request('textDocument/hover', {})).resolves.toEqual({ ok: true })
    } finally {
      client.close()
    }
  }, 20_000)
})
