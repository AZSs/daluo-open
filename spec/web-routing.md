# 声明式路由表（R1）+ 路由级 auth（R6）

> 来源：外部产品需求清单 `D:\DesktopProjects\python\analyse-codegen-bug\docs\daluo-base-requirements.md`
> 的 **R1**（模块化路由 + 路径参数 + 路由级守卫）与 **R6**（认证通道可插拔）。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「产品暂无人使用，可进行破坏性变更，
> 但**需要文档记录**」——本文就是那份记录。

## Problem Statement

`server.ts` 里 **58 个顶层端点分支**是一串硬编码 `if`：

```ts
if (method === 'GET' && url.pathname === '/health') return json(200, { ok: true })
if (url.pathname === '/auth' && (method === 'POST' || method === 'GET')) { … }
if (method === 'POST' && url.pathname === '/chat') { … }
```

实测计数（2026-09-19）：`if (method === ` **60** 处、`url.pathname === ` **61** 处、文件 **2802** 行。三条后果：

1. **加一个端点必改核心文件**——外部产品要 85 个端点（含 `/records/:id/categories/:cid` 这类**路径参数**），
   而这套写法**精确匹配、表达不出参数**。
2. **无注册接缝**：`DaluoServerOptions` 没有额外路由钩子，产品侧只能自己写 fetch wrapper 包在 daluo 前面
   ⇒ 多一层基座之外的私有路由层，且 CLI/TUI/MCP 三个 carrier 要各接一次。
3. **它违反基座自己的原则**：`CLAUDE.md:54`「分支必须是 Step 不是 if」（红线原话只点了 loop 内的
   overflow/compaction/fork/textLoop，但原则更宽）。所以这不是"外部新提的诉求"，是**基座自身的架构债**。

**R6 的后果更硬**：cookie 闸门是**全局**的（除 `/health`、`/auth` 外一律要有效 cookie）。产品的 OIDC
**回调**必须未登录可访问，否则登录永远开始不了；且闸门只认它自己签的 cookie，**不认 `Authorization: Bearer`**。

## Solution

新增 `packages/server/src/routes.ts`（**纯函数层**，不碰 IO、不碰闭包）：

```ts
createRouteTable(defs).match(method, pathname) → { route, params } | null
matchPath('/records/:id/categories/:cid', '/records/42/categories/7') → { id: '42', cid: '7' }
```

- **路径参数**：字面段 + `:param` 段；**不做任何"近似匹配"**——段数不同、字面段不同、**内部空段**
  （`/records//x`）、尾斜杠（`/records/`）、坏百分号编码、光一个 `:` 的写法，一律回 `null`。
  宽容会掩盖拼错的调用（拿 200 而不是 404），本仓对这类近似一贯不做。
- **优先级在表内定死**（不是登记顺序）：**参数段少的优先 → 段数多的优先 → 方法精确优先于 `ANY`**。
  这条是注册表最容易错的地方：`/records/new` **不能**被 `/records/:id` 抢走。
- **路由级 auth**（R6）：`public | cookie | bearer | any` 四档声明在每条路由上，闸门从"全局"落到"按路由"。
- **路由级的两条传输层声明**（定义在 `RouteDef` 上，与四档并列）：`fence`（围栏例外：`/health` 的 `'liveness'` 与 `/ready` 的 `'readiness'`，
  见 `spec/web-transport.md` §2 与 `spec/web-readiness.md`）与 `plane`（只在界面面可达，目前只有 `/auth` 的 `'ui'`，见 `spec/web-transport-api-plane.md`）。
  两者都是「只读声明」——派发层不写路径 if，哪条路由例外能读表数出来。
  默认实现仍用基座既有的本机 launch token（cookie 与 Bearer 两枚都认它），产品侧接自己的 verifier 是后续片。

## 破坏性变更（逐条）

实施时**不留兼容层**（用户口径）——同一端点只走**一条**路：

1. `createDaluoFetch` 内部的 if 链**整条删除**，改为 `createRouteTable(...)` + 一次 `match` 派发。
   **不存在**「老 if 链与新注册表并行」的过渡态。
2. 派发语义的三处**有意收紧**（原先靠 if 顺序/宽松比较实现，现在由表定）：
   - 未命中 ⇒ 统一 `404`（此前落在链尾的兜底 404 上，行为等价但**来源**从"没被任何 if 接住"变成"表里没有"）。
   - 方法不匹配 ⇒ `404`（**此前**部分端点先判 `method` 再判 `pathname`，方法不对会落到"没有这个端点"；
     现在同样回 404——**不再有 405**，因为表是「(方法, 路径) 二元组」的注册表，写不出"路径对方法错"这个中间态）。
     **这条要如实记**：若将来需要 405，得在 `RouteDef` 上加"同路径方法集合"的概念，而不是恢复 if。
   - 尾斜杠与空段不再宽容（见上）。
3. `DaluoServerOptions` 增 `routes?: readonly RouteDef[]` 注入位；`DaluoFetchHandle` 增 `routes` 只读视图
   （诊断/自审要看真实匹配顺序）。
   **更正（2026-09-19，S1 片）**：本片当时**只把这条写进了 spec，没实现**——于是 R1 的核心承诺
   （「加一个端点不必改核心文件」）一度是**空头**：基座内部那 58 条分支确实声明式了，但装配方
   **一个端点也加不进去**，仍然得自己写 fetch wrapper。S1 落 R5/R6 时因为要验 `roles` 档才发现
   （判据需要一个"产品自己的端点"）。现已实现：注入的路由**排在内建之前**（同具体度时先登记先赢，
   `sort` 稳定）⇒ **可以显式覆盖内建那条**（产品的 `/provider` 不该被基座的接住）；
   `handle.routes` 给出真实匹配顺序，覆盖是**可见的**。判据 5 条 + 变异 4 处（丢注入 / 顺序颠倒 /
   自审视图回空 / principal 不递下去）都真红。
4. 端点的**处理器体**逐字保留（含它们依赖的闭包变量）：迁移是「把 `if (…) { 体 }` 换成
   `route(方法, 路径, auth, (req, ctx) => { 体 })`」，**不改体**——改体是另一件事，混在一起没法审。

## 进度：**迁移完成**（2026-09-19）

| 组 | 状态 |
|---|---|
| 派发主干 | **已落**（信任围栏 → 表 match → 按路由 auth → run → 表未命中才 404） |
| A–G **全部 58 条分支** | **已迁完**；`server.ts` 里顶层派发 `if` **归零**（闸钉住 `=== 0`） |

**表项 60 条** = A 组 2 + 迁移 58（`routes.test.ts` 的收口闸：分支归零 + 表项数对上——数错就是漏迁/多迁）。

### 迁移里发现并修的四条（都值得记）

1. **授权必须排在「路径存不存在」之前**：第一版先查表再验授权 ⇒ 未知路径直接 404，而既然**未带凭证的探测者**
   能从 401/404 之差看出哪些路径存在，就泄漏了路由表。改为「public 直放 → 其余（**含表里没有的路径**）
   先验凭证，不过就 401 → 验过了再看表，命中即跑、否则 404」。既有判据早就写着这条
   （`server.test.ts`「未授权优先于 404（不泄漏有哪些路径）」），是它把我拦下的。
2. **`readJsonObject` 要从 `handle` 提到外层**：它原先是 `handle` 的局部量，端点体搬进表（外层作用域）后取不到。
   它只依赖 `req`，提上来零副作用。
3. **Bearer 通道要顺手补上**：迁移时我把 58 条都标成 `cookie`，于是 `Authorization: Bearer` 对这些端点无效
   ——而 R6 的原话是「API 调用走 `Authorization: Bearer`；**同时兼容** cookie 会话」。改成 `any`，两条通道都通
   （活体：Bearer 200 / 错 Bearer 401 / cookie 200）。
4. **表里没有的路径也要认两条通道（活体验收才发现的）**：miss 分支我一开始写的是「按 cookie 要求」
   （照搬迁移前那条全局闸门的口径），于是**拿有效 Bearer 的 API 调用方查错路径会收到 401**
   ——正文还写着"去换 cookie"，把「路径不存在」报成「没授权」；而 cookie 调用方拿到的是 404，
   **同一件事两条通道给了两个答案**。改成 miss 也走 `any`。反泄漏**不受影响**：它要求的只是
   「**没有**有效凭证 ⇒ 401」，无凭证/错 Bearer 的未知路径仍是 401。
   活体复验（8 条）：无凭证未知路径 401 / 错 Bearer 未知路径 401 / **对 Bearer 未知路径 404** /
   `/health` 免认证 200 / Bearer 的 `/sessions`、`/models` 200 / cookie 未知路径 404 / cookie 的 `/sessions` 200。
   判据两条 + **变异验证**（都真红）：「退回只认 cookie」⇒ 红；「miss 干脆不验凭证」⇒ 红（反泄漏那条红）。

### 活体（真服务，带 cookie 扫一遍）

19 个端点全 `200`（`/running` 回 400 是它自己要 `session` 参数，非 404）；授权语义 5 条：未知路径无凭证 401、
未知路径带 cookie 404、`/health` 免认证 200、Bearer 200、错 Bearer 401。**全量回归 2532 passed / 20 failed**，
与迁移前逐条相同（零新增；那 20 条是缺 `@xterm/headless`/`node-pty` 与 Windows PTY/EBUSY 那批环境项）。

### 迁移过程中的两次自伤（CRLF）

转换脚本两次因为 **CRLF 上的精确字符串比较**出问题：

1. `lines.findIndex((l) => l === '  ])')` 匹配不到——磁盘上那行其实是 `'  ])' + CR`。返 `-1`，
   而脚本没检查，照旧往下走，于是**删了 56 条分支却没插进表项**，193 条判据当场红。
2. 同日又栽在 `'\n    }\n'` 上——同一个病：少了个 CR。

两次都靠「回滚 + 改成正则比较 / 先剥 CR + **加『找不到锚点就抛』**」修掉。**教训**：
这个仓的文件是 CRLF，任何按行内容精确比较的地方都要先剥 `\r`；且**锚点找不到必须抛**——静默不插比插错更难查。

## 迁移清单（分组，逐组即删）

58 个分支按前缀分组迁移，**每组迁完立刻删掉那一组的 if**（不留双路）：

| 组 | 端点前缀 | 计划 | **实际** | 状态 |
|---|---|---|---|---|
| A | `/health`、`/auth` | 2（`public`） | **2** | ✅ |
| B | `/chat`、`/live`、`/interrupt`、`/queue`、`/answer` | 5 | **6** | ✅ |
| C | 会话面 `/sessions*`、`/page`、`/search`、`/trajectory`、`/models`、`/session-*`、`/feedback`、`/commands`、`/command` | ~15 | **15** | ✅ |
| D | 工作区面 `/workspace(s)*`、`/fs-dirs`、`/files`、`/file*`、`/refs`、`/git`、`/tasks`、`/task-stop` | ~12 | **12** | ✅ |
| E | 提供方/模板/插件面 `/provider*`、`/plugin-ui`、`/provider/templates` | ~6 | **4** | ✅ |
| F | 终端与上传面 `/terminal*`、`/upload`、`/attachment*` | ~8 | **10** | ✅ |
| G | 其余（`/`、`/ui.js`、`/events`、`/running`、`/settings`、`/session-model`、`/session-profile`、`/file-version`、`/apps`、`/open-external`） | 余数 | **11** | ✅ |

**实际合计 60 条**（A 组 2 + 迁移 58），机检由 `routes.test.ts` 钉住；计划列的 `~` 是迁移前按前缀粗估的，
与实数对不上（B +1、E −2、F +2）——**以 `path:` 实际计数为准**，粗估只是当时的排期依据。

派生统计（同一次扫描）：`auth` 分布 `public=2 / any=58`；`method` 分布 `GET=32 / POST=23 / ANY=5`；
顶层 `if (… url.pathname === …)` 残留 **0**。

**结构性闸（同片落，已上膛）**：`packages/server/test/routes.test.ts` 两条，
一条钉「顶层派发里端点 `if` **=== 0**」（加端点必须加到 `endpointRoutes`，不许把 if 加回来），
一条钉「表项数 **=== 60** = 迁移前实测分支数」（防"漏迁一条、静默 404"）。
**都塞过违反样本、都真红**（本次收口的变异记录）：

| 变异 | 期望 | 实测 |
|---|---|---|
| `/health` 的 `auth: 'public'` → `'any'`（免认证声明被破坏） | 红 | 退出码 1，1 failed / 9 passed |
| 把端点 `if` 加回顶层派发（兼容层复活） | 红 | 退出码 1，**2** failed / 8 passed |
| 表里出现两条 `/health`（双路） | 红 | 退出码 1，1 failed / 9 passed |

还原后逐字节一致、基线退出码 0。**顺带修的一处假绿**：原先有一条判据写「已迁移的端点不许在 if 链上再出现」
——链归零后那个写法**恒真**（没链可比），已改成钉「`/health`、`/auth` 在表里各恰好一次 + 各声明 `public`」，
上面第二、三行变异就是它的红样本。**改这条时又踩了一次 CRLF**：第一版用字面量
`"path: '/health',\n      auth: 'public',"` 对 CRLF 文件恒不中，改成 `/\r?\n/` 才过。

## Out of Scope（本片不做）

- **R2 静态托管 / SPA fallback / 可配 CSP**：另一片（`ui.ts` 的单文件 UI 与产品 SPA 的路径归属要单独拍）。
- **R3 统一响应契约**（`{success,code,message,data,requestId}` 信封）：基座只保证"不抢响应体"，
  信封是产品层的（需求清单 §九 自己也这么划的）。
- **R4 请求体上限可配**、**R7 服务端会话与撤销**、**R8 反代/跨源白名单**：各自单独一片。
- **R6 的可插拔 verifier**：本片只做**路由级声明**（四档）+ 默认实现（launch token 的 cookie/Bearer）；
  产品接自己的 OIDC verifier 是下一步。
