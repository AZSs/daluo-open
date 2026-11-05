import { describe, expect, it } from 'vitest'

import { createRouteTable, matchPath, pathSegments, type RouteDef } from '../src/routes.ts'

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
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
    // R2 起：端点定义与建表分开了（`端点定义: RouteDef[]` + `createRouteTable(uiEnabled ? … : 过滤后)`）
    // ——因为 `ui: false` 要把内建 UI 那两条**摘掉**再建表。锚点跟着改，但钉的还是同一件事：
    // 表由 `createRouteTable` 建、派发走 `endpointRoutes.match`。
    expect(src, '端点定义数组在').toContain('const 端点定义: RouteDef[] = [')
    expect(src, '端点表真的建了').toContain('const endpointRoutes = createRouteTable(')
    expect(src, '派发按表走').toContain('const 命中 = endpointRoutes.match(method, url.pathname)')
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

  it('★ `public` 档**恰好两条**：多一条就是多一条免认证端点（上面只证了那两条是 public，不证「没有第三条」）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
    const 起点 = src.indexOf('const 端点定义: RouteDef[] = [')
    expect(起点, '端点定义数组必须找得到（找不到是锚点过期，不是「没有 public」）').toBeGreaterThan(-1)
    const 表 = src.slice(起点)
    const public数 = (表.match(/auth: 'public'/g) ?? []).length
    expect(public数, '`public` = 免认证：冒出第三条就是一条裸奔端点，少一条则免认证面缩了').toBe(2)
  })

  it('★ 迁移**收口**：`server.ts` 里顶层派发分支归零、表项数与迁移前分支数对上', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
    // **只数顶层派发分支**（6 空格缩进的 `if (… url.pathname === …)`）——裸计数会把注释里讲到
    // 这个模式的句子也算进去（第一版就这么错的：基线 61 其实是含注释的裸计数）。
    const 剩 = src.split('\n').filter((l) => /^ {6}if \(.*url\.pathname ===/.test(l)).length
    expect(剩, '**归零**：R1 收口——加端点必须加到 endpointRoutes，不许把 if 加回来').toBe(0)
    // 反方向：表项数要与迁移前**实测**的分支数对上（58 条分支 → 58 条表项；展开多路径与合并 /sessions 恰好抵消）
    const { createDaluoServer: _未用 } = await import('../src/server.ts').catch(() => ({ createDaluoServer: undefined }))
    void _未用
    const 表项 = (src.match(/^ {6}path: '/gm) ?? []).length
    // 60 = A 组 2 + 迁移 58；**R10 又加了 3 条**（`/runs`、`/runs/:id`、`/runs/:id/cancel`）⇒ 63；
    // **R25 的 `/sessions/labels`** ⇒ 64；**S-02 又加了 2 条**（`GET /grants` 枚举本会话授予、
    // `POST /grants/revoke` 撤销）⇒ 66；**`G7-20` 的 `GET /tokens`**（token 计量快照，与 `/trajectory`
    // 同族的读侧派生端点）⇒ 67；**`G2-40` 的 `GET /watch`**（工作区变更订阅的 SSE，与 `/live`
    // `/terminal/events` 同族）⇒ 68；**`G2-44` 的 `POST /command/stop`**（单独停某一条命令，
    // 与 `/interrupt` 分工：那条停整个回合）⇒ 69；**P6 删除旧页的 `GET /ui.js`** ⇒ 68；
    // **模块 10 的 `GET /file/raw`**（图片/字节读面，P1 图片预览）⇒ 69。
    // 这个数只许**带着理由**改（加端点写明新增能力；删端点写明退役理由）：
    // 它防的是"漏迁一条 → 静默 404"，不是"不许动端点"。
    expect(表项, '表项 73 条 = 迁移 60 + R10 的 3 条 + R25 的 /sessions/labels + S-02 的 /grants 两条 + G7-20 的 /tokens + G2-40 的 /watch + G2-44 的 /command/stop + 模块 5 的 /thread − P6 删除的 /ui.js + 模块 10 的 /file/raw + 模块 12 的 /turn-changes、/turn-undo + 人格 GET/POST /personas 一条').toBe(73)
    // 派发只有一条路：表命中就 run，表没命中就 404；**不再有"尚未迁移"那段链**
    expect(src, '派发按表走').toContain('const 命中 = endpointRoutes.match(method, url.pathname)')
    expect(src, '那段过渡链已删').not.toContain('其余端点**尚未迁移**')
    expect(src, '表未命中 ⇒ 404 带 code').toContain("code: 'not-found' })")
  })
})
