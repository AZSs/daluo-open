/**
 * 权限档切换的 HTTP 层：`POST /session-profile`（`server.ts:2308`）。
 *
 * 契约：body `{session, profile}`；200 `{ok:true, profile, appliesTo:'next-request'}`；
 * 400 坏档位、404 会话还没日志（「先发一条消息再切档」）、409 会话还没身份——失败体是 `{error}` 原话。
 * 这里**不抛**：切档失败要在芯片旁边如实说（旧页 `note('切档失败：' + …)`），不能默默吞掉。
 */

import { ApiError, postJson } from '../lib/api.ts'

import type { AccessProfile } from './access.ts'

/** 一次切档的结果：成功带服务端生效的档位，失败带服务端原话。 */
export type ProfileSwitch = { ok: true; profile: string } | { ok: false; message: string }

function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.message !== '') return error.message
  if (error instanceof Error && error.message !== '') return error.message
  return '未知错误'
}

/** 切会话的权限档（下一次请求生效；在跑的那轮不打断）。 */
export async function setSessionProfile(session: string, profile: AccessProfile): Promise<ProfileSwitch> {
  if (session === '') return { ok: false, message: '先选一个会话' }
  try {
    const payload = await postJson<{ profile?: unknown }>('/session-profile', { session, profile })
    const applied = typeof payload.profile === 'string' && payload.profile !== '' ? payload.profile : profile
    return { ok: true, profile: applied }
  } catch (error) {
    return { ok: false, message: messageOf(error) }
  }
}
