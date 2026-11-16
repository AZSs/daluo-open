import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createCheckpoint, diffSnapshots, restoreCheckpoint } from '../../src/workspace/snapshot.ts'

/**
 * 回合文件改动卡的**服务端统计口径**（`spec/web-turn-changes.md`）：
 * 两份快照之间的真 `git diff`（numstat + name-status），以及「缺省 `to` = 当前工作区」时
 * 用**临时 index** 把未跟踪的新文件算进来（不动影子仓库自己的 index）。
 */

const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-diff-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

async function 打点(cwd: string, label: string): Promise<string> {
  const out = await createCheckpoint({ cwd, label })
  expect(out.ok).toBe(true)
  expect(out.checkpoint).toBeTruthy()
  return out.checkpoint ?? ''
}

describe('diffSnapshots：两份快照之间', () => {
  it('★ 修改 / 删除 / 新增三种都真算：+行 −行 + status（A/M/D）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n')
    await writeFile(join(cwd, 'b.txt'), 'b\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'a.txt'), '1\n2\n3\n4\n5\n')
    await rm(join(cwd, 'b.txt'))
    await writeFile(join(cwd, 'c.txt'), 'c\n')
    const cp2 = await 打点(cwd, 'cp2')

    const result = await diffSnapshots({ cwd, from: cp1, to: cp2 })
    expect(result.ok).toBe(true)
    expect(result.files.map((f) => [f.path, f.added, f.removed, f.status])).toEqual([
      ['a.txt', 2, 0, 'M'],
      ['b.txt', 0, 1, 'D'],
      ['c.txt', 1, 0, 'A'],
    ])
  })

  it('`paths` 给了就只看这些路径（回合卡只统计这一轮工具改过的文件）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    await writeFile(join(cwd, 'b.txt'), 'b\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'a.txt'), 'a2\n')
    await writeFile(join(cwd, 'b.txt'), 'b2\n')
    const cp2 = await 打点(cwd, 'cp2')
    const result = await diffSnapshots({ cwd, from: cp1, to: cp2, paths: ['a.txt'] })
    expect(result.files.map((f) => f.path)).toEqual(['a.txt'])
  })

  it('`paths: []` = 明确「没有路径」⇒ 空结果（不退化成全树）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'a.txt'), 'a2\n')
    const result = await diffSnapshots({ cwd, from: cp1, paths: [] })
    expect(result).toEqual({ ok: true, files: [] })
  })
})

describe('diffSnapshots：缺省 to = 当前工作区（临时 index，含未跟踪）', () => {
  it('★ 未跟踪的新文件也算进来（A + 行数）——这是「这一轮新建的文件」能不能显示的关键', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'a.txt'), 'a\nb\n')
    await writeFile(join(cwd, 'new.md'), '# hi\n\nbody\n')
    const result = await diffSnapshots({ cwd, from: cp1, paths: ['a.txt', 'new.md'] })
    expect(result.ok).toBe(true)
    expect(result.files).toEqual([
      { path: 'a.txt', added: 1, removed: 0, status: 'M' },
      { path: 'new.md', added: 3, removed: 0, status: 'A' },
    ])
  })

  it('不在 paths 里的未跟踪文件不进来（bash / 外部改动不该算进这一轮）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'other.txt'), 'x\n')
    const result = await diffSnapshots({ cwd, from: cp1, paths: ['a.txt'] })
    expect(result.files).toEqual([])
  })

  it('二进制文件：status 照报、行数按 0（标 binary，不假装可数）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'bin.dat'), Buffer.from([0, 1, 2, 3]))
    const result = await diffSnapshots({ cwd, from: cp1, paths: ['bin.dat'] })
    expect(result.files).toEqual([{ path: 'bin.dat', added: 0, removed: 0, status: 'A', binary: true }])
  })

  it('git 不可用 ⇒ ok:false + 原因（不抛、不假装没改动）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    const result = await diffSnapshots({ cwd, from: cp1, env: { ...process.env, PATH: '/nonexistent-bin' } })
    expect(result.ok).toBe(false)
    expect(result.reason).toBeTruthy()
  })
})

describe('diffSnapshots：被 .gitignore 忽略的文件', () => {
  it('未跟踪且被忽略 ⇒ 不进统计（快照本来就没它，撤不回去，不编数字）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, '.gitignore'), 'secret.txt\n')
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp1 = await 打点(cwd, 'cp1')
    await writeFile(join(cwd, 'secret.txt'), 'x\n') // 未跟踪且被 .gitignore 忽略
    const result = await diffSnapshots({ cwd, from: cp1, paths: ['secret.txt'] })
    expect(result).toEqual({ ok: true, files: [] })
  })
})

describe('createCheckpoint：全新影子仓库的第一个快照', () => {
  it('★ 第一个快照也要真的落盘（否则第一轮没有 before 快照，回合卡与 rewind 都少一格）', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const cp = await createCheckpoint({ cwd, label: 'first', paths: ['a.txt'] })
    expect(cp.ok).toBe(true)
    expect(cp.unchanged).toBeUndefined()
    expect(cp.checkpoint).toBeTruthy()
    expect(cp.files).toBe(1)
  })
})

describe('createCheckpoint：点目录里的文件（首个快照）', () => {
  it('★ paths 落在点目录（.scratch/…）+ 全新影子仓库也要落盘（pathspec exclude 的 git 静默失败回归）', async () => {
    const cwd = await tempRepo()
    await (await import('node:fs/promises')).mkdir(join(cwd, '.scratch'), { recursive: true })
    await writeFile(join(cwd, '.scratch', 'a.md'), 'a\n')
    const cp = await createCheckpoint({ cwd, label: 'first-dotdir', paths: ['.scratch/a.md'] })
    expect(cp.ok).toBe(true)
    expect(cp.unchanged).toBeUndefined()
    expect(cp.files).toBe(1)
  })
})

describe('createCheckpoint：paths 里有「还不存在」的新文件', () => {
  it('★ write_file 新建文件时打点在写之前：不存在的路径不该让整批快照失败', async () => {
    const cwd = await tempRepo()
    await writeFile(join(cwd, 'a.txt'), 'a\n')
    const first = await createCheckpoint({ cwd, label: 'before: 新建 b.md', paths: [join(cwd, 'b.md'), join(cwd, 'a.txt')] })
    expect(first.ok).toBe(true)
    expect(first.files).toBe(1) // 只有 a.txt 有内容可拍
    await writeFile(join(cwd, 'b.md'), 'b\n')
    const second = await createCheckpoint({ cwd, label: 'before: 改 a.txt', paths: ['b.md'] })
    expect(second.ok).toBe(true)
    expect(second.files).toBe(1)
  })
})

/**
 * **symlink 别名**（issue #37）：macOS 的 `/var` → `/private/var` 是同一处的两种写法。
 * 工具入参常给逻辑路径而 `process.cwd()` 给物理（或反之）——只做字符串 `relative` 会把路径判成
 * 「界外」并**静默剔除**：文件照常被改，`rewind` 里却没有任何可回退点。
 *
 * 判据在任意平台都用**自造 symlink** 造出这组输入（不依赖 `/var` 的巧合），两种写法各验一遍；
 * 同时验「真界外」仍要出声（不能靠把界外也当成界内来解决）。
 */
describe('createCheckpoint：路径经 symlink 别名（issue #37）', () => {
  it('★ cwd 物理 + path 经别名 / cwd 经别名 + path 物理：两种写法都要真的打点，且都能回退', async () => {
    const { mkdir, readFile, symlink } = await import('node:fs/promises')
    const 物理 = await tempRepo()
    const 别名根 = await tempRepo()
    const 逻辑 = join(别名根, 'link')
    await symlink(物理, 逻辑)
    await mkdir(join(物理, 'sub'), { recursive: true })
    await writeFile(join(物理, 'sub', 'a.txt'), 'v1')

    // ① cwd 物理 + path 逻辑（issue 真机里的第一种）
    const a = await createCheckpoint({ cwd: 物理, label: 'alias-a', paths: [join(逻辑, 'sub', 'a.txt')] })
    expect(a.ok, a.reason).toBe(true)
    expect(a.checkpoint, '经别名的路径必须真的打点').toBeTruthy()
    expect(a.files).toBe(1)

    // ② cwd 逻辑 + path 物理
    await writeFile(join(物理, 'sub', 'a.txt'), 'v2')
    const b = await createCheckpoint({ cwd: 逻辑, label: 'alias-b', paths: [join(物理, 'sub', 'a.txt')] })
    expect(b.ok, b.reason).toBe(true)
    expect(b.checkpoint).toBeTruthy()

    // ③ 真的界外路径：必须 ok:false（不是静默 unchanged）
    const 外 = await createCheckpoint({ cwd: 物理, label: 'outside', paths: ['/etc/hosts'] })
    expect(外.ok, '界外路径丢掉会静默失去回退能力，必须出声').toBe(false)
    expect(外.reason).toContain('工作区之外')

    // ④ 回退到 ① 打的那个点，内容回到 v1（两端写法同一份影子仓库）
    const back = await restoreCheckpoint({ cwd: 物理, checkpoint: a.checkpoint! })
    expect(back.ok).toBe(true)
    expect(await readFile(join(物理, 'sub', 'a.txt'), 'utf8')).toBe('v1')
  })
})
