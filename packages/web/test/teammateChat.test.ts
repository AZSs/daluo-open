import { describe, expect, it } from 'vitest'

import { 发送策略 } from '../src/teammateChat.ts'

/** 模块 19：一次发送走唤醒还是投递（纯函数，UI 与测试同一份判据）。 */
describe('子智能体发送策略（wake / queue / disabled）', () => {
  it('★ 空闲且父会话有 TeamService ⇒ 唤醒；空闲但拿不到 ⇒ 只能投递', () => {
    expect(发送策略('idle', true)).toBe('wake')
    expect(发送策略('idle', false)).toBe('queue') // 父会话空闲：服务端 409，UI 降级投递
  })

  it('运行中 / 启动中 ⇒ 投递（不做 live 打断）', () => {
    expect(发送策略('running', false)).toBe('queue')
    expect(发送策略('running', true)).toBe('queue')
    expect(发送策略('provisioning', true)).toBe('queue')
  })

  it('失败 / 已释放 ⇒ 不可发送（服务端也会拒 TEAM_MEMBER_NOT_WAKEABLE）', () => {
    expect(发送策略('failed', true)).toBe('disabled')
    expect(发送策略('released', false)).toBe('disabled')
  })
})
