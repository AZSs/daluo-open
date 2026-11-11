# web-frontend.md 的演进记录（2026-11 从 `spec/web-frontend.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
