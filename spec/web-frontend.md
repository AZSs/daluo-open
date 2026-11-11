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

> 这一节已迁出（2026-11）：正文见 `web-frontend-history.md`（同名小节）。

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
