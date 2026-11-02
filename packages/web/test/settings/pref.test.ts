/**
 * 通用设置页的纯映射判据（`src/settings/pref.ts`）：字号步进/夹区间、缩放 `'auto' | number`
 * 的界面键、分段控件当前值、点击补丁、权限档标签。
 *
 * 全部直接 import 纯函数（旧页面这些行为由 `new Function` 切 `page.js` 的 `pref-core` 段判，
 * 迁 React 后改成同一份实现的直接单测——判据不跟渲染层走）。
 */
import { describe, expect, it } from 'vitest'

import type { Prefs } from '../../src/lib/types.ts'
import {
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  goalModeFromSeg,
  processDisplayFromSeg,
  profileLabel,
  scaleFromSeg,
  scaleKey,
  segPatch,
  segValueOf,
  sendWhileBusyFromSeg,
  stepFontSize,
  themeFromSeg,
} from '../../src/settings/pref.ts'

const 基准: Prefs = {
  theme: 'system',
  fontSize: 14,
  scale: 'auto',
  sendWhileBusy: 'queued',
  processDisplay: 'fold',
  goalMode: false,
}

describe('字号步进（旧 stepFont 同口径：12–18 整数，越界夹住不报错）', () => {
  it('中间值 ±1', () => {
    expect(stepFontSize(14, 1)).toBe(15)
    expect(stepFontSize(14, -1)).toBe(13)
  })

  it('上界夹在 18、下界夹在 12', () => {
    expect(stepFontSize(FONT_SIZE_MAX, 1)).toBe(18)
    expect(stepFontSize(18, 5)).toBe(18)
    expect(stepFontSize(FONT_SIZE_MIN, -1)).toBe(12)
    expect(stepFontSize(12, -5)).toBe(12)
    expect(FONT_SIZE_MIN).toBe(12)
    expect(FONT_SIZE_MAX).toBe(18)
  })

  it('非数字回落缺省 14；小数先四舍五入', () => {
    expect(stepFontSize('不是数字', 0)).toBe(14)
    expect(stepFontSize(undefined, 1)).toBe(15)
    expect(stepFontSize(14.4, 1)).toBe(15)
    expect(stepFontSize(14.6, 1)).toBe(16)
  })
})

describe('缩放偏好 ⇄ 分段按钮键（scale: auto | 1 | 1.25 | 1.5 | 2）', () => {
  it('数字档位 → 界面键', () => {
    expect(scaleKey('auto')).toBe('auto')
    expect(scaleKey(1)).toBe('1')
    expect(scaleKey(1.25)).toBe('1.25')
    expect(scaleKey(1.5)).toBe('1.5')
    expect(scaleKey(2)).toBe('2')
  })

  it('认不出的值回落 auto（与服务端 normalizeUiScale 同向：宁可保守）', () => {
    expect(scaleKey(1.3 as Prefs['scale'])).toBe('auto')
    expect(scaleKey(Number.NaN as Prefs['scale'])).toBe('auto')
    expect(scaleFromSeg('bogus')).toBe('auto')
    expect(scaleFromSeg('3')).toBe('auto')
  })

  it('界面键 → 真值（数字不是字符串）', () => {
    expect(scaleFromSeg('auto')).toBe('auto')
    expect(scaleFromSeg('1')).toBe(1)
    expect(scaleFromSeg('1.5')).toBe(1.5)
  })
})

describe('其它三态/开关的映射（服务端归一化的同口径）', () => {
  it('主题：只认 light/dark，其余回落 system', () => {
    expect(themeFromSeg('light')).toBe('light')
    expect(themeFromSeg('dark')).toBe('dark')
    expect(themeFromSeg('system')).toBe('system')
    expect(themeFromSeg('随便')).toBe('system')
  })

  it('跑着时发送：steering 之外回落 queued（不打断）', () => {
    expect(sendWhileBusyFromSeg('steering')).toBe('steering')
    expect(sendWhileBusyFromSeg('queued')).toBe('queued')
    expect(sendWhileBusyFromSeg('nope')).toBe('queued')
  })

  it('过程显示：expand 之外回落 fold', () => {
    expect(processDisplayFromSeg('expand')).toBe('expand')
    expect(processDisplayFromSeg('nope')).toBe('fold')
  })

  it('goalMode 只认字面 on（一个手滑的字符串不该把闸打开）', () => {
    expect(goalModeFromSeg('on')).toBe(true)
    expect(goalModeFromSeg('off')).toBe(false)
    expect(goalModeFromSeg('true')).toBe(false)
    expect(goalModeFromSeg('ON')).toBe(false)
  })
})

describe('segValueOf：每个分段控件当前按下的键', () => {
  it('默认偏好', () => {
    expect(segValueOf('theme', 基准)).toBe('system')
    expect(segValueOf('scale', 基准)).toBe('auto')
    expect(segValueOf('sendWhileBusy', 基准)).toBe('queued')
    expect(segValueOf('processDisplay', 基准)).toBe('fold')
    expect(segValueOf('goalMode', 基准)).toBe('off')
  })

  it('偏好变了的回显（数字缩放 / goalMode 开）', () => {
    const p: Prefs = { ...基准, theme: 'dark', scale: 1.5, sendWhileBusy: 'steering', processDisplay: 'expand', goalMode: true }
    expect(segValueOf('theme', p)).toBe('dark')
    expect(segValueOf('scale', p)).toBe('1.5')
    expect(segValueOf('sendWhileBusy', p)).toBe('steering')
    expect(segValueOf('processDisplay', p)).toBe('expand')
    expect(segValueOf('goalMode', p)).toBe('on')
  })
})

describe('segPatch：一次点击 → POST /settings 补丁', () => {
  it('四项三态/开关都产出强类型值', () => {
    expect(segPatch('theme', 'dark')).toEqual({ theme: 'dark' })
    expect(segPatch('scale', '1.25')).toEqual({ scale: 1.25 })
    expect(segPatch('scale', 'auto')).toEqual({ scale: 'auto' })
    expect(segPatch('sendWhileBusy', 'steering')).toEqual({ sendWhileBusy: 'steering' })
    expect(segPatch('processDisplay', 'expand')).toEqual({ processDisplay: 'expand' })
    expect(segPatch('goalMode', 'on')).toEqual({ goalMode: true })
    expect(segPatch('goalMode', 'off')).toEqual({ goalMode: false })
  })
})

describe('权限档标签（不露内部标识）', () => {
  it('三个已知档 + 空值缺省', () => {
    expect(profileLabel('read-only')).toBe('只读')
    expect(profileLabel('workspace')).toBe('工作区')
    expect(profileLabel('danger-full')).toBe('完全权限')
    expect(profileLabel(null)).toBe('（未设：按缺省）')
    expect(profileLabel('')).toBe('（未设：按缺省）')
    expect(profileLabel('custom')).toBe('custom')
  })
})
