import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { applyEdits } from '../../../src/agent/tools/edit-core.ts'
import { multieditTool } from '../../../src/agent/tools/multiedit.ts'

/** multiedit（spec/multiedit.md）：两阶段原子——阶段1 全量校验+内存 apply（任一失败零写盘），阶段2 顺序写盘。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-multiedit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('applyEdits（纯函数，edit/multiedit 共享引擎）', () => {
  it('多处顺序替换（后一个 old 落在前一个 new 内）', () => {
    const r = applyEdits('const a = 1\n', [
      { old_string: 'const ', new_string: 'let ' },
      { old_string: 'let a', new_string: 'let A' },
    ])
    expect(r).toEqual({ ok: true, text: 'let A = 1\n', count: 2 })
  })

  it('任一 op 失败 → 整体失败（not found / ambiguous / old==new）', () => {
    expect(applyEdits('const a = 1\n', [{ old_string: 'const ', new_string: 'let ' }, { old_string: 'NOPE', new_string: 'x' }]).ok).toBe(false)
    expect(applyEdits('a a a\n', [{ old_string: 'a', new_string: 'b' }]).ok).toBe(false) // ambiguous
    expect(applyEdits('a\n', [{ old_string: 'a', new_string: 'a' }]).ok).toBe(false) // old==new
  })

  it('replace_all 替换全部', () => {
    expect(applyEdits('a a a\n', [{ old_string: 'a', new_string: 'b', replace_all: true }])).toEqual({ ok: true, text: 'b b b\n', count: 3 })
  })
})

describe('multieditTool 两阶段原子', () => {
  it('2 文件 3 处成功 → 全部写盘', async () => {
    const dir = await tempDir()
    const f1 = join(dir, 'a.ts')
    const f2 = join(dir, 'b.ts')
    await writeFile(f1, 'const a = 1\n', 'utf8')
    await writeFile(f2, 'const b = 2\n', 'utf8')
    const out = await multieditTool.run({
      edits: [
        { path: f1, old_string: 'const a', new_string: 'let a' },
        { path: f2, old_string: 'const b', new_string: 'let b' },
        { path: f1, old_string: 'let a', new_string: 'let A' }, // 同文件第二处
      ],
    })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') expect(out.output).toContain('3 处替换') // 同文件多 edit count 累积
    await expect(readFile(f1, 'utf8')).resolves.toBe('let A = 1\n')
    await expect(readFile(f2, 'utf8')).resolves.toBe('let b = 2\n')
  })

  it('某文件某 op 失败 → 所有文件零写入（决定性断言）', async () => {
    const dir = await tempDir()
    const f1 = join(dir, 'a.ts')
    const f2 = join(dir, 'b.ts')
    await writeFile(f1, 'const a = 1\n', 'utf8')
    await writeFile(f2, 'const b = 2\n', 'utf8')
    const out = await multieditTool.run({
      edits: [
        { path: f1, old_string: 'const a', new_string: 'let a' },
        { path: f2, old_string: 'NOPE', new_string: 'x' }, // 失败
      ],
    })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('b.ts')
    // 零写盘：两个文件都保持原样（含 f1 的已内存 apply 的部分）
    await expect(readFile(f1, 'utf8')).resolves.toBe('const a = 1\n')
    await expect(readFile(f2, 'utf8')).resolves.toBe('const b = 2\n')
  })

  it('缺 path/old_string/new_string → error；空 edits → error', async () => {
    expect(await multieditTool.run({ edits: [{ old_string: 'a', new_string: 'b' }] })).toMatchObject({ kind: 'error' })
    expect(await multieditTool.run({ edits: [] })).toMatchObject({ kind: 'error' })
  })
})
