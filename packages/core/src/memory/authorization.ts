/**
 * 记忆的**授权账本**（spec/a4-memory.md 演进，G4-04 后半 / A§3.2「记忆是可授权对象」）。
 *
 * **缺口**：`invalidate-don't-delete` 解决了「记忆能不能失效」，没解决**「谁能动这份记忆」**。
 * 参考语义（天枢 desktop-guide 的「授权总览」）：**已知项目的记忆**与其他三类并列，是逐项
 * **可授权 / 可撤销**的对象——「对某个项目，agent 有没有记忆权限」本身是一条**用户决定**。
 *
 * **本仓形态**：账本落在**用户设置文件**（用户级决定，不进项目日志、不进事件流）；
 * 在**工具面**强制（拒绝时给可行动原因）；**缺省已授权**（零回归），撤销后**历史记忆不删**——
 * 撤销的是**通路**不是**数据**（与 invalidate-don't-delete 同款纪律）。
 *
 * 纯函数（可 TDD）：账本进出与判定都在这里；读写设置文件由调用方（`project-paths` 的
 * `restoreMemoryStores`）负责——本模块不碰 IO。
 */

/** 授权对象：一个项目的记忆，或全局记忆（两者是**不同**的对象，各授各的）。 */
export type MemoryGrantTarget = { scope: 'project'; project: string } | { scope: 'global' }

export interface MemoryGrantEntry {
  /** 当前决定（last-wins）。 */
  granted: boolean
  /** 当前决定的时刻（ISO）。 */
  at: string
  reason?: string
  /** 变更留痕（**只追加**；同一决定重复写不重复留痕）。 */
  history: { granted: boolean; at: string; reason?: string }[]
}

/** 账本：`对象键 → 决定`。 */
export type MemoryGrantLedger = Record<string, MemoryGrantEntry>

/** 设置文件里的键名（设置面与这里**只有一个来源**）。 */
export const MEMORY_GRANTS_SETTING_KEY = 'memoryGrants'

/** 对象 → 账本键（项目按**绝对路径**——同一项目换相对写法不该变成两个对象）。 */
export function memoryGrantTargetFor(target: MemoryGrantTarget): string {
  return target.scope === 'global' ? 'global' : `project:${target.project}`
}

/** 从设置里读回账本：**脏条目丢掉、好条目照收**（坏值不静默当成有效决定）。 */
export function normalizeMemoryGrants(raw: unknown): MemoryGrantLedger {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: MemoryGrantLedger = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const rec = value as { granted?: unknown; at?: unknown; reason?: unknown; history?: unknown }
    if (typeof rec.granted !== 'boolean') continue
    const at = typeof rec.at === 'string' && rec.at !== '' ? rec.at : 'unknown'
    const history = Array.isArray(rec.history)
      ? rec.history
          .filter((h): h is { granted: boolean; at?: unknown; reason?: unknown } => typeof h === 'object' && h !== null)
          .filter((h) => typeof h.granted === 'boolean')
          .map((h) => ({
            granted: h.granted,
            at: typeof h.at === 'string' && h.at !== '' ? h.at : 'unknown',
            ...(typeof h.reason === 'string' && h.reason !== '' ? { reason: h.reason } : {}),
          }))
      : []
    out[key] = {
      granted: rec.granted,
      at,
      ...(typeof rec.reason === 'string' && rec.reason !== '' ? { reason: rec.reason } : {}),
      history: history.length > 0 ? history : [{ granted: rec.granted, at }],
    }
  }
  return out
}

/**
 * 记一次授权决定（**纯函数**，返回新账本）。
 *
 * **幂等**：与当前决定相同 ⇒ 账本原样返回（不重复留痕）——同一件事重复发生不该把账本灌满，
 * 而「留痕」的价值恰恰在于**只记真变化**。
 */
export function setMemoryGrant(
  ledger: MemoryGrantLedger,
  target: MemoryGrantTarget,
  granted: boolean,
  meta: { at: string; reason?: string },
): { granted: MemoryGrantLedger } {
  const key = memoryGrantTargetFor(target)
  const 现 = ledger[key]
  if (现 !== undefined && 现.granted === granted) return { granted: ledger }
  const 记录 = { granted, at: meta.at, ...(meta.reason !== undefined && meta.reason !== '' ? { reason: meta.reason } : {}) }
  return {
    granted: {
      ...ledger,
      [key]: { ...记录, history: [...(现?.history ?? []), 记录] },
    },
  }
}

export interface MemoryAccess {
  allowed: boolean
  /** 被拒时的**可行动**原因（说清是哪个对象、在哪恢复、何时生效）。 */
  reason?: string
}

/**
 * 判定某个记忆对象的通行（**缺省已授权**）：
 * 没记过 ⇒ 放行（零回归——既有用户不会因为升级突然不能记）；
 * 显式撤销 ⇒ 拒，并给可行动原因。
 */
export function memoryAccess(ledger: MemoryGrantLedger, target: MemoryGrantTarget): MemoryAccess {
  const entry = ledger[memoryGrantTargetFor(target)]
  if (entry === undefined || entry.granted) return { allowed: true }
  const 谁 = target.scope === 'global' ? '全局记忆' : `项目 ${target.project} 的记忆`
  return {
    allowed: false,
    reason:
      `已拒绝：${谁}**已被撤销授权**（${entry.at}${entry.reason !== undefined ? `，原因：${entry.reason}` : ''}）——`
      + `历史记忆仍在（撤销的是通路不是数据），要恢复请到设置里重新授权（设置项 ${MEMORY_GRANTS_SETTING_KEY} 的对象 `
      + `${memoryGrantTargetFor(target)} 置为 true），**下一次运行生效**。`,
  }
}

/** 设置文件路径 + 目标 → 判定（调用方把它包成闭包注给记忆工具，工具面据此强制）。 */
export function memoryAccessFrom(rawGrants: unknown, target: MemoryGrantTarget): MemoryAccess {
  return memoryAccess(normalizeMemoryGrants(rawGrants), target)
}
