/**
 * 提供方页的判据（`src/settings/provider.ts`）：回执解析、凭证话术、连接来源、草稿 ⇄ 保存/测试体、
 * 测连通分解文案、以及「保存/设为当前/测试」三条编排的失败路径。
 *
 * 编排层用假 `SettingsApi` 注入：验证「服务端为准」——保存用回执里的新目录、失败不静默、
 * 回执形状不认时重拉。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import type { SettingsApi } from '../../src/settings/api.ts'
import {
  activateProvider,
  blankProviderDraft,
  credentialText,
  initialProviderView,
  loadProviderCatalog,
  parseProviderCatalog,
  parseProviderReport,
  probeText,
  providerCatalogNote,
  providerConnectionNote,
  providerDraftOf,
  providerKeyPlaceholder,
  providerRunningText,
  providerSaveBody,
  providerTestBody,
  removeProvider,
  saveProviderDraft,
  testProviderDraft,
  type ProviderDraft,
} from '../../src/settings/provider.ts'
import { fakeCatalog, fakeModelGroups } from './fixtures.ts'

function fakeApi(overrides: Partial<SettingsApi>): SettingsApi {
  return {
    loadPluginRows: async () => ({ rows: [] }),
    setPluginValue: async () => ({}),
    loadProvider: async () => fakeCatalog(),
    saveProvider: async () => fakeCatalog(),
    testProvider: async () => ({ ok: true, baseUrl: 'http://x/v1' }),
    setDefaultModel: async () => ({}),
    ...overrides,
  }
}

const 草稿 = (patch: Partial<ProviderDraft> = {}): ProviderDraft => ({ ...blankProviderDraft(), ...patch })

describe('parseProviderCatalog：GET/POST /provider 回执', () => {
  it('正常回执：providers/active/envOverride 等字段逐条读出来', () => {
    const catalog = parseProviderCatalog(fakeCatalog())
    expect(catalog).not.toBeNull()
    expect(catalog?.providers.map((p) => p.id)).toEqual(['pv-a', 'pv-b'])
    expect(catalog?.providers[0]?.apiKeySet).toBe(true)
    expect(catalog?.providers[0]?.models.map((m) => m.name)).toEqual(['deepseek-v4-flash', 'deepseek-v4-pro'])
    expect(catalog?.activeProviderId).toBe('pv-a')
    expect(catalog?.runningModel).toBe('deepseek-v4-flash')
  })

  it('形状不认（缺 providers 数组）→ null', () => {
    expect(parseProviderCatalog(null)).toBeNull()
    expect(parseProviderCatalog({ providers: 'x' })).toBeNull()
    expect(parseProviderCatalog('x')).toBeNull()
  })

  it('缺 id 的条目被跳过；envOverride 只留字符串；缺省 false 不冒充 true', () => {
    const catalog = parseProviderCatalog({
      providers: [{ name: '没有 id' }, { id: 'a', name: 'A', baseUrl: 'http://a/v1' }],
      envOverride: ['DALUO_LLM_MODEL', 3],
    })
    expect(catalog?.providers).toHaveLength(1)
    expect(catalog?.envOverride).toEqual(['DALUO_LLM_MODEL'])
    expect(catalog?.userConfigEmpty).toBe(false)
    expect(catalog?.projectDotenv).toBe(false)
  })
})

describe('凭证话术：只写不读（只显示配没配 + 尾四位）', () => {
  it('有/没有凭证两句话；尾四位缺省不编造', () => {
    expect(credentialText(false, '')).toBe('还没配凭证')
    expect(credentialText(true, 'ab12')).toBe('已配置（尾四位 ab12）')
    expect(credentialText(true, '')).toBe('已配置（尾四位 ????）')
  })

  it('密钥输入框占位语（留空 = 不改动）', () => {
    expect(providerKeyPlaceholder(草稿())).toBe('还没配')
    expect(providerKeyPlaceholder(草稿({ apiKeySet: true, apiKeyHint: 'ab12' }))).toBe('已配置（尾四位 ab12）——留空不改动')
    expect(providerKeyPlaceholder(草稿({ apiKeySet: true }))).toBe('已配置（尾四位 ????）——留空不改动')
  })
})

describe('连接来源如实说明（旧 #pv-note）', () => {
  it('环境变量优先：明说网页改动无效', () => {
    const text = providerConnectionNote({ ...fakeCatalog(), envOverride: ['DALUO_LLM_BASE_URL', 'DALUO_LLM_API_KEY'] })
    expect(text).toContain('当前连接来自环境变量（DALUO_LLM_BASE_URL、DALUO_LLM_API_KEY）')
    expect(text).toContain('网页改动对这几项无效')
    expect(text).toContain('密钥只写不读')
  })

  it('没有提供方时区分「项目 .env」与「启动参数或别处」', () => {
    const base = { ...fakeCatalog(), providers: [], projectDotenv: true }
    expect(providerConnectionNote(base)).toContain('当前连接来自项目 .env（用户配置是空的）')
    expect(providerConnectionNote({ ...base, projectDotenv: false })).toContain('当前连接来自启动参数或别处')
  })

  it('有提供方：说「当前」那条', () => {
    expect(providerConnectionNote(fakeCatalog())).toContain('当前用列表里标着「当前」的那条')
  })

  it('当前进程在用那行', () => {
    expect(providerRunningText(fakeCatalog())).toBe('http://127.0.0.1:18999/v1 · deepseek-v4-flash')
  })
})

describe('草稿 ⇄ 服务端条目', () => {
  it('草稿绝不回填密钥；models 带窗口与开关', () => {
    const draft = providerDraftOf(fakeCatalog().providers[0]!)
    expect(draft.apiKey).toBe('')
    expect(draft.apiKeySet).toBe(true)
    expect(draft.apiKeyHint).toBe('ab12')
    expect(draft.models).toEqual([
      { name: 'deepseek-v4-flash', contextWindowTokens: '128000', enabled: true },
      { name: 'deepseek-v4-pro', contextWindowTokens: '', enabled: false },
    ])
  })

  it('进页选中态：优先当前那条；没有当前选第一条；空列表进新增态', () => {
    expect(initialProviderView(fakeCatalog()).selectedId).toBe('pv-a')
    const 无当前 = { ...fakeCatalog(), activeProviderId: '' }
    expect(initialProviderView(无当前).selectedId).toBe('pv-a')
    expect(initialProviderView({ ...fakeCatalog(), providers: [], activeProviderId: '' }).selectedId).toBeNull()
    expect(initialProviderView(null).draft.id).toBeUndefined()
  })
})

describe('providerSaveBody：草稿 → POST /provider', () => {
  it('空地址 / 非 http(s) 先挡下（与服务端同两句话）', () => {
    expect(providerSaveBody(草稿())).toEqual({ ok: false, error: '接口地址必填' })
    expect(providerSaveBody(草稿({ baseUrl: 'ftp://x' }))).toEqual({
      ok: false,
      error: '接口地址必须以 http:// 或 https:// 开头',
    })
  })

  it('新增：无 id；密钥留空就不发；models 整表带上（窗口空串不带）', () => {
    const result = providerSaveBody(
      草稿({
        name: ' 新网关 ',
        baseUrl: ' http://127.0.0.1:1/v1 ',
        models: [
          { name: 'm1', contextWindowTokens: '8000', enabled: true },
          { name: 'm2', contextWindowTokens: '', enabled: false },
        ],
      }),
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.body).toEqual({
      name: '新网关',
      baseUrl: 'http://127.0.0.1:1/v1',
      enabled: true,
      models: [{ name: 'm1', contextWindowTokens: '8000' }, { name: 'm2', enabled: false }],
      model: '',
    })
    expect(result.body.id).toBeUndefined()
    expect(result.body.apiKey).toBeUndefined()
  })

  it('编辑：带 id；用户真打了密钥才发（留空 = 不改动）', () => {
    const result = providerSaveBody(草稿({ id: 'pv-a', baseUrl: 'https://a/v1', apiKey: 'sk-new' }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.body.id).toBe('pv-a')
    expect(result.body.apiKey).toBe('sk-new')
  })
})

describe('providerTestBody：草稿 → POST /provider/test', () => {
  it('已存那条只发 id（服务端用存着的地址/密钥）；新增态发地址+密钥', () => {
    expect(providerTestBody(草稿({ id: 'pv-a', baseUrl: 'https://ignored/v1' }))).toEqual({ ok: true, body: { id: 'pv-a' } })
    expect(providerTestBody(草稿({ baseUrl: 'http://x/v1' }))).toEqual({ ok: true, body: { baseUrl: 'http://x/v1' } })
    expect(providerTestBody(草稿({ baseUrl: 'http://x/v1', apiKey: 'sk' }))).toEqual({
      ok: true,
      body: { baseUrl: 'http://x/v1', apiKey: 'sk' },
    })
  })

  it('新增态没填地址：先挡下（旧 pvTest 的原话）', () => {
    expect(providerTestBody(草稿())).toEqual({ ok: false, error: '先填接口地址再测' })
  })
})

describe('probeText：测连通分解显示（只列得出模型不算通）', () => {
  it('全通：清单 / 补全 / 耗时', () => {
    const text = probeText({ ok: true, modelsOk: true, models: ['m1', 'm2'], completionOk: true, probedModel: 'm1', ms: 42 })
    expect(text).toBe('通：清单 2 个 · 补全通 m1 · 42ms')
  })

  it('不通：清单取不到 / 补全不通 / 原话', () => {
    const text = probeText({
      ok: false,
      modelsOk: false,
      models: [],
      completionOk: false,
      probedModel: 'm1',
      ms: 7,
      errors: ['清单：401', '补全：quota'],
    })
    expect(text).toContain('不通：清单取不到')
    expect(text).toContain('补全不通 m1')
    expect(text).toContain('原话：清单：401；补全：quota')
  })

  it('没有可用型号：补全未测（如实说原因）；视觉真测带回答与真值', () => {
    const text = probeText({
      ok: false,
      modelsOk: true,
      models: [],
      completionOk: false,
      visionTested: true,
      visionAnswer: '红',
      visionGroundTruth: '#ff0000',
      ms: 9,
    })
    expect(text).toContain('补全未测（没有可用的型号）')
    expect(text).toContain('视觉：「红」/ 真值「#ff0000」')
    expect(probeText({ ok: true, modelsOk: true, models: [], completionOk: false, visionTested: true, ms: 1 })).toContain(
      '视觉：没答上来',
    )
  })

  it('parseProviderReport：形状不认 → null；数组字段过滤非字符串', () => {
    expect(parseProviderReport(null)).toBeNull()
    expect(parseProviderReport({ models: ['a', 2], errors: ['e', {}], ok: 'yes' })).toEqual({ models: ['a'], errors: ['e'] })
  })
})

describe('loadProviderCatalog：读目录', () => {
  it('成功：目录来自服务端', async () => {
    const result = await loadProviderCatalog(fakeApi({}))
    expect(result.error).toBeNull()
    expect(result.catalog?.providers).toHaveLength(2)
  })

  it('失败：错误带服务端原话', async () => {
    const result = await loadProviderCatalog(
      fakeApi({
        loadProvider: async () => {
          throw new ApiError('unauthorized', 401)
        },
      }),
    )
    expect(result.catalog).toBeNull()
    expect(result.error).toContain('读不到提供方配置')
    expect(result.error).toContain('unauthorized')
  })
})

describe('保存 / 设为当前 / 测试：服务端为准，失败不静默', () => {
  it('保存成功：用服务端回执的新目录，回执说「已保存（立刻生效）」', async () => {
    const result = await saveProviderDraft(
      fakeApi({
        saveProvider: async () => ({
          ...fakeCatalog(),
          providers: [{ ...fakeCatalog().providers[0]!, id: 'pv-new', name: '新的' }],
          activeProviderId: 'pv-new',
        }),
      }),
      草稿({ baseUrl: 'http://127.0.0.1:9/v1', name: '新的' }),
    )
    expect(result.error).toBeNull()
    expect(result.catalog?.providers[0]?.name).toBe('新的')
    expect(result.notice).toContain('提供方已保存')
    expect(result.notice).toContain('立刻生效')
  })

  it('保存失败：服务端原话进回执（不静默、不当成功）', async () => {
    const result = await saveProviderDraft(
      fakeApi({
        saveProvider: async () => {
          throw new ApiError('baseUrl 必须以 http:// 或 https:// 开头', 400)
        },
      }),
      草稿({ baseUrl: 'http://x/v1' }),
    )
    expect(result.catalog).toBeNull()
    expect(result.notice).toContain('没存上')
    expect(result.notice).toContain('baseUrl 必须以 http:// 或 https:// 开头')
  })

  it('保存前校验失败不发出请求', async () => {
    let called = false
    const result = await saveProviderDraft(
      fakeApi({
        saveProvider: async () => {
          called = true
          return {}
        },
      }),
      草稿(),
    )
    expect(called).toBe(false)
    expect(result.notice).toBe('接口地址必填')
  })

  it('保存成功但回执形状不认：重拉真值，不把「不认」当失败', async () => {
    const result = await saveProviderDraft(fakeApi({ saveProvider: async () => ({ nope: true }) }), 草稿({ baseUrl: 'http://x/v1' }))
    expect(result.catalog?.providers).toHaveLength(2)
    expect(result.notice).toContain('提供方已保存')
  })

  it('设为当前：成功回执带名字；失败如实转出', async () => {
    const ok = await activateProvider(fakeApi({}), 'pv-b', '备用')
    expect(ok.notice).toContain('已切到「备用」')
    const fail = await activateProvider(
      fakeApi({
        saveProvider: async () => {
          throw new ApiError('这个提供方已关闭：先打开它，或切到别的提供方', 409)
        },
      }),
      'pv-b',
      '备用',
    )
    expect(fail.notice).toContain('没切上')
    expect(fail.notice).toContain('这个提供方已关闭')
  })

  it('测试成功：分解文案 + 「测试通」回执', async () => {
    const result = await testProviderDraft(
      fakeApi({
        testProvider: async () => ({
          ok: true,
          baseUrl: 'http://x/v1',
          modelsOk: true,
          models: ['m1'],
          completionOk: true,
          probedModel: 'm1',
          ms: 5,
        }),
      }),
      草稿({ baseUrl: 'http://x/v1' }),
    )
    expect(result.ok).toBe(true)
    expect(result.text).toContain('通：清单 1 个')
    expect(result.notice).toContain('测试通：http://x/v1')
  })

  it('测试不通：回执取第一条原话；请求失败（非 2xx）说「测不了」', async () => {
    const 不通 = await testProviderDraft(
      fakeApi({ testProvider: async () => ({ ok: false, modelsOk: false, completionOk: false, errors: ['连不上上游'] }) }),
      草稿({ id: 'pv-a', baseUrl: 'http://x/v1' }),
    )
    expect(不通.notice).toContain('测试不通：连不上上游')
    expect(不通.text).toContain('不通：清单取不到')

    const 抛错 = await testProviderDraft(
      fakeApi({
        testProvider: async () => {
          throw new ApiError('baseUrl 必须以 http:// 或 https:// 开头', 400)
        },
      }),
      草稿({ id: 'pv-a', baseUrl: 'http://x/v1' }),
    )
    expect(抛错.text).toBeNull()
    expect(抛错.notice).toContain('测不了：baseUrl 必须以 http:// 或 https:// 开头')
  })
})

describe("删除提供方：两段式确认后 POST {op:'remove'}", () => {
  it('成功：用服务端回执的新目录 + 「已删除」回执', async () => {
    const result = await removeProvider(fakeApi({}), 'pv-b', '备用')
    expect(result.error).toBeNull()
    expect(result.notice).toBe('已删除「备用」')
    expect(result.catalog?.providers).toHaveLength(2)
  })

  it('失败：服务端原话进回执（不静默）', async () => {
    const result = await removeProvider(
      fakeApi({
        saveProvider: async () => {
          throw new ApiError('当前提供方不能删：先切到别的提供方', 409)
        },
      }),
      'pv-a',
      '本地网关',
    )
    expect(result.catalog).toBeNull()
    expect(result.notice).toContain('没删成')
    expect(result.notice).toContain('当前提供方不能删')
  })

  it('成功但回执形状不认：重拉真值，仍然说「已删除」', async () => {
    const result = await removeProvider(fakeApi({ saveProvider: async () => ({ nope: true }) }), 'pv-b', '备用')
    expect(result.catalog?.providers).toHaveLength(2)
    expect(result.notice).toBe('已删除「备用」')
  })
})

describe('目录现状摘要', () => {
  it('空目录分两种：没有提供方 / 请求失败', () => {
    expect(providerCatalogNote([], 0)).toContain('还没有提供方')
    expect(providerCatalogNote([], 2)).toContain('模型目录取不到')
  })

  it('有分组：组数 + 模型总数（失败原因逐组画在页面上，摘要不重复）', () => {
    expect(providerCatalogNote(fakeModelGroups(), 2)).toBe('目录里有 2 组、2 个模型；失败原因逐组标在下面。')
  })
})
