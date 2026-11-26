import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { bashTool } from '../../src/agent/tools/bash.ts'
import { interpretNonZeroExit } from '../../src/agent/command-semantics.ts'

/**
 * bash 的退出码语义（spec/tools.md 演进「退出码不是布尔」，G2-20）：真跑真命令，
 * 证明「表内命令的否定退出码」不再被呈现成 error result，而表外命令的非零码照旧是 error。
 *
 * **元数据为什么在 `exitSemantics` 而不是正文形状里**（2026-09-21 自审抓出的真洞）：
 * 正文会过 dispatch 的结果预算（超限换 stub / 内联省略），挂在正文上的结构化标记会被冲掉，
 * 判定器于是把「答案是否定」重新看成「不是 error ⇒ 通过」。语义必须落在**不过预算**的字段上。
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

describe.skipIf(!有可用POSIX壳()) ('bash 退出码语义（G2-20）', () => {
  it('★ grep 无匹配（exit 1）→ 成功结果 + 语义信封（不是工具故障）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\nbeta\n')
    const out = await bashTool.run({ command: 'grep -n zzz f.txt', cwd: dir })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') {
      expect(out.exitSemantics).toMatchObject({ code: 1 })
      expect(out.exitSemantics?.label).toContain('无匹配')
      expect(String(out.output)).toContain('无匹配') // 正文里也有人话（模型直接读得到）
      expect(String(out.output)).toContain('exit 1')
    }
  })

  it('grep 有匹配（exit 0）→ 照旧是纯文本结果（零回归）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\nbeta\n')
    const out = await bashTool.run({ command: 'grep -n alpha f.txt', cwd: dir })
    expect(out).toMatchObject({ kind: 'success', output: '1:alpha' })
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
      expect(out.exitSemantics?.code).toBe(1)
      expect(out.exitSemantics?.label).toContain('差异')
    }
  })

  it('表内其余命令真跑：「[ 」/「test」条件为假（POSIX 自带，不依赖 rg/git 装没装）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\n')
    for (const command of ['[ -f /nonexistent-xyz ]', 'test -f /nonexistent-xyz']) {
      const out = await bashTool.run({ command, cwd: dir })
      expect(out.kind, command).toBe('success')
      if (out.kind === 'success') expect(out.exitSemantics?.code, command).toBe(1)
    }
  })

  it('find 的 1 不登记（歧义码）→ 仍按失败报告', async () => {
    const out = await bashTool.run({ command: 'find /nonexistent-xyz -name x' })
    expect(out.kind).toBe('error')
  })

  it('表外命令非零码（exit 1）→ 仍按失败报告（保守：不猜）', async () => {
    const out = await bashTool.run({ command: 'exit 1' })
    expect(out.kind).toBe('error')
    if (out.kind === 'error') expect(out.message).toContain('exit code: 1')
  })

  it('★ `false && grep …`（短路）→ 真跑时也**不**判否定（对模型不可以说反话）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'f.txt'), 'alpha\n')
    const out = await bashTool.run({ command: 'false && grep -n zzz f.txt', cwd: dir })
    expect(out.kind).toBe('error')
  })

  it('★ 工具描述里点名的程序必须在语义表内（描述是模型可见面，说假话与漏判同样有害）', async () => {
    const 描述 = bashTool.description
    const 点名 = [...描述.matchAll(/`?(grep|egrep|fgrep|rg|find|diff|test|\[\[?|git grep)`?/g)].map((m) => m[1]!)
    expect(点名.length, '描述里应当至少点名一个程序（否则本判据是空集上的真命题）').toBeGreaterThan(0)
    for (const 程序 of new Set(点名)) {
      // 「别当故障重试」这句话只对**表内**成立的程序说。find 的 1 是歧义码、不在表内 ⇒ 描述里不许出现它。
      expect(interpretNonZeroExit(`${程序} x`, 1).class, `描述点名了 ${程序}，但它不在语义表里`).toBe('negative')
    }
  })

  it('超时被杀仍是 error（killed 优先于语义表——超时不是「否定答案」）', async () => {
    const out = await bashTool.run({ command: 'sleep 5', timeoutMs: 150 })
    expect(out.kind).toBe('error')
  }, 10_000)

  it('否定结果保留 stdout/stderr（`diff` 的差异正文不能因为改形态就丢）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await writeFile(join(dir, 'b.txt'), 'two\n')
    const out = await bashTool.run({ command: 'diff a.txt b.txt', cwd: dir })
    expect(out.kind).toBe('success')
    if (out.kind === 'success') expect(String(out.output)).toContain('1c1')
  })
})
