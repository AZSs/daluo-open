import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { bashTool } from '../../src/agent/tools/bash.ts'
import { ENV_PASSTHROUGH_VAR, scrubbedParentEnv, setEnvPassthroughSource } from '../../src/agent/env-scrub.ts'
import { grantedEnvNames, installEnvPassthroughFromSettings } from '../../src/authorization/env-passthrough.ts'
import { AUTHORIZATION_SETTING_KEY, authorizationView } from '../../src/authorization/ledger.ts'

/**
 * 授权账本 → 子进程环境（S-01 的**真消费方**之一，`spec/authorization.md`）。
 *
 * 要钉的性质只有一条，但必须**真跑子进程**才能钉住：账本上「已放行」的敏感变量**真的**能进子进程，
 * 撤销后**真的**进不去——否则账本上的状态就是装饰（本仓纪律：不铺空壳）。
 */

const dirs: string[] = []
afterEach(async () => {
  setEnvPassthroughSource(undefined) // 接缝是模块级：测试之间必须还原，防串台
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 写一份只含授权账本的设置文件（`env` 对象由用例给出）。 */
async function 设置文件(账本: Record<string, unknown>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-env-auth-'))
  dirs.push(dir)
  const file = join(dir, 'settings.json')
  await mkdir(dir, { recursive: true })
  await writeFile(file, JSON.stringify({ version: 1, values: { [AUTHORIZATION_SETTING_KEY]: 账本 } }))
  return file
}

const 条目 = (decision: 'allow' | 'deny' | null) => ({
  decision,
  scope: 'persistent',
  at: '2026-09-22T00:00:00.000Z',
  source: { kind: 'cli', detail: 'daluo auth' },
})

describe('grantedEnvNames（纯函数：谁被放行）', () => {
  it('★ 只有 `allow` 才是放行：`deny` 与 `null`（清除）都不放行（env 类缺省是拒）', () => {
    const view = authorizationView({
      'env:A': 条目('allow'),
      'env:B': 条目('deny'),
      'env:C': 条目(null),
    })
    expect(grantedEnvNames(view)).toEqual(['A'])
  })

  it('★ 会话层的放行也算（两作用域都生效）', () => {
    const view = authorizationView({}, { 'env:D': 条目('allow') })
    expect(grantedEnvNames(view)).toEqual(['D'])
  })

  it('非 env 对象不进这条通道（记忆授权不该影响子进程环境）', () => {
    const view = authorizationView({ 'memory:global': 条目('allow') })
    expect(grantedEnvNames(view)).toEqual([])
  })
})

describe.skipIf(!有可用POSIX壳()) ('★ 真跑：放行 ⇒ 子进程读得到；撤销 ⇒ 读不到（这才是「授权真的生效面」）', () => {
  const 变量 = 'DALUO_TEST_PASS_SECRET'

  it('账本里放行 ⇒ bash 子进程**真的**读到了该变量', async () => {
    const 旧 = process.env[变量]
    process.env[变量] = 'v-should-pass'
    try {
      const file = await 设置文件({ [`env:${变量}`]: 条目('allow') })
      const r = installEnvPassthroughFromSettings(file)
      expect(r).toMatchObject({ granted: [变量], unreadable: false })

      const out = await bashTool.run({ command: `echo "[$${变量}]"` })
      const text = String(out.kind === 'success' ? out.output : '')
      expect(text, '放行后子进程要真读到').toContain('[v-should-pass]')
    } finally {
      if (旧 === undefined) delete process.env[变量]
      else process.env[变量] = 旧
    }
  }, 20_000)

  it('撤销（deny）⇒ 子进程读不到（撤销是真的收口，不是账本上的一行字）', async () => {
    const 旧 = process.env[变量]
    process.env[变量] = 'v-must-not-pass'
    try {
      const file = await 设置文件({ [`env:${变量}`]: 条目('deny') })
      installEnvPassthroughFromSettings(file)
      const out = await bashTool.run({ command: `echo "[$${变量}]"` })
      const text = String(out.kind === 'success' ? out.output : '')
      expect(text).toContain('[]')
      expect(text).not.toContain('v-must-not-pass')
    } finally {
      if (旧 === undefined) delete process.env[变量]
      else process.env[变量] = 旧
    }
  }, 20_000)

  it('★ fail-closed：设置文件存在但读不出来 ⇒ **一个也不放行**（宁可少放，不可静默多放）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-env-auth-bad-'))
    dirs.push(dir)
    const file = join(dir, 'settings.json')
    await writeFile(file, '{ 这不是 JSON')
    const r = installEnvPassthroughFromSettings(file)
    expect(r).toMatchObject({ granted: [], unreadable: true })
    expect(scrubbedParentEnv({ [变量]: 'x' })[变量], '读不出授权状态 ⇒ 照旧摘掉').toBeUndefined()
  })

  it('没设过（文件不存在）⇒ 不放行任何敏感变量（缺省不授权）', async () => {
    const r = installEnvPassthroughFromSettings(join(tmpdir(), 'daluo-不存在的设置.json'))
    expect(r.granted).toEqual([])
    expect(scrubbedParentEnv({ [变量]: 'x' })[变量]).toBeUndefined()
  })

  it('逃生门仍在：`DALUO_BASH_ENV_PASSTHROUGH` 与显式传参照旧生效（S-07 口径不回退）', () => {
    // 环境变量逃生门
    expect(scrubbedParentEnv({ [变量]: 'x', [ENV_PASSTHROUGH_VAR]: `${变量},OTHER` })[变量]).toBe('x')
    // 显式传参（判据注入）优先级不变
    expect(scrubbedParentEnv({ [变量]: 'x' }, [变量])[变量]).toBe('x')
  })
})
