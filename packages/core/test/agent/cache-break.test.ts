import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import type { Tool } from '../../src/agent/tool.ts'
import {
  cacheBreakStateFor,
  commitPromptFingerprint,
  diffPromptFingerprints,
  expectedDropReason,
  fingerprintPrompt,
  measuredCacheBreak,
  resetCacheBreakBaselines,
  MAX_TRACKED_SESSIONS,
} from '../../src/agent/cache-break.ts'

/**
 * 缓存断裂归因（spec/llm-transport.md 演进「断裂归因」，G1-04）。
 *
 * 缺陷对象：本仓有命中率数字（`cache-observability.ts` 的稳态命中率、短前缀/缺账判定），
 * 但**答不出「这次为什么没命中」**——上一轮的 `TODO.md` 实测是**人工探针**，不是产品内建归因。
 * 参考实现 claudecode `services/api/promptCacheBreakDetection.ts:30-70`：逐字段存 hash（system / tools /
 * 每个工具 schema / model / betas…）与上一次 diff，并点名「哪个工具的 description 变了」
 * （它的生产数据显示 77% 的工具断裂正是「工具名没变、某个 schema 变了」）。
 */

const tool = (name: string, description: string): Tool => ({
  name,
  description,
  readOnly: true,
  parameters: { type: 'object', properties: { q: { type: 'string', description } }, required: ['q'] },
  run: async () => ({ kind: 'success', output: 'x' }),
})

/**
 * 造一个**带 usage** 的 OpenAI 兼容响应。`G1-54` 之后**触发**只认这个数（`cachedTokens`），
 * 所以判据必须真喂它 —— 旧判据「没有 usage 也报断裂」正是要被消掉的那种假阳。
 */
function chatResponse(cachedTokens: number | undefined): Response {
  return new Response(
    JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      usage: {
        prompt_tokens: 20_000,
        completion_tokens: 5,
        ...(cachedTokens === undefined ? {} : { prompt_tokens_details: { cached_tokens: cachedTokens } }),
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  )
}

/** `fingerprintPrompt` 只吃「将要发给 provider 的那一份」——判据直接喂真形状。 */
const fpOf = (input: {
  system?: string
  tools?: readonly { function: { name: string } }[]
  model?: string
  messages?: unknown[]
}): ReturnType<typeof fingerprintPrompt> =>
  fingerprintPrompt({
    system: input.system ?? 'SYS',
    tools: input.tools ?? [{ function: { name: 'bash' } }, { function: { name: 'read_file' } }],
    model: input.model ?? 'm',
    messages: input.messages ?? ['a', 'b', 'c'],
  })

/** 造一段投影：前 n 条是「老消息」，其后追加 tail。 */
const 投影 = (n: number, tail: string[] = []): unknown[] => [
  { role: 'system', content: 'SYS' },
  ...Array.from({ length: n }, (_, i) => ({ role: 'user', content: `m${i}` })),
  ...tail.map((t) => ({ role: 'user', content: t })),
]

describe('fingerprintPrompt（逐字段指纹）', () => {
  it('同一份输入 → 同一指纹（确定性）', () => {
    expect(fpOf({})).toEqual(fpOf({}))
  })

  it('★ 每个工具**单独**一个指纹：工具名没变、只是某个 description 变了 ⇒ 只有它有差异', () => {
    const 甲 = fingerprintPrompt({
      system: 'SYS',
      tools: [
        { function: { name: 'bash' }, description: '跑命令' },
        { function: { name: 'read_file' }, description: '读文件' },
      ],
      model: 'm',
      messages: 投影(2),
    })
    const 乙 = fingerprintPrompt({
      system: 'SYS',
      tools: [
        { function: { name: 'bash' }, description: '跑命令' },
        { function: { name: 'read_file' }, description: '读文件（改了这里）' },
      ],
      model: 'm',
      messages: 投影(2),
    })
    expect(乙.toolsHash).not.toBe(甲.toolsHash)
    expect(乙.toolNames).toEqual(甲.toolNames)
    expect(乙.perToolHashes['read_file']).not.toBe(甲.perToolHashes['read_file'])
    expect(乙.perToolHashes['bash'], '没动的工具指纹必须一模一样').toBe(甲.perToolHashes['bash'])
  })
})

describe('diffPromptFingerprints（断裂归因）', () => {
  it('什么都没变 + 历史只追加 ⇒ 无断裂（暖前缀仍可复用）', () => {
    const prev = fpOf({ messages: 投影(2) })
    const next = fpOf({ messages: 投影(2, ['新', '新的']) })
    expect(diffPromptFingerprints(prev, next)).toEqual({ findings: [] })
  })

  /**
   * ★ 自审 S1：**条数相同、历史头被换掉**（相邻两次请求各自都压缩，`keepMessages` 不变 ⇒ 投影恒收敛到
   * `keepMessages+1` 条）——旧规则只判「条数**减少**」，这种形态给 `findings: []`、一个字都不写：
   * 归因在最该出现的场景（连续压缩）里静默消失。
   */
  it('★ 条数相同但历史头被换掉 ⇒ 仍点名 `history-rewritten`（连续压缩的形态）', () => {
    const 旧 = [投影(1)[0]!, { role: 'assistant', content: '[前文摘要] S1' }, ...投影(2).slice(2)]
    const 新 = [投影(1)[0]!, { role: 'assistant', content: '[前文摘要] S2' }, ...投影(2).slice(2)]
    expect(旧.length, '自检：条数必须相同（否则测的不是这条）').toBe(新.length)
    const report = diffPromptFingerprints(fpOf({ messages: 旧 }), fpOf({ messages: 新 }))
    expect(report.findings).toEqual([{ field: 'history-rewritten', before: String(旧.length), after: String(新.length) }])
  })

  it('★ 条数相同、内容也真的一样 ⇒ 不算重写（只追加的对照）', () => {
    expect(diffPromptFingerprints(fpOf({ messages: 投影(2) }), fpOf({ messages: 投影(2) })).findings).toEqual([])
  })

  it('★ system 变了 ⇒ 点名 system（带前后指纹）', () => {
    const report = diffPromptFingerprints(fpOf({}), fpOf({ system: 'SYS+' }))
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]).toMatchObject({ field: 'system' })
    expect(report.findings[0]!.before).not.toBe(report.findings[0]!.after)
  })

  it('★ 工具面变了但工具名没变 ⇒ 点名字段是 `tool-schema` **且点名是哪个工具**', () => {
    const 甲 = fingerprintPrompt({
      system: 'SYS',
      tools: [
        { function: { name: 'bash' }, description: 'A', parameters: { p: 1 } },
        { function: { name: 'grep' }, description: 'B', parameters: { p: 1 } },
      ],
      model: 'm',
      messages: 投影(2),
    })
    const 乙 = fingerprintPrompt({
      system: 'SYS',
      tools: [
        { function: { name: 'bash' }, description: 'A', parameters: { p: 1 } },
        { function: { name: 'grep' }, description: 'B2', parameters: { p: 1 } },
      ],
      model: 'm',
      messages: 投影(2, ['新']),
    })
    const findings = diffPromptFingerprints(甲, 乙).findings
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ field: 'tool-schema', detail: 'grep（description 变了）' })
    expect(findings[0]!.before).not.toBe(findings[0]!.after)
  })

  it('★ 只说得出「改了」也要说：参数变了 ⇒ detail 说的是 parameters', () => {
    const 甲 = fingerprintPrompt({ system: 'SYS', tools: [{ function: { name: 'grep' }, description: 'B', parameters: { p: 1 } }], model: 'm', messages: 投影(1) })
    const 乙 = fingerprintPrompt({ system: 'SYS', tools: [{ function: { name: 'grep' }, description: 'B', parameters: { p: 2 } }], model: 'm', messages: 投影(1) })
    expect(diffPromptFingerprints(甲, 乙).findings[0]!.detail).toBe('grep（parameters 变了）')
  })

  it('★ 工具**顺序对调**也算工具面变了（旧规则：整体指纹变了却零 finding、静默）', () => {
    const 甲 = fpOf({ tools: [{ function: { name: 'bash' } }, { function: { name: 'grep' } }] })
    const 乙 = fpOf({ tools: [{ function: { name: 'grep' } }, { function: { name: 'bash' } }] })
    const findings = diffPromptFingerprints(甲, 乙).findings
    expect(findings, '顺序变了 → 前缀也变，必须表态').toHaveLength(1)
    expect(findings[0]).toMatchObject({ field: 'tools' })
    expect(findings[0]!.detail).toContain('顺序')
  })

  it('★ 未具名条目（原始 schema 形状）也要认：不许静默漏掉', () => {
    const 甲 = fingerprintPrompt({ system: 'SYS', tools: [{ name: 'raw_a' }], model: 'm', messages: 投影(1) })
    const 乙 = fingerprintPrompt({ system: 'SYS', tools: [{ name: 'raw_b' }], model: 'm', messages: 投影(1) })
    const findings = diffPromptFingerprints(甲, 乙).findings
    expect(findings).toHaveLength(1)
    // 未具名条目走「同一合成键、内容不同」这条路 ⇒ 点名到具体键（关键是**不静默**）
    expect(findings[0]!.field).toBe('tool-schema')
    expect(findings[0]!.detail).toContain('name/entry')
  })

  it('工具**增删** ⇒ 点名 `tools`，并把加了/去了哪些名字说清', () => {
    const report = diffPromptFingerprints(
      fpOf({ tools: [{ function: { name: 'bash' } }] }),
      fpOf({ tools: [{ function: { name: 'bash' } }, { function: { name: 'grep' } }] }),
    )
    expect(report.findings[0]).toMatchObject({ field: 'tools', detail: '新增：grep' })
  })

  it('★ 历史被重写（条数减少 = 压缩）⇒ 点名 `history-rewritten`', () => {
    const 长 = 投影(40)
    const 短 = 投影(3)
    const report = diffPromptFingerprints(fpOf({ messages: 长 }), fpOf({ messages: 短 }))
    expect(report.findings).toEqual([{ field: 'history-rewritten', before: String(长.length), after: String(短.length) }])
  })

  it('切模型 ⇒ 点名 `model`', () => {
    expect(diffPromptFingerprints(fpOf({}), fpOf({ model: 'm2' })).findings[0]).toMatchObject({ field: 'model' })
  })

  it('多个字段同时变 ⇒ 逐条列出（不合并成一句「变了」）', () => {
    const report = diffPromptFingerprints(fpOf({}), fpOf({ system: 'X', model: 'm2', messages: 投影(3).slice(0, 4) }))
    expect(report.findings.map((f) => f.field).sort()).toEqual(['history-rewritten', 'model', 'system'])
  })
})

describe('基线表（进程内运行态，原则①豁免）', () => {
  afterEach(() => resetCacheBreakBaselines())

  it('提交 + 取回；没提交过 ⇒ undefined（重启后第一次只建基线、不归因）', () => {
    expect(cacheBreakStateFor('s1')).toBeUndefined()
    commitPromptFingerprint('s1', fpOf({}), 10_000)
    expect(cacheBreakStateFor('s1')).toEqual({ fingerprint: fpOf({}), prevCacheRead: 10_000 })
  })

  it('★ 表有上限（子代理撒开时不许无界增长）：最老的被淘汰', () => {
    for (let i = 0; i < MAX_TRACKED_SESSIONS + 3; i += 1) commitPromptFingerprint(`s${i}`, fpOf({ system: `S${i}` }), 1000)
    expect(cacheBreakStateFor('s0'), '最老的被淘汰').toBeUndefined()
    expect(cacheBreakStateFor(`s${MAX_TRACKED_SESSIONS + 2}`), '最新的在').toBeDefined()
  })

  /**
   * ★ 两个维度由**一次提交**同时落地（`G1-04` 自审 M4）。
   *
   * 此前是「请求前记住指纹」+「收到 usage 后记命中」两个入口：分成两次写，就有两种错法，且都不响 ——
   * ① 先记命中 ⇒ 基线还不存在时 `if (!cur) return` 把首轮的数**静默丢掉**，第二轮永远测不出真降；
   * ② 先记指纹（旧顺序）⇒ **没拿到响应的那轮**也写进基线，下一轮跟一个没发出去的请求比。
   */
  it('★ 首轮提交就带命中：第二轮才比得出「真降」（不再是「首轮的数被静默丢掉」）', () => {
    expect(measuredCacheBreak(cacheBreakStateFor('s1')?.prevCacheRead, 10_000), '首轮之前无从比较').toBeUndefined()
    commitPromptFingerprint('s1', fpOf({ messages: 投影(2) }), 10_000)
    expect(measuredCacheBreak(cacheBreakStateFor('s1')?.prevCacheRead, 3_000), '第二轮的实测能比').toEqual({
      prevCacheRead: 10_000,
      cacheRead: 3_000,
      drop: 7_000,
    })
  })

  it('provider 没回 cachedTokens ⇒ 不写 prevCacheRead（不猜，也不留上一轮的数冒充本轮）', () => {
    commitPromptFingerprint('s1', fpOf({}), 10_000)
    commitPromptFingerprint('s1', fpOf({ messages: 投影(3) }), undefined)
    expect(cacheBreakStateFor('s1')).toEqual({ fingerprint: fpOf({ messages: 投影(3) }) })
  })
})

describe('实测判据（G1-54）：触发看真金白银，解释才看指纹', () => {
  it('真降且过地板 ⇒ 断裂；降得不够 / 没降 / 有一侧缺账 ⇒ 不报（不猜）', () => {
    expect(measuredCacheBreak(10_000, 3_000)).toEqual({ prevCacheRead: 10_000, cacheRead: 3_000, drop: 7_000 })
    expect(measuredCacheBreak(10_000, 10_000), '没降').toBeUndefined()
    expect(measuredCacheBreak(10_000, 9_800), '只降 200（< 地板 2000）').toBeUndefined()
    expect(measuredCacheBreak(10_000, 9_800), '降幅够但比例不够').toBeUndefined()
    expect(measuredCacheBreak(10_000, 9_000), '降 1000（< 地板）').toBeUndefined()
    expect(measuredCacheBreak(undefined, 0), '上一轮没账').toBeUndefined()
    expect(measuredCacheBreak(10_000, undefined), '这一轮没账').toBeUndefined()
    expect(measuredCacheBreak(0, 0), '上一轮本来就没命中（冷启动）').toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// E2E：连发两次请求、中途改一个工具 description —— 归因要点名到**那个工具**，
// 且归因**不改变发出去的那一份**（判据：请求内容与声明逐字相同）。
// ---------------------------------------------------------------------------

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cb-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  resetCacheBreakBaselines()
})

describe('E2E：缓存断裂被点名（G1-04）', () => {
  it('★ 改了一个工具的描述 ⇒ 日志里点名「字段 tool-schema 从 A 变 B（工具 X）」+ 复盘指针', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const bodies: { tools?: unknown; messages: { content?: string | null }[] }[] = []
    let 轮 = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string))
      轮 += 1
      // 第一轮建立命中基线（10k），第二轮**真降**到 3k —— 这才是断裂的触发（G1-54）
      return chatResponse(轮 === 1 ? 10_000 : 3_000)
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()
    const 稳定 = tool('bash', '跑命令')
    const 读改后 = tool('read_file', '读文件（描述改了）')

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [稳定, tool('read_file', '读文件')] })
    // 第二轮：同一个会话、同一个工具名，但 read_file 的 description 变了
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [稳定, 读改后] })

    const log = await EventLog.restore(logFile)
    const breaks = log.snapshot().filter((e) => e.type === 'prompt/cache-break')
    expect(breaks, '要有一条断裂归因').toHaveLength(1)
    const ev = breaks[0]!
    if (ev.type !== 'prompt/cache-break') throw new Error('unreachable')
    expect(ev.findings).toEqual([
      // 真工具的 description 也嵌在 parameters 里（本仓 toolToDef 的形状）⇒ 两半都变，如实说
      { field: 'tool-schema', before: expect.any(String), after: expect.any(String), detail: 'read_file（description 与 parameters 变了）' },
    ])
    expect(ev.findings[0]!.before).not.toBe(ev.findings[0]!.after)
    expect(ev.prevSystemSeq, '复盘指针：据此取回上一次的 prompt/system 原文').toBeGreaterThan(0)
    expect(ev.measured, '触发是**实测**：两半都来自 provider 真回的 usage').toEqual({
      prevCacheRead: 10_000,
      cacheRead: 3_000,
      drop: 7_000,
    })

    // **归因不改变请求内容**：发出去的第二份就是声明的那一份（system 与 tools 都没被归因动过）
    expect(bodies).toHaveLength(2)
    const 第二份 = bodies[1]!
    const 发出去的 = 第二份.tools as { function: { name: string; description: string; parameters: unknown } }[]
    const 读 = 发出去的.find((t) => t.function.name === 'read_file')
    expect(读, '本体工具与传入的工具面共用同一个注册表').toBeDefined()
    expect(读!.function.description, '发出去的就是声明的那一份（归因没改它）').toBe('读文件（描述改了）')
    expect(读!.function.parameters, 'schema 也没被动过').toEqual(读改后.parameters)
    expect(String(第二份.messages[0]?.content), 'system 与日志里记的那一份同源').toContain('大罗')
  })

  it('没有变化（同会话同工具面）⇒ 不写断裂事件（别把正常续跑当断裂）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => chatResponse(10_000)) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })

    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'prompt/cache-break')).toHaveLength(0)
    await decision.fiber.dispose()
  })
})

describe('G1-54/55/56：触发看实测、解释看指纹、自造的下降不算故障', () => {
  it('★ 前缀**改了**但缓存照样命中 ⇒ 不写断裂事件（旧判据在这里假阳）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const fetchMock = vi.fn(async () => chatResponse(10_000)) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()
    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('read_file', '读文件')] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('read_file', '读文件（描述改了）')] })
    const log = await EventLog.restore(logFile)
    expect(
      log.snapshot().filter((e) => e.type === 'prompt/cache-break'),
      '指纹变了但命中没降 ⇒ 不是断裂（真金白银的证据当触发）',
    ).toHaveLength(0)
    await decision.fiber.dispose()
  })

  it('★ 没有客户端改动却**真降** ⇒ 照样报（那才是最该看的），且带「距上一条 assistant」时效', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮 = 0
    const fetchMock = vi.fn(async () => { 轮 += 1; return chatResponse(轮 === 1 ? 10_000 : 3_000) }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()
    const 同 = tool('read_file', '读文件')
    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [同] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [同] })
    const log = await EventLog.restore(logFile)
    const breaks = log.snapshot().filter((e) => e.type === 'prompt/cache-break')
    expect(breaks, '前缀没动但命中掉了 —— 不报就永远查不出服务端侧/过期').toHaveLength(1)
    const ev = breaks[0]!
    if (ev.type !== 'prompt/cache-break') throw new Error('unreachable')
    expect(ev.findings, '解释为空 = 无客户端改动（这正是要如实说的）').toEqual([])
    expect(ev.sinceLastAssistantMs, '时效维：距上一条 assistant 消息的间隔').toBeGreaterThanOrEqual(0)
    expect(ev.expected, '这一条不是我们自造的').toBeUndefined()
    await decision.fiber.dispose()
  })

  it('G1-56 预期下降：上一轮 assistant 之后紧跟压缩/回收 ⇒ 认出来是我们自己造的', () => {
    expect(expectedDropReason([{ type: 'message/assistant' }, { type: 'prompt/cache-break' }])).toBeUndefined()
    expect(expectedDropReason([{ type: 'message/assistant' }, { type: 'compaction/reclaim' }])).toContain('回收')
    expect(expectedDropReason([{ type: 'message/assistant' }, { type: 'compaction/summary' }])).toContain('压缩')
    expect(expectedDropReason([]), '没有日志 ⇒ 不猜').toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 归因读的必须是**真发出去的那一份**（2026-10-23，`G1-04` 自审 M1/M4）。
// 旧行为下这三条都静默：指纹在决策点**之前**算、基线在请求**发出前**写、模型按「声明的」记。
// ---------------------------------------------------------------------------

describe('★ 归因读的是「真发出去的那一份」', () => {
  it('插件在 before/request 改 messages ⇒ 归因按**改后那份**比对（旧行为：指纹相同 ⇒ 空解释）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮 = 0
    // 第二轮才改：把**历史头**（第 0 条）换掉 —— 前置字节变了、条数照常增加（旧判据只判「条数减少」与
    // 「条数相同」，这里靠 `headHash` 才抓得住）。选历史头而不是末条：末条是本轮新追加的，
    // 「追加」本来就不算断裂（前缀没变），拿它做判据测不出任何东西。
    decision.on('before/request', (req) => {
      if (轮 < 1) return req
      return {
        ...req,
        messages: req.messages.map((m, i) => (i === 0 ? { ...m, content: '插件改过的历史头' } : m)),
      }
    })
    const bodies: { messages: { role: string; content?: unknown }[] }[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as { messages: { role: string; content?: unknown }[] })
      轮 += 1
      return chatResponse(轮 === 1 ? 10_000 : 3_000)
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })

    // 先钉住「插件改的确实发出去了」（否则下面那条判据测的可能是别的东西）
    expect(bodies[1]!.messages[0]?.content, '改后那份真的发出去了').toBe('插件改过的历史头')

    const log = await EventLog.restore(logFile)
    const breaks = log.snapshot().filter((e) => e.type === 'prompt/cache-break')
    expect(breaks, '真降了 ⇒ 要报').toHaveLength(1)
    const ev = breaks[0]!
    if (ev.type !== 'prompt/cache-break') throw new Error('unreachable')
    expect(
      ev.findings.map((f) => f.field),
      '真发出去的历史头变了 ⇒ 必须点名 history-rewritten（旧行为：指纹取的是没改那份 ⇒ 空解释）',
    ).toContain('history-rewritten')
    await decision.fiber.dispose()
  })

  it('★ capacity 错换模型重发 ⇒ 归因点名 model 维，且 after 是**真发出去的那个**', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮 = 0
    const 请求过的模型: string[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      轮 += 1
      const body = JSON.parse(String(init.body)) as { model: string }
      请求过的模型.push(body.model)
      // 第二轮：主模型 529（capacity），fallback 链上的模型才成功
      if (轮 === 2) return new Response('', { status: 529 })
      return chatResponse(轮 === 1 ? 10_000 : 3_000)
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock, undefined, {
      maxRetries: 0,
      fallbackModels: ['m2'],
    })
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })

    expect(请求过的模型, '自检：第二轮确实先用主模型、再换 fallback').toEqual(['m', 'm', 'm2'])

    const log = await EventLog.restore(logFile)
    const 模型维 = log
      .snapshot()
      .filter((e) => e.type === 'prompt/cache-break')
      .flatMap((e) => (e.type === 'prompt/cache-break' ? e.findings : []))
      .filter((f) => f.field === 'model')
    expect(模型维, '换模型也是一次「暖前缀不复用」，且声明的 model 看不出来').toHaveLength(1)
    expect(模型维[0]).toMatchObject({ before: 'm', after: 'm2' })
    // 同一条链上：日志里的模型身份与成本计价也必须是 m2（三处同源，见 `实际模型`）
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').map((e) => (e as { model?: string }).model)).toEqual(['m', 'm2'])
    await decision.fiber.dispose()
  })

  it('★ 没拿到响应的一轮**不写基线**：下一轮仍跟「上一次真拿到响应的请求」比', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮 = 0
    const fetchMock = vi.fn(async () => {
      轮 += 1
      if (轮 === 2) throw new Error('网络断了') // 请求失败（runner 会抛）
      return chatResponse(轮 === 1 ? 10_000 : 3_000)
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock, undefined, { maxRetries: 0 })
    const runner = new AgentRunner()
    const 描述 = ['读文件', '读文件（描述改了）', '读文件（描述改了）']

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('read_file', 描述[0]!)] })
    // 第二轮：工具描述变了、但请求失败 ⇒ 这一轮**没有**成为基线
    await expect(
      runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('read_file', 描述[1]!)] }),
    ).rejects.toThrow(/网络断了/)
    // 第三轮：工具面与第二轮相同 ⇒ 与**第一轮**（上次真拿到响应的那次）比，工具 schema 变了
    await runner.run({ prompt: '第三问', sessionId: 's1', logFile, llm, decision, tools: [tool('read_file', 描述[2]!)] })

    const log = await EventLog.restore(logFile)
    const 断裂 = log.snapshot().filter((e) => e.type === 'prompt/cache-break')
    expect(断裂, '第三轮真降了 ⇒ 要报').toHaveLength(1)
    const ev = 断裂[0]!
    if (ev.type !== 'prompt/cache-break') throw new Error('unreachable')
    expect(
      ev.findings.map((f) => f.field),
      '换成失败那轮当基线就会看不见 tool-schema 这一维（旧行为正是如此）',
    ).toContain('tool-schema')
    await decision.fiber.dispose()
  })
})

/**
 * `G1-04` 自审 M5：**无基线的轮次不留痕**。
 *
 * 基线是进程内状态（`cache-break.ts` 的 `baselines`，LRU、上限 `MAX_TRACKED_SESSIONS`），于是三种情形
 * 那一轮「无从归因」：进程首轮 / 基线被 fan-out 挤掉 / 上一轮 provider 没回 `cachedTokens`。
 * 此前这三种与「归因过、结论是没断」在日志里**长得一样**（都不写事件）⇒ `daluo usage` 上分不清
 * 「这条会话没断过」和「这条会话根本没归因」。
 *
 * 留痕原则：**只在「不能归因」时写 `cacheUnattributed: true`**。不缺省写 `false` —— 那是每轮一份
 * 无信息的日志体积，且「没写」必须与旧日志同义（不虚报）。
 */
describe('★ 无基线的轮次留痕（G1-04 自审 M5）', () => {
  const 跑一轮 = (文件: string, 问: string, llm: LlmClient, decision: Context, sessionId = 's1'): Promise<unknown> =>
    new AgentRunner().run({ prompt: 问, sessionId, logFile: 文件, llm, decision, tools: [tool('bash', '跑命令')] })

  const 有账 = async (文件: string) => {
    const log = await EventLog.restore(文件)
    return log.snapshot().filter((e) => e.type === 'message/assistant' && e.usage !== undefined)
  }

  it('★ 首轮无基线 ⇒ 标 `cacheUnattributed: true`；第二轮有基线 ⇒ 不标（正控）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, vi.fn(async () => chatResponse(10_000)) as unknown as typeof fetch)

    await 跑一轮(logFile, '第一问', llm, decision)
    await 跑一轮(logFile, '第二问', llm, decision)

    const 轮 = await 有账(logFile)
    expect(轮.length, '自检：两轮都有 usage（否则测的不是归因）').toBe(2)
    expect(轮[0]).toMatchObject({ cacheUnattributed: true })
    // 「不虚报」这一半单列：有基线的轮次里这个键**根本不存在**（不是 `false`——那是每轮一份无信息字节）
    expect(Object.hasOwn(轮[1] as object, 'cacheUnattributed'), '有基线 ⇒ 不写').toBe(false)
    await decision.fiber.dispose()
  })

  /**
   * 条目里那句「主会话在 fan-out 后很可能被挤掉」是**真的**：LRU 把「最久没请求」的排在最前，
   * 而 fan-out 期间主会话恰恰就是不请求的那个。这条判据把这个说法钉成事实（不是猜）。
   */
  it('★ 基线被 fan-out 挤掉 ⇒ 同一会话下一轮重新标 true（不是「只有首轮才这样」）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, vi.fn(async () => chatResponse(10_000)) as unknown as typeof fetch)

    await 跑一轮(logFile, '第一问', llm, decision)
    expect(cacheBreakStateFor('s1'), '自检：基线建起来了').toBeDefined()

    // 模拟 fan-out：另外 MAX_TRACKED_SESSIONS 个子会话各提交一次基线（主会话成了最老的那个）
    for (let i = 0; i < MAX_TRACKED_SESSIONS; i += 1) commitPromptFingerprint(`sub-${String(i)}`, fpOf({}), 1)
    expect(cacheBreakStateFor('s1'), '自检：真的被挤掉了（否则测的不是淘汰）').toBeUndefined()

    await 跑一轮(logFile, '第三问', llm, decision)
    const 轮 = await 有账(logFile)
    expect(轮.at(-1), '基线没了 ⇒ 这一轮无归因可言，必须留痕').toMatchObject({ cacheUnattributed: true })
    await decision.fiber.dispose()
  })

  it('★ 上一轮 provider 没回 cachedTokens ⇒ 下一轮标 true（有指纹也归因不了命中）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    let 轮次 = 0
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, vi.fn(async () => {
      轮次 += 1
      return chatResponse(轮次 === 1 ? undefined : 10_000) // 首轮 provider 没回缓存账
    }) as unknown as typeof fetch)

    await 跑一轮(logFile, '第一问', llm, decision)
    await 跑一轮(logFile, '第二问', llm, decision)

    const 轮 = await 有账(logFile)
    expect(轮[0], '首轮：既没基线、也没比的对象').toMatchObject({ cacheUnattributed: true })
    expect(轮[1], '上一轮没回 cachedTokens ⇒ 这一轮同样归因不了').toMatchObject({ cacheUnattributed: true })
    await decision.fiber.dispose()
  })
})
