/**
 * 授权账本（S-01，spec/authorization.md）：把「授权」做成**一等对象**——可枚举、可逐项撤销、
 * 有作用域（持久 / 仅本会话）、有来源（谁写的）。
 *
 * **缺口**（`spec/compat-security.md` §2.3 D2 的实证原话）：授权散在**档位**与**规则**里，
 * **既数不出来也撤不掉**。横向实读 12 家后的结论是：真正的分野不在「有没有闸」，而在
 * **授权是不是一个可撤销、有作用域、有来源的对象**。
 *
 * **两条参考语义的合成**：
 * ①天枢的「授权总览页」（授权并列、逐项可撤销）⇒ `listAuthorization` 一次数得出来；
 * ②pi 的**三态 × 两作用域**（`pi/core/trust-manager.ts:66-96`）⇒ 决定 = `allow`/`deny`/**`null`（清除）**，
 *   作用域 = `persistent`（落盘）/ `session`（**不落盘**）。
 *
 * **明确不抄 ZCode 的 `addRules`-only 协议**：那份协议里没有撤销动词（撤销只在 UI）⇒ 协议层无法审计
 * 「谁撤了哪条规则」（`spec/compat-security.md` §3「不该抄」）。本模块的**撤销与清除都是一等动作**，且留痕、带来源。
 *
 * 本模块是**纯函数**：不读设置、不写文件、不碰 IO——读写与生效时机由调用方（CLI / 装配点）负责。
 */

/** 授权对象的类别（**可枚举**的前提：类别是闭集，未知类别不会被静默当成有效对象）。 */
export type AuthorizationKind = 'memory' | 'env' | 'profile' | 'tool'

/** 授权对象（一个「谁被授了什么」的具名坐标）。 */
export type AuthorizationTarget =
  | { kind: 'memory'; scope: 'project'; project: string }
  | { kind: 'memory'; scope: 'global' }
  | { kind: 'env'; name: string }
  | { kind: 'profile'; to: 'workspace' | 'danger-full' }
  /**
   * **工具确认的会话授予**（spec/permission-response.md 决策 3）：`allow-session` 选中后，
   * 本会话内该工具**整体**免这道确认。与参考 `buildSessionPermissionUpdates` 同语义
   * （按工具整体、不带 `ruleContent`——原文理由：「脚本每次都不同，授权的是这个工具而不是某段脚本」）。
   */
  | { kind: 'tool'; name: string }

/** 决定的**三态**（pi 的第三态）：`null` = 显式**清除**（本层不表态 ⇒ 继续往外层看）。 */
export type AuthorizationDecision = 'allow' | 'deny' | null

/** 决定的**作用域**（pi 的两档）：`session` 只在本次运行内有意义，**不落盘**。 */
export type AuthorizationScope = 'persistent' | 'session'

/** 决定的**来源**（谁写的）——「协议层可审计谁撤了哪条」靠的是它。 */
export interface AuthorizationSource {
  kind: 'cli' | 'runtime' | 'legacy' | 'unknown'
  /** 补充说明（命令名 / 批准通道名），审计用。 */
  detail?: string
}

/** 一条变更留痕（账本 `history` 的元素：与条目同形，不再单开一套类型）。 */
export interface AuthorizationChange {
  decision: AuthorizationDecision
  scope: AuthorizationScope
  at: string
  source: AuthorizationSource
  reason?: string
  /**
   * **到期时刻**（P1-10 的 TTL；ISO 字符串）：过了这个时刻这条决定**不再生效**（评估时跳过，
   * 回落到外层/类别缺省——「临时提升」终于能自动回落）。缺省 = 不过期（既有条目行为不变）。
   * 坏时间串按**已过期**处理（安全方向 fail-closed：不放行一条读不出到期时间的 allow）。
   */
  expiresAt?: string
}

export interface AuthorizationEntry extends AuthorizationChange {
  /** 变更留痕（**只追加**；同一决定重复写不重复留痕）。 */
  history: AuthorizationChange[]
}

/** 账本：`对象键 → 条目`。 */
export type AuthorizationLedger = Record<string, AuthorizationEntry>

/**
 * 评估用的**视图**：持久层 + 本会话层（`session` **覆盖** `persistent`——更近的决定胜）。
 * 生产路径里 `session` 由运行期注入（不落盘）；CLI 只用持久层。
 */
export interface AuthorizationView {
  persistent: AuthorizationLedger
  session?: AuthorizationLedger
}

/**
 * 设置文件里的两个键名（**唯一来源**）。`memoryGrants` 是旧键（legacy 只读兼容，S-01 迁移）——
 * 键名属于**设置文件格式**（内核契约，`readAuthorizationFile` 两个都要读），判定逻辑在
 * `@daluo/memory`（2026-11-05 memory 引擎拆出 core 后的分工）。
 */
export const AUTHORIZATION_SETTING_KEY = 'authorizations'
export const MEMORY_GRANTS_SETTING_KEY = 'memoryGrants'

/** 授权对象 → 账本键。 */
export function authorizationKey(target: AuthorizationTarget): string {
  switch (target.kind) {
    case 'memory':
      return target.scope === 'global' ? 'memory:global' : `memory:project:${target.project}`
    case 'env':
      return `env:${target.name}`
    case 'profile':
      return `profile:${target.to}`
    case 'tool':
      return `tool:${target.name}`
  }
}

/** 对象的**人话名字**（拒绝原因、总览、日志共用一处措辞）。 */
export function describeAuthorizationTarget(target: AuthorizationTarget): string {
  switch (target.kind) {
    case 'memory':
      return target.scope === 'global' ? '全局记忆' : `项目 ${target.project} 的记忆`
    case 'env':
      return `环境变量 ${target.name}（传给子进程）`
    case 'profile':
      return `会话内档位提升到 ${target.to}`
    case 'tool':
      return `本会话内 ${target.name} 的权限确认`
  }
}

/**
 * **缺省按对象类别定**（不是全局一个值）：
 * - `memory` 放行（零回归：既有用户不会因为升级突然不能记——G4-04 的既有判据，不改）；
 * - `env` **拒**（敏感变量默认不进子进程，S-07 的口径；放行是一条**显式**决定）；
 * - `profile` **拒**（档位提升缺省不生效，escalation 要用户批准）；
 * - `tool` **拒**（权限确认缺省不免——缺省放行等于**把确认关掉**，那是本类别最坏的方向）。
 */
export const DEFAULT_AUTHORIZATION_ALLOWED: Record<AuthorizationKind, boolean> = {
  memory: true,
  env: false,
  profile: false,
  tool: false,
}

/** 键的前缀 → 类别（评估缺省时要用；未知前缀按最保守处理）。 */
function kindOfKey(key: string): AuthorizationKind | undefined {
  if (key.startsWith('memory:')) return 'memory'
  if (key.startsWith('env:')) return 'env'
  if (key.startsWith('profile:')) return 'profile'
  if (key.startsWith('tool:')) return 'tool'
  return undefined
}

const 合法决定 = (v: unknown): v is AuthorizationDecision => v === 'allow' || v === 'deny' || v === null
const 合法作用域 = (v: unknown): v is AuthorizationScope => v === 'persistent' || v === 'session'
const 合法来源 = (v: unknown): v is AuthorizationSource =>
  typeof v === 'object'
  && v !== null
  && ['cli', 'runtime', 'legacy', 'unknown'].includes(String((v as { kind?: unknown }).kind))

function 归一来源(raw: unknown): AuthorizationSource {
  if (!合法来源(raw)) return { kind: 'unknown' }
  const detail = (raw as { detail?: unknown }).detail
  return { kind: (raw as AuthorizationSource).kind, ...(typeof detail === 'string' && detail !== '' ? { detail } : {}) }
}

function 归一变更(raw: unknown): AuthorizationChange | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const rec = raw as { decision?: unknown; scope?: unknown; at?: unknown; source?: unknown; reason?: unknown; expiresAt?: unknown }
  if (!合法决定(rec.decision)) return undefined
  return {
    decision: rec.decision,
    scope: 合法作用域(rec.scope) ? rec.scope : 'persistent',
    at: typeof rec.at === 'string' && rec.at !== '' ? rec.at : 'unknown',
    source: 归一来源(rec.source),
    ...(typeof rec.reason === 'string' && rec.reason !== '' ? { reason: rec.reason } : {}),
    ...(typeof rec.expiresAt === 'string' && rec.expiresAt !== '' ? { expiresAt: rec.expiresAt } : {}),
  }
}

/**
 * 从设置里读回账本：**脏条目丢掉、好条目照收**。
 *
 * 为什么逐字段校验而不是信任 JSON：手改坏一份设置**不该**变成一条有效决定（坏值静默放行 =
 * 一次配置损坏就是一次悄悄授权）。`decision` 的键**必须存在**（`undefined` 与 `null` 语义不同：
 * 前者是「没这个字段」（丢掉），后者是「显式清除」）。
 */
export function normalizeAuthorizationLedger(raw: unknown): AuthorizationLedger {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: AuthorizationLedger = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const rec = value as { decision?: unknown; history?: unknown }
    if (!('decision' in rec) || !合法决定(rec.decision)) continue
    const 主 = 归一变更(value)
    if (主 === undefined) continue
    const history = Array.isArray(rec.history)
      ? rec.history.map(归一变更).filter((h): h is AuthorizationChange => h !== undefined)
      : []
    out[key] = { ...主, history: history.length > 0 ? history : [主] }
  }
  return out
}

/**
 * 记一次授权决定（**纯函数**，返回新账本）。
 *
 * - **三态**：`decision === null` 记一条「显式清除」条目——评估上等价于「没记过」（回落缺省），
 *   但审计上「谁在什么时候清除了什么」看得见。
 * - **幂等**：`decision` 与 `scope` 都没变 ⇒ 账本原样返回（不重复留痕）。同一件事重复发生不该把账本灌满；
 *   留痕的价值恰恰在于**只记真变化**（理由的更新也**不算**真变化——否则重试会把 history 刷爆）。
 */
export function authorize(
  ledger: AuthorizationLedger,
  target: AuthorizationTarget,
  decision: AuthorizationDecision,
  meta: { at: string; scope: AuthorizationScope; source: AuthorizationSource; reason?: string; expiresAt?: string },
): { ledger: AuthorizationLedger; changed: boolean } {
  const key = authorizationKey(target)
  const 现 = ledger[key]
  // 到期时刻也算「真变化」：同一决定**续期**必须落一条新留痕，否则 TTL 续不上（且审计看不到续期）。
  const 到期相同 = (现?.expiresAt ?? undefined) === meta.expiresAt
  if (现 !== undefined && 现.decision === decision && 现.scope === meta.scope && 到期相同) return { ledger, changed: false }
  const 记录: AuthorizationChange = {
    decision,
    scope: meta.scope,
    at: meta.at,
    source: meta.source,
    ...(meta.reason !== undefined && meta.reason !== '' ? { reason: meta.reason } : {}),
    ...(meta.expiresAt !== undefined && meta.expiresAt !== '' ? { expiresAt: meta.expiresAt } : {}),
  }
  return {
    ledger: { ...ledger, [key]: { ...记录, history: [...(现?.history ?? []), 记录] } },
    changed: true,
  }
}

/**
 * **不落盘**的机械保证：只留 `persistent` 条目。
 *
 * 为什么做成函数而不是「调用方记得过滤」：`session` 决定一旦被写进设置就成了**持久授权**——
 * 那是「仅本会话」的反面，且这种错误**不会报错**（只是悄悄多了一条持久决定）。写设置前一律过它。
 */
export function persistedLedger(ledger: AuthorizationLedger): AuthorizationLedger {
  const out: AuthorizationLedger = {}
  for (const [key, entry] of Object.entries(ledger)) {
    if (entry.scope === 'persistent') out[key] = entry
  }
  return out
}

/** 合并两层为一个视图（`session` 与 `persistent` 同键时**两层都留**，判定顺序由 `evaluateAuthorization` 定）。 */
export function authorizationView(persistent: unknown, session?: unknown): AuthorizationView {
  const 会话 = session === undefined ? undefined : normalizeAuthorizationLedger(session)
  return { persistent: normalizeAuthorizationLedger(persistent), ...(会话 !== undefined ? { session: 会话 } : {}) }
}

export interface AuthorizationVerdict {
  allowed: boolean
  /** `allow`/`deny` = 有显式决定；`default` = 没决定（或本层显式清除），回落类别缺省。 */
  basis: 'allow' | 'deny' | 'default'
  /** 生效的那条条目（`basis === 'default'` 时无）。 */
  entry?: AuthorizationEntry
  scope?: AuthorizationScope
}

/**
 * 判定一个对象的通行。
 *
 * 顺序：**`session` 层 → `persistent` 层 → 类别缺省**。
 * 层内遇到 `null`（显式清除）**不算决定**，继续往外层看——这正是 pi 的第三态语义（清除 = 让缺省说话）。
 */
export function evaluateAuthorization(view: AuthorizationView, target: AuthorizationTarget, now: Date = new Date()): AuthorizationVerdict {
  const key = authorizationKey(target)
  for (const 层 of [view.session, view.persistent]) {
    const entry = 层?.[key]
    if (entry === undefined || entry.decision === null) continue
    // TTL：过期（或到期时间读不出来）⇒ 当作「本层没决定」，继续往外层看（回落缺省）。
    if (entry.expiresAt !== undefined) {
      const 到期 = Date.parse(entry.expiresAt)
      if (Number.isNaN(到期) || 到期 <= now.getTime()) continue
    }
    return {
      allowed: entry.decision === 'allow',
      basis: entry.decision,
      entry,
      scope: entry.scope,
    }
  }
  const kind = kindOfKey(key)
  // 未知前缀：按最保守的**拒**处理（不认识的键不该等于放行）。
  const allowed = kind === undefined ? false : DEFAULT_AUTHORIZATION_ALLOWED[kind]
  return { allowed, basis: 'default' }
}

/**
 * 拒绝时的**可行动**原因（说清：哪个对象、什么时候定的、为什么、在哪恢复、何时生效）。
 *
 * 单点措辞：记忆工具、env 放行、CLI 总览都从这一处取文案——三处各写一份必然漂。
 */
export function authorizationDenialReason(target: AuthorizationTarget, verdict: AuthorizationVerdict): string {
  const 谁 = describeAuthorizationTarget(target)
  const 条 = verdict.entry
  if (条 === undefined || 条.decision !== 'deny') {
    return `已拒绝：${谁}**缺省不授权**（要来这个能力请显式授权：\`daluo auth grant\`，**下一次运行生效**）。`
  }
  const 时间 = 条.at
  const 原因 = 条.reason !== undefined ? `，原因：${条.reason}` : ''
  const 范围 = 条.scope === 'session' ? '本会话内' : '已'
  return `已拒绝：${谁}${范围}**被撤销授权**（${时间}${原因}）——`
    + `历史数据仍在（撤销的是通路不是数据），要恢复请重新授权（设置项 ${AUTHORIZATION_SETTING_KEY} 的 `
    + `${authorizationKey(target)} 置为 allow，或 \`daluo auth grant\`），**下一次运行生效**。`
}

/** 总览的一行（`listAuthorization` 的产物；**纯数据**，渲染交给调用方）。 */
export interface AuthorizationRow {
  key: string
  target: AuthorizationTarget
  description: string
  /** 当前是否放行（含缺省）。 */
  allowed: boolean
  basis: 'allow' | 'deny' | 'default'
  scope?: AuthorizationScope
  at?: string
  source?: AuthorizationSource
  reason?: string
  /** 该对象来自账本还是仅由「已知对象」列表补出来的（缺省行也要出现，否则数不出来）。 */
  from: 'ledger' | 'known' | 'both'
}

/**
 * **枚举**（天枢「授权总览」的落点）：`已知对象 ∪ 账本里出现过的键`，每项给当前状态。
 *
 * 为什么要把「已知对象」传进来：账本只记**表过态的**对象，而「这个项目现在被授了什么权」必须
 * 把**没表过态的**（= 缺省行）也算出来——否则总览只会显示被撤过的那些，用户看到的是一片残缺。
 */
export function listAuthorization(view: AuthorizationView, known: readonly AuthorizationTarget[] = []): AuthorizationRow[] {
  const knownKeys = new Map(known.map((t) => [authorizationKey(t), t]))
  const 全部键 = [...new Set([...Object.keys(view.persistent), ...Object.keys(view.session ?? {}), ...knownKeys.keys()])].sort()
  return 全部键.map((key) => {
    const target = knownKeys.get(key) ?? targetFromKey(key)
    const verdict = evaluateAuthorization(view, target)
    const 在账本 = view.persistent[key] !== undefined || (view.session?.[key] ?? undefined) !== undefined
    const 在已知 = knownKeys.has(key)
    return {
      key,
      target,
      description: describeAuthorizationTarget(target),
      allowed: verdict.allowed,
      basis: verdict.basis,
      ...(verdict.scope !== undefined ? { scope: verdict.scope } : {}),
      // 三态里 `null`（清除）也要显示出来：它是「我清除过」的审计事实，但**不参与** basis
      ...(verdict.entry?.at !== undefined ? { at: verdict.entry.at } : {}),
      ...(verdict.entry?.source !== undefined ? { source: verdict.entry.source } : {}),
      ...(verdict.entry?.reason !== undefined ? { reason: verdict.entry.reason } : {}),
      from: 在账本 && 在已知 ? 'both' : 在账本 ? 'ledger' : 'known',
    }
  })
}

/** 键 → 对象（`listAuthorization` 用来给「只在账本里出现过」的键补回坐标）。 */
export function targetFromKey(key: string): AuthorizationTarget {
  if (key === 'memory:global') return { kind: 'memory', scope: 'global' }
  if (key.startsWith('memory:project:')) return { kind: 'memory', scope: 'project', project: key.slice('memory:project:'.length) }
  if (key.startsWith('env:')) return { kind: 'env', name: key.slice('env:'.length) }
  if (key === 'profile:workspace' || key === 'profile:danger-full') return { kind: 'profile', to: key.slice('profile:'.length) as 'workspace' | 'danger-full' }
  if (key.startsWith('tool:')) return { kind: 'tool', name: key.slice('tool:'.length) }
  // 认不出的键：当成一个「未知对象」的 env 形状坐标（`describeAuthorizationTarget` 会照实打印名字）
  return { kind: 'env', name: key }
}
