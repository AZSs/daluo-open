/**
 * 权限档芯片的**纯函数**：从会话事件里取「这个会话的档」，取不到就用启动环境那一档；文案与菜单项；
 * 以及「切档结果」的本地覆盖（POST 成功后、事件流里还没出现新事件之前，芯片要立刻显示新档）。
 *
 * 取值链逐字照旧页（`page.js:4682-4700`）：`会话事件（last-wins） ?? /settings 的 profile`；
 * 两边都没有 ⇒ 不画芯片（**不假装知道缺省是什么**）。
 *
 * 事件契约：`{type:'policy/profile', profile:'read-only'|'workspace'|'danger-full', by?:'user'|'agent'}`
 * （`packages/core/src/session/event/schema.ts:412-417`）；fold 同款 last-wins（`fold.ts:178`）。
 */

import type { Ev } from '../lib/types.ts'

/** 三档（顺序即菜单顺序；旧页 `order = ['read-only','workspace','danger-full']`）。 */
export const ACCESS_PROFILES = ['read-only', 'workspace', 'danger-full'] as const
export type AccessProfile = (typeof ACCESS_PROFILES)[number]

/** 档位 → 界面词（旧页 `PROFILE_LABEL`，逐字）。 */
export const PROFILE_LABEL: Record<AccessProfile, string> = {
  'read-only': '只读',
  workspace: '工作区',
  'danger-full': '完全权限',
}

/** 菜单底部那句（旧页原话）。 */
export const ACCESS_MENU_NOTE = '用户可双向切；模型自己只能申请往高切（需你批准）。切完下一次请求生效。'
/** 没选会话就点芯片时的话（旧页 `toggleAccessMenu` 的 note）。 */
export const ACCESS_NO_SESSION_NOTE = '先选一个会话再切权限档（档位是会话级的）'

/** 认不认得这三档（服务端给的是字符串；认不出也照样显示原文——旧页 `PROFILE_LABEL[eff] || eff`）。 */
export function isAccessProfile(value: unknown): value is AccessProfile {
  return typeof value === 'string' && (ACCESS_PROFILES as readonly string[]).includes(value)
}

/** 档位词：认识的翻成中文，不认识的照抄（不吞成空白）。 */
export function profileLabel(profile: string): string {
  return isAccessProfile(profile) ? PROFILE_LABEL[profile] : profile
}

/** 取值结果：`inherited` = 这一档来自启动环境（这个会话还没改过）。 */
export interface DerivedAccess {
  profile: string | null
  inherited: boolean
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 会话事件里**最后一条** `policy/profile` 的档位（没有 ⇒ null）。 */
export function lastPolicyProfile(events: readonly Ev[]): string | null {
  let found: string | null = null
  for (const event of events) {
    if (!isObject(event) || event.type !== 'policy/profile') continue
    const profile = event.profile
    if (typeof profile === 'string' && profile !== '') found = profile
  }
  return found
}

/** 最大事件序号（覆盖用的时间基线；空事件流给 0）。 */
export function maxEventSeq(events: readonly Ev[]): number {
  let max = 0
  for (const event of events) {
    if (isObject(event) && typeof event.seq === 'number' && isFinite(event.seq) && event.seq > max) max = event.seq
  }
  return max
}

/** 取值链：会话事件 last-wins ?? 启动环境档；都没有 ⇒ null（芯片隐藏）。 */
export function deriveAccessProfile(events: readonly Ev[], envProfile: string | null | undefined): DerivedAccess {
  const fromEvents = lastPolicyProfile(events)
  if (fromEvents !== null) return { profile: fromEvents, inherited: false }
  if (typeof envProfile === 'string' && envProfile !== '') return { profile: envProfile, inherited: true }
  return { profile: null, inherited: false }
}

/** 切档成功后、事件流到达之前的本地覆盖（记「切的那时候事件流到哪」，让后来的真事件能盖过它）。 */
export interface ProfileOverride {
  profile: string
  /** 切档时事件流的最大 seq：之后（seq 更大）的 `policy/profile` 事件才算更新。 */
  afterSeq: number
}

/**
 * 生效档位：有覆盖且**没有更新的** `policy/profile` 事件 ⇒ 用覆盖；否则用事件/环境推导值。
 * 为什么不乐观置状态：覆盖只在 POST 成功之后才写（失败就如实报错、芯片不动）。
 */
export function resolveAccessProfile(
  derived: DerivedAccess,
  override: ProfileOverride | null,
  events: readonly Ev[],
): DerivedAccess {
  if (override === null) return derived
  for (const event of events) {
    if (!isObject(event) || event.type !== 'policy/profile') continue
    if (typeof event.seq !== 'number' || event.seq <= override.afterSeq) continue
    const profile = event.profile
    if (typeof profile === 'string' && profile !== '') return { profile, inherited: false }
  }
  return { profile: override.profile, inherited: false }
}

/** 芯片正文（旧页 `PROFILE_LABEL[eff] || eff`）。 */
export function accessChipText(profile: string): string {
  return profileLabel(profile)
}

/** 芯片 title（旧页原话：注明「启动环境」还是「这个会话改过」）。 */
export function accessChipTitle(profile: string, inherited: boolean): string {
  const origin = inherited ? '（启动环境）' : '（这个会话改过）'
  return `权限档：${profile}${origin} · 点一下切档（下一次请求生效）`
}

/** 芯片 aria-label（旧页原话）。 */
export function accessChipAria(profile: string): string {
  return `权限档，当前：${profileLabel(profile)}`
}

export interface AccessMenuItem {
  profile: AccessProfile
  label: string
  current: boolean
}

/** 菜单项（旧页 `${PROFILE_LABEL[p]}（${p}）` + aria-current）。 */
export function accessMenuItems(active: string | null): AccessMenuItem[] {
  return ACCESS_PROFILES.map((profile) => ({
    profile,
    label: `${PROFILE_LABEL[profile]}（${profile}）`,
    current: profile === active,
  }))
}

/** 切档成功的提示（旧页原话）。 */
export function accessSwitchNote(profile: string): string {
  return `权限档已切成 ${profileLabel(profile)}（下一次请求生效）`
}

/** 切档失败的提示（旧页原话；拿不到原因就说「未知错误」）。 */
export function accessFailureNote(message: string): string {
  return `切档失败：${message === '' ? '未知错误' : message}`
}
