/**
 * `content` 块 / usage / assistant 事件三块**自包含**的 schema（2026-10-23 拆出）。
 *
 * 为什么拆：`schema.ts` 顶在自己的 ceiling 上（账本连着两条 note 都写着「下次再动它之前先拆子
 * schema 模块」），而 GitHub issue #9 要给 `message/assistant` 加 `durationMs` / `finishReason`
 * 两个字段 —— 契约演进不能因为「文件太长了」被挡，也不能靠「先加行再调 ceiling」蒙过去。
 *
 * 拆的边界按**依赖方向**选：这三块只依赖 `z` 与 `BaseEventSchema`（`schema-base.ts`），
 * **不依赖 `schema.ts`** ⇒ 单向、无循环。`schema.ts` 仍是 `SessionEvent` 联合的**唯一登记处**，
 * 对外导出面一个字不变（它把本文件的三个名字 re-export 出去）。
 *
 * ⚠️ 本文件顶部那条纪律同样适用（上一条拆分的教训）：`schema.ts` 若用 `export … from` 再导出，
 * 那是**不会**把名字带进自己作用域的 —— 内部还要用（例如 `usage: LlmUsageSchema`）就必须另加
 * 一行 `import`。忘了加时 zod 的链会退化成 `any`，联合收窄静默失效（上一次拆 telemetry 踩过）。
 */
import { z } from 'zod'

import { BaseEventSchema } from './schema-base.ts'

const TextPartSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
})
/**
 * 工具调用块（GitHub issue #17：**id 与名字都非空**）。
 *
 * 为什么非空是契约而不是礼貌：`tool/result` 与请求里的 `tool` 消息**只按 `toolCallId` 配对**，
 * 空 id 在协议层就是非法字段（OpenAI 兼容面上直接被拒），而在本仓会让「一条结果」与「一条空 id
 * 调用」偶然配上——日志看起来合法，请求本身已经带着 `"tool_call_id": ""` 发出去。空名字同理：
 * 派不出去，回放也认不出是哪把工具。写侧（`EventLog.append` / `appendEvents`）与读侧
 * （`loadEventsDetailed`）都过这一条 schema ⇒ 一处收紧、三处同时生效，不各写一套判据。
 */
const ToolCallPartSchema = z.object({
  type: z.literal('tool-call'),
  toolCallId: z.string().min(1, 'toolCallId 不能为空——tool/result 与请求的 tool 消息只按它配对'),
  toolName: z.string().min(1, 'toolName 不能为空——空名字的调用派不出去，回放也认不出是哪把工具'),
  /**
   * **归一前的原始拼写**（`T-05`）：只有模型写的名字被归一时才写（`Read`→`read`、
   * `Task`→`subagent`）。留着它才能回答「它老写错哪一个」——否则日志里全是规范名，
   * 看起来像模型从来没写错过。
   */
  rawToolName: z.string().min(1).optional(),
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
 * 一次**旁路 LLM 调用**的账（`P1-39` 步一，2026-10-31 扩到压缩摘要）：`usage` + 实际模型。
 *
 * 为什么提到这里共用一份形状：`memory/extract` 与 `compaction/summary` 都要记同两件事——
 * 各写一遍必然漂（改字段名/收紧类型时漏一处，读侧聚合就静默少算一族）。`model` 是
 * `LlmResponse.servedModel`（fallback 可能换掉），没有它这笔账无法归因到音价档。
 */
export const SideCallAccounting = {
  /** provider 回的账；未回则不写（「没拿到」≠「用了 0」）。 */
  usage: LlmUsageSchema.optional(),
  /** 这次调用**实际用的模型**（与 `message/assistant.model` 同源命名）。 */
  model: z.string().min(1).optional(),
} as const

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
  /**
   * **这一轮请求的墙钟耗时**（GitHub issue #9）：从「开始发请求」到「拿到完整响应」的毫秒数，
   * **含**进程内重试与流式聚合，**不含**工具执行与压缩/指纹那些本地步骤。
   *
   * 宿主此前只能拿相邻事件的 `ts` 相减猜「慢在模型还是慢在工具」——跨一次工具往返就误差很大
   * （工具的耗时不在模型账上，但会被算进去）。这个字段让「哪一轮慢」可测。
   *
   * 可选：旧日志没有它照读（与 `model` 同款演进方式）；纯描述，不参与 fold、不进回传。
   */
  durationMs: z.number().int().nonnegative().optional(),
  /**
   * 上游的 `choices[0].finish_reason` **原样**（`stop` / `tool_calls` / `length` / `content_filter` …）。
   *
   * 为什么值得落日志：`length` 是「输出被截断」的**唯一直接信号**。真机踩过（issue #5 那次）
   * 模型吐的 tool-call 参数是坏 JSON，当时分不清「采样手抖」还是「被 max_tokens 截断」——
   * 前者重采样大概率就好，后者重采样还会截断，处置完全不同。
   *
   * 原样存而不是归一成枚举：各家取值不统一（`stop`/`end_turn`/`stop_sequence`…），本仓不猜。
   */
  finishReason: z.string().min(1).optional(),
  /**
   * **这一轮无从做缓存断裂归因**（`G1-04` 自审 M5）：写 `true` 表示「不是没断，是归因不了」。
   *
   * 三种情形都落在这里（都不写 `prompt/cache-break`，缺了这一位就与「归因过、没断」长得一样）：
   * 进程内首轮；基线被 fan-out 挤掉（`MAX_TRACKED_SESSIONS` 的 LRU）；上一轮 provider 没回 `cachedTokens`。
   *
   * 只写 `true`、不写 `false`：`false` 是每轮一份无信息的字节，且**没写必须与旧日志同义**（不虚报）。
   * 纯描述，不参与 fold、不进回传。
   */
  cacheUnattributed: z.literal(true).optional(),
}).superRefine((event, ctx) => {
  /**
   * **同一条消息里 tool-call id 必须唯一**（GitHub issue #17）。
   *
   * 为什么放在 schema 而不是 `EventLog.append`：这条是**事件本身的合法性**，不是某一处写入口的
   * 礼貌。放这里，三个入口（`append` / `appendEvents` 整批校验 / 读侧 `loadEventsDetailed`）判的是
   * 同一条判据——单写一处，fork 与导入这两条批写路径就会漏判，读侧根本没人判。
   *
   * 为什么必须拒：结果与请求的 `tool` 消息只按 id 配对 ⇒ 重复 id 下 `fold` 的 `Map.set` 用后一条
   * **静默覆盖**前一条（两个不同 `input` 只剩一个），而 `to-llm` 会发出两条同 id 的 `tool_calls`
   * 与两条同 id 的 tool 消息（请求自带歧义）。模型回重复 id 是可达路径（provider 行为），不是
   * 只有手工构造才碰得到。
   *
   * 边界（如实记）：只判**同一条消息内**。跨消息重复 id 不作判据——正常路径上 id 由 provider 每次
   * 调用新生成，跨轮重复意味着上游重放，而契约层没有「id 全局唯一」的保证可依。
   */
  const 出现过 = new Set<string>()
  event.content.forEach((part, i) => {
    if (part.type !== 'tool-call') return
    if (出现过.has(part.toolCallId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['content', i, 'toolCallId'],
        message: `同一条消息里 tool-call id 重复（'${part.toolCallId}'）——结果只按 id 配对，重复 id 会让后面的调用静默吞掉前一个`,
      })
    }
    出现过.add(part.toolCallId)
  })
})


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
  /**
   * 因「同批前一个命令失败」而**未执行**的副作用调用数（`P1-a`，spec/parallel-tools.md 演进）。
   * 可选 ⇒ 旧日志零迁移；只在 >0 时写（老形态逐字不变）。
   */
  skipped: z.number().int().nonnegative().optional(),
})

/**
 * tool/intent（`P0-1`，spec/session-event.md 演进「副作用前落执行意图」）：**工具即将开始执行**的声明。
 *
 * 为什么需要它：撕裂 turn 的闭合此前分辨不了「没开始」与「开始了但结果未知」——tool-call 只存在于
 * assistant 消息里，没有独立记录（`session/recovery.ts` 的头注释原话）。本事件把「开始」变成**事实**：
 * 恢复时看得到意图 ⇒ 结果未知（保守按「可能已部分执行」）；看不到 ⇒ 未开始（可安全重试）。
 *
 * 位置语义（**契约的一部分**）：必须在 pre-execute / 权限确认 / 文件门**之后**、`tool.run` **之前** append
 * —— 于是被拒的调用不会留下意图，而「有意图、无结果」恰好是「执行已经开始」。
 *
 * **不落原参数**：只落 `inputDigest`（sha256）+ 字符数。意图只需回答「开始过没有」；原参数已经在
 * assistant 消息里，这里再抄一份 = 日志多一个敏感面、也违背「真相只有一份」。
 */
export const ToolIntentSchema = BaseEventSchema.extend({
  type: z.literal('tool/intent'),
  /** 非空（同 tool/result）：只按它配对 assistant 的 tool-call。 */
  toolCallId: z.string().min(1, 'toolCallId 不能为空——tool/intent 只按它配对 tool-call'),
  toolName: z.string().min(1, 'toolName 不能为空'),
  /** 参数 JSON 的 sha256（hex，64 位）；用摘要而非原文：意图不需要重放参数。 */
  inputDigest: z.string().regex(/^[0-9a-f]{64}$/, 'inputDigest 必须是 sha256 hex（64 位小写）'),
  /** 参数 JSON 的字符数（诊断/复盘用；不含任何参数内容）。 */
  inputChars: z.number().int().nonnegative(),
})

/**
 * compaction/prune（`P0-4`，spec/compaction.md 演进「分级回收」）：**零 LLM 成本的裁剪**。
 *
 * 为什么要它：摘要会调模型（或至少丢细节），而长会话里真正撑爆窗口的往往只是**几条旧的巨型
 * tool result**（构建日志、grep 全量输出）。先把它们裁成「头 + 尾 + 裁剪标记」，够用就不必摘要
 * ——省一次调用、也保留会话骨架。真相不变：`tool/result` 事件原文一个字没改，本事件只是给投影
 * 加一层**有损但可解释**的视图（`fold` 把裁剪信息挂到 `toolCalls` 上，`to-llm` 渲染时应用）。
 *
 * `items` 里的 id 必须指向**当前存活**的 tool-call（fold 找不到会 fail loud：那说明事件写错了）。
 */
export const CompactionPruneSchema = BaseEventSchema.extend({
  type: z.literal('compaction/prune'),
  items: z
    .array(
      z.object({
        toolCallId: z.string().min(1, 'toolCallId 不能为空——裁剪只按它定位 tool-call'),
        /** 保留前 N 字符。 */
        headChars: z.number().int().positive(),
        /** 保留后 N 字符（0 = 只留头）。 */
        tailChars: z.number().int().nonnegative(),
        /** 裁剪前投影里的字符数（诊断用：重放/复盘能算出到底裁掉了多少）。 */
        originalChars: z.number().int().positive(),
      }),
    )
    .min(1, '空裁剪事件没有意义 —— 别写'),
})

/**
 * hook/exec（`P1-j`，spec/external-hooks.md 演进「幂等回执」）：**外部命令 hook 的执行回执**。
 *
 * 外部 hook 是宿主的 shell 脚本，副作用在进程外、**不可撤销**。所以先落 `phase:'intent'` 再 spawn、
 * 跑完落 `phase:'done'` + `digest`：重放/恢复时凭 `hookId` 认出「这条副作用已经发生过」就不再跑
 * （宁可少做一次，不可做两次）；只有 intent 没有 done = 结果未知，**同样不重跑**（按失败策略处置）。
 *
 * **`ignorable: true`**：不进 fold 投影、不参与会话语义（纯审计/回执）；旧版跳过 + 如实报告即可。
 */
export const HookExecSchema = BaseEventSchema.extend({
  type: z.literal('hook/exec'),
  /** 钩子身份（`hooks/external.ts` 的 `hookIdOf`：sessionId+事件+命令指纹+工具身份）。 */
  hookId: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * 事件面。**与 `EXTERNAL_HOOK_EVENTS` 必须同集**（契约层不 import 上层模块，故此处逐字写；
   * 判据里有一条两边相等断言——漂了会当场红）。
   */
  hookEvent: z.enum(['PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'Stop', 'SubagentStop', 'PreCompact']),
  phase: z.enum(['intent', 'done']),
  /** 执行结果的指纹（`hookDigestOf`：裁定+失败的 sha256）——只写 `phase:'done'`。 */
  digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
})

