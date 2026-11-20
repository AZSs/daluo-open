import { describe, expect, it } from 'vitest'

import type { PluginUiRowData } from '../src/pluginUiApi.ts'
import { 插件密钥上限, 插件文本上限, 初始草稿, 校验草稿, 密钥状态, 行值文案, 行控件 } from '../src/pluginUiForm.ts'

/**
 * 插件设置行的纯助手（`spec/plugin-ui.md` 的 text/secret 扩）：
 * ① kind → 控件映射不能猜（未知 kind 只读）；② 草稿上限与服务端同一口径；
 * ③ **secret 永远不回显**——初始草稿恒空、值文案只说状态。
 */

function row(over: Partial<PluginUiRowData> & Pick<PluginUiRowData, 'kind'>): PluginUiRowData {
  return { id: 'demo', label: '演示', value: '', ...over }
}

describe('kind → 控件', () => {
  it('四种 kind 各有控件；未知 kind 回退只读（不猜）', () => {
    expect(行控件('toggle')).toBe('switch')
    expect(行控件('select')).toBe('seg')
    expect(行控件('text')).toBe('text')
    expect(行控件('secret')).toBe('secret')
    expect(行控件('slider')).toBe('unsupported')
    expect(行控件('')).toBe('unsupported')
  })
})

describe('草稿', () => {
  it('text 用现值做初始草稿；secret/toggle/select 恒空', () => {
    expect(初始草稿(row({ kind: 'text', value: 'D:\\clips' }))).toBe('D:\\clips')
    expect(初始草稿(row({ kind: 'text', value: 42 }))).toBe('42')
    expect(初始草稿(row({ kind: 'text', value: null }))).toBe('')
    expect(初始草稿(row({ kind: 'secret', value: '', configured: true }))).toBe('')
    expect(初始草稿(row({ kind: 'toggle', value: true }))).toBe('')
  })

  it('上限与服务端同口径：text 200、secret 4096；其余行不走草稿', () => {
    expect(校验草稿(row({ kind: 'text' }), 'x'.repeat(插件文本上限))).toBeUndefined()
    expect(校验草稿(row({ kind: 'text' }), 'x'.repeat(插件文本上限 + 1))).toContain('最多 200 字符')
    expect(校验草稿(row({ kind: 'secret' }), 'x'.repeat(插件密钥上限))).toBeUndefined()
    expect(校验草稿(row({ kind: 'secret' }), 'x'.repeat(插件密钥上限 + 1))).toContain('最多 4096 字符')
    expect(校验草稿(row({ kind: 'toggle' }), 'x')).toContain('不走草稿')
  })
})

describe('展示文案', () => {
  it('secret 只展示「已设置 / 未设置」；明文不在任何文案里', () => {
    const secret = row({ kind: 'secret', value: '', configured: true })
    expect(密钥状态(true)).toBe('已设置')
    expect(密钥状态(undefined)).toBe('未设置')
    expect(行值文案(secret)).toBe('已设置')
    expect(行值文案(row({ kind: 'secret', configured: false }))).toBe('未设置')
    expect(JSON.stringify(行值文案(secret))).not.toContain('secret')
  })

  it('toggle/select/text 的文案走真值（select 用 option label）', () => {
    expect(行值文案(row({ kind: 'toggle', value: true }))).toBe('开')
    expect(行值文案(row({ kind: 'toggle', value: false }))).toBe('关')
    expect(行值文案(row({ kind: 'select', value: 'b', options: [{ value: 'a', label: '甲' }, { value: 'b', label: '乙' }] }))).toBe('乙')
    expect(行值文案(row({ kind: 'select', value: 'z' }))).toBe('z')
    expect(行值文案(row({ kind: 'text', value: 'hello' }))).toBe('hello')
  })
})
