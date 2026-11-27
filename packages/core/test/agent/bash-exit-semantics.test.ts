import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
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
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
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

/**
 * **退出事实的三分类**（`U-10`，2026-11-27 真机探针）。
 *
 * 第一版只看 `e.code !== undefined` 就打 `exit code: …`，于是三种**完全不同**的情况写成同一句话，
 * 而且都像「命令跑了但失败了」：
 *
 * | 真实情况 | 第一版文案 | 模型会怎么想 |
 * |---|---|---|
 * | 命令**根本没起来**（cwd 不存在 / 不是目录 / ARG_MAX） | `exit code: ENOENT` | 「命令写错了」——不会想到是 cwd |
 * | 被信号杀死（OOM / 段错误 / `kill`） | `exit code: null` | 看不到信号名，重试只会再死 |
 * | 正常退出但码非 0 | `exit code: N` | ✅ 这个才是对的 |
 */
describe('[AC-2] 退出事实三分类（U-10）', () => {
  const 跑 = async (input: Record<string, unknown>): Promise<{ kind: string; message?: string }> => {
    const r = await bashTool.run(input as never)
    return { kind: r.kind, ...(r.kind === 'error' ? { message: r.message } : {}) }
  }

  it('★ cwd 不存在 ⇒ 说「命令没能启动（ENOENT）」并点出 cwd，不是「exit code: ENOENT」', async () => {
    const r = await 跑({ command: 'pwd', cwd: join(tmpdir(), 'daluo-不存在-xyz') })
    expect(r.kind).toBe('error')
    expect(r.message, '不许伪装成退出码').not.toContain('exit code')
    expect(r.message).toContain('没能启动')
    expect(r.message, '要点出该查什么').toMatch(/cwd|目录/)
    expect(r.message).toContain('ENOENT')
  })

  it('★ cwd 是文件 ⇒ ENOTDIR 同样归类为「没能启动」', async () => {
    const 文件 = join(mkdtempSync(join(tmpdir(), 'daluo-cwd-')), 'a.txt')
    writeFileSync(文件, 'x', 'utf8')
    const r = await 跑({ command: 'pwd', cwd: 文件 })
    expect(r.kind).toBe('error')
    expect(r.message).not.toContain('exit code')
    expect(r.message).toContain('ENOTDIR')
  })

  it('★ 被信号杀死 ⇒ 报**信号名**（不是 `exit code: null`）', async () => {
    const r = await 跑({ command: 'kill -9 $$' })
    expect(r.kind).toBe('error')
    expect(r.message, '不许出现 null 当退出码').not.toContain('exit code: null')
    expect(r.message, '★ 要能看到是哪个信号').toContain('SIGKILL')
  })

  it('对照组：真正的非零退出码仍写 `exit code: N`（别把这条修成一律不提）', async () => {
    const r = await 跑({ command: 'exit 3' })
    expect(r.kind).toBe('error')
    expect(r.message).toContain('exit code: 3')
  })
})

/**
 * **多字节字符不许在 chunk 边界被切断**（`U-10`，2026-11-27 真机探针）。
 *
 * 第一版对每个 `Buffer` chunk 直接 `toString()` —— 一个 CJK 字符 3 字节、emoji 4 字节，
 * 被切在两个 chunk 之间时**两边都解成 U+FFFD**，是**静默数据损坏**（输出看着像文本，其实变了）。
 * 实测：30 万个「中」字的输出里出现 70 个替换符。`StringDecoder` 会把不完整的多字节尾巴留到下一个
 * chunk —— 这是它存在的全部理由，不是优化。
 */
describe('[AC-4] 多字节输出不被 chunk 边界切断（U-10）', () => {
  it('★ 30 万个「中」字：一个替换符都不许有', async () => {
    const r = await bashTool.run({ command: `node -e "process.stdout.write('中'.repeat(300000))"` })
    expect(r.kind).toBe('success')
    const 文本 = r.kind === 'success' ? String(r.output) : ''
    expect(文本.length, '长度要对得上（300000 字符）').toBe(300000)
    expect((文本.match(/\ufffd/gu) ?? []).length, '★ 有替换符 = 数据损坏').toBe(0)
  }, 60_000)
})

/**
 * **接线判据**（第三轮审查 P1-C）：`interpretNonZeroExit` 的 stderr 参数**必须真的从命令结果来** ——
 * 函数体测得再细，调用点没传 stderr 就等于没修。这条走**真 `bashTool.run`**，钉住 `bash.ts` 那条接线。
 */
describe('[AC-9] 接线：stderr 真的进了退出码判定（U-10 三轮）', () => {
  it('★ 非 git 目录里 `git diff --quiet` ⇒ error（不是「有差异」）', async () => {
    const 非仓 = mkdtempSync(join(tmpdir(), 'daluo-notrepo-'))
    const r = await bashTool.run({ command: 'git diff --quiet --exit-code HEAD -- .', cwd: 非仓 })
    expect(r.kind, '★ 命令根本没跑成，不许说成「有差异」').toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('error:')
  })

  it('对照组：真空仓里有未提交改动 ⇒ 仍是「有差异」（否定答案，不是失败）', async () => {
    const 仓 = mkdtempSync(join(tmpdir(), 'daluo-repo-'))
    execFileSync('git', ['init', '-q'], { cwd: 仓 })
    writeFileSync(join(仓, 'a.txt'), 'x', 'utf8')
    execFileSync('git', ['add', '.'], { cwd: 仓 })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'c'], { cwd: 仓 })
    writeFileSync(join(仓, 'a.txt'), 'y', 'utf8')
    const r = await bashTool.run({ command: 'git diff --quiet', cwd: 仓 })
    expect(r.kind, '★ 有差异是答案不是故障').toBe('success')
    if (r.kind === 'success') expect((r as { exitSemantics?: { code?: number } }).exitSemantics?.code).toBe(1)
  })
})

/**
 * **cwd 被覆盖要如实说一句**（第三轮审查 P1）：policy 把执行基点钉在会话目录（`G3-43`），
 * 模型传的 `cwd` 一律被覆盖 —— 但**一声不响**地覆盖会让它以为命令跑在 `/tmp/x`，实际落在别处
 * （`bash({command:'> f', cwd:'/tmp/x'})` 会静默写到会话目录）。
 */
describe('[AC-12] cwd 被覆盖要说出来（U-10 三轮）', () => {
  it('★ policy 注入的记录 + bash 的提示：两档都要有', async () => {
    const { createPolicy } = await import('../../src/agent/policy.ts')
    for (const profile of ['workspace', 'danger-full'] as const) {
      const p = createPolicy({ cwd: '/tmp', profile })
      const out = p({
        toolCallId: 'c1', toolName: bashTool.name, meta: { shell: true, readOnly: false }, mode: 'normal',
        input: { command: 'pwd', cwd: '/tmp/elsewhere' }, 工作目录: '/tmp',
      })
      expect(out.kind, `${profile} 应放行`).toBe('allow')
      if (out.kind !== 'allow') continue
      expect((out.input as Record<string, unknown>).cwd, '执行基点归会话').toBe('/tmp')
      expect((out.input as Record<string, unknown> | undefined)?.cwd被覆盖, '要记住模型原本想在哪跑').toBe('/tmp/elsewhere')
      const r = await bashTool.run(out.input as Record<string, unknown>)
      const 正文 = r.kind === 'success' ? String(r.output) : String(r.message)
      expect(正文, '★ 结果里要如实说「被覆盖」').toContain('已被**会话工作目录**覆盖')
    }
  }, 60_000)

  it('对照组：cwd 与会话一致时**不许**冒出提示（零噪音）', async () => {
    const { createPolicy } = await import('../../src/agent/policy.ts')
    const p = createPolicy({ cwd: '/tmp', profile: 'workspace' })
    const out = p({
      toolCallId: 'c1', toolName: bashTool.name, meta: { shell: true, readOnly: false }, mode: 'normal',
      input: { command: 'pwd', cwd: '/tmp' }, 工作目录: '/tmp',
    })
    if (out.kind !== 'allow') return
    const r = await bashTool.run(out.input as Record<string, unknown>)
    const 正文 = r.kind === 'success' ? String(r.output) : String(r.message)
    expect(正文).not.toContain('已被**会话工作目录**覆盖')
  }, 60_000)
})

// **`U-29` 跨工具契约冲突**：`bash cat` 与 `read_file` 看到的必须是**同一份内容**
// （除已知的尾部空行 —— 那是「剥尾换行」的固有代价，已写进 `renderOutput` 的注释）。
// 原来 `renderOutput` 用 `stdout.trim()`，把**前导空白**也吃了 ⇒ 模型照 cat 抄 `old_string` 会失配。
describe('[AC-49] `cat` 与 read_file 看到同一份内容（U-29）', () => {
  it('★ 前导空白与行内制表符**不许被吃掉**', async () => {
    if (!有可用POSIX壳()) return
    const dir = mkdtempSync(join(tmpdir(), 'daluo-cat-'))
    const f = join(dir, 'a.txt')
    writeFileSync(f, '  lead\n\tmid\n')
    const b = await bashTool.run({ command: `cat ${f}` })
    expect(b.kind).toBe('success')
    const 文 = String(b.kind === 'success' ? b.output : '')
    expect(文, '★ 第一版给 "lead\\n\\tmid"（前导空白被 trim 掉）').toContain('  lead')
    expect(文).toContain('\tmid')
  }, 30_000)
})
