import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { LspStdioClient } from '../../src/lsp/client.ts'

/**
 * LSP 握手的**工作区告知**与 **server→client 请求应答**（`spec/c3-lsp.md` 演进节，`G2-68`）。
 *
 * 为什么单列一个测试：本仓「改完自动看诊断」已经产品化，但 `initialize` 曾经只发
 * `{rootUri: null, capabilities: {}}` —— 服务端**连工作区都不知道**（tsconfig/项目根都推不出来）；
 * 而且 server→client 的**请求**（带 id **且带** method）此前被 `handleBody` 当成「未知响应」静默丢弃
 * ⇒ 服务端一直等回复（真 server 上就是挂住）。两条都在这里判。
 *
 * 判据用**行为**而不是日志：探针 server 先发 `workspace/workspaceFolders` 请求（id 4242），
 * **只有**收到该请求的应答之后才回答客户端的 hover；应答含 initialize 的入参回声。
 * ⇒ 客户端不答，hover 就返回 `NO-REPLY`（判据真红），出不了「假装通过」。
 */
const PROBE_SERVER = String.raw`function send(msg){ const b=JSON.stringify(msg); process.stdout.write('Content-Length: '+Buffer.byteLength(b)+'\r\n\r\n'+b); }
let init = null, foldersAnswered = false, foldersResult = null, hoverId = null, buf = '';
function answerHover(){ if (hoverId === null) return; const id = hoverId; hoverId = null; send({ jsonrpc:'2.0', id: id, result: { contents: { kind:'markdown', value: foldersAnswered ? JSON.stringify({ init: init, foldersResult: foldersResult }) : 'NO-REPLY' } } }) }
function handle(body){
  let msg; try { msg = JSON.parse(body); } catch { return }
  if (msg.id !== undefined && msg.method === undefined) { if (msg.id === 4242) { foldersAnswered = true; foldersResult = msg.result === undefined ? null : msg.result; answerHover() } return }
  if (msg.method === 'initialize') { init = msg.params; send({ jsonrpc:'2.0', id: msg.id, result: { capabilities: {} } }); send({ jsonrpc:'2.0', id: 4242, method: 'workspace/workspaceFolders' }); return }
  if (msg.method === 'initialized') return
  if (msg.method === 'textDocument/hover') { hoverId = msg.id; if (foldersAnswered) { answerHover() } else { setTimeout(answerHover, 400) } return }
  if (msg.method === 'shutdown') { send({ jsonrpc:'2.0', id: msg.id, result: null }); return }
  if (msg.method === 'exit') { process.exit(0) }
  if (msg.id !== undefined) { send({ jsonrpc:'2.0', id: msg.id, error: { code: -32601, message: 'unknown' } }) }
}
process.stdin.on('data', function(c){ buf += c.toString('utf8'); for(;;){ const m=/\r?\n\r?\n/.exec(buf); if(!m) return; const lm=/content-length:\s*(\d+)/i.exec(buf.slice(0,m.index)); if(!lm) return; const len=Number(lm[1]); const s=m.index+m[0].length; if(buf.length<s+len) return; const b=buf.slice(s,s+len); buf=buf.slice(s+len); handle(b); } });`

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-lsp-hs-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  // Windows：client.close() 只发 kill，子进程可能还没退干净，目录句柄没释放 ⇒ 带重试（macOS/Linux 上首次就成功）
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 })))
  dirs.length = 0
})

describe('LSP 握手：工作区根 + server→client 请求', () => {
  it('initialize 带真实 rootUri/workspaceFolders，并应答 workspace/workspaceFolders', async () => {
    const dir = await tempDir()
    const server = join(dir, 'probe-lsp.cjs')
    await writeFile(server, PROBE_SERVER, 'utf8')
    const ws = join(dir, 'workspace')
    await mkdir(ws, { recursive: true })
    const client = new LspStdioClient({ command: process.execPath, args: [server], cwd: ws })
    await client.open()
    const res = (await client.request('textDocument/hover', {
      textDocument: { uri: `${pathToFileURL(ws).href}/a.ts` },
      position: { line: 0, character: 0 },
    })) as { contents: { value: string } }
    client.close()
    expect(res.contents.value).not.toBe('NO-REPLY')
    const seen = JSON.parse(res.contents.value) as {
      init: { rootUri: string | null; workspaceFolders?: { uri: string; name: string }[] }
      foldersResult: unknown
    }
    expect(seen.init.rootUri).toBe(pathToFileURL(ws).href)
    expect(seen.init.workspaceFolders).toEqual([{ uri: pathToFileURL(ws).href, name: basename(ws) }])
    expect(seen.foldersResult).toEqual([{ uri: pathToFileURL(ws).href, name: basename(ws) }])
  })
})
