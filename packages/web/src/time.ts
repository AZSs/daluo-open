/** 侧栏「最近活动」的相对时间（纯函数：单测见 `packages/web/test/time.test.ts`）。 */
export function relativeTime(ms: number, now: number = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const diff = now - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${String(Math.floor(diff / 60_000))} 分钟前`
  if (diff < 86_400_000) return `${String(Math.floor(diff / 3_600_000))} 小时前`
  if (diff < 172_800_000) return '昨天'
  if (diff < 7 * 86_400_000) return `${String(Math.floor(diff / 86_400_000))} 天前`
  const date = new Date(ms)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${month}-${day}`
}

/** 目录组头的「最近使用」= 组内最近一次活动。 */
export function groupRecent(sessions: readonly { readonly lastActiveMs: number }[], now: number = Date.now()): string {
  let latest = 0
  for (const session of sessions) if (session.lastActiveMs > latest) latest = session.lastActiveMs
  return relativeTime(latest, now)
}

/** 时间戳 → 行内简短时间（今天只给 HH:MM，更早给 MM-DD）。 */
export function rowTime(ms: number, now: number = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const date = new Date(ms)
  const sameDay = new Date(now).toDateString() === date.toDateString()
  if (sameDay) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
