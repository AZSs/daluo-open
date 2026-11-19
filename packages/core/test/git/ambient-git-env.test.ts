import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

import { createGitCommitTool } from '../../src/agent/tools/git-commit.ts'
import { readGitFacts } from '../../src/git/facts.ts'
import { GIT_LOCATION_ENV, gitSpawnEnv } from '../../src/git/spawn-env.ts'

/**
 * daluo 的 git 面读的必须是**项目目录自己的那个仓库**，而不是调用方 env 指定的那个
 * （spec/web-git.md 演进节；实现见 `core/src/git/spawn-env.ts`）。
 *
 * 事故来源是同一个形状：`.husky/pre-commit` 下跑测试时，git 把 `GIT_INDEX_FILE`（`git commit <路径>`
 * 导出**绝对路径**）导给钩子，临时仓库里的 `git add/commit` 于是读写本仓索引 ⇒
 * `invalid object … for 'a.txt'` / `Error building trees`。测试侧由 `test/vitest-setup.ts` 清理，
 * 产品侧由 `gitSpawnEnv()` 清理——**这两条都是这一笔要钉住的**。
 *
 * 判别物用**两个仓库各写不同名字的文件**：外来变量一旦生效，读到的就是另一个仓库的事实，
 * 断言（`changed` 的路径集合 / 提交落在谁的 HEAD 上）立刻不成立。
 */

const dirs: string[] = []
const exec = promisify(execFile)
afterEach(async () => {
  // `maxRetries`：临时仓库的清理会与**还没完全退出的 git 进程**竞态——并发全量下实测撞过
  // `ENOTEMPTY: rmdir .../.git/ai`（单跑不出现）。Node 的 rm 对 EBUSY/ENOTEMPTY/EPERM 有退避重试，正是这个用途。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5 })))
  dirs.length = 0
})

/** 建一个真仓库：提交 `seed.txt`，然后**新增并暂存** `name`（于是 `changed` 恰好只有它、状态是 `A`）。 */
async function repo(name: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-ambient-')))
  dirs.push(dir)
  await exec('git', ['init', '-q', dir])
  await exec('git', ['-C', dir, 'config', 'user.email', 't@t'])
  await exec('git', ['-C', dir, 'config', 'user.name', 't'])
  await writeFile(join(dir, 'seed.txt'), 'seed\n')
  await exec('git', ['-C', dir, 'add', 'seed.txt'])
  await exec('git', ['-C', dir, 'commit', '-qm', 'init'])
  await writeFile(join(dir, name), `${name}\n`)
  await exec('git', ['-C', dir, 'add', name])
  return dir
}

/** 只在这段调用期间把外来变量放进 `process.env`（**用完还原**，否则会污染同进程里别的用例）。 */
async function withAmbientEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map(Object.keys(vars).map((k) => [k, process.env[k]]))
  Object.assign(process.env, vars)
  try {
    return await fn()
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const 路径集 = (facts: Awaited<ReturnType<typeof readGitFacts>>): string[] => facts.changed.map((f) => f.path).sort()

describe('git 面不吃上层 git 传来的定位变量', () => {
  it('★ 纯函数：清单里的每个变量都被摘掉（**先把它们真的塞进 env**，否则这条是空转）', () => {
    const saved = new Map(GIT_LOCATION_ENV.map((k) => [k, process.env[k]]))
    try {
      for (const k of GIT_LOCATION_ENV) process.env[k] = '/farben/elsewhere'
      process.env.GIT_TERMINAL_PROMPT = 'keep-me'
      const env = gitSpawnEnv({ GIT_OPTIONAL_LOCKS: '0' })
      for (const k of GIT_LOCATION_ENV) expect(env[k], `${k} 必须被摘掉`).toBeUndefined()
      expect(env.GIT_TERMINAL_PROMPT, '不决定仓库在哪的变量不该被顺手摘').toBe('keep-me')
      expect(env.GIT_OPTIONAL_LOCKS, '调用方要加的照旧叠上去').toBe('0')
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      delete process.env.GIT_TERMINAL_PROMPT
      delete process.env.GIT_OPTIONAL_LOCKS
    }
  })

  it('★ 外来 GIT_DIR：`readGitFacts` 读的仍是项目自己的仓库（另一仓库故意有别的变更）', async () => {
    const 甲 = await repo('a.txt')
    const 乙 = await repo('b.txt')
    const facts = await withAmbientEnv({ GIT_DIR: join(乙, '.git') }, () => readGitFacts(甲))
    expect(路径集(facts), '读到的必须是甲仓库的变更').toEqual(['a.txt'])
    // git 的 --show-toplevel 在 Windows 报正斜杠，realpath 给反斜杠：比较前统一（POSIX 恒等）。
    expect(facts.root?.split('\\').join('/'), '仓库根也必须是甲').toBe(甲.split('\\').join('/'))
    expect(facts.changed[0]?.index, '甲这边 a.txt 是已暂存的新文件').toBe('A')
  })

  it('★ 外来 GIT_INDEX_FILE（钩子给的绝对路径）：变更清单仍按项目自己的索引算', async () => {
    const 甲 = await repo('a.txt')
    const 乙 = await repo('b.txt')
    const facts = await withAmbientEnv({ GIT_INDEX_FILE: join(乙, '.git', 'index') }, () => readGitFacts(甲))
    expect(路径集(facts)).toEqual(['a.txt'])
    expect(facts.changed[0]?.index).toBe('A')
  })

  it('★ 外来 GIT_DIR：`git_commit` 提交进的是项目仓库，另一个仓库的 HEAD 一动不动', async () => {
    const 甲 = await repo('a.txt')
    const 乙 = await repo('b.txt')
    await writeFile(join(甲, 'mine.ts'), 'x\n')
    const tool = createGitCommitTool({ cwd: 甲 })
    const out = await withAmbientEnv({ GIT_DIR: join(乙, '.git') }, () =>
      tool.run({ cwd: 甲, message: 'feat: mine（ambient）', paths: ['mine.ts'], sessionWrittenPaths: ['mine.ts'] }) as Promise<{ kind: string; message?: string }>,
    )
    expect(out.kind, `提交该成功：${out.message ?? ''}`).toBe('success')
    const { stdout: 甲的头 } = await exec('git', ['-C', 甲, 'log', '-1', '--name-only', '--pretty=%s'])
    expect(String(甲的头), '提交要落在项目的 HEAD 上').toContain('feat: mine（ambient）')
    expect(String(甲的头)).toContain('mine.ts')
    const { stdout: 乙的头 } = await exec('git', ['-C', 乙, 'log', '-1', '--pretty=%s'])
    expect(String(乙的头).trim(), '另一个仓库不许被写').toBe('init')
  })
})

/**
 * issue #61：git 子进程会执行仓库自己的 hooks（`.husky/pre-commit` 等）——不可信仓库的 hook
 * 能直接读到父进程里的 `DALUO_LLM_API_KEY` 这类变量。bash 路径早已脱敏（`env-scrub.ts`），git 路径没有。
 */
describe('git 子进程环境脱敏（issue #61）', () => {
  it('★ 纯函数：敏感变量被摘掉，其余照旧（GIT_* 定位变量仍摘）', () => {
    const saved = new Map([['MY_SECRET', process.env.MY_SECRET], ['MY_API_KEY', process.env.MY_API_KEY], ['MY_TOKEN', process.env.MY_TOKEN], ['SAFE_VAR', process.env.SAFE_VAR]])
    try {
      Object.assign(process.env, { MY_SECRET: '1', MY_API_KEY: 'k', MY_TOKEN: 't', SAFE_VAR: 'ok' })
      const env = gitSpawnEnv()
      expect(env.MY_SECRET).toBeUndefined()
      expect(env.MY_API_KEY).toBeUndefined()
      expect(env.MY_TOKEN).toBeUndefined()
      expect(env.SAFE_VAR, '非敏感变量不该被顺手摘').toBe('ok')
      expect(env.GIT_DIR ?? '').toBe('')
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  })

  it('★ 真仓库真 hook：pre-commit hook 读不到父进程密钥', async () => {
    const dir = await repo('secret-probe.txt')
    const 证据 = join(dir, 'hook-env.txt')
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, `#!/bin/sh
{ echo "MY_SECRET=\${MY_SECRET:-}"; echo "MY_API_KEY=\${MY_API_KEY:-}"; echo "SAFE_VAR=\${SAFE_VAR:-}"; } > '${证据}'
`)
    await chmod(hook, 0o755)
    const tool = createGitCommitTool({ cwd: dir })
    const out = await withAmbientEnv({ MY_SECRET: '1', MY_API_KEY: 'k', SAFE_VAR: 'ok' }, () =>
      tool.run({ cwd: dir, message: 'feat: hook env', paths: ['secret-probe.txt'], sessionWrittenPaths: ['secret-probe.txt'] }) as Promise<{ kind: string; message?: string }>,
    )
    expect(out.kind, `提交该成功：${out.message ?? ''}`).toBe('success')
    const 读到 = await readFile(证据, 'utf8')
    expect(读到).not.toContain('MY_SECRET=1')
    expect(读到).not.toContain('MY_API_KEY=k')
    expect(读到, '非敏感变量照旧传给 hook（别一刀切）').toContain('SAFE_VAR=ok')
  })
})
