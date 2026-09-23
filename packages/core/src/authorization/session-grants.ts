/**
 * 会话授予（`spec/permission-response.md` 决策 3）：`allow-session` 选中之后，
 * 本会话内该**工具**整体免掉权限确认。
 *
 * **为什么落在这里而不是新造一套状态**：S-01 的账本（`authorization/ledger.ts`）已经把授权做成
 * 「可枚举、可撤销、有作用域、有来源」的对象，但当时**只有一个写入方**（会话内档位提升）。
 * 「本会话总是允许」正是账本 `scope: 'session'` 这一档的第二个真用途 —— 所以这里判定用
 * `evaluateAuthorization`、写入用 `authorize`，**不抄第二套**。
 *
 * **纯内存、绝不落盘**：会话作用域的全部意义就是「进程结束即失效」。
 * 要落盘得走 `persistedLedger()`（它只留 `persistent` 条目），本模块不提供落盘路径。
 *
 * **撤销是 `null`（显式清除）而不是 `deny`**：账本的三态里 `null` = 「本层不表态，继续往外层看」。
 * 会话层撤销的正确语义正是「本会话不再额外授权」——若外层（将来 `G6-12` 的项目规则档）表态，
 * 它仍然说了算。写 `deny` 会把这个「撤销」变成一条**比原状更强**的决定（对未来的外层生效），
 * 那是一次撤销干了超出撤销的事。
 */
import {
  authorize,
  authorizationKey,
  authorizationView,
  evaluateAuthorization,
  listAuthorization,
  type AuthorizationLedger,
  type AuthorizationRow,
} from './ledger.ts'

export interface SessionGrants {
  /** 本会话内该工具是否已被授予（缺省 = false：没批过就不免确认）。 */
  has(toolName: string): boolean
  /** 授予（幂等：同状态重复授予不改账本、不重复留痕）。返回**是否真变化**。 */
  grant(toolName: string, meta: { at: string; reason?: string }): boolean
  /** 撤销（`null` 清除，见文件头）。返回**是否真变化**。 */
  revoke(toolName: string, meta: { at: string; reason?: string }): boolean
  /** 账本快照（**可枚举**：总览与端点从这里取；只读，勿改）。 */
  snapshot(): AuthorizationLedger
  /** 枚举出总览行（含来源与时刻——「谁在什么时候批的」要看得见）。 */
  list(): readonly AuthorizationRow[]
}

/** 来源标记：写在账本上，使「这条授予是谁写的」可审计（S-01 的来源轴）。 */
const GRANT_SOURCE_DETAIL = 'permission-ask'

export function createSessionGrants(): SessionGrants {
  let ledger: AuthorizationLedger = {}
  // 账本视图：只读层为空、会话层就是本模块的账本 —— 判定顺序仍由 evaluateAuthorization 定（不在这里重写）
  const 视图 = () => authorizationView({}, ledger)
  const 写 = (
    toolName: string,
    decision: 'allow' | null,
    meta: { at: string; reason?: string },
  ): boolean => {
    /**
     * **撤销一个从未授予的工具** = 空操作（不写条目、不留痕、`changed = false`）。
     *
     * 与 S-01 的「清除留痕」不冲突：那条针对的是**真的存在过**的授权（撤掉它是一次真变化，
     * 「谁在什么时候撤的」必须看得见）；而这里连授权都没有，写一条 `null` 只会让总览长出一行噪声
     * ——「撤销」这件事在 UI 上只对有授予的工具出现，但 `POST /grants/revoke` 是**可被任意调用**的
     * 端点（脚本/手滑都能到），不能让它往账本里灌行。
     */
    if (decision === null && ledger[authorizationKey({ kind: 'tool', name: toolName })] === undefined) {
      return false
    }
    const r = authorize(ledger, { kind: 'tool', name: toolName }, decision, {
      at: meta.at,
      scope: 'session',
      source: { kind: 'runtime', detail: GRANT_SOURCE_DETAIL },
      ...(meta.reason !== undefined ? { reason: meta.reason } : {}),
    })
    ledger = r.ledger
    return r.changed
  }
  return {
    has: (toolName) => evaluateAuthorization(视图(), { kind: 'tool', name: toolName }).allowed,
    grant: (toolName, meta) => 写(toolName, 'allow', meta),
    revoke: (toolName, meta) => 写(toolName, null, meta),
    snapshot: () => ledger,
    list: () => listAuthorization(视图()),
  }
}
