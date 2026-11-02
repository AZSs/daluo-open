/**
 * 插件设置行的判据（`src/settings/plugin.ts`）：
 *   · 三种控件的**值/禁用态**映射（toggle/select/text + 认不出的 kind 如实说）；
 *   · 改值编排：**先 POST、再无条件重拉**（不做乐观更新）；失败提示带服务端原话；
 *   · 回执形状与空态。
 *
 * 编排函数只依赖 `SettingsApi` 接口 ⇒ 用假 api 直接覆盖失败路径，不需要 jsdom/网络。
 */
import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import type { PluginUiRow } from '../../src/lib/types.ts'
import type { SettingsApi } from '../../src/settings/api.ts'
import {
  applyPluginValue,
  loadPluginRowsFrom,
  parsePluginRows,
  pluginRowControl,
  rowValueForSeg,
} from '../../src/settings/plugin.ts'
import { fakePluginRows } from './fixtures.ts'

interface FakeCalls {
  calls: string[]
}

function fakeApi(overrides: Partial<SettingsApi>, calls: string[] = []): SettingsApi {
  return {
    loadPluginRows: async () => {
      calls.push('load')
      return { rows: fakePluginRows() }
    },
    setPluginValue: async (id, value) => {
      calls.push(`set:${id}:${JSON.stringify(value)}`)
      return { id, value }
    },
    loadProvider: async () => {
      calls.push('provider')
      return {}
    },
    saveProvider: async () => {
      calls.push('saveProvider')
      return {}
    },
    testProvider: async () => {
      calls.push('testProvider')
      return {}
    },
    setDefaultModel: async () => {
      calls.push('setDefaultModel')
      return {}
    },
    ...overrides,
  }
}

function 行(id: string): PluginUiRow {
  const row = fakePluginRows().find((item) => item.id === id)
  if (row === undefined) throw new Error(`fixture 缺 ${id}`)
  return row
}

describe('pluginRowControl：三种控件的值与禁用态', () => {
  it('toggle：开/关两枚 seg，aria-pressed 跟随 value；savingId 只禁用它自己', () => {
    const on = pluginRowControl(行('row-toggle'), null)
    expect(on.kind).toBe('seg')
    if (on.kind !== 'seg') return
    expect(on.disabled).toBe(false)
    expect(on.segments).toEqual([
      { value: 'true', label: '开', pressed: true },
      { value: 'false', label: '关', pressed: false },
    ])

    const off = pluginRowControl({ ...行('row-toggle'), value: false }, null)
    if (off.kind !== 'seg') return
    expect(off.segments.find((s) => s.value === 'true')?.pressed).toBe(false)
    expect(off.segments.find((s) => s.value === 'false')?.pressed).toBe(true)

    const saving = pluginRowControl(行('row-toggle'), 'row-toggle')
    if (saving.kind !== 'seg') return
    expect(saving.disabled).toBe(true)
    // 别的行不被连带禁用
    const other = pluginRowControl(行('row-select'), 'row-toggle')
    if (other.kind !== 'seg') return
    expect(other.disabled).toBe(false)
  })

  it('select：每个 option 一枚 seg，按 value 高亮；没有 options 如实说不认', () => {
    const control = pluginRowControl(行('row-select'), null)
    expect(control.kind).toBe('seg')
    if (control.kind !== 'seg') return
    expect(control.segments).toEqual([
      { value: 'debug', label: '调试', pressed: false },
      { value: 'info', label: '普通', pressed: true },
    ])

    const 缺选项 = pluginRowControl({ ...行('row-select'), options: [] }, null)
    expect(缺选项.kind).toBe('unknown')
    if (缺选项.kind !== 'unknown') return
    expect(缺选项.text).toContain('没有 options')
  })

  it('text：值原样（非字符串转字符串），保存态跟随 savingId', () => {
    const control = pluginRowControl(行('row-text'), null)
    expect(control).toEqual({ kind: 'text', value: '现有备注', disabled: false })
    expect(pluginRowControl({ ...行('row-text'), value: 42 }, null)).toEqual({ kind: 'text', value: '42', disabled: false })
    expect(pluginRowControl(行('row-text'), 'row-text')).toEqual({ kind: 'text', value: '现有备注', disabled: true })
  })

  it('认不出的 kind 如实说（不猜、不静默）', () => {
    const control = pluginRowControl({ id: 'x', label: 'x', kind: 'slider' as PluginUiRow['kind'] }, null)
    expect(control.kind).toBe('unknown')
    if (control.kind !== 'unknown') return
    expect(control.text).toBe('这个控件本页不认：slider')
  })
})

describe('rowValueForSeg：按钮键 → POST 真值', () => {
  it('toggle 要 boolean（服务端只收 boolean），select 原样字符串', () => {
    expect(rowValueForSeg(行('row-toggle'), 'true')).toBe(true)
    expect(rowValueForSeg(行('row-toggle'), 'false')).toBe(false)
    expect(rowValueForSeg(行('row-select'), 'debug')).toBe('debug')
  })
})

describe('parsePluginRows：回执形状', () => {
  it('正常回执逐行保留 label/kind/value/options/note', () => {
    const rows = parsePluginRows({ rows: fakePluginRows() })
    expect(rows).not.toBeNull()
    expect(rows?.map((row) => row.kind)).toEqual(['toggle', 'select', 'text'])
  })

  it('形状不认就 null（不当空态骗自己）', () => {
    expect(parsePluginRows(null)).toBeNull()
    expect(parsePluginRows('rows')).toBeNull()
    expect(parsePluginRows({ rows: 'x' })).toBeNull()
    expect(parsePluginRows({})).toBeNull()
  })

  it('缺 id/label/kind 的行被跳过；坏 option 被过滤', () => {
    expect(parsePluginRows({ rows: [{ label: '缺 id', kind: 'toggle' }] })).toEqual([])
    expect(parsePluginRows({ rows: [{ id: 'a', label: 'x', kind: 'toggle', options: [{ value: 1 }, { value: 'v', label: 'l' }] }] })).toEqual([
      { id: 'a', label: 'x', kind: 'toggle', value: undefined, options: [{ value: 'v', label: 'l' }] },
    ])
  })
})

describe('loadPluginRowsFrom：读真值', () => {
  it('成功：行来自服务端', async () => {
    const result = await loadPluginRowsFrom(fakeApi({}))
    expect(result.error).toBeNull()
    expect(result.rows).toHaveLength(3)
  })

  it('失败：错误带上服务端原话（不吞成空列表）', async () => {
    const result = await loadPluginRowsFrom(
      fakeApi({
        loadPluginRows: async () => {
          throw new ApiError('插件行读不出来：注册表坏了', 500)
        },
      }),
    )
    expect(result.rows).toEqual([])
    expect(result.error).toContain('读不到插件设置行')
    expect(result.error).toContain('注册表坏了')
  })

  it('回执形状不认：如实报，不当空态', async () => {
    const result = await loadPluginRowsFrom(fakeApi({ loadPluginRows: async () => ({ nope: true }) }))
    expect(result.error).toContain('没有 rows 数组')
  })
})

describe('applyPluginValue：先 POST，再无条件重拉（不做乐观更新）', () => {
  it('成功：POST 后重拉真值；返回值来自重拉而不是点击值', async () => {
    const calls: string[] = []
    const api = fakeApi(
      {
        setPluginValue: async (id, value) => {
          calls.push(`set:${id}:${JSON.stringify(value)}`)
          // 服务端把 true 归一化成 false（模拟「服务端才是真相」）：页面必须显示 false
          return { id, value: false }
        },
        loadPluginRows: async () => {
          calls.push('load')
          return { rows: [{ id: 'row-toggle', label: '拒绝 bash', kind: 'toggle', value: false }] }
        },
      },
      calls,
    )
    const result = await applyPluginValue(api, 'row-toggle', true)
    expect(calls).toEqual(['set:row-toggle:true', 'load'])
    expect(result.error).toBeNull()
    expect(result.rows[0]?.value).toBe(false)
  })

  it('失败：如实提示 + 仍然重拉（界面回到服务端真值）', async () => {
    const calls: string[] = []
    const api = fakeApi(
      {
        setPluginValue: async () => {
          calls.push('set')
          throw new ApiError('行 row-toggle 是开关，只接受 true / false', 400)
        },
        loadPluginRows: async () => {
          calls.push('load')
          return { rows: [{ id: 'row-toggle', label: '拒绝 bash', kind: 'toggle', value: true }] }
        },
      },
      calls,
    )
    const result = await applyPluginValue(api, 'row-toggle', 'yes')
    expect(calls).toEqual(['set', 'load'])
    expect(result.error).toContain('插件设置没生效')
    expect(result.error).toContain('只接受 true / false')
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]?.value).toBe(true)
  })

  it('写失败 + 重拉也失败：两件事都如实说', async () => {
    const api = fakeApi({
      setPluginValue: async () => {
        throw new Error('写不进去')
      },
      loadPluginRows: async () => {
        throw new Error('读不回来')
      },
    })
    const result = await applyPluginValue(api, 'x', true)
    expect(result.rows).toEqual([])
    expect(result.error).toContain('插件设置没生效：写不进去')
    expect(result.error).toContain('重拉也没成功')
    expect(result.error).toContain('读不回来')
  })
})
