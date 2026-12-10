import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { globalWorkspaceRegistryFile, withFileLock, WorkspaceLog } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'
import { createWorkspaceWithUniqueTitle, ensureActiveRootRegistered } from '../src/workspace-registry.ts'

/**
 * 工作区实体面（spec/web-desktop.md 的「多工作区管理」宿主侧；实体面第 1 刀）。
 *
 * 这一刀补的是**宿主 API**，不是实体能力：`WorkspaceLog` 的 `create`/`rename`/`reorder`/
 * `unregister` 四个动作早就齐了，缺的是「按 id 认人」的切根与改名两条路由。
 *
 * 判据分两层，缺一不可：
 * ① **真 e2e 主线**：起真服务 → 建工作区（登记 + 切根）→ 列 → 按 id 切回 → 断言根真的换了
 *    （不能只看返回值：`switchRoot` 那一步断了，返回值照样是 200 —— 变异 M1 就是钉这个）；
 * ② **三条失败路径各一条**：重名（409，且注册表一个字不动）/ 不存在（404，两条路由各一）/
 *    越界（登记过、但目录已被删的条目 ⇒ 404，不许切进一个不存在的根）。
 *
 * 隔离：`HOME` 指到临时目录（`pickerRoots` 缺省就是 HOME ⇒ 可浏览域跟着临时目录走），
 * 注册表也在临时 HOME 里。与 `project.test.ts` 同一套手法，并同样断言「隔离真生效」。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
const savedTmpdir = process.env.TMPDIR
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  process.env.TMPDIR = savedTmpdir
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempHome(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-wslife-')))
  dirs.push(dir)
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  // 断言隔离真生效（Windows 上 homedir() 读 USERPROFILE，只设 HOME 等于没做）
  if ((await realpath(homedir()).catch(() => homedir())) !== dir) {
    throw new Error(`临时 HOME 未生效：homedir()=${homedir()}，期望 ${dir}`)
  }
  /**
   * 再把 `$TMPDIR` 指到一个**不存在的路径**。
   *
   * 为什么必须这么做：`mkdtemp` 出来的工作目录天然落在 `os.tmpdir()` 下，而
   * `ensureActiveRootRegistered` 会用 `tempRoots()`（= `realpath(tmpdir())` + `/tmp`）把
   * 「注定变死根的临时目录」挡在注册表外（2026-09-18 的事故：侧栏攒了一堆临时根）。
   * 于是**本测试的 cwd 一直被判为临时目录 ⇒ 自动登记整个分支不可观测**——
   * 主线要钉的「切根前先登记旧根」会变成永远绿的空判据。
   *
   * `tempRoots()` 走的是 `realpathOrUndefined`：路径不存在 ⇒ 直接跳过 ⇒ 只剩 `/private/tmp`，
   * 我们的工作目录不在其中，自动登记照常生效。**不改产品代码、不碰真实 HOME**，
   * 只把「测试环境算不算临时目录」这件事显式化（判据要能看见那条分支，否则就是假绿）。
   */
  process.env.TMPDIR = join(dir, '__no_such_tmp__')
  return dir
}

interface Handle { home: string; base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response(
    JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )) as unknown as typeof fetch)
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    home: homedir(),
    base,
    cookie,
    close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) },
  }
}

interface R { status: number; body: Record<string, unknown> }
async function get(h: Handle, path: string): Promise<R> {
  const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
async function post(h: Handle, path: string, body: unknown): Promise<R> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}
/** 读回注册表真相（不经端点——端点自己算错时才有分辨力）。 */
async function 登记表(h: Handle): Promise<{ workspaceId: string; root: string; title: string }[]> {
  const log = await WorkspaceLog.restore(globalWorkspaceRegistryFile(join(h.home, '.config', 'daluo')))
  return log.state.workspaces.map((w) => ({ workspaceId: w.workspaceId, root: w.root, title: w.title }))
}
async function 铺项目(home: string): Promise<{ a: string; b: string }> {
  const a = join(home, 'proj-a'), b = join(home, 'proj-b')
  await mkdir(a, { recursive: true })
  await mkdir(b, { recursive: true })
  await writeFile(join(a, 'a.txt'), 'A')
  await writeFile(join(b, 'b.txt'), 'B')
  return { a: await realpath(a), b: await realpath(b) }
}

describe('工作区实体面：按 id 切根（`POST /workspace/select`）', () => {
  it('★ 起点服务 → 建 b → 列 → 按 id 切回 a：根真的换了（不是只改了个回执）', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      // 建：按路径切到 b（登记 + 记住 + 当场生效）
      const 建 = await post(h, '/workspace', { path: b })
      expect(建.status).toBe(200)
      expect(建.body['root'], '建完就站在 b').toBe(b)

      // 列：a 与 b 都在（a 是启动时的 cwd，`GET /workspaces` 会把它补登记进来）
      const 列 = await get(h, '/workspaces')
      expect(列.status).toBe(200)
      const 项 = 列.body['workspaces'] as { workspaceId: string; root: string; active: boolean }[]
      const a项 = 项.find((w) => w.root === a)
      expect(a项, 'a 必须在列表里（否则菜单里回不去）').toBeDefined()
      expect(项.find((w) => w.root === b)?.active, 'b 是当前').toBe(true)

      // 按 id 切回 a —— 这是**按路径切做不到**的那条：用户点的是列表里的那一项
      const 切 = await post(h, '/workspace/select', { workspaceId: a项!.workspaceId })
      expect(切.status).toBe(200)
      expect(切.body['workspaceId'], '回执里带的是哪一条').toBe(a项!.workspaceId)
      expect(切.body['root'], '根真的切回 a 了').toBe(a)

      // 三处独立读数都要同向：/workspace 的当前根、/workspaces 的 active、/fs-dirs 真的能列 b 之外的 a
      expect((await get(h, '/workspace')).body['root'], '/workspace 也报 a').toBe(a)
      const 再列 = await get(h, '/workspaces')
      expect((再列.body['workspaces'] as { root: string; active: boolean }[]).find((w) => w.root === a)?.active).toBe(true)
      expect((await get(h, `/fs-dirs?path=${encodeURIComponent(a)}`)).status, 'a 目录活着且可列').toBe(200)
      // 注册表真相：两条都在，标题是各自的 basename
      expect((await 登记表(h)).map((w) => w.title).sort()).toEqual(['proj-a', 'proj-b'])
    } finally {
      await h.close()
    }
  })

  it('★ 不存在的 id ⇒ 404（不是 400、不是 500），且当前根一个字没动', async () => {
    const home = await tempHome()
    const { a } = await 铺项目(home)
    const h = await startServer(a)
    try {
      const 切 = await post(h, '/workspace/select', { workspaceId: 'ws-nope' })
      expect(切.status).toBe(404)
      expect(切.body['code']).toBe('not-found')
      expect((await get(h, '/workspace')).body['root'], '失败不许改状态').toBe(a)
    } finally {
      await h.close()
    }
  })

  it('★ 越界：登记过但**目录已被删**的条目 ⇒ 404（不许切进一个不存在的根）', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      // 目录被移走（用户删了项目 / 外置盘拔了）：登记还在，路径已经不在
      await rm(b, { recursive: true, force: true })
      const 切 = await post(h, '/workspace/select', { workspaceId: b项.workspaceId })
      expect(切.status, '死条目按 id 切也必须明拒').toBe(404)
      expect((await get(h, '/workspace')).body['root'], '没切进死根').toBe(b)
    } finally {
      await h.close()
    }
  })

  it('★ `active` 占位条目可点（菜单里摆着就必须能点，且不重建资源）', async () => {
    const home = await tempHome()
    const { a } = await 铺项目(home)
    const h = await startServer(a)
    try {
      const 切 = await post(h, '/workspace/select', { workspaceId: 'active' })
      expect(切.status).toBe(200)
      expect(切.body['root']).toBe(a)
      expect(切.body['registered'], '合成条目不是登记项——如实说').toBe(false)

      // 根一旦被自动登记，active 占位就不再是「未登记」：回真实 id/title，不装旧 basename
      expect((await get(h, '/workspaces')).status).toBe(200)
      const 登记 = (await 登记表(h)).find((w) => w.root === a)!
      const 再切 = await post(h, '/workspace/select', { workspaceId: 'active' })
      expect(再切.status).toBe(200)
      expect(再切.body).toMatchObject({ root: a, registered: true, workspaceId: 登记.workspaceId, name: 登记.title })
    } finally {
      await h.close()
    }
  })
})

describe('同名目录切换（GitHub #147）', () => {
  it('★ 两个不同父目录下的 same：切得过去，登记标题自动区分', async () => {
    const home = await tempHome()
    const 甲 = join(home, 'one', 'same')
    const 乙 = join(home, 'two', 'same')
    await mkdir(甲, { recursive: true })
    await mkdir(乙, { recursive: true })
    const 甲真 = await realpath(甲)
    const 乙真 = await realpath(乙)
    const h = await startServer(甲真)
    try {
      const 切 = await post(h, '/workspace', { path: 乙真 })
      expect(切.status, `同名目录切换不该 500：${JSON.stringify(切.body)}`).toBe(200)
      expect(切.body['root']).toBe(乙真)

      const 表 = await 登记表(h)
      expect(表.map((w) => w.root).sort()).toEqual([甲真, 乙真].sort())
      const 标题 = 表.map((w) => w.title)
      expect(new Set(标题).size, '标题必须全局唯一').toBe(2)
      expect(标题.every((t) => t.startsWith('same'))).toBe(true)
      expect(切.body['name'], '回执里的显示名必须是消歧后的标题').toBe(表.find((w) => w.root === 乙真)?.title)

      const 列 = await get(h, '/workspaces')
      const 名 = (列.body['workspaces'] as { name: string }[]).map((w) => w.name)
      expect(new Set(名).size, '菜单里的显示名也必须可区分').toBe(2)
      const 当前 = await get(h, '/workspace')
      expect(当前.body['name'], 'GET /workspace 的头像名也必须用注册表标题').toBe(切.body['name'])
    } finally {
      await h.close()
    }
  })

  it('★ 目录名带前导空白：标题归一后仍能消歧（不能靠错误文案循环重试）', async () => {
    const home = await tempHome()
    const 一 = join(home, 'one', 'same')
    const 二 = join(home, 'two', 'same')
    const 空白 = join(home, 'two', ' same')
    await mkdir(一, { recursive: true })
    await mkdir(二, { recursive: true })
    await mkdir(空白, { recursive: true })
    const 文件 = globalWorkspaceRegistryFile(join(home, '.config', 'daluo'))
    const a = await createWorkspaceWithUniqueTitle(文件, await realpath(一))
    const b = await createWorkspaceWithUniqueTitle(文件, await realpath(二))
    const c = await createWorkspaceWithUniqueTitle(文件, await realpath(空白))
    expect(new Set([a.title, b.title, c.title]).size).toBe(3)
    expect(c.title).toBe('same (2)')
  })

  it('★ 并发登记两个同名根：标题冲突自动重试，两个都落表', async () => {
    const home = await tempHome()
    const 甲 = join(home, 'one', 'same')
    const 乙 = join(home, 'two', 'same')
    await mkdir(甲, { recursive: true })
    await mkdir(乙, { recursive: true })
    const 文件 = globalWorkspaceRegistryFile(join(home, '.config', 'daluo'))
    const [a, b] = await Promise.all([
      createWorkspaceWithUniqueTitle(文件, await realpath(甲)),
      createWorkspaceWithUniqueTitle(文件, await realpath(乙)),
    ])
    expect(a.created).toBe(true)
    expect(b.created).toBe(true)
    const log = await WorkspaceLog.restore(文件)
    expect(log.state.workspaces).toHaveLength(2)
    expect(new Set(log.state.workspaces.map((w) => w.title)).size).toBe(2)
  })

  it('★ 注册表已有同名条目：自动登记旧根与切新根都不得 500', async () => {
    const home = await tempHome()
    const 已有 = join(home, 'zero', 'same')
    const 甲 = join(home, 'one', 'same')
    const 乙 = join(home, 'two', 'same')
    await mkdir(已有, { recursive: true })
    await mkdir(甲, { recursive: true })
    await mkdir(乙, { recursive: true })
    const 已有真 = await realpath(已有)
    const 甲真 = await realpath(甲)
    const 乙真 = await realpath(乙)
    const 注册表 = await WorkspaceLog.restore(globalWorkspaceRegistryFile(join(home, '.config', 'daluo')))
    await 注册表.create({ root: 已有真, title: 'same' })

    const h = await startServer(甲真)
    try {
      const 切 = await post(h, '/workspace', { path: 乙真 })
      expect(切.status, `已有同名登记时切换不该 500：${JSON.stringify(切.body)}`).toBe(200)
      const 表 = await 登记表(h)
      expect(表.map((w) => w.root).sort()).toEqual([已有真, 甲真, 乙真].sort())
      expect(new Set(表.map((w) => w.title)).size).toBe(3)
    } finally {
      await h.close()
    }
  })
})

describe('并发注销（GitHub #146）', () => {
  it('★ 同一工作区两条并发 unregister：一个 200、一个 404，不许 500', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      expect((await post(h, '/workspace', { path: a })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      const [甲, 乙] = await Promise.all([
        post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId }),
        post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId }),
      ])
      const 状态 = [甲.status, 乙.status].sort((x, y) => x - y)
      expect(状态, `并发注销只许一个成功、另一个稳定 404：${JSON.stringify([甲, 乙])}`).toEqual([200, 404])
      const 失败 = [甲, 乙].find((r) => r.status === 404)!
      expect(失败.body['code']).toBe('not-found')
      expect((await 登记表(h)).some((w) => w.workspaceId === b项.workspaceId), '注销后的条目不再活跃').toBe(false)
    } finally {
      await h.close()
    }
  })
})

describe('并发工作区写（GitHub #146 复审）', () => {
  it('★ 当前工作区注销 ⇒ 409 busy（不是 500）', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      const res = await post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId })
      expect(res.status).toBe(409)
      expect(res.body['code']).toBe('busy')
      expect((await get(h, '/workspace')).body['registered'], '当前根仍登记').toBe(true)
    } finally {
      await h.close()
    }
  })

  it('★ 并发 select + unregister：不许把当前根注销掉', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      for (let 轮 = 0; 轮 < 5; 轮++) {
        expect((await post(h, '/workspace', { path: b })).status).toBe(200)
        expect((await post(h, '/workspace', { path: a })).status).toBe(200)
        const b项 = (await 登记表(h)).find((w) => w.root === b)!
        const [注销, 选择] = await Promise.all([
          post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId }),
          post(h, '/workspace/select', { workspaceId: b项.workspaceId }),
        ])
        expect([注销.status, 选择.status], `第 ${String(轮)} 轮不许 500`).not.toContain(500)
        expect((await get(h, '/workspace')).body['registered'], `第 ${String(轮)} 轮当前根仍在登记表`).toBe(true)
      }
    } finally {
      await h.close()
    }
  })

  it('★ 并发 rename + unregister 同一 id：要么都成功，要么 rename 404；不许 500', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      for (let 轮 = 0; 轮 < 5; 轮++) {
        expect((await post(h, '/workspace', { path: b })).status).toBe(200)
        expect((await post(h, '/workspace', { path: a })).status).toBe(200)
        const b项 = (await 登记表(h)).find((w) => w.root === b)!
        const [改名, 注销] = await Promise.all([
          post(h, '/workspaces/rename', { workspaceId: b项.workspaceId, title: `乙-${String(轮)}` }),
          post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId }),
        ])
        expect([改名.status, 注销.status], `第 ${String(轮)} 轮不许 500：${JSON.stringify([改名, 注销])}`).not.toContain(500)
        expect(注销.status).toBe(200)
        if (改名.status === 404) expect(改名.body['code']).toBe('not-found')
        else expect(改名.status).toBe(200)
        expect((await 登记表(h)).some((w) => w.workspaceId === b项.workspaceId), '最终已注销').toBe(false)
      }
    } finally {
      await h.close()
    }
  })

  it('★ 自动登记与 rename 并发：重名只能 409，不许被插成 500', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      expect((await post(h, '/workspace', { path: a })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      const 配置目录 = join(home, '.config', 'daluo')
      for (let 轮 = 0; 轮 < 5; 轮++) {
        const x = join(home, `x${String(轮)}`)
        await mkdir(x)
        const 真 = await realpath(x)
        const [改名] = await Promise.all([
          post(h, '/workspaces/rename', { workspaceId: b项.workspaceId, title: `x${String(轮)}` }),
          ensureActiveRootRegistered(真, 配置目录),
        ])
        expect([200, 409], `第 ${String(轮)} 轮只许成功或明确重名：${JSON.stringify(改名)}`).toContain(改名.status)
        if (改名.status === 409) expect(改名.body['code']).toBe('conflict')
      }
    } finally {
      await h.close()
    }
  })

  it('★ #129 两个已登记工作区并发 rename 同名：一个 200、一个 409 conflict，不许 500', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      expect((await post(h, '/workspace', { path: a })).status).toBe(200)
      for (let 轮 = 0; 轮 < 5; 轮++) {
        const 表 = await 登记表(h)
        const a项 = 表.find((w) => w.root === a)!
        const b项 = 表.find((w) => w.root === b)!
        expect((await post(h, '/workspaces/rename', { workspaceId: a项.workspaceId, title: `甲-${String(轮)}` })).status).toBe(200)
        expect((await post(h, '/workspaces/rename', { workspaceId: b项.workspaceId, title: `乙-${String(轮)}` })).status).toBe(200)

        const 同名 = `same-${String(轮)}`
        const [甲改, 乙改] = await Promise.all([
          post(h, '/workspaces/rename', { workspaceId: a项.workspaceId, title: 同名 }),
          post(h, '/workspaces/rename', { workspaceId: b项.workspaceId, title: 同名 }),
        ])
        const 状态 = [甲改.status, 乙改.status].sort((x, y) => x - y)
        expect(状态, `第 ${String(轮)} 轮只许一个成功、一个冲突：${JSON.stringify([甲改, 乙改])}`).toEqual([200, 409])
        const 失败 = [甲改, 乙改].find((r) => r.status === 409)!
        expect(失败.body['code'], '冲突码要说 conflict，不是 internal').toBe('conflict')

        const 终 = await 登记表(h)
        expect(终.filter((w) => w.title === 同名), '注册表只能有一项占这个名字').toHaveLength(1)
        const 失败id = 失败 === 甲改 ? a项.workspaceId : b项.workspaceId
        const 失败项 = 终.find((w) => w.workspaceId === 失败id)!
        expect(失败项.title, '失败方保持原名称').not.toBe(同名)
      }
    } finally {
      await h.close()
    }
  })

  it('★ 注册表写锁被占用：unregister 回 409 busy，不是 404/500', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      expect((await post(h, '/workspace', { path: a })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      const file = globalWorkspaceRegistryFile(join(home, '.config', 'daluo'))
      const 持有 = withFileLock(file, async () => { await new Promise((r) => setTimeout(r, 5_600)) })
      await new Promise((r) => setTimeout(r, 100))
      const res = await post(h, '/workspaces/unregister', { workspaceId: b项.workspaceId })
      await 持有
      expect(res.status, `锁占用应明说 busy：${JSON.stringify(res.body)}`).toBe(409)
      expect(res.body['code']).toBe('busy')
      expect((await 登记表(h)).some((w) => w.workspaceId === b项.workspaceId), '失败不许注销').toBe(true)
    } finally {
      await h.close()
    }
  }, 15_000)
})

describe('工作区实体面：改名（`POST /workspaces/rename`）', () => {
  it('★ 改得动：标题落进注册表（读回真相，不只看回执）', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      const b项 = (await 登记表(h)).find((w) => w.root === b)!
      const 改 = await post(h, '/workspaces/rename', { workspaceId: b项.workspaceId, title: '乙项目' })
      expect(改.status).toBe(200)
      expect(改.body['name']).toBe('乙项目')
      // 真相在注册表里（`log.rename` 真落了 `workspace/renamed` 事件）
      expect((await 登记表(h)).find((w) => w.workspaceId === b项.workspaceId)?.title).toBe('乙项目')
      // 列表也跟着变（菜单读的是这个端点）
      const 项 = (await get(h, '/workspaces')).body['workspaces'] as { root: string; name: string }[]
      expect(项.find((w) => w.root === b)?.name).toBe('乙项目')
      expect((await get(h, '/workspace')).body['name'], '改名后头部也读注册表标题').toBe('乙项目')
      const 按id = await post(h, '/workspace/select', { workspaceId: b项.workspaceId })
      expect(按id.status).toBe(200)
      expect(按id.body['name'], '按 id 切根回执与注册表一致').toBe('乙项目')
    } finally {
      await h.close()
    }
  })

  it('★ 重名 ⇒ 409（不是 500「保存失败」），且注册表一个字不动', async () => {
    const home = await tempHome()
    const { a, b } = await 铺项目(home)
    const h = await startServer(a)
    try {
      expect((await post(h, '/workspace', { path: b })).status).toBe(200)
      await get(h, '/workspaces') // 触发活动根登记（懒登记：只有这条端点会 ensure）
      const 前 = await 登记表(h)
      const a项 = 前.find((w) => w.root === a)!
      const 改 = await post(h, '/workspaces/rename', { workspaceId: a项.workspaceId, title: 'proj-b' })
      expect(改.status, '重名是冲突，不是内部错误').toBe(409)
      expect(改.body['code']).toBe('conflict')
      expect(改.body['error'], '要说清被谁占了').toContain(b)
      expect(await 登记表(h), '失败不许留半截状态').toEqual(前)
    } finally {
      await h.close()
    }
  })

  it('★ 不存在的 id ⇒ 404；空名 / 缺字段 ⇒ 400', async () => {
    const home = await tempHome()
    const { a } = await 铺项目(home)
    const h = await startServer(a)
    try {
      await get(h, '/workspaces') // 触发活动根登记（懒登记：只有这条端点会 ensure）
      expect((await post(h, '/workspaces/rename', { workspaceId: 'ws-nope', title: 'x' })).status).toBe(404)
      const a项 = (await 登记表(h))[0]!
      expect((await post(h, '/workspaces/rename', { workspaceId: a项.workspaceId, title: '   ' })).status, '空名').toBe(400)
      expect((await post(h, '/workspaces/rename', { workspaceId: a项.workspaceId })).status, '缺 title').toBe(400)
      expect((await post(h, '/workspaces/rename', { title: 'x' })).status, '缺 workspaceId').toBe(400)
      expect((await 登记表(h))[0]!.title, '三次失败都没改名').toBe(a项.title)
    } finally {
      await h.close()
    }
  })

  it('★ 改成自己的名字是幂等的（409 那条不许误伤自己）', async () => {
    const home = await tempHome()
    const { a } = await 铺项目(home)
    const h = await startServer(a)
    try {
      await get(h, '/workspaces') // 触发活动根登记（懒登记：只有这条端点会 ensure）
      const a项 = (await 登记表(h))[0]!
      const 改 = await post(h, '/workspaces/rename', { workspaceId: a项.workspaceId, title: a项.title })
      expect(改.status).toBe(200)
      expect((await 登记表(h))[0]!.title).toBe(a项.title)
    } finally {
      await h.close()
    }
  })
})
