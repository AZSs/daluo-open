# Web 前端重建（迁 React/Vite 组件化）：独立立项

> 状态：**已收口（2026-11-02 立项并当日完成全部阶段：P0 渲染层 → P1 尾账五块 → P6 切换 `/` 并删旧页）**。
> 历史过程见下方「3. P0 渲染层落地」「4. P1 尾账落地」「5. P6 切换」。用户当日拍板：现有 Web 端「服务端直出单页」太丑，**单独立项迁到
> React/Vite 组件化**，与插件适配解耦。本 spec 只定**目标、边界、阶段、判据与风险处置**；
> 具体实现按阶段逐笔提交。
>
> **需求基线**：`spec/web-frontend-baseline.md`（778 行只读盘点：26 个区域 / 13 视图 + 10 浮层 /
> 60 个「方法+路径」组合 / 4 条 SSE / 41 个纯函数区段 / 586 个 CSS 变量 / 65 条 `ui.test.ts` 判据 +
> 14 个其它 UI 判据文件）。本 spec 不重复盘点，只做决策。

## Problem Statement

今天的 Web 是**手写单文件 SPA**：`packages/server/src/ui/html.ts`（HTML 壳）+ `page.js`（7661 行、一个 IIFE、
约 360 个函数声明、41 个标成「纯函数区段」的段落）+ `page.css`（1828 行）。它能跑、判据密集，
但**没有组件边界**：一个 `render()` 里按事件类型 if/else 重画、跨面板状态靠全局变量与 DOM 反解、
改一屏要在 7000 行里找锚点。`spec/web-ui.md` 决策 25 移植了 dsh 的 design token，**没移植它的组件层**——
这是「看着像 dsh，但粗糙一层」的根因。

**为什么现在做**：页面侧插件接缝（`spec/plugin-page.md`）刚落盘，插件脚本注入点、素材面、`page-ready` 交棒
都是**与框架无关的契约**，先重建页面也不会把插件打回来重做；再晚，`page.js` 只会更贵。

## Solution

### 决策 1：独立包 `packages/web`（Vite + React），构建产物由现有 server 静态服务

- 新增 workspace `packages/web`（**不在** `packages/server/src/ui/` 里长 React 源文件）；
  `vite build` 产出 `index.html` + `assets/*.js|css`（带 hash），由 `scripts/build.ts` 拷进
  **`packages/cli/dist/ui-web/`**（与打包态 `run.js` 同级，tarball 里是 `package/dist/ui-web/`；
  server 的解析基准见 `packages/server/src/web.ts` 的 `resolveWebDir`：源码态 `packages/web/dist`、
  打包态 `<run.js 同目录>/ui-web/`、`webDir` 选项覆盖）；server 用现有静态面 + `no-store` 规则服务它。
- **不引入 SSR / Next / RSC**：本仓页面是 loopback + launch token + 同源 CSP 的本地应用，
  SSR 只增加一条「服务端渲染状态从哪来」的第二真相，收益为零。
- **不改后端契约**：端点表（`spec/web-transport.md`）、SSE 四条、事件 schema、`localStorage` 6 个 key、
  41 个纯函数的行为全部保持；重建只换**渲染层与工程形态**。

### 决策 2：两条加载顺序契约保持不变（与插件接缝、CSP 一起钉死）

1. **插件脚本仍在 React bundle 之前**（parser-blocking）——插件覆盖层要抢首帧；
   React 宿主在根挂载后派发 `daluo:page-ready`（并置 `window.__DALUO_PAGE_READY__ = true`），
   插件监听这个事件，**不依赖任何 React 内部**。
   注：**主题 `<style id="user-theme">` 不在这条里**——它注在 `</head>` 之前（页面自带
   `<link rel="stylesheet">` 之后）。理由：Vite 7 把 module script 排在 stylesheet 之前，
   暗色 token 的 `:root[data-theme]` 与 `page.css` 的 `:root[data-theme="dark"]` 特异性相同，
   「靠后的赢」⇒ 注在 script 前会让用户暗色 token 被 page.css 盖掉（亮色不受影响）。
   **CSP 只加一条**：新前端 `style-src 'self' 'unsafe-inline'`（外部样式表要 `'self'`；
   旧 `/` 是内联 `<style>`，CSP 一字不动）。这条是 P2 真跑抓到的：漏了它 HTML/JS 全 200、
   React 也挂上，但整页没有 CSS。
2. **CSP 一个字不放宽**：`script-src 'self'`；Vite dev server 那条路**不通**（HMR/websocket 会撞 CSP）⇒
   验收统一走「`vite build` + 真 server + 手动刷新」，与 `spec/plugin-page.md` Out of Scope 7 一致。
   `media-src 'self'` 仍只按需追加。

### 决策 3：先抽纯函数，再换渲染层，最后收判据（顺序不可换）

这是本立项最硬的约束，来自盘点 §7.1：现有质量线几乎全是**对发出的字节做源码文本断言**
（`js === UI_JS`、`new Function(纯函数区段)`、`toContain("new EventSource('/events?session=")`、
`check:web-endpoints` 扫 `page.js` 的 `fetch` 字面量、`check:templates` 只检 `html.ts`——两者均在 P6 随之迁移/退役，
见「5. P6 切换」）。
React 一上，这些判据**要么必红、要么静默恒绿（扫到 0 文件仍 pass 的假门）**。

| 步 | 动作 | 不可换的理由 | 状态（2026-11-02） |
|---|---|---|---|
| 1 | 把 41 个 `*-core` 纯函数区段**原样**抽成 TS 模块（`packages/web/src/core/*.ts`），判据改为直接 import 单测 | 先保住 40+ 条最有价值的行为判据，这一步不碰 UI，风险最低 | ✅ `aef5be85`：41 段进 web/core，server 侧 `ui-*` 纯函数判据全部改直接 import |
| 2 | 搭 `packages/web` + 打通 `/` 的产物服务/CSP/no-store | 先证明「发得出去、加载得起来」 | ✅ `a617e525`（`/app` 共存）→ `9f8caec1` P6 切 `/` + `/assets/:file` |
| 3 | token 层 + 三列骨架（侧栏/composer/右栏空壳）+ 主题/字号/缩放 | 视觉基本盘先立 | ✅ `a617e525`：`page.css` 586 变量逐字搬、`useApplyPrefs`（主题/字号/缩放） |
| 4 | 对话流 + `/events`（乐观节点、折叠、导航条、工具卡、Markdown） | 最高频、判据最密 | ✅ `a617e525`：45 类事件显式映射表 + 折叠/思维链/工具卡/导航条 |
| 5 | composer 全链路 + 审批条 + 队列 | 一次会话闭环 | ✅ `a617e525`：队列/模型座/@ 引用/斜杠/附件/上下文芯片 + 审批条 |
| 6 | 侧栏列表 + 设置（通用/模型）+ 右栏 files/preview | P0 | ✅ `a617e525`：侧栏动作 + 设置四页 + 右栏 files/preview/git |
| 7 | P1：轨迹 / git+diff / 任务 / 终端管道档 / `/watch` / 插件行（**已落地**，见「4. P1 尾账落地」） | | ✅ `aef5be85`：五块全落 + 端点闸扫描面迁 React |
| 8 | 判据收口：**每条退役都要在同一 commit 写「为什么退役 + 用什么等价判据替代」** | 本仓纪律：闸要么红过、要么显式退役，不许留假绿 | ✅ `9f8caec1`：`spec/web-frontend.md` §5 逐条表 + `check:templates` 显式退役 + `gate-red-proof` 换被试 |

**共存的实现形态（P0–P5，历史）**：新页面挂在 `/app`（`GET /app` 出 Vite 产物、`GET /app/assets/:file` 出静态资源；
Vite `base = '/app/'`），旧 `GET /` 与 `/ui.js` 原样保留。**P6 已切换**：`GET /` 出 React 外壳、`GET /assets/:file` 出资源
（`base = '/'`），旧 `page.js`/`page.css`/`html.ts`/`/ui.js`/`/app` 全部删除，见「5. P6 切换」。
**为什么不是直接替换**：一旦判据先行退役，旧页面一删就再没有对照物；共存期让「旧的行为」与「新的行为」
可以**逐屏对照**（截图 + 真跑），P6 才有依据删。

### 决策 4：三条不变式 = P0 验收线

1. **行为不变式**：`/events` 的每条事件都有确定的呈现（画 or 显式不画）；`event-render-coverage` 的等价闸
   必须在新代码里存在（显式映射表 + 覆盖测试），否则新事件类型会露原始 `type`。
2. **契约不变式**：盘点里的 **60 个「方法+路径」组合 / 54 个唯一路径**一个不少、一个不多；
   `check:web-endpoints` 的扫描面同 commit 改到 TS/TSX，并保留「动态调用计数 + 扫描面下限」两道自证。
3. **视觉不变式**：`page.css` 的 586 个变量**逐字搬**（`--daluo-*` 前缀不动）；`theme-tokens` 快照对照继续绿；
   5 个 JS↔CSS 接缝（`--ui-scale` / `--ui-vw` / `--ui-vh` / `--dock-w` / `--daluo-chat-content-width`）同名同义。

### 决策 5：构建与分发的形态变化（如实改，一步到位）

- `scripts/build.ts` 从「拷 `page.css`/`page.js` 两个文件」变成「拷整个 `dist/ui-web/`」；
- `verify-install` 的 tarball 断言跟着改（断言产物存在 + `index.html` 引用带 hash 的资源，不是旧文件名）；
- `/`（HTML 外壳）仍 `no-store`；带 hash 的 `assets/*` 可长缓存（URL 指纹变了就换 URL）——
  **但「新进程 + 旧页面」那条老 bug 的防线必须保留**：外壳 `no-store` 是那条防线，不是可优化项（`ui.test.ts:107-133`）。
- `source-budget`：拆成多文件后自然合规；**不许**把 7661 行原样搬进一个 TSX。

### 决策 6：依赖与工作流（需用户确认后开工）

- 工作流：**主工作树单写者**（2026-11-02 用户拍板「直接迁移，不留余地」后开工；未开 worktree——
  理由：迁移期间旧页面/判据/构建链与 `packages/web` 在同一棵树里要频繁对照，跨 worktree 的合并成本
  高于并发收益；纪律仍是「同一时间一个写者 + 显式 `git add <paths>`」）。
- 依赖白名单（**已落地**，见 `packages/web/package.json`）：
  `react` / `react-dom` / `vite` / `@vitejs/plugin-react`；测试侧 `@testing-library/react` + `jsdom`（或 `happy-dom`）。
  可选 `xterm.js` 仅在 P2 PTY 档（`spec` 允许，但需先过 CSP 与「零外部请求」两条红线）。
- 每个阶段一个 commit；判据退役与该屏实现同 commit，message 写理由 + 替代判据。

## Testing Decisions

1. **纯函数区段**：41 段全部搬完并有直接单测（40 文件 / 74 用例）；旧判据的 `new Function` 求值改为 import——
   同一批断言（`ui-markdown` 的 10 条旧 `it` 归并成 7 条、`traj/keys/think` 等 1:1；24 个混合 `it` 拆成
   「纯函数半边迁 web + 结构/变异半边留 server」），总数对账见第 1 步的落地记录。
2. **每阶段真跑**：`vite build` → 真 server（带插件）→ 真浏览器打开 `/app`：P0 每屏可用；
   截图与旧页面逐屏对照（人工看，记录在归档条目里）。
3. **契约**：P6 前用脚本对 diff 检查「60 组合」清单（新代码里的 fetch/EventSource 字面量 vs 旧清单）。
4. **假绿防线**：`check:web-endpoints` / `event-render-coverage` / `check:templates` 在改扫描面时**都要附一次
   「塞违规样本 → 变红」记录**；扫到 0 文件必须 exit 2（沿用既有自证口径）。
5. **P6 切换判据**：旧 `page.js`/`page.css`/`html.ts` 模板区段删除后，git 里没有「还在用的旧判据」；
   `ui.test.ts` 的 65 条逐条有归宿（平移 / 重写 / 显式退役），归档里列清单。

## Out of Scope（附理由）

1. **SSR / Next / RSC**：见决策 1。
2. **Vite dev server / HMR**：CSP 与 `spec/plugin-page.md` Out of Scope 7 双重禁止；验收走 build + 手动刷新。
3. **URL 路由 / i18n / 移动端布局**：盘点 P2；没有真实诉求。
4. **自写终端 ANSI 全量移植**：P2，用 xterm.js 替代（引依赖前先过两条红线）。
5. **dock 多面板拆分 / 浮窗 / 拖拽**：现状也没有，spec 三态表里记着。
6. **把插件组件化（React slot）**：插件侧继续用 `spec/plugin-page.md` 的三条接缝；「插件贡献 React 组件」
   需要独立 spec（版本/隔离/生命周期），不在本立项顺手开。

## 演进

### 5. P6 切换：`/` 换 React、旧页删除、判据归宿（2026-11-02）

**切换本身**
- `GET /`：旧 `uiHtml(activeRoot, theme.css, 页面脚本)` → `webShell()`（`packages/server/src/web.ts`）：Vite `index.html`
  + 主题 `<style id="user-theme">`（`</head>` 前）+ 页面插件脚本（第一个 module script 前）+ CSP（旧基线 `style-src`
  加 `'self'`，有素材挂载才加 `media-src 'self'`）+ `no-store` + `nosniff`。
- 资源：`GET /app/assets/:file` → `GET /assets/:file`（Vite `base: '/app/'` → `'/'`）；`/app` 外壳路由删除。
- 删除：`packages/server/src/ui.ts`、`ui/page.js`（7661 行）、`ui/page.css`（1828 行）、`ui/html.ts`、`ui/assets.ts`、
  `GET /ui.js` 路由、`scripts/build.ts` 的页面资源拷贝、`scripts/source-budget.json` 的 page.js ceiling、
  `verify-install` 的 `page.{css,js}` 断言。`ui: false` 让位表收缩为 `['/']`；`/assets/*` 随 `webRoutes` 整组让位。
- **页面就绪接缝真的接上了**：`packages/web/src/main.tsx` 在根挂载后的 rAF 里派发 `daluo:page-ready` +
  `__DALUO_PAGE_READY__ = true`（插件覆盖层交棒；旧页同语义那条随 page.js 删除）。真浏览器验收断言它。

**判据归宿（每条都写明「为什么退役 + 等价判据在哪」）**
| 旧判据 | 处置 |
|---|---|
| `ui.test.ts`（65 条：CSP/no-store/注入/转义/`UI_JS` 语法） | 退役：受检面 `ui.ts`/`page.js` 已删；等价判据在 `packages/server/test/web.test.ts`（外壳 CSP/no-store/注入顺序/路径门）+ `scripts/verify-install.ts`（分发产物带 bundle）+ 真浏览器验收 |
| `check-templates.test.ts` + `check:templates` 闸 + 注册表条目 + npm 命令 | **显式退役**：靶文件 `ui/html.ts` 删除、闸没有任何受检面；`MIN_注册表` 15 → 14（只随退役下调，理由写在此） |
| `event-render-coverage.test.ts`（page.js 事件表全覆盖） | 退役：等价在 `packages/web/test/stream/event-render.test.ts`（45 类：26 画/19 明确跳过；未知类型不画原始 type） |
| `theme-tokens.test.ts`（`uiHtml()` 的 token 对账） | 重定向：读 `packages/web/src/styles/page.css`（旧 page.css 的逐字副本），逐值对账逻辑不变 |
| `brand-mark.test.ts`（三处同源） | 重写成 `packages/web/test/brand.test.ts`：几何/取色/三消费面照旧；
「web 副本 ↔ 服务端副本逐字相等」改「单源」（服务端副本只剩测试引用 ⇒ P6 收尾删除，见 §6） |
| `ui-{dsh-metrics,markdown,queue-resync,refs,scale,send-order,sidebar}.test.ts` | 退役：行为判据在 P0/P1 已迁到 `packages/web/test/{stream,composer,dock,settings,core}/**`；旧页 `UI_JS` 源码切片无受检面 |
| 各服务端测试里的「呈现侧（`/ui.js`）」段（search/project/upload/live/sessions-revision/model-catalog） | 退役并留理由；**服务端 HTTP 契约判据一条不删弱**（逐文件报告见 commit message） |

**验证**：`npm run check` 全绿（typecheck + 14 道静态闸 + vitest）；`packages/web` 94 文件 672 用例；
真浏览器验收（`npm run verify:web`，真 server + 假 LLM + 真 Chrome over CDP）**22 条全过**（2026-11-03 扩到 30 条：27 条见 §7/§8 + 2 条 token 层真浏览器对账 + 1 条外壳度量对账，见 §9）：`/` 出 React 外壳、页面派发就绪接缝、
会话/流式占位/侧栏/dock 四入口/设置/轨迹/权限档/任务段、零运行时异常与零 CSP 违规。

**仍未收的账（P6 不假装收掉）**：图片预览无字节端点；轨迹的搜索/导轨四投影/详情面板/行点击未迁；
`/live` 无 `id:` 帧 ⇒ 断线增量不可恢复；`/watch` 断线 + `Last-Event-ID` 端到端未验；
`/file-version` 探针不接会话 tool 事件桥。逐条在 `TODO.md` 的 P6 块里带指针。

### 6. P6 缺口在同一轮补齐（2026-11-02，不留余地）

P6 删旧页时把三块能力一起删掉了；判据退役报告把它们点出来后，**同一轮全部迁回**（不是记账了事）：

| 缺口 | 旧页来源 | React 落地 | 判据 |
|---|---|---|---|
| 工作区切换（`#wsgroup`→`#wsmenu`→`#picker`，`/fs-dirs`、`POST /workspace`、`/workspaces/unregister`） | `page.js:1427-1496/3498-3549/3750-3790` | `src/workspace/{api,model,data,hooks,views}.tsx`；`Sidebar` 接线（trigger/menu/picker + `#wsgroup` 目录字形） | `test/workspace/**` 50 条（回包解析/失败≠空目录/回执不认不 reload/菜单与 picker 结构） |
| 会话正文检索命中区（`GET /search?q=`、250ms 合并、skipped 如实、点命中跳 seq） | `page.js:1251-1289`、`page.js:1548-1550` | `src/search/**`（parse/client/texts/filter/view + `SessionSearch`）；`Sidebar` 列表之后接线；命中点击 → `store.openSession` + App `focusSeq` + `[data-seq]` 滚动 + `.flash` | `test/search/**` 51 条（坏回包按失败、不吞 skipped、去抖只发最后一次、空查询不请求、SSR 结构与点击参数） |
| 品牌标记（侧栏 logo / 空态 hero / favicon） | `html.ts:26/34`、`page.js:5100-5114` | **单源** `packages/web/src/brand.ts`（服务端旧副本只剩测试引用 ⇒ 收尾删除）+ `Sidebar` logo `brandMarkSvg(20)` + `Stream` 空态 `.hero` `brandMarkSvg(48)` + `main.tsx` 注入 data-URI favicon；空态 chip 回侧栏工作区入口 | `web/test/brand.test.ts` 10 条（几何/取色/导出面/三个消费面）；hero 空态判据 `buildStreamModel` 与 `Stream` 同源，`#conv[data-hero]` 由 App 摊 |

**如实差异（不是缺口，是选择）**：①工作区失败提示就地显示（旧页是全局吐司——React 侧栏没有吐司挂点，文案逐字保留）；
②旧页侧栏「搜索会话」`Ctrl+K` 按钮/折叠输入框未复刻（输入框恒显，行为等价）；③hero 工作区 chip 走「点 `#wsgroup`」同一条路径，
不另存状态；④侧栏「会话」平铺视图（`viewTabs` 的第二档）仍未迁——**记录在案**（`TODO.md` P6 块），不假装已收。

**仍未收的账（保持原清单）**：图片预览无字节端点；轨迹的搜索/导轨四投影/详情面板/行点击未迁；`/live` 无 `id:` 帧 ⇒ 断线增量不可恢复；
`/watch` 断线 + `Last-Event-ID` 端到端未验；`/file-version` 探针不接会话 tool 事件桥；模型菜单的 found 三态 / POST 两半+重拉 /
键盘实际动作 / `isConnected` 守卫只到参数层判据；`loadSessions` 的 revision 消费者只在 store 里、无自动化判据。

### 4. P1 尾账落地（2026-11-02）

| 块 | 交付 | 判据 |
|---|---|---|
| 流式 | `src/live/**` + `Stream.tsx` 占位升级：`/live` 帧解析（`{delta}`/`{reasoning}`/`{done,dropped}`/`{命令:帧}`，未知帧静默丢）、rAF 批处理 + 同值短路、工具卡 `.tcmdlive` 实时尾巴（4000 字）/`.tool-stop`、交棒去重、`done` 即收连接 + 4s 兜底 | `test/live` 5 文件 67 用例 + 原 `test/stream` 75 条未破 |
| 轨迹 | `src/traj/**`：`#tab-chat/#tab-traj` 切换、六列表格（种类/seq/位置/子调用/摘要/耗时，token 列仅在回包真带时出现）、`flattenTrajectory` 拍平语义、空/失败/未选如实 | `test/traj` 3 文件 37 用例 |
| 终端 | `src/terminal/**`：`TerminalPane({session,active})`（隐藏页不建 shell）、屏幕档格子重画 + `/terminal/events` SSE、引擎无 PTY 时如实走管道档（状态行写明）。**React 版已换 xterm.js + `/terminal/events?raw=1` 原始流**（模块 10 P0，见 `spec/web-terminal.md` 演进节） | `test/terminal` 6 文件 33 用例 |
| 任务 | `src/tasks/**`：`#taskarea` 侧栏段 + `#tasks` 会话头菜单、3s 轮询、空态/失败如实 | `test/tasks` 2 文件 17 用例 |
| 权限档 | `src/access/**`：`#accesschip/#accessmenu`、档位 = 会话事件 last-wins ?? `/settings` profile、`POST /session-profile` 成功才覆盖（失败说服务端原话） | `test/access` 2 文件 17 用例 |
| 工作区变更 | `src/watch/**` + dock 集成：`/watch` 帧解析、600ms 固定窗口合并、可见展开层增量重取、预览 `/file-version` 探针三态（变了/不在了/无法判断）变更条 | `test/watch` 6 文件 38 用例 + dock 增量 8 条（合计 123） |

- 验收：`packages/web/test` 94 文件 / **672 用例**全绿；真浏览器脚本扩到 **21 条**（新增轨迹切换、权限档芯片、任务段、dock ＋菜单四入口），零运行时异常。
- **顺带修掉 store 真缺陷**：`SessionSummary.name` 带 `.jsonl`，而 `send` 的 finally 与 `sessionId` 用去扩展名值比较 ⇒ 对既有会话恒 false，`running` 落不下去（页面停在运行态）。修法：单点 `同一日志()` 归一两种形态；判据在 composer/live 的 running 语义里。
- **契约修正（如实记）**：任务描述里的 `/terminal/open`、`/terminal/size` 实际是 `POST /terminal`、`POST /terminal/resize`；`/terminal/screen` 在引擎无 PTY 时回 **501 `no-screen`**（`core/src/terminal/session.ts:103/116` 恒 `pty:false`）——页面走管道档，不画假终端。
- **闸迁移（P6 前置）**：`check:web-endpoints` 扫描面从 `page.js` 的 `fetch` 扩为 `packages/web/src` 的 `fetch|getJson|postJson|postBytes|postOk|sessionExportUrl|new EventSource` + 旧页；新增受检文件数下限（防目录搬走后空集真命题）；夹具与 `gate-red-proof` 同步；违规样本 exit 1 已记录（`/definitely-gone`）。
- **仍未收的账（仅指旧迁移页；React 版另记）**：①图片预览无字节端点（`/file` 对二进制 415，CSP 只有 `img-src data:`）——
  **React 版已在模块 10 P1 收掉**：`GET /file/raw` + `webCsp` 放行 `img-src 'self'`（`spec/web-files.md` 决策 8、
  `spec/web-ui.md` 模块 10）；②轨迹旧页的搜索/导轨四投影/详情面板/行点击跳转未迁；③`/live` 无 `id:` 帧 ⇒ 断线期间增量不可恢复（服务端现状，不是页面取舍）；④`/watch` 断线、`Last-Event-ID` 续取的端到端链路只到纯逻辑判据，未见真浏览器；⑤`/file-version` 探针不接会话 tool 事件桥（只由 `/watch` 驱动）。

### 3. P0 渲染层落地（2026-11-02）

四块并行（写域互斥，Lead 只做接线与验收）：

| 块 | 交付 | 判据 |
|---|---|---|
| 对话流 | `src/stream/**` + 重写 `components/Stream.tsx`：45 类事件**显式映射表**（26 画 / 19 不画，每条带理由；未知类型只给通用提示、不露原始 type）、回合折叠（末回合永不折）、思维链、工具卡（ANSI/diff/exitSemantics）、导航条/回到底部/任务 dock/统计行 | `test/stream` 4 文件 75 用例；两条闸的违规样本→变红 |
| composer | `src/composer/**` + 重写 `components/Composer.tsx`：运行中一律进队列（pref 只定 placement）、队列面板、模型座、@ 引用、斜杠命令、附件三入口、上下文/用量芯片、IME 三重判据 | `test/composer` 9 文件 131 用例 |
| 右栏 | `src/dock/**`：开合/全屏/宽度（localStorage 三键 + `--dock-w` 唯一接缝）、文件树、搜索（`/refs` + `/files` 两通道）、预览、git/diff | `test/dock` 10 文件 77 用例 |
| 设置 | `src/settings/**`：通用/模型/提供方/插件四页；插件行 POST 后**重拉真值**；provider 保存/测试/删除两段确认 | `test/settings` 6 文件 90 用例 |
| 侧栏/会话头 | 会话动作（重命名/分支/归档/删除两步确认/导出）由**同一份** `sessionActions.tsx` 供侧栏行菜单与会话头 ⋯；标题行内改名；侧栏搜索；设置入口 | 由验收脚本覆盖（DOM 行为） |

- 真浏览器验收（`npm run verify:web` → `scripts/web-acceptance.mjs`，真 server + 假 LLM + 真 Chrome over CDP；
  手动跑、不进 `check`，前置 `npm run build -w @daluo/web`）**17 条全过**：
  React 挂载 / `#prompt` / `aside` / `#conv` / 真会话列表 / `data-theme` / `--ui-scale` / 点开真会话出
  `.sesshead` + `.msg` + 导出链接 / 会话头动作菜单四项 / 侧栏搜索 / 右栏打开 / 设置浮层四页签 / **零运行时异常与 CSP 拦截**。
- **真跑抓到并修掉三个浏览器专属缺陷**（判据层看不到，取证只能靠验收脚本）：
  1. CSP 缺 `style-src 'self'`（见决策 2 注）；
  2. 主题 `<style>` 注入位置（Vite 7 的 script 在 stylesheet 前）；
  3. 回合导航条 effect 内**同步** `setState`，在 `/events` 重放风暴下被记成嵌套更新超限（React #185）——
     修法：滚动读数改 `requestAnimationFrame` + 同值短路。
- **顺带修掉旧页面三个契约读错**（旧页同段代码也有，但迁移按服务端单一真相改）：`enqueue` 发的字段名
  （`text`→`content`）、运行中 `steering` 会落 `/chat` 409（改为一律进队列、pref 只定 placement）、
  `searchRefs` 读错 `/refs` 回包键（`{candidates}`，原实现恒空）。
- **P1 尾账（P6 前要收）**：`/live` 流式正文与 `.tcmdlive` 实时区、轨迹页签、终端管道档、权限档芯片、
  任务区、`/file-version` 预览变更条、图片预览字节面（需服务端新端点 + CSP `img-src` 扩展）。

### 2. 第 1 步 + 第 2 步落地（2026-11-02）

- **第 1 步（纯函数抽模块）**：41 段 `*-core` 逐字抽成 `packages/web/src/core/*.ts`（`@ts-nocheck`、
  只补 `export` 与 3 处跨段 import：classify←icons、hl←md 的 NL、present←toolSummary）；
  旧判据从「按标记切 `page.js` + `new Function`」改成直接 import。
  证据：`packages/web/test/core` **40 文件 / 74 用例**全绿；server 侧 6 个 UI 测试文件 **249 用例**全绿；
  server 侧保留的 `new Function` 只剩**变异对照/结构门**（改坏页面字节必须红那条元性质，P6 删 `page.js` 时一起收口）。
- **第 2 步（产物接入）**：`packages/server/src/web.ts`（253 行）新增 `GET /app` 与 `GET /app/assets/:file`
  （注入、CSP 差集、路径门复用 `static.ts`、`no-store` 外壳 + 一年 immutable 资源）；
  `scripts/build.ts` 接 `vite build` 并拷 `dist/ui-web/`；`verify-install` 断言 tarball 里有 `ui-web/index.html` 与 assets。
  证据：`packages/server/test/web.test.ts` **11 用例**；真跑 curl：`/app` 200 no-store、资源 200 immutable、
  旧 `/` 与 `/ui.js` 仍 200、根 `/assets/*` 404、`%2e%2e%2f` 400；`npm run check` 全绿（547 文件 / 6159 用例）。
- **闸的「违规样本 → 变红」**：①注入位置改到锚点之后 ⇒ web.test 2 条红（`expected 323 to be less than 90`）；
  ②tarball 缺 `ui-web/assets/*.js` ⇒ verify-install 红；③外壳引用 `/wrong/…` ⇒ verify-install 红；
  ④产物目录指到不存在位置 ⇒ 构建红（ENOENT + 指路）；⑤`packages/web/src/components/zz-red-sample.tsx`
  （没人 import 的 `.tsx`）⇒ `check-module-hygiene` 红 1 处（exit 1）；删掉即绿。
- **迭代中修掉的两个真缺陷（真跑才暴露）**：
  1. **CSP 缺 `style-src 'self'`** ⇒ Vite 外链 CSS 被拒，整页无样式（截图对照才看出来）。修法 = `webCsp()`
     只放宽这一条，并在缺基线串时**抛错**（静默 replace 失败会让样式悄悄全丢）。
  2. **主题注入位置**：见决策 2 的注。
- **判据机制的连带修改**：`check-module-hygiene` 的扫描面从 `.ts` 扩到 **`.ts` + `.tsx`**（只扫 `.ts` 会把
  「只被 `.tsx` import 的模块」全判成孤儿），并让相对说明符解析认 `.tsx`；`@daluo/web` 的 `main` 指向
  `./src/main.tsx` 作为闸可判的入口。红样本见上（⑤）。

### 1. 立项（2026-11-02）

- 用户拍板「单独立项迁到 React/Vite 组件化」；本轮**只做立项**（本 spec + `TODO.md` 条目 + board task + 盘点基线），
  **未开工**。
- 盘点基线：`spec/web-frontend-baseline.md`（778 行，只读；快照时 `page.js`/`page.css` 未变，
  `html.ts` 按 277 行版复核，`server.ts` 行号会漂但路径名稳定）。
- 前置已完成：`spec/plugin-page.md`（插件脚本注入点/素材面/`page-ready` 交棒，与框架无关）。

### 7. 真跑回归：首屏高度链（2026-11-03）

用户启动 `daluo serve` 真跑，侧栏正常但中列**整片空白**。复现（headless Chrome 对同一真 server）：
`#conv` 高 3141.78px 而 `innerHeight` 1000，空态 `.hero` y≈1430.9、`#prompt` y≈1564.9 —— hero/composer
都在 DOM 里，但被居中到视口外。

根因：旧页是 `body > main`（`main` 为 body 直系 flex 子），React 外壳多一层 `#root`；P6 只逐字搬了
`page.css` 的组件皮肤，没给新挂载点补布局 ⇒ `main{flex:1}` 在非 flex 父级里退化为 `height:auto`，
中列高度改由侧栏内容撑（本机 86 条会话 ⇒ 3141px），`section[data-hero="1"]{justify-content:center}`
再把空态内容居中到视口外。

修法：`packages/web/src/styles/page.css` 给 `#root` 补 `flex:1;min-height:0;display:flex;flex-direction:column`
（旧页高度链的等价物）。判据：`scripts/web-acceptance.mjs` 新增两条**视口**判据——`#conv` 高必须 =
`innerHeight`（±1px）；`hero.top ≥ 0` 且 `#prompt.bottom ≤ innerHeight`；**先对着未修的树跑到 2 条红
（exit 1），修后 24/24 绿（exit 0）**。复盘：`postmortem/0004-web-first-screen-blank.md`。

教训：「元素存在」判据不能替代「元素在视口内」；迁移对账必须含**宿主骨架**（body 的直接子级），
不只是组件皮肤。
### 8. 真跑回归：审批/提问条可见性（2026-11-03）

用户真跑：模型调用 `ask_user_question` 后**看不到审批/提问条**，5 分钟超时按拒绝收尾
（会话日志 `postmortem/logs/0005-ask-timeout.jsonl`：seq 7 `ask/requested` → seq 14 `ask/answered{timeout}`）。

根因：React 版 `AskBar` 渲染 `<div id="ask">` 时**没带 `on` 类**，而 `page.css` 沿用旧页的
「缺省 `display:none`、`#ask.on` 才 `flex`」⇒ 整条永远不可见。同一层还有三处收窄缺陷：
`kind`（question/permission）、`permissionOptions`（权限按钮表）、`origin`（对象被当字符串 ⇒ 来源徽章永不出现）、
`multiSelect` 在 store 里被丢；即使条显示出来，提问档也会退化成错误形态。

修法：①新增 `packages/web/src/state/ask.ts` 的纯投影 `projectAsk`（按事件 schema 收窄，不猜不发明，
单测 `packages/web/test/state/ask.test.ts` 8 条）；②`AskBar` 补 `on`/`stale` 类与
`data-mode`/`data-risk`/`data-opts`，提问档支持候选单选/多选 + 自由回答，权限档按 `permissionOptions`
渲染（`modify` 走改后批准），与 TUI prompt 同语义；③新会话 `freshSession` 门：文件未落盘前不问
`/queue`、`/tokens`（消除必然 404 的控制台噪声），第一帧到达后由 store 补读。

判据（先红后绿）：`render.test.ts` 钉**可见性契约**（样式表 `#ask.on{display:flex}` × 渲染输出必须带
`on` 类）+ 各档形态，未修树 **7 条红**；`verify:web` 新增 3 条**真浏览器**判据（`#ask.on` 计算样式
`display:flex`、`data-mode=question` + 两项候选、点候选后条收起），未修树 **4 条红/exit 1**，
修后 **27/27 绿/exit 0**。复盘：`postmortem/0005-ask-bar-invisible.md`。

教训：「组件挂上了」不等于「用户看得见」；旧页的状态类（`on`/`stale`/`data-mode`）是要平移的契约，
结构断言对 `display:none` 完全无感——UI 存在性判据必须同时读计算样式/样式表规则。

## 9. 真跑回归：与 dsh Web GUI 的视觉 1:1（token 层，2026-11-03 起）

用户目标：「把 daluo Web 前端（`packages/web`）的视觉样式 1:1 对齐 dsh Web GUI，以本机可启动的 dsh web
（桌面应用 0.2.1-rc.5）为准，逐层对齐设计 token、字体字号、外壳布局度量、共享组件皮肤」。
逐批证据与决策记在 `spec/web-ui.md` 决策 **25-bis**（token 层批）；本文件只记验收面的变化：

- **固定视口 1600×1000**：`scripts/web-acceptance.mjs` 现在在会话建立后设
  `Emulation.setDeviceMetricsOverride`。原因是 headless 默认窗口只有 800×600（`innerHeight` 469px），
  空态 hero + composer 正好卡在首屏判据的边界上（`prompt.bottom=477.5` vs `innerHeight=469` ⇒ 假红）；
  dsh 的取证快照（token 计算值、元素度量）也都在 1600×1000 上读的，两边同档才对得上。
- **新增 3 条「1:1」对账**（token 层 2 条 + 外壳度量 1 条）。外壳那条读
  `packages/server/test/fixtures/dsh-web-0.2.1-rc.5.shell.json`（dsh 真浏览器量的 9 组度量：侧栏 280/品牌行 60/
  新会话 252×38 r12/会话行 256×32 r12/项目行 256×34 r12/设置 32/中列 1320/输入卡 877×114 r28/空态标题 26-500），
  逐项比 `getBoundingClientRect` + `getComputedStyle`，缺元素也算红；跑在「打开会话之前」的空态现场
  （会话选中会换掉 hero、搜索过滤会清空列表——判据要贴着它要量的态）。验收数 **27 → 30**。
  2026-11-03 第三批把 fixture 由 9 组扩到 14 组（补输入区内胆：输入块 52/行 42 与内边距/＋钮 28-999-
  `#f5f6f7`/发送 34-999-`#4176e6`/模型座位 28-r8-13-400），并加了**hidden 元素的最终计算样式断言**
  （`#rightdock`/`#accessmenu`/`#modelmenu`/`#taskmenu`/`#accesschip`：属性 `hidden` 时 `display` 必须
  是 `none`）——属性是意图，计算样式才是用户看到的。另记一条量的纪律：发送钮有
  `transition:background-color 100ms`，主题切换后立刻量会读到中间态，判据里等 250ms 落定。
- **消息流层的取证方式（第四批起）**：dsh GUI 无带消息的会话可量，所以组件皮肤改用 dsh **CSS 源**：
  asar 内各包 CSS 原文抽出入库 `.scratch/dsh-web-style/stream-css/`（19 份，含 web 前端 bundle 与
  `MessageItem/ReasoningRow/ToolRow/...module.css`）；dsh 期望值 = 声明 × 402 条 token 计算值，
  daluo 实测 = `spec.mjs --session`（点开侧栏第一条真会话后逐元素取计算样式）。
- **token 层那 2 条**：亮/暗各 1 条，拿
  `packages/server/test/fixtures/dsh-web-0.2.1-rc.5.computed.json`（真浏览器在 dsh 页面 `body` 上读的
  **402 条 `--dsw-*`** 计算值）与 daluo 真页面的计算值**逐条**比对，任一 token 不同即红并打印前 6 条差异。
  
- 断言集合的**边界**：这两条只证明 token 层（颜色/字体/圆角/阴影/渐变/排印）与 dsh 同值，
  不证明布局度量与组件皮肤——那两层另有批次与判据（见 `spec/web-ui.md` 25-bis 的「边界」段）。
