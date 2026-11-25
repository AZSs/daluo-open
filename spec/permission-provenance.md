# 权限请求的来源（provenance）：子代理 / workflow node / 团队成员

> 状态：**accepted（2026-09-24 立案；落 `41783b7`，2026-09-28）**。`spec/agent-parity-roadmap.md` 工作流⑤ 的 **`S-06`**。
> 来源：`spec/compat-security.md` §2.2「子代理权限带 provenance」（横向实读的该吸收项）。

## Problem Statement

**实测**（真 `AgentRunner` + 脚本化 `LlmClient` + 真 policy `ask` 规则 + 记录型 `askPermission`；
探针与逐字输出在 `.scratch/s-06-2026-09-24/`）：子代理命中 `ask` 规则时 ——

- 父运行的 `askPermission` **被调用 0 次**；
- 主日志与子日志**都没有 `ask/requested` 事件**；
- 子日志里只有一条 `tool/result`：`{ error: "权限拒绝：无交互通道，已拒绝——fail-safe（…）" }`。

即三个缺口：

1. **子代理没有权限通道**。`runSubagent` 调 `this.run` 时**没传** `askUser` / `askPermission` /
   `sessionGrants` ⇒ 命中 `ask` 的调用**静默**变成 fail-safe 拒。用户看不到提示、父会话查不到痕迹、
   子日志只有一句 error —— 一条「要不要批」的策略被静默改判成了「拒」。
2. **能力面不对称**。团队 peer（`runner.ts:769-772`）**显式继承**同一批通道，注释写得很清楚
   （「没有 askUser 就永远无法请求权限确认（只能失败）」）；子代理不继承。对等协作者能问、被派的执行体不能。
3. **问得出来也说不清是谁在问**。peer / workflow node 的请求经**父通道**落盘（通道绑定父日志，
   `createAskChannel(log)` 用 `log` 的 sessionId）⇒ 事件里的 `sessionId` 是**父**的 ⇒ 审计上分不清
   「主代理问的」与「某个子代理问的」。

## 参考语义（逐条取源）

- **来源的形状**：`zcodeInteractionRequestOriginSchema`（`ZCode/packages/shared/src/zcode-protocol-legacy-types.ts:154-166`，
  `.strict()`）= `{ kind: 'subagent', agentId, agentType, childSessionId, childTurnId?, description?,
  parentSessionId, parentToolCallId?, parentTurnId? }` —— 权限请求能追到**哪个子代理的哪次调用**。
- **它挂在哪个载荷上**：`zcodePendingPermissionSchema`（`zcode-protocol/index.ts:924-936`）里
  `origin: zcodeInteractionRequestOriginSchema.optional()` —— **待决权限载荷自带来源**，与
  `requestId` / `toolCallId` / `toolName` / `reason` / `riskLevel` / `input?` / `options[]` / `requestedAt` 并列。
  另有三处载荷同样带 `origin?`（`…/index.ts:1394` / `:2287` / `:2364`）。
- **同族的「工具调用归因」**：`zcodeToolCallBasePayloadSchema`（`…/index.ts:1306-1316`）——
  `toolCallId` + `parentToolCallId?` + `source: 'subagent'?` + `agentId?` + `agentType?` + `background?` +
  `childSessionId?`，即子代理镜像进父流的工具调用同样被归因。
- **明确不抄**：参考的 `origin.kind` 只有 `'subagent'` **一个** literal —— 我们有三类子运行（见决策 2），
  闭集按我们的形态定，不为贴参考把三件事挤成一个名字。

## Solution

### 决策 1：子代理继承父的权限通道（对齐 team peer 的既有口径）

`runSubagent` 把 `askUser` / `askPermission` / `sessionGrants` **显式继承**给子 run —— 与 peer 分支**同一写法**。
理由：子代理是**同一条会话里的执行体**，它命中的 `ask` 规则本来就是给「这条命令要不要人批」用的；
不给通道等于把「需要人批」静默改判成「拒」。**能力面差异要有理由，而这里没有理由。**

### 决策 2：请求带 `origin`，闭集三态

```ts
origin: {
  kind: 'subagent' | 'workflow-node' | 'teammate'
  agentId: string             // subagentId / `${workflowId}/${nodeId}` / 成员名
  agentType?: string          // 角色名（R9）；角色没声明就不带（不替请求方发明）
  description?: string        // 派它干的那句话（task / node.task）
  childSessionId: string      // 子运行自己的 sessionId
  parentSessionId: string
  parentToolCallId?: string   // 哪一次调用派的（见决策 3）
}
```

- 落成 **`ask/requested` 事件上的可选字段**（与 `riskLevel` 同款口径）：**可选取**、旧事件没有它就照旧解析
  ——「请求方没声明来源」与「这不合法」是两种失败，别混。
- `childSessionId` 虽然通常等于 `agentId`（我们的子运行 sessionId 就是规范名），**仍显式写**：
  让消费方**读**它、不必**反推**（反推的规则一改，消费者就悄悄错）。

### 决策 3：`parentToolCallId` 走「dispatch 注入」，不开新全局状态

`Tool` 接口已有**现成先例**：`provenanceScoped?: true` ⇒ dispatch 注入 `input.provenance = { sessionId, seq }`。
它的注释已经把理由写透：dispatch 那一步**同时握着 log 与 call**，是唯一不需要新状态的地方；
而进程内单例的旧实现「并发两个会话会互相改写 ⇒ 写出**假溯源**并永久落进记忆日志」。

本片照**同一形状**加 `toolCallScoped?: true` ⇒ dispatch 注入 `input.toolCallId` = **本次调用**的 id
（不是「run 开头算一次」的值）。派子运行的四个工具拿它当 `origin.parentToolCallId`：
`subagent` / `workflow` / `spawn_teammate` / `wake_member`（唤醒同样是「派一次活」——
成员复用同一会话与同一身份，只有 `parentToolCallId` 能区分「最初那次 spawn」与「这次唤醒」）。

### 决策 4：消费方（不铺空壳）

1. **UI 呈现**：`showAsk` 显示来源徽章（「来自子代理 `sub-xxx`：<任务摘要>」）—— 用户看到提示时就知道**是谁**在问。
2. **事件日志审计**：`ask/requested.origin` 可检索 —— 「哪次子代理调用触发了多少次确认」能直接从日志答。

## 边界（如实记未覆盖）

1. **CLI 没有结构化权限通道**（`cli/src` 只传布尔 `askUser`，无 `askPermission` 消费方）⇒ provenance 在 CLI 上
   **无从呈现**。本片**不动** CLI 的通道面（那是 `c1-permission-ask` / `b1-cli` 的事），只保证**core 与 HTTP/UI** 这条链完整。
2. **子代理的工具调用不镜像进父流**（参考 `source:'subagent'` 那半）—— 本片只做**权限请求**的归因。
   工具调用归因是另一片（`G5-15` 那批的进度转发已覆盖「看得见」这半，「父流里能按来源过滤」还没做）。
3. **`parentTurnId` / `childTurnId` 不抄**：我们的「轮」是 fold 出来的派生物、没有稳定 id
   —— 抄一个每次重放都会变的字段进协议，等于给自己造漂移。
4. **只读档自动放行不产生请求** ⇒ 没有 `origin`。那是「没问」，不是「不知道谁问的」——两者在审计上必须能分开。
5. **`subagent_send` 续跑不带 `parentToolCallId`**（2026-09-24 勘察发现）：它同样复用已有子会话再派一次
   （与 `wake_member` **同形**），但到当下为止它**本身没有任何判据**（全仓 `packages/*/test` 里搜不到
   `subagent_send`）⇒ 往一块无判据的地面加字段就是加不可见的代码。做法与其余四条**逐字同形**
   （`toolCallScoped` + 传 `parentToolCallId`），等它自己那片补判据时一起做。
   注：它的 `origin` **并不缺**（通道继承由 `runSubagent` 无条件给出，`kind` = `subagent`），只是缺「哪一次」这一格
   —— 可选字段的语义正是为这种情形留的。
6. **验证子代理（`verify_work`）是第四类子运行**，到当下为止**同样没有通道继承**（勘察：它的 `this.run`
   既不传 `askUser` / `askPermission` / `sessionGrants`，也不在闭集内）。**本片刻意不动它**，理由不是省事：
   验证者命中 `ask` 时若真能问，就会**阻塞在交互上**——而它是**完成门的一部分**（父级正等着它的裁决）
   ⇒ 「验证子代理能不能打断用户要授权」是一个**独立的设计问题**，该由它自己那片带着判据答。
   本片只保证「**不动**它」是**记录在案的判断**，不是漏掉。

## Testing Decisions

判据钉在**真被消费的那份数据**上：真 `AgentRunner` + 脚本化 `LlmClient` + 真 policy `ask` 规则 +
真 `EventLog` + 真 `createAskChannel`。★ 标最关键的五条：

- ★ **子代理命中 `ask` ⇒ 父通道真收到请求**（实测的反面）：`askPermission` 被调用、且请求的
  `origin.kind === 'subagent'`、`agentId` 是那个 subagentId。
- ★ **落盘重读**（不是内存 fold）：`EventLog.restore(file).snapshot()` 里的 `ask/requested` 带**同一个** `origin`。
- ★ **`parentToolCallId` 来自本次调用**：等于模型那次 `subagent` tool-call 的 id（照注入先例，不是 run 级常量）。
- ★ **三类来源各自的 kind**：workflow node ⇒ `'workflow-node'`、team peer ⇒ `'teammate'`（不是一律 `'subagent'`）。
- ★ **对照：主代理自己的 ask 不带 `origin`**（正例）—— 不许给所有请求一律贴来源。

另有三条：只读档自动放行**不产生**请求（不误报）；旧事件无 `origin` 经真日志重放照旧读出（读侧兼容）；
闭集外的 `kind` 在落盘前被拒（写侧校验）。

实现期又补了一条（决策 3 的边界情形，实测形状与 spawn 不同）：**`wake_member` 唤醒后发的确认，
`parentToolCallId` 指向那次唤醒**（不是最初那次 spawn）——两次调用复用同一会话与同一身份，
`agentId` 相同而「哪一次」不同，这条在 `agentId` 上**看不出来**，只有 `parentToolCallId` 能钉。
配套还有一条**测试装配**上的修正：`allow-session` 那条判据起初漏了会话授予账本
（生产里它在 `server.ts` 装配、一个实例两个口），漏装配 ⇒ 子代理的那次确认**不会**被放行、
判据超时；现已按生产形状接上（`createAskChannel({ grants })` + `RunInput.sessionGrants` 同一个实例）。

## Out of Scope（附理由）

- **CLI 的结构化通道**：见边界 1。
- **子代理工具调用的父流镜像**：见边界 2。
- **`subagent_send` 续跑的归因**：见边界 5（那块地面本身还没有判据）。
- **验证子代理的通道与归因**：见边界 6（「验证者能不能打断用户」是独立的设计问题）。
- **`escalate`（提权请求）的归因**：`escalation.ts` 的 fail-closed 分支不经过 ask 通道，形状不同；
  等它自己那片（`agent-parity` 的提权族）一起做，别在这里顺手改。

## 演进

> 这一节已迁出（2026-11）：正文见 `permission-provenance-history.md`（同名小节）。

---

## 决策 6：**后台**子执行体不继承 ask 通道（2026-11-25）

决策 1 让子代理继承 `askUser` / `askPermission` / `sessionGrants`，理由是「不继承 = 把需要人批的
操作静默改判成拒」。那条理由对**前台**子代理成立（人就在屏前，确认框有人看），对**后台**不成立：

- 后台子代理可能在父 run 收尾**之后**才撞到 ask 规则，那时屏上已经没有「这一轮」了，弹框既没人看，
  又与「后台子代理不往主屏冒事件」（`spec/tui.md` 刀73）自相矛盾；
- 对齐两家：claudecode 的 `canShowPermissionPrompts` 默认 `!isAsync`（后台子代理不弹确认）；
  codex 把子代理的 approval 钉成 `AskForApproval::Never`。

**做法**：`runner.runSubagent` 在 `静默 === true`（后台）时**不传**三个通道；于是 policy 的 ask
走它自己的 fail-safe **拒**，子运行收到结构化拒绝后自行换策略。同时给后台子代理追加
`BACKGROUND_CHILD_PROMPT`（「没有人能当场回答你的确认请求……换一个不需要确认的做法」），
否则模型会拿一条注定被拒的命令反复重试。

**判据**：`packages/core/test/agent/subagent-event-agent.test.ts`——后台子代理的会话日志里有那条纪律
（真 runner + 真子会话日志）；三个通道的接线全部受 `静默 !== true` 闸控制（接线判据）。

**不动**：前台子代理仍继承（决策 1 原样）；`ask_user_question` 本来就不在子代理工具面里
（`askQuestion` 从未继承），所以「子代理能不能问问题」这条边界没有变化。
