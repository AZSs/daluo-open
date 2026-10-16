import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import { SUMMARY_INSTRUCTION, estimateReclaim, type ChatMessage, type SessionEvent } from '@daluo/core/internal'
import { compactNow, 压回执 } from '../src/tui/compact.ts'

/**
 * `/compact`（spec/tui.md 刀17e，`tui/compact.ts`）。
 *
 * 两段判据：
 * ① **回执不许骗人**（纯函数 `压回执`）：闸拒掉的是手动压缩的多数情形（历史不够长时回收过不了地板），
 *    把那一种说成「已压缩」就是在骗用户——第一行必须就是「没压」；
 * ② **真跑一遍**（真 `EventLog` + 真 `compactOnce`）：压成没压成看**盘上的事件**（`compaction/summary` /
 *    `compaction/reclaim`），不看回执自己说了什么；摘要请求**从日志装配**（system 取上次那份）、
 *    记忆账只在**真提交**时重置、空日志不报「无 sessionId」那种假故障。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tui-compact-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 种一份「跑过几轮」的会话日志（每轮 user + assistant，各 `每轮字数` 字符）。 */
async function 种会话(dir: string, o: { 轮数: number; 每轮字数: number; 系统?: string }): Promise<string> {
  const file = join(dir, 's-1.jsonl')
  const log = await EventLog.create(file)
  const ts = '2026-10-16T08:00:00.000Z'
  let seq = 1
  const 追加 = async (e: Record<string, unknown>): Promise<void> => {
    await log.append({ sessionId: 's1', ts, seq, ...e } as SessionEvent)
    seq += 1
  }
  await 追加({ type: 'session/created' })
  if (o.系统 !== undefined) await 追加({ type: 'prompt/system', content: o.系统, tools: [], toolsFingerprint: 'f' })
  for (let i = 1; i <= o.轮数; i += 1) {
    await 追加({ type: 'message/user', content: `第${i}轮：${'u'.repeat(o.每轮字数)}` })
    await 追加({ type: 'message/assistant', content: [{ type: 'text', text: `答${i}：${'a'.repeat(o.每轮字数)}` }] })
  }
  return file
}

/** 盘上的事件（判据看它们，不看回执自己说的话）。 */
async function 读事件(file: string): Promise<{ type?: string; [k: string]: unknown }[]> {
  const log = await EventLog.restore(file, { onTruncated: () => undefined })
  // 事件是**联合类型**（每种 type 一份 payload）：判据要按 `type` 过滤再读字段，
  // 这里摊平成「名字可查的字典」；`{...e}` 是为了绕开 `snapshot()` 的 readonly。
  return log.snapshot().map((e): { type?: string; [k: string]: unknown } => ({ ...e }))
}

const 判决 = (o: { committed: boolean; reason: string; before?: number; after?: number; changed?: boolean }) => ({
  committed: o.committed,
  reason: o.reason,
  estimate: estimateReclaim(o.before ?? 5_000, o.after ?? 400, o.changed ?? true),
}) as Parameters<typeof 压回执>[0]

describe('压回执：裁决怎么说，回执就怎么写（纯函数）', () => {
  it('★ 提交 ⇒ 头一行是「已压缩」+ 回收量 + 条数，并**必须**说清屏上那句话为什么没变', () => {
    const 行 = 压回执(判决({ committed: true, reason: 'reclaim-above-floor', before: 4_600, after: 400 }), { 前条数: 12, 后条数: 4, 降级: false })
    expect(行[0]).toContain('已压缩')
    expect(行[0], '回收量与原量/新量都是用户判断「值不值」的依据').toContain('4200 token')
    expect(行[0]).toContain('历史 12 条 → 4 条')
    expect(行[1], '摘要从哪来要写明（规则摘要是 200 字截断，与 LLM 摘要是两回事）').toContain('LLM 生成')
    expect(行.join('\n'), '★ 说清「压的是发给模型的历史，不是你说过的话」（否则会被读成删了对话）').toContain('屏上的对话与原始事件都没动')
  })

  it('★ 没提交 ⇒ 头一行必须是「没压」——把它写成「已压缩」就是骗人', () => {
    const 行 = 压回执(判决({ committed: false, reason: 'below-reclaim-floor', before: 3_000, after: 2_900 }), { 前条数: 9, 后条数: 8, 降级: false })
    expect(行[0]).toMatch(/^没压/)
    expect(行.join('\n'), '闸拒了却报「已压缩」= 假成功').not.toContain('已压缩')
    expect(行[0], '为什么不够：回收量 + 地板（两个数用户改不了，但得知道门在哪）').toContain('2000 token')
    expect(行[1], '★ 那次摘要请求**已经付过钱**——不写的话用户看不出「没压」也花了钱').toContain('已经付过')
  })

  it('★ 没变 / 不会变小 / 冷却中：各说各的（四种拒绝原因不许合成一句）', () => {
    const 没变 = 压回执(判决({ committed: false, reason: 'unchanged', changed: false }), { 前条数: 2, 后条数: 2, 降级: false })
    expect(没变[0]).toContain('一模一样')
    const 不变小 = 压回执(判决({ committed: false, reason: 'no-reclaim', before: 500, after: 560 }), { 前条数: 2, 后条数: 3, 降级: false })
    expect(不变小[0]).toContain('不会变小')
    const 冷却 = 压回执(判决({ committed: false, reason: 'cooling-down' }), { 前条数: 9, 后条数: 9, 降级: false })
    expect(冷却[0], '冷却这一档**没花摘要调用**（闸在调摘要之前）').toContain('刚裁决过一次')
    expect(冷却[1], '冷却是「连试都没试」，与「试了没过」是两回事').toContain('一个字节没动')
  })

  it('降级与「靠缓存冷过闸」都要说出来（不许混进正文里含糊过去）', () => {
    const 降 = 压回执(判决({ committed: true, reason: 'reclaim-above-floor' }), { 前条数: 9, 后条数: 3, 降级: true })
    expect(降[1], '压成了但摘要只是规则摘要——这一句必须换掉，不能还写着「LLM 生成」').toContain('规则摘要')
    expect(降.join('\n')).not.toContain('LLM 生成')
    const 拒降 = 压回执(判决({ committed: false, reason: 'no-reclaim' }), { 前条数: 2, 后条数: 3, 降级: true })
    expect(拒降.join('\n'), '没压成、摘要还是降级的：两件都要说').toContain('摘要降级')
    const 冷 = 压回执(判决({ committed: true, reason: 'reclaim-cache-cold' }), { 前条数: 9, 后条数: 3, 降级: false })
    expect(冷.join('\n'), '靠「缓存已冷」过的要说明白，否则「3% 也提交」看着像闸坏了').toContain('靠缓存已冷')
  })
})

describe('compactNow：真跑一遍（真日志 + 真 reclaim 闸）', () => {
  it('★ 历史够长 ⇒ 真提交：事件落盘、摘要取自 LLM、摘要请求**从日志装配**、记忆账重置', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 6, 每轮字数: 1_200, 系统: '系统提示正文' })
    const 记忆 = { injected: new Set(['m1', 'm2']), used: 7 }
    const 问过: ChatMessage[][] = []
    const 出声: string[] = []
    const r = await compactNow({
      logFile: file, sessionId: 's1', keep: { keepMessages: 3 }, memorySession: 记忆,
      summarize: async (messages) => { 问过.push([...messages]); return 'LLM 写的摘要' },
      warn: (m) => 出声.push(m),
    })
    expect(r.ok, '真跑不该失败').toBe(true)
    if (!r.ok) return
    expect(r.committed, '6 轮 ×1200 字折叠 9 条 ⇒ 回收过地板').toBe(true)
    expect(r.lines[0]).toContain('已压缩')

    // ★ 判据走盘上的事件，不看回执自己说了什么
    const 事件 = await 读事件(file)
    const 摘要事件 = 事件.find((e) => e.type === 'compaction/summary')
    expect(摘要事件, '提交就必须落 compaction/summary').toBeDefined()
    expect(摘要事件?.summary).toBe('LLM 写的摘要')
    expect(摘要事件?.summarySource, '摘要来自 LLM（不是规则兜底）').toBe('llm')
    expect(摘要事件?.keepMessages, '保留窗口按会话声明（3 条）').toBe(3)
    expect(事件.filter((e) => e.type === 'compaction/reclaim').map((e) => e.committed)).toEqual([true])

    // ★ 摘要请求：只有装配方能发，但**内容**是从日志装的（system 取上次那份 + 全部历史 + 尾部指令）
    expect(问过).toHaveLength(1)
    expect(问过[0]?.[0], 'system 取最近一条 prompt/system 的正文').toEqual({ role: 'system', content: '系统提示正文' })
    expect(问过[0]?.[问过[0].length - 1], '尾部追加的是摘要指令本体').toEqual({ role: 'user', content: SUMMARY_INSTRUCTION })
    expect(JSON.stringify(问过[0]), '整份历史都发给它（摘要看的是全貌）').toContain('第1轮')

    expect(记忆, '压缩清场后自动记忆可以重新 surface（与三条自动路径同一份语义）').toEqual({ injected: new Set(), used: 0 })
    expect(出声, '正常路径不出声').toEqual([])
  })

  it('★ 历史太短 ⇒ 闸拒了：回执说「没压」、历史一个字节没动、记忆账原样、但摘要那次调用**确实付过**', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 1, 每轮字数: 40 })
    const 记忆 = { injected: new Set(['m1']), used: 3 }
    let 调过 = 0
    const r = await compactNow({
      logFile: file, sessionId: 's1', keep: { keepMessages: 3 }, memorySession: 记忆,
      summarize: async () => { 调过 += 1; return '摘要' },
      warn: () => undefined,
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.committed).toBe(false)
    expect(r.lines[0]).toMatch(/^没压/)
    expect(r.lines.join('\n')).not.toContain('已压缩')

    const 事件 = await 读事件(file)
    expect(事件.some((e) => e.type === 'compaction/summary'), '★ 没提交就绝不能有摘要事件（历史必须原样）').toBe(false)
    const 裁决 = 事件.filter((e) => e.type === 'compaction/reclaim')
    expect(裁决, '裁决留痕：为什么没压要查得到').toHaveLength(1)
    expect(裁决[0]?.committed).toBe(false)
    // 一条历史都折不掉，而候选里还多了一条摘要消息 ⇒ 估算说它**变大了**（`no-reclaim`）：
    // 「压完不会变小」与「压完一模一样」在闸里是两个不同的判决（`reclaim-gate.ts`），别混着断言。
    expect(裁决[0]?.reason).toBe('no-reclaim')
    expect(调过, '摘要请求在闸**之前**（不付钱算不出回收量）——这一笔是「没压也花了钱」的证据').toBe(1)
    expect(记忆, '历史没变 ⇒ 去重账也不该重置').toEqual({ injected: new Set(['m1']), used: 3 })
  })

  it('★ 空日志（`/new` 之后还没说过话）⇒ 不报「日志无 sessionId」那种假故障，如实说没得压', async () => {
    const dir = await tempDir()
    const file = join(dir, 's-new.jsonl')
    const r = await compactNow({
      logFile: file, sessionId: 't-1', keep: {}, memorySession: { injected: new Set(), used: 0 },
      warn: () => undefined,
    })
    expect(r.ok, '`ensureSession` 先补 session/created ⇒ 不会抛「compact: 日志无 sessionId」').toBe(true)
    if (!r.ok) return
    expect(r.committed).toBe(false)
    expect(r.lines[0]).toMatch(/^没压/)
    expect((await 读事件(file)).map((e) => e.type)).toContain('session/created')
  })

  it('★ 摘要失败 ⇒ 回落规则摘要且**出声**，压缩本身照旧成功（摘要不是新故障点）', async () => {
    const dir = await tempDir()
    const file = await 种会话(dir, { 轮数: 6, 每轮字数: 1_200 })
    const 出声: string[] = []
    const r = await compactNow({
      logFile: file, sessionId: 's1', keep: { keepMessages: 3 }, memorySession: { injected: new Set(), used: 0 },
      summarize: async () => { throw new Error('llm down') },
      warn: (m) => 出声.push(m),
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.committed, '摘要拿不到不影响「压」这件事本身').toBe(true)
    expect(出声.join('\n'), '降级出声的出口是参数里的 warn（缺省 console.warn 会把面板写花）').toContain('摘要降级')
    expect(r.lines[1], '回执里也要说这次用的是规则摘要（不能还写着 LLM 生成）').toContain('规则摘要')
    expect((await 读事件(file)).find((e) => e.type === 'compaction/summary')?.summarySource).toBe('rule-degraded')
  })
})
