import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { editTool } from '../../../src/agent/tools/edit.ts'

/** edit 工具（spec/edit-tool.md）：简单精确替换（old_string 唯一），真实文件。read-first 门在 dispatch 层（另测）。 */

const dirs: string[] = []
async function tempFile(content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-edit-'))
  dirs.push(dir)
  const file = join(dir, 'code.ts')
  await writeFile(file, content, 'utf8')
  return file
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('editTool 替换行为', () => {
  it('唯一 old_string 替换成功（文件内容更新）', async () => {
    const file = await tempFile('const a = 1\n// TARGET\nexport const b = 2\n')
    const result = await editTool.run({ path: file, old_string: '// TARGET', new_string: '// CHANGED' })
    expect(result.kind).toBe('success')
    await expect(readFile(file, 'utf8')).resolves.toBe('const a = 1\n// CHANGED\nexport const b = 2\n')
  })

  it('old_string 出现 0 次 → error not found', async () => {
    const file = await tempFile('const a = 1\n')
    const result = await editTool.run({ path: file, old_string: '// NOPE', new_string: 'x' })
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toMatch(/not found|不存在/i)
  })

  it('old_string 出现 2 次且非 replace_all → error ambiguous', async () => {
    const file = await tempFile('const x = 1\nconst y = 2\n')
    const result = await editTool.run({ path: file, old_string: 'const ', new_string: 'let ' })
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toMatch(/ambiguous|出现/i)
  })

  it('replace_all 替换全部出现', async () => {
    const file = await tempFile('const a = 1\nconst b = 2\n')
    const result = await editTool.run({ path: file, old_string: 'const ', new_string: 'let ', replace_all: true })
    expect(result.kind).toBe('success')
    await expect(readFile(file, 'utf8')).resolves.toBe('let a = 1\nlet b = 2\n')
  })

  it('文件不存在 → error result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-edit-miss-'))
    dirs.push(dir)
    const result = await editTool.run({ path: join(dir, 'nope.ts'), old_string: 'a', new_string: 'b' })
    expect(result.kind).toBe('error')
  })
})
