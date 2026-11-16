/**
 * LSP 协议边界（issue #39）：语言服务器是**外部代码**，协议层不能假设它永远发对象。
 *
 * 同一个形状在本仓修过四次（会话日志 #21、外部导入 #31、MCP 两端 #34/#36）——这一档是
 * 「正文是合法 JSON 但不是对象」的第五处读入口，崩在 socket data 事件里、绕过 `failAll`。
 *
 * 判据分两半：**不崩**（进程活着）+ **后续请求仍兑现**（不是靠断连换来的安静）。
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../src/client.ts'

const EVIL_SERVER = String.raw`
function sendRaw(s){ process.stdout.write(s) }
function send(msg){ const b = JSON.stringify(msg); sendRaw('Content-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b) }
let buf = ''
process.stdin.on('data', (c) => {
  buf += c.toString('utf8')
  for (;;) {
    const m = /\r?\n\r?\n/.exec(buf); if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(buf.slice(0, m.index)); if (!lm) return
    const len = Number(lm[1]); const start = m.index + m[0].length
    if (buf.length < start + len) return
    const body = buf.slice(start, start + len); buf = buf.slice(start + len)
    let msg; try { msg = JSON.parse(body) } catch { continue }
    if (msg.id === undefined) continue
    if (msg.method === 'initialize') {
      // 合法 LSP 帧、正文是 JSON null / 数字 / 字符串（协议边界洞的原始触发形态）
      sendRaw('Content-Length: 4\r\n\r\nnull')
      sendRaw('Content-Length: 3\r\n\r\n123')
      sendRaw('Content-Length: 5\r\n\r\n"str"')
      // 合法**对象**、但 params 为 null：handleBody 内层解引用会抛错 ⇒ 只该丢这一帧（try/catch 那道）
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: null })
      send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } })
      continue
    }
    send({ jsonrpc: '2.0', id: msg.id, result: [] })
  }
})
setInterval(() => {}, 1000)`

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('LSP client：正文为合法 JSON 标量的帧（issue #39）', () => {
  it('★ null / 123 / "str" 三种帧都只丢这一帧，握手成功且后续请求仍兑现', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-lsp-evil-'))
    dirs.push(dir)
    const server = join(dir, 'evil-lsp.cjs')
    await writeFile(server, EVIL_SERVER, 'utf8')
    // 日志是判据的**证据面**：只断言「没崩」的话，`try/catch` 单独在场也能绿（异常被兜住、
    // 但那一条帧不是被**判非对象**而是靠抛错兜的），所以两处修法各钉一条日志。
    const 日志: string[] = []
    const client = new LspStdioClient({
      command: process.execPath,
      args: [server],
      timeoutMs: 5000,
      log: (s) => 日志.push(s),
    })
    try {
      await client.open()
      const symbols = await client.request('textDocument/documentSymbol', { textDocument: { uri: 'file:///x/a.ts' } })
      expect(symbols).toEqual([])
      const 全文 = 日志.join('\n')
      expect(
        全文.match(/不是 JSON 对象/g) ?? [],
        'guard 那道：null / 123 / "str" 三帧各记一条（缺了它就变成靠抛错兜的）',
      ).toHaveLength(3)
      expect(全文, 'try/catch 那道：params 为 null 的对象帧只丢这一帧，不冒到进程顶层').toContain(
        '处理失败（已忽略这一帧）',
      )
    } finally {
      client.close()
    }
  }, 30_000)
})
