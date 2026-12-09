# 静态资源托管 + SPA fallback + 可配 CSP（R2）

> 来源：外部产品需求清单 `D:\DesktopProjects\python\analyse-codegen-bug\docs\daluo-base-requirements.md` 的 **R2**
> （P0；清单自己的落地顺序里与 R1 同属 **S0**——「基座：R1 + R2（路由与静态）→ 之后才谈领域层」）。
> 用户口径（2026-09-19）：「**要求去除硬编码，不采取兼容模式**」「产品暂无人使用，可进行破坏性变更，
> 但**需要文档记录**」——本文是 R2 那份记录。R1 那半在 `spec/web-routing.md`。

## Problem Statement

R1 解决的是「**端点**可注册」，R2 解决的是「**文件面**可注册」。后者现在一条都没有：

| 需求（清单原话） | 实测现状 |
|---|---|
| 托管 7.8k 行 React 构建产物（`dist/`） | **没有任何"按 URL 从磁盘取文件"的路**。只有两条内建端点：`GET /`（`server.ts:996` 回内存里的 `uiHtml()`）与 `GET /ui.js`（`:2340` 回内存里的 `UI_JS`） |
| 未知路径回 `index.html`（SPA fallback） | 没有。前端路由 `/records/42` 刷新即 **404**（表是精确匹配，未命中就是 404） |
| 资源 MIME | 没有（那两条端点各自写死 content-type） |
| 我自己的 CSP | **硬编码字面量**：`server.ts:1015`（`default-src 'none'; img-src data:; script-src 'self'; …`）与 `:2352`（`default-src 'none'`）。产品要自己的 `connect-src`/`img-src` 只能改基座源码 |
| 路径归属要能配（我的 SPA 与 daluo UI 共存，谁占 `/` 由装配方定） | 写死：`/` 与 `/ui.js` 永远是内建 UI |

清单为什么判定「必须在基座」：`ui.ts` 已 8000+ 行单文件，**基座自己的 UI 也迟早构建化**；
而任何真实前端都要这三样。缺了它，外部产品只能自己写一个 fetch wrapper 包在基座前面
（= R1 那条理由的原话，换个面而已）。

## Solution

新增 `packages/server/src/static.ts`（纯函数层 + 一层 IO）+ `DaluoServerOptions.staticMounts`：

```ts
interface StaticMount {
  prefix: string                            // '/' 或 '/app'（段对齐：'/app' 不匹配 '/apple'）
  dir: string                               // 磁盘目录（绝对路径）
  fallback?: string                         // SPA fallback（相对 dir 的文件名）；不给 = 未命中就是 404
  csp?: string                              // 该挂载的 CSP；不给 = 基座缺省
  cacheControl?: string                      // 缺省 'no-store'
  auth?: 'public' | 'cookie' | 'bearer' | 'any'   // 缺省 'any'
}
```

装配方（含基座自己的 CLI）传一个数组进来；`/` 给谁由数组里的 `prefix` 决定——产品 SPA 想要 `/`
就挂 `/`（那时内建 UI 那两条端点由装配方自己从表里让位，基座不替它做优先级魔法）。

### 决策 1：静态面排在**路由表之后**（API 优先）

表命中就跑，没命中才看静态挂载，静态也不命中才是 404。反过来（静态优先）的后果是：
一个挂在 `/` 的产品 SPA 会把 daluo 自己的 `/sessions`、`/chat` 全吃掉——**页面一切正常、API 全 404**，
这是最难查的一类故障。顺序写死在派发里，判据钉住。

### 决策 2：授权检查仍在「路径存不存在」之前

沿用 R1 那条顺序（不泄漏有哪些路径）：非 `public` 的挂载**先验凭证**，不过就 401；验过了才去解析文件、
才有 404。/health 那类免认证是**端点**的声明，静态面不继承它。

### 决策 3：`auth` 缺省 `'any'`，**不默认 `public`**

默认 public 等于「装配方忘了写就悄悄开了一个免认证文件面」。产品的登录壳要免认证时**显式**声明
`auth: 'public'`——这与 R6 里「OIDC 回调必须未登录可访问」是同一条：**免认证是一个要写下来的决定**，
不是缺省行为。

### 决策 4：URL 路径 → 磁盘路径，五道门一道不少

复用 `files.ts` 那套（`:84` `resolveWorkspacePath` 的「相对路径 / 段检查 / `isWithinDir` / realpath 包含」
三层），针对 **URL 路径**这一侧补齐解码相关的一类：

1. **拒 NUL**（`%00` 解出来也是 NUL）。
2. **拒绝对路径**：前导 `/`（挂载子路径本身带）、盘符 `C:`、UNC `\\`。
3. **逐段解码后**拒 `..`、`.`、空段（`//`）。先解码再判——先判后解码等于没判（`%2e%2e` 就是 `..`）。
4. **拒段内 `\`**（Windows 上是路径分隔符，`..\..\x` 与 `../` 等价）**与 `:`**（NTFS 数据流 `a.txt:evil`）。
5. **realpath 包含 + 打开后 fd 身份复核**：校验到 open 之间 symlink 可被换，必须 `fstat(fd).dev/ino == stat(realpath).dev/ino` 且只读该 fd（#143）；少任一道都会送出根外文件。
   （同一类洞在会话那条路上自审实测修过，`files.ts:12` 记着）。

坏百分号编码（`%zz`、`%2`）一律 **400**，不做"尽力解码"（近似解码会把畸形输入变成合法路径）。

### 决策 5：MIME 白名单 + `nosniff`，认不出一律 `application/octet-stream`

给未知扩展名猜 `text/html` 是最经典的存储型 XSS 入口（上传 `.txt` 里写 `<script>`，浏览器按 HTML 跑）。
`x-content-type-options: nosniff` 是第二道——两道都要在（同一节课：不靠单一防线）。

### 决策 6：目录请求回它里面的 `index.html`

`/app`、`/app/` 都回 `<dir>/index.html`。这是静态托管的标准语义，SPA 起手就要它（否则 `/app/` 是 404，
而 `/app/index.html` 是 200——只有人手工输入时才发现不对劲）。

### 决策 7：`cache-control` 缺省 `no-store`

仓里踩过这条：URL 无版本指纹时浏览器按启发式缓存，于是「重启后刷新页面还是旧界面/旧脚本」
（`server.ts:1013` 那段注释就是那次现场）。有指纹的产物（`assets/index-a1b2.js`）可以各自声明
长缓存；缺省取安全那一侧。

### 决策 8：内建 UI 的 CSP 也走这条缝（`DaluoServerOptions.uiCsp`）

`/` 与 `/ui.js` 仍是内建端点（它们是内存里的字符串，不是磁盘文件，做成"挂载"反而是假的），
但 CSP 从硬编码字面量变成**可覆盖的基座缺省**。否则 R2 要的「可配 CSP」对基座自己的页面不成立，
产品想放宽 `img-src https:` 还是得改基座源码——那就没做到"去除硬编码"。
`/ui.js` **不跟着放宽**（CSP 对 JS 响应本来就基本无效，留着严格那版没成本）。

### 决策 9：谁占 `/` —— `DaluoServerOptions.ui`（缺省 `true`）

**这条是活体验收逼出来的**：内建 UI 的 `GET /` 是**路由表里的一条端点**，而静态面排在表之后——
所以装配方哪怕把 SPA 挂在 `/`，`/` 仍会被内建那条接住（实测：`auth:'public'` 的挂载配好了，
`GET /` 回的却是内建端点要认证的 **401**）。R2 的附带要求是「谁占 `/` 由装配方定」，
光有 `staticMounts` 做不到这件事，必须有个**让位开关**：`ui: false` 时把 `GET /` 与 `GET /ui.js`
**从路由表里摘掉**（不是"派发时特判跳过"——那两条仍占着路径、只是拒绝服务，而这里要的是**让位**）。

不做成"看见挂了 `/` 就自动让位"：静默让位会让「内建 UI 突然不见了」变成要靠猜的事；
装配方显式写 `ui: false` 是一个可 grep、可在评审里看见的决定。

## 有意收紧（不做的事，逐条记）

1. **不做目录列表**：列目录会把文件面暴露成可枚举清单（`.` 开头的文件、备份文件、`.env`）。
   要索引是应用的事。
2. **不做 Range / 断点续传**：本片的读者是页面与静态产物，不是媒体服务器。将来要做是**声明式**加字段，
   不是回到"按扩展名特判"。
3. **不做"尽力解码"**：坏百分号编码 400，不猜。
4. **不做隐式 fallback**：`fallback` 不写就是真 404（带 `code`）。SPA 语义要装配方显式声明——
   一个 API 挂载被静默 fallback 成 `index.html`（HTTP 200 + HTML）会让调用方拿到"看起来成功"的垃圾。
5. **未登录不进静态面**：留档一句话——`public` 挂载下未带凭证的探测者能靠 200/404 枚举出文件是否存在。
   这是**公开静态托管的固有权衡**（任何 web server 都如此），不是本实现的洞；要不枚举就别挂 `public`。

## 判据（本片落的，全部实红过）

`packages/server/test/static.test.ts`，**18 条**；纯函数侧不碰磁盘（畸形输入直接喂），
seam 侧走**真 HTTP 服务 + 真临时目录 + 真 cookie**。

**纯函数侧**：

- 前缀归一：`/`、`/app`、`/app/` → 规范形；相对路径 / 带 `%` / 反斜杠 / 点段 / 空段 / 查询片段 /
  **非 ASCII** / 空白 → `undefined`（配置期就拒；非 ASCII 那条的理由见决策 9 下的注释）。
- 段对齐匹配：`/app` **不**匹配 `/apple`；最长前缀赢；同长度按登记顺序；前缀写错的挂载**整条跳过**
  （不当成 `/` 静默兜住整站）。
- 路径门：`.` / `..` / `%2e%2e` / `%2E%2E%2F` / `%2f` / `%5c` / `%3a` / `%00` / `//` / `.` /
  `%zz` / `%2` / 控制字符 / 不以 `/` 开头 —— **逐个**回拒，且**连原因一起断言**（对着日志能直接排）。
- 落盘解析：字面 `..` 到不了挂载目录之外（**HTTP 层测不到的那类**——`fetch`/`new Request` 走 WHATWG URL
  解析，客户端就把点段归一掉了，服务器收不到原样，所以这条只能在纯函数层验）；
  目录不存在 / 相对路径 → **500**（运维的错，不伪装成用户的 404）；`fallback` 自己也过门
  （装配方写 `'../../etc/passwd'` 一样送不出去）。
- MIME：认识的给准；认不出 / 无扩展名 / `.gitignore` → `application/octet-stream`。
- 缺省 CSP 与改动前的内建 UI 字面量**逐字相同**（这条钉住"没顺手放松任何一条"）。

**seam 侧**：真文件按 MIME 回（含 `nosniff`）；目录两种写法都回 `index.html`；
未命中 + 有 fallback → 回 fallback；未命中 + 无 fallback → 404 带 `code`；
**API 优先**（静态挂满 `/` 且带 fallback 时 `/sessions`/`/health` 仍是 JSON）；
授权缺省 `any`（无凭证 401、cookie 200）+ 显式 `public` 才免认证 + **未授权时不泄漏文件是否存在**；
CSP/cacheControl 按挂载覆盖；`uiCsp` 可配且 `/ui.js` 不跟着放宽；
编码过的穿越走 HTTP 也 400；404 正文**不含磁盘路径**（回的是 URL，便于自查）；HEAD 空体；
`POST` 到静态路径 → 404（与表同口径，不造 405）；`maxBytes` 可配（413）；
`ui: false` 时 `/` 真归 SPA（且没有静态挂载时如实 404）。

**链接逃逸**：文件软链在 Windows 上要特权（EPERM），但**目录 junction 不要**——所以那条判据退一步用
junction 把最危险的那条（穿目录读外面文件）在这台机器上**真验上**，而不是整条 skip
（skip 会让第 5 道门在这台机器上完全没被验过）。POSIX 上两条形状都跑。

## 变异记录（每道门都真红过）

`.scratch/web-static/mutate-static-gates.mjs`，11 处变异，逐处改一处跑一次，**全部真红**，
还原后逐字节一致、基线退回绿：

| 变异 | 结果 |
|---|---|
| 关掉「点段」门（`.` / `..` 放行） | 红，2 failed |
| 关掉「段内分隔符 / 冒号 / NUL」门 | 红，2 failed |
| **不解码**（等价于"先判后解码"那类错） | 红，2 failed |
| 段对齐降级（`/app` 也吃 `/apple`） | 红，2 failed |
| **关掉第 5 道门（realpath 包含判定）** | 红，1 failed |
| MIME 认不出时猜 `text/html` | 红，2 failed |
| 收下非 ASCII 前缀 | 红，1 failed |
| 关掉文件大小上限 | 红，1 failed |
| `nosniff` 头拿掉 | 红，1 failed |
| 静态面抢到路由表前面（两处一起改） | 红，1 failed |
| 认证档缺省变 `public` | 红，1 failed |

**其中一次变异"没红"值得记**：最初把"静态优先"写成**只交换两个 `return`**，它没红——
但那是**变异无效**不是闸弱：`静态` 只在表未命中时才计算，表命中时它恒为 `undefined`，交换顺序什么也没发生。
真正的"静态优先"要两处一起动（表命中时也算静态 + 先回静态），改对之后立刻红。

## 活体验收（真端口 3123 + 真 dist 目录）

装配形态取**最凶的那种**：产品 SPA `ui: false` 占住 `/` 且带 fallback，另加一块受保护的静态面。

| 探测 | 结果 |
|---|---|
| `GET /` | 200 `text/html` + 正文是产品 SPA（`ui: false` 让位成功） |
| `GET /records/42`（SPA 深链） | 200 `text/html` |
| `GET /assets/index-a1b2.js` | 200 `application/javascript` + `nosniff` + `no-store` |
| `GET /sessions`·`/models`·`/provider`·`/settings`·`/apps` 带 Bearer | **200 `application/json`**（API 没被 SPA 吃掉） |
| `GET /health` | 200 JSON（免认证） |
| `GET /priv/index.html` 无凭证 / 带 Bearer | 401 / 200 |
| `%2e%2e%2f`·`..%2f`·`%5c`·`%3a`·`%00`·`//` 六种形状 | 全部 **400** |
| 任何响应里的"外面机密" / 站点磁盘路径 | **0 / 0** |

**这次活体逮到的正是决策 9**：第一版没加 `ui: false` 时，`GET /` 回的**不是**产品 SPA，而是内建端点
要认证的 **401**——静态挂载配得再对也拿不到 `/`。纯 seam 判据当时全绿，是活体把它顶出来的
