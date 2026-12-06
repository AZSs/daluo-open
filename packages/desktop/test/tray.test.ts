import { describe, expect, it } from 'vitest'

import { 托盘图标规格, 托盘菜单, 收进托盘文案, 收进托盘要说一声, 用得上菜单栏标题 } from '../src/tray.ts'

/**
 * **[AC-75] 托盘在 Windows 上也建（`决策 27`）**：同一份代码在两个平台上「关窗」的含义必须一致。
 *
 * 修之前 Windows 上 `建托盘()` 根本不被调用 ⇒ 关窗 = 退出进程 ⇒ 正在跑的回合被掐，
 * 而 `D-08` 的全部理由就是「别把长任务掐死」。这几条钉住三处平台差异的判定：
 * 图标尺寸/模板图、菜单栏标题（macOS 专属 API）、「收进托盘要说一声」（只在 Windows）。
 */
describe('[AC-75] 托盘的平台差异（决策 27）', () => {
  it('★ 图标：macOS 18px + template，Windows 16px 且**不**标 template（模板图在那边是一片黑）', () => {
    expect(托盘图标规格('darwin')).toEqual({ 尺寸: 18, 模板: true })
    expect(托盘图标规格('win32')).toEqual({ 尺寸: 16, 模板: false })
    // 其它平台按 Windows 那套走：模板图是 macOS 独有的语义
    expect(托盘图标规格('linux')).toEqual({ 尺寸: 16, 模板: false })
  })

  it('★ 菜单栏标题：只有 macOS 有那个文字位（`Tray.setTitle` 是 macOS 专属 API）', () => {
    expect(用得上菜单栏标题('darwin')).toBe(true)
    expect(用得上菜单栏标题('win32')).toBe(false)
    expect(用得上菜单栏标题('linux')).toBe(false)
  })

  it('★ 菜单：显示主窗口 / 一行现场读数（禁用）/ 退出，顺序与动作都不含糊', () => {
    const 菜单 = 托盘菜单({ 在跑回合: 2, 等审批: 1, 任务: [] })
    expect(菜单[0]).toEqual({ 标签: '显示主窗口', 动作: '显示主窗口' })
    expect(菜单.filter((项) => 项.动作 === '退出').length, '没有退出项 ⇒ 用户只能去任务管理器').toBe(1)
    const 读数 = 菜单.find((项) => 项.禁用 === true)
    expect(读数?.标签).toBe('在跑 2 个 · 待审批 1 个')
  })

  it('★ 空闲时读数照写 0（菜单是用户点开才看到的：那里写 0 才是如实；与 AC-15 的「徽标不挂 0」不是一回事）', () => {
    const 菜单 = 托盘菜单({ 在跑回合: 0, 等审批: 0, 任务: [] })
    expect(菜单.find((项) => 项.禁用 === true)?.标签).toBe('在跑 0 个 · 待审批 0 个')
  })

  it('★ 「收进托盘要说一声」：只在 Windows，且每次进程只说一次', () => {
    expect(收进托盘要说一声({ 平台: 'win32', 本次进程已说过: false })).toBe(true)
    expect(收进托盘要说一声({ 平台: 'win32', 本次进程已说过: true }), '每回关窗都弹就成了噪音').toBe(false)
    expect(收进托盘要说一声({ 平台: 'darwin', 本次进程已说过: false }), '菜单栏图标一直看得见，说一句是噪音').toBe(false)
  })

  it('文案要说清「还在后台」和「怎么真退出」（只说"已最小化"提供零信息）', () => {
    const 文 = 收进托盘文案()
    expect(文.title).toContain('后台')
    expect(文.body).toContain('托盘')
    expect(文.body).toContain('退出')
  })
})
