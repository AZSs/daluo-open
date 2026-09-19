import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { configFilePath, saveUserConfig, userConfigDir } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 模型目录**按提供方分组 + 失败隔离**（spec/session-model.md 演进节，2026-09-19 用户实测驱动）。
 *
 * **改前的毛病**：`/models` 只探**当前那一条**连接、摊成一张平表。某条探不通 ⇒ 整张表只剩
 * 「当前模型」一项 ⇒ 用户看到一个**只有一项的下拉**，分不清是「坏了」还是「只有这一个」，
 * 于是问「为什么这里切不了模型」。
 *
 * dsh 的做法（`packages/api/session-controller/src/catalog.ts`）：逐 provider 建，
 * **单个 provider 的失败被隔离**（原话 *successful non-empty provider groups and isolated
 * provider failures*）。这里照做，并额外标出「哪组是当前在用的」。
 *
 * 另有一条**一体选择**：`{provider, model}` 是**一次选择的两半**（对齐 dsh 的
 * `ModelSelection { provider, model }`）——改前没有提供方入口。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

interface Seen { url: string; body: { model?: string } | undefined }

/** 假上游：按 **host** 回不同结果——`a.test` 的目录故意探不通，`b.test` 正常。 */
function fakeUpstream(seen: Seen[]): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url.endsWith('/models')) {
      if (url.includes('a.test')) return new Response('boom', { status: 500 })
      return new Response(JSON.stringify({ data: [{ id: 'b-one' }, { id: 'b-two' }] }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    seen.push({ url, body: init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : undefined })
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
}

interface Handle { base: string; cookie: string; seen: Seen[]; close: () => Promise<void>; home: string }
async function startServer(): Promise<Handle> {
  const home = await mkdtemp(join(tmpdir(), 'daluo-catalog-'))
  dirs.push(home)
  process.env.HOME = home
  process.env.USERPROFILE = home
  await mkdir(join(home, '.config', 'daluo'), { recursive: true })
  // 两条提供方：a 的目录探不通（500）、b 的正常。当前 = a（**正是「当前那条坏了」的场景**）
  await saveUserConfig(configFilePath(userConfigDir(process.env)), {
    providers: [
      { id: 'pv-a', name: '甲', baseUrl: 'https://a.test/v1', apiKey: 'ka', model: 'a-model' },
      { id: 'pv-b', name: '乙', baseUrl: 'https://b.test/v1', apiKey: 'kb' },
    ],
    activeProviderId: 'pv-a',
  })
  const seen: Seen[] = []
  const llm = new LlmClient({ baseUrl: 'https://a.test/v1', apiKey: 'ka', model: 'a-model' }, fakeUpstream(seen))
  const server = createDaluoServer({ llm, cwd: home, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, seen, home, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
async function get(h: Handle, path: string): Promise<Record<string, unknown>> {
  return (await (await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })).json()) as Record<string, unknown>
}
async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

interface Group { id: string; name: string; baseUrl: string; active: boolean; models: { name: string; contextWindowTokens: string }[]; failure?: string }

describe('模型目录：按提供方分组 + 失败隔离', () => {
  it('★ 一条探不通**不影响**别家的清单（改前整张表会缩成一项）', async () => {
    const h = await startServer()
    try {
      const j = await get(h, '/models')
      const groups = j.groups as Group[]
      expect(groups.length, '两条提供方都在').toBe(2)
      const 甲 = groups.find((g) => g.id === 'pv-a')!
      const 乙 = groups.find((g) => g.id === 'pv-b')!
      expect(甲.failure, '甲探不通 ⇒ 它自己带 failure（原话不丢）').toContain('HTTP 500')
      expect(乙.models.map((m) => m.name), '乙照样拿到自己的目录（**失败隔离**）').toEqual(['b-one', 'b-two'])
      expect(乙.failure, '乙没有 failure').toBeUndefined()
    } finally {
      await h.close()
    }
  })

  it('★ 当前那条排最前且带 active；平表里两家的模型都在（老纪律：当前值永远在列表里）', async () => {
    const h = await startServer()
    try {
      const j = await get(h, '/models')
      const groups = j.groups as Group[]
      expect(groups[0]!.id, '当前在用的那条排最前').toBe('pv-a')
      expect(groups[0]!.active).toBe(true)
      expect(groups[1]!.active).toBe(false)
      // 平表仍回（`models`）——当前值/默认值必须能显示出来，否则 UI 自相矛盾
      const flat = j.models as string[]
      expect(flat).toContain('b-one')
      expect(flat).toContain('a-model')
      // 老字段 failure 只说**当前那条**的（别家的在各组里）
      expect(String(j.failure)).toContain('HTTP 500')
    } finally {
      await h.close()
    }
  })
})

describe('模型目录：`{provider, model}` 是一体选择（改前没有提供方入口）', () => {
  it('★ 一次 POST 把两半都切了：活跃提供方换掉 + 模型落进日志 + 持久化', async () => {
    const h = await startServer()
    try {
      await post(h, '/chat', { prompt: '你好', sessionId: 's-x', logFile: 's-x.jsonl' })
      const r = await post(h, '/session-model', { session: 's-x.jsonl', provider: 'pv-b', model: 'b-one' })
      expect(r.status, '切得动（改前这里会因为「不在清单里」被 400 挡住）').toBe(200)
      expect(r.body.found).toBe(true)
      expect(r.body.provider).toBe('pv-b')
      // 持久化：activeProviderId 真的换了
      const pv = await get(h, '/provider')
      expect(pv.activeProviderId).toBe('pv-b')
      expect(String(pv.runningBaseUrl), '跑到连接也热替换了').toContain('b.test')
      // 真相在日志里
      const raw = await readFile(join(h.home, '.daluo', 'sessions', 's-x.jsonl'), 'utf8')
      expect(raw).toContain('b-one')
      expect(raw).toContain('session/model-changed')
    } finally {
      await h.close()
    }
  })

  it('★ 端到端：换完提供方，下一次请求**真的打到新端点**（看真发出去的 URL）', async () => {
    const h = await startServer()
    try {
      await post(h, '/chat', { prompt: '第一轮', sessionId: 's-y', logFile: 's-y.jsonl' })
      expect(h.seen.at(-1)!.url, '第一轮打在甲').toContain('a.test')
      expect((await post(h, '/session-model', { session: 's-y.jsonl', provider: 'pv-b', model: 'b-one' })).status).toBe(200)
      await post(h, '/chat', { prompt: '第二轮', sessionId: 's-y', logFile: 's-y.jsonl' })
      const 末 = h.seen.at(-1)!
      expect(末.url, '第二轮打在乙（提供方真的换了，不是只改了个显示）').toContain('b.test')
      expect(末.body?.model, '模型也跟着换了').toBe('b-one')
    } finally {
      await h.close()
    }
  })

  it('★ 关掉的提供方不能被切过去（409，与 /provider 的 activate 同一条守卫）', async () => {
    const h = await startServer()
    try {
      await post(h, '/chat', { prompt: '你好', sessionId: 's-z', logFile: 's-z.jsonl' })
      const cfg = configFilePath(userConfigDir(process.env))
      const { loadUserConfig } = await import('@daluo/core/internal')
      const user = await loadUserConfig(cfg)
      await saveUserConfig(cfg, {
        providers: user.providers!.map((p) => (p.id === 'pv-b' ? { ...p, enabled: false } : p)),
        activeProviderId: 'pv-a',
      })
      const r = await post(h, '/session-model', { session: 's-z.jsonl', provider: 'pv-b', model: 'b-one' })
      expect(r.status).toBe(409)
      expect(String(r.body.error)).toContain('已关闭')
      // 不存在的提供方 ⇒ 404
      expect((await post(h, '/session-model', { session: 's-z.jsonl', provider: 'pv-nope', model: 'x' })).status).toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe('模型目录：页面侧（换模型在会话里看得见 + `found` 三态如实回报）', () => {
  it('★ `found` 三态如实回报，但**不据此拒绝**（advisory）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, 'false：目录里没有它，仍已切').toContain('目录里没有它：仍已切好')
    expect(UI_JS, 'null：目录取不到，不猜').toContain('目录取不到，**没验过**')
  })

  it('★ 换模型**在会话里看得见**：元数据事件有了过程行标签（改前露的是原始 type）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, 'metaOf 给了它标签').toContain("if (ev.type === 'session/model-changed') return '模型已切到 ' + ev.model")
    // 阴性对照：DEFAULT 分支仍是「回原始 type」（别把兜底改没了）
    expect(UI_JS).toContain('    return ev.type\n  }')
  })

  it('★ 切换时把 {provider, providerName, model} 一起交上去（**一次选择两半都切**）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, 'POST 体里带 provider').toContain('if (provider) body.provider = provider')
    expect(UI_JS, '提示用**提供方名字**（拿不到才退 id）').toContain('(providerName || res.j.provider)')
    expect(UI_JS, '换完重画目录（换了提供方 ⇒ 整份清单变了）').toContain('loadModels()')
  })
})

/**
 * 模型座位：**自绘菜单**（2026-09-19 用户实测「样式不行」后翻面，形态对齐 dsh 的 `ModelSelect`）。
 *
 * 为什么翻面：两条提供方的目录加起来 **210 个模型**，原生 `<select>` 就是一长条系统平列表
 * ——没有分组标题、没有搜索、宽度由系统定（用户截图：一列两百行）。dsh 是自绘两级菜单：
 * 根 pane = 「标签 + 当前值 + ›」的行；点进去是分组列表，加载/失败各有位置。
 */
describe('模型座位：自绘菜单（不是原生 select）', () => {
  it('★ 座位是按钮 + 浮动面板（不再是 `<select>`）', async () => {
    const html = (await import('../src/ui.ts')).uiHtml('', '')
    expect(html, '座位是按钮').toContain('class="modelseat" id="model"')
    expect(html, '浮动面板').toContain('class="modelmenu" id="modelmenu"')
    expect(html, '按钮带菜单语义').toContain('aria-haspopup="menu" aria-expanded="false"')
    expect(html, '不再有 <select id="model">').not.toContain('<select id="model"')
  })

  it('★ 形态对齐 dsh：根 pane 两行（模型 / 管理模型）+ 模型 pane（搜索 + 分组 + ✓ + 失败告警）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, '根 pane：模型行带当前值与 ›').toContain("trailingCls: 'mmvalue', trailing: $('model-label').textContent")
    expect(UI_JS, '「管理模型」打开既有设置页（不是新能力）').toContain("onclick: function () { closeModelMenu(); openSettings('models') }")
    expect(UI_JS, '模型 pane 有搜索框（210 个模型没有搜索没法用——这条差异是有意的）').toContain("搜.placeholder = '过滤模型名…'")
    expect(UI_JS, '分组标题').toContain("el('span', 'mmpv', g.name + (g.active ? '（当前）' : ''))")
    expect(UI_JS, '当前那条打勾').toContain("leading: g.active && m.name === currentModelName ? '✓' : ''")
    expect(UI_JS, '逐条提供方失败如实摆一行').toContain("w.appendChild(el('span', '', g.name + ' 目录取不到：' + g.failure))")
    expect(UI_JS, '点一行 = 一次把 {提供方, 模型} 两半交上去').toContain('onclick: function () { closeModelMenu(); switchModel(g.id, g.name, m.name) }')
  })

  it('★ 键盘：Esc 关、↑↓ 走、← 回根 pane（原生 select 给的键盘习惯，自绘要自己补）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, 'Esc 关并把焦点还给座位').toContain("if (e.key === 'Escape') { e.preventDefault(); closeModelMenu(); $('model').focus(); return }")
    expect(UI_JS, '↑↓ 在菜单项之间走').toContain("if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveMenuItem(")
    expect(UI_JS, '← 从模型 pane 回根 pane').toContain("if (e.key === 'ArrowLeft' && modelMenuPane === 'models')")
    expect(UI_JS, '打字过滤后焦点还给搜索框').toContain('回到搜索框()')
  })

  it('★ 座位标签：模型名 + 窗口徽章；**同名跨组时先在活动组里找**（否则后一组会覆盖）', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS, '先在活动组里找').toContain('if (g.active) 在活动组 = true')
    expect(UI_JS, '只有不在活动组目录里时才写它属于哪家').toContain("var 提供方 = 在活动组 ? '' : 别家")
    expect(UI_JS, '徽章来自声明窗口').toContain("徽章 = m.contextWindowTokens ? windowBadge(m.contextWindowTokens) : ''")
  })

  it('★ 落点走布局空间（决策 62）：向上开 + toLayoutRect；点外面收起带 isConnected 守卫', async () => {
    const { UI_JS } = await import('../src/ui.ts')
    expect(UI_JS).toContain("var off = menuOffsetUp(toLayoutRect($('model').getBoundingClientRect()), layoutViewport().h, 320)")
    expect(UI_JS, '向上开（bottom 定位）').toContain("box.style.bottom = off.bottom + 'px'")
    expect(UI_JS, '点外面收起带守卫').toContain('if (t instanceof Node && !t.isConnected) return')
  })
})


