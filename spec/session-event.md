# 事件契约 SessionEvent（v1）— 基座第一块石头

> 状态：**accepted（已实现，typecheck 0 错 + schema 单测 18 用例全绿）**。三原则之一「会话真相 = 事件日志」的权威契约。
> CLAUDE.md 红线：事件契约是基座第一块石头，**改它必须先改本 spec + 测试**。
> 本 spec 与实现同 commit 同步；schema 实现在 `packages/core/src/session/event/schema.ts`（见 Implementation）。
>
> **对外定位（2026-10-13 补，`G3-40`）**：`SessionEvent` 与 JSONL 会话日志是**大罗自己的内部真相格式**。
> 我们对**自己**承诺向前兼容（即下面的演进法则：只加可选字段 / 加 union 成员；破坏性变更的唯一通道 =
> compaction + 版本头 bump），但**不承诺第三方直接解析它为稳定 API**——字段、事件类型、乃至文件布局都可能随迭代变。
> **对外的契约另有其门**：SDK 策展面（`spec/sdk-surface.md`）、CLI 结构化输出（`spec/cli-structured-output.md`）、
> HTTP API（`spec/b3-server.md`）——只有那三处承载面向外部的版本与兼容承诺。
> **与上游的有意分歧（如实记）**：上游把「transcript 不是稳定接口、可能变化」写成一句**免责声明**；
> 我们多做一步——**把「谁对什么负责」写清楚**（对内向前兼容 + 对外走上面三处），而不是只说「可能变」。

## Problem Statement

大罗的会话状态必须能从 append-only 事件日志无损重放（fold）得到——日志之外禁止另存真相快照。当前仓库无任何会话领域模型。第一块石头 = 定义**事件长什么样**：每条会话事件的最小字段、事件类型、内容块结构，以及**契约如何随迭代演进而不破坏既有日志**。

## Solution

一套 zod 单一来源的事件契约（`z.infer` 推导类型）。per-session 一个 JSONL 文件，每条事件带 `sessionId` + per-session 单调 `seq`。事件不可变、追加式。

### v1 范围（决策 Q1：会话骨架最小集）

覆盖：session 元数据、消息（user 文本 / assistant 完整产物）、流式增量、工具调用与结果。goal/task/subagent/compaction/fork **不进 v1**——它们是后续事件，通过契约演进法则加入。

### 领域语言（增补 daluo 事件词汇）

**SessionEvent**：日志中一条不可变记录；一切会话状态由它 fold 出来。
_Avoid_: 事件快照、session row。

**事实事件**：描述「已发生的事实」的事件，投影消费（user 消息、assistant 完整产物、工具结果）。
_Avoid_: 全量事件。

**增量事件**：描述「正在流式产出」的事件，仅渲染消费，投影忽略（assistant/delta）。
_Avoid_: 临时事件（它就是事实之外的流，不是该丢的临时态）。

**seq**：per-session 单调顺序号，从 1 起。事件身份 = `sessionId + seq`。
_Avoid_: 全局时间戳排序（墙钟不可作序）。

## User Stories

1. 作为核心，我想把一次会话的每一条事实 append 进一个 JSONL 文件，以便崩溃后从日志重放重建整个会话。
2. 作为核心，我想每条事件能通过 zod 校验（坏事件 fail loud），以便边界（JSONL 读入）不静默吞坏数据。
3. 作为核心，我想区分增量事件与事实事件，以便流式渲染消费 delta、投影只消费事实。
4. 作为核心，我想协议号（per-session seq）单调不重复，以便 fold 有序、可查缺口。
5. 作为核心，我想后续加 goal/task/compaction 事件时只加 union 成员，以便不破坏 v1 既有日志。

## Implementation Decisions

### 1. 顶层：扁平 `discriminatedUnion('type')` + 公共骨架

每个事件都是完整对象（非 `{meta, payload}` 双层包裹）。公共字段扁平内联到每事件：
`{ sessionId: string, seq: number, ts: string /* ISO 8601 */, type: <事件名> }` + 各类型专有字段。

- 公共骨架校验：`sessionId: string`、`seq: z.number().int().positive()`（从 1 起单调，schema 拒绝 0/负数/小数）、`ts: z.string().datetime()`（ISO，坏时间戳 fail loud）、`type` 为 discriminatedUnion 判别键。
- **域命名不对称是刻意的**：`message/assistant`（事实，assistant 完整产物归 message 域，因为它是「消息」）vs `assistant/delta`（增量，归 assistant 域，因为它是「正在产出的过程」非消息）。勿在重构中强行统一为同一域——两者语义角色不同。
- 理由：fold 里 `event.type` / `event.sessionId` 直接可见，不剥壳；zod discriminatedUnion 校验最强。
- 演进：加事件 = 加成员；类型安全由 TS 收窄。

### 2. v1 事件集（type 命名空间：`<域>/<动作>`）

| type | 角色 | 载荷要点 |
|---|---|---|
| `session/created` | 事实 | session 元数据起点（后续 v1+ 可扩展 model 等） |
| `message/user` | 事实 | 用户文本（一个 string）+ 可选 `images`（用户自己附的图，刀72：**只记引用**，字节落 artifact 目录——见演进「message/user 加 images」） |
| `context/injected` | 事实 | **动态上下文块的注入原文**（日期/工作区/技能列表/记忆/提醒…，含 `[context:<kind>]` 头）。**进日志**是 `spec/system-prompt.md` 决策 7 定的：块此前每轮临时重建、跨用户轮跳位 ⇒ 前缀缓存整段重算；落日志后位置固定、请求可逐字节重建（「模型可见 ⟺ 已持久引用」）。fold 渲染成 **user 侧消息**（带 `source: 'context'`，与真实用户消息区分）；界面**不画行**（`event-render-coverage` 门要求表态）。 |
| `prompt/system` | 事实（审计） | **这一轮真正发出去的那份 system 提示词**（`content`）+ 可选 `tools`（真发出去的工具名清单，顺序=发送顺序）、`toolsFingerprint`（schema 全文指纹；二者 2026-09-21 加）、`toolsChars`（工具定义 JSON 的**字符数**，2026-10-22 加）。来源与理由在 `spec/web-ui.md` 决策 49（页面要显示的就该是真的那一份，服务端「按同样输入再算一遍」是第二真相），工具面那半的缓存归因见 `spec/llm-transport.md` 演进3 规则 2。`toolsChars` 的用处是**读侧的分项账**：从前日志只有工具名与指纹，`daluo usage` / `/context` 算 token 时扣不掉工具面那一块（`spec/token-meter.md` 演进「静态开销有了分项」）；**只记长度不记全文**。**只在内容或指纹变了才追加**（逐轮记会把日志灌成几 KB×N）；**不进 messages 投影**（fold 里 no-op——它不是对话内容，是「发出去的是什么」的审计留痕）。 |
| `message/assistant` | 事实 | assistant 完整产物 = `content: ContentPart[]` |
| `assistant/delta` | 增量 | 流式片段（文本增量 / 工具调用增量），投影忽略 |
| `tool/result` | 事实 | 工具执行结果，按 `toolCallId` 与 assistant 的 tool-call 配对 |

### 3. ContentPart（内容块，也是 union）— 两成员

`{ type: 'text', text } | { type: 'tool-call', toolCallId, toolName, input, rawToolName? }`。

- assistant 内容只能是 `text` / `tool-call` 块（**tool-result 不是 ContentPart 成员**——结果块不混入消息内容）。
- `tool/result` **顶层独立事件**，携带 output，投影按 toolCallId 与 assistant 的 tool-call 块配对——不自研嵌套 result（事件不可变，结果晚于调用到达，嵌套就得改事件 = 违反 append-only）。
- **`rawToolName` 是诊断字段**（`T-05`，2026-12-03）：模型写的名字被**归一**时才写（`Read`→`read`、
  `Task`→`subagent`），值是原始拼写。能归一的调用里 `toolName` 是规范名（下游按名比对的子系统只认它）；
  **认不出的名字保持原名**（照旧落「未注册工具」），此时不带 `rawToolName`。
  `rawToolName` 用来回答「它老写错哪一个」——没有它，日志里全是规范名，看起来像模型从没写错过。
  可选、非空（空串与「没写」同义，schema 拒）。
  **例外（历史导入）**：`external-import` 导入的外部会话按原样写 `toolName`、不写 `rawToolName`——
  那是别的产品的历史，不是本仓的调用。
- **配对身份是契约**（2026-11-14，issue #17 / #18）：`toolCallId` / `toolName` **非空**、同一条消息内 `toolCallId` **唯一**、一次调用**只有一条** `tool/result`。三条都落在契约层，不靠某一处写入口自觉：前两条在 schema（`ToolCallPartSchema` 的 `min(1)` + `MessageAssistantSchema` 的 refine），第三条在 `EventLog.append` 的状态检查与 `fold` 的「已有 output」检查。理由：结果与请求里的 `tool` 消息**只按 id 配对**——空 id 是协议层非法字段，重复 id 下投影会静默覆盖（两份 `input` 只剩一份）、请求里会出现两条同 id 的 `tool_calls`。

### 3a. assistant/delta 载荷（增量小 union）

`{ kind: 'text', text } | { kind: 'tool-call', toolCallId, name?, arguments? }`。

- 投影忽略，渲染消费；与 ContentPart 呼应但允许不完整（tool-call delta 的 name/arguments 渐次到达，故 optional）。

### 4. 采纳三条教训点（决策 Q3）

1. 增量 vs 事实分离（`assistant/delta` 不参与投影）。
2. 事件不可变、append-only（schema 只允许 add；禁止 edit/delete 语义）。
3. 权限/请求 header 入日志——v1 载体 = `message/user` 的 source 扩展位与后续 request 事件，v1 先留 union 扩展位，不强制建字段（骨架最小）。

### 5. 契约演进法则（决策 Q1 追问「如何迭代」，本节是契约的宪法）

- **append-only 不可变**：已写事件永不改。需求变化 → 新增事件类型，不动旧事件。
- **只读向前兼容**：schema 演进只允许「加可选字段 / 加 union 成员」。老日志在新代码下必须仍可 parse——**每个既有事件 fixture 永远绿**是测试防线。
- **破坏性变更唯一通道 = compaction**：语义级变更借 compaction 物理重写日志时整体 bump schema-version，同一次原子迁移。事件本身不带版本号——zod union 能 parse 就是兼容版本。
  > **2026-10-14 补证（dsh 精读）**：dsh 已经**走到了这一步之后** —— 它有一套 `SESSION_FORMAT_VERSION` +
  > **v3 → v4 迁移**（`assertV4RowAdmission` / `assertReleasedV4Relationships`：**行级准入断言** +
  > **已发布关系断言**）+ **读不了就拒绝**（`sessionFormatVersionRefusal` / `SessionFormatUnsupportedMigrationError`）
  > + 一份 format **catalog**（`packages/session/session-persistence-jsonl/src/format.ts:10-30`）。
  > 本仓「上线前不适用」的裁定**不变**（无存量日志），但**届时的底稿已经有了**：迁移要带**两类断言**，
  > 且「读不了」必须是**具名拒绝**而不是静默降级。
- 禁止：改既有字段为必填 / 换类型 / 复用旧 type 改语义。
- **适用前提：该事件已有沉淀日志**。法则保护的是「已写到磁盘、可能被用户持有」的历史数据。
  **上线前（无任何存量日志）不适用**——此时字段可自由重命名/重构，不必为不存在的兼容性设计兼容层。
  判据：磁盘上是否存在该事件的真实（非测试/非开发自造）日志。
  - 反例（2026-09-11）：`team/member.provider` → `context` 重命名。team 功能当天才落地、
    项目未上线、无任何真实日志——直接改名即可，**不引入兼容层**（当时一度为此纠结，
    属对法则适用范围的误读）。

## Testing Decisions

- **测什么**：契约本身的 parse 行为，不测实现细节。
- **好测试的样子**：①每个 v1 事件的合法 fixture 能 `parse` 通过；②坏事件（缺字段 / 错类型 / seq 非正数/小数 / ts 非 ISO）`parse` 失败（fail loud）；③round-trip：parse 结果序列化再 parse 不变；④**演进防线**：一份代表「历史最小集」的 fixture 集，未来加事件后仍全绿（模拟老日志新代码）。
- **在哪测**：`packages/core/test/session/event/schema.test.ts`（schema 单测）。fold 属下一步 spec，本 spec 不测。
- **seam 确认**：只测 SessionEvent schema 的 public parse 接口（`SessionEvent.parse` / `.safeParse`），不测内部构造。

## Out of Scope

- fold / 重放投影（下一步 spec）
- schema-version 迁移（后续 spec，法则已定）
- goal / task / subagent / fork 事件
- 权限入日志的 v1 具体字段、请求 header 事件
- JSONL 存储层读写（先有契约，读写随 fold/存储 spec）

## 演进加入：todo/update 事件

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 澄清：`message/assistant` 在「工具调用轮」也可带 text 块（2026-09-15）

契约**没变**（`content` 一直是 `ContentPart[]`，text 与 tool-call 块可共存）——变的是实现：
此前带工具调用的那一轮**只记 tool-call 块**，模型同轮写的文本被丢弃。现在按原样记
`[text（若有）, ...tool-call]`。

- 为什么要修：文本是模型当时的判断（「我先查一下」），丢掉它 ①重放看不到推理轨迹；
  ②对**验证者**是硬伤——`VERDICT:` 写在那轮就到不了 `verify_work`（完成门判 inconclusive）。
- 回灌形状：`to-llm.ts` 一直映射为 `content: text || null` + `tool_calls`（既有形状，未改）；
  「content 非空 + tool_calls」这一形状**已在真 hub 实测被接受**（`llm.smoke.test.ts` 新用例，HTTP 200）。
- 顺序约定：text 块在 tool-call 块之前（渲染/回灌都按 `content` 顺序）。

## 演进加入：verify/verdict 事件（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：plan/mode + goal/set 事件

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：会话生命周期三事件（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：审批/提问事件（ask/*，spec/ask-channel.md）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：反馈事件（feedback/*，spec/message-feedback.md）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：输入队列事件（inbox/*，spec/input-queue.md）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：compaction/summary 事件

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：session/model-changed 事件（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：command/run + command/done 事件（2026-09-15）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## Further Notes

- schema 实现单一来源 `packages/core/src/session/event/schema.ts`：`z.infer` 推导类型，改 schema 必须同 commit 改本 spec + 测试。
- 事件类型命名空间采用 `<域>/<动作>`（如 `tool/result`），与 cordis 事件名风格一致（`internal/status`）。
- **公共契约面**：`@daluo/core` 入口 `export * from './session/event/schema.ts'` 授权把主 `SessionEvent` union 与各事件子 schema（`SessionCreatedSchema`/`MessageUserSchema`/…）及派生类型一并作为公共 API——fold、持久化等后续能力需按类型/子 schema 消费。将来收敛公共面（如需隐藏子 schema）属产品面 spec 决策，本 spec 不先收窄。

## 演进加入：`message/assistant` 的 usage（2026-09-14）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`message/assistant` 新增 `reasoning` 分片（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`tool/result` 新增可选 `present`（2026-09-16）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`tool/result` 新增可选 `exitSemantics`（2026-09-21，G2-20）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`tool/result` 新增可选 `falseGreen`（2026-09-22，G5-48 / P0-04）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`compaction/reclaim`——闸的裁决留痕（2026-09-22，工作流② 自审后续 M6）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：新增 `prompt/cache-break`（2026-09-21，G1-04）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`memory/extract` 增加 `error`（2026-10-19，记忆自审 P2）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：message/user 加 images（2026-10-20，刀72）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`tool/result` 新增可选 `unchanged`（2026-10-22，GitHub issue #1）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：新增 `context/report`（GitHub issue #2 后半，2026-10-22）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：读侧「缺账不当 0」落到行级 / 合计 / 损坏三处（2026-10-23）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：`memory/extract` 加 `emptyResult`、`failedClosed` 收紧语义（2026-10-23）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进（2026-10-31）：`compaction/summary` 带旁路调用账（`usage` + `model`）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进（2026-11-16，issue #43）：`context/report` 加 `historyTokens`（两把尺子分开）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：事件词汇表冻结（2026-11-05，内核边界收敛第 ④ 刀）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进：tool-call 的**配对身份**与「一次调用一条结果」（2026-11-14，GitHub issue #17 / #18）

> 这一节已迁出（2026-11）：正文见 `session-event-history.md`（同名小节）。

## 演进加入：`tool/intent` 事件（2026-11-19，若存对比吸收 `P0-1`）

**问题**：撕裂 turn 的闭合分辨不了「工具没开始」与「开始了但结果未知」——tool-call 只存在于
`message/assistant` 的 content 块里，没有独立记录（`session/recovery.ts` 原头注释自己记着这个缺口）。
后果不是文案含糊，而是**恢复策略选错**：没开始的可以安全重试，可能已部分执行的重试就是二次副作用。

**判据（为什么它进词汇表）**：删掉 `tool/intent`，fold 还能不能算对会话当前态？不能——「这次调用执行过没有」
是恢复决策的事实依据；没有它，`closeInterruptedTurn` 只能把两种情况合并成一个保守 code。
（`packages/core/test/session/event/vocabulary-freeze.test.ts` 的变更账同 commit 记了一条。）

**契约**（`ToolIntentSchema`，定义在 `schema-assistant.ts`，`schema.ts` 只做联合登记与 re-export）：

| 字段 | 语义 |
|---|---|
| `toolCallId` | 与 assistant 的 tool-call 块配对（非空，同 `tool/result`） |
| `toolName` | 执行的是哪把工具 |
| `inputDigest` | 参数 JSON 的 **sha256 hex（64 位）**——只落摘要，不落原参数 |
| `inputChars` | 参数 JSON 字符数（诊断用，不含参数内容） |

**写点（契约的一部分）**：`tool-dispatch` 在 pre-execute / 权限确认 / 文件门**全部放行之后**、
`tool.run` **之前** append（`agent/tool-dispatch.ts` 的 `executeCall` 的 `onIntent` 回调）。
于是：被拒的调用不留意图；「有意图、无结果」恰好等于「执行已经开始」。
**串行器**：意图与工具自身的 annotate（`goal/set`、`todo/update`、`subagent/start`）**共用同一条
`makeAnnotator` 链**——两条各自 `log.nextSeq()` 的链会撞号（实测症状：`seq 不单调`）。

**读侧语义**（`session/recovery.ts`）：闭合悬空调用时——
- 有意图 ⇒ `tool-outcome-unknown`（措辞如实：「可能根本没执行，也可能已部分执行」）；
- 无意图 ⇒ `tool-not-started`（措辞：「没有执行，可以安全重试」）；
- **旧日志没有 `tool/intent`** ⇒ 一律按 `tool-not-started` 闭合：如实反映「那份日志里观测不到执行迹象」，
  不凭空升级成「结果未知」。fold 投影把它挂到 `toolCalls.get(id).intent`（可选字段，零迁移）。

**不做的事**：不落原参数（意图只回答「开始过没有」，原参数已在 assistant 消息里，多抄一份 = 日志多一个敏感面）；
不在 `tool/result` 上加「是否有意图」字段（两码已经从结果 code 读得出，再加就是第二真相）。

## 演进加入：`compaction/prune` 事件（2026-11-19，若存对比吸收 `P0-4`）

**问题**：分级回收（`spec/compaction.md` 演进）要砍掉旧巨型 tool result 的正文，但**真相不能改**——
`tool/result` 是 append-only 的历史，剪它就是篡改。而「模型当时看到的是裁剪版」是**上下文事实**：
重放必须还原同一份投影，否则评测/复现跑的不是同一份输入。

**判据（为什么它进词汇表）**：删掉它，fold 还原不出「哪些结果被裁过、裁成什么样」⇒ 重放投影与真跑
不一致；它不是派生缓存，而是**投影的一部分**。

**契约**（`CompactionPruneSchema`，定义在 `schema-assistant.ts`）：`items[] = {toolCallId, headChars,
tailChars, originalChars}`，至少一条（空裁剪无意义）。`toolCallId` 必须指向**当前存活**的 tool-call
（fold 找不到即 fail loud：那说明写侧错了）。

**读侧**：fold 在 `toolCalls.get(id).clipped` 挂 `{headChars, tailChars, originalChars}`（可选字段，
旧日志零迁移）；`agent/to-llm.ts` 的 `clipToolResultText` 渲染时截成「头 + 尾 + 已裁剪标记」。

**写侧**：`session/prune-tools.ts` 的 `pruneLongToolResults`（过 `reclaim-gate` 地板才写）。

**与 `compaction/summary` 的分工**：summary 是「旧历史折成一段摘要」（丢消息结构）；prune 是
「消息结构保留、只压正文」（便宜、可不摘要就够）。两者可先后发生：prune 提交后若仍超阈值，
下一次 compaction 走 summary。

## 演进：`tool/batch` 增可选 `skipped`（2026-11-19，若存对比吸收 `P1-a`）

副作用串行 + exec 失败屏障（`spec/parallel-tools.md` 演进）之后，一批里会出现「**没执行**的调用」
（前序 shell 失败 ⇒ 后续副作用跳过）。`tool/batch` 原本只记 `ok/failed` 两个数，把 skipped 混进
failed 会让「这批失败了 N 条」读起来像「N 条真跑失败了」。

所以增一个**可选** `skipped: number`（只在 >0 时写）：零迁移（旧日志没有这个字段），老形态逐字不变。
它是**调度事实**（与 `ok/failed` 同层），不进 fold 投影（`ignorable: true` 的老约定照旧）。

## 演进：`subagent/start` 增可选 `identity`（2026-11-19，若存对比吸收 `P1-c`）

子代理续跑前要校验身份（`spec/a3-subagent.md` 演进「续跑前校验身份摘要」），而「身份」目前只有发起方知道。
所以 `subagent/start` 增一个**可选**字段：

- `identity: { cwd?: string; toolsDigest: string }`——cwd + 工具面的 sha256 摘要（见 `agent/subagent-identity.ts`）。
- 可选 ⇒ 旧日志零迁移（没有它照旧可读，续跑比对跳过）；digest 固定 64 位（schema 校验长度，防「摘要写了个
  半截但看起来像摘要」）。
- 它是**发起方的事实**（审计/回放面），不进 fold 投影；子会话自己的日志里没有它。

## 演进：`memory/extract` 增可选 `gate`（2026-11-19，若存对比吸收 `P1-f`）

沉淀前的成本闸（`spec/a4-memory.md` 演进「沉淀成本」）会产生一种**新的提取结果**：这次
**根本没发 LLM 调用**（`no-evidence` / `analysis-limit`）。既有三种空结果（`emptyResult` /
`failedClosed` / `error`）都表示「发了调用」，不能拿来复用（那会让「没发」被读成「发了但没用」）。

所以 `memory/extract` 增可选字段 `gate: { reason: 'no-evidence' | 'analysis-limit', detail: string }`：
- 带它时 `admitted`/`rejected` 均为空、无调用账（`usage`/`model` 不写）；
- 可选 ⇒ 旧日志零迁移，老读侧跳过即可（本就是 `ignorable: true` 的纯诊断事件）。

## 演进：`hook/exec` 事件（2026-11-19，若存对比吸收 `P1-j`）

> **2026-11-20（P1-70 续）**：`hookEvent` 枚举**加 `Stop`**（每次 run 收尾的外部 hook；与 SessionStart/SessionEnd 同族、同为 `ignorable` 回执）。加枚举值是**追加**，老日志照读；判据 `external-hooks.test.ts` 里「schema 枚举 ≡ `EXTERNAL_HOOK_EVENTS`」那条同步覆盖。同日再追加 `SubagentStop` / `PreCompact`（子代理收尾 / 压缩前），同样是追加。

外部命令 hook 的**幂等回执**（`spec/external-hooks.md` 演进）。外部 hook 的副作用在进程外、不可撤销，
而同一调用可能被重检（改后批准）或重放/恢复触发两次。回执必须落在**跨进程仍成立**的真相里，
所以成为会话事件：

- `{ type:'hook/exec', hookId: 64hex, hookEvent: 'PreToolUse'|'PostToolUse'|'SessionStart'|'SessionEnd'|'Stop'|'SubagentStop'|'PreCompact',
  phase: 'intent'|'done', digest?: 64hex }`；
- `intent` 在 spawn 前写、`done` 跑完写（digest = 裁定+失败指纹）——三态处置见 spec/external-hooks.md；
- **`ignorable: true`**：纯审计/回执，不进 fold 投影；读侧（回执桥）从事件流扫它；
- `hookEvent` 枚举**必须与 `EXTERNAL_HOOK_EVENTS` 同集**（契约层不 import 上层，判据里有一条两边相等断言）。

## 演进加入：`run/aborted` 事件（2026-11-28，`D-24` 终止态）

**问题**：应用退出时，正在跑的那一轮既不会有 `tool/result`，也没有任何后缀——下一次启动，读侧只能从
「悬挂 intent + 无运行态」推断「中断」，说不出**为什么**中断。而进程内的 run 注册表是运行态（原则 1 的
豁免，进程死即灭），「这一轮是被应用退出终止的」这个事实需要一个**跨进程仍成立**的载体。

**判据（为什么它进词汇表）**：删掉 `run/aborted`，fold 还能不能算对会话当前态？不能——终止原因只有它
记得住。崩溃场景写不了日志（继续靠「悬挂 intent + 无运行态」推断），这条只覆盖**能写日志的关闭路径**，
不替代崩溃推断。

**契约**（`RunAbortedSchema`）：

| 字段 | 语义 |
|---|---|
| `type` | `'run/aborted'` |
| `reason` | 闭集，当前只有 `'app-exit'`（应用主动关闭时补记） |

**用户口径（2026-11-28 选 A）**：**只标终止**——不续跑、不改写结局。读侧（`buildThread`）只在它是日志
**最后一条**时交付 `aborted`；之后又落了消息说明这一轮继续了，它只留审计价值（仍留在日志里）。

**写点**：`packages/server/src/run-state.ts` 的 `标记在跑会话终止`，由 `handle.close()` 在资源释放
**之前**调用，遍历 `runningLogs`。三条纪律：①逐条 `try/catch`（一条失败不挡关闭）；②撞号重试
（与本轮共用写链，`seq 不单调` 时取新号重来，有上限）；③函数**不抛**。

**不做的事**：不续跑（那会把「终止」变成「静默重试」）；不写「已执行到哪」的摘要（真值在消息流里，
再抄一份 = 第二真相）；不替代崩溃推断。

## 演进加入：`tools/activated` 事件（2026-11-29，`V-07` 工具组按需激活）

**为什么必须进词汇表**：激活改变**下一请求的工具面**（工具 schema 在提示前缀里）。若激活态只存在
进程内存，重放同一份日志会得到「工具面与当时不同」的会话——直接违反「可见即已记录」，也让
「为什么这轮它没调 X」无从查。删掉这个事件，fold 算不出当前激活集（判据不通过）⇒ 它是内核契约。

```ts
{ type: 'tools/activated', groups: string[] }
```

- `groups` = **本次新增**的组；`fold` 做并集、去重、保序（`activatedToolGroups: string[]`，只增不减，
  v1 不做反激活）。
- **空增量不写事件**：重复激活已激活的组是幂等操作（`load_tools` 直接返回「已是激活态」）。
- 配置来源：`DALUO_TOOL_GROUPS`（JSON object：组名 → 工具名数组）；未配置 ⇒ 该事件永不出现、
  `fold` 的空数组、请求逐字节不变（零变化）。
- 工具面变化由既有 `prompt/system` 事件如实记录（工具名 + 指纹）；**不另写记录**——一次激活只落
  `tools/activated`，下一请求的 `prompt/system` 自然带出新工具面。
- 细节（组名规则、`load_tools` 语义、两道门、profile 叠加）见 `spec/tool-groups.md`。
