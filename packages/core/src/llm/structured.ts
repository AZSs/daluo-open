/**
 * **结构化输出**（R12；spec/llm-structured.md）：给模型一个 schema，拿回合法 JSON。
 *
 * 清单原话：verifier 复核 / 修复评分 / 报告字段抽取 / 分类，**全是**这件事。此前这段活被抄了两遍
 * （`agent/guardian.ts` 与 `agent/auto-memory.ts` 各有一行**一字不差**的剥围栏 + `JSON.parse`），
 * 而 guardian 那处还落了个安全闸上的 fail-open（见下）。
 *
 * 三件事分三层，各自的失败策略不同：
 * ①`stripJsonFence` / `parseStructured` 是**纯函数**，不抛——要不要吞掉由调用方定
 *   （auto-memory 有意吞掉，guardian 要 fail-closed）；
 * ②`completeStructured` 是**调用编排**：调用 → 校验 → 失败时把校验错误回喂给模型重试；
 * ③失败抛 `LlmStructuredError`（带原文与 issues）——**不回 undefined**：
 *   消费者必须知道"这次没拿到合法结果"，回 undefined 会让它们拿默认值继续跑，
 *   而那正是 guardian 那个 fail-open 的成因。
 */
import type { z } from 'zod'

import type { ChatMessage, LlmClient, LlmResponse } from './client.ts'

/**
 * 剥 markdown 围栏：```json / ``` 包裹的 JSON 是模型最常见的输出形态。
 *
 * **仓里唯一实现**（此前 guardian 与 auto-memory 各写了一遍同样的两行）。用 `replace` 而不是
 * "配对检查"：模型经常只写开围栏不写闭围栏，而**多剥一次**的代价（少两个反引号）远小于
 * "因为不配对称就原样留着"（那会让 JSON.parse 直接失败）。
 */
export function stripJsonFence(text: string): string {
  return text
    .replace(/```json/gi, '')
    .replace(/```/g, '')
    .trim()
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; 原因: string; 原文: string }

/** zod 的 issue 折成一行（带字段路径——排障时"哪个字段不对"比"校验失败"有用得多）。 */
function describeIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues.map((i) => `${i.path.length > 0 ? i.path.join('.') : '(根)'}: ${i.message}`).join('；')
}

/** 原因串里回吐的原文上限：**要能直接进日志**，不该把几千字的模型输出整段带进去。 */
const SNIPPET_MAX = 200

function snippet(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= SNIPPET_MAX ? one : `${one.slice(0, SNIPPET_MAX)}…`
}

/**
 * 解析 + 校验。**不抛**（跑在请求路径上的东西抛异常会把"模型没说人话"变成 500）：
 * 失败回 `{ ok: false, 原因, 原文 }`，原因里带字段路径，原文截断到 `SNIPPET_MAX`。
 */
export function parseStructured<T>(text: string, schema: z.ZodType<T>): ParseResult<T> {
  const json = stripJsonFence(text)
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return { ok: false, 原因: '不是合法 JSON', 原文: snippet(text) }
  }
  const 验 = schema.safeParse(raw)
  if (!验.success) return { ok: false, 原因: `schema 不符（${describeIssues(验.error.issues)}）`, 原文: snippet(text) }
  return { ok: true, value: 验.data }
}

/** 结构化输出失败（**不回 undefined**：消费者必须知道这次没拿到合法结果）。 */
export class LlmStructuredError extends Error {
  readonly 原文: string
  readonly 原因: string
  readonly 调用次数: number
  constructor(原因: string, 原文: string, 调用次数: number) {
    super(`结构化输出失败（试了 ${调用次数} 次）：${原因}｜原文：${原文}`)
    this.name = 'LlmStructuredError'
    this.原因 = 原因
    this.原文 = 原文
    this.调用次数 = 调用次数
  }
}

export interface CompleteStructuredOptions<T> {
  schema: z.ZodType<T>
  /** 缺省 model（与 `complete` 同语义）。 */
  model?: string
  signal?: AbortSignal
  /** 失败后**额外**重试几次；缺省 1（共 2 次调用）。`0` = 不重试。 */
  retries?: number
}

/**
 * 调用 + 校验 + **把校验错误回喂**重试。
 *
 * 重试为什么带纠正消息：只重发同一个请求等于赌随机性；把"上次哪里不合法 + 上次的原文"喂回去，
 * 模型才有机会改（这是 `spec/llm-structured.md` 决策 1 的落点，也是本函数唯一写进对话的东西）。
 */
export async function completeStructured<T>(
  llm: LlmClient,
  messages: readonly ChatMessage[],
  opts: CompleteStructuredOptions<T>,
): Promise<{ value: T; response: LlmResponse }> {
  const 总次数 = 1 + Math.max(0, opts.retries ?? 1)
  let 上次原因 = ''
  let 上次原文 = ''
  let 上次全文 = ''
  for (let i = 0; i < 总次数; i += 1) {
    const 本轮: ChatMessage[] =
      i === 0
        ? [...messages]
        : [
            ...messages,
            // 回喂的是**它上一轮说的原文**（不截断——截了它就看不到自己错在哪），
            // 截断过的只用于错误信息与日志
            { role: 'assistant', content: 上次全文 },
            {
              role: 'user',
              content: `上一次的输出不合法：${上次原因}。请只输出符合要求的 JSON，不要任何解释或代码块围栏。`,
            },
          ]
    const response = await llm.complete(本轮, {
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    })
    const 解 = parseStructured(response.content, opts.schema)
    if (解.ok) return { value: 解.value, response }
    上次原因 = 解.原因
    上次原文 = 解.原文
    上次全文 = response.content
  }
  throw new LlmStructuredError(上次原因, 上次原文, 总次数)
}
