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

/**
 * **候选档位**（`P1-53`）：拿到「那段合法 JSON 在哪」，按**角色的风险面**选，不是全局放宽。
 *
 * - `仅整段`（**缺省**）：只剥围栏标记，整段必须是合法 JSON。安全闸（guardian）用它——
 *   理由不是保守，而是有具体 fail-open 路径：guardian 的 prompt **自带格式示例**
 *   （`{"outcome":"approve"|"deny"|"review"}`），模型若把示例复述一遍再给结论，
 *   任何「从散文里抠第一段 JSON」的策略都会抠到示例里的 `approve` ⇒ 静默放行。
 *   所以「从散文猜 JSON」不进基座缺省档：它不是能力，是把「模型没说人话」变成静默成功。
 * - `含围栏`：再加**第一个围栏块的正文**——「```json {…}``` 后面补一句解释」时，
 *   只删围栏标记会把解释黏在 JSON 尾巴上（整段 `JSON.parse` 就废了）。非安全闸的消费者
 *   （council 席位产出）显式传它：那边失败成本是「席位贡献作废」，不是放行危险命令。
 *
 * **为什么不做「全文最外层 JSON」那一档**（`P1-53` 取证后不做）：它在缺省档下就有上面那条
 * fail-open 路径，而把它做成 opt-in 又只有「模型把 JSON 埋在句子里」这一个受益形态——
 * 真实语料里没见到（本仓 guardian/council/auto-memory 三处失败样例全都带围栏）。
 * 重估条件：出现「围栏都不用、正文里写 JSON」的真实失败样例，且该角色不在安全面上。
 */
export type 候选档位 = '仅整段' | '含围栏'

/**
 * 候选文本列表（去重保序：先贴原意的整段，再按档位退让），`parseStructured` 依次试。
 *
 * **纯函数、不抛**：要不要吞掉由调用方定（guardian fail-closed、auto-memory 有意吞）。
 */
export function jsonCandidates(text: string, 档位: 候选档位 = '仅整段'): string[] {
  const 出: string[] = []
  const 加 = (s: string): void => {
    const t = s.trim()
    if (t !== '' && !出.includes(t)) 出.push(t)
  }
  加(stripJsonFence(text))
  if (档位 === '含围栏') {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
    if (fenced?.[1] !== undefined) 加(fenced[1])
  }
  return 出
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; 原因: string; 原文: string }

/**
 * **每角色契约登记**（`P1-53`）：谁在让模型输出结构化东西、契约定义在哪、放宽到哪一档、失败了怎么办。
 *
 * 为什么要有这张表：这三处此前是**各写各的**——guardian 与 auto-memory 各抄一遍剥围栏
 * （后来合并了），council 又自己手抄了一遍「剥围栏 + 试候选」，而两份的鲁棒性**不一样**
 * （「```json {…}``` + 后置解释」这个输入，council 那份解得出、共用实现解不出）。
 * 没有登记表时，加一个新角色既不会有人发现「你漏了失败策略」，也没法回答
 * 「我们到底有几处结构化输出、各自放宽到什么程度」——这恰好是安全面最需要能回答的问题。
 *
 * 闸（`scripts/check-structured-contracts.ts`，守护测试 `packages/core/test/scripts/structured-contracts-gate.test.ts`）核对三件事：
 * ①每一行的 `契约` 符号真在 `文件` 里（登记表自己不许漂）；
 * ②`文件` 里确实调了 `parseStructured`/`completeStructured`（不许「登记了但没用」）；
 * ③扫描面里除本文件外**没有第二份剥围栏实现**（不许第五次手抄）。
 *
 * `文件` 列是**仓库根相对路径**（如 `packages/memory/src/auto-memory.ts`）——扫描面是
 * core + 能力包的并集（2026-11-05 第 5 刀 memory 搬出后跨包），裸文件名会撞，带前缀才唯一。
 *
 * 加一盏新的结构化输出：**先往这里加一行，再写代码**；新包出现结构化调用点时，
 * 同步扩 `check-structured-contracts.ts` 的 `扫描目录们`。
 */
export const 结构化角色登记: readonly {
  角色: string
  文件: string
  契约: string
  候选: 候选档位
  失败策略: string
}[] = [
  {
    角色: 'guardian（工具调用审查）',
    文件: 'packages/core/src/agent/guardian.ts',
    契约: 'GUARDIAN_VERDICT',
    候选: '仅整段',
    失败策略: 'fail-closed → review（交给人看，绝不静默放行）',
  },
  {
    角色: 'auto-memory（记忆提取）',
    文件: 'packages/memory/src/auto-memory.ts',
    契约: 'MEMORY_ITEM',
    候选: '仅整段',
    失败策略: '丢掉这次提取（不写假记忆）；单项坏字段 `.catch` 兜底，不整条否掉',
  },
  {
    角色: 'council 席位产出',
    文件: 'packages/core/src/agent/council/tools.ts',
    契约: 'SeatContributionSchema',
    候选: '含围栏',
    失败策略: '单席重试一次；仍失败记「产出不可解析」并列进裁决面',
  },
  {
    角色: 'council r2 复议表态',
    文件: 'packages/core/src/agent/council/tools.ts',
    契约: 'RebuttalsSchema',
    候选: '含围栏',
    失败策略: '按「无表态」处理（该冲突退回 r1 裁定）',
  },
]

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
 *
 * **候选档位**（`P1-53`）：按 `opts.候选` 生成候选依次试，第一个通过 schema 的胜出。
 * 缺省 `仅整段` —— 与改动前逐字等价（安全闸不开宽档，理由见 `候选档位` 的注释）。
 *
 * **报哪条原因**：不是机械地取第一或最后，而是**取信息量最大的那条**——
 * 「schema 不符（outcome: …）」说明 JSON 找到了、形状不对（可修），
 * 「不是合法 JSON」只说明没找到本体（不可修，只能重问）。多候选时两者常同时出现
 * （整段黏了解释 ⇒ 不是合法 JSON；围栏块 ⇒ schema 不符），报前者才指得出改哪儿。
 */
export function parseStructured<T>(
  text: string,
  schema: z.ZodType<T>,
  opts?: { 候选?: 候选档位 },
): ParseResult<T> {
  const 候选 = jsonCandidates(text, opts?.候选 ?? '仅整段')
  if (候选.length === 0) return { ok: false, 原因: '没有可解析的 JSON（正文里找不到 {} 或 []）', 原文: snippet(text) }
  const 原因们: string[] = []
  for (const c of 候选) {
    let raw: unknown
    try {
      raw = JSON.parse(c)
    } catch {
      原因们.push('不是合法 JSON')
      continue
    }
    const 验 = schema.safeParse(raw)
    if (验.success) return { ok: true, value: 验.data }
    原因们.push(`schema 不符（${describeIssues(验.error.issues)}）`)
  }
  const 主因 = 原因们.find((r) => r.startsWith('schema 不符')) ?? 原因们[0] ?? '不是合法 JSON'
  return { ok: false, 原因: `${主因}（试了 ${候选.length} 个候选位置）`, 原文: snippet(text) }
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
      /**
       * **调用级要求**（`spec/llm-transport.md` 演进「response_format 开关」）：上面这段活本来就是
       * 「给我合法 JSON」，所以这里说「我这次要结构化」是名副其实的。
       *
       * 但**发不发由配置定**（`resolveResponseFormat`）：`off` 一律不发（用户说关就关）、
       * `structured` 才采用这个要求、`always` 全部发。调用方不该也无法绕开用户的总开关。
       */
      responseFormat: 'json_object',
    })
    const 解 = parseStructured(response.content, opts.schema)
    if (解.ok) return { value: 解.value, response }
    上次原因 = 解.原因
    上次原文 = 解.原文
    上次全文 = response.content
  }
  throw new LlmStructuredError(上次原因, 上次原文, 总次数)
}
