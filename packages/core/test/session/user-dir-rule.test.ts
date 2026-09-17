import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  globalMemoryFile, globalSettingsFile, globalWorkspaceRegistryFile, userConfigDir,
} from '../../src/internal.ts'

/**
 * **用户级目录只有一条规则**（2026-09-17 用户口径「只准有一个规则」）。
 *
 * 此前是两套：`settings.json`/`workspaces.jsonl`/`memory.jsonl` 写死 `homedir()/.config/daluo`
 * （**忽略 XDG**），而凭证 `config.json` 走 `XDG_CONFIG_HOME` ⇒ 设了 XDG 的机器上
 * 「设置」与「凭证」会落在两个目录里。这条判据把**三个派生路径同源**钉死：
 * 它们必须都等于 `userConfigDir(env, home)` 这一个函数的输出。
 *
 * 判据用**注入的 env**（不改 process.env：改了会影响同文件里别的用例，而且可能碰到真实 HOME）。
 */
describe('用户级目录：一条规则（XDG_CONFIG_HOME 优先，其次 ~/.config）', () => {
  it('★ 设了 XDG 时三处（settings / workspaces / memory）与凭证同目录', () => {
    const xdg = '/tmp/xdg-check'
    const dir = userConfigDir({ XDG_CONFIG_HOME: xdg }, '/home/u')
    expect(dir).toBe(join(xdg, 'daluo'))
    // 空白值当没设（手写坏一个环境变量不该把目录变成相对路径）
    expect(userConfigDir({ XDG_CONFIG_HOME: '   ' }, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
    expect(userConfigDir({}, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
  })

  it('★ 三个派生路径都是「这一个函数 + 文件名」，没有第二套规则', async () => {
    // 这三个函数不收 env 入参（调用点遍布 server/cli），所以判据换成**源码级**断言：
    // 它们必须经由 userConfigDir，不许再出现写死的 '.config' 拼 daluo
    const { readFile } = await import('node:fs/promises')
    const src = await readFile(new URL('../../src/session/project-paths.ts', import.meta.url), 'utf8')
    const calls = src.match(/userConfigDir\(\)/g) ?? []
    expect(calls.length, 'settings / workspaces / memory 三处都走同一个函数').toBe(3)
    expect(src, '不许再写死第二套目录规则').not.toContain("'.config', 'daluo'")
    // 默认 HOME 那条链还是通的（不传 env 时用 ~/.config）
    expect(globalSettingsFile()).toBe(join(process.env.XDG_CONFIG_HOME && process.env.XDG_CONFIG_HOME.trim() !== ''
      ? process.env.XDG_CONFIG_HOME
      : join(homedir(), '.config'), 'daluo', 'settings.json'))
    expect(globalWorkspaceRegistryFile().endsWith('workspaces.jsonl')).toBe(true)
    expect(globalMemoryFile().endsWith('memory.jsonl')).toBe(true)
  })
})
