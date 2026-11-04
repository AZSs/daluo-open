import { describe, expect, it } from 'vitest'

import { 分类标签, 计数文案, 过滤插件, 启停提示, 状态标签, 用户插件空态 } from '../src/pluginPageText.ts'

const 卡 = (id: string, title: string, description: string): { id: string; title: string; description: string } => ({ id, title, description })

describe('插件页文案（模块 11）', () => {
  it('分类标签：注册表 / 内置 / 用户插件 三分', () => {
    expect(分类标签('registry')).toBe('注册表')
    expect(分类标签('builtin')).toBe('内置')
    expect(分类标签('user')).toBe('用户插件')
  })

  it('状态标签：四态都如实（停用 ≠ 失败）', () => {
    expect(状态标签('active')).toBe('已装载')
    expect(状态标签('failed')).toBe('装载失败')
    expect(状态标签('pending')).toBe('未就绪')
    expect(状态标签('disabled')).toBe('已停用')
  })

  it('计数：「已停用」「未就绪」「装载失败」只在 >0 时出现', () => {
    expect(计数文案({ active: 6, failed: 0, pending: 0, disabled: 0 })).toBe('6 个已装载')
    expect(计数文案({ active: 5, failed: 1, pending: 2, disabled: 1 })).toBe('5 个已装载 · 1 个已停用 · 2 个未就绪 · 1 个装载失败')
    expect(计数文案(undefined)).toBe('0 个已装载')
  })

  it('筛选：id / 标题 / 说明 都能命中，大小写不敏感，空白 = 全要', () => {
    const cards = [卡('boot-animation', '启动动画', '首屏覆盖层'), 卡('codewave-gateway', 'CodeWave 网关', '本地代理')]
    expect(过滤插件(cards, '')).toHaveLength(2)
    expect(过滤插件(cards, 'ANIM').map((c) => c.id)).toEqual(['boot-animation'])
    expect(过滤插件(cards, '启动').map((c) => c.id)).toEqual(['boot-animation'])
    expect(过滤插件(cards, '代理').map((c) => c.id)).toEqual(['codewave-gateway'])
    expect(过滤插件(cards, 'zzz')).toHaveLength(0)
  })

  it('启停提示说清生效时机（不是「重启后」）；空态区分没配 vs 被筛掉', () => {
    expect(启停提示('guard', false)).toContain('下一条消息起生效')
    expect(启停提示('guard', false)).toContain('正在跑的回合不拆')
    expect(用户插件空态('')).toContain('没有配置用户插件')
    expect(用户插件空态('x')).toContain('没有匹配的用户插件')
  })
})
