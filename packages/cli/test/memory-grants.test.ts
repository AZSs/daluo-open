import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { renderMemoryGrants, runMemoryGrantCommand } from '../src/memory-grants.ts'
import { globalSettingsFile, readAuthorizationFile, restoreMemoryStores } from '@daluo/core/internal'
import { rememberTool } from '@daluo/core/internal'

/**
 * `daluo memory`：记忆授权的**兼容入口**（G4-04 后半；2026-09-22 自审严重项「账本没有生产写入方」）。
 *
 * 判据两条主线：①用户能真的撤销/恢复（落进用户设置，且可审计）；②**设置文件损坏 ⇒ fail-closed**。
 * **S-01 起落的键换成通用账本 `authorizations`**（`spec/authorization.md`）：本文件钉住「命令面语义没变」，
 * 并把「**写进新键**」也钉住（否则守卫侧读不到，撤销就是装饰）。
 * 全程把 `XDG_CONFIG_HOME` 指到临时目录（**这是上一笔事故的教训**：名字写错就会写用户真实配置），
 * 并加「必须在临时目录内」的守卫断言。
 */

const dirs: string[] = []
async function tempHome(): Promise<{ dir: string; settingsFile: string; restore: () => void }> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-mem-grant-cmd-'))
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
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  delete process.env.XDG_CONFIG_HOME
})

describe('daluo memory（授权写入方）', () => {
  it('★ 缺省 ls：列出当前目录与 global 两个对象——**没设过 = 已授权**（零回归）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const r = await runMemoryGrantCommand({ args: ['ls'], cwd: '/w/x', settingsFile })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('project /w/x（当前目录）：已授权')
      expect(r.out).toContain('global（全局记忆）：已授权')
    } finally {
      restore()
    }
  })

  it('★ revoke 落进用户设置（**新键 `authorizations`**）并可审计（时刻 + 原因），ls 显示「已撤销」', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const at = new Date('2026-09-22T10:00:00.000Z')
      const r = await runMemoryGrantCommand({ args: ['revoke', '--project', '/w/x', '--reason', '借机器给别人'], cwd: '/w/x', settingsFile, now: at })
      expect(r.exitCode).toBe(0)
      expect(r.out).toContain('已撤销')
      expect(r.out).toContain('下一次运行生效')

      const 存 = JSON.parse(await readFile(settingsFile, 'utf8')) as { values: { authorizations?: Record<string, unknown> } }
      expect((存.values.authorizations ?? {})['memory:project:/w/x']).toMatchObject({
        decision: 'deny',
        scope: 'persistent',
        at: '2026-09-22T10:00:00.000Z',
        reason: '借机器给别人',
        source: { kind: 'cli' },
      })
      expect((await runMemoryGrantCommand({ args: ['ls'], cwd: '/w/x', settingsFile })).out).toContain('**已撤销**')
    } finally {
      restore()
    }
  })

  it('★ revoke → grant 能恢复（撤销不是单向门）；同状态重复写不重复记账', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      const cwd = '/w/x'
      await runMemoryGrantCommand({ args: ['revoke'], cwd, settingsFile })
      const 再 = await runMemoryGrantCommand({ args: ['revoke'], cwd, settingsFile })
      expect(再.out, '同状态重复写要说明未重复记账').toContain('未重复记账')
      const 恢复 = await runMemoryGrantCommand({ args: ['grant'], cwd, settingsFile })
      expect(恢复.exitCode).toBe(0)
      expect(恢复.out).toContain('已授权')
    } finally {
      restore()
    }
  })

  it('用法错误 ⇒ 退出码 42（未知动作 / --project 缺值）', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect((await runMemoryGrantCommand({ args: ['nope'], cwd: '/w', settingsFile })).exitCode).toBe(42)
      expect((await runMemoryGrantCommand({ args: ['revoke', '--project', ''], cwd: '/w', settingsFile })).exitCode).toBe(42)
      expect((await runMemoryGrantCommand({ args: ['ls', 'extra'], cwd: '/w', settingsFile })).exitCode).toBe(42)
    } finally {
      restore()
    }
  })

  it('★ 撤销之后**真的挡得住**（写入方与守卫同一份账本）：remember 被拒、原因含理由与恢复办法', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      const cwd = join(dir, 'proj')
      await runMemoryGrantCommand({ args: ['revoke', '--reason', '临时'], cwd, settingsFile })
      const stores = await restoreMemoryStores(cwd)
      const out = await rememberTool(stores).run({ key: 'k', content: 'c' })
      expect(out.kind).toBe('error')
      expect(String(out.kind === 'error' ? out.message : '')).toContain('临时')
    } finally {
      restore()
    }
  })

  it('★ 设置文件损坏 ⇒ fail-closed（与「没设过＝放行」区分开）', async () => {
    const { dir, settingsFile, restore } = await tempHome()
    try {
      await writeFile(settingsFile, '{ 这不是 JSON')
      expect(readAuthorizationFile(settingsFile)).toMatchObject({ kind: 'unreadable' })
      const stores = await restoreMemoryStores(join(dir, 'proj'))
      const out = await rememberTool(stores).run({ key: 'k', content: 'c' })
      expect(out.kind, '读不出授权状态 ⇒ 拒').toBe('error')
      expect(String(out.kind === 'error' ? out.message : '')).toContain('fail-closed')
    } finally {
      restore()
    }
  })

  it('缺失 vs 完好：文件不存在 ⇒ 缺省放行；完好但这两项都没有 ⇒ 也放行', async () => {
    const { settingsFile, restore } = await tempHome()
    try {
      expect(readAuthorizationFile(settingsFile)).toEqual({ kind: 'missing' })
      await writeFile(settingsFile, JSON.stringify({ version: 1, values: {} }))
      expect(readAuthorizationFile(settingsFile)).toEqual({ kind: 'ok', authorizations: undefined, memoryGrants: undefined })
    } finally {
      restore()
    }
  })

  it('renderMemoryGrants 是纯函数：空账本也能列出两个对象的默认态', () => {
    expect(renderMemoryGrants({}, { cwd: '/a/b' })).toContain('project /a/b（当前目录）：已授权')
  })
})
