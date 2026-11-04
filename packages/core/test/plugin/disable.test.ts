import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { assembleDecisionContext, resolveDecisionEntries } from '../../src/plugin/assembly.ts'

/**
 * 用户插件的「停用」语义（模块 11，`spec/plugin-system.md` 演进节）：
 * ①停用只作用于**用户条目**（内置 / 注册表不允许停——用户 2026-11-04 定稿）；
 * ②停用不改写配置：条目仍在表里（页面要列出来、能再打开），只是 `disabled:true` 让 loader 跳过；
 * ③传与不传 `disabledPlugins` 时，未停用的用户插件行为逐字相同。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })))
  dirs.length = 0
})

async function 临时插件配置(entries: unknown[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-disable-'))
  dirs.push(dir)
  const file = join(dir, 'plugins.ts')
  await writeFile(file, `export default ${JSON.stringify(entries)}\n`)
  return file
}

const 内联插件 = (id: string): Record<string, unknown> => ({
  id,
  plugin: { name: id, apply: () => {} },
})

describe('resolveDecisionEntries：用户插件停用只动用户条目', () => {
  it('★ 用户插件被停用 ⇒ entries 里仍在、但标 disabled:true（页面能列出来，loader 会跳过）', async () => {
    const file = await 临时插件配置([内联插件('u1'), 内联插件('u2')])
    const out = await resolveDecisionEntries({
      cwd: process.cwd(),
      env: { DALUO_PLUGINS_FILE: file },
      disabledPlugins: ['u1'],
    })
    const byId = new Map(out.entries.map((entry) => [entry.id, entry]))
    expect(byId.get('u1')!.disabled).toBe(true)
    expect(byId.get('u1')!.kind).toBe('user')
    expect(byId.get('u2')!.disabled).toBeUndefined()
    expect(byId.get('policy')!.kind).toBe('builtin')
    expect(byId.get('plugin-ui')!.kind).toBe('registry')
  })

  it('★ 内置 / 注册表的 id 写进停用列表也**不停**（内置插件不允许停止）', async () => {
    const file = await 临时插件配置([内联插件('u1')])
    const out = await resolveDecisionEntries({
      cwd: process.cwd(),
      env: { DALUO_PLUGINS_FILE: file },
      disabledPlugins: ['policy', 'plugin-ui', 'guardian', 'plugin-tools', 'plugin-page'],
    })
    for (const id of ['policy', 'plugin-ui', 'plugin-tools', 'plugin-page']) {
      expect(out.entries.find((entry) => entry.id === id)!.disabled, `${id} 不该被停`).toBeUndefined()
    }
    // 用户插件不受牵连
    expect(out.entries.find((entry) => entry.id === 'u1')!.disabled).toBeUndefined()
  })

  it('不传 disabledPlugins = 一个都不停（行为与改动前逐字相同）', async () => {
    const file = await 临时插件配置([内联插件('u1')])
    const out = await resolveDecisionEntries({ cwd: process.cwd(), env: { DALUO_PLUGINS_FILE: file } })
    expect(out.entries.find((entry) => entry.id === 'u1')!.disabled).toBeUndefined()
  })
})

describe('assembleDecisionContext：停用的用户插件真的不装', () => {
  it('★ 停用后 apply 没被调用，审计里也没有它（loader 按 disabled 跳过）', async () => {
    await 临时插件配置([内联插件('u1')])
    const flags = globalThis as unknown as Record<string, unknown>
    delete flags['__disable_probe_u1']
    // 用真正的「装了就留痕」插件替换 u1：配置里是 JSON，故在装配前重写一份带 apply 行为的配置
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-disable2-'))
    dirs.push(dir)
    const file2 = join(dir, 'plugins.ts')
    await writeFile(file2, `export default [
      { id: 'u1', plugin: { name: 'u1', apply: () => { globalThis.__disable_probe_u1 = true } } },
    ]\n`)
    const 装 = await assembleDecisionContext({
      cwd: process.cwd(),
      env: { DALUO_PLUGINS_FILE: file2 },
      builtinTools: [],
      disabledPlugins: ['u1'],
      quiet: true,
    })
    try {
      expect(flags['__disable_probe_u1']).toBeUndefined()
      expect(装.audit.some((row) => row.id === 'u1')).toBe(false)
      expect(装.entries.find((entry) => entry.id === 'u1')!.disabled).toBe(true)
    } finally {
      await 装.dispose()
    }
    // 阳性对照：同一份配置不停用 ⇒ 真的装（证明上面的「没留痕」不是文件写错/装配空转）
    const 对照 = await assembleDecisionContext({
      cwd: process.cwd(), env: { DALUO_PLUGINS_FILE: file2 }, builtinTools: [], quiet: true,
    })
    try {
      expect(flags['__disable_probe_u1']).toBe(true)
    } finally {
      await 对照.dispose()
    }
  })
})
