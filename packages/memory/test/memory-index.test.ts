/**
 * 记忆索引（`memory-index.ts`）的纯函数判据。
 *
 * 索引要解决的是**自动注入的长尾不可见**：词法召回换个词就零命中，模型于是永远不调 `recall`。
 * 所以判据的重点不是「排版好看」，而是三件会让索引**骗人或白花钱**的事：
 * ① 失效条目混进来（模型以为还在）；② 超预算时静默丢行（模型不知道还有多少）；
 * ③ 机器抽出来的条目和用户口述的分不清（自我强化回路：模型复述自己的话）。
 */
import { describe, expect, it } from 'vitest'

import { MEMORY_INDEX_MAX_LINES, renderMemoryIndex } from '../src/memory-index.ts'
import type { MemoryFact } from '../src/memory.ts'

const 今天 = Date.parse('2026-11-12T00:00:00.000Z')

function 事实(over: Partial<MemoryFact> & { key: string }): MemoryFact {
  return {
    content: `${over.key} 的正文`,
    seq: 1,
    ts: new Date(今天).toISOString(),
    memoryType: 'project',
    confidence: 0.9,
    source: 'manual',
    ...over,
  } as MemoryFact
}

describe('renderMemoryIndex（纯函数）', () => {
  it('空库返回空串（调用方据此不推空块）', () => {
    expect(renderMemoryIndex([], { now: 今天 })).toBe('')
  })

  it('★ 失效/被取代的条目不上索引（否则模型以为还在）', () => {
    const 出 = renderMemoryIndex([
      事实({ key: '活的' }),
      事实({ key: '忘了的', invalidatedAt: 今天 - 1000 }),
      事实({ key: '被取代的', supersededBy: '新的' }),
    ], { now: 今天 })
    expect(出).toContain('活的')
    expect(出).not.toContain('忘了的')
    expect(出).not.toContain('被取代的')
    expect(出, '总数只数活的').toContain('共 1 条')
  })

  it('语义时间倒序（validFrom 优先于落盘时间：回填的旧事实不算「新」）', () => {
    const 出 = renderMemoryIndex([
      事实({ key: '老的', seq: 1, ts: new Date(今天 - 90 * 86400_000).toISOString() }),
      事实({ key: '回填的旧事', seq: 9, ts: new Date(今天 - 86400_000).toISOString(), validFrom: 今天 - 200 * 86400_000 }),
      事实({ key: '昨天的', seq: 3, ts: new Date(今天 - 86400_000).toISOString() }),
    ], { now: 今天 })
    const 序 = 出.split('\n').filter((l) => l.startsWith('- '))
    expect(序[0]).toContain('昨天的')
    expect(序[1]).toContain('老的')
    expect(序[2], '★ 落盘很新但语义时间最老 ⇒ 排最后').toContain('回填的旧事')
  })

  /**
   * 类型分层（2026-11-12，真实库读数逼出来的）。
   *
   * 真实库 107 条只列得下 42 条，纯时间倒序下 **`user` 29 条只列到 7 条** —— 被挤掉的 22 条
   * 全是「不管问什么都该遵守」的偏好，而它们的提问里永远不会出现「简洁」「表格」「散文」
   * 这些词 ⇒ 词法召回也拿不到，索引是唯一入口。反过来被挤掉的 `project` 32 条里绝大多数是
   * 「10 月某天的工作区状态」这类**会过期的快照**。所以常驻预算该给偏好。
   */
  it('★ 用户偏好排在更晚的 project 前面（分层压过时间倒序）', () => {
    const 出 = renderMemoryIndex([
      事实({ key: 'project-新的', seq: 9, ts: new Date(今天 - 86400_000).toISOString() }),
      事实({ key: 'user-老的', seq: 1, memoryType: 'user', ts: new Date(今天 - 90 * 86400_000).toISOString() }),
    ], { now: 今天 })
    const 序 = 出.split('\n').filter((l) => l.startsWith('- '))
    expect(序[0]).toContain('user-老的')
    expect(序[1]).toContain('project-新的')
  })

  it('同类内仍时间倒序（分层不破坏「最近改过」）', () => {
    const 出 = renderMemoryIndex([
      事实({ key: '旧偏好', memoryType: 'user', ts: new Date(今天 - 90 * 86400_000).toISOString() }),
      事实({ key: '新偏好', seq: 2, memoryType: 'user', ts: new Date(今天 - 86400_000).toISOString() }),
    ], { now: 今天 })
    expect(出.split('\n').filter((l) => l.startsWith('- '))[0]).toContain('新偏好')
  })

  it('★ 预算紧时挤掉的是 project、不是 user（分层真正起作用的地方）', () => {
    // 只测顺序不够：预算充足时顺序无关紧要。真实库常态是**预算不够**，那时分层决定
    // 「哪些条目彻底看不见」。这条把预算压到只装得下几条。
    const 库 = [
      ...Array.from({ length: 20 }, (_, i) => 事实({ key: `project-${i}`, seq: 100 + i })),
      ...Array.from({ length: 5 }, (_, i) => 事实({ key: `pref-${i}`, seq: i + 1, memoryType: 'user' as const })),
    ]
    const 出 = renderMemoryIndex(库, { now: 今天, 字符预算: 400 })
    for (let i = 0; i < 5; i++) expect(出, `pref-${i} 该保住（偏好在预算内优先）`).toContain(`pref-${i}`)
    expect(出, '项目细节先被挤掉').not.toContain('project-0')
    expect(出).toMatch(/…还有 \d+ 条更早的未列出/)
  })

  it('★ 机器渠道打来源标，用户自己写的不打（自我强化回路至少要让模型看见）', () => {
    const 出 = renderMemoryIndex([
      事实({ key: '用户口述', source: 'manual' }),
      事实({ key: '自动抽的', seq: 2, source: 'auto' }),
      事实({ key: '做梦的', seq: 3, source: 'dream' }),
      事实({ key: '合并的', seq: 4, source: 'consolidation' }),
    ], { now: 今天 })
    expect(出).toContain('- 用户口述（')
    expect(出, '不发 manual 的标').not.toContain('[manual]')
    expect(出).toContain('[auto] 自动抽的')
    expect(出).toContain('[dream] 做梦的')
    expect(出).toContain('[consolidation] 合并的')
  })

  it('人格隔离与召回同口径：缺省人格只列公共记忆', () => {
    const 库 = [事实({ key: '公共的' }), 事实({ key: '甲人格的', seq: 2, persona: '甲' })]
    // 「缺省人格」的形态是 `{ persona: undefined }`（runner 就是这么传的）——**不是不传**：
    // 不传 `personaFilter` = 不过滤（与 recall 同口径，「看全部」是显式能力，别让缺省变成越界）。
    expect(renderMemoryIndex(库, { now: 今天 })).toContain('甲人格的')
    expect(renderMemoryIndex(库, { now: 今天, personaFilter: { persona: undefined } })).not.toContain('甲人格的')
    expect(renderMemoryIndex(库, { now: 今天, personaFilter: { persona: '甲' } })).toContain('甲人格的')
  })

  it('★ 超行数上限写「还有 N 条」——不静默丢（模型至少要能判断规模）', () => {
    const 库 = Array.from({ length: 67 }, (_, i) => 事实({ key: `k${i}`, seq: i + 1, ts: new Date(今天 - i * 1000).toISOString() }))
    // 字符预算给足，单看行数这一维（默认预算会先截，见下一条判据）
    const 出 = renderMemoryIndex(库, { now: 今天, 最多行: 60, 字符预算: 1e9 })
    expect(出, '总数是全部的').toContain('共 67 条')
    expect(出).toContain('…还有 7 条更早的未列出')
    expect(出.split('\n').filter((l) => l.startsWith('- ')).length).toBe(60)
  })

  it('刚好等于上限时不写尾巴（边界不是 off-by-one）', () => {
    const 库 = Array.from({ length: 5 }, (_, i) => 事实({ key: `k${i}`, seq: i + 1 }))
    expect(renderMemoryIndex(库, { now: 今天, 最多行: 5, 字符预算: 1e9 })).not.toContain('未列出')
  })

  /**
   * ★ 字符预算**主控**（行数只是兜底）：按行数限会在长 key 的库上直接撞整块的
   * `MAX_CONTEXT_BLOCK_CHARS = 4000` 截断，而那个截断砍在「还有 N 条」之前——模型只看到
   * 「块被截断了」，不知道少了什么。判据要同时钉住「没超预算」与「剩余条数写得出来」。
   */
  it('★ 长 key 撞字符预算：不超预算，且「还有 N 条」照样写得出来', () => {
    const 库 = Array.from({ length: 120 }, (_, i) => 事实({ key: `很长的记忆键-${i}-${'甲'.repeat(40)}`, seq: i + 1, ts: new Date(今天 - i * 1000).toISOString() }))
    const 出 = renderMemoryIndex(库, { now: 今天, 字符预算: 800 })
    expect(出.length, '不超过预算').toBeLessThanOrEqual(800 + 60) // 尾巴那行允许溢出（它是账，不是条目）
    const 列出 = 出.split('\n').filter((l) => l.startsWith('- ')).length
    expect(列出, '要么全列，要么真的少列（防止预算成了摆设）').toBeLessThan(120)
    expect(出, '少列了多少必须写出来').toContain(`…还有 ${120 - 列出} 条更早的未列出`)
  })

  it('摘要字数默认 0（只列 key，省预算）；给了才附正文', () => {
    const 库 = [事实({ key: '构建约定', content: '一律用 npm run check，不要直接 tsc' })]
    expect(renderMemoryIndex(库, { now: 今天 })).not.toContain('一律用')
    expect(renderMemoryIndex(库, { now: 今天, 摘要字数: 4 }), '截 4 字，不多不少').toContain('）：一律用 ')
  })

  it('缺时间不编年龄（不显示比显示错的好）', () => {
    const 出 = renderMemoryIndex([{ key: '无时间', content: 'x', seq: 1, ts: '', memoryType: 'project', confidence: 1, source: 'manual' }], { now: 今天 })
    expect(出).toContain('- 无时间（project）')
  })
})

describe('MemoryLog.indexText（接线）', () => {
  it('★ 直接吃 store：渲染出的就是全库 current 叶子', async () => {
    const { MemoryLog, USER_ORIGIN } = await import('@daluo/memory')
    const { mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'daluo-index-'))
    try {
      const store = await MemoryLog.restore(join(dir, 'memory.jsonl'))
      expect(store.indexText(), '空库 → 空串').toBe('')
      await store.remember({ key: '构建约定', content: '一律用 npm run check', origin: USER_ORIGIN })
      const 出 = store.indexText()
      expect(出).toContain('- 构建约定（project·今天）')
      expect(出).toContain('共 1 条')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
