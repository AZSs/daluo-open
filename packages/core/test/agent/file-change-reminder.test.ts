import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { recordFileState, type FileState } from '../../src/agent/file-gate.ts'
import { 变动提醒预算, 扫描文件变动, 变化片段 } from '../../src/agent/file-change-reminder.ts'

/**
 * 外部文件改动提醒（GitHub issue #90，`spec/file-change-reminder.md`）：
 * 模型完整读过的文件在磁盘上被**别人**改了，要在下一次请求前主动告诉它，而不是等它写的时候
 * 才被 mtime 门拒一次（白烧一轮）或一直基于旧内容推理。
 *
 * 判据对齐 issue 的验收草案：内容变才报、只碰 mtime 不报、同一次变化只说一次、超预算留到下一轮、
 * 局部读不参与、删除/不可读取不动基线。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-fcr-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function 读过(state: FileState, path: string): Promise<void> {
  await recordFileState({ op: 'read', path, state })
}

/** 把 mtime 明确推到未来（同文件系统时间粒度内 writeFile 可能不够）。 */
async function 碰mtime(path: string): Promise<void> {
  const t = new Date(Date.now() + 2_000)
  await utimes(path, t, t)
}

function 合计(提醒s: readonly string[]): number {
  return 提醒s.reduce((n, t) => n + t.length, 0)
}

describe('扫描文件变动（issue #90）', () => {
  it('★ 内容变了 → 一条提醒，带当前行号与变化片段', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n第二行\n', 'utf8')
    const state: FileState = new Map()
    await 读过(state, p)

    await writeFile(p, 'v2 changed\n第二行\n', 'utf8')
    const 提醒s = await 扫描文件变动({ state })
    expect(提醒s).toHaveLength(1)
    expect(提醒s[0]).toContain('a.txt')
    expect(提醒s[0]).toContain('1|')
    expect(提醒s[0]).toContain('v2 changed')
  })

  it('★ 只碰 mtime、内容没变 → 不提醒，但基线已刷新（下次真变仍能报）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'same.txt')
    await writeFile(p, '不变\n', 'utf8')
    const state: FileState = new Map()
    await 读过(state, p)
    await 碰mtime(p)

    expect(await 扫描文件变动({ state })).toEqual([])
    expect(state.get(p)?.mtimeMs, '基线 mtime 刷新到新值').toBe((await stat(p)).mtimeMs)

    await writeFile(p, '真变了\n', 'utf8')
    expect(await 扫描文件变动({ state })).toHaveLength(1)
  })

  it('★ 同一次变化只说一次（报后刷新基线）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'once.txt')
    await writeFile(p, 'a\n', 'utf8')
    const state: FileState = new Map()
    await 读过(state, p)
    await writeFile(p, 'b\n', 'utf8')

    expect(await 扫描文件变动({ state })).toHaveLength(1)
    expect(await 扫描文件变动({ state }), '第二轮不重复').toEqual([])
  })

  it('★ 局部读（offset/limit）不参与；删除的文件不动基线且不报', async () => {
    const dir = await tempDir()
    const p = join(dir, 'part.txt')
    await writeFile(p, '1\n2\n3\n', 'utf8')
    const state: FileState = new Map()
    await recordFileState({ op: 'read', path: p, slice: { offset: 2, limit: 1 }, state })

    await writeFile(p, '1\n9\n3\n', 'utf8')
    expect(await 扫描文件变动({ state }), '局部读没有内容基线').toEqual([])

    const q = join(dir, 'gone.txt')
    await writeFile(q, 'x\n', 'utf8')
    await 读过(state, q)
    await rm(q)
    expect(await 扫描文件变动({ state }), '删除不算外部改动（跳过）').toEqual([])
  })

  it('★ 超预算的不刷新、留到下一轮（11 个文件 → 先报 10，再报 1）', async () => {
    const dir = await tempDir()
    const state: FileState = new Map()
    const 路径s: string[] = []
    for (let i = 0; i < 11; i += 1) {
      const p = join(dir, `f${i}.txt`)
      await writeFile(p, `旧-${i}\n`, 'utf8')
      await 读过(state, p)
      路径s.push(p)
    }
    for (const p of 路径s) await writeFile(p, `新-${p.length}-内容变了\n`, 'utf8')

    const 第一轮 = await 扫描文件变动({ state })
    expect(第一轮).toHaveLength(变动提醒预算.最多文件)
    const 第二轮 = await 扫描文件变动({ state })
    expect(第二轮, '剩下的下一轮报').toHaveLength(1)
  })

  it('★ 单份片段受预算约束并明说截断；合计受总预算约束', async () => {
    const dir = await tempDir()
    const p = join(dir, 'big.txt')
    await writeFile(p, `${'旧行\n'.repeat(2000)}`, 'utf8')
    const state: FileState = new Map()
    await 读过(state, p)
    await writeFile(p, `${'新行\n'.repeat(2000)}`, 'utf8')

    const 提醒s = await 扫描文件变动({ state })
    expect(提醒s).toHaveLength(1)
    expect(提醒s[0]!.length).toBeLessThanOrEqual(变动提醒预算.每份字符 + 200)
    expect(提醒s[0]).toContain('截断')
    expect(合计(提醒s)).toBeLessThanOrEqual(变动提醒预算.合计字符)
  })

  it('变化片段：去公共前后缀、只留变化区 ±2 行、行号是当前文件的行号', () => {
    const 片段 = 变化片段('a\nb\nc\nd\ne\nf\ng\n', 'a\nb\nc\nD\ne\nf\ng\n')
    expect(片段).toBeDefined()
    expect(片段!.text).toContain('4|')
    expect(片段!.text).toContain('D')
    expect(片段!.text, '公共前缀不重复展示').not.toContain('1|')
    expect(片段!.起始行).toBe(2) // 变化行 4 - 前后各 2 行上下文 → 从第 2 行开始
  })
})
