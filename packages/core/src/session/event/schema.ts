/**
 * 事件契约 SessionEvent v1 — zod 单一来源（spec: spec/session-event.md）。
 * 改契约必须先改 spec + 本 schema + 测试（CLAUDE.md 红线）。
 */
import { z } from 'zod'

/** 公共骨架：扁平内联到每个事件，seq 正整数从 1 起，ts 为 ISO 8601。 */
const BaseEventSchema = z.object({
  sessionId: z.string(),
  seq: z.number().int().positive(),
  ts: z.string().datetime(),
})

/** session 元数据起点（v1 骨架最小集）。 */
export const SessionCreatedSchema = BaseEventSchema.extend({
  type: z.literal('session/created'),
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
export const ContentPartSchema = z.discriminatedUnion('type', [
  TextPartSchema,
  ToolCallPartSchema,
])

/** 用户消息（内容为单条文本）。 */
export const MessageUserSchema = BaseEventSchema.extend({
  type: z.literal('message/user'),
  content: z.string(),
})

/** assistant 完整产物（content 为 text/tool-call 块序列）。 */
export const MessageAssistantSchema = BaseEventSchema.extend({
  type: z.literal('message/assistant'),
  content: z.array(ContentPartSchema),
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

/** 工具执行结果（顶层事实事件，按 toolCallId 与 assistant 的 tool-call 配对）。 */
export const ToolResultSchema = BaseEventSchema.extend({
  type: z.literal('tool/result'),
  toolCallId: z.string(),
  output: z.unknown(),
})

/** compaction/summary（演进加入，spec/session-event.md 演进节 + compaction.md）：折叠旧历史。 */
export const CompactionSummarySchema = BaseEventSchema.extend({
  type: z.literal('compaction/summary'),
  summary: z.string(),
  keepMessages: z.number().int().nonnegative(),
  shadowedToolCallIds: z.array(z.string()),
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

export const SessionEvent = z.discriminatedUnion('type', [
  SessionCreatedSchema,
  MessageUserSchema,
  MessageAssistantSchema,
  AssistantDeltaSchema,
  ToolResultSchema,
  CompactionSummarySchema,
  SubagentStartSchema,
  SubagentReportSchema,
])

export type SessionEvent = z.infer<typeof SessionEvent>
export type SessionCreated = z.infer<typeof SessionCreatedSchema>
export type MessageUser = z.infer<typeof MessageUserSchema>
export type MessageAssistant = z.infer<typeof MessageAssistantSchema>
export type ContentPart = z.infer<typeof ContentPartSchema>
export type AssistantDelta = z.infer<typeof AssistantDeltaSchema>
export type ToolResult = z.infer<typeof ToolResultSchema>
export type CompactionSummary = z.infer<typeof CompactionSummarySchema>
export type SubagentStart = z.infer<typeof SubagentStartSchema>
export type SubagentReport = z.infer<typeof SubagentReportSchema>

/** type guard：text 内容块（判别谓词单一来源，fold/to-llm 复用，避免各处重复手写）。 */
export function isTextPart(part: ContentPart): part is ContentPart & { type: 'text'; text: string } {
  return part.type === 'text'
}

/** type guard：tool-call 内容块（判别谓词单一来源，fold/to-llm 复用，避免各处重复手写）。 */
export function isToolCallPart(
  part: ContentPart,
): part is ContentPart & { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown } {
  return part.type === 'tool-call'
}
