import { describe, expect, it } from 'vitest'

import { PERMISSION_MODES, permissionModeOf } from '../src/permission-mode.ts'

/**
 * `--permission-mode`（2026-11-25，对齐 claudecode 的同名 flag）。
 *
 * 现场：用户问「CC 有 `--permission-mode bypassPermissions`，我们有没有」——当时只有 env
 * （`DALUO_PROFILE` / `DALUO_DANGER`）与 TUI `/danger`，脚本里没有命令行入口。
 *
 * 判据钉三件：① 三个能真映射的值原样收下；② **缺值 / 非法值 / CC 那两个本仓没有的档位**全部
 * fail loud（exit 42），不静默回落到某个档——退回缺省会让「我明明写了 bypass 怎么还问我」查不出；
 * ③ 错误文案要说清**替代走法**（plan → `--plan`）。
 */
describe('--permission-mode 取值', () => {
  it('★ 三个能真映射的值原样收下', () => {
    for (const m of PERMISSION_MODES) expect(permissionModeOf(m)).toBe(m)
    expect(permissionModeOf(undefined), '不传 = 按 env').toBeUndefined()
    expect(permissionModeOf(' bypassPermissions '), '两侧空白容忍').toBe('bypassPermissions')
  })

  it('★ plan / dontAsk：CC 有、本仓没有 ⇒ 如实拒并给替代走法（不假装支持）', () => {
    expect(() => permissionModeOf('plan')).toThrow(/--plan/)
    expect(() => permissionModeOf('dontAsk')).toThrow(/暂未实现/)
  })

  it('★ 非法值 / 空值 ⇒ 抛（顶层 catch 统一 exit 42），文案列出合法取值', () => {
    expect(() => permissionModeOf('bypass')).toThrow(/acceptEdits \| bypassPermissions/)
    expect(() => permissionModeOf('')).toThrow(/需要取值/)
  })
})
