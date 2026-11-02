import { describe, expect, it } from 'vitest'

import { CORRECTION_PREFIX } from '@daluo/core/internal'

import { SYSTEM_PREFIX, isSystemInjected } from '../../src/core/sysline.ts'

/**
 * 系统注入判定的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 24；旧判据按 `sysline-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * **与 core 同源**：core 的单一来源是 `CORRECTION_PREFIX`；页面这份前缀是独立字符串复制，
 * 由这条判据钉住（core 那边改前缀、或页面自己改，都会红）。
 */
describe('系统注入：前缀判定（sysline-core）', () => {
  it('★ 系统注入的用户消息判定：前缀窄、阳性对照、与 core 的 CORRECTION_PREFIX 同源', () => {
    // 完成门那句就是真实样本（`completion-guard` 追加的）
    expect(isSystemInjected('[system 纠正] 本轮执行了实际动作，却没有显式声明完成')).toBe(true)
    // **阳性对照**：普通用户消息不能被判成注入（否则每个人说的话都被打成系统行）
    expect(isSystemInjected('读一下 README.md 的前 5 行')).toBe(false)
    // 边界（**宁可窄**）：前缀带空格，所以用户自己打的 `[system]` 不算注入——别把人打的方括号认成系统行
    expect(isSystemInjected('[system]')).toBe(false)
    expect(isSystemInjected('[system] 这是啥')).toBe(false)
    expect(isSystemInjected('前面提到了 [system 纠正] 吗？')).toBe(false) // 中段出现不算
    expect(isSystemInjected(undefined)).toBe(false)
    // **与 core 同源**：core 那边改前缀（或页面自己改）都会让这条红。core 侧的单一来源是 CORRECTION_PREFIX。
    expect(CORRECTION_PREFIX).toBe('[system 纠正]')
    expect(SYSTEM_PREFIX, '页面判定的前缀必须与 core 的 CORRECTION_PREFIX 同源').toBe(CORRECTION_PREFIX.slice(0, '[system '.length))
    expect(CORRECTION_PREFIX.startsWith(SYSTEM_PREFIX), 'core 的前缀要以页面那个更宽的前缀开头').toBe(true)
  })
})
