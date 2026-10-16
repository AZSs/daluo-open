import { describe, expect, it } from 'vitest'

import { clampFontSize, normalizeGoalMode, normalizeProcessDisplay, normalizeSendWhileBusy, normalizeTheme, normalizeVim } from '../../src/settings/settings.ts'
import { goalModeFromEnv } from '../../src/agent/goal-mode.ts'

describe('界面偏好的取值规则（spec/settings.md 决策 5）', () => {
  it('★ 字号夹在区间内；非数字回落缺省（手改坏一个 999 不该把页面搞崩）', () => {
    expect(clampFontSize(14)).toBe(14)
    expect(clampFontSize(999)).toBe(18)
    expect(clampFontSize(1)).toBe(12)
    expect(clampFontSize(13.6)).toBe(14) // 取整
    expect(clampFontSize('16')).toBe(16) // 字符串数字也认（手改配置文件常见）
    expect(clampFontSize('乱写')).toBe(14)
    expect(clampFontSize(undefined)).toBe(14)
  })

  it('★ 三态取值：乱写一律回落**安全缺省**（主题→system、跑着时发送→queued 不打断、过程→fold）', () => {
    expect(normalizeTheme('dark')).toBe('dark')
    expect(normalizeTheme('light')).toBe('light')
    expect(normalizeTheme('乱写')).toBe('system')
    expect(normalizeSendWhileBusy('steering')).toBe('steering')
    expect(normalizeSendWhileBusy('乱写'), '安全缺省 = 不打断正在跑的回合').toBe('queued')
    expect(normalizeProcessDisplay('expand')).toBe('expand')
    expect(normalizeProcessDisplay('乱写')).toBe('fold')
  })
})

describe('目标模式（spec/a2-plan-goal.md 演进：用户显式开启、缺省关）', () => {
  it('normalizeGoalMode：只认 on，其余一律 off（缺省关）', () => {
    expect(normalizeGoalMode('on')).toBe('on')
    expect(normalizeGoalMode('off')).toBe('off')
    expect(normalizeGoalMode(undefined)).toBe('off')
    expect(normalizeGoalMode('true')).toBe('off') // 形状不对不猜
  })

  it('normalizeVim：只认 on，其余一律 off（缺省关——不替所有人换掉输入习惯）', () => {
    expect(normalizeVim('on')).toBe('on')
    expect(normalizeVim('off')).toBe('off')
    expect(normalizeVim(undefined)).toBe('off')
    expect(normalizeVim('true')).toBe('off') // 形状不对不猜（同 goalMode 那把尺子）
  })

  it('goalModeFromEnv：只认 1/true/on/yes（大小写不敏感），缺省关', () => {
    expect(goalModeFromEnv({ DALUO_GOAL: '1' })).toBe(true)
    expect(goalModeFromEnv({ DALUO_GOAL: 'ON' })).toBe(true)
    expect(goalModeFromEnv({ DALUO_GOAL: 'yes' })).toBe(true)
    expect(goalModeFromEnv({ DALUO_GOAL: '0' })).toBe(false)
    expect(goalModeFromEnv({ DALUO_GOAL: '' })).toBe(false)
    expect(goalModeFromEnv({})).toBe(false) // **缺省关**
  })
})
