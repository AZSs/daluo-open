import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 发现插件包s, 读插件包 } from '../src/mods/packages.ts'

const dirs: string[] = []
async function 临时目录(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-mods-pkg-'))
  dirs.push(d)
  return d
}
afterEach(async () => { await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }))) })

describe('插件包 manifest（AC-21）', () => {
  it('[AC-21] ★ CC 形状：.claude-plugin/plugin.json + hooks.json modules + commands', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'demo')
    await mkdir(join(包, '.claude-plugin'), { recursive: true })
    await mkdir(join(包, 'hooks'), { recursive: true })
    await mkdir(join(包, 'commands'), { recursive: true })
    await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.2.3' }), 'utf8')
    await writeFile(join(包, 'hooks', 'hooks.json'), JSON.stringify({ modules: ['./register.ts'] }), 'utf8')
    await writeFile(join(包, 'hooks', 'register.ts'), 'module.exports.register = function () {}', 'utf8')
    await writeFile(join(包, 'commands', 'go.md'), '# go', 'utf8')
    const pkg = 读插件包(包)
    expect(pkg?.name).toBe('demo')
    expect(pkg?.version).toBe('1.2.3')
    // CC 形状的 modules 走 community 通道（不再混进自有 mods）
    expect(pkg?.community[0]?.endsWith('register.ts')).toBe(true)
    expect(pkg?.mods).toEqual([])
    expect(pkg?.commands[0]?.endsWith('go.md')).toBe(true)
    expect(发现插件包s(根).packages.map((p) => p.name)).toEqual(['demo'])
  })

  it('[AC-21] ★ 越界路径只告警、不加载；坏 manifest 被隔离', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'p')
    await mkdir(包, { recursive: true })
    await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'p', mods: ['../escape.ts', 'real.ts'] }), 'utf8')
    await writeFile(join(包, 'real.ts'), 'module.exports.register = function () {}', 'utf8')
    const pkg = 读插件包(包)
    expect(pkg?.mods).toHaveLength(1)
    expect(pkg?.warnings.join(' ')).toContain('越界')

    const 坏 = join(根, 'bad')
    await mkdir(坏, { recursive: true })
    await writeFile(join(坏, 'plugin.json'), '{not json', 'utf8')
    const scan = 发现插件包s(根)
    expect(scan.bad[0]?.dir).toContain('bad')
    expect(scan.packages.map((p) => p.name)).toEqual(['p'])
  })

  it('[AC-21] ★ commands/ 里的 symlink 指向包外 ⇒ 只告警、不进命令面', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'p')
    await mkdir(join(包, 'commands'), { recursive: true })
    await writeFile(join(根, 'outside.md'), '包外正文', 'utf8')
    await symlink(join(根, 'outside.md'), join(包, 'commands', 'leak.md'))
    await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
    const pkg = 读插件包(包)
    expect(pkg?.commands).toEqual([])
    expect(pkg?.warnings.join(' ')).toContain('越界')
  })

  it('[AC-21] ★ symlink 指向包外 ⇒ 只告警不加载；`..foo` 是包内合法文件名', async () => {
    const 根 = await 临时目录()
    const 包 = join(根, 'p')
    await mkdir(包, { recursive: true })
    await writeFile(join(根, 'outside.ts'), 'module.exports.register = function () {}', 'utf8')
    await writeFile(join(包, '..foo.ts'), 'module.exports.register = function () {}', 'utf8')
    await symlink(join(根, 'outside.ts'), join(包, 'link.ts'))
    await writeFile(join(包, 'plugin.json'), JSON.stringify({ name: 'p', mods: ['link.ts', '..foo.ts'] }), 'utf8')
    const pkg = 读插件包(包)
    expect(pkg?.mods.map((m) => m.split('/').pop())).toEqual(['..foo.ts'])
    expect(pkg?.warnings.join(' ')).toContain('越界')
    expect(pkg?.declared).toBe(true)
  })
})
