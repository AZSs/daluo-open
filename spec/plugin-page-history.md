# plugin-page.md 的演进记录（2026-11 从 `spec/plugin-page.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
