# Web 前端重建（迁 React/Vite 组件化）：独立立项

> 状态：**立项（2026-11-02），未开工**。用户当日拍板：现有 Web 端「服务端直出单页」太丑，**单独立项迁到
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
  `packages/server/dist/ui-web/`；server 用现有静态面 + `no-store` 规则服务它。
- **不引入 SSR / Next / RSC**：本仓页面是 loopback + launch token + 同源 CSP 的本地应用，
  SSR 只增加一条「服务端渲染状态从哪来」的第二真相，收益为零。
- **不改后端契约**：端点表（`spec/web-transport.md`）、SSE 四条、事件 schema、`localStorage` 6 个 key、
  41 个纯函数的行为全部保持；重建只换**渲染层与工程形态**。

### 决策 2：两条加载顺序契约保持不变（与插件接缝、CSP 一起钉死）

1. **插件脚本仍在 React bundle 之前**（parser-blocking）——插件覆盖层要抢首帧；
   React 宿主在根挂载后派发 `daluo:page-ready`（并置 `window.__DALUO_PAGE_READY__ = true`），
   插件监听这个事件，**不依赖任何 React 内部**。
2. **CSP 一个字不放宽**：`script-src 'self'`；Vite dev server 那条路**不通**（HMR/websocket 会撞 CSP）⇒
   验收统一走「`vite build` + 真 server + 手动刷新」，与 `spec/plugin-page.md` Out of Scope 7 一致。
   `media-src 'self'` 仍只按需追加。

### 决策 3：先抽纯函数，再换渲染层，最后收判据（顺序不可换）

这是本立项最硬的约束，来自盘点 §7.1：现有质量线几乎全是**对发出的字节做源码文本断言**
（`js === UI_JS`、`new Function(纯函数区段)`、`toContain("new EventSource('/events?session=")`、
`check:web-endpoints` 扫 `page.js` 的 `fetch` 字面量、`check:templates` 只检 `html.ts`）。
React 一上，这些判据**要么必红、要么静默恒绿（扫到 0 文件仍 pass 的假门）**。

| 步 | 动作 | 不可换的理由 |
|---|---|---|
| 1 | 把 41 个 `*-core` 纯函数区段**原样**抽成 TS 模块（`packages/web/src/core/*.ts`），判据改为直接 import 单测 | 先保住 40+ 条最有价值的行为判据，这一步不碰 UI，风险最低 |
| 2 | 搭 `packages/web` + 打通 `/` 的产物服务/CSP/no-store | 先证明「发得出去、加载得起来」 |
| 3 | token 层 + 三列骨架（侧栏/composer/右栏空壳）+ 主题/字号/缩放 | 视觉基本盘先立 |
| 4 | 对话流 + `/events`（乐观节点、折叠、导航条、工具卡、Markdown） | 最高频、判据最密 |
| 5 | composer 全链路 + 审批条 + 队列 | 一次会话闭环 |
| 6 | 侧栏列表 + 设置（通用/模型）+ 右栏 files/preview | P0 |
| 7 | P1：轨迹 / git+diff / 任务 / 终端管道档 / `/watch` / 插件行 | |
| 8 | 判据收口：**每条退役都要在同一 commit 写「为什么退役 + 用什么等价判据替代」** | 本仓纪律：闸要么红过、要么显式退役，不许留假绿 |

**共存的实现形态（P0–P5）**：新页面挂在 `/app`（`GET /app` 出 Vite 产物、`GET /app/assets/*` 出静态资源），
旧 `GET /` 与 `/ui.js` 原样保留；P6 切换 `/` 到新产物并删旧 `page.js`/`page.css`/`html.ts` 的模板区段。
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

- 工作流：**独立 git worktree**（`../daluo-web`，分支 `web/react`），不与人共用工作树；实现与旧页面同库不同目录，
  P6 再合并删旧文件。
- 依赖白名单（**待用户拍板**；本仓现在是零前端依赖）：
  `react` / `react-dom` / `vite` / `@vitejs/plugin-react`；测试侧 `@testing-library/react` + `jsdom`（或 `happy-dom`）。
  可选 `xterm.js` 仅在 P2 PTY 档（`spec` 允许，但需先过 CSP 与「零外部请求」两条红线）。
- 每个阶段一个 commit；判据退役与该屏实现同 commit，message 写理由 + 替代判据。

## Testing Decisions

1. **纯函数区段**：41 段全部搬完并有直接单测；旧判据的 `new Function` 求值改为 import——**同一批断言、同一批用例名**。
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

### 1. 立项（2026-11-02）

- 用户拍板「单独立项迁到 React/Vite 组件化」；本轮**只做立项**（本 spec + `TODO.md` 条目 + board task + 盘点基线），
  **未开工**。
- 盘点基线：`spec/web-frontend-baseline.md`（778 行，只读；快照时 `page.js`/`page.css` 未变，
  `html.ts` 按 277 行版复核，`server.ts` 行号会漂但路径名稳定）。
- 前置已完成：`spec/plugin-page.md`（插件脚本注入点/素材面/`page-ready` 交棒，与框架无关）。
