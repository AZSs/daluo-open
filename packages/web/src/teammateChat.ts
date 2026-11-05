/**
 * 子智能体对话的**发送策略**（模块 19）：纯函数，决定一次发送走「唤醒」还是「投递」。
 *
 * - `wake`：成员 idle 且父会话进程内还握着 TeamService（`canWake`）——`wake_member` 真跑一轮；
 * - `queue`：运行中 / 父会话空闲 / 启动中——`send_message` durable 入队（回执只能写「已入队」）；
 * - `disabled`：failed / released——服务端也会拒（`TEAM_MEMBER_NOT_WAKEABLE`），UI 先不给点。
 */
import type { TeamMemberData } from './api.ts'

export type 发送方式 = 'wake' | 'queue' | 'disabled'

export function 发送策略(status: TeamMemberData['status'], canWake: boolean): 发送方式 {
  if (status === 'failed' || status === 'released') return 'disabled'
  if (status === 'running' || status === 'provisioning') return 'queue'
  return canWake ? 'wake' : 'queue'
}
