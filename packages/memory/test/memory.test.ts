import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog, MemoryEvent, foldMemorySession, isCurrentFact, USER_ORIGIN } from '../src/memory.ts'
// 拆词元留在内核（session 检索与 memory 召回共用打分口径）——从 internal 拿，见 src/index.ts 的拆分线注记
import { splitQueryTerms } from '@daluo/core/internal'

/** 项目记忆（spec/a4-memory.md）：项目级 append-only 事件日志（memory log）的 fold 投影——key→latest 键值，跨会话共享。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-'))
  dirs.push(dir)
  return dir
}
describe('自审复验补齐：seq 取末条 + 1（跳号日志不撞号）', () => {
  it('★ 手写跳号日志（1,2,4）→ 新事件 seq = 5 且全局唯一（改回 length+1 会撞号）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const ts = '2026-01-01T00:00:00.000Z'
    await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n' +
      JSON.stringify({ seq: 1, ts, type: 'memory/write', key: 'a', content: '甲' }) + '\n' +
      JSON.stringify({ seq: 2, ts, type: 'memory/write', key: 'b', content: '乙' }) + '\n' +
      JSON.stringify({ seq: 4, ts, type: 'memory/write', key: 'c', content: '丙' }) + '\n')
    const log = await MemoryLog.restore(file)
    await log.remember({ key: 'd', content: '丁', origin: USER_ORIGIN })
    const seqs = log.snapshot().map((e) => e.seq)
    expect(seqs).toEqual([1, 2, 4, 5])
    expect(new Set(seqs).size).toBe(seqs.length)
  })
})

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('MemoryEvent 契约', () => {
  it('memory/write 合法 parse', () => {
    expect(MemoryEvent.safeParse({ seq: 1, ts: '2026-09-09T00:00:00.000Z', type: 'memory/write', key: 'test-cmd', content: 'npm test' }).success).toBe(true)
  })

  it('缺 content / key 空 → fail loud', () => {
    expect(MemoryEvent.safeParse({ seq: 1, ts: 'x', type: 'memory/write', key: 'k' }).success).toBe(false)
    expect(MemoryEvent.safeParse({ seq: 1, ts: 'x', type: 'memory/write', key: '', content: 'c' }).success).toBe(false)
  })
})

describe('MemoryLog append + fold', () => {
  it('remember 落盘 seq 自动递增（append-only JSONL 事件可重放）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const m = await MemoryLog.restore(file)
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    await m.remember({ key: 'lint', content: 'npm run lint', origin: USER_ORIGIN })

    const events = m.snapshot()
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(events[0]?.type === 'memory/write' ? events[0].key : null).toBe('test-cmd')
    // fold 态 facts：key → latest
    expect(m.state.facts.get('test-cmd')).toMatchObject({ key: 'test-cmd', content: 'npm test' })
    // 落盘是 JSONL + 版本头（append-only 唯一真相）
    const raw = await readFile(file, 'utf8')
    expect(raw.split('\n')[0]).toContain('$daluoFormat')
    expect(raw).toContain('"memory/write"')
  })

  it('同 key 重复 remember → facts 覆盖 latest，事件历史保留可审计', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    await m.remember({ key: 'test-cmd', content: 'pnpm test', origin: USER_ORIGIN })

    expect(m.state.facts.get('test-cmd')?.content).toBe('pnpm test')
    expect(m.snapshot()).toHaveLength(2) // 覆盖不丢历史（重放可回看旧约定）
  })

  it('restore 从磁盘全量重放 → fold 同态（重放等价）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const m = await MemoryLog.restore(file)
    await m.remember({ key: 'a', content: '约定 A', origin: USER_ORIGIN })
    await m.remember({ key: 'b', content: '约定 B', origin: USER_ORIGIN })

    const reopened = await MemoryLog.restore(file)
    expect(reopened.state.facts.get('a')?.content).toBe('约定 A')
    expect(reopened.state.facts.get('b')?.content).toBe('约定 B')
    expect(reopened.snapshot()).toEqual(m.snapshot())
  })

  it('脏 remember（空 content）→ fail loud 且不落盘（后续 seq 不跳号）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await expect(m.remember({ key: 'test-cmd', content: '', origin: USER_ORIGIN })).rejects.toThrow(/content/)
    // 未落盘：下一条正常 remember 仍 seq 1
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    expect(m.snapshot().map((e) => e.seq)).toEqual([1])
  })

  it('并发 remember 同实例 → seq 串行连续不撞（executeCall 并行两个工具安全）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await Promise.all([
      m.remember({ key: 'k1', content: 'c1', origin: USER_ORIGIN }),
      m.remember({ key: 'k2', content: 'c2', origin: USER_ORIGIN }),
      m.remember({ key: 'k3', content: 'c3', origin: USER_ORIGIN }),
    ])
    expect(m.snapshot().map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('recall：key 或 content 含 query（大小写不敏感）→ 命中 facts 按 seq 序；无匹配空', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    await m.remember({ key: 'lint', content: 'npm run lint', origin: USER_ORIGIN })

    expect(m.recall('test')).toHaveLength(1)
    expect(m.recall('test')[0]).toMatchObject({ key: 'test-cmd', content: 'npm test' })
    expect(m.recall('NPM')).toHaveLength(2) // content 匹配大小写不敏感
    expect(m.recall('LINT')).toHaveLength(1)
    expect(m.recall('不存在词')).toEqual([])
  })

  it('版本头 > 当前 → restore 抛「需升级」（对齐 session 存储层）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, '{"$daluoFormat": 2}\n{"seq":1,"ts":"2026-09-09T00:00:00.000Z","type":"memory/write","key":"k","content":"c"}\n', 'utf8')
    await expect(MemoryLog.restore(file)).rejects.toThrow(/需升级/)
  })

  it('无版本头（老文件）→ 从第 1 行起读（宽容回退，不丢首事件）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, '{"seq":1,"ts":"2026-09-09T00:00:00.000Z","type":"memory/write","key":"k","content":"c"}\n', 'utf8')
    const m = await MemoryLog.restore(file)
    expect(m.state.facts.get('k')?.content).toBe('c')
  })
})

describe('foldMemorySession（纯函数重放）', () => {
  it('同事件序列 fold 两次深比较相等（确定性）', () => {
    const events = [
      { seq: 1, ts: '2026-09-09T00:00:00.000Z', type: 'memory/write' as const, key: 'k', content: 'c' },
    ]
    expect(foldMemorySession(events)).toEqual(foldMemorySession(events))
  })
})

describe('recallRanked（相关性排序）', () => {
  it('key 精确 > 前缀 > content 命中，分降序 + seq 稳定', async () => {
    const dir = await tempDir()
    const file = join(dir, 'm.jsonl')
    const store = await MemoryLog.restore(file)
    await store.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    await store.remember({ key: 'test-coverage', content: 'coverage 说明', origin: USER_ORIGIN })
    await store.remember({ key: 'build', content: '构建命令，与 test 流程相关说明也在此', origin: USER_ORIGIN }) // content 命中 test
    await store.remember({ key: 'lint', content: 'eslint', origin: USER_ORIGIN }) // 不命中

    const hits = store.recallRanked('test')
    const keys = hits.map((h) => h.key)
    // 精确/前缀 key 命中在前：test-cmd / test-coverage，再 content 命中 build
    expect(keys[0]).toBe('test-cmd')
    expect(keys[1]).toBe('test-coverage')
    expect(keys).toContain('build')
    expect(keys).not.toContain('lint')
  })
})

describe('recallRanked 词元重叠（召回增强）', () => {
  it('splitQueryTerms：latin 词 + CJK run/bigram', () => {
    const terms = splitQueryTerms('npm test 如何运行')
    expect(terms).toContain('npm')
    expect(terms).toContain('test')
    expect(terms).toContain('如何运行')
    expect(terms).toContain('运行') // bigram
  })

  it('真实长问句（含多余词，整句子串不中正文）→ 经词元重叠仍召回', async () => {
    const dir = await tempDir()
    const file = join(dir, 'm.jsonl')
    const store = await MemoryLog.restore(file)
    await store.remember({ key: 'build', content: '构建命令是 npm run build', origin: USER_ORIGIN })
    const hits = store.recallRanked('我忘了项目怎么 build 了，帮我看看命令')
    const keys = hits.map((h) => h.key)
    expect(keys).toContain('build') // latin 词元 'build' 命中 content
  })

  it('中文 bigram 命中：正文含「运行」→ 长问句「怎么运行 一下」命中', async () => {
    const dir = await tempDir()
    const file = join(dir, 'm.jsonl')
    const store = await MemoryLog.restore(file)
    await store.remember({ key: 'run-cmd', content: '用 npm start 运行开发服务器', origin: USER_ORIGIN })
    const hits = store.recallRanked('我怎么运行 这个开发服务器 启动？')
    expect(hits.map((h) => h.key)).toContain('run-cmd')
  })
})

describe('memoryType 四类 + 有效性窗口（spec/a4-memory.md Phase 1）', () => {
  it('remember memoryType=feedback + confidence → fold 投影；缺省 → project/0.5/manual', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'fix-rule', content: '集成测试要真库', memoryType: 'feedback', confidence: 0.9, origin: USER_ORIGIN })
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN }) // 缺省
    expect(m.state.facts.get('fix-rule')?.memoryType).toBe('feedback')
    expect(m.state.facts.get('fix-rule')?.confidence).toBe(0.9)
    expect(m.state.facts.get('test-cmd')?.memoryType).toBe('project')
    expect(m.state.facts.get('test-cmd')?.confidence).toBe(0.5)
    expect(m.state.facts.get('test-cmd')?.source).toBe('manual')
  })

  it('recall/recallRanked 按 memoryType 过滤', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'fix-rule', content: '集成测试要真库', memoryType: 'feedback', origin: USER_ORIGIN })
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN }) // project
    expect(m.recall('fix', 'feedback').map((f) => f.key)).toEqual(['fix-rule'])
    expect(m.recall('fix', 'project')).toEqual([])
    expect(m.recall('test', 'project').map((f) => f.key)).toEqual(['test-cmd'])
    expect(m.recallRanked('fix', 'feedback').map((f) => f.key)).toEqual(['fix-rule'])
    expect(m.recallRanked('fix', 'project')).toEqual([])
  })

  it('有效性窗口：validTo 封口 → 非 current，recall 默认不返回（includeHistory 含）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, '{"$daluoFormat":1}\n' +
      '{"seq":1,"ts":"2026-09-09T00:00:00.000Z","type":"memory/write","key":"old","content":"过期","validTo":1000}\n' +
      '{"seq":2,"ts":"2026-09-09T00:00:00.000Z","type":"memory/write","key":"cur","content":"当前"}\n', 'utf8')
    const m = await MemoryLog.restore(file)
    expect(isCurrentFact(m.state.facts.get('old')!)).toBe(false)
    expect(isCurrentFact(m.state.facts.get('cur')!)).toBe(true)
    expect(m.recall('过期').map((f) => f.key)).toEqual([]) // 默认只返回 current 叶子
    expect(m.recall('过期', undefined, true).map((f) => f.key)).toEqual(['old']) // includeHistory 含历史
  })

  it('零迁移：既有事件（无 memoryType/confidence/source）restore 后归 project/0.5/manual', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, '{"$daluoFormat":1}\n{"seq":1,"ts":"2026-09-09T00:00:00.000Z","type":"memory/write","key":"k","content":"c"}\n', 'utf8')
    const m = await MemoryLog.restore(file)
    expect(m.state.facts.get('k')?.memoryType).toBe('project')
    expect(m.state.facts.get('k')?.confidence).toBe(0.5)
    expect(m.state.facts.get('k')?.source).toBe('manual')
  })
})

describe('confidence 加权打分（spec/a4-memory.md Phase 3）', () => {
  it('同 query 命中，confidence 高的排序靠前（对齐 Tianshu score *= confidence）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'low-conf', content: '测试命令 npm test', confidence: 0.1, origin: USER_ORIGIN })
    await m.remember({ key: 'high-conf', content: '测试命令 pnpm test', confidence: 0.9, origin: USER_ORIGIN })
    const hits = m.recallRanked('测试命令')
    expect(hits.map((h) => h.key)).toEqual(['high-conf', 'low-conf'])
  })
})

describe('secret 脱敏（spec/a4-memory.md Phase 5）', () => {
  it('remember 带 API key → scrub 成 *** 写入（不落明文）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'k', content: '我的 key 是 sk-abcdefghijklmnopqrstuvwx', origin: USER_ORIGIN })
    const stored = m.state.facts.get('k')?.content
    expect(stored).toContain('***')
    expect(stored).not.toContain('sk-abcdefghijklmnopqrstuvwx')
  })

  it('纯敏感内容 → fail-closed 拒写（不落盘）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await expect(m.remember({ key: 'k', content: 'sk-abcdefghijklmnopqrstuvwx sk-abcdefghijklmnopqrstuvwx', origin: USER_ORIGIN })).rejects.toThrow(/敏感/)
    expect(m.state.facts.has('k')).toBe(false) // 未落盘
  })
})

describe('父目录缺失自愈（与 session 存储层同源脆弱性）', () => {
  it('remember 到父目录不存在的路径 → 补建目录后落盘成功', async () => {
    const file = join(await tempDir(), 'no-such-dir', 'deep', 'memory.jsonl')
    const m = await MemoryLog.restore(file)
    await m.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })
    expect(m.state.facts.get('k')?.content).toBe('v')
    // 真落盘：重新 restore 读得回
    const reopened = await MemoryLog.restore(file)
    expect(reopened.state.facts.get('k')?.content).toBe('v')
  })
})

// ---------------------------------------------------------------------------
// memory/invalidate 写入口（P0-7）。此前**失效语义只有读侧**——`isCurrentFact` 会被
// `recall`/`recallRanked` 调用，但全仓没有任何写入者能设置那些字段（唯一一条用例是手写事件），
// 于是「记忆永远不会失效」在事实上成立，`spec/a4-memory.md` 的有效性窗口名存实亡。
// 本节检验的是**真的能失效**：正文不删、默认召回不再返回、历史仍可查、日志可重放。
// ---------------------------------------------------------------------------

describe('memory/invalidate 写入口（失效 ≠ 删除）', () => {
  it('forget → 非 current：默认召回不返回、includeHistory 仍返回；**正文一字不删**', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    expect(m.recall('test').map((f) => f.key)).toEqual(['test-cmd']) // forget 前：current

    await m.forget({ key: 'test-cmd', reason: 'forgotten' })

    const fact = m.state.facts.get('test-cmd')
    expect(fact?.content).toBe('npm test') // 正文保留（invalidate-don't-delete）
    expect(fact?.invalidatedReason).toBe('forgotten')
    expect(typeof fact?.invalidatedAt).toBe('number')
    expect(isCurrentFact(fact!)).toBe(false)

    expect(m.recall('test')).toEqual([]) // 默认只返回 current 叶子
    expect(m.recall('test', undefined, true).map((f) => f.key)).toEqual(['test-cmd']) // 历史仍可查
    expect(m.recallRanked('test')).toEqual([])
    expect(m.recallRanked('test', undefined, true).map((f) => f.key)).toEqual(['test-cmd'])
  })

  it('supersededBy：旧条进取代链（非 current），新 key 仍是 current 叶子', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'test-cmd', content: 'npm test', origin: USER_ORIGIN })
    await m.remember({ key: 'test-cmd-2', content: 'npm run test:all', origin: USER_ORIGIN })
    await m.forget({ key: 'test-cmd', reason: 'forgotten', supersededBy: 'test-cmd-2' })

    expect(m.state.facts.get('test-cmd')?.supersededBy).toBe('test-cmd-2')
    expect(m.recall('test').map((f) => f.key)).toEqual(['test-cmd-2'])
    expect(m.recall('test', undefined, true).map((f) => f.key)).toEqual(['test-cmd', 'test-cmd-2'])
  })

  /**
   * `G4-37`：**取代链的完整性**是硬门，不是提醒。
   *
   * 封口之后旧条目对召回不可见；`supersededBy` 若指向一个不存在的 key，这条知识就**没有家了** ——
   * 投影里只剩「某条旧记忆说它被 X 取代」，而 X 查不到 ⇒ **静默丢失**。
   * 判据钉两条：悬空指针拒、自指拒；**且拒的时候什么都没写**（不留半条事件）。顺序正确时照旧通过（上一条）。
   */
  it('★ supersededBy 指向不存在的 key ⇒ 拒（先写新条目再封口）+ 不留任何事件', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'old', content: 'v', origin: USER_ORIGIN })
    const 前 = m.snapshot().length
    await expect(m.forget({ key: 'old', reason: 'forgotten', supersededBy: 'never-written' }))
      .rejects.toThrow(/取代目标 'never-written' 不存在/)
    await expect(m.forget({ key: 'old', reason: 'forgotten', supersededBy: 'never-written' }))
      .rejects.toThrow(/先把新条目写进来/)
    expect(m.snapshot().length, '拒 = 一条事件都不落').toBe(前)
    expect(m.state.facts.get('old')?.supersededBy, '旧条仍是 current 叶子').toBeUndefined()
    expect(m.recall('v').map((f) => f.key)).toEqual(['old'])
  })

  it('★ supersededBy 指向自己 ⇒ 拒（等价于把自己删掉）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })
    await expect(m.forget({ key: 'k', reason: 'forgotten', supersededBy: 'k' }))
      .rejects.toThrow(/不能取代自己/)
    expect(m.state.facts.get('k')?.supersededBy).toBeUndefined()
  })

  it('重放同态：invalidate 事件真的进了日志，restore 后与内存态一致', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const m = await MemoryLog.restore(file)
    await m.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })
    await m.forget({ key: 'k', reason: 'resolved' })

    expect(m.snapshot().map((e) => e.type)).toEqual(['memory/write', 'memory/invalidate'])
    const reopened = await MemoryLog.restore(file)
    expect([...reopened.state.facts.entries()]).toEqual([...m.state.facts.entries()])
    expect(reopened.state.facts.get('k')?.invalidatedReason).toBe('resolved')
  })

  it('forget 未知 key → 拒绝且**不落盘**（不留一条 fold 时会炸的事件）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await expect(m.forget({ key: 'nope', reason: 'forgotten' })).rejects.toThrow(/找不到记忆/)
    expect(m.snapshot()).toEqual([]) // 一个事件都没落
  })

  it('★ #145 两个实例跨锁并发 forget：只一个成功、只一条 invalidate', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const seed = await MemoryLog.restore(file)
    await seed.remember({ key: 'race-key', content: 'v', origin: USER_ORIGIN })
    const 甲 = await MemoryLog.restore(file)
    const 乙 = await MemoryLog.restore(file)
    const 锁 = `${file}.lock`
    // 手动占锁：让两个实例都先通过锁外校验，再一起在锁外排队（GitHub #145 的确定性现场）
    await writeFile(锁, `${String(process.pid)}\n`)
    const p甲 = 甲.forget({ key: 'race-key', reason: 'forgotten' })
    const p乙 = 乙.forget({ key: 'race-key', reason: 'forgotten' })
    await new Promise((r) => setTimeout(r, 100))
    await rm(锁)
    const results = await Promise.allSettled([p甲, p乙])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const 失败 = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(String(失败.reason)).toContain('已失效')

    const reopened = await MemoryLog.restore(file)
    expect(reopened.snapshot().filter((e) => e.type === 'memory/invalidate')).toHaveLength(1)
  })

  it('重复 forget → 拒绝（该条已失效，不该再落一条事件）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'k', content: 'v', origin: USER_ORIGIN })
    await m.forget({ key: 'k', reason: 'forgotten' })
    await expect(m.forget({ key: 'k', reason: 'forgotten' })).rejects.toThrow(/已失效/)
    expect(m.snapshot()).toHaveLength(2) // write + 一条 invalidate，没有被重复写
  })

  it('契约：memory/invalidate 合法 parse；缺 reason / invalidatedAt → fail loud', () => {
    expect(MemoryEvent.safeParse({ seq: 1, ts: 't', type: 'memory/invalidate', key: 'k', reason: 'forgotten', invalidatedAt: 1 }).success).toBe(true)
    expect(MemoryEvent.safeParse({ seq: 1, ts: 't', type: 'memory/invalidate', key: 'k', invalidatedAt: 1 }).success).toBe(false)
    expect(MemoryEvent.safeParse({ seq: 1, ts: 't', type: 'memory/invalidate', key: 'k', reason: 'forgotten' }).success).toBe(false)
    expect(MemoryEvent.safeParse({ seq: 1, ts: 't', type: 'memory/invalidate', key: '', reason: 'forgotten', invalidatedAt: 1 }).success).toBe(false)
    expect(MemoryEvent.safeParse({ seq: 1, ts: 't', type: 'memory/invalidate', key: 'k', reason: '过时了', invalidatedAt: 1 }).success).toBe(false)
  })

  it('零迁移：只有 memory/write 的旧日志照读（union 演进不破既有文件）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    await writeFile(file, JSON.stringify({ seq: 1, ts: 't', type: 'memory/write', key: 'old', content: 'x' }) + '\n', 'utf8')
    const m = await MemoryLog.restore(file)
    expect(m.state.facts.get('old')?.content).toBe('x')
    expect(isCurrentFact(m.state.facts.get('old')!)).toBe(true) // 无失效字段 ⇒ 仍是 current 叶子
  })

  it('fold 直接喂 invalidate 给不存在的 key → fail loud（日志级错误不静默）', () => {
    expect(() =>
      foldMemorySession([{ seq: 1, ts: 't', type: 'memory/invalidate', key: 'ghost', reason: 'forgotten', invalidatedAt: 1 }]),
    ).toThrow(/找不到 key/)
  })
})
