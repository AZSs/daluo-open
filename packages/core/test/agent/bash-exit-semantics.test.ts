import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { bashTool } from '../../src/agent/tools/bash.ts'

/**
 * bash 的退出码语义（spec/tools.md 演进「退出码不是布尔」，G2-20）：真跑真命令，
 * 证明「表内命令的否定退出码」不再被呈现成 error result，而表外命令的非零码照旧是 error。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-bash-exit-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('bash 退出码语义（G2-20）', () => {
  it('★ grep 无匹配（exit 1）→ 成功结果 + 语义信封（不是工具故障）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\nbeta\n')
    const out = await bashTool.run({ command: 'grep -n zzz f.txt', cwd: dir })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      expect(out.output).toMatchObject({ exitCode: 1, semantics: 'negative' })
      expect((out.output as { label: string }).label).toContain('无匹配')
    }
  })

  it('grep 有匹配（exit 0）→ 照旧是纯文本结果（零回归）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\nbeta\n')
    const out = await bashTool.run({ command: 'grep -n alpha f.txt', cwd: dir })
    expect(out).toEqual({ kind: 'success', output: '1:alpha' })
  })

  it('grep 真出错（exit 2——文件不存在）→ 仍是 error result（否定语义只覆盖登记的码）', async () => {
    const out = await bashTool.run({ command: 'grep -n zzz /nonexistent-dir-xyz/f.txt' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('exit code: 2')
  })

  it('git diff 有差异（exit 1）→ 成功结果 + 「有差异」标签', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await writeFile(join(dir, 'b.txt'), 'two\n')
    const out = await bashTool.run({ command: 'git diff --no-index --exit-code a.txt b.txt', cwd: dir })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      expect(out.output).toMatchObject({ exitCode: 1, semantics: 'negative' })
      expect((out.output as { label: string }).label).toContain('差异')
    }
  })

  it('表外命令非零码（exit 1）→ 仍按失败报告（保守：不猜）', async () => {
    const out = await bashTool.run({ command: 'exit 1' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('exit code: 1')
  })

  it('超时被杀仍是 error（killed 优先于语义表——超时不是「否定答案」）', async () => {
    const out = await bashTool.run({ command: 'sleep 5', timeoutMs: 150 })
    expect(out.kind).toBe('error')
  }, 10_000)

  it('语义信封保留 stdout/stderr（`diff` 的差异正文不能因为换信封就丢）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await writeFile(join(dir, 'b.txt'), 'two\n')
    const out = await bashTool.run({ command: 'diff a.txt b.txt', cwd: dir })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      const env = out.output as { stdout: string }
      expect(env.stdout).toContain('1c1')
    }
  })
})
