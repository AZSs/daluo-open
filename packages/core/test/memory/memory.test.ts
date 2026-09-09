import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { MemoryLog, MemoryEvent, foldMemorySession } from '../../src/memory/memory.ts'

/** 项目记忆（spec/a4-memory.md）：项目级 append-only 事件日志（memory log）的 fold 投影——key→latest 键值，跨会话共享。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-memory-'))
  dirs.push(dir)
  return dir
}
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
    await m.remember({ key: 'test-cmd', content: 'npm test' })
    await m.remember({ key: 'lint', content: 'npm run lint' })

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
    await m.remember({ key: 'test-cmd', content: 'npm test' })
    await m.remember({ key: 'test-cmd', content: 'pnpm test' })

    expect(m.state.facts.get('test-cmd')?.content).toBe('pnpm test')
    expect(m.snapshot()).toHaveLength(2) // 覆盖不丢历史（重放可回看旧约定）
  })

  it('restore 从磁盘全量重放 → fold 同态（重放等价）', async () => {
    const file = join(await tempDir(), 'memory.jsonl')
    const m = await MemoryLog.restore(file)
    await m.remember({ key: 'a', content: '约定 A' })
    await m.remember({ key: 'b', content: '约定 B' })

    const reopened = await MemoryLog.restore(file)
    expect(reopened.state.facts.get('a')?.content).toBe('约定 A')
    expect(reopened.state.facts.get('b')?.content).toBe('约定 B')
    expect(reopened.snapshot()).toEqual(m.snapshot())
  })

  it('脏 remember（空 content）→ fail loud 且不落盘（后续 seq 不跳号）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await expect(m.remember({ key: 'test-cmd', content: '' })).rejects.toThrow(/content/)
    // 未落盘：下一条正常 remember 仍 seq 1
    await m.remember({ key: 'test-cmd', content: 'npm test' })
    expect(m.snapshot().map((e) => e.seq)).toEqual([1])
  })

  it('并发 remember 同实例 → seq 串行连续不撞（executeCall 并行两个工具安全）', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await Promise.all([
      m.remember({ key: 'k1', content: 'c1' }),
      m.remember({ key: 'k2', content: 'c2' }),
      m.remember({ key: 'k3', content: 'c3' }),
    ])
    expect(m.snapshot().map((e) => e.seq)).toEqual([1, 2, 3])
  })

  it('recall：key 或 content 含 query（大小写不敏感）→ 命中 facts 按 seq 序；无匹配空', async () => {
    const m = await MemoryLog.restore(join(await tempDir(), 'memory.jsonl'))
    await m.remember({ key: 'test-cmd', content: 'npm test' })
    await m.remember({ key: 'lint', content: 'npm run lint' })

    expect(m.recall('test')).toHaveLength(1)
    expect(m.recall('test')[0]).toMatchObject({ key: 'test-cmd', content: 'npm test' })
    expect(m.recall('NPM')).toHaveLength(2) // content 匹配大小写不敏感
    expect(m.recall('LINT')).toHaveLength(1)
    expect(m.recall('不存在词')).toEqual([])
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
