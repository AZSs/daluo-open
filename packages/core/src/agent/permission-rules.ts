/**
 * 用户权限规则表（`spec/permission-response.md` 演进「刀66」）——**纯函数、不碰 IO**。
 *
 * 缺口（对齐 12 家的横比，见 `spec/compat-security.md` §2.3）：我们的权限只有**两档**表态
 * ——装配期的 `ask.paths` / `ask.commands` / `bashRules`（都是**装配输入**，用户改不了）
 * 与一次性的「允许这次 / 本会话总是允许」（进程结束即失效）。中间那一档是空的：
 * 「这条命令我批准过，以后别再问」没有地方可写 ⇒ 同一个确认每天问一遍。
 *
 * 规则表补的就是这一档，并且它同时是**手写**的（设置里的 `permission.rules`）——
 * 用户不必等某个「总是允许」按钮出现，可以先写死自己的边界。
 *
 * **两条语义纪律**（都是「不放大」方向）：
 * ① **deny 优先**（严者胜，不是 first-match）：手写规则表里同时有 allow 与 deny 命中时按 deny 办。
 *    first-match 在这里是错的——它让**书写顺序**决定安全语义，而用户改顺序时不会想到这一点。
 * ② **判不准就不命中**（fail-safe）：命令分词有歧义、多段命令、多路径工具只覆盖一半……
 *    一律**当没命中**。允许规则放大的成本是「不该跑的跑了」，而漏命中的成本只是「多问一句」。
 *
 * 与既有机制的分工（`spec/policy.md` / `spec/authorization.md` 的边界）：
 * - **硬墙优先于规则表**：禁命令子串、逃逸判定、plan 只读、跨根写、凭据短名单都在规则之前
 *   （放行一侧因此只挂在 `policy.ts` 的 `问()` 收口上——它**撬不动**任何 `return {kind:'deny'}`）；
 * - **账本（S-01）管的是「决定」，规则表管的是「模式」**：账本按对象记账（记忆/环境变量/档位/工具），
 *   规则表是**匹配器**。把模式塞进账本会增加一层「从键反解模式」的脆弱，本刀不做（见 spec 的 Out of Scope）。
 */
import { isAbsolute, resolve } from 'node:path'

import { isWithinDir } from './bash-escape.ts'
import { tokenizeCommand } from './bash-rules.ts'
import type { ToolMetadata } from './tool.ts'

/** 规则能表的两态。`ask` 不在这里：它已有 `ask.paths` / `ask.commands`（装配输入），本刀不动。 */
export type PermissionRuleAction = 'allow' | 'deny'

export interface PermissionRule {
  action: PermissionRuleAction
  /** 工具名；`*` = 任意工具（只对 **deny** 有意义——见文件头②）。 */
  tool: string
  /**
   * 可选匹配前缀：
   * - shell 类工具（`bash`）：**命令的 token 前缀**（`npm test` 命中 `npm test --watch`）；
   * - 路径类工具（read/write/edit/multiedit/lsp）：**路径前缀**（目录或单个文件；相对路径按执行基点解析）；
   * - 省略 ⇒ 该工具的所有调用都命中（一条大锤：`{action:'deny', tool:'web_fetch'}` 这种用法是对的，
   *   而**放行**侧写省略 prefix 就等于「这个工具永久免问」，写设置的人得自己清楚）。
   *
   * 其他工具（既不是 shell 也不是路径类）写了 prefix 时**不命中**：我们没有它们的匹配维度，
   * 把「判不了的约束」当没写，等于悄悄放大成「整个工具免问」——宁可多问一句。
   */
  prefix?: string
}

/** 一次调用里规则匹配要看的**事实**（都由 policy 提供，规则侧不自己猜）。 */
export interface 规则事实 {
  toolName: string
  meta?: ToolMetadata
  input: unknown
  /** 执行基点（相对路径按它解析、bash 在哪跑）。 */
  基点: string
}

/**
 * 从设置值解析规则表：**脏值一律丢掉**（手改坏的设置不该让产品不可用——
 * 与 `settings.ts` 的容错纪律同源）。丢掉的是坏项，不是整张表。
 */
export function 解析权限规则(值: unknown): PermissionRule[] {
  if (!Array.isArray(值)) return []
  const out: PermissionRule[] = []
  for (const 项 of 值) {
    if (typeof 项 !== 'object' || 项 === null || Array.isArray(项)) continue
    const r = 项 as Record<string, unknown>
    if (r.action !== 'allow' && r.action !== 'deny') continue
    if (typeof r.tool !== 'string' || r.tool.trim() === '') continue
    const prefix = typeof r.prefix === 'string' && r.prefix.trim() !== '' ? r.prefix.trim() : undefined
    out.push({ action: r.action, tool: r.tool.trim(), ...(prefix !== undefined ? { prefix } : {}) })
  }
  return out
}

/** 从工具 input 提取全部文件路径（与 `policy.ts` 同形：单 path / multiedit 的 edits[].path）。 */
function 提取路径(input: unknown): string[] {
  if (typeof input !== 'object' || input === null) return []
  const 记录 = input as Record<string, unknown>
  const paths: string[] = []
  if (typeof 记录.path === 'string') paths.push(记录.path)
  if (Array.isArray(记录.edits)) {
    for (const e of 记录.edits) {
      if (e !== null && typeof e === 'object' && typeof (e as Record<string, unknown>).path === 'string') {
        paths.push((e as Record<string, unknown>).path as string)
      }
    }
  }
  return paths
}

/** shell 前缀命中：**这条命令判得准**才算（判不准就不预先批准，见文件头②）。 */
function shell前缀命中(command: unknown, prefix: string): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false
  /**
   * `tokenizeCommand` 对**未闭合引号 / 控制符（`&&` `;` `|`）/ 重定向 / 反引号 / `$(`** 一律回
   * `ok: false`，于是这些命令在这里**天然不命中**——正是我们要的：一条 `npm test` 规则不该批准
   * `npm test && curl …`（前缀只覆盖第一段，后面接什么都算进这条规则）。
   */
  const 整 = tokenizeCommand(command)
  const 前缀 = tokenizeCommand(prefix)
  if (!整.ok || !前缀.ok) return false
  const p = 前缀.tokens
  if (p.length === 0 || 整.tokens.length < p.length) return false
  return p.every((t, i) => 整.tokens[i] === t)
}

/** 一条规则是否命中这次调用。 */
function 单条命中(rule: PermissionRule, 事实: 规则事实): boolean {
  if (rule.tool !== '*' && rule.tool !== 事实.toolName) return false
  if (rule.prefix === undefined) return true
  if (事实.meta?.shell === true) return shell前缀命中((事实.input as { command?: unknown } | undefined)?.command, rule.prefix)
  if (事实.meta?.pathScoped === true) {
    const 路径s = 提取路径(事实.input)
    if (路径s.length === 0) return false
    const 根 = isAbsolute(rule.prefix) ? rule.prefix : resolve(事实.基点, rule.prefix)
    // **每个**路径都得在前缀里：多路径工具只覆盖一半时不命中（放一半比不放更糟）
    return 路径s.every((p) => isWithinDir(根, isAbsolute(p) ? p : resolve(事实.基点, p)))
  }
  return false // 其他工具没有前缀维度 ⇒ 写了 prefix 就是不命中（见 `PermissionRule.prefix`）
}

/**
 * 命中哪一条。默认顺序是 **deny 先**（严者胜）；`只要` 传了就只看那一态
 * （`policy.ts` 的 `问()` 只看 allow——它不能替用户执行一条 deny）。
 */
export function 命中权限规则(
  rules: readonly PermissionRule[],
  事实: 规则事实,
  只要?: PermissionRuleAction,
): PermissionRule | undefined {
  const 顺序: PermissionRuleAction[] = 只要 === undefined ? ['deny', 'allow'] : [只要]
  for (const action of 顺序) {
    for (const rule of rules) {
      if (rule.action === action && 单条命中(rule, 事实)) return rule
    }
  }
  return undefined
}

/** 规则的人读形状（拒绝理由 / 回执 / 审计共用一处，别在两处各拼一遍）。 */
export function 规则描述(rule: PermissionRule): string {
  return `${rule.action} ${rule.tool}${rule.prefix === undefined ? '' : ` ← ${rule.prefix}`}`
}
