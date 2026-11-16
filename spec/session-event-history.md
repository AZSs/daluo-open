# session-event.md 的演进记录（2026-11 从 `spec/session-event.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进加入：todo/update 事件


agent 进度清单（`spec/todo.md`，工具对齐批次 2）——按契约演进法则加入（非 v1 最小集原成员）：

```ts
// 待办条目（todo/update 的整表载荷）
const TodoSchema = z.object({
  id: z.string(),
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
})
const TodoUpdateSchema = BaseEventSchema.extend({
  type: z.literal('todo/update'),
  todos: z.array(TodoSchema),
})
```

- **全量替换语义**：每次 `todo/update` 整表覆盖 `state.todos`（fold 整表替换，非差分合并）；模型重写时保持 id 稳定。
- 加成员不改 v1 事件——演进防线测试保证老 fixture 仍绿。

## 演进加入：verify/verdict 事件（2026-09-15）


独立验证者的**结构化结论**（`spec/a2-plan-goal.md` A2b-6）——按契约演进法则加入：

```ts
const VerifyVerdictSchema = BaseEventSchema.extend({
  type: z.literal('verify/verdict'),
  verifierId: z.string(),           // verify-<uuid>，与验证者独立日志一一对应
  claim: z.string(),                // 被验证的主张原文
  verdict: z.enum(['verified', 'falsified', 'inconclusive']),
  artifacts: z.array(z.string()),   // 验证主体
  subjectHash: z.string().optional(),
  turns: z.number().int().nonnegative().optional(),
  usage: LlmUsageSchema.optional(),
  stopReason: z.string().optional(),// 被截断的原因（budget-turns / budget-time）
  logFile: z.string(),
})
```

- **为什么必须进日志**：此前验证者在事件流里**完全不可见**——完成门只能对**工具结果文本**做子串匹配
  （`独立验证结果：verified`）。两个后果都不可接受：①与「会话真相 = 事件日志」不相称（结论是文本、
  重放不出来）；②**一段自由文本就能骗过闸**（执行者自己写一行同样的话）。改读结构化字段后，
  完成门的判据是「存在 `verify/verdict` 且 `verdict === 'verified'` 且 `seq > 最后一次改动`」。
- **`turns` / `usage` 是成本可见性**：验证者跑多久、烧多少，父级与 `daluo usage` 都看得到
  （实测一次审计 82–137 轮 / 16–37 分钟，此前父级全程无感）。
- **`stopReason` 是诚实边界**：被预算截断的验证**不算通过**（工具侧把 verdict 降级为 inconclusive
  并在文本里写明原因与放宽旋钮）——只有跑完的验证才有资格说 verified。
- **fold 语义**：`case 'verify/verdict': return state`（与 `subagent/start|report` 同款 no-op）——
  结论不投影进 messages（模型读的是工具结果文本），**完成门直接读事件**。
- 加成员不改 v1 事件——演进防线测试保证老 fixture 仍绿（union 变宽，既有成员不变）。

## 演进加入：plan/mode + goal/set 事件


计划模式 + 会话目标（`spec/plan-mode.md` + `spec/goal.md`，工具对齐批4）：

```ts
const PlanModeSchema = BaseEventSchema.extend({ type: z.literal('plan/mode'), active: z.boolean() })
const GoalSetSchema = BaseEventSchema.extend({
  type: z.literal('goal/set'), goalId: z.string(), objective: z.string(),
  status: z.enum(['active', 'paused', 'completed', 'blocked']), criteria: z.string().optional(),
})
```

- plan/mode → `state.planMode`（跨回合只读护栏信号）；goal/set → `state.goal`（upsert 覆盖，单目标）。
- 加成员不改既有事件——演进防线测试保证老 fixture 仍绿。

## 演进加入：会话生命周期三事件（2026-09-15）


会话生命周期 rename / fork / archive（`spec/session-lifecycle.md`，M1-3）——按契约演进法则加入：

```ts
const SessionRenamedSchema = BaseEventSchema.extend({
  type: z.literal('session/renamed'),
  title: z.string().min(1),            // 非空：空改名是用户错误，schema 层 fail loud
})
const SessionArchivedSchema = BaseEventSchema.extend({
  type: z.literal('session/archived'),
  archived: z.boolean(),               // 单类型带布尔（unarchive = 同一位翻转），对齐 goal/set upsert 先例
})
// 出生记录**不另立事件**，而是挂在出生事件上（2026-09-15 重写；理由见 spec/session-lifecycle.md 决策 2）：
// ① 首事件即自描述；② 复制中断的日志仍说得出自己是 fork（对比 length 与 seq 还能判出不完整）；
// ③ 不必把源会话的 session/created 改个 id 抄过来——那是源的身份声明。
const SessionCreatedSchema = BaseEventSchema.extend({
  type: z.literal('session/created'),
  forkedFrom: z.object({
    sessionId: z.string(),             // 源会话 id（稳定身份；文件名只作人类可读的指路）
    file: z.string(),                  // 源日志文件名（basename）
    seq: z.number().int().positive(),   // 切割点：新会话继承了源 [1..seq]（必须落在回合边界上）
  }).optional(),                       // 缺省 = 普通新会话（零迁移）
})
```

- **为什么是会话自身日志的事件**（而非全局注册表）：会话元数据属于会话本身，塞进注册表等于
  多一份「可被外部编辑的第二真相」（workspace 需要第三种日志是因为它跨项目共享，会话不是）。
- 三者都是**元数据**：fold 只投影状态字段（`state.title` / `state.archived` / `state.forkedFrom`，
  最新值胜出），**不进 messages**、**compaction 不触碰**——同 planMode/goal 的既有处理。
- `forkedFrom` 之所以是 `session/created` 的字段而不是独立事件：出生记录要与出生**原子**（见上）。
- 归档**不移动、不改动文件**：「显式取回」= 再 append 一条 `archived: false`（文件从未被锁，
  `--resume` 续跑照常）。
- **fork 的写入形态**（细节在 `spec/session-lifecycle.md` 决策 2）：新日志 seq 1 = 带 `forkedFrom` 的
  `session/created`，随后复制源 `[2..seq]` 并**逐事件只重写 `sessionId`**（`EventLog.append` 校验
  「sessionId 与首个事件一致」，且两份活跃日志不能共享身份）——因跳过源的出生事件，重编号与源**逐条对齐**。
- **加了字段也要老 fixture 仍绿**：`forkedFrom` 是 optional，不带它的 `session/created` 照样合法（零迁移）；
  加事件成员同理（union 变宽、既有成员不变）——这条由演进防线测试保证。
- **未知字段在「复制」路径上保真**（2026-10-15，`spec/session-lifecycle.md` 决策 2 的同款落地）：
  本仓的零迁移靠**新增可选字段**，而 zod 的 `z.object` 缺省是 **strip**（契约不认识的键被静默丢掉）——
  于是**唯一的重写路径** fork 成了漏洞：用旧版 fork 新版写的日志，新字段在重新序列化那一刻消失。
  口径：**读**（`loadEvents*`）仍以本版 schema 为准（不认识的不解释）；**复制**（`loadRawRecords`）交原始
  记录，只重写身份字段与校验和 ⇒ 字节保真。判据见 `test/session/lifecycle.test.ts` 的「未知字段保真」。
  边界：不做全局 `passthrough`（那会改掉每一次 parse 的语义与校验和/深比较的既有口径，实测波及 33 条判据）；
  只把「复制」这一条语义单独钉住。

## 演进加入：审批/提问事件（ask/*，spec/ask-channel.md）


**权限 ask** 原先只有内存哨兵（`spec/c1-permission-ask.md` 决策 5 的「不进日志」）——「谁在什么时候批了
哪次 write .env」无记录，UI 也读不到。结构化提问的问答本来就落盘（tool-call input / tool/result output，
见 `ask-user-question.ts` 头注）；本组事件给两档一个**统一面**，让 UI 只订阅一种形状（理由与那层重复写在
`spec/ask-channel.md` 决策 1）。

```ts
const AskRequestedSchema = BaseEventSchema.extend({
  type: z.literal('ask/requested'),
  id: z.string(),
  kind: z.enum(['permission', 'question']),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional(),
  multiSelect: z.boolean().optional(),
  toolName: z.string().optional(),          // 触发它的工具（呈现时标「批准什么」）
  expiresAt: z.string().optional(),          // 超时即按拒绝收尾（fail-safe 不破）
})
const AskAnsweredSchema = BaseEventSchema.extend({
  type: z.literal('ask/answered'),
  id: z.string(),
  allow: z.boolean().optional(),             // permission 档
  answer: z.string().optional(), selected: z.array(z.string()).optional(), // question 档
  reason: z.enum(['user', 'timeout']).optional(),
})
```

- **元数据**（不进 `messages`）：c1 决策 5 真正要保的那条——**LLM 看不到中间提问过程**——照旧成立。
- `fold` 投影 `asks.pending = requested − answered`；未知 id 的应答、重复 id 的请求、空问题 → 拒应用 + 记 `asks.failures`。
- 应答只对**待应答**项有效（一条决定只用一次）：重复应答在 fold 层被拒、在通道层直接抛（HTTP 侧映射 409）。

## 演进加入：反馈事件（feedback/*，spec/message-feedback.md）


批阅结论落进会话真相。**元数据**（不进 `messages`）——这就是 dsh 那句的实现方式：
"Recording appends one authoritative **log-only** event and **does not start model work**"
（`feedback/command-feedback/src/index.ts:4-7`）。

```ts
const FeedbackRecordedSchema = BaseEventSchema.extend({
  type: z.literal('feedback/recorded'),
  id: z.string(),
  kind: z.enum(['message', 'session']),        // message=某条消息（要 messageSeq+rating）；session=整会话（要 note/category）
  rating: z.enum(['positive', 'negative']).optional(),   // 对齐 dsh MessageFeedbackRating
  messageSeq: z.number().int().optional(),
  category: z.string().optional(),
  note: z.string().optional(),
})
const FeedbackRetractedSchema = BaseEventSchema.extend({ type: z.literal('feedback/retracted'), id: z.string() })
```

- 撤回是 **log-only**：只标记不再计入，**不删历史**（dsh `MessageFeedbackDelete` 原文：
  *Log-only deletion; earlier ratings and notes remain in the log*）。
- 空白 `note`/`category` 按**未提供**处理（dsh 原文：*blank text is recorded as absent*）——
  **两层都做了这句归一化**（助手落盘前 + fold 投影），变异记录显示单层去掉不判红、两层一起去掉才红
  （纵深防御，不是用例没钉住）。
- `fold` 投影 `feedback.entries = recorded − retracted`；违规（重复 id、撤回未知 id、message 缺字段、
  session 全空）拒应用 + 记 `feedback.failures`。

## 演进加入：输入队列事件（inbox/*，spec/input-queue.md）


用户排给会话的话**持久在日志里**（不是进程内内存）——`pending = queued − removed − delivered`，
与团队消息的 queued/delivered 同构（`fold.ts` 的 `FoldedTeam.delivered` 注释即此口径）。

```ts
const InboxQueuedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/queued'),
  id: z.string(),                                  // 空串是**值**问题，归 fold 判（schema 只管结构）
  content: z.string(),
  placement: z.enum(['queued', 'steering']),        // steering=下一轮 request 带上；queued=下一回合的输入
})
const InboxEditedSchema = BaseEventSchema.extend({ type: z.literal('inbox/edited'), id: z.string(), content: z.string() })
const InboxRemovedSchema = BaseEventSchema.extend({ type: z.literal('inbox/removed'), id: z.string() })
const InboxRequeuedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/requeued'), id: z.string(), placement: z.enum(['queued', 'steering']),
})
// message/user 同时加一个 optional 字段（**投递回执**）：
//   inboxId?: string —— 这条 user 消息来自哪条待发项；它就是「已投递」这件事本身。
```

- 对应 dsh：`SessionPromptRequest.mode: 'queue' | 'steer'`、`SessionQueuedItem.placement`、
  `QueueAction = edit | remove | steer`、`updateQueue`（`spec/input-queue.md` 决策 1 有逐条出处）。
  **`inbox/requeued`（改档）是我们补的**：dsh 只有单向 `{kind:'steer'}`，反向没有——不假装对齐。
- 违规（未知/已投递/已移除的 id、重复 id、空内容）在 fold 层**拒应用 + 记 `inbox.failures`**（不抛：
  已落盘的事件抛错会造成磁盘/内存分叉，与 `FoldedTeam.failures` 同款）；写入侧的助手在**落盘前**先拒
  （`packages/core/src/session/inbox.ts`）——两层，理由同 `spec/workspace.md` 决策 4。
- **零迁移**：`inboxId` 是 optional、新事件是 union 新成员，老日志与新日志互不影响（演进防线测试覆盖）。

## 演进加入：compaction/summary 事件


compaction 是**首个按契约演进法则加入的事件**（非 v1 最小集原成员）。`spec/compaction.md` 定义：

```ts
// SessionEvent union 加成员：
{
  type: 'compaction/summary'
  summary: string                      // 规则摘要文本
  keepMessages: number                 // 保留最近 N 条原消息
  shadowedToolCallIds: string[]        // 被摘要覆盖的 tool result id
}
```

- 加成员不改 v1 五事件——**演进防线测试保证老 fixture 仍绿**（spec Testing ④）。
- 新代码读老日志（无 compaction 事件）→ 正常；新日志读（含 compaction）→ fold 处理之（见 spec/fold.md + compaction.md）。
- **后续加的字段**（都是可选 ⇒ 零迁移，逐条在 `spec/compaction.md` 演进节）：`attachments` / `attachmentsSkipped`
  （P0-2 压缩后重注文件）、`summarySource`（`G1-43` 摘要来源四态：`explicit` / `llm` / `rule` / `rule-degraded`）。

## 演进加入：session/model-changed 事件（2026-09-16）


会话内模型切换（`spec/session-model.md`，M2-7）——按契约演进法则加入（union **变宽**，既有成员不变）：

```ts
const SessionModelChangedSchema = BaseEventSchema.extend({
  type: z.literal('session/model-changed'),
  model: z.string().min(1),   // 非空：空模型名是用户错误，schema 层 fail loud（同 renamed 的 title）
})
```

- **元数据事件**（同 `session/renamed`）：fold 投影 `state.model` 最新值、**不进 messages**、compaction 不触碰
  ——「切换模型」不是对话内容，它是会话配置。
- **派生规则**：某条事件生效的模型 = **它之前最后一条 `session/model-changed`**；没有就是配置默认值。
- **与上游的分歧（如实记）**：dsh 的 `selectModel` 只做运行态 `selectForNextRequest` + 存全局默认，
  **不往会话日志写**——在 dsh 里「这条回答是哪个模型产的」在会话记录里查不到。我们写，理由同 `@` 引用那次：
  真相是日志，而「谁产出了这句话」是事实不是显示状态。
- 老 fixture 仍绿（union 变宽，既有成员与字段一个没动）。

## 演进加入：command/run + command/done 事件（2026-09-15）


宿主斜杠命令的生命周期（`spec/commands.md`，M2-1）——按契约演进法则加入：

```ts
const CommandRunSchema = BaseEventSchema.extend({
  type: z.literal('command/run'),
  commandId: z.string(),          // c-<uuid>，配对 run/done
  name: z.string(),
  args: z.string().optional(),    // recordArgs:false 的命令不落（敏感命令的面）
  source: z.literal('user'),      // 发起方（v1 只有用户输入行）
})
const CommandDoneSchema = BaseEventSchema.extend({
  type: z.literal('command/done'),
  commandId: z.string(),
  outcome: {                      // settle 语义：handler 抛错/中止 → kind:'error'
    kind: z.enum(['ok', 'error']),
    message: z.string().optional(),
  },
})
```

- **log-only**：fold 对两事件 no-op——不进 messages、不动任何投影状态。命令是**宿主动作**
  不是对话内容（dsh 原文语义：*without sending it to the model*），与 `session/renamed` 同类；
  事件的用途是**审计与重放**（用户何时敲了什么命令、结果如何）。
- run 在 handler 调用**前** append，done 在 settle 后 append；`commandId`（`c-<uuid>`）配对。
  admission miss（未知名 / 非命令行形态）不落事件——没进过 handler 就没有历史。
- 加成员不改既有事件——演进防线测试保证老 fixture 仍绿（union 变宽，既有成员不变）。

## 演进加入：`message/assistant` 的 usage（2026-09-14）


**动机（跨项目实读，见 `spec/compat-guards.md` §5）**：dsh 把 token 用量**持久化在事件负载**里
（`usage?: TokenUsage{inputTokens,outputTokens,totalTokens?,cacheReadTokens?,cacheWriteTokens?}`），
这是「批阅 / 成本 / 跨 run 分析」的共同前置。daluo 此前只在**进程内**用它
（预算计数 `request-step.ts:222` + 估算器校准 `:226`），**不落日志** → 想算「这次 run 烧了多少 token」
只能重跑，任何平台接进来也**没有数据可上报**。

**决策**：

- `message/assistant` 增**可选**字段 `usage: { promptTokens, completionTokens }`。
  字段名与 LLM 客户端 `LlmResponse.usage` **同源**（`llm/client.ts:51`），不引入第二套命名
  （dsh 的 `inputTokens/outputTokens` **不照搬**——我们已有单一来源，改名要全链漂移）。
- **provider 没回 usage → 字段缺省不写**（不写 `{0,0}`）：**「没拿到」与「用了 0」是两回事**，
  伪造 0 会被算进均值/总量，把缺失洗成事实。流式路径的 usage 是「末块带才累计」
  （`client.ts:284-288`），故缺省路径真实存在。
- **只记真实用量，不记成本**（无定价表；`spec/budget.md` 已把 USD 列为 Out of Scope）。
- **缓存 / 思维 token：已按真 provider 字段名记**（同日兑现上一版的「待确认后再加」）。
  探针（真 endpoint，原始载荷，非猜测）：

  ```json
  {"prompt_tokens":35,"completion_tokens":16,"total_tokens":51,
   "prompt_tokens_details":{"cached_tokens":0},
   "completion_tokens_details":{"reasoning_tokens":16}}
  ```

  → `usage` 增两个**可选**成员：`cachedTokens`（缓存命中；定价上通常便宜一个量级，也是
  **prompt cache 有没有生效的唯一观测面**）、`reasoningTokens`（思维链占用的输出，已含在
  `completionTokens` 内，单记是为了解释「为什么回复这么短」）。
  **`total_tokens` 不记**（= prompt+completion，可派生；本仓不存冗余状态）。
  解析收敛为**单一函数** `parseUsage`（`llm/client.ts`）——非流式与流式**同一来源**，
  不再各写一份映射（此前两处重复）。
- **符合契约演进法则**（本 spec §5）：**加可选字段、老 fixture 仍绿**；老日志无该字段 → 读侧按「不计入」处理。
- **fold 不消费**：usage 是**记录事实**，不是投影输入，`state.messages` 形态不变（fold 只读 content）。
  读侧聚合走**纯函数** `sumUsage(events)`（`session/usage.ts`）——与「真相在日志、派生可重算」一致。

```ts
// message/assistant 追加成员（其余不变）
usage?: { promptTokens: number; completionTokens: number }   // 缺省 = provider 未回
```

**消费侧（避免「落盘即死字段」）**：`daluo usage [logFile]`（只读命令，无需 LLM 凭证）——
列会话的请求数 / prompt / completion / 合计；`sumUsage` 同时是批阅与后续成本看板的原语。

## 演进：`message/assistant` 新增 `reasoning` 分片（2026-09-16）


按「契约演进法则」（联合**扩大**而非破坏）加了一个内容分片：

```ts
{ type: 'reasoning', text: string }   // 思维链（deepseek reasoning_content）
```

- **为什么**：provider 在思考模式下要求把 `reasoning_content` 回传，而**跨进程续跑**只能靠日志
  （`spec/llm-transport.md` 演进3，同日两次修订：先做内存携带，再改判为落日志）。
- **fold**：内容分片原样保留（fold 不看分片种类）——不变式 `current === foldSession(events)` 不变。
- **不进模型正文**：`to-llm` 的 text 映射只认 `isTextPart`；reasoning 只用来给**带工具调用的助手轮**
  填 `reasoning_content`（线协议字段）。
- **不进检索**：`search` 只搜 `user` 文本与 assistant 的 `text` 块（判据 2 已钉住「工具输出不参与检索」，
  这里补一条「思维链同样不参与」）。
- **不占轨迹格**：`trajectory` 显式跳过（它是那一轮的推理，不是独立步骤）。
- **会随压缩消失**：它和 messages 窗口一起被折叠掉（压缩后的老会话不再回传那些推理——与「老消息本来也不在窗口里」一致）。
- 判据：schema 解析通过（含坏形状 fail loud）、fold 不变、`to-llm` 只挂给工具轮、**续跑能从日志带回**、
  检索不含思维链、页面历史画成默认收起的块。

## 演进：`tool/result` 新增可选 `present`（2026-09-16）


```ts
present?: { title: string; kind?: string }   // 工具自带的呈现元数据（人话标题 + 类别）
```

- **为什么要**：呈现层原来只能**从参数猜**一行摘要（`toolSummary`：取 command/file_path/pattern…），
  而**工具自己**最清楚这一步在干什么。对齐 dsh 的 `{card,title,description}`——我们只借
  「工具负责说清这一步是什么」这一半（不借它的客户端插件/专用视图体系，见 `spec/web-ui.md` 决策 4）。
- **谁来填**：`Tool.present?(input) → {title, kind?}` 是**纯函数**（只看 input，不做 I/O、不读时间随机），
  dispatch 执行后把结果写进这条事件。*纯*是硬要求：它要落日志，不纯就没法重放对齐。
- **可选**：没声明 `present` 的工具照旧——呈现层回退到「从参数猜」，老行为不破。
- **不喂 LLM**：同 `maxResultSizeChars`，是**执行旋钮**，不进 `parameters`/`description`（不花 token、不改模型行为）。
- 判据：schema 收可选字段；dispatch 真把它落进事件（带/不带两遍对照）；呈现层优先用它、空标题回退、
  `kind` 缺省不显示（变异：无视工具给的标题 ⇒ 判据红）。

## 演进：`tool/result` 新增可选 `exitSemantics`（2026-09-21，G2-20）


```ts
exitSemantics?: { code: number; label: string }   // 「否定退出码」：跑完了、答案是「没有」，不是故障
```

- **为什么要**：命令的退出码不是布尔——`grep` 无匹配（1）、`diff` 有差异（1）、`test` 条件为假（1）。
  bash 工具据此把这类结果报成**成功**（人话标签写进 `output` 正文）。但**判定器**（完成门
  `completion-guard` 的「改过代码必须有通过的验证」）必须能**结构化**认出第三种态：
  它**不是失败**（不该触发重试/不该算验证失败），也**不是通过**（`grep` 没找到不是任何东西的验证证据）。
- **为什么与 `output` 分开**（本字段存在的唯一理由，2026-09-21 自审抓出）：`output` 会过 dispatch 的
  **结果预算**那一步（超限换 stub / 内联省略），挂在正文形状上的标记会被**冲掉**——判定器于是把
  「答案是否定」重新看成「不是 error ⇒ 通过」。可达路径不是理论：
  `npx jest 2>&1 | diff - tests/baseline.txt` 命中验证模式词边界、末段 `diff` 的 1 = 有差异、
  输出天然可超 50k ⇒ 一条正常「拿当前输出比基线」的验证会**静默假通过**。
  同 `images` / `present` 的分工：**模型看的走 `output`，判定事实走事件字段且不过预算**。
- **谁来填**：命令类工具（现在只有 bash）产出否定退出码时填。**存在即否定**——真故障走
  `{ error }` 结果，不需要这个字段；`output` 仍是给模型的人话正文（标签也在里面，模型直接读得到）。
  **后置钩子把结果拦成 `block`（变 error）时，本字段一并丢掉**（`tool-dispatch` 的出口）——
  `{ error }` + 语义是自相矛盾的组合，会让判定器面对两份互相打架的事实。有判据钉这个组合形态
  （挂一个返回 `block` 的 `tools/post-execute` 监听器跑一遍）。
- **不喂 LLM**：模型读 `output`；本字段不进请求投影（`to-llm` 不看它）。
- 判据：schema 收可选字段且旧事件零迁移；dispatch 真把它落进事件；**超限被换成 stub 时字段仍在**
  （预算不改写判定事实）；完成门据此不算通过（`tool-result-budget.test.ts` + `completion-guard.test.ts`）。

## 演进：`tool/result` 新增可选 `falseGreen`（2026-09-22，G5-48 / P0-04）


```ts
falseGreen?: { declaration: string; sample: string }   // 「exit 0 但自称零用例」：没验到东西，不是通过
```

- **为什么要**：**退出码 0 不等于验过**。`npx vitest run --passWithNoTests` 在**一条测试都没匹配到**时
  照样退 0，输出明说「No test files found, exiting with code 0」；`pytest` 收集到 0 个用例时原本退 5，
  一旦被 `|| true` / 管道末段掩盖也变成 0。完成门此前把这些一律记成「验证通过」⇒
  **「什么都没验」= 「验过了」**，闸比缺口本身更糟（与 `exitSemantics` 同族的问题，但另一条轴）。
- **为什么与 `output` 分开**：同 `exitSemantics` ——`output` 会过 dispatch 的**结果预算**
  （超限换 stub / 内联省略），挂在正文形状上的「No test files found」会被**冲掉**，
  判定器于是又把「没验到东西」看成「不是 error ⇒ 通过」。判定事实必须不过预算。
- **谁来填**：命令类工具（现在只有 bash）在**源头**算（此刻全文还在手上），
  表与判定在 `agent/false-green.ts`（**每条模式都有真跑取到的原文样本**，出处分
  `verified-local` / `upstream` 两档——「断言先取源」，不许凭印象写模式）。
  **后置钩子把结果拦成 `block`（变 error）时，本字段一并丢掉**（同「不许出现自相矛盾组合」的纪律）。
- **不喂 LLM**：模型读 `output` 正文；本字段不进请求投影。
- **两条都是「不算通过也不算失败」**：`exitSemantics`（否定退出码）与 `falseGreen`（零用例声明），
  真故障一律走 `{ error }`。完成门只如实**记数点名**（`inspectVerification().falseGreenRuns`，
  提醒文案要告诉模型「那条命令不算验证」，否则它只会把同一条命令再跑一遍）。
- 判据：schema 收可选字段且旧事件零迁移、脏形状拒；dispatch 真把它落进事件；
  **超限被换成 stub 时字段仍在**；拦成 error 时一并丢掉；完成门据此不算通过
  （`tool-result-budget.test.ts` + `completion-guard.test.ts` + `false-green.test.ts`）。

## 演进：`compaction/reclaim`——闸的裁决留痕（2026-09-22，工作流② 自审后续 M6）


```ts
compaction/reclaim {
  committed: boolean                                     // 候选是否替换了历史
  reason: 'unchanged' | 'no-reclaim' | 'below-reclaim-floor' | 'reclaim-above-floor' | 'forced'
  beforeTokens: number; afterTokens: number
  reclaimedTokens: number; reclaimRatio: number; changed: boolean
  ignorable: true
}
```

- **为什么要**：reclaim 闸算出了 `committed/reason/estimate`，但生产路径只读 `committed`
  （`request-step.ts` 的 `if (!verdict.committed) break`）⇒ 产物里看不出「**这次为什么没压、差点多少**」。
  拒绝那支尤其要紧：**什么都没发生，但摘要那次 LLM 调用已经付过钱了**。
- **`ignorable: true`**：本事件**不进 fold 投影**、不参与任何会话语义（纯诊断）——旧版读到它跳过 + 如实报告即可
  （信封本身有判据：跨版本读的契约不能少）。`fold` 里是**显式表态**（不是靠兜底）。
- **不喂 LLM**：模型看不见它；读侧（`daluo usage` 一类）从**事件**取它，不从 fold 态取。
- **提交与拒绝都记**（同一个类型，`committed` 区分）：提交那支的 `estimate` 是压缩经济学审计的原料；
  顺带把「跨轮反复被拒」的代价变成可查的数字（后续的「拒绝跨轮冷却」要接它）。
- 判据：schema 收该事件且**词表与 `reclaim-gate.ts` 同源**（`z.enum` 列全 5 个 reason）；
  拒绝/提交/force 三支都留痕且数字与裁决一致；不进 fold 投影；`ignorable` 信封在；
  **记事件不改行为**（`compaction/summary` 仍是唯一动历史的那个）。

## 演进：新增 `prompt/cache-break`（2026-09-21，G1-04）


```ts
prompt/cache-break {
  findings: { field: 'system'|'tools'|'tool-schema'|'model'|'history-rewritten'; before: string; after: string; detail?: string }[]
  prevSystemSeq?: number   // 上一次 prompt/system 的 seq：复盘据此取回原文
  ignorable: true          // 纯遥测，不进 fold
}
```

- **为什么要**：「这次为什么没命中缓存」此前**答不出**（只有命中率数字）。逐字段归因落成事件后，
  读侧（`daluo usage`）与离线复盘都能答；`before/after` 是指纹或名字，**正文按 `prevSystemSeq` 取**
  （前后两份 `prompt/system` 都在日志里，不复制正文进本事件）。
- **为什么不写 `.diff` 文件**（参考实现 claudecode 是写文件）：那是日志外的第二份派生物
  （要清理、要与日志对齐、只有离线工具能用），而本仓的「落盘」就是 append-only 事件日志。
- **`ignorable: true`**：本事件**不进 fold 投影**、不参与任何会话语义——旧版读到它跳过 + 如实报告即可
  （这正是该信封的用途，见本文件头部）。fold 里有对应 case（**显式表态**，不是靠兜底）。
- **`fold` 与渲染**：`fold` 里 no-op；Web 界面**显式不画行**（诊断事实不是对话内容，可见面在
  `daluo usage`）——`event-render-coverage.test.ts` 要求每种新类型都表态，这条就是表态。
- 判据：schema 收该事件 + 脏形状拒；fold 显式表态且不改变其余语义；登录后 `daluo usage` 能读出并渲染。

## 演进：`memory/extract` 增加 `error`（2026-10-19，记忆自审 P2）


```ts
memory/extract {
  admitted: string[]; rejected: { key: string; reason: string }[]
  superseded?: string[]
  failedClosed?: boolean     // 已有：LLM 输出不可解析
  error?: string             // 新增：提取那次 LLM 调用**自己抛错**（网络/HTTP/超时），取错误摘要（≤500 字）
  ignorable: true
}
```

- **为什么要**：`failedClosed` 只覆盖「拿到输出但解析不出来」；**调用本身抛错**（网络断、5xx 重试耗尽、
  超时中止）此前直接进 runner 的空 `catch {}` ⇒ **零痕迹**。于是事后只看日志时，「这一轮为什么一条都
  没记住」有三个完全不同的原因（没值得记的 / 解析失败 / 调用挂了）**不可区分**。
- **只增不改**：可选字段 ⇒ 既有日志零迁移；`ignorable: true` 不变（纯诊断、不进 fold）。
- **与撤销的关系**：授权撤销时**仍然不落**这个事件——那次提取根本没发生（见 `a4-memory.md` 自审修正）；
  只有「真发起了调用、然后失败」才落，`error` 与 `admitted: []` 同时出现。
- 判据：`auto-extract-error.test.ts`（真跑一轮：提取调用 5xx ⇒ 日志里恰有一条带 `error` 的事件、
  `admitted` 为空、`failedClosed` 不出现、`ignorable` 为 true；成功路径不带 `error`）。

## 演进：message/user 加 images（2026-10-20，刀72）


用户自己贴的图（`spec/tui.md` 第 72 条）——按契约演进法则给**既有事件**加可选字段：

```ts
const UserImageSchema = z.object({
  path: z.string(),                          // 落盘后的绝对路径（字节在 .daluo/tool-results/user-images/）
  mediaType: z.string(),
  bytes: z.number().int().nonnegative(),
  width: z.number().int().positive().optional(),   // PNG/JPEG/GIF/WebP 的头读得到才写，读不出不编
  height: z.number().int().positive().optional(),
})
// message/user 新增：
//   images?: UserImage[] —— 用户随这句话附上的图（可选；老日志没有它照常解析）
```

- **为什么只记引用、不记字节**：与 `tool/result.images` 同一条纪律——日志只记真相、不搬运大对象
  （会话日志要被分享/导入/回放，几十 MB 的 base64 塞进去就废了）。代价是「图文件被清掉后那次请求退回纯文本」，
  由 `planUserImages` 如实说明（同工具图）。
- **为什么与那句话同一条事件**：拆成两条（一条文本、一条图）会让「这张图」与「这句话」在日志里对错位，
  模型与重放都可能配错对。
- **投影**：`to-llm` 里那条 user 消息**就地**变成 `[text, image_url…]`；没有图的消息**保持纯字符串**
  （老形态一字不改，前缀缓存与既有 20+ 条判据都按字符串写）。没声明视觉则不发图、只加一句说明。
- **零迁移**：可选字段，老日志与新日志互不影响（`user-images.test.ts` 里那条「没有 images 就不建键」的判据钉住它）。

## 演进：`tool/result` 新增可选 `unchanged`（2026-10-22，GitHub issue #1）


```
unchanged?: true   // 「世界没有变，我在等」——工具自报，两层重复门据此豁免
```

**为什么是事件级字段而不是正文里的词**：同 `exitSemantics` / `falseGreen` 的分工——`output` 会过
dispatch 的**结果预算**（超限换 stub / 内联省略），而「这次是在等」是**判定事实**（`spec/repeat-reminder.md`
决策 10 的输入），挂在会被改写的正文形状上就会被冲掉。**存在即在等**。

**为什么不推断**：`readOnly + 结果相同` 的启发式会放走 2026-09-14 那次事故的整类形态（只读工具同参同结果
无限重复）——那正是本字段要区分开的东西。只认工具自报。

**口径**：可选 ⇒ 既有日志零迁移；`z.literal(true)` ⇒ 写 `false` 是脏形状（拒收），与「存在即事实」一致；
不喂 LLM（模型读的是 `output` 正文里的人话）。

## 演进：新增 `context/report`（GitHub issue #2 后半，2026-10-22）


```ts
context/report {
  type: 'context/report'
  ignorable: true
  tokens: number        // 本次请求实测的 prompt token（= usage.promptTokens）
  window?: number       // 上下文窗口（预算里那个数）
  threshold?: number    // 压缩阈值（window − 输出预留 − buffer）
  compactions?: number  // 本次请求**之前**这一轮压了几次（缺省 = 0，不写 0）
}
```

**为什么是事件而不是只在 `result` 里给**：`result` 是**收尾**那一行，宿主只有在 run 结束（可能十几小时）
之后才拿得到水位；而水位的用途恰恰是「快满了，该收窄了」。落成事件 ⇒ 进 `stream-json` 流，
宿主在**每轮请求**之后就能看到此刻水位。这是 `spec/cli-structured-output.md` 演进节里
「未做：流中的 `context/report`」那一条的兑现。

**`ignorable: true`（不进 fold）**：它是**纯遥测**——不改变任何会话语义，读侧跳过即可。
这一条还有一个直接好处：**不抬日志版本头**，旧版本读到它按「可忽略的未知事件」处理，零迁移。

**字段口径的单一来源**（这是本条最要紧的判据）：
- `tokens` = 本次请求 `usage.promptTokens`，与 `result.context_tokens` **同源**（不是另算一遍字符估算）
  ⇒ 判据可以直接断言「流里最后一行 `context/report` 的 `tokens` 与 `result` 的 `context_tokens` 逐字相同」。
- `window` / `threshold` 来自 `session/context-budget.ts` 的两个函数（`contextWindowOf` /
  `contextThresholdTokens`），**与压缩判定同一份**——CLI 绝不另算，否则「宿主算的剩余」与
  「运行时压不压」会变成两个数（与 issue #2 前半同一条纪律）。
- `compactions` 只在 `> 0` 时带：**没压缩就不写 0**，与 `result` 里「没量到就不带」的口径一致
  （避免读侧把「字段存在」当成「这一轮压过，只是次数为 0」）。
- 没有预算（`budget === undefined`，如某些子运行）时**不带** `window`/`threshold`，但 `tokens` 照给
  ——「量到什么说什么」，缺的那格缺着。

**顺带的结构调整（源码预算棘轮逼出来的，已入账）**：`schema.ts` 顶在 ceiling 上，账本里连着两条 note
都写着「下次再动它之前先拆子 schema 模块」。本事件触到上限，于是拆成
`schema-base.ts`（公共骨架，只依赖 zod）← `schema-telemetry.ts`（两个纯遥测事件：`prompt/cache-break` /
`context/report`）← `schema.ts`（联合登记 + re-export）。依赖单向，`schema.ts` 仍是 `SessionEvent` 联合的
**唯一**登记处，对外导出面一个字不变。**拆分当场暴露过一个真缺陷**：骨架搬走后忘加 `export` ⇒
telemetry 的两个 schema 退化成 `any` ⇒ 联合收窄全场失效（全仓一片 `implicitly has an 'any' type`）。
记在这里是因为它是「拆 schema 模块」这条路线上**必然要付的一次教训**：`BaseEventSchema` 是定义 + 导出，
不是定义 +（别处再导出一次）。

**判据（`packages/core/test/agent/context-report.test.ts` + `structured-output-e2e` 2 条）**：
一次请求一条 report / 两次请求两条（含真实 tool 往返）/ 无预算时不带 `window`+`threshold` 但带 `tokens` /
真子进程：流里最后一条 report 与 `result` 的 `context_tokens`、`context_window` 逐字相同。
**变异**：`tokens` 改成字符估算（与 `result` 不同源）⇒ e2e 红；`compactions` 恒带（含 0）⇒ 单测红。

### 2026-10-23：`message/assistant` 加 `durationMs` 与 `finishReason`（GitHub issue #9）

**缺口**：宿主要答两件事，都缺数据——①「这轮为什么慢」（此前只能拿相邻事件的 `ts` 相减，跨一次工具
往返就把工具耗时算进模型账上，误差很大）；②「输出是不是被截断」（`finish_reason=length` 是**唯一直接
信号**，而我们此前没落它，于是「坏 JSON」分不清是采样抖动还是被切断，见 `spec/llm-errors.md` 的
`truncated` 档）。

**两个字段的口径（这是本条最要紧的部分，读侧会直接拿它做报表）**：
- `durationMs`：从「开始发请求」到「拿到完整响应」的墙钟毫秒。**含**进程内重试与流式聚合，
  **不含**工具执行，也不含压缩 / 指纹 / 契约检查那些本地步骤（那些在计时起点之前）。
  为什么含重试：宿主问的是「这一轮模型有多慢」，重试也是这一轮的耗时。
  它**恒写**（我们总能量到），与 `usage` 的「provider 没回就不写」不同源。
- `finishReason`：上游 `choices[0].finish_reason` **原样**（不归一成枚举：各家有 `end_turn` /
  `stop_sequence` 这些不同取值，本仓不猜）。provider 没回（空串）⇒ **不写这个键**，
  不编 `stop`（「没拿到」与「拿到了 stop」是两回事，同 `usage` 的口径）。

**纯描述**：不参与 fold、不进回传（与 `model` 同款），旧日志缺它们照读 ⇒ 不抬日志格式版本头。

**判据（4 处）**：
①`packages/core/test/agent/assistant-timing.test.ts`：真跑两轮，**每条**都有 `durationMs`，
且**下界来自测试自己注入的 120ms 延迟**（「恒 0 也过」的判据等于没判）；`finishReason` 的取值
来自喂给 mock 的响应体 ⇒ `tool_calls` 与 `stop` 两种都要出现（否则常量也能过）。
②阴性对照：provider 不回 `finish_reason` ⇒ 事件里**没有这个键**，`durationMs` 仍在。
③`--debug` 的调试行带 `duration …ms` 与 `finish …`（issue 明确要求）。
④**真子进程** e2e（`structured-output-e2e` 的 stream-json 面）：事件行里 `durationMs > 0`、
两种 `finishReason` 都出现过——判的是**对外可观测面**，不是内部对象。

**变异 3/3 真红**：①耗时恒 0（`请求耗时Ms = 0`）⇒ ①红；②`finishReason` 空串时编成 `stop` ⇒ ②红；
③`debugLine` 删掉两个新字段 ⇒ ③红。

**顺带的结构调整（账本 note 兑现）**：`schema.ts` 又顶在 ceiling 上，而这次的字段必须加在
`message/assistant` 里 ⇒ 按前两条 note 的指示**拆子模块**：新增 `session/event/schema-assistant.ts`
（`ContentPartSchema` 那一族 + `LlmUsageSchema` + `MessageAssistantSchema`，98 行）。
边界按**依赖方向**选——这三块只依赖 `z` 与 `BaseEventSchema`，不依赖 `schema.ts` ⇒ 单向、无循环；
`schema.ts` 仍是 `SessionEvent` 联合的**唯一登记处**，对外导出面一个字不变（`import` 与
`export … from` 两条都写了：少了 import，文件内部的 `usage: LlmUsageSchema` 会退化成 `any`，
联合收窄静默失效——上一次拆 telemetry 就是这么翻车的）。ceiling 1140 → **1086**（只降不升，已入账）。

### 2026-10-23：`message/assistant` 加 `cacheUnattributed`（`G1-04` 自审 M5）

**缺口**：断裂归因的**基线是进程内状态**（`agent/cache-break.ts` 的 `baselines`，LRU、上限
`MAX_TRACKED_SESSIONS = 10`）。于是有三种情形那一轮**根本无从归因**，此前它们与「归因过、结论是没断」
在日志里**逐字相同**（都只有 `usage`，不写 `prompt/cache-break`）⇒ `daluo usage` 上「这条会话从没断过」
与「这条会话根本没归因」分不开：

1. 进程内首轮（重启后第一次请求某会话）；
2. 基线被挤掉 —— 且这不是理论情形：LRU 按「最久没请求」淘汰，而 fan-out 期间**主会话恰恰就是不请求
   的那个**，子代理 / 验证者 / 席位各占一格就能把它挤出去；
3. 上一轮 provider 没回 `cachedTokens`（`prevCacheRead` 缺）——有指纹也没用，**归因的锚是实测命中**，
   不是「历史有没有变」（`G1-54` 先量后解释）。

**字段**：`cacheUnattributed: z.literal(true).optional()`。**只在不能归因时写 `true`**；
有基线却选择不写 —— 三条理由：①`false` 是每轮一份无信息的字节（长会话按千轮计）；②**「没写」必须与
旧日志同义**，否则所有历史日志的含义会随这次改动一起变；③布尔双值会让读侧从「有没有这个键」退化成
「看键的值」，而前者正是旧日志能给的那一位。纯描述：不参与 fold、不进回传，不抬格式版本头。

写入口**一处**：`agent/request-step.ts` 在取 `cacheBreakStateFor(sessionId)` 之后算
`const 未归因 = 缓存态?.prevCacheRead === undefined ? { cacheUnattributed: true as const } : {}`，
工具轮与最终文本轮两处 `message/assistant` **共用同一个 spread**（两份判据分别钉住两条分支）。

**读侧出口**（否则留了痕也没人看）：`session/cache-observability.ts` 的 `CacheDiagnostics` 加
`unattributedRequests`，`daluo usage` 的稳态行在有它时补「；N 轮无从归因」。**与
`missingCacheObservations` 分开数**：那个是「provider 这一轮没给缓存账」，这个是「账给了、但没有可比
基线」——混成一个数，用户会去查 provider，而该查的是「这轮为什么没基线」。（0 轮有账 / 只有首冷两个
早退分支不补这一位：那两种情形本身已经把归因面说清了，同一行说两遍是噪音。）

**不选「pin 主会话」**（条目并列的另一种治法）：谁是「主会话」是调用方的语义，库不该替用户判断
（`--trust` 之外的优先级判断都没有第二条依据）；而留痕是如实报告，成本一个可选字段。

**判据（`cache-break.test.ts` 3 条 + `cache-observability.test.ts` 2 条）**：
①首轮标 `true`、**第二轮不标**（正控：有基线不许虚报；并断言字段**整个不存在**，不是 `false`）；
②基线被 fan-out 挤掉 ⇒ 同一会话下一轮重新标 `true`（先断言 `cacheBreakStateFor('s1')` 被淘汰 ——
否则测的不是淘汰而是首轮）；
③上一轮没回 `cachedTokens` ⇒ 下一轮标 `true`；
④读侧：有标记时数出来并印「无从归因」，且**不出现**「缺缓存账」（同轮两账都在）；
⑤没有标记 ⇒ 0 且一个字都不印（旧日志同义）。

**变异 6/6 真红**：①删掉两处 `...未归因` ⇒ ①②③红；②判据从 `缓存态?.prevCacheRead` 收窄成
`缓存态 === undefined` ⇒ **只有**③红（说明「有指纹、没实测锚」是独立一支，不是被缺省值兜住）；
③无条件写 `{ cacheUnattributed: true }`（虚报）⇒ ①红；④schema 删掉该字段 ⇒ ①②③红（`BaseEventSchema`
是 strict 的，未知键在 `append` 入口就拒收 ⇒ 字段真的过校验，不是白挂）；⑤读侧计数条件失效 ⇒ ④红；
⑥文案不印（`unattributed` 恒空）⇒ ④红。

## 演进：读侧「缺账不当 0」落到行级 / 合计 / 损坏三处（2026-10-23）


`G8-04`（`spec/cache-observability.md`）与 `spec/pricing.md` 决策 2 早就写着「缺账不当 0」，
但它此前只落在**缓存命中率**和**费用**两个读数上；`daluo usage` 的**token 主表**仍把「不知道」印成 0。

**真日志取证**（85 份 `.daluo/sessions`）：

| 现场 | 旧输出 | 读者会怎么读 |
|---|---|---|
| 5 份会话有轮次但**一轮都没 usage**（最长 35 轮） | `0/35 轮有账  prompt 0  completion 0  合计 0` | 「这个会话没花 token」——而它跑了 35 轮 |
| 1 份会话日志损坏（`replayFile` 抛） | `0/0 轮有账 … 合计 0` + `cache 诊断：provider 未回缓存指标（0/0 轮有账）` | 「provider 没给账」——其实是**一个字节都没读出来**，连这句话都无从说起 |
| 目录级：1163 轮里 42 轮无账 | `合计：1121/1163 轮有账  prompt … 合计 …tokens` | 「总用量就这么多」——42 轮的量不在里面，屏幕上一个字都没说 |

那 42 轮的 `ts` 全在 2026-09-09 ~ 09-11，而带账的最早一条是 2026-09-16（`usage` 落盘那天）
⇒ 它们不是「今天 provider 在丢账」，是**落盘前的旧账**，不会再增长（但也不能当作 0）。

**修法（三档，都在 `renderUsage`）**：

1. **整份无账**（`withUsage === 0 && requests > 0`）⇒ 不再印那三个 0，改印 `无 token 账`；
   行内 `0/35 轮有账` 保留（轮数是真事实）。
2. **损坏**（`corrupt`）⇒ 只印 `[corrupt] 用量未知（日志解析失败——不代表花了 0）`，**并早退**：
   不印缓存诊断、不印当前压力——那些都是拿空事件集算出来的，印出来等于替 provider 认错。
3. **合计行**：有部分账 ⇒ 补「（另有 N 轮无账未计入）」（与费用合计同一句法）；轮次全无账 ⇒
   「全部无账——token 合计算不出来」；只剩损坏日志 ⇒ 「无可算账目（N 份日志损坏）」。

**真 0 照旧印 0**：`0/0 轮有账 … 合计 0` 在「这份会话一轮都没跑」时是**事实**，不改。判据里留着这条阳性对照——
否则「不印 0」会被写成「永远不印 0」，把真信息一起删掉。

**判据（`packages/cli/test/usage.test.ts` 5 条）**：①整份无账 ⇒ 含 `无 token 账`、**不匹配** `/prompt 0/` 与
`/合计 0(?!\d)/`；②阳性对照：空会话仍印 `合计 0`；③损坏 ⇒ 含「用量未知」、**不含**「provider 未回缓存指标」、
不匹配 `/0\/0 轮有账/`；④目录级 mixed ⇒ 匹配 `/另有 2 轮无账未计入/`；⑤阴性对照：全部有账 ⇒ 不出现「未计入」。

**变异 4/4 真红**：①删损坏早退 ⇒ ③ + 既有 `[corrupt]` 判据共 2 红；②`数字段` 恒为数字 ⇒ ①红；
③合计去掉「另有 N 轮」⇒ ④红；④`errored` 不计数（旁路那半，见 `spec/a4-memory.md`）⇒ 2 红。

**边界**：不动 `sumUsage`/`sumSideCalls` 的**计数**语义（`requests` 仍是 assistant 轮数、
`withUsage` 仍是带回 usage 的轮数）——这次只改「屏幕怎么说」，不改「算什么」。

## 演进：`memory/extract` 加 `emptyResult`、`failedClosed` 收紧语义（2026-10-23）


```ts
memory/extract {
  admitted: string[]; rejected: { key: string; reason: string }[]
  superseded?: string[]
  failedClosed?: boolean     // 语义收紧：**输出真·不可用**（解析不出来 / 非空数组但每项都不合 schema）
  emptyResult?: true         // 新增：模型**合法地**答了 `[]` —— 结论，不是故障；只为 true 时写
  error?: string
  ignorable: true
}
```

- **为什么要**：`failedClosed` 由「候选为空」推出来，于是把「模型说没什么好记」也记成了「解析失败」。
  真日志 85 份 / 74 次提取里 **17 次（23%）**背着这个罪名，而拿真端点探 14 次 **0 次解析失败**
  （8 次合法空数组 / 6 次有产出）。取证与根因见 `spec/a4-memory.md` 演进「三种空结果」。
- **只增不改**：`emptyResult` 是可选字段、只为 true 时写 ⇒ 既有日志零迁移（那 17 条历史
  `failedClosed` **不追改**：改了才是伪造）。`ignorable: true` 不变（纯诊断、不进 fold）。
- **读侧**（同批，不然就是又一个死字段）：`sumExtractResults`（`session/usage.ts`）把五档数清
  ——有产出 / 判完都拒了 / 模型判无内容 / 输出不可用 / 抛错（+ `unlabeled` 兜底），
  `daluo usage` 末尾出**一行合计**；判据里钉了「五档之和 + 未标注 = 事件集里 `memory/extract` 的次数」
  这条划分不变量。
- 判据：core 4 条（三形状 + 每项都不合 schema）+ 2 条 E2E 事件字段 + `sumExtractResults` 3 条；
  CLI 6 条（五档并列、只带 `emptyResult` 时不可用档为 0、老日志免责、阴性对照、只印一次、未标注）。
  变异 5/5 真红。
- **两个口径的分母不同（2026-10-31 合并时对齐）**：下面那节把 `compaction/summary` 也登记进了
  `旁路事件`，于是 `sumSideCalls().calls` 比「提取次数」大——**结果分档只数 `memory/extract`**，
  不变量必须写成「= `memory/extract` 次数」。判据里补了一条含 `compaction/summary` 的事件集：
  分档总数不变、`sumSideCalls().calls` 恰好大 1（免得后人把两个分母当成一个）。
- **`errored` 从账口径撤掉没有丢信息（合并时核过）**：`compaction/summary` 的旁路账只有
  `SideCallAccounting`（`usage` + `model`，**没有 `error` 字段**）——它从来不会被那个计数器数到；
  而 `memory/extract` 的抛错在结果口径里保住了（`ExtractResultTotals.errored`）。
  摘要那侧的降级另有自己的信号：`summarySource: 'rule-degraded'`（见 `spec/compaction.md`）。

## 演进（2026-10-31）：`compaction/summary` 带旁路调用账（`usage` + `model`）


**问题**（`spec/compaction.md` 的 `G1-15` 自己记的已知缺口）：压缩摘要那次 LLM 调用**没有任何账**——
`sumUsage` 只认 `message/assistant.usage`，而摘要是 turn 内的一次独立请求 ⇒ `daluo usage` 系统性少算它
（上游 opencode `65152b7936` 把这类调用记成带 `source` 的 usage 事件，同一动机）。

**落法**（与 `memory/extract` 的 `P1-39` 步一**同构**，不发明第二套口径）：
`compaction/summary` 增两个**可选**字段——
- `usage: LlmUsage`：provider 回什么记什么；缺省 = provider 未回（**不写 `{0,0}`**：「没拿到」≠「用了 0」）。
- `model: string`：这次摘要**实际用的模型**（`LlmResponse.servedModel`，可被 fallback 换掉）——
  没有它，这笔账无法归因到任何音价档（字段名与 `message/assistant.model` / `memory/extract.model` 同源）。

可选 ⇒ **既有日志零迁移**；`summarySource:'explicit'`（调用方直接给摘要）或规则兜底时**不带**这两个字段
——那两种路径根本没有 LLM 调用，编造一份账比少算更糟。`sumSideCalls` 的 `旁路事件` 登记里加上
`compaction/summary`（一处登记，读侧自动聚合）。

**边界**：这次只把**用量**记账，不改**货币成本**的归因——`costForEvents` 仍只算
`message/assistant.usage`（旁路调用共用的已知边界：`memory/extract` 也一样；触发条件 = 真出现
「旁路成本要进账单」的需求，那时两族一起做，别只做一族）。

## 演进：事件词汇表冻结（2026-11-05，内核边界收敛第 ④ 刀）


`SessionEvent` 联合的 type 集合**冻结在 45 个**（`packages/core/test/session/event/
vocabulary-freeze.test.ts`，双向棘轮：多一条红、少一条也红）。

**为什么冻结**：内核边界收敛（①eval ②computer-use ③terminal，TODO.md 重构欠账）之后，
第 ⑤ 刀拆 memory 引擎——`memory/extract` 是词汇表的一员、引擎要下沉而**事件留内核**。
词汇表是内核契约的收口点，先钉死再动引擎，拆的时候才不会顺手漂移。

**谁该进词汇表（判据）**：删掉这个事件，fold 还能不能算对会话当前态？不能 ⇒ 内核契约
（留）；能 ⇒ 实现细节，走派生索引/旁路账本（`spec/derived-index.md`），不进 SessionEvent
——每个 type 都是读侧永远的债（jsonl 读循环按 type 校验、schema 五道闸、外部导入、fold
投影全都要认得它）。

**冻结名单不是永久禁止**：新增要走三步——①本 spec 补演进节（事件过判据的论证）；
②冻结基线同 commit 更新；③判据文件里的变更账留一条。**退役更重**：旧日志里有它，
从联合里删掉等于那些会话读不回——要先给迁移/兼容故事，不是静默消失。

**红证（规则必红过，2026-11-05）**：①联合里塞 `zzz/gate-proof` ⇒ 红「词汇表冒出了基线外
的 type…每个 type 都是读侧永远的债」；②静默删 `command/done` ⇒ 红「词汇表少了基线里的
type…旧日志里有它」。恢复后 3/3 绿。

## 演进：tool-call 的**配对身份**与「一次调用一条结果」（2026-11-14，GitHub issue #17 / #18）

**问题（两条都是「日志与投影静默分叉」，都由模型/上游输出决定，不是只有手工构造才可达）**：

- **#17 配对身份不受约束**：`ToolCallPartSchema.toolCallId` / `toolName` 只是 `z.string()`（空串合法），
  `append` 也不查同一条 assistant 消息内 id 是否唯一。实测探针（issue 原文，原样重放）：同 id 两个
  `tool-call` 块 + 一条 `tool/result` ⇒ `fold.state.toolCalls.size = 1`（两条调用只投影成一个，
  **后一条 `input` 静默覆盖前一条**），而 `foldToLlmMessages` 发出的却是**两条同 id 的 `tool_calls`**
  加**两条同 id 的 tool 消息**（内容都取最后那条 result）。空 id 版本同样一路通到
  `{ "role": "tool", "tool_call_id": "" }`——那是协议层非法字段。
- **#18 第二条结果被静默覆盖**：`append` 只查 `toolCalls.has(id)`（存在即放行），不查「这次调用
  是不是已经有结果了」；`fold` 的 `target.output = event.output` 无条件覆盖。实测：
  `snapshot = 4`（真相里有两条结果）而 `fold output = {"second":true}`——**第一条结果永久读不到，
  也没有任何报告**。第一条里常是失败原因，丢掉它，回放会看到一个「成功」的会话。

**修法（三条判据各归其位，不写第二份口径）**：

1. **身份进契约**（#17）：`ToolCallPartSchema.toolCallId` / `toolName` 加 `min(1)`，
   `ToolResultSchema.toolCallId` 同样收紧；`MessageAssistantSchema` 加 `superRefine`——
   同一条消息内 `toolCallId` 重复即拒（`path` 指到**重复的那一条**，第一条是合法声明）。
   放 schema 而不是 `EventLog.append`：这样 `append`（单条）、`appendEvents`（fork/导入的批写，
   它逐条跑 `SessionEvent.safeParse`）、读侧 `loadEventsDetailed`（`SessionEvent.parse`）**三处共用
   同一条判据**——单写一处必然漏掉批写与读侧。
2. **一条调用一条结果**（#18）：`EventLog.append` 把孤儿检查升级成状态检查——
   `toolCalls.get(id)` 取不到 ⇒ 孤儿拒收（既有判据不动）；取到且 `'output' in target` ⇒ 拒，
   报错里带上**已有结果的 seq**（从已 append 的事件里倒着找那条 `tool/result`，为此**没有**给投影的
   `ToolCallState` 加字段：错误信息不值得让所有读侧多背一份元数据）。
3. **fold 兜底**（#17 / #18 同一层）：`scanToolCalls` 遇到同消息重复 id ⇒ throw（不再 `Map.set`
   静默覆盖）；`tool/result` 分支遇 `'output' in target` ⇒ throw。写侧已经拒了，这一层是给
   **绕开 parse 直接调 `foldSession`/`foldEvent` 的 SDK 调用方**兜底——`foldEvent` / `foldSession`
   在 `packages/core/src/index.ts` 的导出面上。
4. **导入侧按原因记账**（外部源不受我们控制）：缺 id/name、同消息重复 id、同一调用的第二条结果，
   这三类现在都会被契约拒 ⇒ 若照着映射，`appendEvents` 会把**整批**拒掉（一次脏块 = 一整份历史
   进不来）。改为逐类计数跳过：`incomplete-tool-call` / `duplicate-tool-call` /
   `duplicate-tool-result`（详见 `spec/external-import.md` 的映射表）。**这不是可选的礼貌**：
   实测把去重关掉，导入仍「成功」，但写出来的日志 `EventLog.restore` 直接抛
   「`fold: tool-call 't1' 已经有结果了`」——即纪律③（导入进来要真能用）当场破。

**判据**（`schema.test.ts` 6 条 / `event-log.test.ts` 4 条 / `fold.test.ts` 3 条 /
`external-import.test.ts` 2 条，共 15 条）。每条阴性断言都配**阳性前提**：

- 契约层：正常两个不同 id 可 parse；空 `toolCallId` / 空 `toolName` / 同消息重复 id 各自拒，
  且报的是**对应的**那条原因（不是「少字段」之类）；跨消息重复 id 明确**不判**（边界）。
- 写入口：重复 id ⇒ append 抛**且旧字节一字不动**、`nextSeq` 不被吃掉；空 id 两条路径（call / result）
  都拒；第二条结果拒且报出 `seq=3`、fold 里仍是第一条；孤儿 result 仍报「孤儿」而非「已有结果」。
- fold：绕开 parse 的重复 id / 重复结果 ⇒ throw；两条不同调用各一条结果照常投影（这条分支没被判死）。
- 导入：四类各自记账 + 目标会话可 restore（工具结果只剩第一条）；Codex 侧同款两条。

**变异验证**（每条把判据改回旧形态，跑对应文件，还原后全绿）：

| 变异 | 红在哪 |
|---|---|
| `toolCallId` 去掉 `min(1)` | schema 空 id 1 红 + event-log 空 id 1 红 |
| `toolName` 去掉 `min(1)` | schema 空 name 1 红 |
| 关掉 schema 的同消息唯一 refine | schema 重复 id 1 红 + event-log 重复 id 1 红 |
| 关掉 `scanToolCalls` 的重复守卫 | fold 重复 id 1 红（只这一条） |
| 关掉 fold 的「已有 output」守卫 | fold 重复结果 1 红（只这一条） |
| 关掉 append 的「已有 output」守卫 | event-log 重复结果 1 红（只这一条） |
| Claude 侧不做 `incomplete-tool-call` 跳过 | 导入判据 1 红（整批被 `appendEvents` 拒） |
| Claude 侧不做 `duplicate-tool-result` 去重 | 导入判据 1 红（账目对不上；单跑探针则 `restore` 抛） |
| Codex 侧同上两条 | 导入判据各 1 红 |

**原 issue 探针重放（修后）**：#17 的探针在 `EventLog.append` 就抛
「事件 schema 校验失败：同一条消息里 tool-call id 重复（'dup'）」；#18 的探针抛
「tool-call 'x' 已经有结果（seq=3）」。两份探针原样可跑，没有改一个字符。

**如实记的边界**：

- **跨消息重复 id 不作判据**。契约层只保证「同一条消息内唯一」：正常路径上 id 由 provider 每次调用
  新生成，跨轮重复意味着上游重放，而契约层没有「id 全局唯一」的保证可依。跨消息重复时
  `state.toolCalls` 仍是后一条覆盖前一条——这条边界**没变**，只是现在同消息那半被堵了。
- **收紧读侧等于收紧旧日志**：一份历史日志若真带空 id 或同消息重复 id，现在 `restore` 会
  `corrupt session log ...` fail loud（此前是「照读，然后投影出错」）。方向上与本仓读侧四种塌陷的
  处置一致（坏输入不许被静默解释），但它确实是**读侧行为变更**，如实记在这里。
- `tool/batch.toolCallIds` 与 `assistant/delta` 的 `tool-call` 增量**未收紧**（前者是调度事实、后者
  允许不完整：name/arguments 渐次到达）。流式聚合侧本来就会过滤掉空 id/name 的调用
  （`finishStream` 的 `filter(tc => tc.id && tc.name)`），非流式那条路的空 id 现在会在写日志那一步
  以「不符合契约」的名义停下——比此前「带着空 `tool_call_id` 发请求」更早、更可读。

## 演进（2026-11-16，issue #43）：`context/report` 加 `historyTokens`（两把尺子分开）

**缺陷（读数误读，不是压缩不生效）**：`context/report` 的 `tokens` 是 provider 回的**整请求**
`promptTokens`（含静态 system + 工具定义），而同一行里的 `threshold` 判的是**历史**
（`measureContextTokens` 只算 `messages.slice(1)`）。两者常年差一个静态开销（真机实测 6k–30k），
但在事件里并排出现 ⇒ 读者以为它们是同一把尺子。外部评测平台据此判「水位 57,474 已超阈值 31,000，
为什么没压缩」，查了一整轮才发现是口径不同（真机上那次历史只有 20–30k，**没**越阈值）。

**落法**：事件加可选 `historyTokens` = 发送前 `measureContextTokens` 的账，**与 `threshold` 同源同刻**
（压缩/预警注入都落定之后的最后一次重算）。`tokens` 保留（provider 实测，是有价值的独立读数）。
未配压缩预算 ⇒ 两个字段一起缺省（没有阈值可比，不编一个口径出来）。`tokens` / `threshold` 的
schema 注释同步写清各自粒度；读侧（`trajectory` 的一行摘要）在带 `historyTokens` 时并列写出
`上下文水位 57,474 / 历史 20,229 tok（窗口 64,000）`（没有该字段的老日志，输出逐字不变）。

**判据**（`core/test/agent/context-report.test.ts` 3 条 + `session/trajectory.test.ts` 1 条）：
① 静态开销大的场景（历史几十字符、mock 整请求 12_000）⇒ `historyTokens < 1_000` 且 `≠ tokens`
（把 `historyTokens` 写成 `promptTokens` 的值这条立刻红）；② 真压缩场景（窗口 100k / 阈值 100k、
历史 500k 字符 ≈125k、mock 整请求恒 200_000）⇒ 报告里 `historyTokens = 125,033 ≠ 200,000`，
`historyTokens > threshold` ⇒ **必有** `compaction/reclaim`；且被拒那一支（`no-reclaim`）下
`historyTokens` 与裁决里的 `beforeTokens` **逐字相等**（同源自证）；③ 无预算 ⇒ `historyTokens` 与
`threshold` 一起缺省；④ 轨迹行摘要并列写出（带/不带该字段两种形态都钉住）。

变异两处各自真红：`historyTokens` 取 `response.usage.promptTokens` → 3 条红；
删掉 `历史tokens = account.tokens` 赋值 → 2 条红。
