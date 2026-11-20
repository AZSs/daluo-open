# plugin-ui.md 的演进记录（2026-11 从 `spec/plugin-ui.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


### 1. 落地（2026-09-16，本笔）

- `packages/core/src/plugin/ui.ts`：`PluginUiRegistry`（cordis **Service**，本仓第一次）、
  `rowProblem` 形状校验、`normalizeValue` 按 kind 严格校验、`pluginUiProvider()` 这条内置条目。
- `packages/core/src/plugin/assembly.ts`：装载顺序定稿为 **注册表 → 用户插件 → 内置**；
  `DecisionAssembly` 多一个 `ui`。
- `packages/server/src/server.ts`：`GET/POST /plugin-ui`；**决策点装配改为按活动根缓存**
  （`decisionFor()`）——这样 `/plugin-ui` 与 `/chat` 用的是**同一份**注册表，
  顺带把「每条 /chat 装配一次 + 每次打一遍审计」的噪音去掉（根切换时弃旧的）。
- `packages/server/src/ui.ts`：`#plugin-rows` 容器 + `renderPluginRows/loadPluginRows/setPluginValue`
  （复用既有 `.setrow/.setlabel/.setctl/.seg/.fnote`，全程 `textContent`；认不出的 kind **如实说**）。
- 判据：core 8 条（注册/校验/顺序/阳性对照）+ server 6 条（端点 + **跨层**）+ 页面判据 23
  （接线、容器缺省 hidden）；**变异 3 条全红**（去掉值校验 / 注册表排到最后 / 未知 id 当成功）。
- 样例插件 `fixtures/plugins/bash-guard-switch.ts`：一个**连真行为**的开关（打开后 agent 的 bash 被拒）。

### 2. 活体验收（2026-09-16）

重建 dist（1016.9 KB）→ 重启 serve（用户的 3000 换新构建，**没有塞演示插件**）+ 另起一个带插件配置的
临时实例（3010）→ 真浏览器打开设置面板：

| 步骤 | 实测 |
|---|---|
| 面板里出现插件行 | `#plugin-rows` 可见，行文本「拒绝 bash（插件提供）／开／关／这个开关连着决策点…」 |
| 点「开」 | 页面 segs 变 `开=true / 关=false`，且 `GET /plugin-ui` 回 **`value: true`**（两边对得上） |
| 跨层（同一进程） | 见判据 5 的用例：开关打开后同一进程的会话里 bash 的 `tool/result` 是
`插件开关：拒绝 bash`，关掉则真跑出 `plugin-ui-probe` |

**肉眼核验（2026-09-16 补上，此前只有 DOM 级）**：截图通道先前对那几个 guest 反复失败，换到**自己新建的
标签页**后正常。真画面确认两件：①插件行**与既有设置行同一套排版**（标签列对齐、同一套 seg 按钮、
note 走灰字），没有溢出或错位；②点「开」那一下画面里「开」变高亮、「关」变灰，与 `aria-pressed`
和服务端 `GET /plugin-ui` 的 `value: true` 三方一致。
**遗留的一次失败如实记**：接管用户已有的标签页时截图超时（`surface preparation timed out`），
那是通道/宿主的限制，与页面无关。

### 3. text / secret 行 + web 渲染（2026-11-20，本笔）

**起因**：社区插件（首个目标 `dsh-popo-channel`）的配置大量是非枚举值（appKey/appSecret、模型 id、目录路径），
而插件行只有 `toggle` / `select` ⇒ 插件只能把输入塞进自己的配置文件，设置页看不见也改不了。
用户 2026-11-20 拍板「需要扩」；同轮拍板桌面端吸收 dsh 社区插件（方案见 `.scratch/dsh-plugin-adaptation/README.md`）。

**同时补的一处缺口**：P6 换 React 外壳时旧页 `#plugin-rows`（`server/src/ui.ts`）被删，而新的 web 设置页
只画插件卡片、没画 `/plugin-ui` 的行 ⇒ **`/plugin-ui` 一度没有任何 UI 消费方**（端点与 server 判据还在）。
本笔把渲染补在 `packages/web/src/components/PluginSettings.tsx` 的「插件设置」区块。

**落法**：

- `packages/core/src/plugin/ui.ts`：`PluginUiKind` 加 `text` / `secret`；`PLUGIN_UI_SECRET_MAX=4096`；
  `rowProblem` 允许两种新 kind、拒绝它们带 `options`；`normalizeValue` 按 kind 校验上限（secret 允许空串=清除）；
  `viewOf()` 是行→视图的唯一出口：**secret 的 `value` 恒空**，只给 `configured`；`set()` 的返回值也走它
  （所以回执里也没有明文）。
- `packages/server/src/ui-routes.ts`：**零改动**——`POST /plugin-ui` 早就在用 `normalizeValue` 校验、
  失败分 400/404 转出，新 kind 自动被覆盖（这条是「校验只有一份」的既有收益）。
- `packages/web/src/api.ts`：`PluginUiRowData` + `fetchPluginUi` / `savePluginUi`。
- `packages/web/src/pluginUiForm.ts`（纯函数，可脱离 React 测）：kind→控件、草稿（secret 恒空）、
  上限校验（与服务端同口径）、`configured` 文案、行值文案。
- `packages/web/src/components/PluginSettings.tsx`：「插件设置」区块；toggle/select 立即提交，
  text/secret 本地草稿 + 保存（secret 多一个「清除」）；保存后**重拉**（服务端为准）。
- `packages/web/src/styles/app-panels.css`：`.plug-row*` / `.plug-input` / `.plug-select` 等样式。

**判据**：

- core `test/plugin/ui.test.ts` 新增 3 例：形状（新 kind 可注册、text 带 options 报错、未知 kind 报错）/
  值校验（text 200、secret 4096、secret 空串合法）/ **secret 不回显**（`JSON.stringify(list())` 搜不到明文，
  `set` 回执为空串，清空后 `configured=false`）。
- web `test/pluginUiForm.test.ts` 3 例：kind→控件（未知回退只读）、草稿与上限、文案（secret 只说已设置/未设置）。

**边界（如实记）**：

- 页面只是**提前**校验；服务端仍是权威（`spec/plugin-ui.md` 决策 3 的口径不变）。
- `secret` 的信任面没有扩大：插件本来就在本进程跑任意代码、拿得到自己的明文；本笔只是让**页面与回执**
  不成为第二份副本。
- 不做：自由数值、多行文本、插件行的排序/分组（见主文件 Out of Scope）。
