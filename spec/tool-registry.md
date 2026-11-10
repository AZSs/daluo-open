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

**动机（有复现，非推演）**：`read_file` 走 `fs/promises.readFile`，**不接受 AbortSignal、链上无任何超时**，
读到 FIFO / `/dev/stdin` 这类特殊文件即**永久挂住整个 run**：

```bash
mkfifo /tmp/fifo-probe/pipe1 && node -e "await readFile('/tmp/fifo-probe/pipe1','utf8')"
# 4s 后仍未返回（探针见 spec/compat-guards.md §3）
```

**诚实标注**：本项初稿的理由是「防 MCP/LSP 工具挂死」——**实读后不成立**：MCP client（`mcp/client.ts:148` 默认
15s）、LSP（`lsp/client.ts:154` 默认 15s）、`web_fetch`（`net/fetch.ts:85` 默认 30s）、`bash`（工具内
120–600s）、`grep`/`glob`（`execFile` 自带 `timeout`）**各自都有内部超时**。所以这不是修一个已发生的
外部依赖事故，而是补**fs 类工具**这一处真实缺口 + 给 dispatch 一个统一的兜底接缝。

**决策**：

- **`executeCall` 里包 `tool.run` 一个 deadline**（**只包 run**，不包 policy/`askUser`——用户在权限确认上
  思考几分钟是正常的，不该被工具超时打断）。形态取自 dsh `guard/timeout-policy`（只包声明了 `timeoutMs` 的工具）。
- **`Promise.race` 而非只 abort**：Node 的 `fs/promises` 不认 AbortSignal，只 abort 的话 FIFO 那次读永远不会返回。
  故超时用 race 让 **dispatch 先返回** error result（`已中止`），同时 abort 信号仍传给工具，**响应信号的工具能被真正停掉**；
  不响应信号的工具会留一个悬空 promise（进程内运行态，进程死即灭——**诚实标注**：杀不掉它，只是不再阻塞 run）。
- **只对**声明了 `timeoutMs` 的工具生效；未声明 = 行为与接线前完全一致（零回归）。
- **不设全局兜底默认值**：`bash` 的 120–600s 由工具自己按用户参数控制，外层再套一个统一值会把它切断。
- **谁声明**（含理由）：fs 类（`read_file`/`write_file`/`edit`/`multiedit`）与 `session_search`（sqlite）——
  这些是当前**唯一没有内部超时**的一类；**不声明**：`bash`/`grep`/`glob`/`web_fetch`/LSP/MCP（各自内部有超时，
  重复声明只会在两处阈值打架）、`subagent`/`workflow`/`task_list`（本来就要跑很久）。
- 输出是**普通 error result**（回 LLM 让它换方法），不是抛错——与工具执行失败同一条路径。

## ToolRegistry（agent/tool-registry.ts）

```ts
export class ToolRegistry {
  constructor(parent?: ToolRegistry)
  register(tool, dispose?) => disposer     // 附外部资源回收（lsp/mcp close）
  registerMany(tools, dispose?) => disposer
  get(name) => Tool | undefined            // nearest-wins + restrict 跨链相交
  has(name) => boolean
  list() => Tool[]                          // 本层 + 父层未遮蔽，经 restriction 过滤
  schemas() => LlmToolDef[]                 // 模型面白名单：仅 name/description/parameters
  restrict(filter)                          // 本层可见性过滤（跨祖先链相交）
  child() => ToolRegistry                   // 子层
  disposeAll()                              // 收口 disposer
}
```

- **模型面白名单**：`schemas()` 只投 name/description/parameters（对齐 dsh `schemaOf`），元数据/run/maxResultSizeChars 一律不过墙。
- **子代理 scope**：单层防递归当前靠「subagentTools 不含 subagent + 子 run 不 enableSubagent」实现；`child()`/`restrict()` 接口已就位并测试（restrict 跨链相交），**生产未接线**——预留批5 异步 subagent 再上。

## Testing 判据

`tool-registry.test.ts` 5 用例：register/get/has/list/unregister；schemas 投影只含三字段（元数据/run 不过墙）；scope 链 nearest-wins；restrict 过滤继承面（子层排除父层 subagent）+ 跨链相交；disposeAll 调全部 disposer。

## Out of Scope

`isConcurrencySafe` 接线（谓词仍预留；批并发**上限**已接线——见 spec/parallel-tools.md 演进节）；
完整 ScopedLayers（own-layer 豁免/presentAs/restrict 跨链—已做跨链相交）；cordis Service 化注册表；sideEffect 细分类/kind/outputSchema/render。
（`concludesTurn` 已于 2026-09-14 接线，见上「演进」节。）
（`timeoutMs` 已于 2026-09-14 接线，见上「演进」节。）

## 演进进度（2026-09-10）

- **批 A** `6add4eb`：元数据字段 + ToolRegistry（纯新增，零改现有 if）。
- **批 B** `127e607`：policy 读 meta 消 5 处名字 if。
- **批 C** `71f9672`：file-gate/dispatch 查 fileAccess.op 消 9 处名字 if。
- **批 D** `40a4199`：runner/request-step 改注册表装配消 5 处装配/判别 if。
- **批 E**（本批）：**waterfall 三阶段**——`tools/pre-execute`（policy 返回 PreExecuteOutcome，替代 `__policyDenied/__policyAsk` 哨兵）/`tools/execute`（around-dispatch，innermost=schema+run）/`tools/post-execute`（async，后置诊断挂这，替代 ctx.afterEditDiag 注入）；`before/tool` 事件删除。

结果：dispatch 硬编码「决策点→policy 哨兵→schema→文件门→run→record→后置诊断」序列重构为「pre-execute waterfall → 确定性文件门 → execute waterfall → record → post-execute waterfall」——工具执行生命周期可插拔（三原则②③），policy/文件门/后置诊断全部按工具元数据判别（非按名 if）。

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

**规则**：源码里引用工具名一律走 `agent/tools/names.ts` 的常量，**不得写字面量**
（该文件开头本就写着「消费方（policy / tool-dispatch / request-step / runner 装配）不再手写字面量——
谁硬编码 `'read_file'` 谁就在 toolName 变更时悄悄失效」；实际长期无人守，本次裁定为硬约束）。

**为什么这次动全仓**：起因是新加的「计划已提交 → 实现指令」文案里硬编码了 `write_file`/`edit`/`verify_work`
（用户指出「不允许硬编码」）。顺手一查，全仓有 **97 处**（12 处「按名比较」逻辑 + 85 处字符串文案），
其中 `guardian.ts` 的 `toolName === 'edit' || ...` 是最危险的一类：工具改名后**静默失效**（高风险工具不再被审查）。

**判据（`test/agent/tools/tool-names.test.ts` 结构门）**：

1. **工具名位置**（任何工具名）不得出现字面量：`toolName ===/!==`、`available(...)`、`tools.get(...)`、`.name ===/!==`。
2. **无歧义工具名**不得作为字符串字面量出现（跳过 import/export 说明符与注释）。

**判据 2 为什么只覆盖「无歧义」子集（诚实标注）**：`bash`（也是 shell 路径 / `TaskKind`）、`edit`（也是
fileAccess op / team action）、`grep`/`glob`（也是命令行与 rg flag）、`goal`/`subagent`/`workflow`/`skill`
（也是 capability 值与事件类型前缀）、`lsp`（也是协议名）——字面量闸对这些**必然误报**，故只对
`read_file`/`write_file`/`multiedit`/`verify_work`/`declare_unverifiable`/`session_search`/`web_fetch`/
`ask_user_question`/`task_list`/`task_stop`/`remember`/`recall`/`enter_plan_mode`/`exit_plan_mode`/
`subagent_stop`/`subagent_send`/`todo_write`/`escalate` 生效；歧义名的**位置**仍由判据 1 覆盖，
歧义名在散文里的引用本次**手工统一**（`plan.ts`/`system-prompt.ts`/`request-step.ts`/`multiedit.ts`），
但闸管不住——记档为已知边界。**注释不在射程内**（注释无法用常量；它们是文档）。

**判据 2 的匹配口径（2026-11-10 收紧，`G4-55`）**：按「完整片段」判（`(?<![\w-])名(?![\w-])`），
不按 `\b`。理由是 `\b` 会把 **kebab-case 的 CLI flag 名**切出词边界——`'--no-auto-recall'` 里的 `recall`
前一个字符是 `-`（非词字符），于是「给自动召回加个开关」被判成「硬编码工具名」，闸当场红。
收紧只动**片段边界**，不动名字集合：`'recall'` / `"recall"` / `recall:` 这些真违规照样红（判据里有一条
自检钉住这两面：`'no-auto-recall'` 不报、`toolName === 'recall'` 必报）。

**判据 3（本次复查补加）**：单/双引号字符串里残留 `${大写常量}` = 常量插值没生效（模型会看到字面 `${BASH}`）。
**已知边界（诚实标注）**：扫描器不建模模板串里的 `${}` 嵌套（`` `...${xs.map((s) => `"${s}"`).join('、')}` ``），
故判据 3 收窄到「残留的是大写常量名」——正常嵌套表达式用 `${s}`/`${c}` 这类小写变量，不会误报（首版未收窄 → 4 处误报）。

**另一条渲染断言**：渲染后的 system prompt / 工具选择指引里不得残留 `${...}`——
守住「改了常量但漏了插值、模型看到字面 `${BASH}`」这一失败模式（codemod 的典型翻车点）。

**落地规模**：29 个文件、约 130 处引用改为常量（含工具错误文案前缀、工具描述、面向模型的指引文案）。

**闸必红过（含退出码，全 1）**：
① `guardian.ts` 重引入 `toolName === 'edit'` → 结构门红（`[位置] edit`）；
② 把一处插值写回单引号（渲染出 `${BASH}`）→ 渲染断言红（`渲染后残留插值：${BASH}`）。

**复查（改完之后做，用比跑测试更强的方法）**：写了个「**求值后字面量逐字比对**」脚本——
把改前/改后每个文件的字符串字面量内容取出、把已知常量插值还原成其值，再按多重集比对。
结果：**29 个文件中 25 个逐字一致**；4 个有差异且全部可解释（2 个是「字面量→常量插值」即修复本身，
1 个是下列**唯一一处实质文案变化**）。

**唯一一处实质文案变化（主动记档，非纯机械替换）**：三处面向模型的文案里 `read/grep/glob/lsp` 变成
`read_file/grep/glob/lsp`（`request-step.ts` 计划动态块、`plan.ts` 的 enter_plan_mode 描述、
`system-prompt.ts` 的 PLAN_PROMPT 硬约束）。原因：我把 `read` 当作 `READ_FILE` 的引用替换了——
列表里 `grep`/`glob`/`lsp` 都是真工具名而 `read` 不是，改后更准确，故**保留**，但显式记档。

**顺带修掉闸自身的四个 bug（都是「闸写错了会静默放过」的同类）**：① 首版未跳注释，本仓注释大量用反引号
（`` `enter_plan_mode` ``）被当成模板串起始 → 误报 113 处；② 未处理**正则字面量**（`const DYNAMIC = /[$`]/`
里的反引号）→ 状态污染；③ 判据 1 拿「字面量内容」去匹配位置模式 → 永远匹配不上（等于该判据不存在）。
三处都靠「先让闸把违规清单打出来，再人工核对」发现。

## 演进：`present`——工具自己的呈现元数据（2026-09-16）

`Tool` 多一个**可选**字段：

```ts
present?: (input: Record<string, unknown>) => { title: string; kind?: string } | undefined
```

- **纯函数**（只看 input）：dispatch 会把结果写进 `tool/result.present` 落日志——不纯就没法重放对齐。
- **执行旋钮，不喂 LLM**（同 `maxResultSizeChars`）：不进 `parameters`/`description`，不花 token、不改模型行为。
- **首例**：bash（`运行命令：<首行>`）、read_file（`读文件：<path>`）、write_file（`写文件：<path>`）、
  edit（`改文件：<path>`）、grep（`搜内容：<pattern>`）、glob（`找文件：<pattern>`）。
- **呈现层怎么用**：工具卡的一行标题**优先用 present.title**，没给才回退到从参数猜；
  `kind` 作为 `data-kind` 挂上去（将来要按类别换视图时有落点，现在不铺）。判据见 `ui.test.ts` 判据 21。

## 演进：`external`——「跨不跨出这台机器」（2026-09-16）

`Tool` 多一个可选字段（**插件工具必填**，见 `spec/plugin-tools.md`）：

```ts
external?: boolean   // 本工具**直接**触达外部世界（网络/外部服务）——受 profile 档位约束
```

**为什么不是复用 `readOnly`**（这是本字段存在的全部理由）：两者是**正交**的两件事——
`readOnly` 说「改不改状态」，`external` 说「跨不跨出这台机器」。daluo 的 `readOnly: false` 工具里，
subagent / workflow / remember / verify 这些**编排与记忆**工具都不跨出去（它们的副作用落在本仓与会话里，
而它们派生的子运行自己照样过策略）；拿「有副作用」当代理判据会把它们一起拦，那是误伤。
实测口径见 `spec/policy.md` 演进（5 条判据，其中一条专门钉「不误伤」）。

**首例**：`web_fetch`（唯一一个真出网的本地工具）。它原先的注释说 2026-09-13 修过「read-only 档能自由出网」——
那次只覆盖了 plan 模式与 MCP 暴露面，**档位这条路当时没有约束**（非路径类工具谁都不管），本字段补上。

## 演进：模型可见的**耗时头**（2026-10-14，`G2-63`）

**缺口**：工具结果里没有耗时信息（超限换 stub 时只报尺寸与行数，普通结果原样）⇒ 模型对「这条命令跑了几秒」
**没有时间感**，也就无法据此改策略（该调大 `timeoutMs`、该转后台、还是这条本来就慢）。

**落法**（收口在 `tool-dispatch.ts`，一处量、一处加）：

- 只给**白名单**加（`要耗时头`）：shell（`bash`）/ 交互式终端 / `external`（网络类，含 `web_fetch`）/
  `mcp__*`（外部进程）/ 编排三件（`subagent` / `workflow` / `team` —— 派活是分钟级）；
- **廉价本地读不加**（`read_file` / `grep` / `glob` / `write_file` / `edit`：耗时不构成策略输入，加了只是刷屏）；
- 形态 = 正文**最前面一行** `[耗时 1.2s]`（一位小数）；**只对字符串正文**加（对象结果是结构化载荷，
  硬塞一行会破坏它的形状）；
- 量的是**执行那一段**（不含权限判定 / 文件门 / 后置诊断）；**只给成功路径**加 —— 被拒 / 报错 / 后置拦截
  都不是「执行花了多久」，加个耗时是**伪造事实**。

**为什么放 dispatch 而不是工具自己报**：耗时是**调度侧的事实**。让每个工具自己报，两件事必然漂：
①「这个报了、那个没报」；②工具容易把「用户等待」（含审批）与「执行」混成一段时间。

**判据**（`core/test/agent/wall-time-header.test.ts` 4 条）：白名单口径（纯函数，含反例）／对象结果与缺省毫秒不加／
**真跑 `sleep 0.4`**（头里的数 ≥ 0.3s，且正文仍在）／`read_file` 与被拒的调用都不带。另有既有两个 MCP 端到端
判据跟着改成「含」（MCP 在白名单里 —— 那两条原本断言逐字相等，正是本片带来的行为变化）。

**如实记**：`outcome.kind === 'success' && post.kind !== 'block'` 这层守卫今天**不可观测** ——
两类失败结果的 `output` 都是对象（`{error}`），会被「只加字符串」那条挡住；它是**防御性**的（将来若有
工具/钩子返回字符串型失败结果，它保证头不会加错）。变异 M3（去掉这层守卫）因此**不红**，是等价变异。

## 演进：工具目录由**真实 boot** 导出（2026-10-14，`G2-26`）

**缺口**：本仓没有一条「把**这一刻真的装出来的**工具面导出来」的命令 —— 用户/运维/文档站想列工具，
只能去读源码或猜。上游那条的原文是「工具 schema 目录由真实 boot 生成 + completeness guard」。

**落法**：新 `daluo tools [--json]`（`cli/src/tools.ts`）—— 直接调 `assembleTools()`（真实装配：
内置 + LSP + MCP + 记忆 + 检索 + 终端 + 提交 + 计算机使用 + 代码图，受 env 影响），把
`{ 名字, 只读, 能力, 参数数, 一句话 }` 列出来。与 `doctor` / `ports` / `log` 同档：**本地只读、不需要凭证**。

**「completeness guard」在本仓守什么（如实记）**：本仓**刻意不做静态工具清单** ——
`mcp/server.ts` 的原话是*工具清单两处维护必然漂移*（MCP 的 `tools/list` 直接来自装配面），
架构闸还专门拦「UI 里硬编码工具名」。所以没有「静态表和真实 boot 对账」这件事可做；守卫改盯
**两个会真漂的地方**（`core/test/agent/tools-catalog.test.ts` 3 条）：

1. **导出面 ≡ 装配面**：`daluo tools` 与 `assembleTools()` 的名字集合逐条相等、无重名
   （少列一个、多列一个、改个大小写都当场红）；
2. **目录质量**：每个工具都有非空 description、`parameters.type === 'object'`（模型与文档都读这两样）；
3. **人读形态也列全**：首行声明的条数与实际列出的行数一致（不是「JSON 有、文本漏几个」）。

**变异**：导出少列 / 空描述 / 人读条数说谎 **都真红**；「名字 `toLowerCase()`」是**等价变异**
（本仓工具名本来就全小写，改不动结果）——如实记。

---

# 演进（2026-10-14 第 91 批）：关于「工具面四档装配」的裁定（`G2-49`）

上游（天枢 / rivet 首页）那句原话是：**「50 个内置工具按任务类型四档装配（minimal / frontend /
full / taiyi）」**。我们的勘察（`.scratch/agent-gap-research/A-docs.md` §2.1）把这句话能落地的
信息抠干净了：**只有数量、四个档名与「受沙箱 + 三档权限约束」这一句** —— 四档**各自装哪些工具没写**、
`taiyi` 与 `minimal` 的差异没写、50 个工具的名字/语义/参数一个都没有。也就是说：**这不是一份
可移植的设计，是一句营销级描述。**

**裁定：不照抄四档；本仓的等价物是「按能力开关 + 按效应闸 + 按模式收敛」三条正交的机制。**
（只读核对，`G2-49` 据此收口。）

| 上游的四档 | 本仓的对应物 | 为什么这样更可核 |
|---|---|---|
| 按**任务类型**预设装哪些工具 | **能力开关**：`enableSubagent` / `enableWorkflow` / `enableTeam` / `enableLsp` / `enableMcp`（`assembleTools` 的输入面）；环境侧另有 `DALUO_PLUGINS` 等 | 开关说的是「**这个入口要不要这项能力**」（植入方/产品说了算）；「任务类型」要么靠猜、要么让用户每次选 —— 猜错的代价是「明明需要却没有」 |
| 四档之间的差异 | **档位（profile）按效应闸**：`read-only` / `workspace` / `danger-full`（`spec/policy.md`） | 工具**在表里但被拒/被问**（明确 deny/ask），而不是「悄悄不在表里」—— 后者让模型以为能力不存在，前者能让它改道（`escalate` / 问用户） |
| `minimal` 那种「少装一点」 | **模式收敛**：plan 模式只放行只读工具（+ 计划文件窄例外）；**kick 轮**只留 `concludesTurn` 的工具（`request-step.ts:166`） | 收敛的**触发条件是确定的**（进 plan 了 / 这一轮该收尾了），不依赖对任务类型的猜测 |

**「装配面到底是什么」这件事本仓是可核的**：`daluo tools [--json]` 导出**真实 boot 的**装配面
（`G2-26` 那片；判据钉「导出面 ≡ 装配面 + 目录质量 + 人读条数」）。这是四档这件事里唯一真正落得
下来的那一半。

**真要做的话，形态是**：一个**显式的**装配档参数（比如 `toolsPreset: 'minimal' | 'frontend' | 'full'`）
由**用户或产品**选（不是模型猜、也不是按仓库特征猜），每档一份**声明的**工具名表 + 一条判据
（装配面 ≡ 该档声明表）；缺一个真消费方就不做。
**触发条件**：真出现「工具太多把模型晃花」的现场（选错工具、参数反复填错，或提示规模基线显示
工具 schema 占了大头）时再排 —— 那时先量一次，再决定是分档还是精简 schema。

---

# 演进（2026-10-14 第 92 批）：超时归属的现状核对（`G2-27`，只读裁定）

条目问的是「工具调用超时是**协作式 deadline** 且用 `timeoutOf` 作用域化，避免误读外层超时」。
核对结果：**归因那一半本仓早就在**，缺的是「内层知道外层还剩多少」那一半。

| 上游的意图 | 本仓的现状（证据） |
|---|---|
| 超时**具名**、能分清是谁的超时 | 每层各产各的：`runToolWithDeadline`（`agent/tool-deadline.ts`）的 `tool-dispatch: <工具> 执行超时（Nms）——已停止等待（工具可能仍在后台运行）`；`LlmTimeoutError`（`llm/client.ts`）；bash 侧 `killed (timeout)` 与「转后台」（`G2-18`）；子代理侧走 `stall-watchdog` 的判死文案 |
| 协作式（不是硬杀） | 工具拿到的是 **AbortSignal**（`ctrl.signal`），**外层 signal 会转发进来**（`forward`）⇒ 外层收工时内层跟着收；bash 超时还能**交接给后台**（不丢那次运行） |
| `timeoutOf(err)` 那种**结构化**取因 | 形态不同：我们的超时**在产生它的那一层**就具名，不需要往上翻找 —— 没有多层包装，也就没有「以为是外层的错」这个问题 |
| **绝对 deadline（内层知道外层还剩多少）** | **没有**：`tool.timeoutMs` 是一个**静态时长**（工具自己声明），与外层剩余预算无关。所以「工具声明 600s、外层只剩 10s」时，靠的是外层 abort 转发，而不是内层主动把 600s 缩到 10s |

**触发条件**（真要做时）：出现「内层把外层的预算吃光、或上层要按超时**归属**分支（而不只是看文案）」
的现场时再排。那时第一步是给 `runToolWithDeadline` 传**绝对 deadline**（`now + remaining`），
而不是把 `Tool.timeoutMs` 改成语义含糊的「相对时长」。

---

# 修订（`P1-18`，2026-10-21）：**上面那句「归因那一半本仓早就在」在「外层取消」这个形态上不成立**

上面的核对只看了「超时**产生时**是否具名」——那部分确实早已具名。漏掉的是另一条**完结路径**：
外层（用户停止 / 外层预算到点）先取消 ⇒ `runToolWithDeadline` 只把 abort **转发**给工具，而
**不响应 signal 的工具**（`fs/promises`、FIFO —— 正是「`timeoutMs` 接线」这一节最初要兜的那一类）
不会因转发而落定，race 只能等到自己的 `deadline`：

| | 返回时刻 | 模型看到的话 |
|---|---|---|
| 修复前（工具 `timeoutMs: 3000`，外层第 50ms 取消） | **3007ms** | `执行超时（3000ms）` |
| 修复后（同条件） | **52ms** | `被中断（外层取消：…不是工具自己超时）` |

后果两条：界面在按下停止后还要吊住一整个工具超时（`read_file`/`edit` 30s、`multiedit`/`session_search` 60s）；
**归因错**让模型去调超时而不会换策略（`G2-44` 在 bash 那条路早把三态分开了，dispatch 这层当时还混着）。

**修法**（`runToolWithDeadline`）：外层取消**立刻**结算为「被中断」；进入时 signal 已取消 ⇒ 工具一次都不跑
（`未执行`）；两个 abort 监听（`forward` + `取消结算`）都在 `finally` 摘掉 —— 实测 **`AbortSignal` 不发
`MaxListenersExceededWarning`**（15 个监听、零警告），所以判据只能自己数 `add`/`remove`，不靠 Node 告警兜底。

**判据 3 条 / 变异 4/4 真红**：去掉 race 里的「外层取消」⇒ 判据回到 3007ms 红；把「被中断」写成「执行超时」⇒ 红；
去掉已取消短路 ⇒ 红；`finally` 不摘「取消结算」⇒ 红。

**仍然不做**（重估条件可机械检索）：

- **`TOOL_TIMEOUT` 作用域化**：本仓 78 个真实会话里 dispatch 级超时 **0 次**
  （`grep -ho '执行超时（[0-9]*ms）' .daluo/sessions/*.jsonl`）；真触发过超时的是 bash（`killed (timeout)` 4 次），
  而它已由模型参数 + 120–600s 上限控制。没有「同一工具在同一作用域反复超时」的信号，加一层配置面换不到收益。
  **重估**：日志里 `执行超时（` 非零，或用户要求按会话/项目改工具超时。
- **绝对 deadline（内层知道外层还剩多少）**：要改**所有** `Tool.run` 的签名，而它要解决的问题
  （工具自设时长与外层剩余不一致）在 0 次现场里没有证据。**重估**：先有 dispatch 级超时的现场，
  再判断是不是「工具自己声明的值比外层剩余大」这一形态。

# 演进：工具定义的**字节稳定**有了静态闸（`P1-36`，2026-10-21）

**为什么值一条闸**：工具定义（`description` + `parameters`）是**每一次请求的最前缀**。前缀缓存按内容比对，
定义里掺进一个随环境变化的量（`process.cwd()` / `Date.now()` / `os.homedir()`），**每个新会话的第一次请求**
就会带着与前一个会话不同的前缀 ⇒ 从第一个 token 起就没有命中。已有的 `agent/cache-break.ts`
（`perToolHashes`）只能**事后**点名「哪个工具哪一半变了」，这条闸要的是**事前**保证。

## 一次自我否决：动态判据是**假绿**

第一版写的是判据（不是闸）：装配两次，逐工具比较 `JSON.stringify({description, parameters})`。
它一开始全绿——但**它是结构上恒绿的**：`daluoTools` 是**模块级单例**（`agent/tools/index.ts`），
两次装配拿到的是**同一批对象**，指纹必然相同。实测证据：把 `read_file` 的描述改成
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

**变异 3/3 真红**：① 真仓往 `read_file` 描述里插 `process.cwd()` ⇒ 闸 `exit 1` 并点名
`read-file.ts:87 process.cwd`；② 只认成员访问、不认裸调用 ⇒ 矩阵那条红；③ 不再下钻子节点
（模板里的量逃掉）⇒ 3 条红。闸本身的三向穷尽由 `check:gates` 覆盖（第 14 条登记，注册表下限 13 → 14）。
