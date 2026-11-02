import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 会话内模型切换（spec/session-model.md）。最要紧的一条是**端到端**：
 * 切换之后该会话的下一次请求里，`model` 字段**真的是新模型**——不是看返回值，是看真发出去的请求体。
 * 目录探不到不许变成 500（回 `failure`，页面知道自己看的是不完整清单）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
/** Windows 上 `os.homedir()` 读 **USERPROFILE**（不读 HOME）——只设 HOME 的隔离在本机等于没做（2026-09-19 实测：/tmp 全落空）。 */
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Seen { url: string; body: { model?: string } | undefined }
/** 假 provider：`/models` 回目录，其余回一次 completion；同时把**真发出去的请求**记下来。 */
function fakeProvider(seen: Seen[], opts: { modelsFail?: boolean } = {}): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url.endsWith('/models')) {
      if (opts.modelsFail === true) return new Response('nope', { status: 500 })
      return new Response(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    seen.push({ url, body: init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : undefined })
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
}

interface Handle { base: string; cookie: string; seen: Seen[]; close: () => Promise<void> }
async function startServer(cwd: string, opts: { modelsFail?: boolean; llmDelayMs?: number } = {}): Promise<Handle> {
  const seen: Seen[] = []
  const impl = fakeProvider(seen, opts)
  const llm = new LlmClient({ baseUrl: 'https://provider.test/v1', apiKey: 'k', model: 'model-a' }, opts.llmDelayMs === undefined
    ? impl
    : ((async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (!String(input).endsWith('/models')) await new Promise((r) => setTimeout(r, opts.llmDelayMs))
      return impl(input, init)
    }) as typeof fetch))
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, seen, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function tempHome(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-model-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  return dir
}

async function get(h: Handle, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function selectModel(h: Handle, payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/session-model`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(payload),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function chat(h: Handle, logFile: string, prompt = '干活'): Promise<void> {
  await fetch(`${h.base}/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify({ prompt, logFile, sessionId: logFile.replace(/\.jsonl$/u, '') }),
  })
}

describe('会话内模型切换（spec/session-model.md）', () => {
  it('★ 判据 3+4（端到端）：切换落日志；**该会话的下一次请求真的打到新模型**', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    const h = await startServer(project)
    try {
      await chat(h, 'sm.jsonl') // 先有一个会话（用客户端自带 model-a）
      expect(h.seen.at(-1)?.body?.model, '第一次：客户端自带模型').toBe('model-a')

      // 切到 model-b：清单取到了 ⇒ checked:true
      const switched = await selectModel(h, { session: 'sm.jsonl', model: 'model-b' })
      expect(switched.status).toBe(200)
      expect(switched.body).toMatchObject({ model: 'model-b', checked: true, defaultSaved: true })
      expect(typeof switched.body.seq).toBe('number')

      // **真相**：日志里真有那条事件（读回文件核对，不看返回值）
      const raw = await readFile(join(project, '.daluo', 'sessions', 'sm.jsonl'), 'utf8')
      const events = raw.split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l) as { type: string; model?: string; seq?: number })
      const changed = events.find((e) => e.type === 'session/model-changed')
      expect(changed?.model).toBe('model-b')
      expect(changed?.seq).toBe(switched.body.seq)

      // **端到端**：同一会话再跑一轮 → 真发出去的请求体里 model 是 model-b
      await chat(h, 'sm.jsonl', '再来一轮')
      expect(h.seen.at(-1)?.body?.model, '切换该会话的下一次请求').toBe('model-b')

      // 目录端点也如实反映：current 来自会话日志
      const catalog = await get(h, '/models?session=sm.jsonl')
      expect(catalog.status).toBe(200)
      expect(catalog.body.current).toBe('model-b')
      expect(catalog.body.currentSource).toBe('session')
      expect(catalog.body.models).toContain('model-b')
      expect(catalog.body.models).toContain('model-a')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 5（默认起点）：切换同时更新默认 → **新会话**第一轮就用它', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    const h = await startServer(project)
    try {
      // 没有会话也能切（只更新默认）——这是「还没开会话就先挑模型」的场景
      const only = await selectModel(h, { model: 'model-b' })
      expect(only.status).toBe(200)
      expect(only.body.session).toBe(null)
      expect(only.body.seq, '没指定会话 ⇒ 不写任何会话日志').toBeUndefined()
      expect(only.body.defaultSaved).toBe(true)

      await chat(h, 'fresh.jsonl') // 新会话
      expect(h.seen.at(-1)?.body?.model, '新会话的起点 = 默认').toBe('model-b')
      // 新会话的日志里**没有** model-changed（那是配置不是选择；切换才写）——如实钉住这条边界
      const raw = await readFile(join(project, '.daluo', 'sessions', 'fresh.jsonl'), 'utf8')
      expect(raw).not.toContain('session/model-changed')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 2：目录探不到**不是 500**——回 failure，且当前值仍在列表里', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    const h = await startServer(project, { modelsFail: true })
    try {
      const catalog = await get(h, '/models')
      expect(catalog.status).toBe(200)
      expect(typeof catalog.body.failure).toBe('string')
      expect(catalog.body.providerCount).toBe(0)
      expect(catalog.body.models, '当前值必须还在（否则 UI 自相矛盾）').toContain('model-a')
      // 清单取不到 ⇒ 接受任意非空名，但**如实说没验过**
      const res = await selectModel(h, { session: 'x.jsonl', model: 'whatever-9' })
      expect(res.status, '文件不存在（那是另一回事）').toBe(404)
      const noSession = await selectModel(h, { model: 'whatever-9' })
      expect(noSession.status).toBe(200)
      expect(noSession.body.checked).toBe(false)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 3（**翻面**：成员资格改 advisory）：目录里没有也**允许切**，只如实回报 found', async () => {
    // 2026-09-19 翻面（用户实测「切不了模型」驱动，对齐 dsh 的 *catalog membership is advisory*）：
    // 改前是「不在清单里 ⇒ 400 model-unavailable」的**硬拒**。它把用户卡死过：
    // 目录探不到时列表只剩「当前模型」一项，而那一项**也不在**探到的清单里（探不到就只有空清单）
    // ⇒ 连唯一能选的那一项都切不动；dsh 那条注释说得更准——一个停止广告某模型的 route **仍然完全可用**。
    // 现在：选择一律记下，`found` 如实回报（true/false/null=不知道），真正的把关交给**下一次请求**
    // （上游不认会当场报错——流内错误帧那条已经 fail loud）。
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    const h = await startServer(project)
    try {
      await chat(h, 'sm.jsonl')
      const notInList = await selectModel(h, { session: 'sm.jsonl', model: '不在清单里' })
      expect(notInList.status, '目录里没有 ⇒ 仍允许（advisory）').toBe(200)
      expect(notInList.body.found, '但要如实说「不在目录里」').toBe(false)
      expect(notInList.body.model).toBe('不在清单里')
      // 且它**真的落进了会话日志**（真相在日志里，不在拒绝里）
      const raw = await readFile(join(project, '.daluo', 'sessions', 'sm.jsonl'), 'utf8')
      expect(raw).toContain('不在清单里')
      // 目录里有的那一条 ⇒ found:true（同样是回报，不是放行条件）
      const inList = await selectModel(h, { session: 'sm.jsonl', model: 'model-a' })
      expect(inList.status).toBe(200)
      expect(inList.body.found).toBe(true)
      // 其余口径不变：空名 / 越界会话 / 无 cookie 各拒各的
      expect((await selectModel(h, { model: '   ' })).status).toBe(400)
      expect((await selectModel(h, { model: 'model-a', session: '../evil.jsonl' })).status).toBe(400)
      expect((await fetch(`${h.base}/models`)).status).toBe(401)
      expect((await fetch(`${h.base}/session-model`, { method: 'POST', body: '{}' })).status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 6：会话在跑时切换 → **409 明拒**（单写者：日志归 run 写）', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    const h = await startServer(project, { llmDelayMs: 700 })
    try {
      // 别让这轮请求在断言失败时变成未处理拒绝（全量并行下会以 `fetch failed` 的面目出现）
      const running = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '慢一点', logFile: 'busy.jsonl', sessionId: 'busy' }),
      }).catch(() => undefined)
      // **等产品自己的信号**（`/running` 就是 channels.has）：固定 sleep 在并行负载下会漂，
      // 漂了就变成「切换时其实已经跑完」——那是测试脆弱，不是产品问题
      let isRunning = false
      for (let i = 0; i < 60 && !isRunning; i++) {
        await new Promise((r) => setTimeout(r, 50))
        const state = await fetch(`${h.base}/running?session=busy.jsonl`, { headers: { cookie: h.cookie } })
          .then((r) => r.json() as Promise<{ running?: boolean }>)
          .catch(() => ({ running: false }))
        isRunning = state.running === true
      }
      expect(isRunning, '先要真的在跑').toBe(true)
      const busy = await selectModel(h, { session: 'busy.jsonl', model: 'model-b' })
      expect(busy.status).toBe(409)
      expect(busy.body.code).toBe('busy')
      await running
      // 跑完之后可以切
      expect((await selectModel(h, { session: 'busy.jsonl', model: 'model-b' })).status).toBe(200)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 2（兜底清单）：设置里的 models.known 并进目录（provider 探不到时仍可选）', async () => {
    const home = await tempHome()
    const project = join(home, 'proj')
    await mkdir(project)
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await writeFile(join(home, '.config', 'daluo', 'settings.json'), JSON.stringify({
      version: 1, values: { 'models.known': ['自备模型-x'] },
    }))
    const h = await startServer(project, { modelsFail: true })
    try {
      const catalog = await get(h, '/models')
      expect(catalog.body.models).toContain('自备模型-x')
      // 已知清单里的模型可以直接切（清单取不到 ⇒ checked:false，但接受）
      expect((await selectModel(h, { model: '自备模型-x' })).status).toBe(200)
    } finally {
      await h.close()
    }
  })
})

/**
 * ── P6 退役（2026-11-02）：`模型切换的呈现侧（发出去的页面与 /ui.js）` 整体退役（1 条：判据 7）──
 *
 * 理由：这条断言的是旧页实现（`packages/server/src/ui.ts` 的 `UI_JS` / `uiHtml()` → `ui/page.js`：
 * `<button class="modelseat" id="model">`、`function loadModels`、`fetch('/session-model')` …）。P6 把旧页
 * 整份删了（`ui.ts` / `ui/page.js` / `ui/html.ts` / `ui/page.css` / `ui/assets.ts` 全删；`/ui.js` 已无路由，
 * `GET /` 改由 `web.ts` 的 `webShell()` 出 React 外壳）⇒ 判据的**目标文件不存在**（P6 后实测 1 failed：
 * `expected '<!doctype html>…' to contain '<button class="modelseat" id="model"'`）。
 * 也不该退回「外壳里随便某个串」：服务端起 server 只看得到 Vite 外壳（`<div id="root">`），看不到组件结构。
 *
 * 行为现在在哪（等价判据已 grep 核实；缺口的完整登记在 `model-catalog.test.ts:188-246` 的同一批 P6 退役，
 * 不在两处各写一份会漂移的清单）：
 *   · 座位/菜单/接线：`packages/web/src/composer/ModelSeat.tsx`（芯片 `id="model"` + `role="menu"`）、
 *     `packages/web/src/composer/models.ts`（行表 / 芯片文案 / `pickModelRow`）、
 *     `packages/web/src/components/Composer.tsx:400-436`（`switchModel` / 菜单键盘）；
 *   · 判据：`packages/web/test/composer/models.test.ts`（`:109-125` 交给 `store.switchModel` 的三个参数）、
 *     `packages/web/test/composer/views.test.ts`（`:178-260` 芯片 / 两级菜单 / 过滤 / 空态 / 事件交给上层）
 *     ⇒ 参数层与呈现层等价。
 *   · ⚠️ 缺口（无等价判据，照实记）：`found` 三态文案（`store.ts:411-415`）、`POST /session-model` 真带
 *     `provider` 两半 + 切完真重拉目录（`store.ts:397-422` 的接线层）、菜单键盘**实际动作**
 *     （Esc 关 / ↑↓ 环绕 / ← 回根，`Composer.tsx:408-436`）、点外面收起的 `isConnected` 守卫。
 *
 * 服务端模型切换契约（本文件上面 6 条，`describe('会话内模型切换（spec/session-model.md）')`：端到端
 * 落日志 + 下一请求用新模型 / 默认起点 / 目录探不到非 500 / found advisory / 运行中 409 / 兜底清单）
 * 与渲染层无关，**一条未删未弱**，继续钉服务端。
 */
