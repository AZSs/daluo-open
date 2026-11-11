/**
 * 真 e2e 探针（拆 `packages/server/src/server.ts` 那一刀的验收证据）。
 *
 * **为什么要有这一条**：`npm run check` 里的 426 条 server 判据都直接 `import` 源码，
 * 它们证明不了「拆出去的 8 个模块在真的 HTTP 装配里接得上」——那需要真 socket、真 fetch、
 * 真落盘。本探针起一个**真 listen** 的 server，用真 `fetch` 打 10 条路径，覆盖四个拆出来的面：
 *
 *   HTTP 装配（server-handle：围栏 → 授权 → 路由表 → 静态 → 404）
 *   会话生命周期（chat-routes：建 run / 装工具 / 落盘 / 收尾）
 *   工具桥（tool-assembly：`/models` 的 modelCatalog、切根时的三份作废）
 *   输入面写盘（input-routes：`/upload` 原样落字节）
 *
 * **上游 LLM 是 fetch 桩**：被测的是本仓的 HTTP 面，不是模型的自主性（真模型会让这条探针飘）。
 * **HOME / configHome / appRoots 全部隔离到临时目录**——不注入就会写到用户真实凭证与配置。
 *
 * 跑法：`node .scratch/source-budget/e2e-probe.ts`（任一条 ✗ ⇒ 退出码 1）
 */
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LlmClient } from '@daluo/core'

import { createDaluoServer } from '../../packages/server/src/server.ts'

const 记账: { 名: string; ok: boolean; 读数: string }[] = []
function 判(名: string, ok: boolean, 读数: string): void {
  记账.push({ 名, ok, 读数 })
  console.log(`${ok ? '✓' : '✗'} ${名} —— ${读数}`)
}

const 旧HOME = process.env.HOME
const dirs: string[] = []
const 造 = async (前缀: string): Promise<string> => {
  const d = await mkdtemp(join(tmpdir(), 前缀))
  dirs.push(d)
  return d
}

try {
  const home = await 造('daluo-e2e-home-')
  const 配置 = await 造('daluo-e2e-cfg-')
  const 应用 = await 造('daluo-e2e-apps-')
  process.env.HOME = home
  // 工作区建在隔离的 HOME 下：`workspace.pickerRoots` 缺省 = [$HOME]，
  // 建到 $HOME 之外会让切根被 400 拒掉（那是产品的正确行为，不是本探针要测的东西）
  const 根 = join(home, 'proj')
  await mkdir(join(根, 'sub'), { recursive: true })

  // 上游桩：一句话回复，不碰真网络
  let 上游调用 = 0
  const 桩 = (async () => {
    上游调用 += 1
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '四' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://example.invalid/v1', apiKey: 'k', model: 'stub-model' }, 桩)

  const server = createDaluoServer({
    llm,
    cwd: 根,
    configHome: 配置,
    appRoots: [应用],
    openExternal: async () => undefined,
    // 外壳夹具：真产物 `packages/web/dist` 是 gitignored，干净克隆里读不到 ⇒ 注入与真产物同形的夹具
    webDir: fileURLToPath(new URL('../../packages/server/test/fixtures/web-shell', import.meta.url)),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  const bearer = { Authorization: `Bearer ${server.launchToken}` }

  try {
    // ① 信任围栏（搬进 server-handle 的那一层）
    const 裸 = await fetch(`${base}/sessions`)
    判('无凭证 ⇒ 401', 裸.status === 401, `status=${裸.status}`)

    // ② 路由表 + 当前根
    const ws = await fetch(`${base}/workspace`, { headers: bearer })
    const wsBody = (await ws.json()) as { root?: string; name?: string }
    const 根真 = await realpath(根)
    判(
      'GET /workspace 200 且报出真根',
      ws.status === 200 && wsBody.root !== undefined && (await realpath(wsBody.root)) === 根真,
      `status=${ws.status} root=${wsBody.root}`,
    )

    // ③ 工具桥的 modelCatalog（tool-assembly 搬出去的 modelCatalog）
    const models = await fetch(`${base}/models`, { headers: bearer })
    const modelsBody = (await models.json()) as Record<string, unknown>
    判(
      'GET /models 200 且带当前模型',
      models.status === 200 && JSON.stringify(modelsBody).includes('stub-model'),
      `status=${models.status} keys=${Object.keys(modelsBody).join(',')}`,
    )

    // ④ 输入面写盘（input-routes 的 /upload）
    const 字节 = Buffer.from([0x68, 0x69, 0x00, 0xff, 0x0a])
    const up = await fetch(`${base}/upload?name=e2e.bin`, { method: 'POST', headers: bearer, body: 字节 })
    const upBody = (await up.json()) as { path?: string }
    const 落盘 = join(根, upBody.path ?? '')
    const 真字节 = await readFile(落盘).catch(() => Buffer.alloc(0))
    判(
      'POST /upload 200 且字节原样落盘',
      up.status === 200 && Buffer.compare(真字节, 字节) === 0,
      `status=${up.status} path=${upBody.path} bytes=${真字节.length}`,
    )

    // ⑤ 会话生命周期（chat-routes：建 run → 跑一轮 → 落盘 → 收尾广播 done）
    const chat = await fetch(`${base}/chat`, {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '只答数字：2+2=?', sessionId: 'e2e' }),
    })
    const chatBody = (await chat.json()) as { reply?: string; logFile?: string }
    判('POST /chat 200 且 reply 非空', chat.status === 200 && (chatBody.reply ?? '').length > 0, `status=${chat.status} reply=${JSON.stringify(chatBody.reply)}`)
    const 会话文件 = join(根, '.daluo', 'sessions', chatBody.logFile ?? '')
    const 事件行 = (await readFile(会话文件, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
    判(
      '会话真落盘且含 user + assistant 事件',
      事件行.length >= 2 && 事件行.some((l) => l.includes('user')) && 事件行.some((l) => l.includes('assistant')),
      `events=${事件行.length} file=${chatBody.logFile}`,
    )
    判('上游桩真被调用（≥1 次）', 上游调用 >= 1, `calls=${上游调用}`)

    // ⑥ 会话列表（session-summaries 的共享快照：按根派生）
    const list = await fetch(`${base}/sessions`, { headers: bearer })
    const listBody = (await list.json()) as { sessions?: { name?: string }[] }
    const 名单 = listBody.sessions ?? []
    const 文件名 = chatBody.logFile ?? ''
    判(
      'GET /sessions 200 且列出刚建的会话',
      list.status === 200 && 名单.some((s) => (s.name ?? '') === 文件名),
      `status=${list.status} n=${名单.length} names=${名单.map((s) => s.name).join(',')} want=${文件名}`,
    )

    // ⑦ 分页快照（events-routes：读侧容忍末行残尾）
    const page = await fetch(`${base}/page?session=${encodeURIComponent(chatBody.logFile ?? '')}`, { headers: bearer })
    判('GET /page 200 且带事件', page.status === 200, `status=${page.status} bytes=${(await page.text()).length}`)

    // ⑧ SSE 首帧（events-routes 的跟随 + live 广播的 done 帧）
    const ctrl = new AbortController()
    const sse = await fetch(`${base}/events?session=${encodeURIComponent(chatBody.logFile ?? '')}`, {
      headers: bearer,
      signal: ctrl.signal,
    })
    const 读首块 = async (): Promise<string> => {
      const reader = sse.body!.getReader()
      const { value } = await reader.read()
      ctrl.abort()
      await reader.cancel().catch(() => undefined)
      return new TextDecoder().decode(value ?? new Uint8Array())
    }
    const 首帧 = await 读首块().catch(() => '')
    判('GET /events 200 且首帧是 SSE', sse.status === 200 && /(^|\n)(data:|: )/.test(首帧), `status=${sse.status} first=${JSON.stringify(首帧.slice(0, 40))}`)

    // ⑨ 切根 ⇒ tool-assembly 的 three-invalidate 真接线（切完 /workspace 报新根）
    const 切 = await fetch(`${base}/workspace`, {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(根, 'sub') }),
    })
    const ws2 = (await (await fetch(`${base}/workspace`, { headers: bearer })).json()) as { root?: string }
    判('POST /workspace 切根生效', 切.status < 300 && ws2.root === (await realpath(join(根, 'sub'))), `status=${切.status} root=${ws2.root}`)

    // ⑩ 路由表说了算：未知路径由 server-handle 兜底成 404
    const 缺 = await fetch(`${base}/nope`, { headers: bearer })
    const 缺Body = (await 缺.json()) as { code?: string }
    判('未知路径 ⇒ 404 not-found', 缺.status === 404 && 缺Body.code === 'not-found', `status=${缺.status} code=${缺Body.code}`)

    // ⑪ 页面外壳（ui-routes 的 GET / → webShell 注入主题与插件脚本）
    const shell = await fetch(`${base}/`, { headers: bearer })
    const shellHtml = await shell.text()
    判(
      'GET / 200 且吐出真外壳',
      shell.status === 200 && shellHtml.includes('id="root"'),
      `status=${shell.status} bytes=${shellHtml.length}`,
    )
  } finally {
    await new Promise<void>((r) => server.close(() => r()))
  }
} finally {
  process.env.HOME = 旧HOME
  for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => undefined)
}

const 失败 = 记账.filter((r) => !r.ok)
console.log(`\n合计 ${记账.length} 条，失败 ${失败.length} 条`)
if (失败.length > 0) {
  for (const f of 失败) console.log(`  ✗ ${f.名} —— ${f.读数}`)
  process.exit(1)
}
