import { describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { bashTool } from '../../src/agent/tools/bash.ts'
import { scrubbedParentEnv, SENSITIVE_ENV_PATTERNS } from '../../src/agent/env-scrub.ts'
import { backgroundRegistry, resetBackgroundRegistry } from '../../src/agent/background.ts'

async function waitFor(pred: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor 超时')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/**
 * 子进程环境脱敏（spec/sandbox.md 演进「子进程环境」，S-07 / dsh `scrubbedParentEnv()`）。
 *
 * 缺陷对象：bash 前台 `execFile` 与后台 `spawn` **都不传 `env`** ⇒ 子进程继承**完整父环境**
 * （包括 `DALUO_LLM_API_KEY` 这类）。dsh 的纪律：「Never hand untrusted output the ambient environment」。
 */
describe('scrubbedParentEnv（纯函数）', () => {
  it('★ 摘掉 KEY/SECRET/TOKEN/PASSWORD 四类（大小写不敏感）', () => {
    const env = scrubbedParentEnv({
      DALUO_LLM_API_KEY: 'sk-secret',
      MY_SECRET: 's',
      GH_TOKEN: 't',
      DB_PASSWORD: 'p',
      lowercase_key: 'k',
      PATH: '/usr/bin',
    })
    expect(env).not.toHaveProperty('DALUO_LLM_API_KEY')
    expect(env).not.toHaveProperty('MY_SECRET')
    expect(env).not.toHaveProperty('GH_TOKEN')
    expect(env).not.toHaveProperty('DB_PASSWORD')
    expect(env).not.toHaveProperty('lowercase_key')
    expect(env.PATH, '普通变量照旧').toBe('/usr/bin')
  })

  it('不动与「位置/身份」有关的常见变量（否则子命令会坏）', () => {
    const env = scrubbedParentEnv({ HOME: '/h', LANG: 'zh_CN.UTF-8', TMPDIR: '/t', PWD: '/p', SHELL: '/bin/zsh' })
    expect(env).toMatchObject({ HOME: '/h', LANG: 'zh_CN.UTF-8', TMPDIR: '/t', PWD: '/p', SHELL: '/bin/zsh' })
  })

  it('★ 表可审计（每条都带名字与理由），且不是「只挡一个前缀」', () => {
    expect(SENSITIVE_ENV_PATTERNS.length).toBeGreaterThanOrEqual(4)
    for (const p of SENSITIVE_ENV_PATTERNS) expect(p.reason.trim().length, `${p.name} 缺理由`).toBeGreaterThan(0)
  })
})

describe.skipIf(!有可用POSIX壳()) ('★ 真跑：子进程看不到密钥（这才是判据要的性质）', () => {
  it('bash 工具里 printenv 读取不到父进程的 API key，但 PATH 照旧可用', async () => {
    const 旧 = process.env.DALUO_TEST_FAKE_API_KEY
    process.env.DALUO_TEST_FAKE_API_KEY = 'sk-should-not-leak'
    try {
      const out = await bashTool.run({ command: 'echo "key=[$DALUO_TEST_FAKE_API_KEY]" ; echo "path_nonempty=$([ -n "$PATH" ] && echo yes)"' })
      expect(out.kind).toBe('success')
      const text = String(out.kind === 'success' ? out.output : '')
      expect(text, '密钥不得进子进程').toContain('key=[]')
      expect(text).not.toContain('sk-should-not-leak')
      expect(text, 'PATH 要照旧（否则命令全废）').toContain('path_nonempty=yes')
    } finally {
      if (旧 === undefined) delete process.env.DALUO_TEST_FAKE_API_KEY
      else process.env.DALUO_TEST_FAKE_API_KEY = 旧
    }
  }, 20_000)

  it('★ 后台 spawn 的子进程同样读不到父进程的 API key（S-07 第二接线点）', async () => {
    const 旧 = process.env.DALUO_TEST_FAKE_API_KEY
    process.env.DALUO_TEST_FAKE_API_KEY = 'sk-bg-should-not-leak'
    resetBackgroundRegistry()
    try {
      const reg = backgroundRegistry()
      const { taskId } = reg.spawn('echo "key=[$DALUO_TEST_FAKE_API_KEY]" ; echo "path_nonempty=$([ -n "$PATH" ] && echo yes)"')
      await waitFor(() => reg.get(taskId)?.status === 'completed')
      const out = reg.get(taskId)!.output
      expect(out, '密钥不得进后台子进程').toContain('key=[]')
      expect(out).not.toContain('sk-bg-should-not-leak')
      expect(out, 'PATH 要照旧（否则后台命令全废）').toContain('path_nonempty=yes')
    } finally {
      resetBackgroundRegistry()
      if (旧 === undefined) delete process.env.DALUO_TEST_FAKE_API_KEY
      else process.env.DALUO_TEST_FAKE_API_KEY = 旧
    }
  }, 20_000)
})
