import { describe, expect, it, vi } from 'vitest'

import { 全局槽位注册表, 槽位注册表, 槽位注册错误 } from '../src/pluginClient/registry.ts'
import { 启动客户端插件, 模块问题, type 客户端插件上下文 } from '../src/pluginClient/runtime.ts'

/**
 * 客户端插件运行时（`spec/plugin-client.md`）的纯逻辑判据：
 * ① 注册表（排序/重复/注销/订阅）不依赖 React；② 运行时「一个坏插件不拖垮其余」；
 * ③ 模块形状/清单错误如实进失败清单，不静默当「没装插件」。
 */

describe('槽位注册表', () => {
  it('按 order 升序、同 order 按注册顺序；注销幂等；未知槽位空', () => {
    const reg = new 槽位注册表()
    const A = () => null
    const B = () => null
    reg.register('p1', { slot: 's', id: 'b', order: 20, Component: A })
    reg.register('p1', { slot: 's', id: 'a', order: 10, Component: B })
    reg.register('p2', { slot: 's', id: 'c', Component: A })
    expect(reg.componentsOf('s').map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(reg.componentsOf('other')).toEqual([])

    const off = reg.register('p3', { slot: 's', id: 'd', order: 5, Component: A })
    expect(reg.componentsOf('s').map((entry) => entry.id)).toEqual(['d', 'a', 'b', 'c'])
    off()
    off()
    expect(reg.componentsOf('s').map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
  })

  it('重复 key / 坏形状注册期即抛；订阅在注册与注销时都通知', () => {
    const reg = new 槽位注册表()
    const listener = vi.fn()
    const 退订 = reg.subscribe(listener)
    const C = () => null
    const off = reg.register('p', { slot: 's', id: 'x', Component: C })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(() => reg.register('p', { slot: 's', id: 'x', Component: C })).toThrow(槽位注册错误)
    expect(() => reg.register('p', { slot: '', id: 'y', Component: C })).toThrow(/slot/)
    expect(() => reg.register('p', { slot: 's', id: 'y', Component: undefined as never })).toThrow(/Component/)
    off()
    expect(listener).toHaveBeenCalledTimes(2)
    退订()
    reg.register('p', { slot: 's', id: 'z', Component: C })
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('全局注册表只有一份（页面运行时默认目标）', () => {
    expect(全局槽位注册表).toBeInstanceOf(槽位注册表)
  })
})

describe('运行时：清单 → import → apply', () => {
  const 清单 = (modules: unknown): typeof fetch => (async () =>
    new Response(JSON.stringify({ modules }), { status: 200 })) as typeof fetch

  it('★ 正常加载：apply 拿到的 slots.register 落到注册表；坏模块只进失败清单、不挡后续', async () => {
    const reg = new 槽位注册表()
    const 好模块 = {
      id: 'good',
      apply: (ctx: 客户端插件上下文) => {
        ctx.slots.register({ slot: 'conversation.composer.dock', id: 'badge' }, () => null)
      },
    }
    const 坏模块 = { id: 'bad' } // 缺 apply
    const 导入: string[] = []
    const 结果 = await 启动客户端插件({
      fetchImpl: 清单([
        { id: 'good', src: '/a/good.js' },
        { id: 'bad', src: '/a/bad.js' },
        { id: 'weird', src: '/a/weird.js' },
      ]),
      importModule: async (url) => {
        导入.push(url)
        if (url === '/a/good.js') return { default: 好模块 }
        if (url === '/a/bad.js') return { default: 坏模块 }
        throw new Error('404')
      },
      registry: reg,
    })
    expect(结果.已加载).toEqual(['good'])
    expect(结果.失败.map((item) => item.id)).toEqual(['bad', 'weird'])
    expect(结果.失败[0]!.error).toContain('缺 apply')
    expect(结果.失败[1]!.error).toContain('404')
    expect(导入).toEqual(['/a/good.js', '/a/bad.js', '/a/weird.js'])
    expect(reg.componentsOf('conversation.composer.dock').map((entry) => `${entry.pluginId}/${entry.id}`)).toEqual(['good/badge'])
  })

  it('清单失败 / 清单形状不对 ⇒ 进失败清单（不抛给页面）', async () => {
    const 断网 = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const a = await 启动客户端插件({ fetchImpl: 断网, importModule: async () => ({}) })
    expect(a.已加载).toEqual([])
    expect(a.失败[0]!.error).toContain('清单端点')

    const 坏清单 = (async () => new Response(JSON.stringify({ nope: 1 }), { status: 200 })) as typeof fetch
    const b = await 启动客户端插件({ fetchImpl: 坏清单, importModule: async () => ({}) })
    expect(b.失败[0]!.error).toContain('modules')
  })

  it('模块形状校验：非对象 / 缺 id / 缺 apply 各说各的', () => {
    expect(模块问题(null)).toContain('默认导出')
    expect(模块问题({})).toContain('缺 id')
    expect(模块问题({ id: 'x' })).toContain('缺 apply')
    expect(模块问题({ id: 'x', apply: () => undefined })).toBeUndefined()
  })
})
