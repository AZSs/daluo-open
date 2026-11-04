# 插件体系（宿主侧）：从配置装插件，且**看得见谁没装起来**

> 状态：**proposed（2026-09-16）**。用户 2026-09-16 拍板：**否掉「送第三方浏览器代码进页面」**，
> 页面扩展走声明式 + 同源片段；同时**把宿主侧插件体系从 `spec/compat-sirius.md` 施工队列 7 的
> 「② 排低」提上来先做**——它是那两条合法 UI 扩展路线的共同前置（原话：「行，听你的，记录一下好了，然后开始实现」）。
> 三态口径与边界见 `spec/web-desktop.md` 三态登记 §③ 第 3 条。
> **红线沿用 `spec/decision-points.md`**：插件 = **cordis 插件**，不引第二套 DI、不自实现分发器。

## Problem Statement

今天「加一块能力」只有一条路：**改 `packages/` 里的源码**。而且装配面已经**真实漂移过**：
`packages/core/src/agent/assembly.ts` 的头注记着 server 的手写版缺 LSP/MCP 工具、不认 `DALUO_SEARCH_INDEX`、
记忆只 restore `projects` 漏了 `global`。同源的决策点装配也是三份各写各的：

| 入口 | 装配了什么 | 证据 |
|---|---|---|
| CLI/chat | `applyDefaultPolicy` + `applyGuardian` + `applyPostExecuteDiag` | `packages/cli/src/cli-shared.ts:200-213` |
| HTTP server | **内联** `decision.on('tools/pre-execute', createPolicy({...}))` + 同两个 | `packages/server/src/server.ts:530-540` |
| MCP | 只有 `applyDefaultPolicy` | `packages/cli/src/mcp.ts:47` |

工具面有 `assembleTools`（唯一入口，防漂移），**决策点面没有**。这块要补两件事：①**配置驱动的装配**
（不改源码就能加能力）②**一个入口同源**（三份变一份）。

## Solution

### 领域语言

**插件（plugin）**：一个 cordis 插件——`apply(ctx)` 函数，或 `{ name, inject, apply }`。**不新造概念**：
它的能力面就是 cordis 已有的（服务、`ctx.on` 决策点、fiber 生命周期与 disposer）。本仓已有的
`applyDefaultPolicy`/`applyGuardian`/`applyPostExecuteDiag` 本身就是插件形状，只是被硬编码调用。
_Avoid_: 插件描述符 DSL、插件注册表（cordis registry 已是）、`plugin.json`。

**条目（entry）**：配置里的一行 `{ id, name|plugin, config?, disabled? }`——「要装哪个插件、给它什么参数」。
与上游 `cordis-plugin-loader` 的 patch row **同形**（`id/name/config/disabled`），将来要加分层/补丁不用改形状。
_Avoid_: 把 config 塞进 `name` 字符串（`"path?x=1"` 那种）。

**落定审计（settlement audit）**：装配完成后逐条判定 `active / failed / pending` 并汇报。
_Avoid_: 「进程起来了就算装上了」——见决策 5，cordis 的 PENDING 是静默的。

### 决策 1：条目的 `name` **或** `plugin`，解析规则两条

```ts
export interface PluginEntry {
  id: string                          // 必填：审计与报错都要能指名道姓（重复 = 报错，不静默覆盖）
  name?: string                       // 从模块装载：'.'/'..' 开头 → 相对配置文件目录；否则包名
  plugin?: Plugin                     // 已经在手：进程内工厂（内置条目与测试用）
  config?: unknown                    // 交给 ctx.plugin(plugin, config)
  disabled?: boolean                  // 留位不装（阳性对照：同一行打开就装）
}
```
`name` 与 `plugin` **恰有其一**（都没有/都有 = 配置错，报错）。

- **相对路径**：`new URL(name, baseUrl).href` → `import()`。`baseUrl` = 配置文件所在目录（
  `DALUO_PLUGINS` 直接给的 spec 则以 cwd 为基准）——这样插件与配置的相对位置是稳定的，
  不像上游那样必须靠 Node internals 才能从任意 `baseUrl` 解析裸名（`tree.ts:144-162` 的 `internal.import`）。
- **绝对路径**：转 `file://` URL。**这条路是真跑补上的**：`import('/abs/x.ts')` 在 Node 里不是"绝对文件"，
  它会被当**裸包名**去找包而失败——插件放在别的目录时这是最常见写法（真跑配置里就撞过）。
- **包名**：`import(name)`，走 Node 自己的解析（从本包出发）。**边界（slice 1 如实记）**：仓库外的插件包
  若不是本仓依赖，`import(name)` 解析不到 → 用相对路径。要支持"任意 npm 包当插件"得引入上游那套
  Node internals 或自建 resolver，那是另一笔（见 Out of Scope）。

### 决策 2：配置是 **TS 模块**，不是 YAML——且**不做 `!!js`**

`daluo.plugins.ts`：`export default PluginEntry[]`（也接受 `{ entries: [...] }`）。
发现顺序：`DALUO_PLUGINS_FILE` 指定的文件 > `<cwd>/daluo.plugins.ts` > `~/.config/daluo/plugins.ts`。
另加 `DALUO_PLUGINS` env（逗号分隔 spec，等价于只带 `id`/`name` 的行）——与既有 `DALUO_MCP_SERVERS`/
`DALUO_LSP_SERVERS` 同一习惯；env 行**追加在文件之后**，id 撞车按重复报错。

**为什么不 YAML**（这是与上游最大的一处减法，逐条有据）：
1. 上游 include 的 `.ts` 分支是**死代码**（`include/src/index.ts:27-33,240-265`：扩展名白名单只有
   `.json/.yaml/.yml`，`await import()` 那个分支到不了），它的配置文件**只能是数据**，
   结果配出 `!!js` 这种标签，靠 `new Function('ctx','expr','with (ctx) { return eval(expr) }')` 求值
   （`loader/src/config/utils.ts:5-9`）。
2. 在一个**握着 bash 与写文件权限**的进程里，「配置即代码执行」这条面我们不接受——配置是数据，代码是代码。
   TS 配置模块同样是代码，但它是**显式的插件来源**（与 `name` 指向的模块同一性质，可审计、可 `--check-erasable`），
   而 `!!js` 是**藏在数据里的**执行。
3. 本仓「源码直跑」已是既定事实（`spec/tech-stack.md`，`.ts` 由 Node type-stripping 跑），
   TS 配置不需要新依赖（YAML 要 `js-yaml`）、类型可查、无转义层。

### 决策 3：装载循环 = 上游那 5 行；其余全是上游为**规模**付出的机器

每条 entry：`import(name)`（或取 `plugin`）→ `unwrapExports` → `ctx.plugin(plugin, config)` → `await fiber.await()`。
上游 loader+include 约 1300 行，是因为它是「**带热重载与写回的配置文件编辑器**」：
`EntryTree`/`EntryGroup` 的树操作、`applyEntryPatches` 的分层补丁、HMR 的模块缓存手术、
`$DSH_HOME` 与 bundle 双锚点解析——这些都服务于 268 个包、多套 surface 组合、以及一个能在线开关行的 Web 页面。
我们 5 个包 + 一份配置，**不引这些**（逐项理由见 Out of Scope）。

一处**必须保留**的上游细节：`unwrapExports`（`export default` / CJS interop / `__esModule` 分支）。
漏了它，写 `export default function` 的插件会以「导入成功但 `ctx.plugin(undefined)`」的形式**静默失败**。

### 决策 4：`id` 是**审计的身份**，重复即报错

`id` 必填（上游可自动生成 8 位 hex）。理由：本仓的报错一律要能指名道姓（同 `spec/` 里
「不静默、要如实说」的一贯口径）；生成 id 会让「配置里哪一行坏了」这句话失去主语。
重复 `id` = 配置错误（fail-loud），不静默后写覆盖先写。

### 决策 5：**落定审计**是这个能力的一半——因为 cordis 的 PENDING 是静默的

cordis 的 fiber 在注入的服务缺席时停在 `PENDING`，而 `Fiber.await()` 的实现是
「等到没有 inertia 就返回」⇒ **PENDING 的 fiber `await()` 立即返回、且不抛**。上游为此专门写了
`assertEntriesActivated`（`packages/boot/app-boot/src/index.ts:722-755`），甚至因为上游 `FiberState`
是 `const enum` 而不得不**硬编码数字镜像**；`spec/web-desktop.md` 三态登记也踩过同型的坑。
我们的 fork 已把 `FiberState` 改成运行时对象（`packages/cordis/src/fiber.ts:148-156`）⇒ 直接 import 即可。

审计输出三态（每条 entry 一行）：

| 状态 | 判据 | 处理 |
|---|---|---|
| `active` | fiber 在且 act | 静默 |
| `failed` | import 抛 / apply 抛 | **抛出**，消息带阶段与身份：`<id> (<name>)：<import\|apply> 失败：<原因>` |
| `pending` | fiber 存在但未 act | **抛出**，并列出缺哪个服务：`entry <id> (<name>): pending (waiting for <svc>)` |

**为什么 pending 也要抛**：把服务名写错的插件，今天会得到一个「进程照常起、什么都没做」的世界。
**逐条装载、失败不中断、最后一次性抛**（与上游 `assertEntriesActivated` 同款取舍）：一次启动就能看到所有坏行，
而不是修一条、重启一次——但**成功行的状态仍然记录**（`PluginLoadError.rows`），别因为别人坏就整份丢掉。
**不做的**：不重试、不超时、不降级（上游也没有）——插件装载失败就是启动失败，早说早好。

### 决策 6：三入口同源——把既有的三条硬编码装配收编成内置条目

`packages/core/src/plugin/builtins.ts` 导出工厂（policy / guardian / after-edit-diag），
三个入口从**同一份** `defaultDecisionEntries({...})` 装配，各自只给参数（cwd、llm、probe、profile）。
判据：三个入口不再各自出现 `createPolicy` / `createGuardianListener` 的字面调用（结构门），
且既有的 policy/guardian/diag 用例**行为不变**（它们是在测行为，不是测装配方式）。

### 决策 7：插件**进得来**，就要**说得清自己是谁**

审计通过时打一行 summary（`插件：3 active / 0 failed / 0 pending`）到 stderr（CLI 面）与日志。
理由同决策 5：可观测性是这一半能力的目的；`DALUO_PLUGINS_QUIET=1` 可关（测试里用）。

### 决策 8：装配顺序 = **语义**（waterfall 短路；真跑纠正过一次）

cordis 的 `waterfall` 是**短路链**：listener 调 `next()` 才继续，**直接 `return` 就停链**
（`packages/cordis/src/events.ts:238-246`：`next` 取下一个 listener，没有则走 innermost fallback；
listener 的返回值就是链的结果）。而 `createPolicy` 正是**直接 return** 的。

**所以顺序写死为：用户插件在前，内置条目在后**（`assembly.ts`）。理由与代价都实测过：

- **反过来排（内置在前）会让用户插件静默失效**——2026-09-16 真跑：审计打印「guard 已装载」，
  bash 却照常执行；最小实验把原因钉死：两个 pre-execute 监听器，先注册的那个直接 return 后
  **被调用的 listener 只有 `["policy"]`**，第二个根本收不到事件。
- **当前顺序下两条都成立**：用户插件想拦就拦（deny 短路，比策略更严）；想放行必须 `next()`，
  链交给 policy ⇒ 逃逸/危险命令照旧被拒。

**契约（要写给插件作者看的话）**：在 `tools/pre-execute` 上**放行请 `next()`，不要自己 `return allow`**
——直接 return 会让 policy 收不到这次调用（等于替用户把策略关了）。
判据把它钉住：`packages/core/test/plugin/composition.test.ts` 三条（用户插件 deny 生效 / 放行后 policy 仍收紧 /
「注册在直接 return 的 listener 之后收不到事件」这条**已知语义**本身也断言一次）。

## User Stories

1. 作为使用者，我想在 `daluo.plugins.ts` 里加一行指向我自己的插件文件，就能让 `daluo chat` 多一条
   `before/request` 拦截（比如强制某个模型），**不必碰 packages/ 里的源码**。
2. 作为插件作者，我想写 `export default { name: 'x', inject: ['x-service'], apply(ctx) {...} }`，
   在我注入的服务缺席时**启动就报错并告诉我缺哪个**，而不是进程起来后什么都不发生。
3. 作为维护者，我想让 CLI / server / MCP 三个入口的决策点装配**同源**，以便再现「各处手写一份」的漂移
   （它已经发生过一次，见 Problem Statement 表）。
4. 作为维护者，我想在配置里写错一个路径时得到 `failed to import plugin entry policy (./nope.ts): …`，
   而不是一个静默少了一块能力的进程。

## Testing Decisions

1. **真插件装载（happy path）**：fixture 插件目录（**在 `packages/` 之外**）里的 `.ts` 插件，
   以相对路径进条目 → 断言它注册的服务/监听真的在（`ctx.get`/事件触发），且审计报告 `active`。
   **阳性对照**：同一条目 `disabled: true` → 服务不在、审计报告 0 active。
2. **失败三态各一条**：路径不存在（import 阶段）／`apply` 抛（apply 阶段）／`inject` 不满足（pending）。
   断言：抛出**且消息含 entry id 与 name**；pending 那条还要含缺失的服务名。
   **变异**：①去掉 `await fiber.await()` ⇒ apply 抛的那条不再报错（证明落定是承重的）；
   ②pending 分支改成静默 ⇒ pending 用例转红。
3. **`unwrapExports`**：`export default function` / `export default { apply }` / CJS
   `module.exports = fn` 三种形状各一条。**变异**：去掉 default 解包 ⇒ `export default function` 那条转红。
4. **`name` 解析两条路**：相对配置文件目录（配置在别处、插件在别处，证明基准是配置文件不是 cwd）；
   包名（用本仓已有包，如 `@daluo/core` 的一个导出面）。**变异**：基准改成 `process.cwd()` ⇒ 相对路径那条转红。
5. **配置来源与合并**：文件 + `DALUO_PLUGINS` env 追加；重复 `id` → 报错（不静默覆盖）；
   `name` 与 `plugin` 都给/都不给 → 报错。
6. **收编不改行为（决策 6）**：三个入口的决策点装配同源——结构门断言 `server.ts`/`mcp.ts`/`cli-shared.ts`
   不再出现 `createPolicy`/`createGuardianListener` 的直接调用；既有 policy/guardian/after-edit-diag 用例全绿。
7. **真跑（交付判据）**：`DALUO_PLUGINS_FILE=<配置>` 真起一次 CLI（真 provider），插件的
   `tools/pre-execute` 拒绝**在会话日志里看得见**（日志是唯一真相）——不是"单元测试说它被调用了"，
   更不是 stdout 自述。**并配反向真跑**：不设该 env 时同一提示词下该拒绝不出现（否则「生效」不可证伪）。
   实测（2026-09-16）：带插件那轮 bash 的 `tool/result` 是 `{"error":"权限拒绝：plugin 拒了 bash"}`，
   无插件那轮同一条 `tool/result` 是 `plugin-probe`（真跑了）。
8. **结构门（决策 6）**：三个载体源码里**不得**再出现 `createPolicy(` / `createGuardianListener(` /
   `applyPostExecuteDiag(` / `applyDefaultPolicy(`，且都必须出现 `assembleDecisionContext(`
   （`packages/core/test/plugin/wiring.test.ts`，**自带阳性对照**：把一段手写挂载喂给检测器必须命中）。

## Out of Scope（不做，附理由）

1. **分层与补丁**（上游的 `applyEntryPatches` / `dsh.bundle.patch` / `--patch` / `$DSH_HOME/cordis.patch.yml`）：
   服务于「多个 bundle 跨 surface 组合 + 仓库外插件按 id 覆盖上游行」。我们一份配置文件，改就是了。
2. **热重载**（`cordis-plugin-hmr`、chokidar、模块缓存手术）：它要 Node internals（`--expose-internals`）、
   且是给"改 harness 源码的人"的开发回路。**重启进程**是 v1 的答案（会话真相在 JSONL，重启不丢）。
3. **组 / 隔离域**（`group: true`、`isolate`/`intercept` 的 realm）：服务于「按会话挂载不同的 agent 预设」。
   需要时再加，形状已经兼容（entry 里加一个 `group` 即可）。
4. **写回配置**（`Include.write` 的原子改文件 + EACCES 重试 + 串行队列）：那是「应用自己持久化行的开关」，
   我们现在没有在线开关行的 UI。
5. **Node internals 解析**（`internal/modules/esm/loader`、`node-addon-require-builtin`）：只为
   「从任意 baseUrl 解析裸包名」与 HMR。**代价如实记**：仓库外的**包名**插件暂时装不了，用相对路径。
6. **YAML 与 `!!js`**：见决策 2。
7. **`scanRoster` / `dsh.configTrees`**：上游那是**打包期**（VFS 镜像）收集插件依赖闭包用的，
   不是运行期发现——我们核实过它在运行期没有消费者，故不照抄这个形状。
8. **页面侧插件面**（声明式 seam + 同源片段）：**已落（2026-11-02）**。分两条：
   ①声明式设置行（`spec/plugin-ui.md`：插件交数据 + 宿主侧行为，内置渲染器画）；
   ②页面侧接缝（`spec/plugin-page.md`：同源脚本 / 素材挂载 / 动态 JSON；用户授权修订了
   「不送第三方浏览器代码」的旧拍板，边界与信任论证见该 spec）。仍不做 dsh 式客户端插件体系。
9. **工具贡献接缝**：`ToolRegistry` 是**普通类**（`spec/tool-registry.md:12`：不是 cordis Service，
   per-run 新建、与 fiber 生命周期错位）——所以"插件注册工具"不是本笔顺带能给的，
   它要在那层做个显式的注册服务，见「演进」。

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
