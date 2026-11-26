import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { bashTool, readFileTool, writeFileTool } from '../../../src/agent/tools/index.ts'
import { 有可用POSIX壳 } from '../../helpers/posix-shell.ts'

/** 真实工具集 v1（spec/tools.md）：真实临时文件/子进程，失败 → error result 不 throw。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-tools-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('read_file', () => {
  it('读存在的文件返回内容', async () => {
    const dir = await tempDir()
    const file = join(dir, 'a.txt')
    await writeFile(file, 'HELLO', 'utf8')

    const result = await readFileTool.run({ path: file })
    expect(result).toMatchObject({ kind: 'success', output: 'HELLO' })
  })

  it('读不存在文件 → error result（不 throw）', async () => {
    const result = await readFileTool.run({ path: join(await tempDir(), 'nope.txt') })
    expect(result.kind).toBe('error')
  })

  it('缺 path → error result', async () => {
    const result = await readFileTool.run({})
    expect(result.kind).toBe('error')
  })
})

describe('write_file', () => {
  it('写文件后可读到', async () => {
    const dir = await tempDir()
    const file = join(dir, 'out.txt')

    const result = await writeFileTool.run({ path: file, content: '内容' })
    expect(result.kind).toBe('success')
    await expect(readFile(file, 'utf8')).resolves.toBe('内容')
  })

  it('自动建父目录', async () => {
    const dir = await tempDir()
    const file = join(dir, 'sub', 'deep', 'out.txt')

    const result = await writeFileTool.run({ path: file, content: 'x' })
    expect(result.kind).toBe('success')
    await expect(readFile(file, 'utf8')).resolves.toBe('x')
  })

  it('缺 content → error result（不静默写空文件）', async () => {
    const result = await writeFileTool.run({ path: join(await tempDir(), 'x.txt') })
    expect(result.kind).toBe('error')
  })

  it('空 content（合法）→ 写空文件', async () => {
    const dir = await tempDir()
    const file = join(dir, 'empty.txt')

    const result = await writeFileTool.run({ path: file, content: '' })
    expect(result.kind).toBe('success')
    await expect(readFile(file, 'utf8')).resolves.toBe('')
  })
})

describe('bash', () => {
  // Windows 上 bash 由 WSL 提供，其 stdout 在非交互子进程里拿不到（POSIX 上恒真）；
  // 能跑的前提见 helpers/posix-shell.ts。
  it.skipIf(!有可用POSIX壳())('echo 返回 stdout', async () => {
    const result = await bashTool.run({ command: 'echo hello-bash' })
    expect(result).toMatchObject({ kind: 'success', output: 'hello-bash' })
  })

  it('非零 exit → error result', async () => {
    const result = await bashTool.run({ command: 'exit 3' })
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toContain('3')
  })

  it('缺 command → error result', async () => {
    const result = await bashTool.run({})
    expect(result.kind).toBe('error')
  })

  it('超时 → error result（killed）', async () => {
    const result = await bashTool.run({ command: 'sleep 5', timeoutMs: 200 })
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toMatch(/killed|timeout/i)
  })
})
