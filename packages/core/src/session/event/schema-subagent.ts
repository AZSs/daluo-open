/**
 * `subagent/report` 的结构化裁决契约（S10 / D2，`spec/workflow.md` 演进节）。
 *
 * 拆出 `schema.ts` 的理由：加结构化字段会撞源码预算 ceiling；按账本纪律把**自包含**的一段
 * 搬成子 schema 模块（只依赖 `z` + `BaseEventSchema` + `LlmUsageSchema`，单向无循环）。
 * `schema.ts` 仍是 `SessionEvent` 联合的唯一登记处并原样 re-export。
 *
 * 为什么 `result` 还留着：老读者（宿主/界面）按魔法前缀匹配；新读者以 `status` 为准。
 * 同一个字段保留一版兼容，下一个破坏性版本再删。
 */
import { z } from 'zod'

import { LlmUsageSchema } from './schema-assistant.ts'
import { BaseEventSchema } from './schema-base.ts'

/** subagent/start（演进加入，spec/a3-subagent.md）：主代理发起子代理。 */
export const SubagentStartSchema = BaseEventSchema.extend({
  type: z.literal('subagent/start'),
  subagentId: z.string(),
  task: z.string(),
  /**
   * **身份摘要**（`P1-c`，spec/a3-subagent.md 演进）：cwd + 工具面的确定性摘要。
   * 可选 ⇒ 旧日志零迁移；新写入必有（续跑前据此比对，见 `agent/subagent-identity.ts`）。
   */
  identity: z.object({ cwd: z.string().optional(), toolsDigest: z.string().length(64) }).optional(),
})

export const SubagentReportSchema = BaseEventSchema.extend({
  type: z.literal('subagent/report'),
  subagentId: z.string(),
  result: z.string(),
  /** 本次 report 的裁决；缺省 = 老日志（读者应回退到 result 前缀）。 */
  status: z.enum(['completed', 'failed', 'unverified']).optional(),
  /** 失败归因（只在 status=failed 时出现）：证据缺失 / 复现失败 / 子代理抛错。 */
  failureKind: z.enum(['evidence-missing', 'verify-not-reproduced', 'subagent-error']).optional(),
  /** 该 node 本次 run 的 token 账（复用既有 LlmUsage 字段名；provider 没回就不写）。 */
  usage: LlmUsageSchema.optional(),
  /** 该 node 本次 run 的累计花费（没配定价/模型无价 ⇒ 不出现）。 */
  cost: z.object({ total: z.number().nonnegative(), currency: z.string() }).optional(),
  /** 第几次尝试（1 起；S8 重试时 >1）。缺省 = 1 次/老日志。 */
  attempt: z.number().int().positive().optional(),
})
