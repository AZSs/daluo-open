import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import {
  pageScriptProblem,
  PluginPageError,
  PluginPageRegistry,
  PLUGIN_PAGE_SEGMENT_MAX,
  pluginPageProvider,
  type PluginPageClientModule,
  type PluginPageJson,
  type PluginPageScript,
} from '../../src/plugin/page.ts'

/**
 * 页面侧插件接缝（`spec/plugin-page.md`）：插件贡献同源脚本 / 素材挂载 / 动态 JSON。
 *
 * 判据重心在**两个门**：
 * ①**同源脚本路径**——放行一条 `https://…` 或 `//host` 就等于把「页面能加载什么」交给插件；
 * ②**注册表在用户插件之前**——`inject: ['pluginPage']` 的插件在注册表缺席时不会报错，只会**什么都不做**
 *   （审计报 pending），这正是本仓最讨厌的静默失效。
 */

const dirs: string[] = []
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-page-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

/** 建一个裸注册表（不经过装配）——纯函数/注册语义用。 */
async function registry(): Promise<PluginPageRegistry> {
  const ctx = new Context()
  await ctx.plugin(pluginPageProvider())
  return ctx.pluginPage
}

describe('同源脚本路径门（纯函数）', () => {
  it('★ 放行同源绝对路径；协议相对 / 外部 URL / 点段 / 空段 / 坏编码 / 属性字符一律拒', () => {
    expect(pageScriptProblem('/plugin-assets/a/plugin/boot.js')).toBeUndefined()
    expect(pageScriptProblem('/plugin-assets/a/plugin/boot.js?v=2')).toBeUndefined()
    for (const 坏 of [
      'plugin-assets/a.js', // 相对路径 = 相对当前页
      '//evil.com/a.js', // 协议相对 = 外部主机
      'https://evil.com/a.js',
      'http://evil.com/a.js',
      '/a/../b.js',
      '/a/./b.js',
      '/a/%2e%2e/b.js',
      '/a//b.js',
      '/a/%2f/b.js',
      '/a b.js',
      '/a"b.js',
      '/a<b.js',
      '/a\\b.js',
      '/a\u0000b.js',
      '',
    ]) {
      expect(pageScriptProblem(坏), JSON.stringify(坏) + ' 该拒').toBeDefined()
    }
  })
})

describe('注册表：形状校验 / 幂等 disposer / 现问现值', () => {
  it('★ 三类注册都能列出来，id 重复即抛（不静默覆盖）', async () => {
    const reg = await registry()
    const 脚本: PluginPageScript = { id: 'demo', src: '/plugin-assets/demo/plugin/demo.js' }
    const d脚本 = reg.script(脚本)
    expect(reg.listScripts()).toEqual([脚本])
    expect(() => reg.script({ id: 'demo', src: '/plugin-assets/demo/plugin/other.js' })).toThrow(PluginPageError)
    expect(() => reg.script({ id: 'other', src: 'https://evil.com/x.js' })).toThrow(/同源绝对路径/u)

    const d素材 = reg.assets({ id: 'demo', mount: 'clips', dir: '/tmp' })
    expect(reg.listAssets()).toEqual([{ id: 'demo', mount: 'clips', dir: '/tmp' }])
    expect(reg.findAsset('demo', 'clips')).toBeDefined()
    expect(reg.findAsset('demo', 'nope')).toBeUndefined()
    expect(() => reg.assets({ id: 'demo', mount: 'clips', dir: '/tmp' })).toThrow(/重复/u)
    expect(() => reg.assets({ id: 'demo', mount: 'x', dir: 'relative' })).toThrow(/绝对路径/u)

    const d接口 = reg.json({ id: 'demo', name: 'boot.json', get: () => ({ ok: true }) })
    expect(await reg.readJson('demo', 'boot.json')).toEqual({ ok: true })
    await expect(reg.readJson('demo', 'missing.json')).rejects.toBeInstanceOf(PluginPageError)

    // disposer 幂等：重复调用不抛、且只删自己
    d脚本()
    d脚本()
    expect(reg.listScripts()).toEqual([])
    d素材()
    d接口()
    expect(reg.listAssets()).toEqual([])
    await expect(reg.readJson('demo', 'boot.json')).rejects.toBeInstanceOf(PluginPageError)
  })

  it('★ 段名有形状与长度上限（URL 段不需要转义；长到离谱的是配置错误）', async () => {
    const reg = await registry()
    expect(() => reg.script({ id: '', src: '/a.js' })).toThrow(/id/u)
    expect(() => reg.script({ id: 'a/b', src: '/a.js' })).toThrow(/只允许/u)
    expect(() => reg.script({ id: 'a'.repeat(PLUGIN_PAGE_SEGMENT_MAX + 1), src: '/a.js' })).toThrow(/超过/u)
    expect(() => reg.assets({ id: 'a', mount: '', dir: '/tmp' })).toThrow(/mount/u)
    expect(() => reg.json({ id: 'a', name: 'x', get: 1 as unknown as PluginPageJson['get'] })).toThrow(/必须是函数/u)
  })

  it('★ 异步 get 也吃（宿主一律 await）', async () => {
    const reg = await registry()
    reg.json({ id: 'a', name: 'n.json', get: async () => ({ late: true }) })
    expect(await reg.readJson('a', 'n.json')).toEqual({ late: true })
  })
})

describe('装配接线：注册表先于用户插件（inject 才不会是 PENDING）', () => {
  it('★ 真装配里插件注册的脚本/素材/JSON 都出现在 asm.page 上，且审计是 active', async () => {
    const dir = await tmp()
    const 插件文件 = join(dir, 'page-plugin.ts')
    await writeFile(
      插件文件,
      `export default {
  name: 'page-fixture',
  inject: ['pluginPage'],
  apply(ctx) {
    ctx.pluginPage.script({ id: 'demo', src: '/plugin-assets/demo/plugin/demo.js' })
    ctx.pluginPage.assets({ id: 'demo', mount: 'clips', dir: ${JSON.stringify(dir)} })
    ctx.pluginPage.json({ id: 'demo', name: 'boot.json', get: () => ({ fromPlugin: true }) })
  },
}
`,
    )
    const 配置 = join(dir, 'daluo.plugins.ts')
    await writeFile(配置, `export default [{ id: 'page-fixture', name: ${JSON.stringify(插件文件)} }]\n`)

    const asm = await assembleDecisionContext({
      cwd: dir,
      env: { DALUO_PLUGINS_FILE: 配置 },
      builtinTools: [],
      quiet: true,
    })
    try {
      expect(asm.audit.find((row) => row.id === 'page-fixture')?.state).toBe('active')
      expect(asm.page.listScripts()).toEqual([{ id: 'demo', src: '/plugin-assets/demo/plugin/demo.js' }])
      expect(asm.page.findAsset('demo', 'clips')?.dir).toBe(dir)
      expect(await asm.page.readJson('demo', 'boot.json')).toEqual({ fromPlugin: true })
    } finally {
      await asm.dispose()
    }
  })
})

describe('客户端模块（pluginPage.clientModule，spec/plugin-client.md）', () => {
  async function registry(): Promise<PluginPageRegistry> {
    const ctx = new Context()
    await ctx.plugin(pluginPageProvider())
    return ctx.pluginPage
  }

  it('注册 → 列出（注册顺序）；disposer 幂等后消失；重复 id / 坏形状注册期即抛', async () => {
    const reg = await registry()
    const a: PluginPageClientModule = { id: 'alpha', src: '/plugin-assets/alpha/plugin/client.js' }
    const off = reg.clientModule(a)
    reg.clientModule({ id: 'beta', src: '/plugin-assets/beta/plugin/client.js' })
    expect(reg.listClientModules()).toEqual([
      { id: 'alpha', src: '/plugin-assets/alpha/plugin/client.js' },
      { id: 'beta', src: '/plugin-assets/beta/plugin/client.js' },
    ])

    expect(() => reg.clientModule({ id: 'alpha', src: '/x.js' })).toThrow(/id 重复/)
    expect(() => reg.clientModule({ id: '', src: '/x.js' })).toThrow(PluginPageError)
    expect(() => reg.clientModule({ id: 'c', src: 'https://evil.test/c.js' })).toThrow(/同源绝对路径/)
    expect(() => reg.clientModule({ id: 'd', src: '/a/../b.js' })).toThrow(/不能含/)
    expect(() => reg.clientModule({ id: 'e', src: '//evil.test/c.js' })).toThrow(/协议相对/)

    off()
    off()
    expect(reg.listClientModules().map((entry) => entry.id)).toEqual(['beta'])
  })

  it('★ 真装配：插件 clientModule 进 asm.page（与 script/asset/json 同一份注册表）', async () => {
    const dir = await tmp()
    const 插件文件 = join(dir, 'client-plugin.ts')
    await writeFile(
      插件文件,
      `export default {
  name: 'client-fixture',
  inject: ['pluginPage'],
  apply(ctx) {
    ctx.pluginPage.assets({ id: 'client-fixture', mount: 'plugin', dir: ${JSON.stringify(dir)} })
    ctx.pluginPage.clientModule({ id: 'client-fixture', src: '/plugin-assets/client-fixture/plugin/client.js' })
  },
}
`,
    )
    const 配置 = join(dir, 'daluo.plugins.ts')
    await writeFile(配置, `export default [{ id: 'client-fixture', name: ${JSON.stringify(插件文件)} }]\n`)
    const asm = await assembleDecisionContext({ cwd: dir, env: { DALUO_PLUGINS_FILE: 配置 }, builtinTools: [], quiet: true })
    try {
      expect(asm.audit.find((row) => row.id === 'client-fixture')?.state).toBe('active')
      expect(asm.page.listClientModules()).toEqual([{ id: 'client-fixture', src: '/plugin-assets/client-fixture/plugin/client.js' }])
    } finally {
      await asm.dispose()
    }
  })
})
