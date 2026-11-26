import { describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { bashTool } from '../../src/agent/tools/bash.ts'
import { scrubbedParentEnv, SENSITIVE_ENV_PATTERNS, 沙箱内npm环境 } from '../../src/agent/env-scrub.ts'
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

/**
 * issue #63：四类名字模式漏掉常见凭据形态（`GITHUB_PAT` / `NPM_CONFIG__AUTH` / `CREDENTIALS` /
 * 值里带 `user:pass@` 的 `DATABASE_URL`）。补模式时**必须**有「不得误伤」的反例（`PATH` /
 * `AUTHORIZED_KEYS_PATH`）。
 */
describe('环境脱敏：扩展模式（issue #63）', () => {
  it('★ PAT / CREDENTIAL / AUTH 系被摘（含 NPM 风格的 `NPM_CONFIG__AUTH`）', () => {
    const env = scrubbedParentEnv({
      GITHUB_PAT: 'ghp_x',
      GH_PAT: 'x',
      NPM_CONFIG__AUTH: 'a',
      CREDENTIALS: 'c',
      BASIC_AUTH: 'b',
      PATH: '/usr/bin',
      ALLOWED_HOSTS: 'example.com',
    })
    for (const 键 of ['GITHUB_PAT', 'GH_PAT', 'NPM_CONFIG__AUTH', 'CREDENTIALS', 'BASIC_AUTH']) {
      expect(env, `${键} 必须被摘`).not.toHaveProperty(键)
    }
    expect(env.PATH, 'PATH 不许被 PAT 模式误伤').toBe('/usr/bin')
    expect(env.ALLOWED_HOSTS, 'AUTH 边界不许误伤普通变量').toBe('example.com')
  })

  it('★ 值里带 `user:pass@` 的 URL 也摘（名字不带敏感词：DATABASE_URL / REDIS_URL）', () => {
    const env = scrubbedParentEnv({
      DATABASE_URL: 'postgres://app:s3cret@db.internal:5432/app',
      REDIS_URI: 'redis://user:pass@cache:6379/0',
      REDIS_URL: 'redis://localhost:6379',
    })
    expect(env).not.toHaveProperty('DATABASE_URL')
    expect(env).not.toHaveProperty('REDIS_URI')
    expect(env.REDIS_URL, '无凭据的 URL 照旧').toBe('redis://localhost:6379')
  })

  it('显式放行照旧（`DALUO_BASH_ENV_PASSTHROUGH`）', () => {
    const env = scrubbedParentEnv({ GITHUB_PAT: 'g', DALUO_BASH_ENV_PASSTHROUGH: 'GITHUB_PAT' })
    expect(env.GITHUB_PAT).toBe('g')
  })
})

/**
 * **沙箱内的 npm 环境修正**（2026-11-27 对照实验）。判据钉「只在沙箱启用时加」——
 * 裸跑时网络是通的，把 npm 设成离线性反而是错的（会让 `npm install` 假装失败）。
 */
describe('沙箱内 npm 环境（离线旋钮）', () => {
  it('★ 加了四个旋钮：offline / prefer_offline / audit / fund（都是「别去联网」）', () => {
    const env = 沙箱内npm环境({ PATH: '/usr/bin', npm_config_offline: 'false' })
    expect(env.npm_config_offline).toBe('true')
    expect(env.npm_config_prefer_offline).toBe('true')
    expect(env.npm_config_audit).toBe('false')
    expect(env.npm_config_fund).toBe('false')
    expect(env.PATH, '其它环境变量原样保留').toBe('/usr/bin')
  })

  it('★ 不改入参（纯函数）', () => {
    const 入参: NodeJS.ProcessEnv = { PATH: '/bin' }
    沙箱内npm环境(入参)
    expect(入参.npm_config_offline).toBeUndefined()
  })
})
