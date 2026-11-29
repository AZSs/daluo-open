import { describe, expect, it } from 'vitest'

import { 目录选择被拒原因, 远端目录拒因 } from '../src/remoteWindow.ts'

/**
 * `V-09` AC-2：**远端窗口不能选择本机目录**。
 *
 * 本机 picker 选出的路径对远端 `/workspace` 没有意义（轻则「没有这个目录」，重则把本机路径发出去）。
 * 策略是纯函数：`EnvBar` 只负责把拒因显示成错误。
 */
describe('[AC-2] 远端窗口的目录选择策略', () => {
  it('★ 远端桥 ⇒ 拒绝并给出说明；本地桥/无桥/老桥 ⇒ 允许', () => {
    expect(目录选择被拒原因({ 远程: true })).toBe(远端目录拒因)
    expect(目录选择被拒原因({ 远程: false })).toBeUndefined()
    expect(目录选择被拒原因({})).toBeUndefined()
    expect(目录选择被拒原因(null)).toBeUndefined()
  })
})
