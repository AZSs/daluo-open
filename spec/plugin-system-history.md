# plugin-system.md 的演进记录（2026-11 从 `spec/plugin-system.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


### 1. 落地（2026-09-16，本笔）

- `packages/core/src/plugin/loader.ts`：条目形状与校验、`pluginFromExports`（default/CJS）、
  `resolveEntrySpecifier`（相对/绝对/包名）、`loadPlugins`（逐条装载 + 落定审计 + 一次性抛）。
- `packages/core/src/plugin/config.ts`：`daluo.plugins.ts`（cwd → `~/.config/daluo/plugins.ts`）
  + `DALUO_PLUGINS` env 追加 + `DALUO_PLUGINS_FILE` 显式指定；TS 配置，无 YAML、无 `!!js`。
- `packages/core/src/plugin/builtins.ts` + `assembly.ts`：三条内置条目 + **三入口唯一的装配入口**。
- 三入口收编：`cli-shared.ts`（删 `applyDefaultPolicy`/`applyGuardian`）、`mcp.ts`、`server.ts`
  全部改走 `assembleDecisionContext`；结构门接管「不许再手写一遍」。
- 判据：26 条（loader 11 / config 6 / composition 3 / wiring 2 / CLI policy 4），
  **变异 5 条全红**（去 `await` / pending 静默 / 无条件取 `.default` / 基准改 cwd / 手写挂载塞回 server），
  每条还原后 md5 一致。

### 2. 真跑（2026-09-16）

配置在仓库外（`/tmp/daluo-plugin-realrun/plugins.ts`，绝对路径指向 `fixtures/plugins/tool-guard.ts`，
`config: { deny: 'bash' }`）；同一提示词（"必须用 bash 执行 echo plugin-probe"）跑两次：

| 轮 | 装配 | 日志里 bash 的 `tool/result` |
|---|---|---|
| A | 带插件（3 已装载） | `{"error":"权限拒绝：plugin 拒了 bash"}` |
| B | 无插件（2 已装载） | `plugin-probe`（真跑了） |

审计行也一并验到：`插件：policy 已装载` / `guardian 已装载` / `guard 已装载` / `插件：3 已装载 / 0 未就绪`。
**第一轮真跑其实失败了**（插件装上了但 bash 照跑）——它暴露的正是决策 8 那个短路语义，
所以那轮日志也归档在 `/tmp/daluo-plugin-realrun/archive/`，这次纠正不是推断出来的。

---

## 演进：hook 六条（`G6-69`…`G6-74`，2026-10-14 第 121 批）


**先说清本仓的形态**：我们没有「外部 hook 协议」（第三方脚本/进程），决策点是**进程内 cordis 插件**：
`tools/pre-execute`（策略）、`tools/execute`（Guardian / 插件包装）、`tools/post-execute`（后置诊断）等，
插件能**改入参**（pre-execute 返回 `input`）、**拦动作**（返回 deny/error）、**追加上下文**。
所以下面六条逐条对的是「上游那套**外部 hook 协议**」——**形态不同**，不是缺件。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G6-69` hook 可用决策阻塞动作（`exit 2` / `block` / `reject`） | **已有等价能力（形态不同）**：进程内 listener 直接返回 `{kind:'deny'}`/`{kind:'error'}` 就是「阻塞」，且是**短路**语义（policy 直接 return ⇒ 后面的 listener 收不到事件）；没有 `exit 2` 这种**进程退出码**约定（那是外部脚本协议才需要）。**触发条件**：真引入外部 hook ⇒ 那时定义「外部失败怎么映射成 deny/ask/error」三态（而不是照搬一个退出码） |
| `G6-70` hook 执行策略可配（`blocking`/`async`、`timeoutMs`、`retries`、`failureMode`） | **不做**：进程内 listener 的执行语义由**调用方**定（await 就是同步、不 await 就是旁路；超时由外层看门狗/`timeout-ladder` 管），没有「每条 hook 单独配执行策略」。**触发条件**：真出现「某个 hook 慢/失败必须单独兜」的实例 ⇒ 那时加**按 hook 的**超时与失败模式，并写清 default（fail-open 还是 fail-closed） |
| `G6-71` hook 覆盖模型调用与工具选择层（可换模型、mock 响应、在 LLM 选工具前过滤工具集） | **半在（形态不同）**：**工具面收窄**已在（角色白名单 / `registry.child()+restrict()` / 按档装配能力）；**模型调用层**没有 hook（要「换模型 / mock 响应」得改装配，不是挂一条 hook）。**触发条件**：真出现「测试要 mock 模型响应」或「按上下文换模型」的实例 ⇒ 前者走**注入 LlmClient**（测试面已有先例），后者走**角色/席位的 model 声明**（现成机制），都不必引 hook 协议 |
| `G6-72` hook 的信任模型（非 managed 的 hook 必须经用户复核并信任后才运行） | **不适用**：进程内插件来自**装配方**（产品自己或用户显式配的 `DALUO_PLUGINS`），不是从被打开的项目里**自动加载**的代码 ⇒ 没有「陌生仓库自带 hook 自动跑」这个风险面。**触发条件**：真做「从项目里加载 hook」时 ⇒ 那时必须**先复核再信任**（与 `G6-68` 的项目信任门同一处） |
| `G6-73` 外部 hook 接入（第三方脚本/协议，可改写工具入参、阻止、追加上下文） | **不做**（本仓是进程内决策点；能力面 —— 改入参/阻止/追加上下文 —— **都已在**）。**触发条件**：真出现「第三方生态要插自己的逻辑」的实例 ⇒ 那时**先定协议与信任**（`G6-72`），而不是先开口子 |
| `G6-74` hook 输出超预算自动落盘（只回填引用） | **已有等价物（形态不同）**：预算面是**工具结果**那条路（`spec/result-budget.md`：超限落盘换 `<persisted-output>` stub + 头尾预览 + 绝对路径）；hook（进程内 listener）的输出**不进模型上下文**，要么是控制信号、要么是它自己写的事件 ⇒ 没有「hook 输出超预算」这个面。**触发条件**：真做外部 hook 且它能把文本追加进上下文时 ⇒ 那时**必须**并入同一条预算与落盘机制（不新开一条） |

---

## 演进：插件**加载超时**（`G9-07`，2026-10-14 第 123 批，**真改动**）


**缺口**：`fiber.await()` 会**一直等下去** —— 插件 `apply` 里若 `await` 了一个永不落定的东西（网络、锁、
自己写的 promise），**会话启动就永远停在「正在装载」**。上游给的正是这个「竞态开关」
（默认 10s / 上限 300s / 0 关闭）。

**落法**：`loadPlugins` 的选项加 `deadlineMs`（逐条装载、失败不中断的既有纪律不变）——到时该条**如实标
`failed` 且写明「加载超时（N ms）」**，其余条目照常装载；装完仍照既有口径**一次性抛** `PluginLoadError`
（把坏行一次说清）。产品入口从 `DALUO_PLUGIN_LOAD_TIMEOUT_MS` 取（缺省 **10s**、上限 **300s**、
`0` = 关闭；**坏值 fail loud**），旋钮已登记进 `scripts/config-registry.ts`。

**如实记的边界**：超时之后那个 fiber **可能**仍会在后台落定（我们只是不再等它）；它的后续错误被吞掉
（「已经报过一次超时」不该再冒一条无人命中的拒绝）。

**判据 +2**：`core/test/plugin/loader.test.ts`（卡住的插件 ⇒ **按时**收口 <2s、标 `failed` 且 detail 含
「加载超时（60ms）」、其余条目仍 `active`；`deadlineMs: 0` ⇒ 关闭且正常插件照常装）+
`cli/test/session-setup.test.ts`（缺省 10s / 空串视作没设 / `0` 关闭 / 正好上限放行 / `-1`、`1.5`、`abc`、
`300001` 一律 **抛**）。**变异 3/3 真红**（不设超时 ⇒ 判据挂住被判超时 / 超时不点名 / 坏值不抛）。


---

## 演进：**用户插件启停**（模块 11，2026-11-04，**真改动**）


**用户定稿**：插件管理是**设置整页**（不是弹层/侧栏），要「有类似的内置插件」卡片，启停**立即生效**，
**内置插件不允许停止**。

**落法（三处，缺一不可）**：

1. **数据面**：`PluginEntry` 增 `title?` / `description?` / `kind?: 'registry'|'builtin'|'user'`（纯展示 + 分类事实，
   loader 的 `entryProblem` 逐字段校验）。内置条目（`builtins.ts`）与三条注册表（`assembly.ts`）都填了
   title/description/kind；用户条目缺省 `kind='user'`。
2. **装配面**：`resolveDecisionEntries` / `assembleDecisionContext` 接受 `disabledPlugins?: readonly string[]`，
   只对**用户条目** `{...entry, disabled:true}`——loader 既有语义「`disabled` 就不装」原样复用，条目仍在
   `assembly.entries` 里（页面要列出来、能再打开）。**内置/注册表条目永不置 disabled**：不是靠调用方守规矩，
   是装配函数里就只遍历用户段。
3. **载体面**：server 的 `GET /plugins` / `POST /plugins/toggle`（`plugin-management.ts`）+ CLI 的
   `assembleDecisionContext({disabledPlugins})` 都读同一个设置键 `plugins.disabled`（用户级；schema 已登记）。
   启停 = 写设置 + **弃掉 server 按根缓存的装配**（dispose 旧的）⇒ 下一条消息重新装载；不重启进程。

**为什么设置放 settings.json 而不是插件配置文件**：`daluo.plugins.ts` 可能随仓库分发，页面去改仓库里的 TS
既不安全也不合理；开关是**用户偏好**（与 `ui.theme` 同类），所以进用户级设置、且**不许进项目级白名单**
（项目级写入 = 拉一个仓库就停掉你的安全插件）。

**为什么不许停内置（写进服务端而不是只藏按钮）**：注册表是三条贡献面的接缝（停掉 = 页面/工具插件一起废）；
`policy` 是路径门 / 权限档 / ask 的唯一硬闸（关掉等于拆安全门）；`guardian` / `doom-loop` 是花钱与循环的兜底。
页面把开关画成锁死，**服务端直调 `/plugins/toggle` 也 403 `forbidden`**——否则「不允许」只是一句 UI 文案。
要改行为应当改它的**配置**（如 policy 的权限档），不是停掉它。

**失败/空态口径**：装配抛 `PluginLoadError` ⇒ `GET /plugins` 返回 `ok:false` + `error` + `rows`（loader 原话），
页面照抄并给重试；不返回空列表（空列表会被读成「一个插件都没有」）。贡献面归因只认与插件 id 同名的注册项，
对不上不列（见 `spec/web-ui.md` 模块 11 边界 ③）。

**判据**：core `plugin/disable.test.ts`（用户停用仍列出但标记 / 内置写进设置也不停 / 不传=不停 / 停用后
`apply` 真没跑 + 阳性对照同一份配置不停用会跑）；server `plugins.test.ts`（★ 同进程跨层：开插件开关 ⇒
bash 被拒 → 页面停用 ⇒ 同一 serve 下一轮 bash 真跑 → 再启用恢复；内置 403 且设置文件不写；失败原话；
未认证 401）；web `pluginPageText.test.ts`。**变异核对**：把 `resolveDecisionEntries` 的用户过滤改成「所有条目」
⇒ 内置不可停判据红；把 reload 去掉 ⇒ 跨层「停用后下一轮放行」红（旧装配还在）。

## 演进：插件长连接在 dispose 之后仍建 socket（2026-11-25，真缺陷）

**现象**：`daluo tools` 把工具目录打完、`plugins.dispose()` 也 await 完了，进程**不退出**（`timeout 15` ⇒ exit 124）。
`run` / `chat` / `ls` / `doctor` 都正常退出——它们活得久，连接早已建好、`stop()` 时关得掉。

**定位（三层排除）**：
1. 空 `HOME`（不加载用户插件）⇒ exit 0；只装 `popo-channel` + 真实 `popo-channel.json`
   （`enabled:true`、`transport:long-connection`）⇒ exit 124 ⇒ **是插件，不是宿主**。
2. `tools.ts` 已 `await plugins.dispose()`，`DecisionAssembly.dispose` 就是 `ctx.fiber.dispose()`
   ⇒ **不是忘了 dispose**。
3. `PopoLongConnection.connect()` 在 `await api.getOnceToken()`（一次真网络往返）**之后不重查 `stopped`**
   ⇒ 一次性命令（几十毫秒）在 token 落定前就 dispose，token 迟到时照样 `createSocket()`：这个 socket
   从此没人负责关闭，它 ref 着事件循环，于是「活干完了也不走」。

**为什么加代次而不只补一个 `if (this.stopped) return`**：设置改完会走 `stopRuntime() → startRuntime()`，
`start()` 把 `stopped` 重置成 false ⇒**只查 `stopped` 挡不住「上一轮的迟到 token」**（那会儿 `stopped` 已经是 false，
但那个 token 属于另一轮连接）。所以 `start()` / `stop()` 各推进一次 `代次`，`connect(代次)` 在 await 前后都比对：
对不上就作废，一个 socket 都不建；重连定时器也带同一代次。

**判据**（`packages/plugin-popo-channel/test/long-connection.test.ts`，2 例）：
① stop 落在 token 未落定 ⇒ 迟到 token 不建 socket（修前红：真建了 1 个）；
② stop 后立刻 start（重配）⇒ 上一轮 token 不建、只有新一轮建（修前红：旧 token 先建了一个）。

**真机复验**：修前（旧 dist）`daluo tools` exit 124；修后源码入口 `timeout 25 node packages/cli/src/run.ts tools`
exit 0，重建 dist 后同一命令 exit 0。

**同类先例**：`postmortem/0011`（后台任务用 libuv 句柄替进程决定寿命）——本笔是它的插件版：
**句柄的寿命要跟着生命周期走，而不是跟着「谁最后创建了它」走**。
