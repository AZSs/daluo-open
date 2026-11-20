import { describe, expect, it } from 'vitest'

import { 插件设置分区s, 行所属插件 } from '../src/pluginSections.ts'
import type { PluginUiRowData } from '../src/pluginUiApi.ts'

/**
 * 设置面板的插件分区（2026-11-20 用户口径：插件都要有自己的独立分区）。
 * 判据：前缀归组、标题优先级、已认领去重、稳定排序。
 */
function 行(id: string, 额外: Partial<PluginUiRowData> = {}): PluginUiRowData {
  return { id, label: id, kind: 'toggle', value: false, ...额外 } as PluginUiRowData
}

describe('行所属插件', () => {
  it('取第一个冒号前缀；没有冒号/空前缀回空串（不归组）', () => {
    expect(行所属插件('popo-channel:enabled')).toBe('popo-channel')
    expect(行所属插件('dsh-skin:active')).toBe('dsh-skin')
    expect(行所属插件('nocolon')).toBe('')
    expect(行所属插件(':leading')).toBe('')
    expect(行所属插件('')).toBe('')
  })
})

describe('插件设置分区', () => {
  it('按插件归组；标题优先 pluginTitle，其次插件清单 title，最后 id', () => {
    const 分区 = 插件设置分区s(
      [
        行('popo-channel:enabled', { pluginTitle: 'POPO 机器人通道' }),
        行('popo-channel:app-key', { pluginTitle: 'POPO 机器人通道' }),
        行('boot-animation:pieces'),
      ],
      new Map([['boot-animation', '启动动画']]),
      new Set(),
    )
    expect(分区.map((项) => ({ id: 项.id, title: 项.title, n: 项.rows.length }))).toEqual([
      { id: 'boot-animation', title: '启动动画', n: 1 },
      { id: 'popo-channel', title: 'POPO 机器人通道', n: 2 },
    ])
  })

  it('★ 已有自定义分区页的插件不再生成通用分区（同一插件只一个分区）', () => {
    const 分区 = 插件设置分区s(
      [行('popo-channel:enabled', { pluginTitle: 'POPO 机器人通道' }), 行('boot-animation:pieces')],
      new Map([['boot-animation', '启动动画']]),
      new Set(['popo-channel']),
    )
    expect(分区.map((项) => 项.id)).toEqual(['boot-animation'])
  })

  it('无插件的散行（无前缀）被忽略；同前缀行保持原顺序', () => {
    const 分区 = 插件设置分区s([行('x'), 行('p:b'), 行('p:a')], new Map(), new Set())
    expect(分区).toHaveLength(1)
    expect(分区[0]!.rows.map((row) => row.id)).toEqual(['p:b', 'p:a'])
  })
})
