import { describe, expect, it } from 'vitest'

import { estimateMessagesTokens, estimateTokens, contextThresholdTokens, SESSION_COMPACT_BUDGET, DEFAULT_CONTEXT_WINDOW_TOKENS, sessionCompactBudget, measureContextTokens, contextAnchorTokens } from '../../src/session/context-budget.ts'
import { SUMMARY_INSTRUCTION, extractSummary } from '../../src/session/compact-prompt.ts'
import { compactSession, ruleSummary } from '../../src/session/compaction.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { ChatMessage } from '../../src/llm/client.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

describe('context-budget 估算与阈值', () => {
  it('estimateTokens：4 字符/token（向上取整）', () => {
    expect(estimateTokens(0)).toBe(0)
    expect(estimateTokens(4)).toBe(1)
    expect(estimateTokens(5)).toBe(2)
    expect(estimateTokens(400)).toBe(100)
  })

  it('estimateMessagesTokens 累计消息字符（tool_calls arguments 计入）', () => {
    const msgs = [
      { role: 'system' as const, content: 'x'.repeat(40) },
      { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name: 'bash', arguments: JSON.stringify({ command: 'ls' }) } }] },
    ]
    const sum = 40 + JSON.stringify({ command: 'ls' }).length
    expect(estimateMessagesTokens(msgs)).toBe(estimateTokens(sum))
  })

  it('contextThresholdTokens：window − reserve − buffer（≥0）', () => {
    expect(contextThresholdTokens({ contextWindowTokens: 100_000, reserveOutputTokens: 20_000, bufferTokens: 13_000 })).toBe(67_000)
    expect(contextThresholdTokens({ contextWindowTokens: 100, reserveOutputTokens: 100, bufferTokens: 100 })).toBe(0)
    expect(contextThresholdTokens({})).toBe(contextThresholdTokens({ contextWindowTokens: 128_000 }))
  })
})

/**
 * token 预算的**来源分级**（G1-26 / G§3#19-20，对齐 opencode `session/overflow.ts:9-33`
 * 「只信 provider 回的 tokens」）：provider 实测 usage > 字符估算。
 *
 * 缺口原本是什么：判据只看 `chars/4`（或 tokenEstimator 的全局比值），**已经拿到的实测值不再被使用**——
 * 长会话里上下文前一截早就是实测的，却每轮都按估算重算一遍（中文估算偏低 ⇒ 压缩触发偏晚撞 400）。
 */
describe('measureContextTokens（来源分级：实测锚点 > 估算）', () => {
  const sys: ChatMessage = { role: 'system', content: 's'.repeat(40) }
  const user = (text: string): ChatMessage => ({ role: 'user', content: text })
  /** 简单 est：4 字符/token。 */
  const est = (chars: number): number => Math.ceil(chars / 4)

  it('无锚点 → 纯估算；`tokens` 是历史、`promptTokens` 是整请求（P1-d）', () => {
    const messages = [sys, user('x'.repeat(400))]
    const acc = measureContextTokens({ messages, overheadChars: 40, estimateChars: est })
    // 历史 400 字符 = 100 token；静态开销 40 字符 = 10 token ⇒ 整请求 110
    expect(acc).toEqual({ tokens: 100, overheadTokens: 10, promptTokens: 110, source: 'estimate' })
  })

  it('★ 阈值口径（P1-d）：静态 system + 工具定义算进 `promptTokens`（历史那半仍是 `tokens`）', () => {
    const messages = [sys, user('x'.repeat(400))]
    const 无开销 = measureContextTokens({ messages, overheadChars: 0, estimateChars: est })
    const 大工具面 = measureContextTokens({ messages, overheadChars: 120_000, estimateChars: est })
    expect(大工具面.tokens, '历史口径不随静态开销变').toBe(无开销.tokens)
    expect(大工具面.promptTokens).toBe(无开销.promptTokens + 30_000)
    expect(大工具面.overheadTokens).toBe(30_000)
  })

  it('★ 有锚点 → 实测锚点 + 只估**锚点之后**的增量（锚点那条 assistant 自己也算增量）', () => {
    const messages = [sys, user('x'.repeat(400)), { role: 'assistant' as const, content: 'a'.repeat(80) }, user('y'.repeat(120))]
    const acc = measureContextTokens({
      messages,
      lastPromptTokens: 50_000,
      overheadChars: 40, // system 的 40 字符 ⇒ 10 token（promptTokens 含它，阈值只判历史）
      estimateChars: est,
    })
    // 50_000 − 10（system 开销）+ (80+120)/4（锚点后的增量）
    expect(acc.tokens).toBe(50_000 - 10 + 50)
    expect(acc.source).toBe('provider-anchored')
    expect(acc.anchor).toEqual({ promptTokens: 50_000, overheadTokens: 10, deltaTokens: 50 })
    // 锚点分支同样给出整请求口径：历史 + 静态开销（= 实测锚点 + 锚点后增量）
    expect(acc.promptTokens).toBe(50_000 + 50)
  })

  it('锚点比开销还小（不可能的数）→ 不信它，回落估算（宁可晚压，不可因为坏账不压）', () => {
    const messages = [sys, user('x'.repeat(400))]
    const acc = measureContextTokens({ messages, lastPromptTokens: 5, overheadChars: 40, estimateChars: est })
    expect(acc).toEqual({ tokens: 100, overheadTokens: 10, promptTokens: 110, source: 'estimate' })
  })

  it('历史里没有 assistant（锚点找不到归属）→ 回落估算', () => {
    const messages = [sys, user('x'.repeat(400))]
    const acc = measureContextTokens({ messages, lastPromptTokens: 50_000, overheadChars: 40, estimateChars: est })
    expect(acc.source).toBe('estimate')
  })

  it('锚点即最后一条（其后无增量）→ 实测值直接可用', () => {
    const messages = [sys, user('x'.repeat(400)), { role: 'assistant' as const, content: 'a'.repeat(8) }]
    const acc = measureContextTokens({ messages, lastPromptTokens: 9_000, overheadChars: 40, estimateChars: est })
    expect(acc.tokens).toBe(9_000 - 10 + 2)
  })
})

describe('compact-prompt 摘要指令', () => {
  it('★ 禁工具 + 9 段要素 + 只输出正文（它现在是**尾部一条指令**，不再是另拼的 prompt）', () => {
    // 形状变了（见 compact-prompt.ts 头注：复用暖前缀），要素与约束一个都不许少——
    // 它们决定摘要质量，而摘要决定压缩后模型还看得见什么。
    expect(SUMMARY_INSTRUCTION).toContain('不要调用任何工具')
    expect(SUMMARY_INSTRUCTION).toContain('只输出摘要正文')
    for (const 要素 of ['Primary Request', 'Key Technical Concepts', 'Files and Code Sections',
      'Errors and Fixes', 'Problem Solving', 'All User Messages', 'Pending Tasks', 'Current Work', 'Optional Next Step']) {
      expect(SUMMARY_INSTRUCTION, `缺要素：${要素}`).toContain(要素)
    }
    expect(SUMMARY_INSTRUCTION, '要防编造').toContain('不要编造')
  })

  it('extractSummary：剥 analysis 草稿只留正文', () => {
    expect(extractSummary('<analysis>草稿</analysis>最终摘要')).toBe('最终摘要')
    expect(extractSummary('直接正文')).toBe('直接正文')
  })
})

describe('compactSession summarize 回调', () => {
  const dirs: string[] = []
  async function tempLogFile(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cpsum-'))
    dirs.push(dir)
    return join(dir, 's.jsonl')
  }
  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
    dirs.length = 0
  })

  it('summarize 回调 → 摘要用其产出；回调抛错 → 回落 ruleSummary（摘要不成为故障点）', async () => {
    const logFile = await tempLogFile()
    const log = await EventLog.create(logFile)
    await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' })
    // 种够长的历史（G1-32 reclaim 闸：候选必须证明回收 > 重建成本，小历史折叠了不省会被拦）
    let seq = 2
    for (let i = 0; i < 12; i += 1) {
      await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `第${i}轮：${'q'.repeat(800)}` })
      seq += 1
      await log.append({
        sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/assistant',
        content: [{ type: 'text', text: `答${i}：${'p'.repeat(800)}` }],
      })
      seq += 1
    }
    await log.append({ sessionId: 's1', seq, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '实现快速排序' })

    await compactSession(log, { keepMessages: 0, summarize: async () => 'LLM摘要：实现了快排' })
    const s1 = log.snapshot().find((e) => e.type === 'compaction/summary')
    expect(s1 && s1.type === 'compaction/summary' ? s1.summary : '').toBe('LLM摘要：实现了快排')

    await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: `再问：${'r'.repeat(20_000)}` })
    const beforeRule = ruleSummary(log.state.messages) // compact 前 fold 态 → compactSession 应回落的值
    await compactSession(log, { keepMessages: 0, summarize: async () => { throw new Error('llm down') } })
    const s2 = log.snapshot().filter((e) => e.type === 'compaction/summary').at(-1)
    const sum2 = s2 && s2.type === 'compaction/summary' ? s2.summary : ''
    expect(sum2).toBe(beforeRule) // 回落规则摘要（compact 前 fold 态推的规则值）
  })
})

describe('压缩预算：窗口由**客户声明的 provider 值**决定（2026-09-15 用户裁定）', () => {
  it('★ 回归：45k tokens 的历史在旧默认（64k 窗口 → 31k 阈值）下必压、在未声明兜底（128k）下不压', () => {
    // 事故现场：daluo 自审跑（200 轮 / 22 分钟 / 0 次写文件）里 compaction/summary 触发 215 次，
    // 91% 的 read_file 是重复读（check-docs-site.ts 被读 27 次）。根因是旧默认窗口太小：
    //   64k − 预留 20k − buffer 13k = 31k 阈值，而任务工作集（任务书 + 源码）一开始就超过它。
    const oldThreshold = contextThresholdTokens({ contextWindowTokens: 64_000 })
    const newThreshold = contextThresholdTokens(sessionCompactBudget(undefined))
    expect(oldThreshold).toBe(31_000)
    expect(oldThreshold).toBeLessThan(45_000) // 旧：45k 超阈值 → 每轮压缩 → 读进来下一轮就丢
    expect(newThreshold).toBeGreaterThan(45_000) // 新兜底：不触发，工作集能攒住
  })

  it('★ 客户声明的窗口优先于兜底（provider 属性，不替客户猜）', () => {
    // 声明了 1M：阈值随之抬到 967k
    expect(sessionCompactBudget(1_000_000).contextWindowTokens).toBe(1_000_000)
    expect(contextThresholdTokens(sessionCompactBudget(1_000_000))).toBe(967_000)
    // 未声明：回落到仓库既有保守默认（不是新拍的数）
    expect(sessionCompactBudget(undefined).contextWindowTokens).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS)
    expect(SESSION_COMPACT_BUDGET.contextWindowTokens).toBe(DEFAULT_CONTEXT_WINDOW_TOKENS)
    expect(DEFAULT_CONTEXT_WINDOW_TOKENS).toBe(128_000)
  })

  it('保留条数：缺省 40（不是旧值 8）；DALUO_SESSION_KEEP_MESSAGES 可覆盖', () => {
    // 8 条时模型连任务书都保不住（事故里任务书被重读 21–25 次）
    expect(SESSION_COMPACT_BUDGET.keepMessages).toBe(40)
    expect(sessionCompactBudget(undefined).keepMessages).toBe(40)
    expect(sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_MESSAGES: '80' }).keepMessages).toBe(80)
  })

  it('★ 保留条数非法 fail loud（不静默取默认）', () => {
    expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_MESSAGES: '2' })).toThrow(/DALUO_SESSION_KEEP_MESSAGES/)
    expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_MESSAGES: 'abc' })).toThrow(/DALUO_SESSION_KEEP_MESSAGES/)
  })

  it('★ G1-53 保留窗口的 token 上限：缺省 20000；可覆盖；非法 fail loud（下限 1000）', () => {
    expect(SESSION_COMPACT_BUDGET.keepTokens).toBe(20_000)
    expect(sessionCompactBudget(undefined).keepTokens).toBe(20_000)
    expect(sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_TOKENS: '5000' }).keepTokens).toBe(5_000)
    // 写错了**不许静默取默认**（与「保留条数」同口径）；下限 1000：比这小不是压缩、是丢任务
    expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_TOKENS: 'abc' })).toThrow(/DALUO_SESSION_KEEP_TOKENS/)
    expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_TOKENS: '999' })).toThrow(/DALUO_SESSION_KEEP_TOKENS/)
  })

  /**
   * 刀28（`G1-15` 的产品入口）+ `P0-3` 改判：自动压缩的摘要来源。
   *
   * **2026-11-19 起缺省是 LLM 语义摘要**（若存对比吸收 `P0-3`）：规则摘要只是 800 字截断，压缩后
   * 模型读不懂被压掉了什么；而那次调用的账已经落 `compaction/summary.usage`（不再是「看不见的调用」）。
   * `=0`（或设置 `compaction.llmSummary: off`）退回规则摘要；失败/空仍回落 `rule-degraded` 并出声。
   * 这条判据钉住「缺省 + 退出开关 + 非法值」三件事。
   */
  it('★ 自动压缩摘要来源：**缺省 LLM 摘要**；`=0` 退回规则；非法 fail loud', () => {
    expect(sessionCompactBudget(undefined).enableLlmSummary).toBe(true)
    expect(sessionCompactBudget(undefined, { DALUO_SESSION_LLM_SUMMARY: '1' }).enableLlmSummary).toBe(true)
    // `'0'` = 退回规则摘要（逐轮压缩想省那次调用时用）
    expect(sessionCompactBudget(undefined, { DALUO_SESSION_LLM_SUMMARY: '0' }).enableLlmSummary).toBe(false)
    // 只认 1/0：`'true'` / `'yes'` 这类看似合理的写法一律 fail loud（静默按「开」跑最坏——用户以为关了）
    for (const 坏 of ['true', 'yes', 'on', '2']) {
      expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_LLM_SUMMARY: 坏 })).toThrow(/DALUO_SESSION_LLM_SUMMARY/)
    }
  })
})

/**
 * 阈值公式那两笔扣减的**产品入口**（`P1-29` 的「阈值可配」那半，2026-10-21）。
 *
 * 缺陷对象：`ContextBudget` 一直有 `reserveOutputTokens` / `bufferTokens`，`contextThresholdTokens`
 * 也一直读它们，但 `sessionCompactBudget`（五个产品入口的**唯一**来源）**不返回**这两个字段
 * ⇒ 产品侧永远只算得出 `window − 20k − 13k`。窗口 ≤ 33k 时那个值被 `max(…, 0)` 夹成 **0**
 * ⇒ `account.tokens > threshold` 恒真 ⇒ 每轮都尝试压缩。
 *
 * 判据分三层：**伤害真实存在**（纯函数算得出 0）→ **产品入口现在拒绝这个组合**（fail loud，
 * 不静默跑一个每轮压缩的会话）→ **调小两笔就救得回来且阈值 > 0**。第三层才是「可配」的意义：
 * 改动前 32k 窗口**没有任何路**能让阈值离开 0。
 */
describe('压缩阈值的两笔扣减可配（P1-29）', () => {
  it('★ 缺省不变：128k 窗口的阈值仍是 95k（本次改动不挪缺省）', () => {
    const b = sessionCompactBudget(undefined)
    expect(b.reserveOutputTokens).toBe(20_000)
    expect(b.bufferTokens).toBe(13_000)
    // 手算的独立期望值：128000 − 20000 − 13000（不从被测函数反推）
    expect(contextThresholdTokens(b)).toBe(95_000)
  })

  it('★ 小窗口：伤害真实、组合被拒、调小两笔能救回（三层）', () => {
    // ① 伤害本身用纯函数算（绕开产品入口的防呆）：缺省扣减下 32k 窗口的阈值就是 0
    expect(contextThresholdTokens({ contextWindowTokens: 32_000 })).toBe(0)
    // ② 产品入口现在**拒绝**它 —— 静默跑一个每轮压缩的会话比开不起来更糟
    expect(() => sessionCompactBudget(32_000)).toThrow(/装不下/)
    // ③ 调小两笔就装得下，且阈值 > 0（手算：32000 − 4000 − 2000）
    const 救 = sessionCompactBudget(32_000, {
      DALUO_SESSION_RESERVE_OUTPUT_TOKENS: '4000',
      DALUO_SESSION_COMPACT_BUFFER_TOKENS: '2000',
    })
    expect(contextThresholdTokens(救)).toBe(26_000)
  })

  it('★ 非法值 fail loud（不静默取默认）', () => {
    // 输出预留的下限 1000：0 等于不给模型留输出空间
    for (const 坏 of ['999', '0', 'abc', '-5000', '1.5']) {
      expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_RESERVE_OUTPUT_TOKENS: 坏 }))
        .toThrow(/DALUO_SESSION_RESERVE_OUTPUT_TOKENS/)
    }
    // buffer 的下限是 0（贴着窗口边压是合法取舍，见 `bufferFromEnv` 的注释）
    expect(sessionCompactBudget(undefined, { DALUO_SESSION_COMPACT_BUFFER_TOKENS: '0' }).bufferTokens).toBe(0)
    for (const 坏 of ['-1', 'abc', '1.5']) {
      expect(() => sessionCompactBudget(undefined, { DALUO_SESSION_COMPACT_BUFFER_TOKENS: 坏 }))
        .toThrow(/DALUO_SESSION_COMPACT_BUFFER_TOKENS/)
    }
  })
})

/**
 * 实测锚点的**有效期**（G1-26 / 自审修正）：锚点只认「最后一次压缩之后」的 usage。
 *
 * 为什么要独立判据：原先这条规则内联在 request-step 的压缩循环里、靠手工作废，
 * 而「压缩后只压一次」这个现象也能由 reclaim 闸的 break 产生 ⇒ 那条 E2E 判据对它不敏感
 * （变异复核实测：删掉手工作废那行也不变红）。规则下沉成纯函数后，删掉边界检查它直接红。
 */
describe('contextAnchorTokens（锚点有效期）', () => {
  const 事件 = (seq: number, e: Record<string, unknown>): SessionEvent =>
    ({ sessionId: 's1', seq, ts: '2026-09-13T00:00:00.000Z', ...e }) as SessionEvent
  const 带usage = (seq: number, promptTokens: number): SessionEvent =>
    事件(seq, { type: 'message/assistant', content: [{ type: 'text', text: 'a' }], usage: { promptTokens, completionTokens: 1 } })

  it('没有 usage ⇒ 没锚点；有 ⇒ 取**最后一条**', async () => {
    expect(contextAnchorTokens([事件(1, { type: 'session/created' })])).toBeUndefined()
    expect(contextAnchorTokens([事件(1, { type: 'session/created' }), 带usage(2, 100), 带usage(3, 200)])).toBe(200)
  })

  it('★ 压缩之后没有新 usage ⇒ 锚点作废（老锚点量的是压缩前那份提示）', () => {
    const seq = [事件(1, { type: 'session/created' }), 带usage(2, 120_000), 事件(3, { type: 'compaction/summary', summary: 's', keepMessages: 1, shadowedToolCallIds: [] })]
    expect(contextAnchorTokens(seq), '压缩前的 120k 不许再拿来判').toBeUndefined()
  })

  it('★ 压缩之后又有新 usage ⇒ 用新的那个（不是压缩前那个）', () => {
    const seq = [
      事件(1, { type: 'session/created' }),
      带usage(2, 120_000),
      事件(3, { type: 'compaction/summary', summary: 's', keepMessages: 1, shadowedToolCallIds: [] }),
      带usage(4, 9_000),
    ]
    expect(contextAnchorTokens(seq)).toBe(9_000)
  })
})

/**
 * 压缩旋钮的**设置面**（`P1-29` 第二批，2026-10-21）——此前五个旋钮只有 env。
 *
 * 为什么是设置面而不是又一组 env：压缩是**项目级**意图（这个大仓要留 40 条，那个小脚本要留 8 条），
 * 而 env 是进程级的。优先级定成 **设置 > env > 产品缺省**，理由是「我明明在设置里设了」是
 * 最难查的那类现场；非法值两边**都** fail loud（一套语义两套容错，等于让人猜）。
 */
describe('压缩旋钮的设置面（设置 > env > 缺省）', () => {
  it('★ 五个旋钮都认设置（含此前只有 env 能给的摘要来源）', () => {
    const b = sessionCompactBudget(1_000_000, {}, {
      'compaction.keepMessages': 12,
      'compaction.keepTokens': 5_000,
      'compaction.reserveOutputTokens': 8_000,
      'compaction.bufferTokens': 0,
      'compaction.llmSummary': 'on',
    })
    expect(b.keepMessages).toBe(12)
    expect(b.keepTokens).toBe(5_000)
    expect(b.reserveOutputTokens).toBe(8_000)
    // buffer 置 0 是合法取舍（贴着窗口边压），不是「没设」
    expect(b.bufferTokens).toBe(0)
    expect(b.enableLlmSummary).toBe(true)
    // 阈值跟着生效值走：1M − 8k − 0
    expect(contextThresholdTokens(b)).toBe(992_000)
  })

  it('★ 设置与 env 同时给 ⇒ 设置赢（旧 env 不许悄悄盖掉用户写在设置里的值）', () => {
    const b = sessionCompactBudget(undefined, {
      DALUO_SESSION_KEEP_MESSAGES: '8',
      DALUO_SESSION_LLM_SUMMARY: '0',
    }, {
      'compaction.keepMessages': 12,
      'compaction.llmSummary': 'on',
    })
    expect(b.keepMessages, 'env 说 8、设置说 12 ⇒ 12').toBe(12)
    expect(b.enableLlmSummary).toBe(true)
    // 反向：设置**没写的**那些仍然听 env（不是「设了一项就整份覆盖」）
    const c = sessionCompactBudget(undefined, { DALUO_SESSION_KEEP_TOKENS: '6000' }, { 'compaction.keepMessages': 12 })
    expect(c.keepTokens).toBe(6_000)
    expect(c.keepMessages).toBe(12)
  })

  it('★ 设置里没这几项 ⇒ 与只给 env 逐字等价（零回归）', () => {
    const env = { DALUO_SESSION_KEEP_MESSAGES: '9', DALUO_SESSION_KEEP_TOKENS: '6000' }
    expect(sessionCompactBudget(undefined, env, {})).toEqual(sessionCompactBudget(undefined, env))
    // 设置里有**别的**键（同一份 values 传进来）同样不影响
    expect(sessionCompactBudget(undefined, env, { 'ui.theme': 'dark', 'compaction.nope': 1 }))
      .toEqual(sessionCompactBudget(undefined, env))
  })

  it('★ 设置里的坏值 fail loud 且点名**设置键**（不静默回缺省）', () => {
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.keepMessages': 2 })).toThrow(/compaction\.keepMessages/)
    // 字符串 `'12'` 也算坏值：JSON 里写引号是手滑，静默转数字会让「改错了却看起来生效」
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.keepMessages': '12' })).toThrow(/compaction\.keepMessages/)
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.keepTokens': 999 })).toThrow(/compaction\.keepTokens/)
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.reserveOutputTokens': 999 })).toThrow(/compaction\.reserveOutputTokens/)
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.bufferTokens': -1 })).toThrow(/compaction\.bufferTokens/)
    expect(() => sessionCompactBudget(undefined, {}, { 'compaction.llmSummary': 'yes' })).toThrow(/compaction\.llmSummary/)
  })

  it('★ 组合检查走**生效值**：设置把预算撑爆窗口时仍然 fail loud', () => {
    // 缺省的 20k + 13k 在 40k 窗口下装得下；设置把输出预留抬到 30k 之后就装不下了
    expect(sessionCompactBudget(40_000).reserveOutputTokens).toBe(20_000)
    expect(() =>
      sessionCompactBudget(40_000, {}, { 'compaction.reserveOutputTokens': 30_000 }),
    ).toThrow(/装不下/)
  })
})
