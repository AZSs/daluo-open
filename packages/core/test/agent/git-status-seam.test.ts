import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

/**
 * `env.gitStatus` 这个接缝的**生产者**（spec/web-git.md）：接缝一直是「声明了、没人填」——
 * `request-step` 会把 `isGit` 与那行状态推进提示词，但 CLI/server 谁都没算过它
 * ⇒ 模型从来没收到过 git 上下文（跑遍全仓只有声明与消费，没有生产）。
 *
 * 判据是**端到端**的：真仓库 + mock LLM，看**真发出去的 system** 里有没有那行。
 * 在旧代码下这条必红（没有生产者 ⇒ 永远没有那行）——这正是它存在的意义。
 */

const dirs: string[] = []
afterEach(async () => {
  // `maxRetries`：清理会与**还没完全退出的 git 进程**竞态（临时仓库里的 `.git/` 还在被写）——
  // 并发全量下实测撞过 `ENOTEMPTY: rmdir …/.git/ai`。Node 的 rm 对 EBUSY/ENOTEMPTY/EPERM
  // 有退避重试，正是这个用途。同形先例：`test/git/ambient-git-env.test.ts:33`。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** 一个真仓库：已提交 a.txt，随后改它（留一处未提交改动）。 */
async function dirtyRepo(): Promise<string> {
  const dir = await tempDir('daluo-gitseam-')
  const run = (args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  run(['init', '-q', '.'])
  run(['config', 'user.email', 't@example.com'])
  run(['config', 'user.name', 't'])
  await writeFile(join(dir, 'a.txt'), 'a\n')
  run(['add', '-A'])
  run(['commit', '-qm', 'init'])
  await writeFile(join(dir, 'a.txt'), 'a\nb\n')
  return dir
}

/**
 * 记录请求里 system 与**动态 context**的 mock LLM。
 * 注意 git 那行走的是**动态 context 块**（`injectUserContext` 的 kind=workspace，逐轮注入），
 * 不是静态 system——静态前缀要字节稳定，git 状态会变（第一版判据只看 system，三条全红才看清这一点）。
 */
function recordingLlm(): { llm: LlmClient; systems: string[]; requests: string[] } {
  const systems: string[] = []
  const requests: string[] = []
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string)
    const sys = body.messages.find((m: { role: string }) => m.role === 'system')
    systems.push(sys?.content ?? '')
    requests.push(JSON.stringify(body.messages))
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), systems, requests }
}

/** 真发出去的那一份请求体（system + 注入的 context 都在里面）。 */
async function requestFor(input: { cwd: string; gitStatus?: string }): Promise<{ system: string; all: string }> {
  const logFile = join(await tempDir('daluo-gitseam-log-'), 's.jsonl')
  const decision = new Context()
  const { llm, systems, requests } = recordingLlm()
  try {
    await new AgentRunner().run({ prompt: '你好', sessionId: 's1', logFile, llm, decision, env: input })
    return { system: systems[0] ?? '', all: requests[0] ?? '' }
  } finally {
    await decision.fiber.dispose()
  }
}

describe.skipIf(!hasGit())('gitStatus 接缝的生产者（真仓库 + 真 system 提示词）', () => {
  it('★ 给了 cwd 就现读一次：请求里出现分支与未提交改动（旧代码必红：没人生产）', async () => {
    const dir = await dirtyRepo()
    const { system, all } = await requestFor({ cwd: dir })
    expect(all, '分支那行').toContain('git：分支 ')
    expect(all, '变更清单要带上去（模型据此知道工作区不干净）').toContain('未提交改动 1 个文件')
    expect(all).toContain('已改 a.txt')
    expect(system, '工作目录/平台这些仍在静态 system 里').toContain(dir)
    // 静态前缀要**字节稳定**：git 会变 ⇒ 它只准出现在逐轮注入的 context 里，不进 system（否则每轮前缀都变）。
    // 判据认的是**只有 formatGitStatus 会吐的签名**（`git：分支 `）——第一版拿「未提交改动」当签名，
    // 结果被静态提示词里那句「覆盖未提交改动」（破坏性操作举例）**误报**（判据自己先红了一次）。
    expect(system, 'git 状态不进静态 system').not.toContain('git：分支 ')
  })

  it('★ 不是仓库：一个字都不塞（与「没接」一样安静，不是报错）', async () => {
    const plain = await tempDir('daluo-norepo-')
    const { all } = await requestFor({ cwd: plain })
    expect(all).not.toContain('git：分支 ')
    expect(all).not.toContain('工作区干净')
  })

  it('★ 显式传入仍然优先（调用方/测试覆盖不被现读盖掉）', async () => {
    const dir = await dirtyRepo()
    const { all } = await requestFor({ cwd: dir, gitStatus: '自定义 git 行' })
    expect(all).toContain('自定义 git 行')
    expect(all).not.toContain('git：分支 ')
  })
})
