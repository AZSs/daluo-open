import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  normalizeProviderModels,
  normalizeCharsPerToken,
  windowTokensForModel,
  charsPerTokenForModel,
  loadUserConfig,
  saveUserConfig,
  type ProviderEntry,
} from '@daluo/core/internal'

/**
 * 每模型清单（spec/web-ui.md 决策 64，2026-09-19 用户指定参考图）。
 *
 * **从哪来**：用户给了一张提供方管理页的参考图（模型列表：每行有启用开关、上下文窗口徽章、编辑、删除、排序），
 * 说「新增提供商我建议做成这样」。参考图里最有分量的其实是那个 `1M` 徽章——它不是装饰：
 * 提供方级那**一个** `contextWindowTokens` 装不下「同一端点下 1M 与 128k 两个模型」，
 * 而窗口是**模型属性**（2026-09-15 用户裁定），压缩阈值必须按会话当前用的那个模型算。
 *
 * 所以这份判据钉两件事：①清单的归一化（坏值不该让整份配置读不出来）；
 * ②**模型级窗口压过提供方级**（这条是「徽章有真效果」的全部依据，服务端 run 装配处按它算预算）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-provider-models-'))
  dirs.push(dir)
  return join(dir, 'config.json')
}

describe('normalizeProviderModels：坏值丢掉、同名去重、顺序原样', () => {
  it('★ 只留「有名字」的；窗口只留正整数；其余原样（顺序 = 用户排的）', () => {
    expect(normalizeProviderModels([
      { name: 'gpt-4o', contextWindowTokens: '128000' },
      { name: '  ', contextWindowTokens: '1' },        // 没名字 → 丢
      { name: 'claude', contextWindowTokens: '0' },     // 0 不是合法窗口 → 只丢窗口
      { name: 'glm-5.3', contextWindowTokens: '1000000', enabled: false },
    ])).toEqual([
      { name: 'gpt-4o', contextWindowTokens: '128000' },
      { name: 'claude' },
      { name: 'glm-5.3', contextWindowTokens: '1000000', enabled: false },
    ])
  })

  it('★ 同名去重（后者覆盖前者）——手改重复一行不该在选择器里出现两次', () => {
    expect(normalizeProviderModels([
      { name: 'a', contextWindowTokens: '1' },
      { name: 'a', contextWindowTokens: '2000' },
    ])).toEqual([{ name: 'a', contextWindowTokens: '2000' }])
  })

  it('★ 非数组 / 坏条目一律当空（不抛）——配置坏了不该让产品不可用', () => {
    expect(normalizeProviderModels(undefined)).toEqual([])
    expect(normalizeProviderModels(null)).toEqual([])
    expect(normalizeProviderModels('nope')).toEqual([])
    expect(normalizeProviderModels([null, 42, 'x'])).toEqual([])
    expect(normalizeProviderModels([{ name: 'ok', contextWindowTokens: 'abc' }])).toEqual([{ name: 'ok' }])
    // 数字形态的窗口也认（手写 json 里写成数字很常见）
    expect(normalizeProviderModels([{ name: 'n', contextWindowTokens: 64000 }])).toEqual([{ name: 'n', contextWindowTokens: '64000' }])
  })
})

describe('windowTokensForModel：模型级 > 提供方级 > 没声明', () => {
  const provider: ProviderEntry = {
    id: 'p1',
    name: 'x',
    baseUrl: 'https://x/v1',
    contextWindowTokens: '128000',
    models: [
      { name: 'big', contextWindowTokens: '1000000' },
      { name: 'plain' },
      { name: 'off', contextWindowTokens: '999999', enabled: false },
    ],
  }

  it('★ 会话当前那个模型声明了窗口 ⇒ 用它（不是提供方那个）', () => {
    expect(windowTokensForModel(provider, 'big')).toBe('1000000')
  })

  it('★ 那条模型没声明 ⇒ 落到提供方级（不是 undefined）', () => {
    expect(windowTokensForModel(provider, 'plain')).toBe('128000')
    expect(windowTokensForModel(provider, '从不存在的模型')).toBe('128000')
    expect(windowTokensForModel(provider, '')).toBe('128000')
  })

  it('★ 关掉的模型不算数（它的窗口不该还能改阈值）', () => {
    expect(windowTokensForModel(provider, 'off')).toBe('128000')
  })

  it('★ 没有提供方 ⇒ undefined（由 sessionCompactBudget 落缺省，不在这里猜）', () => {
    expect(windowTokensForModel(undefined, 'big')).toBeUndefined()
    expect(windowTokensForModel({ id: 'p', name: 'n', baseUrl: 'https://x/v1' }, 'm')).toBeUndefined()
  })
})

describe('落盘往返：清单与开关写得进读得出（缺省不留噪声）', () => {
  it('★ 往返保真：models 顺序、窗口、enabled:false 全在', async () => {
    const file = await tempFile()
    const entry: ProviderEntry = {
      id: 'p1',
      name: 'x',
      baseUrl: 'https://x/v1',
      apiKey: 'k',
      models: [
        { name: 'b', contextWindowTokens: '1000000' },
        { name: 'a', enabled: false },
      ],
    }
    await saveUserConfig(file, { providers: [entry], activeProviderId: 'p1' })
    expect(await loadUserConfig(file)).toEqual({
      providers: [entry],
      activeProviderId: 'p1',
    })
  })

  it('★ `enabled: true` 不落盘（缺省就是开——文件里不留噪声）', async () => {
    const file = await tempFile()
    await saveUserConfig(file, { providers: [{ id: 'p1', name: 'x', baseUrl: 'https://x/v1', enabled: true, models: [{ name: 'm', enabled: true }] }] })
    const 读回 = (await loadUserConfig(file)).providers?.[0]
    expect(读回?.enabled, '没写就是开，不存 true').toBeUndefined()
    expect(读回?.models?.[0]?.enabled).toBeUndefined()
  })

  it('★ 手改坏的字段不该让整份配置读不出来（只丢坏的那一项）', async () => {
    const file = await tempFile()
    await writeFile(file, JSON.stringify({
      providers: [
        { id: 'p1', baseUrl: 'https://ok/v1', models: [{ name: 'good', contextWindowTokens: '8000' }, 'garbage'] },
        { id: '', baseUrl: 'https://nope/v1' }, // 缺 id → 丢整条
      ],
    }))
    const user = await loadUserConfig(file)
    expect(user.providers).toHaveLength(1)
    expect(user.providers?.[0]?.models).toEqual([{ name: 'good', contextWindowTokens: '8000' }])
  })
})

describe('输入类型（决策 92）：新位 inputTypes 进白名单，旧位 vision 照收', () => {
  it('★ 只收 text/image、按规范顺序、去重；空数组/坏值 = 没声明', () => {
    expect(normalizeProviderModels([
      { name: 'a', inputTypes: ['image', 'text'] },
      { name: 'b', inputTypes: ['image', 'video'] },
      { name: 'c', inputTypes: [] },
      { name: 'd', inputTypes: 'image' },
    ])).toEqual([
      // 顺序是噪声：归一化器钉死「文本在前」，面板/比较/落盘都按它
      { name: 'a', inputTypes: ['text', 'image'] },
      { name: 'b', inputTypes: ['image'] },
      // 空数组与坏值都当「没声明」（继承提供方），而不是「一个都不支持」的空列表
      { name: 'c' },
      { name: 'd' },
    ])
  })

  it('★ 旧位 vision 照样认（手改过的配置不该因为一次面板保存就丢掉能力位）', () => {
    expect(normalizeProviderModels([{ name: 'a', vision: true }, { name: 'b', vision: 'yes' }])).toEqual([
      { name: 'a', vision: true },
      { name: 'b' },
    ])
  })

  it('★ 落盘往返：inputTypes 保真（面板存一次，读回还是那两种）', async () => {
    const file = await tempFile()
    const entry: ProviderEntry = {
      id: 'p1',
      name: 'x',
      baseUrl: 'https://x/v1',
      models: [{ name: 'see', inputTypes: ['text', 'image'] }],
    }
    await saveUserConfig(file, { providers: [entry], activeProviderId: 'p1' })
    expect(await loadUserConfig(file)).toEqual({ providers: [entry], activeProviderId: 'p1' })
  })
})

describe('normalizeCharsPerToken：字符串与数字都收，坏值丢 undefined', () => {  it('★ 合法（字符串/数字）都保留字面量（去空白）', () => {
    expect(normalizeCharsPerToken('2')).toBe('2')
    expect(normalizeCharsPerToken(2.5)).toBe('2.5') // 数字形态也认（手写 json 常见）
    expect(normalizeCharsPerToken(' 3 ')).toBe('3')
    expect(normalizeCharsPerToken(64)).toBe('64') // 上界含（区间是 (0, 64]）
  })

  it('★ 坏值一律 undefined（不抛——手改坏一项不该让整份配置读不出来）', () => {
    expect(normalizeCharsPerToken('')).toBeUndefined()
    expect(normalizeCharsPerToken('  ')).toBeUndefined()
    expect(normalizeCharsPerToken('abc')).toBeUndefined()
    expect(normalizeCharsPerToken('0')).toBeUndefined()
    expect(normalizeCharsPerToken(-1)).toBeUndefined()
    expect(normalizeCharsPerToken(65)).toBeUndefined() // 超上限 64
    expect(normalizeCharsPerToken(Infinity)).toBeUndefined()
    expect(normalizeCharsPerToken(undefined)).toBeUndefined()
    expect(normalizeCharsPerToken(null)).toBeUndefined()
    expect(normalizeCharsPerToken({})).toBeUndefined()
  })
})

describe('charsPerTokenForModel：模型级 > 提供方级 > 没声明', () => {
  const provider: ProviderEntry = {
    id: 'p1',
    name: 'x',
    baseUrl: 'https://x/v1',
    charsPerToken: '2',
    models: [
      { name: 'dense', charsPerToken: '1.5' },
      { name: 'plain' },
      { name: 'off', charsPerToken: '3', enabled: false },
    ],
  }

  it('★ 当前模型声明了密度 ⇒ 用它（不是提供方那个）', () => {
    expect(charsPerTokenForModel(provider, 'dense')).toBe('1.5')
  })

  it('★ 那条模型没声明 ⇒ 落提供方级（不是 undefined）', () => {
    expect(charsPerTokenForModel(provider, 'plain')).toBe('2')
    expect(charsPerTokenForModel(provider, '从不存在的模型')).toBe('2')
    expect(charsPerTokenForModel(provider, '')).toBe('2')
  })

  it('★ 关掉的模型不算数（它的密度不该还能改估算）', () => {
    expect(charsPerTokenForModel(provider, 'off')).toBe('2')
  })

  it('★ 没有提供方 ⇒ undefined（由 charsPerTokenOf 落缺省 4，不在这里猜）', () => {
    expect(charsPerTokenForModel(undefined, 'dense')).toBeUndefined()
    expect(charsPerTokenForModel({ id: 'p', name: 'n', baseUrl: 'https://x/v1' }, 'm')).toBeUndefined()
  })
})

describe('密度声明进模型清单与提供方条目（白名单不静默丢）', () => {
  it('★ normalizeProviderModels 搬 charsPerToken；坏值丢掉', () => {
    expect(normalizeProviderModels([
      { name: 'a', charsPerToken: '2' },
      { name: 'b', charsPerToken: '0' }, // 坏 → 丢
      { name: 'c', charsPerToken: 1.5 }, // 数字也认
    ])).toEqual([
      { name: 'a', charsPerToken: '2' },
      { name: 'b' },
      { name: 'c', charsPerToken: '1.5' },
    ])
  })

  it('★ loadUserConfig：提供方级密度归一化（数字也收、坏值丢）', async () => {
    const file = await tempFile()
    await writeFile(file, JSON.stringify({
      providers: [
        { id: 'p1', baseUrl: 'https://ok/v1', charsPerToken: 2 },
        { id: 'p2', baseUrl: 'https://bad/v1', charsPerToken: '0' },
      ],
    }))
    const user = await loadUserConfig(file)
    expect(user.providers?.[0]?.charsPerToken).toBe('2')
    expect('charsPerToken' in (user.providers?.[1] ?? {})).toBe(false)
  })

  it('★ 落盘往返：密度声明保真', async () => {
    const file = await tempFile()
    const entry: ProviderEntry = {
      id: 'p1',
      name: 'x',
      baseUrl: 'https://x/v1',
      charsPerToken: '1.5',
      models: [{ name: 'm', charsPerToken: '2' }],
    }
    await saveUserConfig(file, { providers: [entry], activeProviderId: 'p1' })
    expect(await loadUserConfig(file)).toEqual({ providers: [entry], activeProviderId: 'p1' })
  })
})
