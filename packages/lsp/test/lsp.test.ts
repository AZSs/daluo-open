import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient, MAX_FRAME_BYTES } from '../src/client.ts'
import { createLspToolFromManager } from '../src/tools.ts'
import { createLspAssembly, LspServerManager } from '../src/manager.ts'
import { DEMO_LSP_SERVER as DEMO_SERVER } from './demo-server.ts'

const UTF8_SERVER = String.raw`${'let buf=""'}
function sendRaw(frame){
  const b = Buffer.from(frame, 'utf8')
  // SPLIT_BYTES=1 时**按 3 字节一块**写（真的切 Buffer）：中文（3 字节）会被正好切开，
  // 考验收方是不是按字节攒、以及能不能扛住「一个字符跨两个 chunk」；
  // 缺省**整帧一次写**（两条帧同时进缓冲区）：考验收方切片时有没有按字节走。
  if (process.env.SPLIT_BYTES !== '1') { process.stdout.write(b); return }
  let i = 0; const tick = () => { if (i >= b.length) return; process.stdout.write(b.subarray(i, i + 3)); i += 3; setTimeout(tick, 1) }; tick(); }
function send(msg){ const body = JSON.stringify(msg); sendRaw('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) }
function handle(body){ let m; try { m = JSON.parse(body) } catch { return }
  if (m.id === undefined) return
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { capabilities: {} } })
  if (m.method === 'textDocument/hover') {
    // **同一次写里两条帧**（这正是真实服务端的样子）：按字符切字节长的实现会把后一帧的字节
    // 一起咬进正文 ⇒ JSON.parse 失败 ⇒ 那条应答被当「坏消息」丢掉
    const a = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { contents: { kind: 'markdown', value: '**中文 hover 内容**' } } })
    const b = JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///x/a.ts', diagnostics: [{ severity: 1, message: '中文诊断' }] } })
    return sendRaw('Content-Length: ' + Buffer.byteLength(a) + '\r\n\r\n' + a + 'Content-Length: ' + Buffer.byteLength(b) + '\r\n\r\n' + b)
  }
  send({ jsonrpc: '2.0', id: m.id, result: 'ascii-after' }) }
let inbox = '';
process.stdin.on('data', (c) => { inbox += c.toString('utf8')
  for (;;) { const m = /\r?\n\r?\n/.exec(inbox); if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index)); if (!lm) return
    const len = Number(lm[1]); const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len); inbox = inbox.slice(start + len); handle(body) } })`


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

/**
 * 单帧上限（2026-10-31，P2 小加固，上游 Tianshu `1b6d4760`）：`Content-Length` 是**服务端声明**的
 * 数字，此前客户端照单全等——声明 `999999999` 就无限攒 Buffer（一个坏服务端/被污染的协议流
 * 能把进程内存吃光）。现在超过 16MiB 判**坏帧**、断开连接（走既有坏帧通道，不静默）。
 */
const 超限服务 = String.raw`
function sendRaw(frame){ process.stdout.write(Buffer.from(frame, 'utf8')) }
function send(msg){ const body = JSON.stringify(msg); sendRaw('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) }
let inbox = ''
process.stdin.on('data', (c) => { inbox += c.toString('utf8')
  for (;;) { const m = /\r?\n\r?\n/.exec(inbox); if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index)); if (!lm) return
    const len = Number(lm[1]); const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len); inbox = inbox.slice(start + len)
    let msg; try { msg = JSON.parse(body) } catch { continue }
    if (msg.id !== undefined && msg.method === 'initialize') { send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } }); continue }
    // 声明一个超大帧（正文永远不来）⇒ 客户端必须在上限处判坏帧并断开，而不是无限等/攒
    sendRaw('Content-Length: 999999999\r\n\r\n')
  } })
setInterval(() => {}, 1000)`

describe('LSP stdio client（真进程 / Content-Length 分帧）', () => {
  /**
   * **分帧按字节**（`G2-57` 顺手修的真 bug）：`Content-Length` 是字节数，而客户端此前把缓冲
   * 攒成**字符串**再按那个数字 `slice` —— 正文里只要有非 ASCII（中文诊断消息、中文符号名都算），
   * 字节数就大于字符数，切片会多咬掉后一帧的开头 ⇒ `JSON.parse` 失败 ⇒ 那条应答被当「坏消息」
   * **静默丢掉**，调用方一路等到超时。头几次真跑没暴露是因为 demo server 的应答全是 ASCII。
   *
   * 判据用两条一起钉：①**正文带中文**的应答要能兑现；②紧接着的第二条（ASCII）要能兑现 ——
   * 第二条才是「没有多咬掉/少算一段」的证据（只测第一条，一个「恰好只丢第一条」的实现也能绿）。
   * 而且这个 server 把整帧**按 3 字节一块**写出去（故意切开一个 UTF-8 字符）⇒ 顺带钉「字符跨 chunk」。
   */
  it('★ 正文带中文也能兑现（且后面那条照样兑现）：缓冲按**字节**分帧、字符可跨 chunk', async () => {
    const dir = await tempDir()
    const server = join(dir, 'utf8-lsp.cjs')
    await writeFile(server, UTF8_SERVER, 'utf8')
    const 诊断们: { message?: string }[] = []
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 5000 }, { onDiagnostics: (d) => 诊断们.push(...d.diagnostics) })
    await client.open()
    const 中文 = (await client.request('textDocument/hover', {})) as { contents?: { value?: string } }
    expect(中文.contents?.value, '正文带中文的应答要能兑现').toContain('中文 hover 内容')
    // 整帧一次写：两条帧都在缓冲区里 —— 切第一条正文时若按**字符**数字节长，就会咬掉第二条
    const 线 = Date.now() + 5000
    while (诊断们.length === 0 && Date.now() < 线) await new Promise((r) => setTimeout(r, 20))
    expect(诊断们.map((d) => d.message), '紧挨着的第二条帧也要收到 ⇒ 前一条没多咬掉一个字').toContain('中文诊断')
    client.close()
  }, 30_000)

  it('★ 一个 UTF-8 字符**跨 chunk**也不卡死：长度判定必须按字节（不是按字符）', async () => {
    const dir = await tempDir()
    const server = join(dir, 'split-lsp.cjs')
    // 复用上面那个 server 源码：`SPLIT_BYTES=1` ⇒ 按 3 字节一块写（中文正好被切开）
    await writeFile(server, UTF8_SERVER, 'utf8')
    const 诊断们: { message?: string }[] = []
    const client = new LspStdioClient({ command: process.execPath, args: [server], timeoutMs: 5000, env: { SPLIT_BYTES: '1' } }, { onDiagnostics: (d) => 诊断们.push(...d.diagnostics) })
    await client.open()
    const 中文 = (await client.request('textDocument/hover', {})) as { contents?: { value?: string } }
    expect(中文.contents?.value, '被切成 3 字节一块的应答照样要能兑现').toContain('中文 hover 内容')
    const 线 = Date.now() + 5000
    while (诊断们.length === 0 && Date.now() < 线) await new Promise((r) => setTimeout(r, 20))
    expect(诊断们.map((d) => d.message)).toContain('中文诊断')
    client.close()
  }, 30_000)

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

const 无分隔符服务 = String.raw`
function send(msg){ const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) }
let inbox = ''
process.stdin.on('data', (c) => { inbox += c.toString('utf8')
  for (;;) { const m = /\r?\n\r?\n/.exec(inbox); if (!m) return
    const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index)); if (!lm) return
    const len = Number(lm[1]); const start = m.index + m[0].length
    if (inbox.length < start + len) return
    const body = inbox.slice(start, start + len); inbox = inbox.slice(start + len)
    let msg; try { msg = JSON.parse(body) } catch { continue }
    if (msg.id !== undefined && msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } })
      // 只说字节、永远不发 CRLFCRLF：未结束前缀曾可无限累积（#135）。
      const size = Number(process.env.NO_SEP_BYTES)
      setTimeout(() => {
        process.stdout.write(Buffer.alloc(size, 0x58))
        if (process.env.NO_SEP_EXTRA_AFTER === '1') setTimeout(() => process.stdout.write('Y'), 300)
      }, 20)
    }
  } })
// 延迟退出：若协议违规不在当场 failAll，在飞请求会等到这里才失败。
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1500))
setInterval(() => {}, 1000)`

describe('LSP 单帧上限（2026-10-31）', () => {
  it('★ 声明长度超上限 ⇒ 判坏帧、断开连接（健康变「死了」，不无限攒 Buffer）', async () => {
    const dir = await tempDir()
    const logs: string[] = []
    const client = new LspStdioClient({
      command: process.execPath,
      args: ['-e', 超限服务],
      cwd: dir,
      log: (line) => logs.push(line),
      timeoutMs: 3_000,
    })
    await client.open()
    await expect(client.request('textDocument/hover', { textDocument: { uri: 'file:///x/a.ts' }, position: { line: 0, character: 0 } }))
      .rejects.toThrow(/LSP/)
    expect(client.健康.kind, '协议违规后连接必须死（上层才敢重启）').toBe('死了')
    expect(logs.join('\n'), '走既有坏帧通道，不静默').toMatch(/坏帧.*上限/)
  })

  it('★ 未结束前缀：恰好 MAX 仍就绪，多 1 字节即断开；在飞请求立即失败（#135）', async () => {
    const dir = await tempDir()
    const logs: string[] = []
    const client = new LspStdioClient({
      command: process.execPath,
      args: ['-e', 无分隔符服务],
      cwd: dir,
      env: { NO_SEP_BYTES: String(MAX_FRAME_BYTES), NO_SEP_EXTRA_AFTER: '1' },
      log: (line) => logs.push(line),
      // 16 MiB 的未结束前缀要先把管道灌满，慢 runner 上 3s 会让请求先撞超时；
      // 放宽请求超时，但「违规当场失败」的判据改为相对**判死时刻**（见下）。
      timeoutMs: 15_000,
    })
    try {
      await client.open()
      const 请求起 = Date.now()
      // 立即挂 then/catch：协议违规会在测试 await 之前拒绝，不能留成未处理 rejection。
      const 请求 = client.request('textDocument/hover', { textDocument: { uri: 'file:///x/a.ts' }, position: { line: 0, character: 0 } })
        .then(() => ({ error: undefined as Error | undefined, at: 0 }), (error: Error) => ({ error, at: Date.now() }))
      await new Promise((r) => setTimeout(r, 200))
      expect(client.健康.kind, '恰好 MAX 的未结束前缀仍允许继续等（边界是 > 不是 >=）').toBe('就绪')
      const 线 = Date.now() + 15_000
      while (client.健康.kind !== '死了' && Date.now() < 线) await new Promise((r) => setTimeout(r, 25))
      expect(client.健康.kind, '再多 1 字节就必须断开，不能继续「就绪」').toBe('死了')
      const 判死 = Date.now()
      expect(logs.join('\n'), '要走坏帧通道并点名分隔符').toMatch(/坏帧.*分隔符/)
      const 请求结果 = await 请求
      expect(请求结果.error, '违规时在飞请求要立即失败，不能陪 child 拖到超时').toBeInstanceOf(Error)
      expect(请求结果.error?.message).toMatch(/协议违规/)
      // 相对判死时刻：16 MiB 管道吞吐与 runner 快慢无关，要钉的是「判死时在飞请求立刻失败」。
      expect(请求结果.at - 判死, '必须在违规当场失败，不是等 child 延迟退出').toBeLessThan(1000)
      expect(请求结果.at - 请求起, '总耗时允许被管道吞吐拖长，但不能超过本次超时').toBeLessThan(15_000)
    } finally {
      client.close()
    }
  }, 60_000)

  it('★ 超长帧头也断开（#135：预算不能只管正文）', async () => {
    const dir = await tempDir()
    const logs: string[] = []
    const 超长头服务 = String.raw`
      function send(msg){ const body = JSON.stringify(msg); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body) }
      let inbox = ''
      process.stdin.on('data', (c) => { inbox += c.toString('utf8')
        for (;;) { const m = /\r?\n\r?\n/.exec(inbox); if (!m) return
          const lm = /content-length\s*:\s*(\d+)/i.exec(inbox.slice(0, m.index)); if (!lm) return
          const len = Number(lm[1]); const start = m.index + m[0].length
          if (inbox.length < start + len) return
          const body = inbox.slice(start, start + len); inbox = inbox.slice(start + len)
          let msg; try { msg = JSON.parse(body) } catch { continue }
          if (msg.id !== undefined && msg.method === 'initialize') {
            send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } })
            setTimeout(() => process.stdout.write('Z'.repeat(${String(MAX_FRAME_BYTES)} + 1) + '\r\n\r\n'), 20)
          }
        } })
      setInterval(() => {}, 1000)`
    const client = new LspStdioClient({
      command: process.execPath,
      args: ['-e', 超长头服务],
      cwd: dir,
      log: (line) => logs.push(line),
      timeoutMs: 3_000,
    })
    try {
      await client.open()
      const 线 = Date.now() + 5_000
      while (client.健康.kind !== '死了' && Date.now() < 线) await new Promise((r) => setTimeout(r, 25))
      expect(client.健康.kind, '超长头必须断开').toBe('死了')
      expect(logs.join('\n')).toMatch(/坏帧.*帧头/)
      // 等 child 的 exit 事件跑完：通用“子进程退出”原因不许覆盖已经记下的坏帧原因。
      await new Promise((r) => setTimeout(r, 300))
      const 健康 = client.健康
      expect(健康.kind).toBe('死了')
      if (健康.kind === '死了') expect(健康.原因, '坏帧原因必须保留，不能被 exit 覆盖').toMatch(/坏帧/)
    } finally {
      client.close()
    }
  }, 20_000)
})
