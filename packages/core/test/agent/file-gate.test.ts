import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  FILE_UNCHANGED_STUB, gateFileAccess, recordFileState, 取会话文件态, type FileState,
} from '../../src/agent/file-gate.ts'
import { 字节指纹 } from '../../src/agent/content-hash.ts'

/** 文件状态门（对齐 claudecode file_unchanged/读后 mtime 防陈旧）。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-fg-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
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
    const g1 = await gateFileAccess({ op: 'read', path: p, state, readSet })
    expect(g1.action).toBe('run')
    await recordFileState({ op: 'read', path: p, state })
    readSet.add(p)
    // 第二次同窗口 → dedupe
    const g2 = await gateFileAccess({ op: 'read', path: p, state, readSet })
    expect(g2.action).toBe('dedupe')
    if (g2.action === 'dedupe') expect(g2.output).toContain('无需重读')
    expect(FILE_UNCHANGED_STUB).toContain('无需重读')
  })

  it('窗口不同（offset 变）→ 不 dedupe', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'l1\nl2\nl3\n', 'utf8')
    const { state, readSet } = fresh()
    await gateFileAccess({ op: 'read', path: p, slice: { offset: 1, limit: 1 }, state, readSet })
    await recordFileState({ op: 'read', path: p, slice: { offset: 1, limit: 1 }, state })
    const g2 = await gateFileAccess({ op: 'read', path: p, slice: { offset: 2, limit: 1 }, state, readSet })
    expect(g2.action).toBe('run')
  })

  it('我方 write/edit 后（dirty）→ 同窗口不 dedupe（内容已非上次 read）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    readSet.add(p)
    await writeFile(p, 'v2\n', 'utf8')
    await recordFileState({ op: 'write', path: p, state }) // 我方改写 → dirty
    const g = await gateFileAccess({ op: 'read', path: p, state, readSet })
    expect(g.action).toBe('run')
  })
})

describe('write/edit read-first + 防陈旧', () => {
  it('write 已存在文件未先 read → deny（含需先 read_file）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'x', 'utf8')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ op: 'write', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('需先 read_file')
  })

  it('write 新文件（不存在）无需先 read → run', async () => {
    const dir = await tempDir()
    const p = join(dir, 'new.txt')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ op: 'write', path: p, state, readSet })
    expect(g.action).toBe('run')
  })

  it('read 后文件被外部改（mtime 变）→ edit deny（防陈旧内容替换）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    readSet.add(p)
    await sleep(10)
    await writeFile(p, 'v2 external\n', 'utf8') // 外部改
    const g = await gateFileAccess({ op: 'edit', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('已变化')
  })

  it('我方改写后（record edit 更新 mtime）→ 再次 edit 不 deny（链式编辑可续）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state, readSet } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    readSet.add(p)
    await sleep(5)
    await writeFile(p, 'v1 edited\n', 'utf8') // 我方 edit 落盘
    await recordFileState({ op: 'edit', path: p, state }) // 更新 stamp mtime + dirty
    const g = await gateFileAccess({ op: 'edit', path: p, state, readSet })
    expect(g.action).toBe('run')
  })

  it('edit 从未 read → deny', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'x', 'utf8')
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ op: 'edit', path: p, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toContain('需先 read_file')
  })
})

/**
 * 特殊文件判据（spec/tools.md「必须是普通文件」，2026-09-14 加）。
 * 依据：fs/promises 的 read/write **不认 AbortSignal**，对 FIFO 读（无写端）/写（无读端）**永久阻塞**
 * （3–4s 探针均未返回）——在门前快速拒绝；`Tool.timeoutMs` 只作未知形态的兜底。
 * `mkfifo` 非 Windows 命令 → 该组用例在 win32 跳过（对齐本仓 skipIf 平台门惯例）。
 */
describe.skipIf(process.platform === 'win32')('特殊文件（FIFO / 目录）判据', () => {
  async function makeFifo(dir: string, name = 'pipe1'): Promise<string> {
    const p = join(dir, name)
    const { execFile } = await import('node:child_process')
    await new Promise<void>((resolve, reject) => {
      execFile('mkfifo', [p], (err) => (err ? reject(err) : resolve()))
    })
    return p
  }

  it('★ read 一个 FIFO → 立刻 deny（不是等 30s 超时，更不是永久挂住）', async () => {
    const dir = await tempDir()
    const p = await makeFifo(dir)
    const { state, readSet } = fresh()
    const t0 = Date.now()
    const g = await gateFileAccess({ op: 'read', path: p, state, readSet })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toMatch(/普通文件/)
  })

  it('★ 覆盖一个 FIFO（write，已存在）→ 立刻 deny（写同样会阻塞）', async () => {
    const dir = await tempDir()
    const p = await makeFifo(dir)
    const { state, readSet } = fresh()
    readSet.add(p) // 假装已 read 过，越过 read-first 门 → 验的是特殊文件判据本身
    const t0 = Date.now()
    const g = await gateFileAccess({ op: 'write', path: p, state, readSet })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toMatch(/普通文件/)
  })

  it('目录也拒（同一判据覆盖，文案给出可行动信息）', async () => {
    const dir = await tempDir()
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ op: 'read', path: dir, state, readSet })
    expect(g.action).toBe('deny')
    if (g.action === 'deny') expect(g.message).toMatch(/普通文件/)
  })

  it('新文件 write（路径不存在）不受影响 → 仍 run', async () => {
    const dir = await tempDir()
    const { state, readSet } = fresh()
    const g = await gateFileAccess({ op: 'write', path: join(dir, 'brand-new.txt'), state, readSet })
    expect(g.action).toBe('run')
  })

  it('★ 会话文件态：同一个会话键给同一份（凭据能跨 run 累积），不同键互不可见', () => {
    const a = 取会话文件态('会话-A')
    a.readSet.add('/p/a.ts')
    expect(取会话文件态('会话-A').readSet.has('/p/a.ts'), '同一会话取到的是同一份').toBe(true)
    expect(取会话文件态('会话-B').readSet.has('/p/a.ts'), '凭据串了会话').toBe(false)
  })

  it('★ 会话文件态有上限：第 65 个会话进来时最久没被取的那个被淘汰（保守侧 = 要求重读）', () => {
    // 先建满 64 个，再把第 1 个「取」一次 ⇒ 它变成最新，被淘汰的应是第 2 个
    for (let i = 1; i <= 64; i++) 取会话文件态(`会话-${i}`).readSet.add(`/p/${i}.ts`)
    取会话文件态('会话-1')
    取会话文件态('会话-65')
    expect(取会话文件态('会话-2').readSet.size, '最久没被取的那个该被淘汰').toBe(0)
    expect(取会话文件态('会话-1').readSet.size, '刚被取过的那个不该被淘汰').toBe(1)
    expect(取会话文件态('会话-64').readSet.size, '最新的那个更不该被淘汰').toBe(1)
  })

  it('普通文件读写不受影响 → run（零回归）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'x', 'utf8')
    const { state, readSet } = fresh()
    expect((await gateFileAccess({ op: 'read', path: p, state, readSet })).action).toBe('run')
    readSet.add(p)
    expect((await gateFileAccess({ op: 'write', path: p, state, readSet })).action).toBe('run')
  })
})

/**
 * 内容基线（issue #90，`spec/file-change-reminder.md`）：完整读要留下「磁盘字节指纹 + 正文快照」，
 * 外部文件改动提醒靠它判「内容真变了没有」与「变化片段长什么样」。
 */
describe('完整读的内容基线（issue #90）', () => {
  it('★ 完整读 → contentHash + content；局部读 → 两者都没有', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'hello\nworld\n', 'utf8')
    const { state } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    const 完整 = state.get(p)!
    expect(完整.contentHash).toMatch(/^[0-9a-f]{16}$/)
    expect(完整.content).toBe('hello\nworld\n')

    await recordFileState({ op: 'read', path: p, slice: { offset: 2, limit: 1 }, state })
    const 局部 = state.get(p)!
    expect(局部.slice).toEqual({ offset: 2, limit: 1 })
    expect(局部.contentHash).toBeUndefined()
    expect(局部.content).toBeUndefined()
  })

  it('★ 写/编辑后**重建**基线（内容 = 刚写下的版本；CAS 后续仍要能判外部变化）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.txt')
    await writeFile(p, 'v1\n', 'utf8')
    const { state } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    expect(state.get(p)?.contentHash).toBeDefined()

    await writeFile(p, 'v2\n', 'utf8')
    await recordFileState({ op: 'write', path: p, state })
    // 旧实现清掉基线 ⇒ 之后外部等长改写 + mtime 回拨时 CAS 只剩 mtime+size（S1 复审 N2）
    expect(state.get(p)?.contentHash).toBe(字节指纹(await readFile(p)))
    expect(state.get(p)?.content).toBe('v2\n')
  })

  it('★ 截断的整读不建基线（模型只看到前一段，不能拿全文比对）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'big.txt')
    await writeFile(p, 'x'.repeat(5000), 'utf8')
    const { state } = fresh()
    await recordFileState({ op: 'read', path: p, state, truncated: true })
    expect(state.get(p)?.contentHash).toBeUndefined()
  })

  it('★ 非 UTF-8 只留字节指纹（不把乱码当 diff 基线）', async () => {
    const dir = await tempDir()
    const p = join(dir, 'gbk.txt')
    await writeFile(p, Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a])) // “你好”的 GBK 字节
    const { state } = fresh()
    await recordFileState({ op: 'read', path: p, state })
    expect(state.get(p)?.contentHash).toBeDefined()
    expect(state.get(p)?.content).toBeUndefined()
  })
})
