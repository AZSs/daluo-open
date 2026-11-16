/**
 * **纯遥测事件**（2026-10-22 从 `schema.ts` 拆出，与 `schema-base.ts` 同批）。
 *
 * 这两个事件的共同点：都带 `ignorable: true`、都**不进 fold 投影**、都只服务「事后/外部观测」
 * （缓存断裂归因给复盘、上下文水位给宿主）。它们各自自包含、各有判据 ⇒ 天然可以整块搬出来，
 * 而 `schema.ts` 因此腾出声明的行数（棘轮账本的两条 note 都指向这一步）。
 *
 * `schema.ts` 仍负责把它们登记进 `SessionEvent` 联合并对外 re-export（导出面不变）。
 */
import { z } from 'zod'

import { BaseEventSchema } from './schema-base.ts'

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
 * context/report（演进 2026-10-22，GitHub issue #2 后半）：**每次请求之后报一行上下文水位**——
 * 宿主在 run 进行中就知道「还剩多少」，不必等 `result`。此前一条跑两小时的链中途对宿主完全黑箱
 * （`message/assistant.usage` 能推出**累加**，但「花了多少」≠「此刻多满」；压缩对宿主与模型也都静默）。
 *
 * 字段口径各自有单一来源，**不许在此处另算**：`tokens` = 本次请求 provider 实测的
 * `usage.promptTokens`（与 `result.context_tokens` 同源）；`window` = `contextWindowOf(预算)`；
 * `threshold` = `contextThresholdTokens(预算)`（报出去让宿主自己算「还剩多久要压」）。
 * **`ignorable: true`**：不进 fold、不参与会话语义（纯遥测）⇒ 旧版跳过即可，不必抬版本头。
 *
 * **两把尺子不同口径**（issue #43，2026-11-16）：`tokens` 是**整请求**（含静态 system + 工具定义），
 * 而 `threshold` 判的是**历史**（`slice(1)`，压缩账只算历史）。两者相差一个静态开销（实测 6k–30k），
 * 并在同一行里并排出现 ⇒ 外部评测平台据此判「水位 57k 已超阈值 31k 为什么没压缩」，走了一整轮弯路。
 * 故补 `historyTokens`（与 `threshold` **同源同刻**：发送前 `measureContextTokens` 的账）。
 * 读法：与 `threshold` 比的是 `historyTokens`；`tokens` 是「provider 这一请求实际算了我多少」。
 */
export const ContextReportSchema = BaseEventSchema.extend({
  type: z.literal('context/report'),
  /** 本次请求实测 prompt token（此刻水位，**不是**累加）。**整请求**口径：含静态 system 与工具定义。 */
  tokens: z.number().int().nonnegative(),
  /**
   * 同一时刻的**历史**口径 token（与 `threshold` 同源：压缩账 `measureContextTokens` 的结果，
   * 不含静态 system 与工具定义）。**要判「离压缩还有多远」看这个，不是 `tokens`。**
   * 来源分级（估算 / provider 锚点）沿用压缩那一套；未配压缩预算 ⇒ 缺省不带（那时也没有阈值可比）。
   */
  historyTokens: z.number().int().nonnegative().optional(),
  /** 生效的上下文窗口（与压缩阈值同源）。未配预算 ⇒ 缺省不带（不猜）。 */
  window: z.number().int().positive().optional(),
  /** 压缩触发阈值（**历史口径**：与 `historyTokens` 比，不与 `tokens` 比）。未配预算 ⇒ 缺省不带。 */
  threshold: z.number().int().nonnegative().optional(),
  /** 本次请求**之前**这一轮压了几次（>0 ⇒ 宿主知道历史刚被重写过，水位不能与上一行直接比）。 */
  compactions: z.number().int().positive().optional(),
})
