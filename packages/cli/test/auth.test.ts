import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderAuthorizationOverview, runAuthCommand, writeAuthorization } from '../src/auth.ts'
import { runMemoryGrantCommand } from '../src/memory-grants.ts'
import { AUTHORIZATION_SETTING_KEY, globalSettingsFile } from '@daluo/core/internal'

/**
 * `daluo auth`：授权账本的**聚合总览 + 写入口**（S-01，`spec/authorization.md`）。
 *
 * 缺口原话（`spec/compat-security.md` §2.3 D2）：授权散在档位与规则里，**既数不出来也撤不掉**。
 * 本文件钉「数得出来」（总览含缺省对象与来源）与「撤得掉」（落进设置、可审计），
 * 外加一条**机械保证**：`session`（仅本会话）条目**绝不落盘**。
 */

const dirs: string[] = []
async function tempHome(): Promise<{ dir: string; settingsFile: string; restore: () => void }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-auth-cmd-'))
  dirs.push(dir)
  const 旧 = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = join(dir, 'config')
  await mkdir(join(dir, 'config', 'daluo'), { recursive: true })
  const settingsFile = globalSettingsFile()
  expect(settingsFile.startsWith(dir), `设置文件必须落在临时目录里，实际：${settingsFile}`).toBe(true)
  return {
    dir,
    settingsFile,
    restore: () => {
      if (旧 === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = 旧
    },
  }
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
  delete process.env.XDG_CONFIG_HOME
})

const 读账本 = async (settingsFile: string): Promise<Record<string, unknown>> => {
  const 存 = JSON.parse(await readFile(settingsFile, 'utf8')) as { values?: Record<string, unknown> }
  return (存.values?.[AUTHORIZATION_SETTING_KEY] ?? {}) as Record<string, unknown>
}

describe('daluo auth ls（聚合总览：一次数得出来）', () => {
  it('★ 缺省态分明：记忆两个对象**缺省可用**、父环境里的敏感变量**缺省不授权**', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const r = await runAuthCommand({ args: ['ls'], cwd: '/w/x', settingsFile, env: { GH_TOKEN: 't', PATH: '/usr/bin' } })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('项目 /w/x 的记忆：缺省可用')
      expect(r.out).toContain('全局记忆：缺省可用')
      expect(r.out, '挡着的敏感变量也要列出来（用户要能逐项放行）').toContain('环境变量 GH_TOKEN（传给子进程）：缺省不授权')
      expect(r.out, '普通变量不是授权对象').not.toContain('PATH')
    } finally {
      restore()
    }
  })

  it('★ 逐项撤销/清除后，状态与**来源**都在总览里（「谁撤的」可审计）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await runAuthCommand({ args: ['revoke', '--project', '/w/x', '--reason', '借机器'], cwd: '/w/x', settingsFile, env: {} })
      const r = await runAuthCommand({ args: ['ls'], cwd: '/w/x', settingsFile, env: {} })
      expect(r.out).toContain('**已撤销**')
      expect(r.out).toContain('借机器')
      await runAuthCommand({ args: ['clear', '--project', '/w/x'], cwd: '/w/x', settingsFile, env: {} })
      const 清 = await runAuthCommand({ args: ['ls'], cwd: '/w/x', settingsFile, env: {} })
      expect(清.out, '清除是审计事实，要显示出来').toContain('**已清除**')
      expect(清.out, '清除后回落缺省（可用）').toContain('可用')
    } finally {
      restore()
    }
  })
})

describe('daluo auth grant/revoke/clear（逐项写决定）', () => {
  it('★ `--env` 对象：放行落进设置（decision=allow，来源=cli），撤销落 deny', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const at = new Date('2026-09-22T10:00:00.000Z')
      expect((await runAuthCommand({ args: ['grant', '--env', 'GH_TOKEN'], cwd: '/w', settingsFile, now: at, env: {} })).exitCode).toBe(0)
      expect((await 读账本(settingsFile))['env:GH_TOKEN']).toMatchObject({
        decision: 'allow',
        scope: 'persistent',
        at: '2026-09-22T10:00:00.000Z',
        source: { kind: 'cli', detail: 'daluo auth' },
      })
      await runAuthCommand({ args: ['revoke', '--env', 'GH_TOKEN'], cwd: '/w', settingsFile, env: {} })
      expect((await 读账本(settingsFile))['env:GH_TOKEN']).toMatchObject({ decision: 'deny' })
    } finally {
      restore()
    }
  })

  it('★ 幂等：同一动作重复写不重复记账（账本不该被同一件事灌满）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await runAuthCommand({ args: ['revoke'], cwd: '/w/x', settingsFile, env: {} })
      const 再 = await runAuthCommand({ args: ['revoke'], cwd: '/w/x', settingsFile, env: {} })
      expect(再.out).toContain('未重复记账')
    } finally {
      restore()
    }
  })

  it('★★ `session`（仅本会话）条目**绝不落盘**——写设置前一律过 `persistedLedger`', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const r = await writeAuthorization({ settingsFile, target: { kind: 'profile', to: 'workspace' }, decision: 'allow', scope: 'session' })
      expect(r.changed).toBe(true)
      expect(await 读账本(settingsFile), '会话级决定不许写进设置').toEqual({})
    } finally {
      restore()
    }
  })

  it('用法错误 ⇒ 退出码 42（未知动作 / --env 缺值 / ls 多余参数）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect((await runAuthCommand({ args: ['nope'], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(42)
      expect((await runAuthCommand({ args: ['grant', '--env', ''], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(42)
      expect((await runAuthCommand({ args: ['ls', 'x'], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(42)
    } finally {
      restore()
    }
  })

  it('★ 设置文件损坏 ⇒ ls 不炸（当成空账本显示缺省态），写操作也按空账本继续（库口径同 settings）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await writeFile(settingsFile, '{ 这不是 JSON')
      const r = await runAuthCommand({ args: ['ls'], cwd: '/w', settingsFile, env: {} })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('缺省可用')
    } finally {
      restore()
    }
  })
})

describe('ls 按作用域查询（GitHub #115）', () => {
  it('★ auth ls --project/--global/--env 只显示所选对象', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await runAuthCommand({ args: ['revoke', '--project', '/w/x'], cwd: '/w', settingsFile, env: {} })
      await runAuthCommand({ args: ['revoke', '--global'], cwd: '/w', settingsFile, env: {} })
      const 环境 = { GH_TOKEN: 't', AWS_SECRET_ACCESS_KEY: 's', PATH: '/usr/bin' }

      const 项目 = await runAuthCommand({ args: ['ls', '--project', '/w/x', '--reason=nope'], cwd: '/w', settingsFile, env: 环境 })
      expect(项目.exitCode).toBe(42) // ls 不接受 --reason
      const 项目2 = await runAuthCommand({ args: ['ls', '--project', '/w/x'], cwd: '/w', settingsFile, env: 环境 })
      expect(项目2.exitCode).toBe(0)
      expect(项目2.out).toContain('项目 /w/x 的记忆')
      expect(项目2.out).not.toContain('全局记忆')
      expect(项目2.out).not.toContain('GH_TOKEN')

      const 全局 = await runAuthCommand({ args: ['ls', '--global'], cwd: '/w', settingsFile, env: 环境 })
      expect(全局.exitCode).toBe(0)
      expect(全局.out).toContain('全局记忆')
      expect(全局.out).not.toContain('项目 /w/x')
      expect(全局.out).not.toContain('GH_TOKEN')

      const 单变量 = await runAuthCommand({ args: ['ls', '--env', 'GH_TOKEN'], cwd: '/w', settingsFile, env: 环境 })
      expect(单变量.exitCode).toBe(0)
      expect(单变量.out).toContain('环境变量 GH_TOKEN')
      expect(单变量.out).not.toContain('全局记忆')
      expect(单变量.out).not.toContain('项目 /w/x')
      expect(单变量.out, '只渲染所选 env，不能把别的敏感变量也列出来').not.toContain('AWS_SECRET_ACCESS_KEY')
    } finally {
      restore()
    }
  })
})

describe('对象 selector 互斥（GitHub #117）', () => {
  it('★ 冲突/重复/缺值都 exit 42，且**一个字节都不写账本**', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const cases = [
        { args: ['grant', '--global', '--project', '/w/proj'], 关键字: '互斥' },
        { args: ['grant', '--global', '--env', 'GH_TOKEN'], 关键字: '互斥' },
        { args: ['grant', '--project'], 关键字: '缺值' },
        { args: ['grant', '--project', '/w/a', '--project', '/w/b'], 关键字: '重复' },
        { args: ['grant', '--globale'], 关键字: '未知选项' },
        { args: ['grant', '--project', '--reason', 'x'], 关键字: '缺值' },
        { args: ['grant', 'positional'], 关键字: '多余参数' },
        { args: ['grant', '--global', '--global'], 关键字: '重复' },
        { args: ['grant', '--env', 'A', '--env', 'B'], 关键字: '重复' },
        { args: ['grant', '--project', '/w/p', '--env', 'A'], 关键字: '互斥' },
        { args: ['grant', '--reason', '--global'], 关键字: '缺值' },
      ]
      for (const c of cases) {
        const r = await runAuthCommand({ args: c.args, cwd: '/w', settingsFile, env: {} })
        expect(r.exitCode, c.args.join(' ')).toBe(42)
        expect(r.out).toContain(c.关键字)
      }
      const 盘 = await readFile(settingsFile, 'utf8').catch(() => '')
      expect(盘).not.toContain('memory:global')
      expect(盘).not.toContain('memory:project:/w/proj')
    } finally {
      restore()
    }
  })

  it('★ #117 复审：--project=value / --env=value 正常，project 值会 trim', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect((await runAuthCommand({ args: ['grant', '--project=/w/eq'], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(0)
      expect((await runAuthCommand({ args: ['grant', '--env=GH_TOKEN'], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(0)
      expect((await runAuthCommand({ args: ['grant', '--project', ' /w/trim '], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(0)
      const 盘 = await readFile(settingsFile, 'utf8')
      expect(盘).toContain('memory:project:/w/eq')
      expect(盘).toContain('env:GH_TOKEN')
      expect(盘).toContain('memory:project:/w/trim')
      expect(盘).not.toContain(' /w/trim ')
      // `--reason=` 的值可以以 `--` 开头：解析器按等号整体消费，不把它误判成下一个 flag。
      expect((await runAuthCommand({ args: ['grant', '--project=/w/reason', '--reason=--global'], cwd: '/w', settingsFile, env: {} })).exitCode).toBe(0)
      const 明细 = JSON.parse(await readFile(settingsFile, 'utf8')) as { values?: { authorizations?: Record<string, { reason?: string }> } }
      expect(明细.values?.authorizations?.['memory:project:/w/reason']?.reason).toBe('--global')
    } finally {
      restore()
    }
  })

  it('★ 真 CLI 入口：auth grant --global --project ⇒ exit 42 且不动全局账本', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const CLI = resolve(import.meta.dirname, '..', 'src', 'run.ts')
      const r = spawnSync(process.execPath, [CLI, 'auth', 'grant', '--global', '--project', '/tmp/example-project'], {
        encoding: 'utf8',
        cwd: dir,
        env: { ...process.env, XDG_CONFIG_HOME: join(dir, 'config') },
      })
      expect(r.status, `stderr/stdout: ${r.stderr}${r.stdout}`).toBe(42)
      expect(`${r.stdout}${r.stderr}`).toContain('互斥')
      const 盘 = await readFile(settingsFile, 'utf8').catch(() => '')
      expect(盘).not.toContain('memory:global')
    } finally {
      restore()
    }
  })
})

describe('与 `daluo memory` 同一份账本（两个入口不产生两套真相）', () => {
  it('★ memory 撤销 ⇒ `daluo auth ls` 显示同一状态；auth 授权 ⇒ memory ls 显示已授权', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      await runMemoryGrantCommand({ args: ['revoke', '--project', '/w/x'], cwd: '/w/x', settingsFile })
      expect((await runAuthCommand({ args: ['ls'], cwd: '/w/x', settingsFile, env: {} })).out).toContain('**已撤销**')
      await runAuthCommand({ args: ['grant', '--project', '/w/x'], cwd: '/w/x', settingsFile, env: {} })
      expect((await runMemoryGrantCommand({ args: ['ls'], cwd: '/w/x', settingsFile })).out).toContain('已授权')
    } finally {
      restore()
    }
  })

  it('renderAuthorizationOverview 是纯函数（空账本也列得出缺省行）', () => {
    expect(renderAuthorizationOverview({ persistent: {} }, { cwd: '/a/b', env: {} })).toContain('项目 /a/b 的记忆：缺省可用')
  })
})
