import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { searchSessions, renderHits } from '../../src/session/search.ts'
import { createSessionSearchTool } from '../../src/agent/tools/session-search.ts'

/** 会话检索（spec/session-search.md）：扫 JSONL 抽 user/assistant 文本打分，只读派生不建索引，损坏文件容错。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-search-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const HEADER = '{"$daluoFormat":1}\n'

function line(seq: number, event: Record<string, unknown>): string {
  return JSON.stringify({ sessionId: 's1', seq, ts: `2026-09-10T0${seq}:00:00.000Z`, ...event }) + '\n'
}

async function writeSession(dir: string, name: string, body: string): Promise<void> {
  await writeFile(join(dir, name), HEADER + body, 'utf8')
}

describe('searchSessions（只读派生）', () => {
  it('关键词命中 user/assistant 文本 + CJK bigram 命中', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl',
      line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: '怎么测试登录功能' }) +
      line(3, { type: 'message/assistant', content: [{ type: 'text', text: '用 vitest 测试' }] }),
    )
    const { hits } = await searchSessions({ dir, query: '测试' })
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]!.file).toBe('a.jsonl')
    expect(hits.some((h) => h.role === 'user')).toBe(true)
    expect(hits.some((h) => h.role === 'assistant')).toBe(true)
  })

  it('user 优先于 assistant（role 权重：同分 user 排前，即使 user 早于 assistant）', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl',
      line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: 'login 登录' }) +
      line(3, { type: 'message/assistant', content: [{ type: 'text', text: '登录 login' }] }),
    )
    const { hits } = await searchSessions({ dir, query: 'login' })
    expect(hits[0]!.role).toBe('user') // user role +1，即使 seq 更早（ts 更早）
  })

  it('损坏文件进 skipped 不抛；limit 截断', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'good.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '目标词' }))
    await writeSession(dir, 'bad.jsonl', 'not-json\n')
    const { hits, skipped } = await searchSessions({ dir, query: '目标词', limit: 1 })
    expect(hits.length).toBe(1)
    expect(skipped).toContain('bad.jsonl')
  })

  it('空 query → 无命中；目录不存在 → 空结果', async () => {
    const dir = await tempDir()
    expect((await searchSessions({ dir, query: '  ' })).hits).toEqual([])
    expect((await searchSessions({ dir: join(dir, 'nope'), query: 'x' })).hits).toEqual([])
  })

  /**
   * `G4-13`：**召回面**是两个数，不是一个 —— 回落扫描按 mtime 只取最近 `maxFiles` 个，
   * 目录里更早的会话**没参与**。只报「扫了几个」是不够的：缺了「共几个」，
   * 「没搜到」就会被读成「历史上没有」。
   */
  it('★ 回落扫描被上限截断 ⇒ 只扫了最近 N / 共 M 两个数都给出来', async () => {
    const dir = await tempDir()
    for (const n of ['a', 'b', 'c']) {
      await writeSession(dir, `${n}.jsonl`, line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '目标词' }))
    }
    const 全部 = await searchSessions({ dir, query: '目标词' })
    expect(全部.filesScanned, '无上限时两者相等').toBe(3)
    expect(全部.totalFound).toBe(3)

    const 截断 = await searchSessions({ dir, query: '目标词', maxFiles: 1 })
    expect(截断.filesScanned, '只扫了最近 1 个').toBe(1)
    expect(截断.totalFound, '目录里共有 3 个 —— 这才是「可能不全」的依据').toBe(3)
  })
})

describe('session_search 工具（目录注入）', () => {
  it('注入目录 → 检索命中；不暴露目录给 LLM', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '部署方案' }))
    const tool = createSessionSearchTool(dir)
    expect(JSON.stringify(tool.parameters)).not.toContain(dir)
    const out = await tool.run({ query: '部署' })
    expect(out.kind).toBe('success')
    expect(String(out.kind === 'success' ? out.output : '')).toContain('部署')
  })

  it('缺 query → error', async () => {
    const tool = createSessionSearchTool(await tempDir())
    expect(await tool.run({})).toMatchObject({ kind: 'error' })
  })

  it('★ 输出带回面：没被截断时说「扫描 N 个」；被截断时说「只扫了最近 N / 共 M」（`G4-13`）', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '部署方案' }))
    const 全 = await createSessionSearchTool(dir).run({ query: '部署' })
    const 全出 = String(全.kind === 'success' ? 全.output : '')
    expect(全出, '不断言「只扫了」——范围是全部').toContain('召回面：扫描 1 个会话文件')
    expect(全出).not.toContain('只扫了')

    // 造 51 个会话（缺省上限 50）⇒ 最早那个必然落在窗口外，输出必须**如实说清**
    const 多 = await tempDir()
    for (let i = 0; i < 51; i += 1) {
      await writeSession(多, `s${String(i).padStart(2, '0')}.jsonl`,
        line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '边缘词' }))
    }
    const 截 = await createSessionSearchTool(多).run({ query: '边缘词' })
    const 截出 = String(截.kind === 'success' ? 截.output : '')
    expect(截出, '被截断就必须报「共 M」').toContain('只扫了最近 50 个 / 共 51 个')
    expect(截出, '并说清后果：更早的没参与').toContain('更早的没参与')
  })
})

describe('renderHits', () => {
  it('空 → 提示；非空 → 逐行 file#seq', () => {
    expect(renderHits([])).toBe('(无匹配会话)')
    const 行 = renderHits([{ file: 'a.jsonl', seq: 2, ts: 'x', role: 'user', snippet: '部署方案', score: 3 }])
    expect(行).toContain('a.jsonl#2')
    // ts 形状不像 ISO（短串）⇒ 原样透出，渲染层不猜
    expect(行).toContain('@x')
  })

  it('★ 每行带命中时间且只到分钟（`P1-42`）——「九月的结论」与「昨天的结论」必须能区分', () => {
    const 行们 = renderHits([
      { file: 'a.jsonl', seq: 2, ts: '2026-09-14T03:07:41.123Z', role: 'user', snippet: '部署方案', score: 3 },
      { file: 'a.jsonl', seq: 2, ts: '2026-10-20T11:02:00.000Z', role: 'user', snippet: '部署方案', score: 3 },
    ]).split('\n')
    expect(行们).toHaveLength(2)
    expect(行们[0]).toContain('@2026-09-14 03:07')
    expect(行们[1]).toContain('@2026-10-20 11:02')
    // 两条除了时间逐字相同 ⇒ 时间是唯一差异项，真的进了输出（不是装饰）
    expect(行们[0]?.replace('@2026-09-14 03:07', '')).toBe(行们[1]?.replace('@2026-10-20 11:02', ''))
    // 只到分钟：秒/毫秒不进渲染，ISO 的 `T` 也换成空格
    expect(行们[0]).not.toContain('41.123')
    expect(行们[0]).not.toContain('T03')
  })
})

describe('检索面包含**工具输出**（P0-5：压缩/裁剪后的回查入口）', () => {
  it('★ tool/result 正文可检索：命中 role=tool，seq 指回那条结果事件', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl',
      line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: '跑构建' }) +
      line(3, { type: 'tool/result', toolCallId: 'c1', output: 'Makefile:12: error: NEEDLE-4F2A undefined reference' }),
    )
    const { hits } = await searchSessions({ dir, query: 'NEEDLE-4F2A' })
    const 工具命中 = hits.find((h) => h.role === 'tool')
    expect(工具命中, '工具输出应在检索面内（此前只索引 user/assistant）').toBeDefined()
    expect(工具命中!.seq).toBe(3)
    expect(工具命中!.file).toBe('a.jsonl')
    // 渲染带 file#seq：这就是 session_read 的指针
    expect(renderHits(hits)).toContain('a.jsonl#3')
  })

  it('★ 两条召回路径口径一致：scanDocs 与 extractDocs 都把工具输出算进 docs', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl',
      line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: '查日志' }) +
      line(3, { type: 'tool/result', toolCallId: 'c1', output: { stdout: 'TARGET-TOKEN' } }),
    )
    const { hits } = await searchSessions({ dir, query: 'TARGET-TOKEN' })
    expect(hits.some((h) => h.role === 'tool' && h.seq === 3)).toBe(true)
  })

  it('★ session_search 工具输出里带指路：命中给 file#seq，原文用 session_read 读回', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'a.jsonl',
      line(1, { type: 'session/created' }) +
      line(2, { type: 'tool/result', toolCallId: 'c1', output: 'BOOM-TOKEN' }),
    )
    const tool = createSessionSearchTool(dir)
    const out = await tool.run({ query: 'BOOM-TOKEN' })
    const 文本 = String(out.kind === 'success' ? out.output : '')
    expect(文本).toContain('a.jsonl#2')
    expect(JSON.stringify(tool.description), '描述要点名工具输出与读回工具').toContain('工具输出')
    expect(String(tool.description)).toContain('session_read')
  })
})

// **`U-26`**：非法 `limit` 不许静默回落缺省 20（与 `monitor` 的负数超时同一类）。
describe('[AC-43] session_search：非法 limit 报错（U-26）', () => {
  it('★ limit=0 / 负数 ⇒ **报错**，不是「按没传处理」', async () => {
    const t = createSessionSearchTool(tmpdir())
    // `Infinity` / `NaN` / 小数 也要覆盖（审查者点名：去掉 `Number.isFinite` 子条件时判据不红）
    for (const v of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = await t.run({ query: 'x', limit: v })
      expect(r.kind, `limit=${String(v)} 被静默接受了`).toBe('error')
      if (r.kind === 'error') expect(r.message).toContain('≥1 的整数')
    }
  })
})
