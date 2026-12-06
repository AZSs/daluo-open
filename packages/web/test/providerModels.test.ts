import { describe, expect, it } from 'vitest'

import {
  加模型行, 删模型行, 合并拉取, 改名字, 改启用, 改窗口, 换行, 保存用模型清单, 模型行问题, 模型行们,
  生效输入类型, 切换输入类型, 输入类型来源, 空模型行, type 模型行,
} from '../src/providerModels.ts'

/**
 * 模型目录的行状态（`spec/web-ui.md` 决策 92，2026-12-06 用户指定 dsh 参考图）。
 *
 * 这份判据钉三件事，每一件都对应一个**改前真实丢过的能力**：
 * ① `models[].inputTypes` 能被面板写出来（改前根本没有这一格，图片能力只能手改 config.json）；
 * ② 整表替换时**未编辑的字段不许丢**（改前选择器保存只回 `{name, contextWindowTokens}`，
 *    一存就把 `vision` / `charsPerToken` 抹了——同一类 bug 的现场是「保存一次模型清单，图片能力没了」）；
 * ③ 行不合法的**先报后存**（服务端对坏值是静默丢：名字空整行没了、窗口非法那格没了——那不叫校验）。
 */

const 行 = (patch: Partial<模型行> = {}): 模型行 => ({ name: 'm', ...patch })

describe('模型行们：服务端条目 → 行（空窗口当没声明）', () => {
  it('★ 空字符串窗口不是「窗口 0」，是「没写」', () => {
    expect(模型行们([{ name: 'a', contextWindowTokens: '' }, { name: 'b', contextWindowTokens: 128000 }])).toEqual([
      { name: 'a' },
      { name: 'b', contextWindowTokens: '128000' },
    ])
  })

  it('★ 面板不编辑的字段（vision 旧位 / charsPerToken）原样带进行里——整表替换时它们靠这个活下来', () => {
    expect(模型行们([
      { name: 'a', inputTypes: ['text', 'image'], charsPerToken: '2', enabled: false, vision: true },
    ])).toEqual([{ name: 'a', inputTypes: ['text', 'image'], charsPerToken: '2', enabled: false, vision: true }])
  })
})

describe('生效输入类型：本行声明 > 旧位 vision > 提供方兜底 > 文本', () => {
  it('★ 四档顺序', () => {
    expect(生效输入类型(行({ inputTypes: ['image'] }), true), '本行 inputTypes 压过提供方').toEqual(['image'])
    expect(生效输入类型(行({ vision: false }), true), '本行旧位 vision 压过提供方').toEqual(['text'])
    expect(生效输入类型(行(), true), '本行没声明 ⇒ 随提供方').toEqual(['text', 'image'])
    expect(生效输入类型(行(), undefined), '谁都没声明 ⇒ 文本').toEqual(['text'])
  })

  it('★ 乱序/重复的 inputTypes 归一成规范顺序（顺序是噪声，不是声明）', () => {
    expect(生效输入类型(行({ inputTypes: ['image', 'text'] }))).toEqual(['text', 'image'])
  })
})

describe('输入类型来源：勾上那格是谁定的', () => {
  it('★ 声明 / 提供方 / 缺省 三档如实分', () => {
    expect(输入类型来源(行({ inputTypes: ['text'] }), true)).toBe('声明')
    expect(输入类型来源(行({ vision: true }), true)).toBe('声明')
    expect(输入类型来源(行(), false)).toBe('提供方')
    expect(输入类型来源(行(), undefined)).toBe('缺省')
  })
})

describe('切换输入类型：至少留一种（与 dsh 同款）', () => {
  it('★ 勾图片 ⇒ 写显式 inputTypes（盖住旧位与提供方兜底）', () => {
    expect(切换输入类型(行(), 'image', true, false)).toEqual({ name: 'm', inputTypes: ['text', 'image'] })
  })

  it('★ 取消图片 ⇒ 只剩文本（不是「没声明」——显式覆盖要能表达「这模型不能看图」）', () => {
    expect(切换输入类型(行({ inputTypes: ['text', 'image'] }), 'image', false, true)).toEqual({ name: 'm', inputTypes: ['text'] })
  })

  it('★ 取消最后一个勾 = 不改（返回原对象，调用方按引用就能判「没变」）', () => {
    const 只文本 = 行({ inputTypes: ['text'] })
    expect(切换输入类型(只文本, 'text', false, undefined)).toBe(只文本)
  })

  it('★ 只剩图片时取消「文本」是允许的（两个都可点、至少留一种——用户 2026-12-06 口径）', () => {
    expect(切换输入类型(行({ inputTypes: ['image'] }), 'text', false, undefined)).toEqual({ name: 'm', inputTypes: ['image'] })
  })
})

describe('行的编辑：名字 / 窗口 / 启用', () => {
  it('★ 窗口清空 = 不声明（不写 `undefined` 以外的假值）', () => {
    expect(改窗口(行({ contextWindowTokens: '1000' }), '  ')).toEqual({ name: 'm', contextWindowTokens: undefined })
    expect(改窗口(行(), '1000000')).toEqual({ name: 'm', contextWindowTokens: '1000000' })
  })

  it('★ 启用 = 不写这个键；停用 = `false`（配置留着、不进选择器）', () => {
    expect(改启用(行({ enabled: false }), true)).toEqual({ name: 'm', enabled: undefined })
    expect(改启用(行(), false)).toEqual({ name: 'm', enabled: false })
  })

  it('★ 改名字只动这一行', () => {
    expect(改名字(行(), 'deepseek-chat').name).toBe('deepseek-chat')
  })

  it('★ 增 / 删 / 换行按位置来（其余行按引用不动）', () => {
    const 两行 = [行({ name: 'a' }), 行({ name: 'b' })]
    expect(加模型行(两行)).toEqual([...两行, 空模型行()])
    expect(删模型行(两行, 0)).toEqual([两行[1]])
    const 换过 = 换行(两行, 1, 行({ name: 'c' }))
    expect(换过[0], '没被换的那行保持同一个对象').toBe(两行[0])
    expect(换过[1]?.name).toBe('c')
  })
})

describe('模型行问题：先报后存（服务端对坏值是静默丢）', () => {
  it('★ 空清单没问题（新增提供方时就该能先填地址）', () => {
    expect(模型行问题([])).toBeNull()
  })

  it('★ 名字空 / 重复 / 窗口非正整数 各报一句人话（带行号）', () => {
    expect(模型行问题([行({ name: '  ' })])).toBe('第 1 行模型：模型 ID 不能为空')
    expect(模型行问题([行({ name: 'a' }), 行({ name: 'a' })])).toBe('第 2 行模型：模型 ID「a」重复了')
    expect(模型行问题([行({ name: 'a', contextWindowTokens: '128k' })])).toBe('第 1 行模型：上下文窗口必须是正整数（token 数）')
    expect(模型行问题([行({ name: 'a', contextWindowTokens: '0' })])).toBe('第 1 行模型：上下文窗口必须是正整数（token 数）')
  })

  it('★ 合法清单放行（含「窗口留空 = 继承提供方」）', () => {
    expect(模型行问题([行({ name: 'a' }), 行({ name: 'b', contextWindowTokens: '128000' })])).toBeNull()
  })
})

describe('保存用模型清单：整表替换前的那一手', () => {
  it('★ 名字去空白、空字段不写、未编辑字段带上', () => {
    expect(保存用模型清单([
      行({ name: ' a ', contextWindowTokens: '1000', inputTypes: ['text', 'image'], charsPerToken: '2' }),
      行({ name: 'b', enabled: false, vision: true }),
    ])).toEqual([
      { name: 'a', contextWindowTokens: '1000', inputTypes: ['text', 'image'], charsPerToken: '2' },
      { name: 'b', enabled: false, vision: true },
    ])
  })
})

describe('合并拉取：勾选结果并进现有行', () => {
  it('★ 已添加的行整行保留（窗口/输入类型/密度都是用户调过的，不该被拉取重置）', () => {
    const 已有 = [
      行({ name: 'deepseek-flash', contextWindowTokens: '1000000', inputTypes: ['text', 'image'], charsPerToken: '2' }),
    ]
    expect(合并拉取(已有, ['deepseek-flash', 'deepseek-chat'], ['deepseek-flash', 'deepseek-chat'])).toEqual([
      已有[0],
      { name: 'deepseek-chat' },
    ])
  })

  it('★ 取消勾选 = 从清单里移除；顺序按接口给的清单（与改前同一口径）', () => {
    const 已有 = [行({ name: 'b' }), 行({ name: 'a' })]
    expect(合并拉取(已有, ['a', 'b'], ['a'])).toEqual([行({ name: 'a' })])
  })

  it('★ 接口没回的旧模型不凭空留下（清单是提供方说了算，用户要留就手填回一行）', () => {
    expect(合并拉取([行({ name: 'gone' })], ['a'], ['a'])).toEqual([行({ name: 'a' })])
  })
})
