import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { ComposerStatus, 运行读数, 静默阈值 } from '../src/components/ComposerStatus.tsx'

/**
 * **输入卡下方的一行运行读数**（模块 23 帧 09，修订决策 94）。
 *
 * 决策 94 当年删掉的是「旧的 composer-status」：一行灰字 `◌ 运行中 · 25s`，和流内进度行
 * 重复摆同一个秒数。帧 09 改成：输入卡顶沿进度线负责「在动」，卡下这一行给唯一一份读数，
 * 静默 ≥15 秒换成琥珀色告警 + 停止。这里钉四件事：
 * ① 不在跑时整行不渲染；② 正常态说「思考中 · 已 N 秒」并给 Enter/Shift+Enter 提示；
 * ③ 静默阈值是 15 秒，过阈值后不再说「思考中」；④ 分钟级读数走「1 分 5 秒」，不写成 65 秒。
 */
const 画 = (在跑: boolean): string =>
  renderToStaticMarkup(createElement(ComposerStatus, { 在跑, 活动键: 'k' }))

describe('输入卡下方运行读数（帧 09）', () => {
  it('不在跑时整行不渲染（不占位、不挂空 span）', () => {
    expect(画(false)).toBe('')
  })

  it('★ 正常态：转圈 + 「思考中 · 已 N 秒」+ Enter/Shift+Enter 提示', () => {
    const html = 画(true)
    expect(html).toContain('run-line')
    expect(html).toContain('spinner')
    expect(html).toContain('思考中')
    expect(html).toContain('已 ')
    expect(html).toContain('Enter 排队 · Shift+Enter 插话')
    expect(html).not.toContain('run-line quiet')
  })

  it('★ 静默阈值是 15 秒：14 秒仍算思考中，15 秒起改口', () => {
    expect(静默阈值).toBe(15)
    expect(运行读数(14, 14).静默).toBe(false)
    expect(运行读数(15, 15).静默).toBe(true)
    expect(运行读数(15, 15).前 + String(运行读数(15, 15).数)).toContain('已 15')
    expect(运行读数(15, 15).后).toContain('无新输出（仍在跑，可停止）')
  })

  it('★ 静默态不再说「思考中」：如实说还在跑、只是没输出，并带总时长', () => {
    const 读数 = 运行读数(42, 65)
    expect(读数.前).not.toContain('思考中')
    expect(读数.前 + String(读数.数) + 读数.后).toContain('已 42 秒无新输出（仍在跑，可停止）· 已 1 分 5 秒')
  })

  it('分钟级读数用「N 分 M 秒」，整分钟不拖 0 秒', () => {
    expect(运行读数(15, 60).后).toContain('· 已 1 分')
    expect(运行读数(15, 60).后).not.toContain('1 分 0 秒')
    expect(运行读数(15, 125).后).toContain('2 分 5 秒')
  })
})
