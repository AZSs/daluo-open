import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { WorkspaceLog, findWorkspaceByRoot, globalSettingsFile, globalWorkspaceRegistryFile } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 项目（工作区）选择与切换（spec/settings.md 决策 2/3）。判据的三条硬要求：
 * ① **只列目录**（选项目只要目录；列文件等于把整棵目录树白送出去）；
 * ② **越界拒**（与文件面同一套 realpath 包含判定）；
 * ③ **选中即登记 + 记住 + 当场生效**——不能只看返回值，要读回注册表/设置文件，
 *    并用 `/files` 证明「底下真的跟着切了」。
 *
 * 隔离手法：把 `process.env.HOME` 指到临时目录 ⇒ 选择器根、注册表、设置文件全在临时目录里，
 * 测试**不碰真 HOME**（同 `theme.test.ts` 的做法）。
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

async function tempHome(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-project-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  // **断言隔离生效**（不是「我以为隔离了」）。2026-09-19 之前这里只设 HOME，而 Windows 上
  // `os.homedir()` 读的是 **USERPROFILE**（不读 HOME）⇒ 这层隔离在本机等于没做：判据写的是用户
  // **真实**的 settings.json / workspaces.jsonl（用户的侧栏据此攒了 3 条死根 + 活动根变成 Temp，
  // 而 `pickerRoots` 缺省又是真实 HOME ⇒ 切不回 D 盘的项目，用户实测截图报的就是这个链条）。
  // 这条断言把「隔离到底生效没有」变成会红的判据——它就是当初能提前抓住这件事的那道闸。
  // 比法：拿**产品真正读的那个 API**（`os.homedir()`）读回来的值，与**刚才建的那个目录**比。
  // ① 不拿 `tmpdir()` 比前缀：macOS 上 `realpath()` 把 `/var/…` 解成 `/private/var/…`，而 `homedir()`
  //    原样回我们设的 HOME ⇒ 前缀恒不成立，12 条判据全卡在这行（2026-09-20 本机实测，判据成了假红）。
  // ② 不拿 `process.env.HOME` 比：那只是把刚赋的值再读一遍；Windows 上 `homedir()` 读的是
  //    USERPROFILE 那条变量 ⇒ 恰好在要抓的那个形状上恒为真（上面那段注释讲的就是这个形状）。
  if ((await realpath(homedir()).catch(() => homedir())) !== dir) {
    throw new Error(`临时 HOME 未生效：homedir()=${homedir()}，期望 ${dir}`)
  }
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string, llmDelayMs = 0): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => {
    if (llmDelayMs > 0) await new Promise((r) => setTimeout(r, llmDelayMs))
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function get(h: Handle, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function post(h: Handle, path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function switchTo(h: Handle, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/workspace`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify({ path }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('项目选择与切换（spec/settings.md 决策 2/3）', () => {
  it('★ 判据 1：`/workspace` 报当前项目；`/fs-dirs` **只列目录**（文件一律不出现）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    await mkdir(projectA)
    await mkdir(join(home, 'proj-b'))
    await writeFile(join(home, 'stray.txt'), 'x') // 文件不该出现在选择器里
    const h = await startServer(projectA)
    try {
      const ws = await get(h, '/workspace')
      expect(ws.status).toBe(200)
      expect(ws.body.root).toBe(projectA)
      expect(ws.body.name).toBe('proj-a')
      expect(ws.body.roots).toEqual([home]) // 允许根缺省 = HOME
      expect(ws.body.registered).toBe(false) // 还没登记过

      const listing = await get(h, '/fs-dirs')
      expect(listing.status).toBe(200)
      expect(listing.body.path).toBe(home)
      const dirs = listing.body.dirs as { name: string; path: string }[]
      // 排序规则：普通目录按名字，**点目录排最后（但仍列出）**——`.config` 是服务自己建的，
      // 正好当这条规则的活样本：它必须在，但不能挤在前面
      expect(dirs.map((d) => d.name)).toEqual(['proj-a', 'proj-b', '.config'])
      expect(dirs.map((d) => d.path)).toEqual([projectA, join(home, 'proj-b'), join(home, '.config')])
      expect(JSON.stringify(listing.body)).not.toContain('stray.txt') // **只列目录**
      expect(listing.body.parent, '本层就是根 ⇒ 没有上一层').toBeUndefined()
      expect(listing.body.truncated).toBe(false)
      // 进子目录：有上一层，且上一层是 HOME
      const inside = await get(h, `/fs-dirs?path=${encodeURIComponent(projectA)}`)
      expect(inside.body.parent).toBe(home)
      expect(inside.body.dirs).toEqual([])
    } finally {
      await h.close()
    }
  })

  it('★ 判据 2：越界/不存在/非目录各有其码（与文件面同一套包含判定）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    await mkdir(projectA)
    const outside = await realpath(tmpdir())
    const h = await startServer(projectA)
    try {
      const cases: [string, number, string][] = [
        [`/fs-dirs?path=${encodeURIComponent(outside)}`, 400, 'outside-workspace'],
        [`/fs-dirs?path=${encodeURIComponent(join(home, '..', '..'))}`, 400, 'outside-workspace'],
        [`/fs-dirs?path=${encodeURIComponent(join(home, 'nope'))}`, 404, 'not-found'],
        [`/fs-dirs?path=relative/dir`, 400, 'bad-request'],
      ]
      for (const [path, status, code] of cases) {
        const res = await get(h, path)
        expect(res.status, path).toBe(status)
        expect(res.body.code, path).toBe(code)
      }
      // 文件不是目录
      await writeFile(join(home, 'a.txt'), 'x')
      const notDir = await get(h, `/fs-dirs?path=${encodeURIComponent(join(home, 'a.txt'))}`)
      expect(notDir.status).toBe(400)
      expect(notDir.body.code).toBe('not-directory')
      // 无 cookie
      expect((await fetch(`${h.base}/workspace`)).status).toBe(401)
      expect((await fetch(`${h.base}/fs-dirs`)).status).toBe(401)
    } finally {
      await h.close()
    }
  })

  it('★ 判据 3：选中即**登记 + 记住 + 当场生效**（读回注册表与设置文件，并用 /files 证明底下真切了）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    const projectB = join(home, 'proj-b')
    await mkdir(projectA)
    await mkdir(projectB)
    await mkdir(join(projectB, 'marker-in-b')) // 切换后 /files 应该列得到它
    const h = await startServer(projectA)
    try {
      const res = await switchTo(h, projectB)
      expect(res.status).toBe(200)
      expect(res.body.root).toBe(projectB)
      expect(res.body.name).toBe('proj-b')
      expect(res.body.registered).toBe(true)

      // ② 记住：设置文件里真有它
      const settings = JSON.parse(await readFile(join(home, '.config', 'daluo', 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
      expect(settings.values['workspace.activeRoot']).toBe(projectB)
      // ① 登记：注册表文件里有，且**用 fold 读得回来**（不只是「文件里有这串字符」）
      const registryFile = join(home, '.config', 'daluo', 'workspaces.jsonl')
      // 原始串要比对**转义后**的形状：事件日志是 JSON，Windows 的反斜杠会被写成 `\\`
      // （2026-09-19：隔离修好后才走到这一行，才发现这条断言只在正斜杠平台上成立）
      expect(await readFile(registryFile, 'utf8'), '登记事件里带着它（按 JSON 转义后比对）')
        .toContain(JSON.stringify(projectB).slice(1, -1))
      const log = await WorkspaceLog.restore(registryFile)
      expect(findWorkspaceByRoot(log.state, projectB)?.root).toBe(projectB)
      expect(findWorkspaceByRoot(log.state, projectA), '没选过的项目不该被登记').toBeUndefined()

      // ③ 当场生效：文件面按新根列
      const files = await get(h, '/files')
      expect((files.body.entries as { name: string }[]).map((e) => e.name)).toEqual(['marker-in-b'])
      const ws = await get(h, '/workspace')
      expect(ws.body.registered).toBe(true)
      expect(ws.body.lastActive).toBe(projectB)

      // 切回去：两个项目都在注册表里，活动根跟着变
      expect((await switchTo(h, projectA)).status).toBe(200)
      expect((await get(h, '/workspace')).body.root).toBe(projectA)
      expect((await get(h, '/files')).body.entries).toEqual([])
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 4：越界路径被拒，且**注册表与设置都不变**（失败不许留半截状态）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    await mkdir(projectA)
    const h = await startServer(projectA)
    try {
      const settingsFile = join(home, '.config', 'daluo', 'settings.json')
      const registryFile = join(home, '.config', 'daluo', 'workspaces.jsonl')
      const settingsBefore = await readFile(settingsFile, 'utf8').catch(() => '(不存在)')
      const registryBefore = await readFile(registryFile, 'utf8').catch(() => '(不存在)')
      for (const bad of [await realpath(tmpdir()), join(home, 'nope'), 'relative']) {
        const res = await switchTo(h, bad)
        expect(res.status, bad).toBeGreaterThanOrEqual(400)
      }
      expect(await readFile(settingsFile, 'utf8').catch(() => '(不存在)')).toBe(settingsBefore)
      expect(await readFile(registryFile, 'utf8').catch(() => '(不存在)')).toBe(registryBefore)
      expect((await get(h, '/workspace')).body.root).toBe(projectA) // 活动根没变
    } finally {
      await h.close()
    }
  })

  it('★ 判据 6：切根会**作废并重建**工具装配——新项目的派生索引在新根下生成（旧根不被写）', async () => {
    // 为什么需要这条：`/files` `/search` 的**目录**都来自活动根本身，走不到装配里，
    // 所以「文件面跟着切了」并不证明装配被作废。装配里真正按根建过的是**会话检索索引**
    // （`resolveSessionIndex(cwd)`）——它的库文件落在**各自工作区**的 `.daluo/index/`。
    // 不作废装配的话，新项目的内容会被写进**旧项目**的索引库，而新根下那个库文件根本不会出现。
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    const projectB = join(home, 'proj-b')
    await mkdir(projectA)
    await mkdir(projectB)
    const h = await startServer(projectA)
    try {
      // A 里跑一轮并检索一次：A 的索引库该出现（装配按 A 建）
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: 'A 项目的标记词甲。', logFile: 'sa.jsonl' }),
      })
      await get(h, `/search?q=${encodeURIComponent('标记词甲')}`)
      expect(existsSync(join(projectA, '.daluo', 'index', 'session.sqlite')), 'A 的索引库该存在').toBe(true)

      // 切到 B 再跑一轮并检索：B 的索引库必须出现
      expect((await switchTo(h, projectB)).status).toBe(200)
      await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: 'B 项目的标记词乙。', logFile: 'sb.jsonl' }),
      })
      const found = await get(h, `/search?q=${encodeURIComponent('标记词乙')}`)
      expect((found.body.hits as unknown[]).length, '新项目里搜得到').toBeGreaterThan(0)
      expect(existsSync(join(projectB, '.daluo', 'index', 'session.sqlite')), 'B 的索引库该出现（装配按新根重建）').toBe(true)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 5：有会话在跑时切项目 → **409 明拒**（不把它正在用的资源拆一半）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    const projectB = join(home, 'proj-b')
    await mkdir(projectA)
    await mkdir(projectB)
    const h = await startServer(projectA, 700) // LLM 慢一点，好在中途发切换请求
    try {
      const chat = fetch(`${h.base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie },
        body: JSON.stringify({ prompt: '慢一点', logFile: 'sbusy.jsonl' }),
      }).catch(() => undefined)
      // 等产品自己的信号（`/running` = channels.has），不用固定 sleep——并行负载下 sleep 会漂
      let isRunning = false
      for (let i = 0; i < 60 && !isRunning; i++) {
        await new Promise((r) => setTimeout(r, 50))
        const state = await fetch(`${h.base}/running?session=sbusy.jsonl`, { headers: { cookie: h.cookie } })
          .then((r) => r.json() as Promise<{ running?: boolean }>)
          .catch(() => ({ running: false }))
        isRunning = state.running === true
      }
      expect(isRunning, '先要真的在跑').toBe(true)
      const busy = await switchTo(h, projectB)
      expect(busy.status).toBe(409)
      expect(busy.body.code).toBe('busy')
      expect((await get(h, '/workspace')).body.root, '被拒就不该切').toBe(projectA)
      await chat // 让那轮跑完，别留悬挂请求
      // 跑完之后可以切（拒绝是「等它结束」，不是「永远不许」）
      expect((await switchTo(h, projectB)).status).toBe(200)
    } finally {
      await h.close()
    }
  }, 60_000)
})

describe('项目选择器的呈现侧（发出去的页面与 /ui.js）', () => {
  it('★ 判据 7：页面真接 `/fs-dirs` 与 `POST /workspace`，切完整页重载（而不是只改个显示）', async () => {
    const home = await tempHome()
    const projectA = join(home, 'proj-a')
    await mkdir(projectA)
    const h = await startServer(projectA)
    try {
      const html = await (await fetch(`${h.base}/`, { headers: { cookie: h.cookie } })).text()
      const js = await (await fetch(`${h.base}/ui.js`, { headers: { cookie: h.cookie } })).text()
      // 侧栏工作区行是**可点**的（按钮语义 + 菜单挂载点），不是死的标签
      expect(html).toContain('id="wsgroup" role="button" tabindex="0" aria-haspopup="menu"')
      expect(html).toContain('id="wsmenu"')
      expect(html).toContain('id="picker"')
      expect(html).toContain('id="picker-choose"')
      expect(html).toContain('id="picker-list"')
      // 真接线：浏览走 /fs-dirs，切换走 POST /workspace
      expect(js).toContain("fetch('/fs-dirs'")
      expect(js).toContain("fetch('/workspace'")
      expect(js).toContain('function loadPicker')
      expect(js).toContain('function choosePicker')
      // 切完**整页重载**——「界面说切了、底下没切」是最难查的一类问题，从设计上避免
      expect(js).toContain('location.reload()')
      expect(js).toContain('function loadWorkspace')
      // **全屏模态不许压着正在跑的页面**（用户实测反馈）：发送 / 流式开始 / 点输入框都收起它
      expect(js).toContain('closePicker()') // 这三处都要有调用点
      const sendAt = js.indexOf("function send(e) {")
      expect(js.slice(sendAt, sendAt + 400), '发送时先收起选择器').toContain('closePicker()')
      const liveAt = js.indexOf('function openLive(name) {')
      expect(js.slice(liveAt, liveAt + 200), '流式开始时收起选择器').toContain('closePicker()')
      expect(js, '键盘 focus 也收起（兜底）').toContain("$('prompt').onfocus = closePicker")
      // **它不许是全屏模态**（用户实测：遮罩盖着正文与输入框，点什么都穿不过去）——浮层 + 点外面收起
      expect(html, '项目选择器不得用全屏遮罩').not.toContain('.modal{position:fixed;inset:0')
      expect(html).toContain('.modal{position:fixed;top:3rem;left:1rem')
      expect(js, '点外面收起（capture）').toContain("}, true)")
      // 错误按服务端 code 显示（切不动时要说清是越界还是忙）
      expect(js).toContain("res.j.code")
      expect(() => new Function(js)).not.toThrow()
    } finally {
      await h.close()
    }
  })
})

/**
 * 工作区登记的**卫生**（2026-09-17 事故：用户真实 `~/.config/daluo/workspaces.jsonl` 里攒了
 * 143 个 `daluo-status-*` 死根，侧栏被「（目录不在了）」铺满一屏）。
 *
 * 根因两条，这一节各钉一条：
 * ① **自动登记**（`GET /workspaces` / `GET /sessions?grouped=1` 会把活动根补进注册表）
 *    连系统临时目录都收 ⇒ 测试拿 `mkdtemp()` 起的服务每跑一次就写一个死根进**真实配置**。
 *    规则：**自动登记只收非临时目录**（显式选择照收——那是用户显式挑的项目）。
 * ② 死根没有**移除入口** ⇒ 只能手改 jsonl。core 的 `unregister`（墓碑事件）早就有，这一片接上端点。
 */
describe('工作区登记的卫生（自动登记不收临时目录 + 能移除）', () => {
  it('★ shouldAutoRegister：临时目录不收（含边界：/tmp 自己、同名前缀不误伤、非临时放行）', async () => {
    const { shouldAutoRegister, tempRoots } = await import('../src/server.ts')
    // 入参是**一组**临时根（`$TMPDIR` 与 `/tmp` 是两个不同的目录，见 tempRoots 的注释）
    // 断言用平台形状：判据是「分隔符之隔即另一个目录」，不是「字符串以 / 开头」
    const 临时根 = resolve('/tmp')
    expect(shouldAutoRegister(join(临时根, 'x'), [临时根])).toBe(false)
    expect(shouldAutoRegister(临时根, [临时根])).toBe(false)
    const mac张 = resolve('/private/var/folders/zz/T')
    expect(shouldAutoRegister(join(mac张, 'daluo-status-abc'), [mac张])).toBe(false)
    // **2026-09-18 的缺口**：`$TMPDIR` 之下要拦，`/tmp` 之下也要拦（macOS 上这是两个目录）
    const mac私 = resolve('/private/tmp')
    expect(shouldAutoRegister(join(mac私, 'daluo-dock-ws'), [mac张, mac私]), '两个临时根都得拦').toBe(false)
    // **不许按前缀子串判**：/tmpfoo 不在 /tmp 里（差一个分隔符就是另一个目录）
    expect(shouldAutoRegister(join(resolve('/tmpfoo'), 'x'), [临时根])).toBe(true)
    expect(shouldAutoRegister(join(resolve('/home/me'), 'proj'), [临时根])).toBe(true)
    // tmpRoots 取不到（realpath 失败）→ 放行：这条是**防污染**的便利，不该反过来拦住功能
    expect(shouldAutoRegister('/anywhere', undefined)).toBe(true)
    // 真取一遍：本机真实临时目录必须在内（否则上面那条只是喂进去的假形状）
    const real = await tempRoots()
    expect(real, 'tempRoots 必须真取到目录（空数组 = 整条规则静默失效）').not.toHaveLength(0)
    const 本机临时根 = (await realpath(tmpdir())).toLowerCase()
    expect(
      real.some((r) => r === '/tmp' || r === '/private/tmp' || r.toLowerCase() === 本机临时根),
      '平台的系统临时目录（$TMPDIR / macOS 的 /tmp）必须在内',
    ).toBe(true)
  })

  it('★ 真跑：/tmp 下的 cwd ⇒ **不登记**（2026-09-18 补：事故样本只用过 mkdtemp/$TMPDIR，这里补上 /tmp 这个形状）', async () => {
    const home = await tempHome()
    // 关键：**绕开 tmpdir()**，直接在 /tmp 下建根（macOS 上它与 $TMPDIR 不是一个目录）
    const dir = await realpath(await mkdtemp('/tmp/daluo-ws-guard-tmp-'))
    dirs.push(dir)
    expect(globalSettingsFile(), '隔离生效：设置落在临时 HOME').toContain(home)
    const h = await startServer(dir)
    try {
      expect((await get(h, '/workspaces')).status).toBe(200)
      expect((await get(h, '/sessions?grouped=1')).status).toBe(200)
      const file = globalWorkspaceRegistryFile()
      expect(existsSync(file), '/tmp 下的根被写进注册表了——正是本机实测攒下 4 条死根的那条路径').toBe(false)
    } finally {
      await h.close()
    }
  })

  it('★ 真跑：临时目录当 cwd ⇒ **不登记**进注册表（注册表仍是空的）', async () => {
    const home = await tempHome()
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-ws-guard-')))
    dirs.push(dir)
    // 隔离断言（先证明隔离生效，再看行为）：用户级目录确实落在临时 HOME 里
    expect(globalSettingsFile(), '隔离生效：设置落在临时 HOME').toContain(home)
    const h = await startServer(dir)
    try {
      // 两条自动登记路径都走一遍
      expect((await get(h, '/workspaces')).status).toBe(200)
      expect((await get(h, '/sessions?grouped=1')).status).toBe(200)
      const file = globalWorkspaceRegistryFile()
      expect(existsSync(file), '注册表文件根本没被写').toBe(false)
    } finally {
      await h.close()
    }
  })

  it('★ 真跑：非临时目录当 cwd ⇒ 照旧自动登记（这条规则不许把功能一起关掉）', async () => {
    await tempHome()
    // 项目根**必须在系统临时目录之外**——临时 HOME 本身在 /tmp 下，拿它当项目根会被这条规则一起挡掉
    // （第一版就是这么写的、当场红了）。用仓库根当项目：它不在 /tmp，而**写出来的注册表**仍落在
    // 临时 HOME 里（配置面隔离，项目面不受影响）。
    const proj = await realpath(process.cwd())
    const h = await startServer(proj)
    try {
      expect((await get(h, '/workspaces')).status).toBe(200)
      const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile())
      expect(findWorkspaceByRoot(log.state, await realpath(proj)), '非临时根照旧登记').toBeDefined()
    } finally {
      await h.close()
    }
  })

  it('★ 判据 8：**登记过的工作区一律可切**，即便它在 pickerRoots 之外（假 affordance 那条）', async () => {
    // 用户实测（2026-09-19 截图）：菜单里摆着 `daluo`（D:\DesktopProjects\Nodejs\daluo），点它却提示
    // 「切不过去：路径在允许浏览的根之外」——因为菜单来自**注册表**、而切换要过 **pickerRoots**（缺省 [$HOME]），
    // 两个集合不是一回事。摆一个点不动的入口比不摆更坏。
    const home = await tempHome()
    const 盘内 = join(home, 'proj-in-home')
    await mkdir(盘内, { recursive: true })
    // 盘外：把允许根**明确设成** home（缺省也是它），再用一个 home 之外的目录当「已登记的工作区」
    const 盘外 = await realpath(await mkdtemp(join(tmpdir(), 'daluo-outside-')))
    dirs.push(盘外)
    await mkdir(join(盘外, 'marker'), { recursive: true })
    const configHome = join(home, '.config', 'daluo')
    await mkdir(configHome, { recursive: true })
    // 预置：① 允许根只有 home；② 注册表里已经有「盘外」这条登记（历史遗留/别的入口登记的）
    await writeFile(join(configHome, 'settings.json'), JSON.stringify({
      version: 1, values: { 'workspace.pickerRoots': [home] },
    }))
    const log = await WorkspaceLog.restore(join(configHome, 'workspaces.jsonl'))
    await log.create({ root: 盘外, title: 'outside' })

    const h = await startServer(盘内)
    try {
      // 阴性对照先跑：**没登记**的越界目录照旧拒（这条修的是「登记过的」，不是把围栏拆了）
      const 别处 = await realpath(await mkdtemp(join(tmpdir(), 'daluo-elsewhere-')))
      dirs.push(别处)
      const 拒 = await switchTo(h, 别处)
      expect(拒.status, '没登记过 + 在允许根之外 ⇒ 仍拒').toBe(400)
      expect(String(拒.body.error)).toContain('允许浏览的根之外')

      // 正面：登记过的那条**必须切得过去**（就是用户点菜单的那一下）
      const 过 = await switchTo(h, 盘外)
      expect(过.status, '登记过 ⇒ 可切（菜单里就摆着它）').toBe(200)
      expect(过.body.root).toBe(盘外)
      expect((await get(h, '/workspace')).body.root).toBe(盘外)
      // 而且切过去之后文件面真的跟着走了（不是只改了个显示）
      const files = await get(h, '/files')
      expect((files.body.entries as { name: string }[]).map((e) => e.name)).toEqual(['marker'])
      // 顺手再验：**浏览**仍只认 pickerRoots（回到用过的项目 ≠ 拿 cookie 枚举整个盘）
      const browse = await get(h, `/fs-dirs?path=${encodeURIComponent(别处)}`)
      expect(browse.status, '/fs-dirs 不因这条放宽').toBe(400)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 判据 8 的纯函数部分：`switchableRoots` = 浏览根 ∪ 登记根（顺序稳定、去重）', async () => {
    const { switchableRoots } = await import('../src/project.ts')
    expect(switchableRoots(['/home/u'], ['/data/proj'])).toEqual(['/home/u', '/data/proj'])
    expect(switchableRoots(['/home/u'], []), '没登记过就是原样').toEqual(['/home/u'])
    expect(switchableRoots(['/home/u'], ['/home/u']), '同一个根不重复').toEqual(['/home/u'])
    expect(switchableRoots([], ['/data/proj']), '浏览根为空也仍可切登记过的').toEqual(['/data/proj'])
  })

  it('★ /workspaces 回 workspaceId（菜单靠它认人）+ /workspaces/unregister 真注销', async () => {
    await tempHome()
    const home = process.env.HOME!
    const a = join(home, 'projA')
    const b = join(home, 'projB')
    await mkdir(a, { recursive: true })
    await mkdir(b, { recursive: true })
    const h = await startServer(a)
    try {
      // 显式切到 B ⇒ B 被登记（显式选择**照收**，不受临时目录那条限制）
      const sw = await switchTo(h, b)
      expect(sw.status).toBe(200)
      const ws = await get(h, '/workspaces')
      const list = ws.body.workspaces as { name: string; root: string; workspaceId: string; active?: boolean }[]
      expect(list.some((w) => w.workspaceId), '每条都带 workspaceId').toBe(true)
      const 目标B = list.find((w) => w.root === (sw.body.root as string))!
      expect(目标B.workspaceId).not.toBe('active')
      // **当前工作区不许注销**（抹掉「我正在这儿」）
      const busy = await post(h, '/workspaces/unregister', { workspaceId: 目标B.workspaceId })
      expect(busy.status).toBe(409)
      // 切回 A，再注销 B
      expect((await switchTo(h, a)).status).toBe(200)
      const ok = await post(h, '/workspaces/unregister', { workspaceId: 目标B.workspaceId })
      expect(ok.status).toBe(200)
      const after = (await get(h, '/workspaces')).body.workspaces as { workspaceId: string }[]
      expect(after.some((w) => w.workspaceId === 目标B.workspaceId), '注销后不再出现在菜单里').toBe(false)
      // 墓碑语义：登记表里进了 unregistered（不是删事件）
      const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile())
      expect(log.state.unregistered.some((w) => w.workspaceId === 目标B.workspaceId)).toBe(true)
      // 坏输入：缺 id / 不存在的 id
      expect((await post(h, '/workspaces/unregister', {})).status).toBe(400)
      expect((await post(h, '/workspaces/unregister', { workspaceId: 'w-nope' })).status).toBe(404)
    } finally {
      await h.close()
    }
  })
})
