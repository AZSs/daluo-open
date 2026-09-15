import { describe, expect, it } from 'vitest'

import { estimateMessagesTokens, estimateTokens, contextThresholdTokens, SESSION_COMPACT_BUDGET, DEFAULT_CONTEXT_WINDOW_TOKENS, sessionCompactBudget } from '../../src/session/context-budget.ts'
import { buildSummaryMessages, extractSummary, historyToText } from '../../src/session/compact-prompt.ts'
import { compactSession, ruleSummary } from '../../src/session/compaction.ts'
import { EventLog } from '../../src/session/event-log.ts'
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

describe('compact-prompt 摘要模板', () => {
  const rows = [
    { role: 'user', content: '帮我实现排序' },
    { role: 'assistant', content: [{ type: 'text', text: '已实现' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'bash', input: { command: 'sort' } }] },
  ]

  it('buildSummaryMessages：system 禁工具 + 9 段要素 + 全量用户消息要求', () => {
    const msgs = buildSummaryMessages(historyToText(rows))
    const sys = msgs[0]!.content as string
    expect(sys).toContain('禁止调用任何工具')
    expect(sys).toContain('Primary Request')
    expect(sys).toContain('All User Messages')
    expect(sys).toContain('Current Work')
    const user = msgs[1]!.content as string
    expect(user).toContain('帮我实现排序')
  })

  it('historyToText：user/assistant text + tool-call 标注；超长截断', () => {
    const text = historyToText(rows)
    expect(text).toContain('user: 帮我实现排序')
    expect(text).toContain('assistant: 已实现')
    expect(text).toContain('tool-call bash c1')
    const huge = historyToText([{ role: 'user', content: 'x'.repeat(2000) }], 500)
    expect(huge).toContain('已截断')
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
    await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '实现快速排序' })

    await compactSession(log, { keepMessages: 0, summarize: async () => 'LLM摘要：实现了快排' })
    const s1 = log.snapshot().find((e) => e.type === 'compaction/summary')
    expect(s1 && s1.type === 'compaction/summary' ? s1.summary : '').toBe('LLM摘要：实现了快排')

    await log.append({ sessionId: 's1', seq: log.snapshot().length + 1, ts: '2026-09-07T00:00:00.000Z', type: 'message/user', content: '再问' })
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
})
