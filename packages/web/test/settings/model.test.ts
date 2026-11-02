/**
 * 模型页的判据（`src/settings/model.ts`）：窗口徽章、分组目录视图（当前/默认标记 + 失败原因）、
 * 目录摘要（取不到时如实说）、以及「保存新会话默认」的编排。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import type { SettingsApi } from '../../src/settings/api.ts'
import {
  catalogSummary,
  currentModelText,
  defaultModelText,
  modelGroupsView,
  saveDefaultModel,
  windowBadge,
} from '../../src/settings/model.ts'
import { fakeModelGroups } from './fixtures.ts'

function fakeApi(overrides: Partial<SettingsApi>): SettingsApi {
  return {
    loadPluginRows: async () => ({ rows: [] }),
    setPluginValue: async () => ({}),
    loadProvider: async () => ({}),
    saveProvider: async () => ({}),
    testProvider: async () => ({}),
    setDefaultModel: async () => ({ model: 'deepseek-v4-pro', defaultSaved: true }),
    ...overrides,
  }
}

describe('windowBadge：窗口数字 → 徽章（只做展示）', () => {
  it('1M / 128K / 原样 / 不画', () => {
    expect(windowBadge('1000000')).toBe('1M')
    expect(windowBadge('2000000')).toBe('2M')
    expect(windowBadge('128000')).toBe('128K')
    expect(windowBadge('8000')).toBe('8K')
    expect(windowBadge('8500')).toBe('8500')
    expect(windowBadge('')).toBe('')
    expect(windowBadge('不是数字')).toBe('')
    expect(windowBadge('0')).toBe('')
    expect(windowBadge(undefined)).toBe('')
  })
})

describe('modelGroupsView：分组目录 + 当前/默认标记', () => {
  it('逐组保留 name/baseUrl/active/failure 与每个模型的标记', () => {
    const views = modelGroupsView(fakeModelGroups(), 'deepseek-v4-flash', 'deepseek-v4-pro')
    expect(views).toHaveLength(2)
    expect(views[0]?.name).toBe('本地网关')
    expect(views[0]?.active).toBe(true)
    expect(views[0]?.rows.map((row) => row.name)).toEqual(['deepseek-v4-flash', 'deepseek-v4-pro'])
    expect(views[0]?.rows[0]).toEqual({
      name: 'deepseek-v4-flash',
      contextWindowTokens: '128000',
      current: true,
      isDefault: false,
      badge: '128K',
    })
    expect(views[0]?.rows[1]?.isDefault).toBe(true)
    expect(views[0]?.rows[1]?.badge).toBe('1M')
    expect(views[1]?.failure).toBe('连不上：ECONNREFUSED')
  })

  it('当前/默认不在目录里：没有行被标记（不硬塞一行假模型）', () => {
    const views = modelGroupsView(fakeModelGroups(), '目录外模型', null)
    expect(views.flatMap((view) => view.rows).some((row) => row.current)).toBe(false)
    expect(views.flatMap((view) => view.rows).some((row) => row.isDefault)).toBe(false)
  })
})

describe('catalogSummary：目录摘要（取不到就如实说）', () => {
  it('没有任何分组：说清可能是「没有提供方」或「请求失败」', () => {
    expect(catalogSummary([])).toContain('取不到模型目录')
    expect(catalogSummary([])).toContain('去「提供方」页配一条')
  })

  it('有分组：总数含当前/默认（平表口径）+ provider 真回数 + 失败原因', () => {
    const text = catalogSummary(fakeModelGroups(), 'deepseek-v4-flash', 'deepseek-v4-pro')
    expect(text).toContain('2 个可选（provider 回了 2 个）')
    expect(text).toContain('目录取不到——备用：连不上：ECONNREFUSED')
  })

  it('当前/默认不在任何组里也要算进总数，并如实说是「设置里的已知模型」', () => {
    const text = catalogSummary(fakeModelGroups(), '目录外的当前', null)
    expect(text).toContain('3 个可选（provider 回了 2 个，另有 1 个来自设置里的「已知模型」）')
  })
})

describe('当前/默认的显示值', () => {
  it('取不到就如实说，不编模型名', () => {
    expect(currentModelText(null)).toContain('还没有会话')
    expect(currentModelText('m1')).toBe('m1')
    expect(defaultModelText(null)).toContain('服务端没给默认值')
    expect(defaultModelText('m1')).toBe('m1')
  })
})

describe('saveDefaultModel：POST /session-model（不带 session，只存默认）', () => {
  it('成功：回执用服务端给的模型名', async () => {
    const result = await saveDefaultModel(fakeApi({}), 'deepseek-v4-pro')
    expect(result.ok).toBe(true)
    expect(result.notice).toBe('已存：新会话默认 deepseek-v4-pro')
  })

  it('服务端说默认没存上（defaultSaved:false）：如实转出，不当成功', async () => {
    const result = await saveDefaultModel(fakeApi({ setDefaultModel: async () => ({ defaultSaved: false }) }), 'm1')
    expect(result.ok).toBe(true)
    expect(result.notice).toContain('默认没存上')
  })

  it('失败：服务端原话进回执；空模型在本地先挡', async () => {
    const fail = await saveDefaultModel(
      fakeApi({
        setDefaultModel: async () => {
          throw new ApiError('缺 model（非空模型名）', 400)
        },
      }),
      'm1',
    )
    expect(fail.ok).toBe(false)
    expect(fail.notice).toContain('没存上：缺 model（非空模型名）')
    expect(await saveDefaultModel(fakeApi({}), '  ')).toEqual({ ok: false, notice: '先选一个模型' })
  })
})
