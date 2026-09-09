import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  FILE_UNCHANGED_STUB, gateFileAccess, recordFileState, type FileState,
} from '../../src/agent/file-gate.ts'

/** 文件状态门（spec/refactor-plan 回炉2 地基，对齐 claudecode file_unchanged/读后 mtime 防陈旧）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-fg-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fresh(): { state: FileState; readSet: Set<string> } {
  return { state: new Map(), readSet: new Set() }
}

describe('read 去重（file_unchanged）', () => {
  it('同窗口整读两次且文件未变 → 第二次 dedupe stub（跳过真读）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'hello\nworld\n', 'utf8')
    const { state, readSet } = fresh()
    // 第一次：run + 记状态
    const g1 = await gateFileAccess({ tool: 'read_file', path: p, state, readSet })
    expect(g1.action).toBe('run')
    await recordFileState({ tool: 'read_file', path: p, state })
    readSet.add(p)
    // 第二次同窗口 → dedupe
    const g2 = await gateFileAccess({ tool: 'read_file', path: p, state, readSet })
    expect(g2.action).toBe('dedupe')
    if (g2.action === 'dedupe') expect(g2.output).toContain('无需重读')
    expect(FILE_UNCHANGED_STUB).toContain('无需重读')
  })

  it('窗口不同（offset 变）→ 不 dedupe', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'l1\nl2\nl3\n', 'utf8')
    const { state, readSet } = fresh()
    await gateFileAccess({ tool: 'read_file', path: p, slice: { offset: 1, limit: 1 }, state, readSet })
    await recordFileState({ tool: 'read_file', path: p, slice: { offset: 1, limit: 1 }, state })
    const g2 = await gateFileAccess({ tool: 'read_file', path: p, slice: { offset: 2, limit: 1 }, state, readSet })
    expect(g2.action).toBe('run')
  })

  it('我方 write/edit 后（dirty）→ 同窗口不 dedupe（内容已非上次 read）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ tool: 'read_file', path: p, state })
    readSet.add(p)
    await writeFile(p, 'v2\n', 'utf8')
    await recordFileState({ tool: 'write_file', path: p, state }) // 我方改写 → dirty
    const g = await gateFileAccess({ tool: 'read_file', path: p, state, readSet })
    expect(g.action).toBe('run')
  })
})

describe('write/edit read-first + 防陈旧', () => {
  it('write 已存在文件未先 read → deny（含需先 read_file）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'x', 'utf8')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ tool: 'write_file', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('需先 read_file')
  })

  it('write 新文件（不存在）无需先 read → run', async () => {
    const dir = await tempDir()
    const p = join(dir, 'new.txt')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ tool: 'write_file', path: p, state, readSet })
    expect(g.action).toBe('run')
  })

  it('read 后文件被外部改（mtime 变）→ edit deny（防陈旧内容替换）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ tool: 'read_file', path: p, state })
    readSet.add(p)
    await sleep(10)
    await writeFile(p, 'v2 external\n', 'utf8') // 外部改
    const g = await gateFileAccess({ tool: 'edit', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('已变化')
  })

  it('我方改写后（record edit 更新 mtime）→ 再次 edit 不 deny（链式编辑可续）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ tool: 'read_file', path: p, state })
    readSet.add(p)
    await sleep(5)
    await writeFile(p, 'v1 edited\n', 'utf8') // 我方 edit 落盘
    await recordFileState({ tool: 'edit', path: p, state }) // 更新 stamp mtime + dirty
    const g = await gateFileAccess({ tool: 'edit', path: p, state, readSet })
    expect(g.action).toBe('run')
  })

  it('edit 从未 read → deny', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'x', 'utf8')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ tool: 'edit', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('需先 read_file')
  })
})
