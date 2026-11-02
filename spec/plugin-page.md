# 页面侧插件接缝（同源脚本 / 素材 / 动态 JSON）：插件能扩展页面，但不引入客户端插件体系

> 状态：**已落地（2026-11-02）**。承接 `spec/plugin-system.md`（宿主侧装载）与 `spec/plugin-ui.md`
> （声明式设置行）。
>
> **本片推翻了 `spec/web-desktop.md` 三态登记 §③ 第 3 条的一部分**，这是用户 2026-11-02 明确授权的：
> 用户原话「**daluo允许，更改文档**」。被推翻的只是「**同源片段那条与 ③ 是同一件事，不做**」这半句
> （§③ 原文见 `spec/web-desktop.md:162-180`）；**没被推翻的是**：不做 dsh 那套客户端插件体系
> （`dsh.client` 声明 / `__ModuleLoader__` / bundle combo URL / slot / HMR），不内联脚本、不出外部源、
> CSP 的 `script-src 'self'` 一个字都不放宽。本 spec 把「哪些页面侧贡献算合法、边界在哪、
> 为什么信任面没有变大」写死，免得后人读成「页面随便跑第三方代码」。
>
> **触发本片的真实需求**：用户要把 dsh 插件 `dsh-boot-animation` 适配到大罗——启动动画必须在
> 页面脚本之前执行、并且要能把几十 MB 的视频素材喂给浏览器。这两件事都不是「一行设置」能表达的
> （`spec/plugin-ui.md` 只能交数据）；没有接缝就只能把动画的 JS 硬编码进 `page.js`，那是把产品能力
> 塞回基座，方向反了。

## Problem Statement

宿主侧插件能给进程加能力，`pluginUi` 能让插件往设置面板加一行；但插件**无法**：

1. 在页面脚本**之前**执行一段自己的同源脚本（覆盖层/启动画面这类时序要求）；
2. 把**静态素材**（视频/音频/图片）交给浏览器，且支持 Range（大文件边下边播/拖动）；
3. 给页面一个**会变的 JSON**（清单、设置、状态），而不必把值烧进脚本。

## Solution

### 领域语言

**页面贡献（page contribution）**：插件向内建页面提供的三类东西之一——**同源脚本**（一个 URL）、
**素材挂载**（一个目录 + URL 前缀）、**动态 JSON**（一个取值函数）。
_Avoid_：把「页面贡献」说成「客户端插件」——后者在本仓特指 dsh 那套 bundle/slot/HMR 体系，本片不做。

### 决策 1：三条贡献面，都**不含**「插件决定页面结构」

```ts
// 插件在 apply(ctx, config) 里用（inject: ['pluginUi', 'pluginPage']）
ctx.pluginPage.script({ id, src })                 // => disposer；src 同源绝对路径，注入 module script 之前
ctx.pluginPage.assets({ id, mount, dir })          // => disposer；GET /plugin-assets/<id>/<mount>/<file>
ctx.pluginPage.json({ id, name, get })             // => disposer；GET /plugin-data/<id>/<name> 现问 get()
```

- `script` 只有 `{id, src}`：**没有**内联源码、没有 `async`/`defer`、没有 `type="module"` 选项。
  注入位置固定为页面产物里**第一个 `<script type="module">`（React 入口）之前**（parser-blocking）——
  这是本接缝存在的理由，做成可配只会多一种时序。P6 前锚点是 `/ui.js`（旧单页），换渲染层后语义不变、
  锚点换成 React 入口（见「演进 · 2. P6 之后」）。
- `assets` 只有 `{id, mount, dir}`：宿主只做「按 URL 取目录里的文件」，**不**做目录列表、不**做**写、
  不**做**上传；一个插件可以挂多个 mount（例如 `clips` 放用户素材、`plugin` 放插件包自带的脚本）。
- `json` 的 `get()` 同步/异步都可以，宿主一律 `await`；值必须可 `JSON.stringify`（不可序列化 = 500 带原因）。

**为什么不做 slot / React 组件 / 面板注册**：那需要客户端组件体系（模块加载器、slot 协议、版本兼容），
本仓不引这套（`CLAUDE.md` 禁基座、`spec/web-ui.md` 三态登记）。P6 之后 Web 端已是 React（`packages/web`），
但组件树是**页面自己的**，不向插件开放；插件仍只拿「时序 + 素材 + 会变的数据」三件声明式表达不了的东西。
（迁移期间本接缝照旧成立、锚点从 `/ui.js` 换成 React 入口，见「演进 · 2」。）

### 决策 2：注册面是 ctx 上的服务 `pluginPage`（第三个装配级注册表）

与 `pluginUi` / `pluginTools` 同款：cordis **Service**，生命周期**就是**装配的生命周期。
`PluginPageRegistry` 由 `pluginPageProvider()` 这条内置条目在**用户插件之前**提供
（`spec/plugin-system.md` 决策 5 的审计把「inject 缺席 = PENDING」报出来）。

形状校验（注册期即抛，不等页面来拉）：

| 字段 | 规则 |
|---|---|
| `id` / `mount` / `name` | `^[A-Za-z0-9][A-Za-z0-9._-]*$`、≤ 64 字符（URL 段不用转义；长到离谱的是配置错误） |
| `src` | 同源绝对路径（`/` 开头）；拒 `//`、反斜杠、控制字符、空白/引号/尖括号/反引号、`.`/`..` 段（含 `%2e%2e` 编码形态）、内部空段 `//`、坏百分号编码 |
| `dir` | 必须是绝对路径（存在性由载体在服务时判，注册期不碰磁盘） |
| 重复 key | `script` 按 id、`assets` 按 `id/mount`、`json` 按 `id/name`——**重复即抛**，不静默覆盖 |

disposer 全部幂等；`listScripts()` 按**注册顺序**返回（宿主按序写 `<script>`，先注册先跑可预期）。

### 决策 3：同源是**唯一**的加载方式，CSP 只按需放宽 `media-src`

| 层 | 规则 |
|---|---|
| 注册表 | `src` 必须是同源绝对路径（决策 2 的表） |
| 模板 | 注入 `<script src="…">` 前**再做一次属性转义**（引号也转）——两道门都成立才叫门 |
| CSP | `script-src 'self'` **不变**；只有**存在素材挂载**时追加 `media-src 'self'` |
| 无插件时 | `/` 的输出与 CSP 与加本片之前**逐字相同**（阳性对照钉着） |

`media-src` 按需放开而不常开：把「视频能不能播」的能力只给真的注册了素材的部署，
没装页面插件的部署连这条口子都不存在（不借着加接缝悄悄放宽所有部署的 CSP）。

### 决策 4：素材服务复用 `static.ts` 的门，补的是 **Range + 流式**

`GET /plugin-assets/<id>/<mount>/<file>`：

- 路径解析走 `staticSubPath`（**先解码再逐段拒**）→ `resolveStaticTarget`（realpath 包含判定、
  只认普通文件、目录不存在 500）；**不另写一份门**——URL 穿越只有一份正确答案，两份门必然漂。
- 失败分档：`400` 路径形状不对（可自查）、`404` 没这个文件（含指向界外的软链）、
  `500` 挂载本身配坏了（目录不存在/不是绝对路径——**带插件 id/mount**，运维要能查到来源）。
- **Range**：只做单段。`bytes=a-b` / `bytes=a-` / `bytes=-n` → `206` + `content-range` + `accept-ranges: bytes`；
  越界/不可满足 → `416` + `content-range: bytes */<size>`；多段（`bytes=0-1,3-4`）与非 `bytes` 单位
  **忽略 Range 回整文件**（RFC 9110 §14.2 允许；没有浏览器用它取视频）。
- **流式**：`createReadStream` → `Readable.toWeb`，**不整读进内存**（`readStaticFile` 那条 16 MiB 上限的路
  撑不住几十 MB 视频，也会让拖动变成重新下载）。
- 头：`cache-control: no-store`（URL 无版本指纹）+ `x-content-type-options: nosniff` + 按扩展名 MIME
  （`static.ts` 的 MIME 表扩了视频/音频类型——认不出扩展名时浏览器会当八位字节流，有些浏览器就不播）。

### 决策 5：动态 JSON 端点把「端点不存在」与「端点坏了」分开

`GET /plugin-data/<id>/<name>`：每次**现问**注册表（插件是唯一真相，宿主不缓存）。

- 未注册 → `404`；`get()` 抛错 / 返回值不可序列化 → `500` **带原因**（插件 bug 不能被报成「没这个端点」）。

### 决策 6：首屏装配**一次**（按根缓存），代价如实写

`GET /` 要拿到脚本清单，就必须有装配。它用的是与 `/chat`、`/plugin-ui` **同一份按根缓存**的决策点装配
（`decisionFor()`）——否则「页面注入的脚本」与「agent 实际吃的插件」就是两套。

**代价**：首屏会等一次装配（插件模块导入 + 可能的 MCP/LSP 连接，每个根一次）。装了慢 MCP 的部署首屏会变慢。
这是页面侧插件的固有成本，不藏；不为此引入另一个「页面专用装配」（那是第二真相）。
**另一个可观察的副作用**：装配会建工作区里的 `.daluo/tool-results`（工具产物根，与 `/chat` 同源），
所以「只打开一次页面」也会在工作区留下 `.daluo/` 目录——这是真实行为，如实写（2026-11-02 由
`packages/server/test/ui.test.ts` 的文件面板判据暴露：它先 `GET /` 再列 `/files`，看见了 `.daluo`）。

**失败口径**：插件装配失败 ⇒ `GET /` **500**（fail loud，与 `spec/plugin-system.md` 的装载纪律一致，
不静默跳过坏插件给一个「少了脚本的页面」）。

### 决策 7：信任面**没有**变大（这是本片能成立的核心论证）

- 装一个 daluo 插件 = 让它在本进程跑**任意代码**（能读配置、能 spawn 子进程、能写工作区）；
  页面脚本只是它的**另一个执行面**。多给一个同源脚本，不改变「装不装这个插件」这个信任决定的粒度。
- 页面侧仍然只加载**同源 URL**：不能内联、不能出外部源、不能 `data:`——`script-src 'self'` 全部挡住。
  这与 §③ 担心的事（「谁能在这个页面上执行代码」交给每个装插件的人）**边界不同**：
  原来担心的是 **dsh 式客户端插件体系**（远端/第三方 bundle 动态进页面、HMR、slot），
  本片给的是「用户已经在自己机器上信任并装载的插件，把自己的一个同源文件挂到自己的页面上」。
- **不假装有隔离**：插件之间没有权限模型（与 `spec/plugin-ui.md` Out of Scope 6 同口径）；
  `id` 只是 URL 命名空间，不是安全边界。

## Testing Decisions

1. **路径门（纯函数）**：同源绝对路径放行；`https://`、`//host`、`../`、`%2e%2e`、`%2f`、`//` 空段、
   坏编码、空白/引号/尖括号/反引号/控制字符全部拒（`page.test.ts`）。
2. **注册语义**：三类注册可列、重复 key 抛、disposer 幂等且只删自己、未注册 JSON 端点 `readJson` 报错、
   同步/异步 `get` 都吃（同上）。
3. **装配顺序**：`inject: ['pluginPage']` 的插件在真装配里是 `active`，且脚本/素材/JSON 都出现在
   `asm.page` 上（去掉 `plugin-page` 条目 ⇒ 审计变 `pending`，复用装载审计那条判据）。
4. **载体端点**（`plugin-page.test.ts`，真起 server + 真插件配置）：
   - `/` 注入脚本且**在第一个 `<script type="module">` 之前**；有素材时 CSP 含 `media-src 'self'`；
   - **阳性对照**：空插件表 ⇒ 不注入、CSP 与改动前**逐字相同**；
   - 素材：整文件 200 + `video/mp4` + `accept-ranges`；`bytes=10-19` → 206 + 精确切片；
     `bytes=-5` 后缀、`bytes=9999-` → 416 + `bytes */size`；空文件任何 Range → 416；
   - 门：未声明挂载 404、未知文件 404、编码穿越（`%2e%2e%2f` / `%2fetc%2fpasswd`）400/404；
   - 动态 JSON：200 且值正确、未知端点 404、`get` 抛错 500 带原因；
   - 认证：不带凭证 → 401（**凭证先于路径存在性**，`spec/web-routing.md` 决策 1）。
5. **真跑验收（活体，不经 HTTP 客户端造数据）**：真浏览器打开带启动动画插件的页面，
   覆盖层在页面脚本之前出现、视频真播（Range 真发生）、设置行改值后刷新生效。
   证据取法：浏览器 Network 面板/服务端 access 日志里出现 `206` + `range` 请求；截图。
6. **变异记录（判据必须能红）**：见「演进 · 落地」——每条变异写明改哪一行、哪个用例转红。

## Out of Scope（附理由）

1. **dsh 式客户端插件体系**（`dsh.client` / `__ModuleLoader__` / bundle combo / slot / HMR）：不做，
   理由见 §③ 与决策 7。本片只补声明式表达不了的三件事。
2. **内联脚本 / 外部源 / `data:` 脚本 / `eval`**：CSP 与注册表双重拒绝，永久不做。
3. **插件之间的权限模型 / 隔离 / 配额**：今天插件 = 配置作者 = 同一信任域（`spec/plugin-ui.md` Out of Scope 6）；
   要做隔离得先有「插件以什么身份跑」，那是另一个题目。
4. **素材写面**：上传/删除/目录列表不做（`assets` 是只读挂载）。要管理素材由插件自己在宿主侧暴露工具/设置行。
5. **Range 多段 / `if-range` / ETag / gzip**：没有真实用途（视频取单段），有需求再加，不预造。
6. **HEAD / POST 到素材端点**：只做 `GET`；方法不对 ⇒ 路由表 miss ⇒ 404（与既有端点同口径，不造 405）。
7. **热更新**：`script` 只在页面加载时注入一次；插件开关/改配置后要**刷新页面**才生效——如实写进 README，
   不假装有 HMR。
8. **插件的 `script` 之间保证执行顺序之外的任何语义**（依赖、版本、去重）：纯按注册顺序写 `<script>`。

## 演进

### 1. 落地（2026-11-02，本笔）

- `packages/core/src/plugin/page.ts`：`PluginPageRegistry`（cordis Service）、`pageScriptProblem`（同源路径门）、
  三类注册与幂等 disposer、`pluginPageProvider()`。
- `packages/core/src/plugin/assembly.ts`：装载顺序 `plugin-ui → plugin-tools → plugin-page → 用户插件 → 内置`；
  `DecisionAssembly` 多一个 `page`。
- `packages/server/src/plugin-page.ts`：`parseRange`（纯函数）、`servePluginAsset`（流式 + Range）、
  `servePluginJson`。
- `packages/server/src/server.ts`：`GET /` 注入脚本 + 按需追加 `media-src`；`GET /plugin-assets/:id/:mount/:file`；
  `GET /plugin-data/:id/:name`；`pageAssembly()` 复用按根缓存。
- `packages/server/src/ui/html.ts`：`uiHtml(..., pageScripts)`（`/ui.js` 之前 + 属性转义）。**该文件随 P6 删除，
  注入点迁到 `packages/server/src/web.ts` 的 `webShell()`，见「演进 · 2」。**
- `packages/server/src/static.ts`：MIME 表扩视频/音频类型。
- 判据：core 5 条 + server 5 条（含阳性对照），见 `packages/core/test/plugin/page.test.ts`、
  `packages/server/test/plugin-page.test.ts`。
- 首个消费者：`packages/plugin-boot-animation`（启动动画，见 `TODO.md` 条目）。

### 2. P6 之后：锚点从 `/ui.js` 换成 React 入口（2026-11-02）

旧页（`ui/html.ts` + `/ui.js`）随 P6 删除，`GET /` 改由 `packages/server/src/web.ts` 的 `webShell()` 出 Vite 产物。
接缝**语义不变**、实现落点变了：

- 注入函数：`uiHtml(..., pageScripts)` → `webShell()`；注入位置 = 产物里第一个 `<script type="module">` 之前
  （`indexOf`，找不到锚点则拒绝注入而不是猜位置），脚本标签仍是**普通 script**（parser-blocking）⇒ 时序保证不变。
- 主题 `<style id="user-theme">` 注在 `</head>` 前（不是本接缝的脚本位）——见 `spec/web-frontend.md` 决策 2 注。
- 判据：`plugin-page.test.ts` 的锚点判据改成「脚本位 < `indexOf('<script type="module"')` 且锚位 > 0」，
  阳性对照改成 `<div id="root">` 外壳仍在 + `/ui.js` 不存在；素材/Range/JSON 判据一字未动。

### 2. 与 Web 前端重建的关系（2026-11-02 立项）

Web 端迁 React/Vite 的立项（`TODO.md`）**不改变**本接缝：`script` 是页面加载前的同源脚本、
`assets` 是 HTTP 文件面、`json` 是数据面，三者与「页面用什么框架渲染」无关。
迁移完成后可以另行设计「插件贡献 React 组件」的 slot 协议——那需要独立的 spec（版本/隔离/生命周期），
**不在本片顺手开**。

### 3. 后续可扩但没做

- 素材端点的 `HEAD` 与 `content-length` 探针（播放器/下载器可能用）；
- `script` 的 `defer` 选项（若出现「覆盖层不需要抢时序」的第二类插件）；
- 每个 mount 的独立缓存策略（当前一律 `no-store`）。
