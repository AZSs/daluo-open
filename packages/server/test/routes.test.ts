import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createRouteTable, matchPath, pathSegments, type RouteDef } from '../src/routes.ts'
import { createDaluoFetch } from '../src/server.ts'
import { 载体实现源 } from './carrier-source.ts'

/**
 * 路由表（spec/web-routing.md 的 R1/R6）：**匹配与参数解析是纯函数**，所以判据直接拿真输入跑。
 *
 * 这一层的存在理由是「加一个端点必改核心文件」——58 个端点的硬编码 `if` 链正在被它替掉
 * （外部产品需求清单 R1）。判据钉三件：①路径参数解析；②**优先级**（注册表最容易错的地方：
 * `/records/new` 不能被 `/records/:id` 抢走）；③方法语义。
 */

function defs(...items: Partial<RouteDef>[]): RouteDef[] {
  return items.map((d, i) => ({
    method: d.method ?? 'GET',
    path: d.path ?? `/p${i}`,
    auth: d.auth ?? 'cookie',
    run: d.run ?? (() => new Response('ok')),
  }))
}

/**
 * **内建路由表的真身**（`createDaluoFetch` 装完之后的 `handle.routes`）。
 *
 * 为什么要有它：`routes.test.ts` 原来数的是 `server.ts` 源码里 `^ {6}path: '` 的字面量，
 * 那个口径只在「所有路由都写在这一个文件里」时成立——2026-11-11 拆出 `terminal-routes.ts`，
 * 搬走的 9 条当场从闸的视野里消失（**真删掉也不会红**），而每拆一刀还得手改一次数字。
 * 读运行时表就把受检面与「代码放在哪个文件」解耦了。
 *
 * `cwd` / `configHome` 都给临时目录：装配时会读工作区与设置，不隔离就是在读**跑测试这台机器**上的
 * 真实用户配置（`spec` 之外还有这层现实风险）。
 */
async function 内建路由表(): Promise<{ routes: readonly RouteDef[]; close: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-routes-'))
  const handle = createDaluoFetch({
    llm: new LlmClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'test', model: 'test' }),
    cwd: dir,
    configHome: join(dir, 'cfg'),
    guardian: false,
  })
  return {
    routes: handle.routes,
    close: async () => {
      try {
        await handle.close()
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  }
}

describe('matchPath：路径模式解析', () => {
  it('★ 字面段 + `:param` 段；多个参数各自捕获', () => {
    expect(matchPath('/records', '/records')).toEqual({})
    expect(matchPath('/records/:id', '/records/42')).toEqual({ id: '42' })
    expect(matchPath('/records/:id/categories/:cid', '/records/42/categories/7')).toEqual({ id: '42', cid: '7' })
    // 百分号编码要解开（浏览器会把中文/斜杠编码后再发）
    expect(matchPath('/records/:id', '/records/a%20b')).toEqual({ id: 'a b' })
    expect(matchPath('/records/:id', '/records/' + encodeURIComponent('中文'))).toEqual({ id: '中文' })
  })

  it('★ 不匹配的形状一律回 null（不"近似匹配"）', () => {
    expect(matchPath('/records/:id', '/records')).toBeNull()          // 段数不同
    expect(matchPath('/records/:id', '/records/42/extra')).toBeNull() // 段数不同
    expect(matchPath('/records/:id', '/other/42')).toBeNull()         // 字面段不同
    expect(matchPath('/records/:id', '/records/')).toBeNull()         // **不做尾斜杠宽容**
    expect(matchPath('/records/:id', '/records//x')).toBeNull()       // 段数不同（空段）
    expect(matchPath('/records/:', '/records/42')).toBeNull()         // 光一个 `:` 是写错了，不猜
    expect(matchPath('/records/:id', '/records/%ZZ')).toBeNull()      // 坏百分号编码
  })

  it('★ `pathSegments`：忽略首尾斜杠，`/` 是空数组', () => {
    expect(pathSegments('/')).toEqual([])
    expect(pathSegments('/a/b/')).toEqual(['a', 'b'])
    expect(pathSegments('')).toEqual([])
  })
})

describe('createRouteTable：优先级与方法语义', () => {
  it('★ **静态段优先于参数段**（注册表最容易出的错：`/records/new` 被 `/records/:id` 抢走）', () => {
    const t = createRouteTable(defs(
      { path: '/records/:id' },
      { path: '/records/new' },
    ))
    const 命中 = t.match('GET', '/records/new')
    expect(命中!.route.path, '静态那条赢').toBe('/records/new')
    expect(命中!.params).toEqual({})
    expect(t.match('GET', '/records/42')!.route.path).toBe('/records/:id')
    expect(t.match('GET', '/records/42')!.params).toEqual({ id: '42' })
  })

  it('★ 段数多的优先（同参数个数时）——`/a/:x/c` 比 `/a/:x` 更具体', () => {
    const t = createRouteTable(defs({ path: '/a/:x' }, { path: '/a/:x/c' }))
    expect(t.match('GET', '/a/1/c')!.route.path).toBe('/a/:x/c')
    expect(t.match('GET', '/a/1')!.route.path).toBe('/a/:x')
  })

  it('★ 方法：精确匹配；`ANY` 兜底**排在精确之后**；没有 `ANY` 时不匹配别的动作者', () => {
    const t = createRouteTable(defs({ method: 'ANY', path: '/auth' }, { method: 'POST', path: '/auth' }))
    expect(t.match('POST', '/auth')!.route.method, '精确的先').toBe('POST')
    expect(t.match('GET', '/auth')!.route.method, 'ANY 兜底').toBe('ANY')
    expect(t.match('GET', '/nope')).toBeNull()
    const 仅GET = createRouteTable(defs({ method: 'GET', path: '/x' }))
    expect(仅GET.match('POST', '/x')).toBeNull()
  })

  it('★ 空表 / 不认识的路径 ⇒ null（派发侧据此回 404，而不是"近似命中"）', () => {
    expect(createRouteTable([]).match('GET', '/')).toBeNull()
    expect(createRouteTable(defs({ path: '/x' })).match('GET', '/y')).toBeNull()
    expect(createRouteTable(defs({ path: '/x' })).match('GET', '/')).toBeNull()
  })

  it('★ `list()` 回的是**排序后**的表（诊断/自审要看真实匹配顺序）', () => {
    const t = createRouteTable(defs({ path: '/r/:id' }, { path: '/r/new' }, { path: '/r/:a/:b' }))
    expect(t.list().map((r) => r.path)).toEqual(['/r/new', '/r/:id', '/r/:a/:b'])
  })
})

/**
 * R1/R6 的**接线**部分：端点表真的接在派发上，且「迁完即删」不留双路。
 * 这一组判据是迁移期的**进度闸**——每迁一组，`url.pathname ===` 的计数就少一截，直到归零。
 */
describe('端点表接线（迁移进度闸）', () => {
  it('★ 免认证两条（`/health`、`/auth`）在表里**只有一条路**，且声明为 `public`', async () => {
    // 受检面 = 载体 + 拆分出去的实现模块（纯搬运不该让判据变红，见 `carrier-source.ts` 头注）
    const src = 载体实现源()
    // R2 起：端点定义与建表分开了（`端点定义: RouteDef[]` + `createRouteTable(uiEnabled ? … : 过滤后)`）
    // ——因为 `ui: false` 要把内建 UI 那两条**摘掉**再建表。锚点跟着改，但钉的还是同一件事：
    // 表由 `createRouteTable` 建、派发走 `endpointRoutes.match`。
    expect(src, '端点定义数组在').toContain('const 端点定义: RouteDef[] = [')
    expect(src, '端点表真的建了').toContain('const endpointRoutes = createRouteTable(')
    // 派发按表走：表在载体、派发在 `server-handle.ts`（第 21 刀），两种形态都算
    expect(src, '派发按表走').toMatch(/const 命中 = (?:endpointRoutes|deps\.routes)\.match\(method, url\.pathname\)/)
    // 表里各出现**恰好一次**（不在表里 = 迁漏了；两次 = 留了双路）——
    // 这条原本写的是「老 if 已删」，链归零后那写法**恒真**（假绿），改成钉声明本身才还能红。
    for (const p of ['/health', '/auth']) {
      expect(src.split(`path: '${p}',`).length - 1, `${p} 在表里恰好一次`).toBe(1)
    }
    // **CRLF**：`src` 里行尾是 `\r\n`，用字面量 `'\n      auth'` 比会恒不中（我第一版就这么栽的）
    expect(src, '`/health` 免认证').toMatch(/path: '\/health',\r?\n {6}auth: 'public',/)
    expect(src, '`/auth` 免认证').toMatch(/path: '\/auth',\r?\n {6}auth: 'public',/)
    // 「不留兼容层」的机检（链归零后仍对「将来把端点 if 加回来」有效）
    expect(src, '顶层派发里没有端点 if').not.toMatch(/^ {6}if \(.*url\.pathname ===/m)
  })

  it('★ `public` 档**恰好三条**（/health、/ready、/auth）：多一条就是多一条免认证端点', async () => {
    const { routes, close } = await 内建路由表()
    try {
      const public数 = routes.filter((r) => r.auth === 'public').length
      expect(public数, '`public` = 免认证：冒出第四条就是一条裸奔端点，少一条则免认证面缩了（/ready 是 2026-12-02 新增的第三条，spec/web-readiness.md）').toBe(3)
      // **围栏例外恰好一条**（2026-12-02 下游审查 issue #2，`postmortem/0017`）：`fence: 'liveness'` =
      // 对外模式下不判 Host 允许集。多一条就是多一条「任意 Host 可达」的端点，少一条则 kubelet 探活又 403。
      const 豁免 = routes.filter((r) => r.fence !== undefined)
      expect(豁免.map((r) => `${r.method} ${r.path}`), '`fence` 只有存活与就绪两条探针').toEqual(['GET /health', 'GET /ready'])
      expect(豁免.every((r) => r.auth === 'public'), '豁免只许挂在免认证路由上').toBe(true)
    } finally {
      await close()
    }
  })

  it('★ `fence: \'liveness\'` 只许声明在 `public` 路由上——要凭证的路由豁免 Host 判据等于把闸门拆一半（建表时抛）', () => {
    // 合法形态（存活探针）不抛
    expect(() => createRouteTable(defs({ auth: 'public', fence: 'liveness' }))).not.toThrow()
    // `defs()` 会重摆字段（只认 method/path/auth/run），`fence` 得直接构造才到得了建表那一步
    const 带 = (auth: RouteDef['auth']): RouteDef => ({ method: 'GET', path: '/x', auth, fence: 'liveness', run: () => new Response('ok') })
    expect(() => createRouteTable([带('public')])).not.toThrow()
    for (const auth of ['cookie', 'bearer', 'any'] as const) {
      expect(() => createRouteTable([带(auth)]), `${auth} + fence`).toThrow(/fence/)
    }
  })

  it('★ 迁移**收口**：`server.ts` 里顶层派发分支归零、内建路由条数与实测值对上', async () => {
    const src = 载体实现源()
    // **只数顶层派发分支**（6 空格缩进的 `if (… url.pathname === …)`）——裸计数会把注释里讲到
    // 这个模式的句子也算进去（第一版就这么错的：基线 61 其实是含注释的裸计数）。
    const 剩 = src.split('\n').filter((l) => /^ {6}if \(.*url\.pathname ===/.test(l)).length
    expect(剩, '**归零**：R1 收口——加端点必须加到 endpointRoutes，不许把 if 加回来').toBe(0)
    /**
     * 反方向：内建路由的**条数**。
     *
     * **2026-11-11 换口径**（拆 `server.ts` 时更正）：原来数的是源码里 `^ {6}path: '` 的字面量，
     * 那个口径只在「所有路由都写在这一个文件里」时成立 —— 拆出 `terminal-routes.ts` 之后，
     * 搬走的 9 条从闸的视野里**消失**（真删掉也不会红，那正是这条闸要防的「漏一条 → 静默 404」），
     * 而每搬一次都得手改一次数字。改成读 `handle.routes` 之后，受检面与**代码放在哪个文件**解耦：
     * 内建路由不论住在哪个模块，少一条都红。
     *
     * 90 = 75（原 `server.ts` 内联）+ 15（早已拆出去的模块：goal 2 / plugin-management 2 /
     * plugin-page 2 / team-panel 8 / web 1）。加端点要在这里**带着理由**加数字；
     * 拆文件（纯搬运）**不该**动它。
     *
     * **2026-11 +2**：工作区实体面第 1 刀 —— `POST /workspace/select`（按 id 切根）与
     * `POST /workspaces/rename`（改显示名）。加的是宿主能力，退役端点无。
     *
     * **2026-11-20 +1**：`GET /plugin-client/manifest`（客户端插件运行时，`spec/plugin-client.md`）。
     * **2026-11-20 +2**：`GET /git/branches` + `POST /git/branch`（分支选择器，`spec/web-git.md`）。
     * **2026-11-20 +1**：`POST /shell`（网页 `!` 本机命令，`spec/web-shell.md`）。
     */
    const { routes, close } = await 内建路由表()
    try {
      // **103 = 96 + 2 + 4 + 1**：
      //   + 2 `D-17` 读位（`GET/POST /read-position` —— 会话读位存服务端，跨载体跟着走）
      //   + 4 `D-16` 提醒（`GET/POST/DELETE /reminders` + `POST /reminders/ack` —— 到点只提醒、不自动跑）
      //   + 1 `D-27` 建空会话（`POST /sessions` —— /chat 阻塞到整轮结束才给 logFile，
      //       有了它前端先建会话、立刻开标签，新会话的流式增量才接得上）
      expect(routes.length, '内建路由条数：加端点写明新增能力，删端点写明退役理由；拆文件不动它').toBe(108) // 2026-12-02：+2 = GET /skills（技能清单，spec/builtin-skills.md）+ GET /ready（就绪探针，spec/web-readiness.md）
    } finally {
      await close()
    }
    // 派发只有一条路：表命中就 run，表没命中就 404；**不再有"尚未迁移"那段链**
    expect(src, '派发按表走').toMatch(/const 命中 = (?:endpointRoutes|deps\.routes)\.match\(method, url\.pathname\)/)
    expect(src, '那段过渡链已删').not.toContain('其余端点**尚未迁移**')
    expect(src, '表未命中 ⇒ 404 带 code').toContain("code: 'not-found' })")
  })
})
