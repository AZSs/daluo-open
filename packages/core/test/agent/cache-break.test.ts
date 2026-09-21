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
  cacheBreakBaselineFor,
  diffPromptFingerprints,
  fingerprintPrompt,
  rememberPromptFingerprint,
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
  it('什么都没变 + 历史只追加 ⇒ 无断裂（appendOnly）', () => {
    const prev = fpOf({ messages: 投影(2) })
    const next = fpOf({ messages: 投影(2, ['新', '新的']) })
    expect(diffPromptFingerprints(prev, next)).toEqual({ findings: [], appendOnly: true })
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
    expect(report.appendOnly).toBe(false)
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

  it('记住 + 取回；没记过 ⇒ undefined（重启后第一次只建基线、不归因）', () => {
    expect(cacheBreakBaselineFor('s1')).toBeUndefined()
    rememberPromptFingerprint('s1', fpOf({}))
    expect(cacheBreakBaselineFor('s1')).toEqual(fpOf({}))
  })

  it('★ 表有上限（子代理撒开时不许无界增长）：最老的被淘汰', () => {
    for (let i = 0; i < MAX_TRACKED_SESSIONS + 3; i += 1) rememberPromptFingerprint(`s${i}`, fpOf({ system: `S${i}` }))
    expect(cacheBreakBaselineFor('s0'), '最老的被淘汰').toBeUndefined()
    expect(cacheBreakBaselineFor(`s${MAX_TRACKED_SESSIONS + 2}`), '最新的在').toBeDefined()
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
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string))
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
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
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    await runner.run({ prompt: '第一问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })
    await runner.run({ prompt: '第二问', sessionId: 's1', logFile, llm, decision, tools: [tool('bash', '跑命令')] })

    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'prompt/cache-break')).toHaveLength(0)
    await decision.fiber.dispose()
  })
})
