import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { SessionIndex } from '../../src/session/search-index.ts'
import { scanDocs, scoreDocs, searchSessions } from '../../src/session/search.ts'

/**
 * 会话检索索引（spec/derived-index.md 第一个实例）：C1 可丢弃/重建等价、C2 全量构建、
 * C3 只落后不超前、fail-soft 回落。C1 的判定方式是**直接比对两条召回路径的 Doc 集合**——
 * 排序逻辑共用 `scoreDocs`，故召回等价即整体等价。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sidx-'))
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
/** 造一批会话文件（含中文、latin 子串、assistant text 块、非检索事件）。 */
async function seed(dir: string): Promise<void> {
  await writeSession(
    dir,
    'a.jsonl',
    line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: '怎么测试登录功能' }) +
      line(3, { type: 'message/assistant', content: [{ type: 'text', text: '用 vitest 测试即可' }] }),
  )
  await writeSession(
    dir,
    'b.jsonl',
    line(1, { type: 'session/created' }) +
      line(2, { type: 'message/user', content: '部署方案讨论' }) +
      line(3, { type: 'message/assistant', content: [{ type: 'tool-call', toolCallId: 't1', toolName: 'bash', input: {} }] }),
  )
}

/** 候选集标识（file#seq），用于「不漏召回」断言。 */
function keys(docs: readonly { file: string; seq: number }[]): Set<string> {
  return new Set(docs.map((d) => `${d.file}#${d.seq}`))
}

describe('C1 可丢弃 / 召回等价（索引 vs 扫描）', () => {
  // 注意：scanDocs 返回**全部**文档（命中判定在 scoreDocs），索引返回 FTS 候选子集——
  // 两者本就不该相等。等价判据是 ①最终 hits 相同 ②索引候选**不遗漏**任何扫描命中。
  it.each(['测试', '登录', '部署', 'vitest', 'test', '登录功能', '不存在的词'])(
    '查询「%s」：索引候选不漏召回，且最终 hits 与扫描一致',
    async (query) => {
      const dir = await tempDir()
      await seed(dir)
      const idx = new SessionIndex(join(dir, 'index.sqlite'))

      const viaIndex = await idx.retrieve(query, dir)
      const viaScan = await scanDocs(dir, undefined, 50)
      expect(viaIndex).not.toBeNull()

      // ① 不漏召回：扫描路径的每个**命中**都必须在索引候选里
      const scanHits = scoreDocs(viaScan.docs, query, Number.MAX_SAFE_INTEGER)
      const indexKeys = keys(viaIndex!.docs)
      for (const h of scanHits) expect(indexKeys).toContain(`${h.file}#${h.seq}`)

      // ② 用户可见结果完全一致
      expect(scoreDocs(viaIndex!.docs, query, 20)).toEqual(scoreDocs(viaScan.docs, query, 20))
      idx.close()
    },
  )

  it('删掉索引库文件后重建 → 召回不变（可丢弃铁证）', async () => {
    const dir = await tempDir()
    await seed(dir)
    const file = join(dir, 'index.sqlite')

    const first = new SessionIndex(file)
    await first.retrieve('测试', dir)
    const before = await searchSessions({ dir, query: '测试', index: first })
    first.close()

    await rm(file, { force: true })
    const second = new SessionIndex(file)
    const after = await searchSessions({ dir, query: '测试', index: second })
    expect(after.hits).toEqual(before.hits)
    second.close()
  })

  it('searchSessions 走索引与走扫描：命中完全一致', async () => {
    const dir = await tempDir()
    await seed(dir)
    const idx = new SessionIndex(join(dir, 'index.sqlite'))

    const withIndex = await searchSessions({ dir, query: '测试', index: idx })
    const without = await searchSessions({ dir, query: '测试' })
    expect(withIndex.hits).toEqual(without.hits)
    idx.close()
  })
})

describe('C2 全量构建 / C3 只落后不超前', () => {
  it('文件变化后重建 → 索引反映新内容，旧内容不再命中（且与扫描路径一致）', async () => {
    const dir = await tempDir()
    // 用字符不相交的新旧内容：避免 splitQueryTerms 拆出公共 term（如「内容」）导致两版都命中
    const oldText = '旧甲乙丙'
    const newText = '新丁戊己'
    await writeSession(dir, 'a.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: oldText }))
    const idx = new SessionIndex(join(dir, 'index.sqlite'))
    expect((await searchSessions({ dir, query: oldText, index: idx })).hits).toHaveLength(1)

    // 改写文件（mtimeNs/size 变 → 指纹变 → 该源整体重建）
    await writeSession(dir, 'a.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: newText }))

    const newHit = await searchSessions({ dir, query: newText, index: idx })
    expect(newHit.hits).toHaveLength(1) // 新内容已索引
    const oldHit = await searchSessions({ dir, query: oldText, index: idx })
    expect(oldHit.hits).toHaveLength(0) // 旧内容已随重建清除
    // 索引与扫描对本例结论一致（C1 在「变化后」状态下同样成立）
    expect(oldHit.hits).toEqual((await searchSessions({ dir, query: oldText })).hits)
    idx.close()
  })

  it('损坏会话文件进 skipped，不炸检索；索引与扫描的 skipped 一致', async () => {
    const dir = await tempDir()
    await writeSession(dir, 'good.jsonl', line(1, { type: 'session/created' }) + line(2, { type: 'message/user', content: '目标词' }))
    await writeSession(dir, 'bad.jsonl', 'not-json\n')
    const idx = new SessionIndex(join(dir, 'index.sqlite'))

    const viaIndex = await idx.retrieve('目标词', dir)
    const viaScan = await scanDocs(dir, undefined, 50)
    expect(viaIndex!.skipped).toEqual(viaScan.skipped)
    expect((await searchSessions({ dir, query: '目标词', index: idx })).hits).toHaveLength(1)
    idx.close()
  })

  it('excludeFile 生效（不检索当前会话）', async () => {
    const dir = await tempDir()
    await seed(dir)
    const idx = new SessionIndex(join(dir, 'index.sqlite'))
    const res = await idx.retrieve('测试', dir, 'a.jsonl')
    expect(res!.docs.every((d) => d.file !== 'a.jsonl')).toBe(true)
    idx.close()
  })

  it('目录不存在 → 索引召回返回空 docs（不抛）', async () => {
    const dir = await tempDir()
    const idx = new SessionIndex(join(dir, 'index.sqlite'))
    const res = await idx.retrieve('任意', join(dir, 'nope'))
    expect(res).not.toBeNull()
    expect(res!.docs).toEqual([])
    idx.close()
  })
})

describe('fail-soft 回落', () => {
  it('索引路径不可写（父路径被文件占住）→ retrieve 返回 null 不抛', async () => {
    const dir = await tempDir()
    await seed(dir)
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'x', 'utf8')
    const idx = new SessionIndex(join(blocker, 'sub', 'index.sqlite'))

    expect(await idx.retrieve('测试', dir)).toBeNull()
    idx.close()
  })

  it('索引不可用时 searchSessions 仍返回正确结果（回落扫描）', async () => {
    const dir = await tempDir()
    await seed(dir)
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'x', 'utf8')
    const broken = new SessionIndex(join(blocker, 'sub', 'index.sqlite'))

    const withBroken = await searchSessions({ dir, query: '测试', index: broken })
    const plain = await searchSessions({ dir, query: '测试' })
    expect(withBroken.hits).toEqual(plain.hits)
    expect(withBroken.hits.length).toBeGreaterThan(0)
    broken.close()
  })

  it('close 幂等', async () => {
    const dir = await tempDir()
    const idx = new SessionIndex(join(dir, 'index.sqlite'))
    await idx.retrieve('x', dir)
    idx.close()
    idx.close()
  })
})
