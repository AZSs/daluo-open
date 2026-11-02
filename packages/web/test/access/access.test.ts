import { describe, expect, it } from 'vitest'

import {
  ACCESS_MENU_NOTE,
  ACCESS_NO_SESSION_NOTE,
  ACCESS_PROFILES,
  PROFILE_LABEL,
  accessChipAria,
  accessChipText,
  accessChipTitle,
  accessFailureNote,
  accessMenuItems,
  accessSwitchNote,
  deriveAccessProfile,
  isAccessProfile,
  lastPolicyProfile,
  maxEventSeq,
  profileLabel,
  resolveAccessProfile,
  type ProfileOverride,
} from '../../src/access/access.ts'
import { ACCESS_MENU_WIDTH, accessMenuStyle } from '../../src/access/position.ts'
import type { Ev } from '../../src/lib/types.ts'

/**
 * 权限档的纯函数判据（旧页 `renderAccess` / `renderAccessMenu` / `setAccessProfile` 的取值链与文案）：
 * ①`会话事件 last-wins ?? 启动环境`；②芯片/菜单文案（含「启动环境」与「这个会话改过」的区别）；
 * ③切档成功后的本地覆盖（不许乐观置状态）；④菜单向上开的落点（缩放要除回布局空间）。
 */
function event(type: string, seq: number, patch: Record<string, unknown> = {}): Ev {
  return { type, seq, ts: '2026-11-02T09:00:00.000Z', ...patch }
}

describe('deriveAccessProfile：取值链 = 会话事件 last-wins ?? 启动环境档', () => {
  it('★ 会话里有 policy/profile：取最后一条，标记「这个会话改过」', () => {
    const events = [event('user/message', 1), event('policy/profile', 2, { profile: 'workspace' }), event('policy/profile', 3, { profile: 'read-only' })]
    expect(deriveAccessProfile(events, 'danger-full')).toEqual({ profile: 'read-only', inherited: false })
    expect(lastPolicyProfile(events)).toBe('read-only')
  })

  it('★ 会话里没有 ⇒ 用启动环境那一档并标记 inherited；两边都没有 ⇒ null（芯片隐藏，不假装知道缺省）', () => {
    expect(deriveAccessProfile([event('user/message', 1)], 'workspace')).toEqual({ profile: 'workspace', inherited: true })
    expect(deriveAccessProfile([], null)).toEqual({ profile: null, inherited: false })
    expect(deriveAccessProfile([], '')).toEqual({ profile: null, inherited: false })
    expect(deriveAccessProfile([], undefined)).toEqual({ profile: null, inherited: false })
  })

  it('坏事件的 profile（非字符串/空串）不算数，回落启动环境档', () => {
    expect(deriveAccessProfile([event('policy/profile', 2, { profile: 42 })], 'workspace')).toEqual({
      profile: 'workspace',
      inherited: true,
    })
    expect(deriveAccessProfile([event('policy/profile', 2, { profile: '' })], null)).toEqual({
      profile: null,
      inherited: false,
    })
    expect(maxEventSeq([event('a', 3), event('b', 9), event('policy/profile', 5, {})])).toBe(9)
    expect(maxEventSeq([])).toBe(0)
  })
})

describe('resolveAccessProfile：切档成功后的事件流覆盖', () => {
  const derived = { profile: 'workspace', inherited: false }
  const override: ProfileOverride = { profile: 'danger-full', afterSeq: 5 }

  it('★ 还没有更新的 policy/profile 事件 ⇒ 用覆盖（POST 成功后芯片立刻显示新档）', () => {
    const events = [event('user/message', 6), event('policy/profile', 4, { profile: 'workspace' })]
    expect(resolveAccessProfile(derived, override, events)).toEqual({ profile: 'danger-full', inherited: false })
  })

  it('★ seq 更大的 policy/profile 事件送到 ⇒ 事件赢（覆盖不粘死）', () => {
    const events = [event('policy/profile', 7, { profile: 'read-only' })]
    expect(resolveAccessProfile(derived, override, events)).toEqual({ profile: 'read-only', inherited: false })
    // 同 seq 的不算更新（切档那一刻的事件流已看过它）
    expect(resolveAccessProfile(derived, override, [event('policy/profile', 5, { profile: 'read-only' })])).toEqual({
      profile: 'danger-full',
      inherited: false,
    })
  })

  it('没有覆盖 ⇒ 原样返回推导值（失败路径不会改档）', () => {
    expect(resolveAccessProfile(derived, null, [])).toBe(derived)
  })
})

describe('文案：芯片 / 菜单 / 提示（旧页原话）', () => {
  it('★ 三档词表与认不出的档位（照抄原文，不吞成空白）', () => {
    expect(ACCESS_PROFILES).toEqual(['read-only', 'workspace', 'danger-full'])
    expect(PROFILE_LABEL['read-only']).toBe('只读')
    expect(PROFILE_LABEL.workspace).toBe('工作区')
    expect(PROFILE_LABEL['danger-full']).toBe('完全权限')
    expect(profileLabel('danger-full')).toBe('完全权限')
    expect(profileLabel('audit')).toBe('audit')
    expect(isAccessProfile('workspace')).toBe(true)
    expect(isAccessProfile('admin')).toBe(false)
    expect(accessChipText('workspace')).toBe('工作区')
  })

  it('★ 芯片 title/aria 要写清「启动环境」还是「这个会话改过」', () => {
    expect(accessChipTitle('workspace', true)).toBe('权限档：workspace（启动环境） · 点一下切档（下一次请求生效）')
    expect(accessChipTitle('workspace', false)).toBe('权限档：workspace（这个会话改过） · 点一下切档（下一次请求生效）')
    expect(accessChipAria('read-only')).toBe('权限档，当前：只读')
  })

  it('★ 菜单三档（含英文档名，便于对服务端排错）；当前档 aria-current；底部说明原话', () => {
    const items = accessMenuItems('danger-full')
    expect(items.map((item) => item.label)).toEqual(['只读（read-only）', '工作区（workspace）', '完全权限（danger-full）'])
    expect(items.map((item) => item.current)).toEqual([false, false, true])
    expect(ACCESS_MENU_NOTE).toContain('用户可双向切')
    expect(ACCESS_MENU_NOTE).toContain('切完下一次请求生效')
  })

  it('★ 成功/失败/没会话 三种提示都如实', () => {
    expect(accessSwitchNote('danger-full')).toBe('权限档已切成 完全权限（下一次请求生效）')
    expect(accessFailureNote('这个会话还没有日志（先发一条消息再切档）')).toBe(
      '切档失败：这个会话还没有日志（先发一条消息再切档）',
    )
    expect(accessFailureNote('')).toBe('切档失败：未知错误')
    expect(ACCESS_NO_SESSION_NOTE).toContain('先选一个会话')
  })
})

describe('accessMenuStyle：向上开的 fixed 落点（缩放除回布局空间）', () => {
  it('★ left = 芯片左边、bottom = 视口高 - 芯片顶 + 6（菜单在芯片上方）', () => {
    expect(accessMenuStyle({ left: 100, top: 200 }, 800, 1)).toEqual({ left: 100, bottom: 606, top: 'auto' })
    // zoom:1.5：矩形与视口高都先除回布局空间
    expect(accessMenuStyle({ left: 150, top: 300 }, 1200, 1.5)).toEqual({ left: 100, bottom: 606, top: 'auto' })
    // 贴左边不许出屏
    expect(accessMenuStyle({ left: -50, top: 200 }, 800, 1)).toEqual({ left: 0, bottom: 606, top: 'auto' })
    // 坏缩放当 1
    expect(accessMenuStyle({ left: 100, top: 200 }, 800, 0)).toEqual({ left: 100, bottom: 606, top: 'auto' })
    expect(ACCESS_MENU_WIDTH).toBe(208)
  })
})
