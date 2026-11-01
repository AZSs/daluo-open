import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { entriesFromFile, PLUGINS_ENV, PLUGINS_FILE_ENV, resolvePluginConfig } from '../../src/plugin/config.ts'

/**
 * 插件配置的来源与合并（`spec/plugin-system.md` 决策 2 与 Testing 判据 5）。
 *
 * **HOME 隔离**（这条是硬的）：本文件的用例只看 tmp 目录下的 home。若不隔离，
 * 「缺省发现」那条会去读用户真实的 `~/.config/daluo/plugins.ts`——判据会随用户机器而变，
 * 而且一旦哪天写入就是**改用户的配置**（2026-09-16 已有一次真实教训）。
 */

const homes: string[] = []
async function fakeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-home-'))
  // 这里传的是**显式选项**（`resolvePluginConfig({ home })`，不经过 env），所以能断言的只是
  // 「这个假 home 真落在系统临时根下」。两侧都过 `realpath()`：macOS 上 `/var` 被解成 `/private/var`，
  // 只解一边会恒假——原来那条 `dir.startsWith(tmpdir())` 拿刚拼出来的字符串比自己，恒为真，
  // 等于没断言（2026-09-20 全仓扫出来的同类空转守卫）。
  if (!(await realpath(dir)).startsWith(await realpath(tmpdir()))) throw new Error(`假 home 不在临时目录里：${dir}`)
  homes.push(dir)
  return dir
}
/** 目录 → `file://` 基址：与产品**同一实现**（`config.ts` 的 `pathToFileURL(join(dir, '/')).href`），
 *  手拼 `file://${dir}/` 在 Windows 上会把 `C:\…` 写进 URL 主机段，POSIX 上只是恰好对。 */
const 文件基址 = (dir: string): string => pathToFileURL(join(dir, '/')).href
afterEach(async () => {
  while (homes.length > 0) await rm(homes.pop()!, { recursive: true, force: true })
})

describe('插件配置来源', () => {
  it(`${PLUGINS_FILE_ENV} 显式指定却打不开 = 报错（不是"当没有"）`, async () => {
    const home = await fakeHome()
    await expect(
      resolvePluginConfig({ cwd: home, home, env: { [PLUGINS_FILE_ENV]: './没有这个文件.ts' } }),
    ).rejects.toThrow(/插件配置文件不存在/)
  })

  it('文件来源的 baseUrl = **文件所在目录**（不是 cwd）', async () => {
    const home = await fakeHome()
    const project = await fakeHome() // 故意当 cwd
    await writeFile(join(home, 'daluo.plugins.ts'), "export default [{ id: 'a', name: './a.ts' }]\n")
    const cfg = await resolvePluginConfig({ cwd: project, home, env: { [PLUGINS_FILE_ENV]: join(home, 'daluo.plugins.ts') } })
    expect(cfg.baseUrl).toBe(文件基址(home))
    expect(cfg.entries).toEqual([{ id: 'a', name: './a.ts' }])
  })

  it('缺省发现：先 <cwd>/daluo.plugins.ts，再 <home>/.config/daluo/plugins.ts', async () => {
    const home = await fakeHome()
    const cwd = await fakeHome()
    const userDir = join(home, '.config', 'daluo')
    await mkdir(userDir, { recursive: true })
    await writeFile(join(userDir, 'plugins.ts'), "export default [{ id: 'user', name: '@daluo/core' }]\n")
    // 只有用户配置时命中它
    expect((await resolvePluginConfig({ cwd, home, env: {} })).entries).toEqual([{ id: 'user', name: '@daluo/core' }])
    // 工作区自带时**优先于**用户配置（不问后者）
    await writeFile(join(cwd, 'daluo.plugins.ts'), "export default [{ id: 'ws', name: './ws.ts' }]\n")
    const cfg = await resolvePluginConfig({ cwd, home, env: {} })
    expect(cfg.entries).toEqual([{ id: 'ws', name: './ws.ts' }])
    expect(cfg.baseUrl).toBe(文件基址(cwd))
  })

  it(`${PLUGINS_ENV} 追加在文件之后；id 用 spec 本身（审计要能指回那一行 env）`, async () => {
    const home = await fakeHome()
    const cwd = await fakeHome()
    await writeFile(join(cwd, 'daluo.plugins.ts'), "export default [{ id: 'file', name: './f.ts' }]\n")
    const cfg = await resolvePluginConfig({
      cwd,
      home,
      env: { [PLUGINS_ENV]: ' ./a.ts , @daluo/core , ' }, // 含空格与空项：都要被吃掉
    })
    expect(cfg.entries).toEqual([
      { id: 'file', name: './f.ts' },
      { id: './a.ts', name: './a.ts' },
      { id: '@daluo/core', name: '@daluo/core' },
    ])
    expect(cfg.sources.some((s) => s.startsWith(`${PLUGINS_ENV}=`))).toBe(true)
  })

  it('只有 env、没有文件：baseUrl = cwd（相对路径的基准仍是明确的）', async () => {
    const home = await fakeHome()
    const cwd = await fakeHome()
    const cfg = await resolvePluginConfig({ cwd, home, env: { [PLUGINS_ENV]: './x.ts' } })
    expect(cfg.baseUrl).toBe(文件基址(cwd))
    expect(cfg.sources).toEqual([`${PLUGINS_ENV}=./x.ts`])
  })

  it('配置文件的 default 不是数组 = 报错（附是哪个文件）', async () => {
    const home = await fakeHome()
    const file = join(home, 'bad.ts')
    await writeFile(file, 'export default { nope: true }\n')
    await expect(entriesFromFile(file)).rejects.toThrow(/必须是条目数组/)
  })
})
