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
