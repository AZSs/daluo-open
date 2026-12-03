# 工具注册表 + 元数据声明（对齐上游 dsh/sirius-base）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。用户指出 daluo 工具不该散点 if + 手工装配，应走注册表。实读参考项目（deepseek-harness `ToolRuntime`、sirius-base `ToolCapability`）后对齐其核心语义，但按 daluo 实际需求做「元数据归类」（参考项目本身无 readOnly 字段，权限靠 sandbox 模式 + 审批策略分散——daluo 把差别集中成显式元数据，更优）。

## Problem Statement

daluo 工具面随工具对齐变宽（6→13 个），dispatch 层开始**按工具名 if 链退化**（policy 5 处 + file-gate 5 处 + tool-dispatch 4 处 + request-step 2 处 + runner 装配 3 处）。根因：缺「注册表」（散点手工装配）和「元数据」（if 链判名）。本重构补齐两者。

## 核心裁决

1. **契约零改动**：`tool/result.output` 已 `z.unknown()`，注册表/元数据是进程内运行态（原则①豁免）——不动 schema/fold/session-event.md。
2. **ToolRegistry 用普通类**（非 cordis Service）：它是「工具名 → 定义」的状态，非 DI 分发器；per-run 新建，与 cordis fiber 生命周期错位。决策点走 cordis 事件（②），注册表走普通类——职责分离，防「DI 渗透成结构依赖」。
3. **scope = prototype 链 Map**（主/子代理两层），nearest-wins 由链自然得出；`restrict` 跨祖先链相交（子层排除继承的 subagent）。不搬完整 ScopedLayers（own-layer 豁免/presentAs 无消费方）。

## 元数据字段（Tool 接口，均不喂 LLM）

| 字段 | 类型 | 消费方 |
|---|---|---|
| `readOnly` | `boolean`（**必填**） | policy read-only gate（强制显式声明副作用） |
| `pathScoped?` | `boolean` | policy 路径逃逸/ask-paths/相对重写 |
| `fileAccess?` | `{op:'read'\|'write'\|'edit'}` | file-gate 三态 + dispatch 切片/后置诊断 |
| `shell?` | `boolean` | policy bash 专支 |
| `capability?` | `'memory'\|'todo'` | request-step 行为模块装配 |
| `isConcurrencySafe?` | 谓词（**预留**） | 批 5/6 并发分组（本基不接线） |
| `timeoutMs?` | number（**已接线**，见下） | `executeCall`：`tool.run` 的 dispatch 级截止 |
| `concludesTurn?` | `true`（**2026-09-14 新定义**，见下） | `tool-dispatch`：本批含该工具 → 走向 `end`（回合结束） |

**不定义**（避免厨房水槽）：`sideEffect` 细分类 / `kind` 枚举（readOnly 二态已覆盖）、`outputSchema`/`render`（to-llm 统一 JSON.stringify）。

### 演进：`concludesTurn` 接线（2026-09-14）

**改判**：原写「daluo 工具循环固定回 request」——**前提被实测推翻**：`exit_plan_mode` 调了之后
回合**照跑**（tool/result 返回计划文本，模型继续探索），于是「交计划」在协议上**没有任何后果**。
上游六家的 plan 出口（`ExitPlanMode`/`plan_exit`/`submit`）要么**阻塞问用户**、要么**结束回合**
（codex 输出 `<proposed_plan>` 后回合即结束，`turn.rs:2084`）；**没有一家是「翻个状态继续跑」**。

**定义**：`Tool.concludesTurn?: true`——**调用它即结束本回合（run 收尾）**。语义与消费：

- `tool-dispatch`：批内**任一** call 命中 `concludesTurn` 工具 → 执行与 append 照常（同批其它调用不丢），
  但出口走 `{ next: 'end', reason: 'turn-concluded' }`，并把该工具的产出记入 `ctx.turnConclusion`。
- `runner`：若本 run 因 `concludesTurn` 结束 → **reply 取该产出**（而不是最后一段 assistant 文本——
  实测中模型可能全程零文本），并置 `stopReason`。**首例映射**：`exit_plan_mode` → `'plan-submitted'`
  （单一处映射表，用 `names.ts` 常量，不散落字面量）。
- **不加**「模型可自选结束」的通用能力：只有显式声明 `concludesTurn` 的工具才有此效果。

## 演进：`timeoutMs` 接线（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## ToolRegistry（agent/tool-registry.ts）

```ts
export class ToolRegistry {
  constructor(parent?: ToolRegistry)
  register(tool, dispose?) => disposer     // 附外部资源回收（lsp/mcp close）
  registerMany(tools, dispose?) => disposer
  get(name) => Tool | undefined            // nearest-wins + restrict 跨链相交
  has(name) => boolean
  resolveName(raw) => string | undefined   // 模型写的名字 → 规范名（`T-05`，见下节）
  list() => Tool[]                          // 本层 + 父层未遮蔽，经 restriction 过滤
  schemas() => LlmToolDef[]                 // 模型面白名单：仅 name/description/parameters
  restrict(filter)                          // 本层可见性过滤（跨祖先链相交）
  child() => ToolRegistry                   // 子层
  disposeAll()                              // 收口 disposer
}
```

- **模型面白名单**：`schemas()` 只投 name/description/parameters（对齐 dsh `schemaOf`），元数据/run/maxResultSizeChars 一律不过墙。
- **子代理 scope**：单层防递归当前靠「subagentTools 不含 subagent + 子 run 不 enableSubagent」实现；`child()`/`restrict()` 接口已就位并测试（restrict 跨链相交），**生产未接线**——预留批5 异步 subagent 再上。

### 工具名归一（`T-05`，2026-12-03）

模型带着别的 harness 的先验写名字（`Read`/`Bash`/`Task`/`TodoWrite`）。入口做**一次**归一，
顺序在 `ToolRegistry.resolveName`：

1. 精确名；
2. 本仓旧名（`read_file`→`read`，见 `规范工具名`）；
3. **大小写不敏感，且可见工具里恰好一个命中**（`Read`→`read`）；
4. 跨 harness 别名（`agent/tool-aliases.ts`，表中键统一小写：`TodoWrite`→`todo_write`、`WebFetch`→`web_fetch`、`Task`/`Agent`→`subagent`、`KillShell`→`task_stop`…）。

**为什么第 3 层在第 4 层之前**：若某天真的注册了 `task` 工具，模型写 `Task` 应指向 `task`（名字字面如此），
不能因为别名表里有 `task`→`subagent` 就把它抢走——那是「猜错另一把真实工具」。

三条硬约束：

- **歧义不猜**：同层同时注册了 `read` 与 `Read` 时，第 3 层直接放弃（返回 `undefined`，落「未注册工具」），
  不再用别名兜底。
- **可见性优先**：统一按 `list()` 的可见集合判定，`restrict()` 不放行的名字不能因为「能归一」就变得可用。
- **不做模糊匹配**：没有编辑距离、没有前缀猜测——猜错会静默执行另一把工具，比报错危险。

归一发生在 `request-step` 构建 tool-call 块时（派发与 policy 之前，**单一入口**）：能归一的调用，
规范名进日志（下游按名比对的子系统才一致），原始拼写写 `rawToolName`（见 `spec/session-event.md`）；
**认不出的名字不改写**，照旧落「未注册工具」。

同一套规则（`resolveToolName(raw, 可见名清单)` 纯函数版）也用于**模型给的工具子集列表**：
`subagent({tools})`、`workflow` 的节点 `tools`、REPL 脚本里的 `tools.<name>`。认不出的名字按各自旧行为处理
（子代理：显式名单里不认识的就给零个，**不回退全量**；workflow：报错点名；REPL：可读错误）。

**同一套归一也必须用在「按名字决策」的规则侧**（`T-05`）：

- `permission.rules` 的匹配（`permission-rules.ts` 的 `同一个工具`）：规则名与调用名**双向**归一，
  否则用户写的 `deny Write` / `deny Task` 会在归一后的调用上静默不命中——deny 是自动放行之前的最后一道。
- 外挂钩子的 `匹配`（`hooks/external.ts` 的 `matchesTool`）：同样双向归一，不模糊匹配。
- 插件撞名守卫（`plugin/tools.ts` 的 `mergeTools`）：按**等价类**判冲突（大小写/旧名/别名任一方向能归一即冲突），
  否则一个叫 `Read` 的插件工具会让模型按 cc 习惯写的名字精确命中它。
- 用户配置里的工具名单（`DALUO_TOOL_GROUPS`、agent 档的 `tools`）：按装配目录归一（旧名/别名/大小写），
  否则配置会因拼写差异被误判成「不存在的工具名」。

**边界**：这里只归**名字**，不翻译**参数名**——Claude Code 的 `Read({file_path})` 归一到 `read` 后仍会因
本仓 schema 只认 `path` 而参数校验失败（**响亮**失败，不是静默错执行）。

## Testing 判据

`tool-registry.test.ts`：register/get/has/list/unregister；schemas 投影只含三字段（元数据/run 不过墙）；
scope 链 nearest-wins；restrict 过滤继承面（子层排除父层 subagent）+ 跨链相交；disposeAll 调全部 disposer；
**`resolveName` 8 条**（精确优先于别名 / 大小写 / 旧名 / 别名 / 歧义 / 未知 / restriction）。

## Out of Scope

`isConcurrencySafe` 接线（谓词仍预留；批并发**上限**已接线——见 spec/parallel-tools.md 演进节）；
完整 ScopedLayers（own-layer 豁免/presentAs/restrict 跨链—已做跨链相交）；cordis Service 化注册表；sideEffect 细分类/kind/outputSchema/render。
（`concludesTurn` 已于 2026-09-14 接线，见上「演进」节。）
（`timeoutMs` 已于 2026-09-14 接线，见上「演进」节。）

## 演进进度（2026-09-10）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 装配面同源（2026-09-13：消除 CLI/server 两份装配）

**三层各司其职**（不是重复劳动）：

| 层 | 谁写 | 何时 | 作用域 | 唯一职责 |
|---|---|---|---|---|
| `tools/index.ts` 的 `daluoTools` | 核心作者 | 编译期静态表 | 全集（基线） | 声明「基线有哪些」——宿主不必手搓清单 |
| `ToolRegistry` | `AgentRunner.run()` | **每次 run 一个实例** | 本次 run 的可见面 | 作用域 + **收窄**（`child`/`restrict`，子代理与验证者的工具面靠它——那是安全边界）+ 生命周期 |
| `assembleTools()`（`agent/assembly.ts`） | 宿主入口 | 每次会话 | 产品装配面 | 把**环境**（env/LSP/MCP/技能/索引）翻译成能力族 |

**为什么装配必须同源**：CLI（run/chat/tui）、HTTP server、MCP server 都要「同一份装配」——
各写一份必然漂移，而它已经真实发生过：`packages/server/src/server.ts` 原有一段手写的
`buildTools()`，注释写着「对齐 CLI assembleTools」= **靠人肉对齐**，实际缺三项：
- **没有 LSP 工具、没有 MCP 工具**（CLI 都有）
- 自建 `SessionIndex`，**不认 `DALUO_SEARCH_INDEX=off`** 开关
- 记忆只 restore `projects`，**漏了 `global`**（CLI 是两者都有）→ HTTP 下 recall 少一半

**修法**：`assembleTools` 移入 core（`agent/assembly.ts`），路径约定移入
`session/project-paths.ts`、MCP 装配移入 `mcp/assembly.ts`；CLI 转出兼容，**server 改调同一份**。
server 的装配**懒建一次、进程级复用**（保留「跨请求不重建 sqlite 连接」的原语义），
`close()` 一次关齐 LSP/MCP/索引；后置诊断改用装配面自带的 probe（宿主显式注入优先）。

**回归测试**：`server-assembly.test.ts` 新增 1 例——`DALUO_LSP_SERVERS` 配了就必须在 LLM 请求的
工具面里看到 `lsp`（变异验证：把 server 的 `enableLsp` 关掉 → 该例转红）。

## 统一执行态（agent/task-status.ts，2026-09-13）

**问题**：同一种东西（异步任务的执行态）在四处各有一套词表，而且互相打架——
`background.ts` 的「停了」叫 `stopped`、「失败」叫 `error`；`async-agent.ts` 的「停了」也叫 `stopped`
但「失败」叫 `failed`；`team/service.ts` 的成员运行态「被停」叫 `interrupted`。于是**每个渲染点各写一份
中文映射**，语义对齐靠人记。**真实后果（已修）**：`member_result` 的分支只列了 `running/failed`，
其余一律「已完成」——被 `interrupt_agent` 打断的成员因此被报成**已完成**。

**做法**：

- **统一执行态只有四个**：`running | completed | failed | cancelled`。「被主动停」的三种写法
  （`stopped` / `stopped` / `interrupted`）收敛到 `cancelled`，「失败」的两种写法（`error` / `failed`）收敛到 `failed`。
- **两层分开**：成员的 `idle/provisioning/released` 是**编制态**（花名册维度），**不进**本词汇——
  把编制与执行混进一个枚举，正是原来「一个成员挂两个 status」的混乱来源。故 `team/service.ts` 现显式分成
  `MemberLifecycleStatus` 与 `MemberRunStatus` 两个命名类型。
- **穷尽映射由编译器保证**：每个来源写成 `Record<来源状态, TaskStatus>`——来源新增一个字面量就是**编译错误**
  （变异验证：删一个映射键 → typecheck 报 1 个错），而不是运行时漏判。
- **文案单一来源**：`TASK_STATUS_LABEL` + `statusLabel()`；渲染点（`task_output`、`member_result`）不再各写映射。
- **workflow 节点结果**（`WorkflowEndSchema` 的 `completed/failed/skipped`）**有意不纳入**：
  它是 DAG 节点的**结果**而非有生命周期的任务，且 `skipped`（未执行）≠「被停止」，硬映射会逼出误导标签；
  真要统一展示时再定第五个态或专用标签。它的字面量在**事件契约**里，改契约要按红线先改 spec + 测试。
- **未做（下一步，需决策）**：**统一轮询入口**（今天仍是 `task_output` / `subagent_query` / `member_result`
  三段各自轮询）。它改的是**模型面工具**（新增/归一工具 + 提示词），属行为变化，故与本次的「结构统一」分开。

**Testing 判据**：`agent/task-status.test.ts` 8 例（映射键完整 / 语义逐条对齐 / 值不越界 / 标签齐备 /
`isTerminal` / ★`memberRunProse` 回归钉子「被中断 ≠ 已完成」）。**变异验证**：①`interrupted` 映射回
`completed`（旧行为）→ **2 条红**；②删一个映射键 → **编译期 1 错**（比运行时更早）。

## 归一查询：`task_list` 是异步任务的唯一入口（2026-09-13）

**问题**：异步任务的**查询**被切成四段——`task_output`（bash 后台）/ `subagent_query`（异步子代理）/
`member_result`（后台成员），各自一套状态词表、各自一段提示词。同一件事（「那个任务怎么样了」）
在不同工具里用词还不同；模型要盯异步产物得先记住「哪类任务用哪个工具」。

**做法**：`task_list`（`agent/tools/task-list.ts`）一个入口两种用法——

- 不带参数：列出全部异步任务（三类来源汇总），**运行中在前**，每条 `[kind:id] 状态 · 摘要`；
- 带 `task=<kind>:<id>`（id 从列表抄）：返回该任务明细——bash = 全量输出 + exit code；
  子代理/成员 = 最终 reply。

**装配**：由 **runner** 注册（不是 `daluoTools`），因为要按**可用来源**装配——bash 始终有；
子代理源随 `enableSubagent`、成员源随 `enableTeam` 回填。这与本文件既有纪律一致：
**不注册「查不到任何任务」的死工具**；`daluoTools` 随之去掉 `task_output`（bash 的查询并入 task_list）。

**同时删除**：`task_output`（并入）、`subagent_query`（并入）、`member_result`（并入）三个工具与
它们的状态文案映射（统一走 `api` 层的 `task-status.ts`）。提示词三处同步（系统提示的 bash 后台段、
`SUBAGENT_PROMPT`、`TEAM_PROMPT`）。

**没归一的部分（有意）**：**「停」仍是三种**——`task_stop`（bash）/ `subagent_stop` /
`interrupt_agent`（成员）。停不只是「发个信号」：成员的 interrupt 带 **Lead 授权**与
「可再唤醒、不记失败」的语义，硬归一会把授权判据和语义一起抹平。查询无此顾虑，故先归一查询。
（`wait_agent` 阻塞等待、`subagent_send` 续写、`list_agents` 看编制态，语义各自独立，保留。）

**Testing 判据**：`agent/task-list.test.ts` 10 例（三类同列且状态用统一词表 / 运行中在前 / 摘要 /
明细按 kind 分派 / ★成员被中断不得显示「已完成」/ 不存在的 id 给提示 / 缺 kind 前缀与未知 kind 给可行动错误）。
**变异验证**：①列表漏掉成员来源 → 2 条红；②成员明细回退成「已完成」兜底（旧 bug 形态）→ 1 条红。

## 演进：**工具名不许硬编码**（2026-09-14，用户裁定 + 结构门落地）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 演进：`present`——工具自己的呈现元数据（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 演进：`external`——「跨不跨出这台机器」（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 演进：模型可见的**耗时头**（2026-10-14，`G2-63`）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 演进：工具目录由**真实 boot** 导出（2026-10-14，`G2-26`）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 一次自我否决：动态判据是**假绿**

第一版写的是判据（不是闸）：装配两次，逐工具比较 `JSON.stringify({description, parameters})`。
它一开始全绿——但**它是结构上恒绿的**：`daluoTools` 是**模块级单例**（`agent/tools/index.ts`），
两次装配拿到的是**同一批对象**，指纹必然相同。实测证据：把 `read` 的描述改成
`process.cwd() + '…'`，判据照过（同一进程里 cwd 不变，而且是同一个对象的同一个字符串）。

动态量只可能来自**模块加载期读环境**，而那正是静态扫描能看出来的东西。所以改成闸
（`scripts/check-tool-definitions.ts`，`check:tool-defs`，第 14 道）；`tools-catalog.test.ts` 里留了
那段注释说明「为什么不判在这里」，免得下一个人再写一遍同样的假绿判据。

## 闸的判定

- **P1**：每个 `description`（工具级与**参数级**都算——两者都发给模型）的初始化表达式里，
  **不许**出现环境量标识符：`process` / `Date` / `performance` / `Math` / `crypto` / `os` / `globalThis` /
  `import`，以及裸调用形态的 `homedir` / `tmpdir` / `cwd` / `randomUUID`
  （有人 `import { tmpdir } from 'node:os'`）。命中报**根因**：`process.cwd()` 只报一条 `process.cwd`
  ——AST 上 `process` 与 `cwd` 是两个兄弟节点，逐节点报会变成两条同一原因。
- **P2**：见到的 `description` 节点少于 `MIN_描述节点`（现 40，真实 131）⇒ 闸门自身失效（`exit 2`）。
  目录改名/工具换写法会让它空扫上「零违规」——那是真命题，不是检查通过。
- **认语法不认字面量**：只在**字符串与注释**里提到 `process.cwd()` 不算（描述里写「用 `process.cwd()` 判」
  是讲知识，不是掺量）。反向的假绿样本写进了闸自检。

**边界（如实记）**：只扫内置工具目录；插件贡献的工具在 `assembleDecisionContext` 之后并进来，另有一层；
只看 `description`，不看参数**默认值**（今天没有动态默认值）。**重估**：出现「只在参数默认值里带动态量」
或「插件工具的描述掺环境量」⇒ 扩扫描面，并先定义「哪些算动态」。

## 判据与变异

判据 9 条（`packages/core/test/scripts/tool-definitions-gate.test.ts`）：真扫本仓零违规且节点数高于下限 /
`process.cwd()` 只报一条 / 参数级也认 / 五类环境量矩阵 / 字符串与注释里提到不算 / 模块常量插值合法 /
目录不存在交给下限 / 两种键写法 / 禁用表不加宽（`TASK_LIST` 这类常量必须留活路）。

**变异 3/3 真红**：① 真仓往 `read` 描述里插 `process.cwd()` ⇒ 闸 `exit 1` 并点名
`read-file.ts:87 process.cwd`；② 只认成员访问、不认裸调用 ⇒ 矩阵那条红；③ 不再下钻子节点
（模板里的量逃掉）⇒ 3 条红。闸本身的三向穷尽由 `check:gates` 覆盖（第 14 条登记，注册表下限 13 → 14）。

## 演进：`daluo tools` 走**真实装配面**（2026-11-16，issue #41）

> 这一节已迁出（2026-11）：正文见 `tool-registry-history.md`（同名小节）。

## 演进：工具 `run` 抛错 = 错误结果（2026-11-29）

**缺口**：`tool.ts:3` 写明「工具错误是结果不是崩溃」，但**只在工具自觉返回 `{kind:'error'}` 时成立**：
`runToolWithDeadline` 的两条路径（无 `timeoutMs` 直接 `return tool.run(...)`；有超时塞进
`Promise.race`）都是裸调用，工具真抛时异常会穿过 `tool-dispatch` → `Scheduler.run`
（同样没有兜底）⇒ **整个会话 run 崩掉**。可预期错误（注册表坏行、`annotate` 写失败、门执行器抛错）
也走这条路。

**落法**：`tool-deadline.ts` 的 `安全run(tool, input, signal)` 是**dispatch 执行面的唯一** `tool.run` 入口
（`workflow/direct-run.ts` 有意直调以保证 fail-loud，不走这里），`try/catch` 后返回
`{kind:'error', message: 'tool-dispatch: <name> 执行抛错（已转成错误结果，未崩溃）：<msg>'}`。
两条路径都经它；REPL 内层调用也走同一 `executeCall` ⇒ 一并受益。

**边界（如实记）**：
- 只包 `tool.run`：policy / 权限 ask / 文件门 / 后置钩子的异常仍按各自语义传播（那些不是「工具执行」）。
- `Scheduler.run` **不**加吞异常的兜底：step 内部 bug 不是工具错误，fail loud 才是对的；
  「工具错误」这一层已经在到达调度器之前被结果化。
- `runWorkflow` 的「fatal 不溶解」判据不变：编排层（`execute` 注入面）抛错仍上抛；上抛到
  workflow 工具出口时被转成 `{kind:'error'}` 回给模型（工具契约），不是溶解进 node 结果。

**判据**：`tool-deadline.test.ts` 4 条（无超时抛错 / 带超时抛错 / 异步 reject / 正常路径不受影响，
旧实现前 3 条红）；`tool-dispatch-limits.test.ts` 1 条从**真实 `executeCall` 入口**验证出口是 error 结果
（防「兜底只写在单测里、没接线」）。
