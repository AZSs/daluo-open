import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspServer } from '../src/manager.ts'

/**
 * GitHub #133：close() 发生在 initialize 握手期间时，晚到的 open 不得把那代 client
 * 重新发布成 manager 的当前连接，也不得留下活着的语言服务器进程。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lsp-close-init-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  dirs.length = 0
})

const SLOW_INIT_SERVER = String.raw`
const fs = require('node:fs')
if (process.env.PID_FILE) fs.writeFileSync(process.env.PID_FILE, String(process.pid))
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
    if (msg.id !== undefined && msg.method === 'initialize') {
      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } }), 400)
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } })
    }
  }
})
setInterval(() => {}, 1000)
`

const NEVER_INIT_SERVER = String.raw`
const fs = require('node:fs')
if (process.env.PID_FILE) fs.writeFileSync(process.env.PID_FILE, String(process.pid))
let inbox = ''
process.stdin.on('data', (c) => { inbox += c.toString('utf8') })
// 永不回 initialize：close 若只能等 client 请求超时，PID 会继续活很久。
setInterval(() => {}, 1000)
`

const SEQUENCE_INIT_SERVER = String.raw`
const fs = require('node:fs')
fs.appendFileSync(process.env.SPAWN_LOG, process.pid + '\n')
const n = fs.readFileSync(process.env.SPAWN_LOG, 'utf8').trim().split('\n').length
const delay = n === 1 ? 100 : n === 2 ? 500 : 100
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
    if (msg.id !== undefined && msg.method === 'initialize') {
      setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } }), delay)
    }
  }
})
setInterval(() => {}, 1000)
`

async function 等到(条件: () => boolean, 毫秒 = 2000): Promise<void> {
  const 线 = Date.now() + 毫秒
  while (!条件() && Date.now() < 线) await new Promise((r) => setTimeout(r, 10))
}

function 活着(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('LSP manager：close during initialize（GitHub #133）', () => {
  it('★ close 后晚到的 initialize 不得复活 client / 留下活 PID', async () => {
    const dir = tempDir()
    const serverFile = join(dir, 'slow.cjs')
    const pidFile = join(dir, 'pid')
    writeFileSync(serverFile, SLOW_INIT_SERVER, 'utf8')
    const server = new LspServer({ command: process.execPath, args: [serverFile], env: { PID_FILE: pidFile }, timeoutMs: 3000 })
    const opening = server.ensure().then(() => undefined, (e: unknown) => e)
    await 等到(() => existsSync(pidFile), 2000)
    const 第一pid = Number(readFileSync(pidFile, 'utf8'))
    expect(第一pid).toBeTypeOf('number')

    await server.close()
    expect(server.健康(), 'close 返回时就是未起').toEqual({ kind: '未起' })
    const 错误 = await opening
    expect(错误, '被取消的初始化要拒绝，不能成功').toBeInstanceOf(Error)
    await new Promise((r) => setTimeout(r, 200))
    expect(server.健康(), '握手晚到也不能重新发布 client').toEqual({ kind: '未起' })
    expect(活着(第一pid), '被取消的 server 进程必须被关掉').toBe(false)
  }, 15_000)

  it('★ close→reopen：旧代次取消，只保留第二代 PID', async () => {
    const dir = tempDir()
    const serverFile = join(dir, 'slow.cjs')
    const pidFile = join(dir, 'pid')
    writeFileSync(serverFile, SLOW_INIT_SERVER, 'utf8')
    const server = new LspServer({ command: process.execPath, args: [serverFile], env: { PID_FILE: pidFile }, timeoutMs: 3000 })
    const 第一 = server.ensure().then(() => undefined, (e: unknown) => e)
    await 等到(() => existsSync(pidFile), 2000)
    const 第一pid = Number(readFileSync(pidFile, 'utf8'))

    await server.close()
    const 第二client = await server.ensure()
    const 第二pid = 第二client.健康.kind === '就绪' ? 第二client.健康.pid : undefined
    expect(第二pid).toBeTypeOf('number')
    expect(第二pid).not.toBe(第一pid)
    expect(await 第一, '旧代次 ensure 必须失败').toBeInstanceOf(Error)
    await new Promise((r) => setTimeout(r, 200))
    expect(server.健康()).toMatchObject({ kind: '就绪', pid: 第二pid })
    expect(活着(第一pid), '旧代次的 PID 不能被留下').toBe(false)
    await server.close()
  }, 15_000)

  it('★ 永不回 initialize：close 也必须立刻杀掉在飞 client（不等请求超时）', async () => {
    const dir = tempDir()
    const serverFile = join(dir, 'never.cjs')
    const pidFile = join(dir, 'pid')
    writeFileSync(serverFile, NEVER_INIT_SERVER, 'utf8')
    const server = new LspServer({ command: process.execPath, args: [serverFile], env: { PID_FILE: pidFile }, timeoutMs: 3000 })
    const opening = server.ensure().then(() => undefined, (e: unknown) => e)
    await 等到(() => existsSync(pidFile), 2000)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await server.close()
    await new Promise((r) => setTimeout(r, 300))
    expect(活着(pid), 'close 不能等 initialize 超时才收进程').toBe(false)
    expect(await opening).toBeInstanceOf(Error)
    expect(server.健康()).toEqual({ kind: '未起' })
  }, 15_000)

  it('★ opening 收尾按身份：第三代 ensure 必须共享第二代握手，不能三开', async () => {
    const dir = tempDir()
    const serverFile = join(dir, 'sequence.cjs')
    const spawnLog = join(dir, 'spawn.log')
    writeFileSync(serverFile, SEQUENCE_INIT_SERVER, 'utf8')
    const server = new LspServer({ command: process.execPath, args: [serverFile], env: { SPAWN_LOG: spawnLog }, timeoutMs: 3000 })
    const 第一 = server.ensure().then(() => undefined, (e: unknown) => e)
    await 等到(() => existsSync(spawnLog), 2000)
    await server.close()

    const 第二 = server.ensure()
    // 第一代在 ~100ms 后 late-complete 并清理 opening；第二代要到 ~500ms 才完成。
    await new Promise((r) => setTimeout(r, 200))
    const 第三 = server.ensure()
    const [c2, c3] = await Promise.all([第二, 第三])
    expect(c3, '第三代必须拿到第二代同一个 client（共享在飞握手）').toBe(c2)
    expect(await 第一).toBeInstanceOf(Error)
    const pids = readFileSync(spawnLog, 'utf8').trim().split('\n')
    expect(pids, '只应有第一代 + 第二代两个进程，不能三开').toHaveLength(2)
    expect(server.健康()).toMatchObject({ kind: '就绪', pid: Number(pids[1]) })
    await server.close()
  }, 15_000)
})
