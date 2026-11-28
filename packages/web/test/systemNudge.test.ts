import { describe, expect, it } from 'vitest'

import { 是系统纠正, 纠正正文 } from '../src/systemNudge.ts'

/**
 * **[AC-61] 系统纠正条（`D-25`）**：计划/完成/拒绝守卫以 `message/user` + `[system 纠正]`
 * 前缀追加纠正。界面照用户消息渲染 ⇒ 用户以为是自己打的字（真实现场）。
 * 口径 A：**保留可见**，但不冒充用户。
 */
describe('[AC-61] 识别系统纠正', () => {
  it('★ 带前缀 ⇒ 是（含前置空白）', () => {
    expect(是系统纠正('[system 纠正] 你在计划模式已连续 8 轮')).toBe(true)
    expect(是系统纠正('  [system 纠正] 收尾')).toBe(true)
  })

  it('★ 用户真打字提到这个前缀但不在开头 ⇒ 不是（不许吞用户原话）', () => {
    expect(是系统纠正('你说的 [system 纠正] 是什么意思')).toBe(false)
    expect(是系统纠正('你好')).toBe(false)
    expect(是系统纠正('')).toBe(false)
  })

  it('★ 正文去掉前缀（渲染时不再重复显示）', () => {
    expect(纠正正文('[system 纠正] 请立刻收尾')).toBe('请立刻收尾')
    expect(纠正正文('  普通消息  ')).toBe('普通消息')
  })
})
