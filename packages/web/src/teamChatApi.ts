/**
 * 模块 19 的 API（子智能体对话）：`GET /team/member`、`POST /team/message`、`POST /team/wake`。
 *
 * 单独成文件（不塞 api.ts）只为源码预算；语义与 api.ts 的团队读面同源（`/team` 仍在那边）。
 */
import { JSON_POST, 请求 } from './apiHttp.ts'
import type { TeamMemberData, ThreadData } from './api.ts'
/** 成员收到的消息（team/message 投影；delivered 来自投递确认，不谎报）。 */
export interface TeamMemberMessageData {
  readonly id: string
  readonly senderName: string
  readonly content: string
  readonly delivered: boolean
}

/** 子会话（成员自己的会话日志）——`readable:false` 时 thread 不返回（不画假 thread）。 */
export interface TeamMemberChildData {
  readonly readable: boolean
  readonly session?: string
  readonly thread?: ThreadData
}

/** 模块 19：成员 + 子会话 + 消息（GET /team/member）。 */
export interface TeamMemberChatData {
  readonly session: string
  readonly member: TeamMemberData
  readonly messages: readonly TeamMemberMessageData[]
  readonly child: TeamMemberChildData
  readonly parentRunning: boolean
  /** 父会话进程内还握着 TeamService 且成员 idle ⇒ 可唤醒；否则只能投递。 */
  readonly canWake: boolean
}

export function fetchTeamMember(session: string, name: string): Promise<TeamMemberChatData> {
  return 请求<TeamMemberChatData>(`/team/member?session=${encodeURIComponent(session)}&name=${encodeURIComponent(name)}`)
}

/** 给成员投递消息（durable：写 team/message/queued；status='queued' 不等于已送达）。 */
export function sendTeamMessage(session: string, to: string, content: string): Promise<{ readonly ok: true; readonly status: 'queued'; readonly targetRunning: boolean; readonly messageId: string }> {
  return 请求('/team/message', JSON_POST({ session, to, content }))
}

/** 唤醒成员（wake_member；父会话空闲时服务端 409「父会话没在跑」——调用方据此降级为投递）。 */
export function wakeTeamMember(session: string, to: string, prompt: string): Promise<{ readonly ok: true; readonly woken: true }> {
  return 请求('/team/wake', JSON_POST({ session, to, prompt }))
}

