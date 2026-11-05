/**
 * 记忆是**可授权对象**（spec/a4-memory.md 演进，G4-04 后半）——**现在长在通用授权账本上**（S-01，spec/authorization.md）。
 *
 * 本文件从「自己的账本」变成**通用账本上的记忆视图**：
 * - 对象键：`memory:project:<绝对路径>` / `memory:global`（同一项目换相对写法不该变成两个对象）；
 * - 决定的三态（`allow` / `deny` / `null` 清除）、作用域（持久 / 仅本会话）、来源（谁写的）**都在通用模型里**，
 *   本文件不再自己定义一套形状（两份必然漂）。
 *
 * **旧键 `memoryGrants` 作为 legacy 只读源**：老用户此前撤销过的项目，升级后**仍然被撤**（读兼容，不静默失效），
 * 迁移来的条目来源标 `legacy`，新账本同键决定优先。写入一律走新键 `authorizations`。
 *
 * **撤销的是通路，不是数据**：历史记忆一条不删（与 invalidate-don't-delete 同款纪律）。
 */
import {
  AUTHORIZATION_SETTING_KEY,
  authorizationDenialReason,
  authorizationKey,
  authorize,
  evaluateAuthorization,
  normalizeAuthorizationLedger,
  type AuthorizationLedger,
  type AuthorizationSource,
  type AuthorizationTarget,
  type AuthorizationView,
} from '@daluo/core/internal'

/** 记忆授权对象：一个项目的记忆，或全局记忆（两者是**不同**的对象，各授各的）。 */
export type MemoryGrantTarget = { scope: 'project'; project: string } | { scope: 'global' }

/** 旧键（**只读兼容**；新写入一律走 `AUTHORIZATION_SETTING_KEY`）。 */
// 键名定义在内核 authorization/ledger.ts（设置文件格式是内核契约）；这里 re-export 供包内与判据用。
export { MEMORY_GRANTS_SETTING_KEY } from '@daluo/core/internal'

/** 记忆对象 → 通用账本键（`memory:project:/w` / `memory:global`）。 */
export function memoryGrantTargetFor(target: MemoryGrantTarget): string {
  return authorizationKey(memoryTarget(target))
}

/** 记忆对象 → 通用账本坐标。 */
export function memoryTarget(target: MemoryGrantTarget): AuthorizationTarget {
  return target.scope === 'global' ? { kind: 'memory', scope: 'global' } : { kind: 'memory', scope: 'project', project: target.project }
}

/**
 * 旧键 `memoryGrants`（`{ 'project:/w': { granted: false, at, reason, history } }`）→ 通用账本。
 *
 * 只在**读**方向做这一层翻译：它是「不静默失效」的落点——升级后老用户的撤销必须继续生效。
 */
export function legacyMemoryLedger(raw: unknown): AuthorizationLedger {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: AuthorizationLedger = {}
  let 序号 = 0
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const rec = value as { granted?: unknown; at?: unknown; reason?: unknown; history?: unknown }
    if (typeof rec.granted !== 'boolean') continue
    // 旧键 → 新键：`global` / `project:<路径>` ⇒ `memory:global` / `memory:project:<路径>`
    const 新键 = key === 'global' ? 'memory:global' : key.startsWith('project:') ? `memory:project:${key.slice('project:'.length)}` : undefined
    if (新键 === undefined) continue
    const at = typeof rec.at === 'string' && rec.at !== '' ? rec.at : 'unknown'
    const 来源: AuthorizationSource = { kind: 'legacy', detail: 'memoryGrants' }
    const 主 = {
      decision: (rec.granted ? 'allow' : 'deny') as 'allow' | 'deny',
      scope: 'persistent' as const,
      at,
      source: 来源,
      ...(typeof rec.reason === 'string' && rec.reason !== '' ? { reason: rec.reason } : {}),
    }
    const history = Array.isArray(rec.history)
      ? rec.history
          .filter((h): h is { granted: boolean; at?: unknown; reason?: unknown } => typeof h === 'object' && h !== null)
          .filter((h) => typeof h.granted === 'boolean')
          .map((h) => ({
            decision: (h.granted ? 'allow' : 'deny') as 'allow' | 'deny',
            scope: 'persistent' as const,
            at: typeof h.at === 'string' && h.at !== '' ? h.at : 'unknown',
            source: 来源,
            ...(typeof h.reason === 'string' && h.reason !== '' ? { reason: h.reason } : {}),
          }))
      : []
    序号 += 1
    out[新键] = { ...主, history: history.length > 0 ? history : [主] }
  }
  return out
}

export interface MemoryAccess {
  allowed: boolean
  /** 被拒时的**可行动**原因（说清是哪个对象、在哪恢复、何时生效）。 */
  reason?: string
}

/** 判定某个记忆对象的通行（**缺省已授权**；显式撤销/清除见通用模型的三态）。 */
export function memoryAccess(view: AuthorizationView, target: MemoryGrantTarget): MemoryAccess {
  const verdict = evaluateAuthorization(view, memoryTarget(target))
  if (verdict.allowed) return { allowed: true }
  return { allowed: false, reason: authorizationDenialReason(memoryTarget(target), verdict) }
}

/**
 * 设置文件里的两个键 → 判定（调用方把它包成闭包注给记忆工具，工具面据此强制）。
 *
 * **合并口径**：新账本里的条目优先；同键在旧键里也有决定时，只有在**新账本没有该键**的情况下才用旧的那条。
 */
export function memoryAccessFrom(
  sources: { authorizations?: unknown; memoryGrants?: unknown },
  target: MemoryGrantTarget,
): MemoryAccess {
  const 新 = normalizeAuthorizationLedger(sources.authorizations)
  const 旧 = legacyMemoryLedger(sources.memoryGrants)
  const merged: AuthorizationLedger = { ...旧, ...新 }
  return memoryAccess({ persistent: merged }, target)
}

/** 记忆授权的**写入方**用的薄封装（CLI/Host 与库内调用方共用一处语义）。 */
export function setMemoryAuthorization(
  ledger: AuthorizationLedger,
  target: MemoryGrantTarget,
  decision: 'allow' | 'deny' | null,
  meta: { at: string; source: AuthorizationSource; reason?: string; scope?: 'persistent' | 'session' },
): { ledger: AuthorizationLedger; changed: boolean } {
  return authorize(ledger, memoryTarget(target), decision, {
    at: meta.at,
    scope: meta.scope ?? 'persistent',
    source: meta.source,
    ...(meta.reason !== undefined ? { reason: meta.reason } : {}),
  })
}

