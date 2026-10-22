/**
 * 事件契约 SessionEvent v1 — zod 单一来源（spec: spec/session-event.md）。
 * 改契约必须先改 spec + 本 schema + 测试（CLAUDE.md 红线）。
 */
import { z } from 'zod'

import { PermissionOptionSchema } from './permission-schema.ts'

export { PermissionOptionSchema, PermissionRuleSchema } from './permission-schema.ts'

/** 公共骨架：扁平内联到每个事件，seq 正整数从 1 起，ts 为 ISO 8601。 */
const BaseEventSchema = z.object({
  sessionId: z.string(),
  seq: z.number().int().positive(),
  ts: z.string().datetime(),
  /**
   * **未知本类型的读者可以安全跳过它**（演进，`spec/session-lifecycle.md` 演进：P0-6）。
   *
   * 为什么需要它：事件日志是本仓**唯一真相**，而「读到的日志比代码新」此前只有一条粗口径——
   * 文件级版本头（`{ $daluoFormat: N }`）超版就整份拒读。于是**加一个新事件类型就必须抬版本头**，
   * 而抬了版本头**旧版连能读的部分也读不了**。
   * `ignorable` 给出第三条路：写得它的新事件**不必抬版本头**——旧版遇到它会**跳过 + 如实报告**，
   * 其余部分照读（对齐 dsh 的 `SessionEvent.ignorable` 信封契约，`session-persistence/src/storage-contract.ts:66-78`）。
   *
   * **什么时候才该标 true**：该事件的缺失**不会让投影折出错的东西**（如纯遥测/展示用事件）。
   * 任何参与 fold 语义的事件都**不能**标——「静默跳过一条必需事件会重构出一个错的会话」。
   * 可选字段 ⇒ 既有事件零迁移（缺省 = false = 必需）。
   */
  ignorable: z.boolean().optional(),
})

/**
 * session 元数据起点（v1 骨架最小集）。
 *
 * `forkedFrom`（演进加入，spec/session-lifecycle.md 决策 2）：本会话是**从哪一份会话的哪个 seq 分出来的**。
 * **出生记录随出生事件一起来**（而不是像旧设计那样在末尾追加一条 `session/forked`）：
 * ① 首事件即自描述，读日志不用读到末尾；② 复制中途失败留下的**半截日志也仍说得出自己是 fork**
 * （旧设计中断后来源静默消失，那份日志看起来就是个原会话）；③ 不必把源会话的 `session/created`
 * 改个 sessionId 抄过来——那是源的身份声明，不是新会话的。
 */
export const SessionCreatedSchema = BaseEventSchema.extend({
  type: z.literal('session/created'),
  forkedFrom: z.object({
    /** 源会话 sessionId（稳定身份；文件名只作人类可读的指路）。 */
    sessionId: z.string(),
    /** 源日志文件名（basename）——供 CLI/呈现直接指路。 */
    file: z.string(),
    /** 切割点：新会话继承了源的 `[1..seq]` 前缀（seq 必须落在**回合边界**上）。 */
    seq: z.number().int().positive(),
  }).optional(),
})

/**
 * session/imported（演进，`spec/external-import.md`）：**外部会话导入的源身份与游标**（`G3-06`）。
 *
 * 为什么是一条事件而不是写在 `session/created` 上：导入可以是**多次**的（resync）——每一次导入都是一条
 * 可重放的事实，fold 取**最新一条**为当前游标（last-wins，与 `session/renamed`/`goal/set` 同款）。
 * 游标（`entries` + `digest`）是 resync 与去重的唯一依据：**逐条校验已导入前缀未变**，
 * 变了就 fail loud（源被改写 ≠ 新内容）。
 */
export const SessionImportedSchema = BaseEventSchema.extend({
  type: z.literal('session/imported'),
  /** 源文件 basename（人类可读指路；导入是「这一份源 → 这一份目标」）。 */
  file: z.string().min(1),
  /** 源格式（闭集：本仓支持的两家）。 */
  format: z.enum(['claude', 'codex']),
  /** 源会话 id（拿得到就给）。 */
  sourceSessionId: z.string().min(1).optional(),
  /** 已导入的**条目数**（游标）。 */
  entries: z.number().int().nonnegative(),
  /** 已导入条目的 digest（sha256 前 16）——resync 时校验「已导入的那一段没被改过」。 */
  digest: z.string().min(1),
})

/** 内容块（两成员：text | tool-call；tool-result 不是成员，结果独立成事件）。 */
const TextPartSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
})
const ToolCallPartSchema = z.object({
  type: z.literal('tool-call'),
  toolCallId: z.string(),
  toolName: z.string(),
  input: z.unknown(),
})
/**
 * 思维链分片（spec/llm-transport.md 演进3，2026-09-16 **决策改判**）。
 *
 * 原决策（Q1）是「reasoning 不进日志」；改判的理由只有一个：**provider 在思考模式下要求把
 * `reasoning_content` 回传**，而跨进程续跑（`--resume`/重启后继续）时，日志是**唯一**能把它带回来的地方——
 * 只放在内存里的方案在续跑那条路上必然失效。
 *
 * 代价如实记：日志会变大（一次推理几百到几千字符）。它**不是**模型的会话历史（`to-llm` 只把它映射成
 * **带工具调用的助手轮**的 `reasoning_content`，绝不混进正文），也**不参与检索**（`search` 只认 `text` 块）。
 */
const ReasoningPartSchema = z.object({
  type: z.literal('reasoning'),
  text: z.string(),
})

export const ContentPartSchema = z.discriminatedUnion('type', [
  TextPartSchema,
  ToolCallPartSchema,
  ReasoningPartSchema,
])

/**
 * 用户消息里**用户自己附上的**图（刀72；spec/tui.md 第 72 条）。与 `ToolResultImage` 同一条纪律
 * （**只记「图在哪」**，字节落盘不进日志），但来源不同（用户给的 vs 工具带回来的），且多 `width`/`height`
 * ——回执要如实说清「贴的是哪一张」，见过的不是同一张图就没法确认。
 */
export const UserImageSchema = z.object({
  /** 落盘后的**绝对路径**（字节在 `.daluo/tool-results/user-images/`；文件被清掉时那次请求退回纯文本）。 */
  path: z.string(),
  mediaType: z.string(),
  bytes: z.number().int().nonnegative(),
  /** 像素宽高（能读到才写：PNG/JPEG/GIF/WebP 四种头；读不出就省字段，**不编**）。 */
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
})

export type UserImage = z.infer<typeof UserImageSchema>

/** 用户消息（内容为单条文本）。 */
export const MessageUserSchema = BaseEventSchema.extend({
  type: z.literal('message/user'),
  content: z.string(),
  /** 用户随这条消息附上的图（刀72）：**可选**（老日志照常解析）；附不附由请求侧按视觉能力与上限定。 */
  images: z.array(UserImageSchema).optional(),
  /**
   * 投递回执（spec/input-queue.md 决策 1）：这条 user 消息来自哪条待发项（`inbox/queued` 的 id）。
   * 它就是「**已投递**」这件事本身——`fold` 的 `pending = queued − removed − delivered` 据此收敛。
   * 对齐 dsh 的 `rpcId`（客户端据此把本地提交回声退休），也与团队消息 queued/delivered 同构。
   */
  inboxId: z.string().optional(),
})

/**
 * 动态上下文注入（`spec/system-prompt.md` 决策 7）：**块文本原样落日志**——「模型可见 ⟺ 已持久引用」。
 *
 * 为什么要进日志（实测驱动）：块此前每轮重建、由 `injectUserContext` 插在「最后一个 user 消息之前」——
 * **工具循环内**位置稳定（命中 99%），但**跨用户轮**新 user 消息一到块就跳位，位置比上一轮整段历史还早
 * ⇒ 前缀从那儿断、**上一轮整段历史被重算**（实测首请求 87%，会话越长越糟）。落日志后位置固定
 * ⇒ 请求重新是「日志的纯函数 + 只在尾部追加」。
 */
export const ContextInjectedSchema = BaseEventSchema.extend({
  type: z.literal('context/injected'),
  /** 渲染后的块文本（含 `[context:<kind>]` 头）——**就是模型看到的那一段**，逐字存。 */
  content: z.string(),
})

/**
 * 本次请求的真实 token 用量（spec/session-event.md 演进节）。
 * 字段名与 LLM 客户端 `LlmResponse.usage` **同源**（`llm/client.ts`）——不引第二套命名。
 * **缺省 = provider 未回**（如部分流式实现）：不写 `{0,0}`——「没拿到」与「用了 0」是两回事。
 */
export const LlmUsageSchema = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
  /** 缓存命中 token（`prompt_tokens_details.cached_tokens`）：provider 未回则不写。 */
  cachedTokens: z.number().int().nonnegative().optional(),
  /** 思维链占用的输出 token（`completion_tokens_details.reasoning_tokens`）：含在 completionTokens 内。 */
  reasoningTokens: z.number().int().nonnegative().optional(),
})

/**
 * assistant 完整产物（content 为 text/tool-call 块序列 + 可选真实 usage）。
 *
 * `model`（演进，`spec/session-model.md` 演进节 / `G8-30`）：**这一轮 request 实际用的模型**。与
 * `session/model-changed` 是两个不同的事实：后者是**会话设置**（可被后续轮沿用），前者是**观测到的产出者**
 * （含 `before/request` 决策点的改写 ⇒ 两者可合法不一致）。纯描述：不参与 fold、不进回传；旧日志缺它照读。
 */
export const MessageAssistantSchema = BaseEventSchema.extend({
  type: z.literal('message/assistant'),
  content: z.array(ContentPartSchema),
  usage: LlmUsageSchema.optional(),
  model: z.string().min(1).optional(),
})

/** 增量事件载荷：与 ContentPart 呼应但允许不完整（tool-call delta 的 name/arguments 渐次到达）。 */
const DeltaTextSchema = z.object({
  kind: z.literal('text'),
  text: z.string(),
})
const DeltaToolCallSchema = z.object({
  kind: z.literal('tool-call'),
  toolCallId: z.string(),
  name: z.string().optional(),
  arguments: z.unknown().optional(),
})
const DeltaSchema = z.discriminatedUnion('kind', [DeltaTextSchema, DeltaToolCallSchema])

/** 流式增量（投影忽略，仅渲染消费）。 */
export const AssistantDeltaSchema = BaseEventSchema.extend({
  type: z.literal('assistant/delta'),
  delta: DeltaSchema,
})

/**
 * 工具结果带回来的**图像引用**（spec/mcp-client.md 演进节：截图要能被模型看到）。
 *
 * 只记「图在哪、多大、什么类型」——字节仍留在 artifact 目录里（**不进日志、不进事件**，
 * 同 `present` 那条：日志只记真相，不搬运大对象）。**可选**字段：老日志没有它照常解析；
 * 「这次请求到底有没有把图附给模型」由请求侧决定（模型声明没声明视觉、上限够不够），
 * 所以这里不写任何「模型看见了」的断言。
 */
export const ToolResultImageSchema = z.object({
  /** 图落盘的绝对路径（文件被清掉时那次请求退回纯文本，见演进节记的边界）。 */
  path: z.string(),
  /** 落盘时的 MIME（`image/png` 等）。 */
  mediaType: z.string(),
  bytes: z.number().int().nonnegative(),
})

export type ToolResultImage = z.infer<typeof ToolResultImageSchema>

/** 工具执行结果（顶层事实事件，按 toolCallId 与 assistant 的 tool-call 配对）。 */
/**
 * tool/batch（`G8-30`，spec/parallel-tools.md 演进）：**一批并发调用的边界**。
 *
 * 为什么要落它：`mapWithConcurrency` 的分组**只活在内存里**（`tool/result` 是执行完**串行** append 的）
 * ⇒ 事后问「哪些调用是一起跑的」谁也答不上来。它记的是**调度事实**（与进度流无关）：
 * 这批有哪几个 `toolCallId`、什么时候开跑、成了几个 / 挂了几个。
 *
 * **`ignorable: true`**：纯结构信息，不进 fold 投影（老版本读到它跳过即可 —— 与 `command/run` 同款）。
 */
export const ToolBatchSchema = BaseEventSchema.extend({
  type: z.literal('tool/batch'),
  /** 本批的调用 id（**顺序 = calls 顺序**；并发执行，不表示先后）。 */
  toolCallIds: z.array(z.string()),
  /** 批开跑的时刻（与各 `tool/result` 的 `ts` 一起看，就能分辨「真并发」与「排着跑」）。 */
  startedAt: z.string(),
  ok: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
})

export const ToolResultSchema = BaseEventSchema.extend({
  type: z.literal('tool/result'),
  toolCallId: z.string(),
  output: z.unknown(),
  /**
   * 这次结果带回的图像（可选）。**与 `output` 分开**：`output` 会过预算那一步（超限换 stub/省略），
   * 图引用不该被预算改写——它是「图在哪」的事实。
   */
  images: z.array(ToolResultImageSchema).optional(),
  /**
   * 呈现元数据（spec/session-event.md 演进节 + tool-registry.md）：**工具自己**给出的人话标题
   * （`present(input)` 的结果；纯函数 ⇒ 重放一致）。**可选**：没给就由呈现层从参数猜（老行为不破）。
   */
  present: z.object({ title: z.string(), kind: z.string().optional() }).optional(),
  /**
   * **退出码语义**（演进 2026-09-21，spec/tools.md「退出码不是布尔」/ G2-20，bash 产出）。
   *
   * 为什么**与 `output` 分开**（同 `images` / `present` 的分工）：`output` 会过 dispatch 的
   * **结果预算**那一步（超限换 stub / 内联省略），而「这条命令跑完了、答案是『没有』」是**判定事实**，
   * 不该被预算改写——挂在正文形状上的标记会被冲掉，完成门于是把否定重新看成「不是 error ⇒ 通过」
   * （`npx jest 2>&1 | diff - baseline.txt` 这类可达路径会**静默假通过**，见 completion-guard 的
   * `isGenuinePass`）。**存在即「否定退出码」**（真故障走 `{error}` 结果，不需要它）。
   * 可选 ⇒ 既有事件零迁移；不喂 LLM（模型读的是 output 正文里的人话）。
   */
  exitSemantics: z.object({ code: z.number().int(), label: z.string() }).optional(),
  /**
   * **假绿证据**（演进 2026-09-22，spec/a2-plan-goal.md A2b-7 / G5-48，bash 产出）。
   *
   * `exit 0` 不等于验过：`npx vitest run --passWithNoTests` 一条测试都没匹配到也退 0，
   * 输出明说「No test files found, exiting with code 0」；完成门此前把它记成「验证通过」。
   * 与 `exitSemantics` / `images` 同款分工：`output` 会过结果预算（超限换 stub），
   * 而「这条命令自称零用例」是**判定事实**，挂在正文形状上会被冲掉。**存在即「没验到东西」**。
   * 可选 ⇒ 既有事件零迁移；不喂 LLM。`unchanged` 同款分工，见 spec/repeat-reminder.md 决策 10。
   */
  falseGreen: z.object({ declaration: z.string(), sample: z.string() }).optional(),
  unchanged: z.literal(true).optional(), // 等待自报（2026-10-22）：工具说「世界没变，我在等」⇒ 重复门豁免
})

/** compaction/summary（演进加入，spec/session-event.md 演进节 + compaction.md）：折叠旧历史。 */
export const CompactionSummarySchema = BaseEventSchema.extend({
  type: z.literal('compaction/summary'),
  summary: z.string(),
  /**
   * 这次摘要**是谁产的**（演进，`G1-43` 降级路径主动披露）：
   * `explicit`（调用方给的）· `llm`（LLM 产出）· `rule`（**没给** LLM 摘要，规则兜底——正常路径）
   * · `rule-degraded`（**给了** LLM 摘要但它不可用，回落规则兜底——**这是降级**）。
   *
   * 为什么把「降级」与「正常规则摘要」**分成两个值**：合成一个 `rule` 的话，读侧（如 `--debug`、
   * 复盘）就分不出「这次是坏掉了」还是「这次本来就没用 LLM」——那正是 `G10-25` 那条纪律
   * （边界要用**可表达的类型**写出来，别靠旁路信号猜）。可选 ⇒ 既有日志零迁移。
   */
  summarySource: z.enum(['explicit', 'llm', 'rule', 'rule-degraded']).optional(),
  keepMessages: z.number().int().nonnegative(),
  shadowedToolCallIds: z.array(z.string()),
  /**
   * 压缩后**重注的文件**（演进，`spec/compaction.md` 演进：P0-2「谁重新注入」的显式清单）。
   *
   * 为什么放进事件而不是另发 `context/injected`：重注的内容**必须在日志里**（原则①「模型可见 ⟺ 已记录」）
   * ——挂在压缩事件上，压缩与它带来的重注就是**同一条事实**，重放时一起重建、不可能对不上。
   * 溯源：claudecode `compact.ts` 的全量路径重建附件（最近读文件 ≤5 / 总 50k token / 每文件 5k token）；
   * **本仓不照抄它的数值**且换成字符口径，理由见 `compaction.ts` 的预算常量注释。
   * 可选 ⇒ 既有事件零迁移。
   */
  attachments: z.array(z.object({ path: z.string(), content: z.string(), truncated: z.boolean() })).optional(),
  /** 想重注但没重注的文件 + 原因（**如实记账**：模型看不到就得知道为什么，对齐本仓「不静默降级」）。 */
  attachmentsSkipped: z.array(z.object({ path: z.string(), reason: z.string() })).optional(),
  /**
   * 这次压缩**摘的是哪份源的哪一段**（演进，`spec/session-tree.md` 演进：`G3-15` 摘要到此的出处）。
   *
   * 「摘要到此」是在**新会话**里写一条压缩事件（前缀被摘要替代、之后原文照抄）——不留出处的话，
   * 那份新会话说不清「这段摘要是从哪来的」，审计与人对账都无从下手。**可选** ⇒ 既有压缩零迁移。
   */
  summarizedSource: z.object({
    sessionId: z.string(),
    file: z.string(),
    /** 摘要覆盖源的 `[1..upToSeq]`。 */
    upToSeq: z.number().int().positive(),
  }).optional(),
})

/**
 * prompt/system（演进加入，spec/web-ui.md 决策 49）：**这一轮真正发出去的那份 system 提示词**。
 *
 * 为什么要落事件：页面要显示的就该是**真的那一份**。服务端"按同样输入再算一遍"是第二真相——
 * 工具在场情况、模型、plan 开关任何一处不同就会漂（而用户看到的正是它）。dsh 也是这么做的
 * （它的轨迹里每轮一条 `SYSTEM Initial System Prompt`）。
 * **只在内容与上一条不同时记**（同一次 run 里工具集/模型一般不变，逐轮记会把日志灌成几 KB×N）。
 * 不进 messages 投影（它不是对话内容，fold 里 no-op）。
 */
export const PromptSystemSchema = BaseEventSchema.extend({
  type: z.literal('prompt/system'),
  content: z.string(),
  /**
   * 这次请求**真发出去的工具名清单**（顺序 = 发送顺序；2026-09-21 加，对齐 dsh 的 `EpochHeader`）。
   * 补的是一处审计缺口：从前日志只能看出发了哪份 system，看不出**这次用了哪套工具 schema**
   * ——"为什么这轮它没调 X"查不出来；缓存侧也没法归因（schema 在 token 流前部，一变就从那里起全失效）。
   * 可选（老日志没有这份字段，读到 undefined 即"未记录"，不伪造）。
   */
  tools: z.array(z.string()).optional(),
  /** 工具 schema 全文的指纹（`fileHash(JSON.stringify(tools))`）——**逐字节**判断"这套 schema 换没换"。 */
  toolsFingerprint: z.string().optional(),
  /** 工具定义 JSON 的**字符数**（读侧分项账用；只记长度不记全文；老日志无此字段 = 未记录，别当 0。由来见 `spec/token-meter.md` 演进「静态开销有了分项」）。 */
  toolsChars: z.number().int().nonnegative().optional(),
})

/**
 * prompt/cache-break（演进 2026-09-21，spec/llm-transport.md 演进「断裂归因」，G1-04）：
 * **这次请求为什么没能复用暖前缀**——逐字段归因，落成一条事件。
 *
 * **为什么是事件而不是另写一份 `.diff` 文件**：本仓的「落盘」就是 append-only 事件日志（原则①：真相只有一份），
 * 另写文件是日志外的第二份派生物（要清理、要对齐）；而**复盘要的原文本来就在日志里**，`prevSystemSeq` 一个指针就够。
 *
 * **`ignorable: true`**：本事件不进 fold 投影、不参与任何会话语义，纯遥测——旧版读到它跳过即可。
 */
export const PromptCacheBreakSchema = BaseEventSchema.extend({
  type: z.literal('prompt/cache-break'),
  /** 断裂点（**解释**，不是判据 —— G1-54 之后触发看 `measured`）。**可以是空数组**：「我们没改任何东西，但命中真降了」正是最需要被记下来的那一种（TTL 过期 / 服务端侧变化）。 */
  findings: z.array(
    z.object({
      field: z.enum(['system', 'tools', 'tool-schema', 'model', 'history-rewritten']),
      /** 指纹或名字（正文按 `prevSystemSeq` 取）。 */
      before: z.string(),
      after: z.string(),
      /** 点名对象（工具名 / 增删清单）。 */
      detail: z.string().optional(),
    }),
  ),
  /** 上一次 `prompt/system` 事件的 seq——复盘据此取回**原文**（前后两份都在日志里）。 */
  prevSystemSeq: z.number().int().positive().optional(),
  /**
   * **实测**的命中下降（G1-54）：两半都来自 provider 真回的 usage。**只有真降才写这条事件**，
   * 所以它从「可选」变成「正常路径上必有」；缺省只为兼容旧日志与「指纹制」时期写下的那批。
   */
  measured: z
    .object({
      prevCacheRead: z.number().int().nonnegative(),
      cacheRead: z.number().int().nonnegative(),
      drop: z.number().int().positive(),
    })
    .optional(),
  /** 距上一条 assistant 消息的间隔（G1-55 时效维；无从得知则缺省，**不猜**）。 */
  sinceLastAssistantMs: z.number().int().nonnegative().optional(),
  /** 这一次下降是**我们自己造的**（G1-56：紧随其后的压缩 / 回收），不是故障。 */
  expected: z.boolean().optional(),
  expectedReason: z.string().optional(),
})

/**
 * memory/extract（演进 2026-09-22，spec/a4-memory.md 演进「闸的裁决留痕」，G4-01 自审中项）：
 * **自动提取这一轮的裁决结果**——写了哪些、拒了哪些、为什么。
 *
 * 为什么要有它：闸的拒绝理由此前**只在内存里**（runner 只取 `admitted`）⇒ 产物里看不出「这条为什么没被记住」。
 * 而 `essence-gate` 的主张正是「答不出『可迁移到哪』的不配入库」——必须留下**判断的痕迹**，否则闸偏宽/偏严都无从发现。
 *
 * **`ignorable: true`**：不进 fold 投影、不参与会话语义（纯诊断）；旧版跳过 + 如实报告即可。
 */
export const MemoryExtractSchema = BaseEventSchema.extend({
  type: z.literal('memory/extract'),
  /** 过闸并入账的 key。 */
  admitted: z.array(z.string()),
  /** 被拒的候选与理由（**理由要能被人看见**，不是丢掉）。 */
  rejected: z.array(z.object({ key: z.string(), reason: z.string() })),
  /** 走取代链的 key（可选）。 */
  superseded: z.array(z.string()).optional(),
  /** true = LLM 输出不可解析 ⇒ **fail-closed 一条没写**（与「判完都拒了」区分开）；`error` 是另一种失败：
   *  提取那次 LLM 调用**自己抛错**（网络/HTTP/超时）——「解析不出来」与「没拿到输出」日志里要分得开。 */
  failedClosed: z.boolean().optional(),
  error: z.string().optional(),
  /** 提取那次 LLM 调用的账（`P1-39` 步一）：旁路调用此前完全没账 ⇒ `daluo usage` 系统性少算它；缺省 = provider 未回（不写 `{0,0}`：「没拿到」≠「用了 0」）。 */
  usage: LlmUsageSchema.optional(),
  /** 这次提取实际用的模型（与 `message/assistant.model` 同源命名）——它可以是独立的 `autoExtract.llm`。 */
  model: z.string().min(1).optional(),
})

/**
 * compaction/reclaim（演进 2026-09-22，spec/compaction.md 演进「闸的裁决留痕」；工作流② 自审后续）：
 * **这次压缩过没过闸、差多少**——`committed` + `reason` + `estimate` 的四个数字。
 *
 * 为什么要有它：闸的裁决（`committed/reason/estimate`）此前**只在返回值里**，
 * 生产路径只读 `committed`（`request-step.ts` 的 `if (!verdict.committed) break`）⇒
 * 产物里看不出「这次为什么没压、差点多少」。而闸的主张正是「回收不够就不值得炸热前缀」——
 * 那就必须留下**判断的痕迹**：闸偏宽/偏严、以及「每轮白烧一次摘要调用」的跨轮代价都吃这个数据。
 *
 * **`ignorable: true`**：不进 fold 投影、不参与会话语义（纯诊断）；旧版跳过 + 如实报告即可。
 */
export const CompactionReclaimSchema = BaseEventSchema.extend({
  type: z.literal('compaction/reclaim'),
  /** 候选是否替换了历史（false = 原样保留、等下个边界）。 */
  committed: z.boolean(),
  /**
   * 裁决原因（与 `reclaim-gate.ts` 的词表**同源**：3 个 skip + 2 个 commit + 1 个「冷却中没试」）。
   * `cooling-down` = **连试都没试**（拒绝后要等历史又长了一层绝对地板才值得再付一次摘要调用）——
   * 那一档没有候选，故下面的数字字段记的是**当时的历史规模**（`beforeTokens === afterTokens`）。
   */
  // `reclaim-cache-cold`（G1-57）：前缀缓存已冷 ⇒ 只守绝对地板就提交（相对地板是给「热前缀」设的）
  reason: z.enum(['unchanged', 'no-reclaim', 'below-reclaim-floor', 'cooling-down', 'reclaim-above-floor', 'reclaim-cache-cold', 'forced']),
  beforeTokens: z.number().int().nonnegative(),
  afterTokens: z.number().int().nonnegative(),
  /** 原量 − 新量（**可以为负**：候选可能让输入变长）。 */
  reclaimedTokens: z.number().int(),
  /** 回收 / 原量（没有回收时为 0）。 */
  reclaimRatio: z.number().nonnegative(),
  /** 候选与原文是否有实质差异（无差异的候选永远不该提交）。 */
  changed: z.boolean(),
  /** 冷却门槛（只在 `reason: 'cooling-down'` 时有）——「长到这个规模才值得再试」。 */
  coolingUntilTokens: z.number().int().nonnegative().optional(),
})

/** subagent/start（演进加入，spec/a3-subagent.md）：主代理发起子代理。 */
export const SubagentStartSchema = BaseEventSchema.extend({
  type: z.literal('subagent/start'),
  subagentId: z.string(),
  task: z.string(),
})

/** subagent/report（演进加入，spec/a3-subagent.md）：子代理结果回主。 */
export const SubagentReportSchema = BaseEventSchema.extend({
  type: z.literal('subagent/report'),
  subagentId: z.string(),
  result: z.string(),
})

/**
 * verify/verdict（演进加入，spec/a2-plan-goal.md A2b-6）：独立验证者的**结构化结论**。
 *
 * **为什么是事件而不是只回工具结果**：验证者原本在日志里完全不可见，完成门只能对工具结果做
 * **子串匹配**（`独立验证结果：verified`）——与「会话真相 = 事件日志」这条原则不相称，
 * 而且一段自由文本就能骗过闸（实测确实存在这个口子）。结构化后完成门读**字段**；
 * 验证花的账（轮数/usage）与「这一版验过没有」（主体指纹）也都留在日志里。
 */
export const VerifyVerdictSchema = BaseEventSchema.extend({
  type: z.literal('verify/verdict'),
  /** 验证者会话 id（`verify-<uuid>`）——与它的独立日志一一对应，可审计。 */
  verifierId: z.string(),
  /** 被验证的主张原文（重放时能看到「当时验的到底是什么」）。 */
  claim: z.string(),
  verdict: z.enum(['verified', 'falsified', 'inconclusive']),
  /** 验证主体：本次覆盖的产物（显式 `artifacts` ∪ 会话中最后改动的非文档文件）。 */
  artifacts: z.array(z.string()),
  /** 主体内容指纹（16 位十六进制）。**取不到就不写**——不伪造。 */
  subjectHash: z.string().optional(),
  /** true = 复用既有结论（主体指纹未变，本次**没有**重跑验证者）。 */
  reused: z.boolean().optional(),
  /** 验证者实际跑了几轮（复用时不写——那次没跑）。 */
  turns: z.number().int().nonnegative().optional(),
  usage: LlmUsageSchema.optional(),
  /** 非正常结束的原因（如 `budget-turns` / `budget-time`）；缺失 = 正常跑完。 */
  stopReason: z.string().optional(),
  /** 验证者独立会话日志路径。 */
  logFile: z.string(),
})

/** 待办条目（todo/update 的整表载荷）。status 三态：pending/in_progress/completed。 */
export const TodoSchema = z.object({
  id: z.string(),
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
})

/**
 * todo/update（演进加入，spec/todo.md）：agent 进度清单——**全量替换语义**（幂等），
 * fold 整表覆盖 `state.todos`（非差分合并）。LLM 计划是模型产物、非日志确定函数 → 必须落日志（原则①）。
 */
export const TodoUpdateSchema = BaseEventSchema.extend({
  type: z.literal('todo/update'),
  todos: z.array(TodoSchema),
})

/**
 * plan/mode（演进加入，spec/plan-mode.md）：计划模式开关。跨回合必须进日志（同比 todo 理由：
 * ctx 每 run 重建即丢），fold 投影 `state.planMode`。
 */
export const PlanModeSchema = BaseEventSchema.extend({
  type: z.literal('plan/mode'),
  active: z.boolean(),
})

/**
 * policy/profile（演进加入，spec/policy.md 决策 9）：**会话内**的权限档（read-only / workspace / danger-full）。
 *
 * 为什么要落事件（同 plan/mode 的理由）：跨回合必须进日志——ctx 每 run 重建即丢。
 * **两个写者、一条规则**：用户（composer 上的芯片）**可双向**切；agent 的 escalate 工具
 * （用户审批后）**只能往高**切。两者写的是**同一个事件** ⇒ 只有一份真相，
 * 而"只能升"这条约束留在工具那一侧（不是两个字段各记一份）。
 * 生效时机：**下一次请求**（与「会话内模型」同款——在跑的那一轮不打断）。
 */
export const PolicyProfileSchema = BaseEventSchema.extend({
  type: z.literal('policy/profile'),
  profile: z.enum(['read-only', 'workspace', 'danger-full']),
  /** 谁改的（审计用；缺省 'user'——老日志/CLI 内部改动不必标注）。 */
  by: z.enum(['user', 'agent']).optional(),
})

/** 会话目标（goal/set 的载荷）。status 三态：active/completed/blocked。 */
export const GoalSchema = z.object({
  goalId: z.string(),
  objective: z.string(),
  status: z.enum(['active', 'completed', 'blocked']),
  criteria: z.string().optional(),
})

/**
 * goal/set（演进加入，spec/goal.md）：会话目标（唯一，upsert 覆盖）——回答「为什么做」，
 * 区别于 todo 的有序步骤清单「怎么做」。投影存档 + 上下文提醒；**另有一个 step 读它**：
 * `completion-guard` 以 `status` 判「完成是否已显式表态」（spec/a2-plan-goal.md A2b）。
 */
export const GoalSetSchema = BaseEventSchema.extend({
  type: z.literal('goal/set'),
  goalId: z.string(),
  objective: z.string(),
  status: z.enum(['active', 'completed', 'blocked']),
  criteria: z.string().optional(),
})

/**
 * workflow 节点（声明式 DAG 的 node——纯数据，非脚本）。tools 可选工具子集（缺省继承）。
 * `verify` 可选：该 node 的**验证命令**（spec/workflow.md 演进「波间门」）——波边界上由**主控自己**跑
 * （不是 worker 自报），不过就拦住下一波。缺省不声明 ⇒ 该波不跑门。
 * 类型单一来源：orchestrator 的 WorkflowSpec 复用本 schema 的 z.infer。
 */
export const WorkflowNodeSchema = z.object({
  id: z.string(),
  task: z.string(),
  tools: z.array(z.string()).optional(),
  verify: z.string().optional(),
})

/**
 * workflow/start（演进加入，spec/workflow.md）：声明式 DAG 编排发起。
 * DAG 完整定义进日志——可回放重建编排结构（对齐 dsh agent-team「声明式任务 DAG + fold 回放」）。
 */
export const WorkflowStartSchema = BaseEventSchema.extend({
  type: z.literal('workflow/start'),
  workflowId: z.string(),
  nodes: z.array(WorkflowNodeSchema),
  dependsOn: z.record(z.string(), z.array(z.string())),
})

/** workflow/end（演进加入，spec/workflow.md）：完整执行结果（含 skipped 的 node）。 */
export const WorkflowEndSchema = BaseEventSchema.extend({
  type: z.literal('workflow/end'),
  workflowId: z.string(),
  results: z.array(z.object({
    nodeId: z.string(),
    status: z.enum(['completed', 'failed', 'skipped']),
    result: z.string().optional(),
  })),
})

/**
 * team/member（spec/agent-team.md）：对等团队成员加入。
 *
 * `phase` 四态：
 * - `provisioning`（已占名，正在起会话）/ `active`（起成功，可派活）/ `failed`（起失败）
 * - **`released`（已释放的墓碑）**——临时成员用完散伙（`dismiss_member`）。
 *   名字与配额**随之释放**（可重用），但**记录仍在日志**（append-only，可审计谁何时干过什么）。
 *   议会席位**永不 released**（常驻，重复召集走 wake 复用）。
 *
 * 名字唯一且不可重用——**仅限未 released 的成员**（释放后名字可重用）。
 */
export const TeamMemberSchema = z.object({
  /**
   * 成员**身份 id**（spec/agent-team.md 决策 20，对齐 dsh 的 live `Agent` 身份 + `senderId/targetId`）。
   *
   * **为什么名字不够**：`released` 会**释放名字**（同名可重用）——于是同一名字在不同时期
   * 指向不同的人，历史消息、收件箱、已读游标全靠名字就会**失指/串味**（新成员读到前任的消息）。
   * 故身份用单调不回收的 `mem-<n>`，名字退化为**可复用的显示标签**（仅活跃期唯一）。
   * Lead 的保留 id 是 `lead`（`mem-` 前缀保证不撞）。
   */
  id: z.string().min(1),
  name: z.string().min(1),
  /**
   * 成员的**职责简述**（对齐 dsh `roster.ts:258` 的 `requiredText(description, 200)`）。
   * 与任务一样是「标签 + 完整说明」两段式的成员侧：`name` 是短标识，`description` 说明它被派什么责。
   * 契约给缺省 `''` 以兼容加字段前的旧事件；必填性在工具层强制（同 daluo 的输入校验约定）。
   */
  description: z.string().default(''),
  /**
   * 成员会话的**上下文来源**（**不是模型供应商**——该字段曾名 `provider`，借用上游
   * subagent 术语，与「模型 provider」撞义，2026-09-11 改名）。
   * `fresh` = 全新上下文（当前唯一已实现行为）/ `fork` = 继承 Root 已完成轮次（未实现，暂等价 fresh）。
   */
  context: z.enum(['fresh', 'fork']),
  /**
   * 成员种类（配额归属）：`temp` = 临时员工（占 `maxMembers`）/ `seat` = 议会席位
   * （占 `councilSeats` 独立配额）。两套配额互不挤占（用户定 A 方案）。
   */
  kind: z.enum(['temp', 'seat']),
  phase: z.enum(['provisioning', 'active', 'failed', 'released']),
  /**
   * 失败原因（仅 `phase: 'failed'` 有意义）——对齐 dsh `roster.ts:297,425`：
   * 快照带 `error`，`list_agents` 的 diagnostics 据此可归因（否则只有「失败了」，
   * 不知道是启动炸了还是 prompt 没落盘）。可选，故旧事件 parse 不受影响。
   */
  error: z.string().optional(),
})

export const TeamMemberCreateSchema = BaseEventSchema.extend({
  type: z.literal('team/member'),
  teamId: z.string(),
  member: TeamMemberSchema,
})

/**
 * team/message（spec/agent-team.md）：**对等**消息投递（任意成员→任意成员）。
 * 落日志而非进程内 registry——消息是协作决策真相，进程崩了必须能恢复（原则①）。
 *
 * `senderId`/`targetId` 是**身份**（防名字重用后历史消息失指）；`*Name` 是投递当时的
 * **显示标签**（便于人读；不承担寻址职责）。
 */
export const TeamMessageSchema = z.object({
  id: z.string().min(1),
  senderId: z.string().min(1),
  senderName: z.string().min(1),
  targetId: z.string().min(1),
  targetName: z.string().min(1),
  content: z.string(),
})

/**
 * 消息**入队**（对齐 dsh `team/message/queued`）：durable 落盘发生在**投递尝试之前**——
 * 投递失败也不能丢消息（原则①：消息是协作决策真相）。原 `team/message` 单事件即此语义，改名对齐。
 */
export const TeamMessageQueuedSchema = BaseEventSchema.extend({
  type: z.literal('team/message/queued'),
  teamId: z.string(),
  message: TeamMessageSchema,
})

/**
 * 消息**投递确认**（对齐 dsh `team/message/delivered`）：只有**目标会话真记录下这条消息**
 * 才写这个事件。dsh 的触发点是 live steer 成功或冷恢复读回确认；daluo **没有 mid-turn steer**
 * （成员的回合不可注入），故对应触发点是目标**消费**该消息时（`read_messages` 或唤醒并入）。
 * 语义一致：**delivered ⟺ 目标已收到**，而非「发送方以为发出去了」。
 */
export const TeamMessageDeliveredSchema = BaseEventSchema.extend({
  type: z.literal('team/message/delivered'),
  teamId: z.string(),
  messageId: z.string().min(1),
  targetId: z.string().min(1),
})

/** 消息投影形态（z.infer 单一来源——消费方不重复拼字段）。 */
export type TeamMessage = z.infer<typeof TeamMessageSchema>

/**
 * team/task（spec/agent-team.md）：共享任务板条目——**全量快照**（非 delta），
 * `revision` 单调递增作 CAS 版本（对齐 dsh `TEAM_TASK_STALE_REVISION`）。
 */
export const TeamTaskSchema = z.object({
  id: z.string().min(1),
  /** 简短标题（dsh `requiredText(subject, 200)`）。 */
  subject: z.string(),
  /**
   * 完整细节 / 验收标准（dsh `requiredText(description, 16384)`）。
   * daluo 与 dsh 的差别：**必填性在工具层强制**（daluo 的输入校验统一在工具层，如 subject）；
   * 契约给缺省 `''` 以兼容加字段前的旧事件。
   */
  description: z.string().default(''),
  status: z.enum(['pending', 'in_progress', 'completed', 'deleted']),
  /** 认领者名字（未认领缺省）。 */
  ownerName: z.string().optional(),
  /** 依赖的任务 id：全部 completed 才可 claim（DAG 边）。 */
  blockedBy: z.array(z.string()),
  /**
   * 任务级**写作用域**（spec/agent-team.md 决策 16，对齐 dsh `writeScope`）：
   * 该任务计划修改的文件/目录（**规范化相对路径**：无前导 `/`、无双斜杠、无 `.`/`..` 段）。
   * 用于并行成员改同一片文件时的**重叠告警**（按路径段前缀判定，advisory 不阻塞）。
   * 演进加入：缺省 `[]`（旧事件不带该字段 → parse 后视为未声明）。
   */
  writeScopes: z.array(z.string()).default([]),
  /**
   * 任务**义务**（spec/council.md 决策 13）：本任务声称「完成后必须能通过」的核验命令
   * （如 `npm run check`）。完成时服务会拿**回执里的证据**逐条比对（跑过且 exitCode=0），
   * 比对不齐 → 拒绝完成。声明在**任务上**（而非议会条目上）——它要可核验、要跟任务同生命周期。
   */
  obligations: z.array(z.string()).default([]),
  /**
   * CAS 版本，**从 1 起**（对齐 dsh `task-board.ts:62` 的 `revision: 1` 与
   * `projection.ts:265` 的「must begin at revision 1」）——0 是「还不存在」的味道，
   * 与「已建」区分开。
   */
  revision: z.number().int().positive(),
})

export const TeamTaskUpdateSchema = BaseEventSchema.extend({
  type: z.literal('team/task'),
  teamId: z.string(),
  task: TeamTaskSchema,
})

/**
 * 任务**执行回执**（spec/council.md 决策 13）：一次执行尝试的产出报告——
 * **紧凑交付面**（结论 + 证据 + 度量），不是 transcript（全文在成员会话日志里，回执给追溯入口 `by`）。
 *
 * 对齐 claudecode 的 `agentToolResultSchema`（结论 + 度量）与其任务 4 态；`interrupted` 与
 * 成员的中断语义同构（≈ claudecode 的 `killed`）——**reconvene 只认 failed**，
 * 被打断不是「干不成」。
 */
export const TaskEvidenceSchema = z.object({
  /** 跑过的核验命令（与任务 obligations 逐条比对）。 */
  command: z.string().min(1),
  exitCode: z.number().int(),
  /** 输出摘要（可选；大输出留成员会话，不灌进事件）。 */
  output: z.string().optional(),
})

export const TeamTaskResultSchema = z.object({
  taskId: z.string().min(1),
  status: z.enum(['completed', 'failed', 'interrupted']),
  /** 结论文本（交付面——给 Lead/下一环读，不是全文）。 */
  summary: z.string(),
  evidence: z.array(TaskEvidenceSchema).default([]),
  /** 度量（对齐 claudecode：工具次数 / 耗时 / token）。 */
  metrics: z
    .object({
      toolUses: z.number().int().nonnegative(),
      durationMs: z.number().int().nonnegative(),
      tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
  /** 失败原因（status='failed' 时有值）。 */
  error: z.string().optional(),
  /** 谁报的（成员身份 id，决策 20；Lead 为 `lead`）。 */
  by: z.string().min(1),
})

export const TeamTaskResultEventSchema = BaseEventSchema.extend({
  type: z.literal('team/task/result'),
  teamId: z.string(),
  result: TeamTaskResultSchema,
})

/**
 * session/renamed（演进加入，spec/session-lifecycle.md）：会话显示名。
 * 元数据事件（同 planMode/goal 同类处理）：fold 投影 `state.title`（最新值）、不进 messages、
 * compaction 不触碰。title 非空——「改名为空」是用户错误，schema 层就 fail loud。
 */
export const SessionRenamedSchema = BaseEventSchema.extend({
  type: z.literal('session/renamed'),
  title: z.string().min(1),
  /**
   * 这个名字**谁起的**（`G3-41`）。缺省 = `'user'`（旧日志零迁移）——这一点很要紧：
   * 「用户起的名字**永不被覆盖**」靠它判；把自动标题也写成不带标识的一条，日后就没法区分，
   * 自动生成会把用户亲手改的名字覆盖掉。
   */
  source: z.enum(['user', 'auto']).optional(),
})

/**
 * session/archived（演进加入，spec/session-lifecycle.md）：归档位。
 * **单类型带布尔**（而非 archived/unarchived 两个 type）：unarchive 是同一状态位的翻转，
 * 对齐 `goal/set` 的 upsert 先例。归档不移动不改动文件——「显式取回」= 再 append 一条 false。
 */
/**
 * session/model-changed（演进加入，spec/session-model.md）：会话内模型切换。
 * **为什么落日志**（与上游分歧，见 spec 决策 1）：dsh 只把它装在运行态 + 存为全局默认，
 * 会话记录里查不到「这条回答是哪个模型产的」；而在这个产品里那是要能审计的事实。
 * 元数据事件（同 session/renamed）：fold 投影 `state.model` 最新值、**不进 messages**、compaction 不触碰。
 * 派生规则：**某条事件生效的模型 = 它之前最后一条 session/model-changed**。
 */
export const SessionModelChangedSchema = BaseEventSchema.extend({
  type: z.literal('session/model-changed'),
  model: z.string().min(1),
  /** 提供方 id（`user-config` 的 `ProviderEntry.id`）：**只存引用，不存 baseUrl/密钥**（会话日志可被分享/导入）。缺省 = 沿用当前提供方（老日志原样可读）。 */
  provider: z.string().min(1).optional(),
})

/**
 * working-directory/change（`G3-43`，spec/session-working-directory.md）：会话工作目录切换。
 * **为什么落日志**：切目录是「这条命令在哪个目录跑的」这类要能审计的事实；装在运行态里，
 * 重放同一份日志就折不出同一份会话（违反「唯一真相 = 事件日志」）。元数据事件（同
 * session/renamed / session/model-changed）：fold 投影 `state.workingDirectory` 最新值、
 * **不进 messages**、compaction 不触碰。派生规则：**生效目录 = 它之前最后一条本条**。
 * **只记目录本身**：边界根不在这里（它由本次 run 的 env.cwd 定）——切目录不扩权限面。
 */
export const WorkingDirectoryChangedSchema = BaseEventSchema.extend({
  type: z.literal('working-directory/change'),
  cwd: z.string().min(1),
})

export const SessionArchivedSchema = BaseEventSchema.extend({
  type: z.literal('session/archived'),
  archived: z.boolean(),
})

/** 标签条数上限（够表达"关联哪个实体/哪个批次"，又不至于让日志被当成 KV 库）。 */
export const MAX_LABELS = 32
/** 键长上限。 */
export const MAX_LABEL_KEY_CHARS = 64
/** 值长上限。 */
export const MAX_LABEL_VALUE_CHARS = 256

/**
 * **标签**（R25 决策；spec/session-events.md）：把"这次 run 关联哪个业务实体"这类**关联标识**挂进日志的
 * **唯一口子**。刻意**不是**领域事件——它是 daluo 自己的、闭集里的一个类型，载荷只是字符串字典，
 * **不参与派生**（fold 显式 no-op，见 `fold.ts`），读它走 `labelsOf()` 那条**独立投影**。
 *
 * **为什么是这个形状**（四家参考实现都指向同一侧：codex / claudecode / dsh / opencode 全都**没有**
 * 运行时注册事件类型的口子，dsh 还两次明文否决过）：
 * - 领域态不进事件日志 ⇒ 不必给它开"注册类型 + 注册投影"的机制；
 * - 但"关联"这件事得有个去处 ⇒ 给它一个**同形的、受限的**记录，而不是开放整棵枚举
 *   （dsh 的原话：注册会让"已知集"依赖 reader 当前装了哪些插件；本仓的 `fold` 也因此保住了
 *   `never` 穷尽检查——dsh 只能改用 `default` 兜底并在文档里禁止 `assertNever`）。
 * - 上限**写死在这里**而不是"随便塞"：标签会随日志长期留存，无界字段等于给日志开后门。
 *
 * **约定（判据钉着）**：标签**不得**参与任何派生——两个只在标签上不同的日志，fold 出来的态必须逐字相同。
 */
export const SessionLabelsSchema = BaseEventSchema.extend({
  type: z.literal('session/labels'),
  /** 关联标签（如 `{ record: 'ZHBD-0001' }`）。**整体替换**（last-wins）；空对象 = 清空。 */
  labels: z
    .record(z.string().max(MAX_LABEL_KEY_CHARS), z.string().max(MAX_LABEL_VALUE_CHARS))
    .refine((l) => Object.keys(l).length <= MAX_LABELS, { message: `标签最多 ${MAX_LABELS} 条` }),
})


/**
 * command/run（演进加入，spec/commands.md）：宿主斜杠命令开始执行——handler 调用**前** append。
 * log-only（fold no-op）：命令是宿主动作不是对话内容，事件的用途是审计与重放。
 */
export const CommandRunSchema = BaseEventSchema.extend({
  type: z.literal('command/run'),
  /** 配对 id（`c-<uuid>`）——与 command/done 一一对应。 */
  commandId: z.string(),
  name: z.string(),
  /** recordArgs:false 的命令不落此字段（敏感命令的面：不落日志 ≠ 执行时看不到）。 */
  args: z.string().optional(),
  /** 发起方（v1 只有用户输入行——模型侧发起是未来扩展位）。 */
  source: z.literal('user'),
})

/**
 * command/done（演进加入，spec/commands.md）：handler settle 后 append——
 * 抛错/中止 → kind:'error'（错误信息即 message），execute 本身不抛（settle 语义）。
 */
export const CommandDoneSchema = BaseEventSchema.extend({
  type: z.literal('command/done'),
  commandId: z.string(),
  outcome: z.object({
    kind: z.enum(['ok', 'error']),
    message: z.string().optional(),
  }),
})

/**
 * 输入队列（spec/input-queue.md）：用户**排给会话的话**，持久在日志里（不是进程内内存）。
 * 四个事件对应 dsh 的 `QueueAction = edit | remove | steer`（`types.ts:153`）+ 一个改档事件（我们独有，见 spec 决策 1）。
 */
const InboxQueuedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/queued'),
  id: z.string(),
  content: z.string(),
  /** `steering` = 下一轮 request 就带上（mid-turn steer）；`queued` = 这一轮跑完当下一回合的输入。 */
  placement: z.enum(['queued', 'steering']),
})

const InboxEditedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/edited'),
  id: z.string(),
  content: z.string(),
})

const InboxRemovedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/removed'),
  id: z.string(),
})

/** 改档（`queue ⇄ steering`）——dsh 只有单向 `{kind:'steer'}`，反向是我们补的（如实记在 spec）。 */
const InboxRequeuedSchema = BaseEventSchema.extend({
  type: z.literal('inbox/requeued'),
  id: z.string(),
  placement: z.enum(['queued', 'steering']),
})

/**
 * 权限选项的 schema 搬到了 `permission-schema.ts`（本文件的行数天花板只降不升，而那块是自足的契约叶子）。
 * 这里重新导出，`internal.ts` 的 `export *` 面不变。
 */

/**
 * 权限请求的**来源**（`spec/permission-provenance.md`）：这次确认是**谁**发起的。
 *
 * **为什么要有它**：三类子运行（子代理 / workflow node / 团队成员）的请求都经**父通道**落盘
 * （通道绑消息日志，`createAskChannel(log)`），⇒ 事件里的 `sessionId` 是**父**的 ⇒ 不写来源
 * 就分不清「主代理问的」与「某个子代理问的」。
 *
 * 闭集三态是**我们的**形态（参考 `zcode-protocol-legacy-types.ts:154-166` 的 `kind` 只有
 * `'subagent'` 一个 literal）：三类子运行的生命周期与寻址方式不同（一次性 id / `workflowId/nodeId` /
 * 花名册名），挤成一个名字会让审计丢掉一半信息。
 *
 * 与 `riskLevel` 同款口径：**请求方声明**，没声明就不带（不替请求方发明）。
 */
export const AskOriginSchema = z.object({
  kind: z.enum(['subagent', 'workflow-node', 'teammate']),
  /** 子运行的身份：subagentId / `${workflowId}/${nodeId}` / 成员名。 */
  agentId: z.string(),
  /** 角色名（R9）；角色没声明就不带。 */
  agentType: z.string().optional(),
  /** 派它干的那句话（子代理 task / workflow node task）。 */
  description: z.string().optional(),
  /** 子运行自己的 sessionId（通常等于 `agentId`；仍显式写，让消费方读它而不必反推）。 */
  childSessionId: z.string(),
  parentSessionId: z.string(),
  /** **哪一次调用**派的（dispatch 注入的 `input.toolCallId`）；拿不到就不带。 */
  parentToolCallId: z.string().optional(),
})
export type AskOrigin = z.infer<typeof AskOriginSchema>

/**
 * 审批 / 提问（spec/ask-channel.md）：**权限 ask** 原先只有内存哨兵（`spec/c1-permission-ask.md` 决策 5），
 * 「谁在什么时候批了哪次 write .env」无记录；结构化提问的问答本来就落盘（tool-call input / tool/result output）。
 * 这里给两档一个**统一面**：UI 只订阅这一种事件就能弹审批/提问。
 * **元数据**（不进 messages）：c1 决策 5 真正要保的「LLM 看不到提问过程」照旧成立。
 */
const AskRequestedSchema = BaseEventSchema.extend({
  type: z.literal('ask/requested'),
  id: z.string(),
  kind: z.enum(['permission', 'question']),
  question: z.string(),
  /** 结构化提问的候选（kind=question 时有意义）。 */
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).optional(),
  /**
   * 权限确认的选项（kind=permission 时有意义；`spec/permission-response.md` 决策 1）。
   * **与上面的 `options` 是两个字段**（不是同一个字段的两种形状）：旧 `options` 的语义与判据一字不动，
   * 而两档的选项形状确实不同（提问是候选文案，确认是**带效果的按钮**）——
   * 挤进一个 union 会让 permission 的选项以 question 的形状 parse 成功、静默丢掉 `effect`。
   */
  permissionOptions: z.array(PermissionOptionSchema).optional(),
  /** 这次确认是否允许「改后批准」（应答带改写后的输入，且必须重过 policy）。 */
  allowModify: z.boolean().optional(),
  /**
   * 被确认的**工具输入**（kind=permission 时有意义；`spec/permission-response.md`）。
   *
   * **为什么可以放在事件里**：它不是新泄露面——同一次调用的 `tool-call` 事件（LLM 原文）
   * **早就把同一份 input 落在同一个日志文件里**了。而没有它，呈现方**没法预填「要改什么」**，
   * 「改后批准」在 UI 上就只剩一个让人手写 JSON 的输入框。
   */
  input: z.unknown().optional(),
  multiSelect: z.boolean().optional(),
  /**
   * 这次确认的风险档（kind=permission 时有意义；`spec/permission-response.md` 演进 S-03）——
   * **请求方声明**（闭集逐字对齐参考 `zcode-protocol/index.ts:930`）。呈现方按它分层、
   * 审计按它检索；旧事件没有它 = 「请求方没声明」，按无档呈现（**不猜**）。
   */
  riskLevel: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  /**
   * 这次确认的**来源**（`spec/permission-provenance.md`）：子代理 / workflow node / 团队成员发起的
   * 请求带它。旧事件没有它 = 主代理自己的询问（**不猜**——「没声明来源」与「来源非法」是两种失败，
   * 后者在落盘前就被 schema 拒）。
   */
  origin: AskOriginSchema.optional(),
  /** 触发它的工具名（呈现时用来标「批准什么」）。 */
  toolName: z.string().optional(),
  /** 等待截止（ISO）；超时即按拒绝收尾（fail-safe 不破）。 */
  expiresAt: z.string().optional(),
})

const AskAnsweredSchema = BaseEventSchema.extend({
  type: z.literal('ask/answered'),
  id: z.string(),
  /** kind=permission：是否放行。 */
  allow: z.boolean().optional(),
  /**
   * 回了**哪个按钮**（`ask/requested.permissionOptions` 里的 `optionId`；`spec/permission-response.md`）。
   * 刻意用 `z.string()` 而不是同一份 enum：**认不出的 id 要在解析那一层拒**，
   * 让 schema 拒会把整条已落盘事件判成违规（`asks.failures`），把「客户端答错了」记成「日志坏了」。
   */
  optionId: z.string().optional(),
  /**
   * 改后批准：**改写后的输入**——审计要的就是它（「这次批准到底批了什么」）。
   * 冲突命令的批准记录里能读到真跑的那条命令，靠的就是这个字段。
   */
  modifiedInput: z.unknown().optional(),
  /** kind=question：自由文本答案 + 选中的 label。 */
  answer: z.string().optional(),
  selected: z.array(z.string()).optional(),
  /** 为什么结束：用户答 / `timeout`（有人等、等超了）/ `abandoned`（等的人已经没了，见 `session/stale-asks.ts`）/ 无通道。 */
  reason: z.enum(['user', 'timeout', 'abandoned']).optional(),
})

/**
 * 消息/会话反馈（spec/message-feedback.md）：批阅结论落进会话真相。
 * **元数据**（不进 messages）——这正是 dsh 那句话的实现方式：「authoritative log-only event and
 * **does not start model work**」（`feedback/command-feedback/src/index.ts:4-7`）。
 */
/**
 * 清空当前目标（spec/goal-ops.md 决策 3）：**留墓碑与历史**——对齐 dsh 的
 * "Clear the current goal while **retaining a durable tombstone and history**"
 * （`.scratch/dsh-latest/packages/goal/goal/src/index.ts:426` 的 `@Remote('clear')`）。
 * upsert 的 `goal/set` 表达不了「不再有目标」，故另立一个事件。
 */
const GoalClearedSchema = BaseEventSchema.extend({
  type: z.literal('goal/cleared'),
  /** 被清掉的那个目标 id（防「清错了目标」——fold 只在与当前目标一致时生效）。 */
  goalId: z.string(),
})

const FeedbackRecordedSchema = BaseEventSchema.extend({
  type: z.literal('feedback/recorded'),
  id: z.string(),
  /** message = 针对某一条消息（要 messageSeq + rating）；session = 针对整会话（要 note 或 category）。 */
  kind: z.enum(['message', 'session']),
  rating: z.enum(['positive', 'negative']).optional(),
  /** 指向 `message/user|assistant` 的 seq（kind=message 时必填——值校验在 fold/助手层）。 */
  messageSeq: z.number().int().optional(),
  category: z.string().optional(),
  note: z.string().optional(),
})

/** 撤回（dsh `MessageFeedbackDelete` 原文：*Log-only deletion; earlier ratings and notes remain in the log*）。 */
const FeedbackRetractedSchema = BaseEventSchema.extend({
  type: z.literal('feedback/retracted'),
  id: z.string(),
})

/**
 * session/branch-summary（演进加入，spec/session-tree.md 决策 2）：**fork 时带过来的「被放弃路径」摘要**。
 *
 * **为什么要有它**（H#29「回退不是删除」）：从 seq N 分叉后，源在 N 之后走的那段是**另一条路**——
 * 没有它，新分支不知道「之前探索过什么」。上游 pi 的做法是把被放弃路径摘成一段摘要挂到新分支上
 * （`branch-summarization.ts:184` 的 `BRANCH_SUMMARY_PREAMBLE`：「The user explored a different
 * conversation branch before returning here.」）。
 *
 * **不标 `ignorable`**：它**参与 fold**（折成一条模型可见的 user 侧消息）——标了会让旧读者**静默跳过**，
 * 从而重构出一个「不知道有过分支」的会话（违「参与语义的事件不能标 ignorable」这条既有规则）。
 *
 * `abandoned` 记住**这条摘要说的是哪份会话的哪一段**（审计用），不是 fold 的输入。
 */
export const SessionBranchSummarySchema = BaseEventSchema.extend({
  type: z.literal('session/branch-summary'),
  /** 摘要正文。空是写入方 bug —— schema 层 fail loud（同 `session/renamed` 的 title 非空）。 */
  summary: z.string().min(1),
  /** 被放弃路径的出处：源会话 id / 源日志文件名 / **从哪个 seq 之后开始**（= fork 的切割点）。 */
  abandoned: z.object({
    sessionId: z.string(),
    file: z.string(),
    fromSeq: z.number().int().positive(),
  }),
})

export const SessionEvent = z.discriminatedUnion('type', [
  SessionCreatedSchema,
  SessionImportedSchema,
  /** 分支摘要（演进，spec/session-tree.md 决策 2）：fork 时带过来的「被放弃路径」摘要。 */
  SessionBranchSummarySchema,
  FeedbackRecordedSchema,
  FeedbackRetractedSchema,
  AskRequestedSchema,
  AskAnsweredSchema,
  InboxQueuedSchema,
  InboxEditedSchema,
  InboxRemovedSchema,
  InboxRequeuedSchema,
  MessageUserSchema,
  ContextInjectedSchema,
  MessageAssistantSchema,
  AssistantDeltaSchema,
  ToolBatchSchema,
  ToolResultSchema,
  CompactionSummarySchema,
  PolicyProfileSchema,
  PromptSystemSchema,
  PromptCacheBreakSchema,
  MemoryExtractSchema,
  CompactionReclaimSchema,
  SubagentStartSchema,
  SubagentReportSchema,
  VerifyVerdictSchema,
  TodoUpdateSchema,
  PlanModeSchema,
  GoalSetSchema,
  GoalClearedSchema,
  WorkflowStartSchema,
  WorkflowEndSchema,
  TeamMemberCreateSchema,
  TeamMessageQueuedSchema,
  TeamMessageDeliveredSchema,
  TeamTaskUpdateSchema,
  TeamTaskResultEventSchema,
  SessionRenamedSchema,
  SessionModelChangedSchema,
  SessionArchivedSchema,
  WorkingDirectoryChangedSchema,
  SessionLabelsSchema,
  CommandRunSchema,
  CommandDoneSchema,
])

/**
 * 已知事件类型集合（**从 union 派生**，不手抄——加新事件自动进集合，防两处漂移）。
 * 读侧用它做**方向感知**判断：不在集合里 = 不认识这一条（很可能来自更新的 harness）。
 */
export const SESSION_EVENT_TYPES: ReadonlySet<string> = new Set(
  SessionEvent.options.map((o) => (o as unknown as { shape: { type: { value: string } } }).shape.type.value),
)

export type SessionEvent = z.infer<typeof SessionEvent>
export type SessionCreated = z.infer<typeof SessionCreatedSchema>
/** 外部会话导入的源身份与游标（`spec/external-import.md`）。 */
export type SessionImported = z.infer<typeof SessionImportedSchema>
/** 分支摘要事件（spec/session-tree.md 决策 2）。 */
export type SessionBranchSummary = z.infer<typeof SessionBranchSummarySchema>
export type FeedbackRecorded = z.infer<typeof FeedbackRecordedSchema>
export type FeedbackRetracted = z.infer<typeof FeedbackRetractedSchema>
export type AskRequested = z.infer<typeof AskRequestedSchema>
export type AskAnswered = z.infer<typeof AskAnsweredSchema>
export type InboxQueued = z.infer<typeof InboxQueuedSchema>
export type InboxEdited = z.infer<typeof InboxEditedSchema>
export type InboxRemoved = z.infer<typeof InboxRemovedSchema>
export type InboxRequeued = z.infer<typeof InboxRequeuedSchema>
export type MessageUser = z.infer<typeof MessageUserSchema>
export type MessageAssistant = z.infer<typeof MessageAssistantSchema>
export type ContentPart = z.infer<typeof ContentPartSchema>
export type AssistantDelta = z.infer<typeof AssistantDeltaSchema>
export type ToolResult = z.infer<typeof ToolResultSchema>
export type CompactionSummary = z.infer<typeof CompactionSummarySchema>
export type SubagentStart = z.infer<typeof SubagentStartSchema>
export type SubagentReport = z.infer<typeof SubagentReportSchema>
export type VerifyVerdictEvent = z.infer<typeof VerifyVerdictSchema>
export type Todo = z.infer<typeof TodoSchema>
export type TodoUpdate = z.infer<typeof TodoUpdateSchema>
export type PlanMode = z.infer<typeof PlanModeSchema>
export type Goal = z.infer<typeof GoalSchema>
export type GoalSet = z.infer<typeof GoalSetSchema>
export type GoalCleared = z.infer<typeof GoalClearedSchema>
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>
export type WorkflowStart = z.infer<typeof WorkflowStartSchema>
export type WorkflowEnd = z.infer<typeof WorkflowEndSchema>
export type TeamMemberCreate = z.infer<typeof TeamMemberCreateSchema>
export type TeamMessageQueued = z.infer<typeof TeamMessageQueuedSchema>
export type TeamMessageDelivered = z.infer<typeof TeamMessageDeliveredSchema>
export type TeamTask = z.infer<typeof TeamTaskSchema>
export type TaskEvidence = z.infer<typeof TaskEvidenceSchema>
export type TeamTaskResult = z.infer<typeof TeamTaskResultSchema>
export type TeamTaskUpdate = z.infer<typeof TeamTaskUpdateSchema>
export type SessionRenamed = z.infer<typeof SessionRenamedSchema>
export type SessionModelChanged = z.infer<typeof SessionModelChangedSchema>
export type SessionArchived = z.infer<typeof SessionArchivedSchema>
export type SessionLabels = z.infer<typeof SessionLabelsSchema>
export type CommandRun = z.infer<typeof CommandRunSchema>
export type CommandDone = z.infer<typeof CommandDoneSchema>

/** type guard：text 内容块（判别谓词单一来源，fold/to-llm 复用，避免各处重复手写）。 */
export function isTextPart(part: ContentPart): part is ContentPart & { type: 'text'; text: string } {
  return part.type === 'text'
}

/** type guard：思维链内容块（回传给 provider 用；不进模型正文、不参与检索）。 */
export function isReasoningPart(part: ContentPart): part is ContentPart & { type: 'reasoning'; text: string } {
  return part.type === 'reasoning'
}

/** type guard：tool-call 内容块（判别谓词单一来源，fold/to-llm 复用，避免各处重复手写）。 */
export function isToolCallPart(
  part: ContentPart,
): part is ContentPart & { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown } {
  return part.type === 'tool-call'
}
