/**
 * **权限裁决统计**（`P1-l`，spec/permission-response.md 演进「裁决统计」）：从会话事件**纯派生**
 * 每个工具的「调用数 / 询问数 / 拒绝数 / 询问率」，按询问率排序，并给出可行动建议。
 *
 * 缺口（研究结论）：本仓权限事件（`ask/requested` / `ask/answered`）早就落盘，但**没有任何地方把它们
 * 汇总成「哪些工具老要问」**——用户想收窄/放宽规则只能凭印象。若存把每次裁决写 `perm-trace.jsonl`
 * 并按询问率给建议；本仓事件日志已是真相，**不需要第二份账**，只做纯派生。
 *
 * 口径（都写进 spec）：
 * - `calls`：assistant 消息里的 `tool-call` 块数（**发起**数——被 policy 拒的也算「模型想调」）；
 * - `asks`：`ask/requested` 且 `kind==='permission'` 且带 `toolName`（提问类不算权限询问）；
 * - `denies`：同一 ask id 的 `ask/answered` 里 `allow===false` / 回的是 deny 按钮 / `reason` 为
 *   `timeout`·`abandoned`（**fail-safe 收尾按拒绝算**——那也是「没被批准」）；
 * - `askRate = asks / calls`（无调用时为 0；**不把 ask 算进分母**——问一次批一次仍是一次调用）。
 *
 * **边界**：只统计**本份事件流**能看到的（日志窗口由调用方决定）；没有 `toolName` 的旧 ask 事件
 * 无法归属（不猜）；纯派生、不写任何状态（原则①）。
 */
import { 规范工具名 } from '../agent/tools/names.ts'
import type { SessionEvent } from './event/schema.ts'

export interface ToolPermissionStat {
  tool: string
  /** 模型发起的工具调用数（assistant `tool-call` 块）。 */
  calls: number
  /** 权限询问次数（`ask/requested`，kind=permission）。 */
  asks: number
  /** 其中没被批准的次数（拒绝 / 超时 / 放弃）。 */
  denies: number
  /** `asks / calls`（0~1；calls=0 时为 0）。 */
  askRate: number
}

/**
 * 汇总一份事件流里的权限裁决（纯函数）。返回按 **询问率降序 → 询问数降序 → 工具名** 排序的列表
 * （只含 calls 或 asks 至少一项的工具）。
 */
export function permissionStats(events: readonly SessionEvent[]): ToolPermissionStat[] {
  const 调用数 = new Map<string, number>()
  for (const e of events) {
    if (e.type !== 'message/assistant') continue
    for (const part of e.content) {
      // 旧名归一（T-04）：`daluo auth stats` 会把改名前的日志一起统计，`write_file` 与 `write` 要并成一行。
      if (part.type === 'tool-call') {
        const 名 = 规范工具名(part.toolName)
        调用数.set(名, (调用数.get(名) ?? 0) + 1)
      }
    }
  }
  const 询问 = new Map<string, number>()
  const 询问归属 = new Map<string, string>()
  for (const e of events) {
    if (e.type !== 'ask/requested' || e.kind !== 'permission' || e.toolName === undefined) continue
    询问.set(规范工具名(e.toolName), (询问.get(规范工具名(e.toolName)) ?? 0) + 1)
    询问归属.set(e.id, 规范工具名(e.toolName))
  }
  const 拒绝 = new Map<string, number>()
  for (const e of events) {
    if (e.type !== 'ask/answered') continue
    const tool = 询问归属.get(e.id)
    if (tool === undefined) continue
    const 是拒绝 = e.allow === false || (e.optionId ?? '').includes('deny') || e.reason === 'timeout' || e.reason === 'abandoned'
    if (是拒绝) 拒绝.set(tool, (拒绝.get(tool) ?? 0) + 1)
  }
  const 工具s = new Set([...调用数.keys(), ...询问.keys()])
  const stats: ToolPermissionStat[] = []
  for (const tool of 工具s) {
    const calls = 调用数.get(tool) ?? 0
    const asks = 询问.get(tool) ?? 0
    stats.push({
      tool,
      calls,
      asks,
      denies: 拒绝.get(tool) ?? 0,
      askRate: calls > 0 ? asks / calls : 0,
    })
  }
  return stats.sort((a, b) => (b.askRate - a.askRate) || (b.asks - a.asks) || a.tool.localeCompare(b.tool))
}

/** 一条统计的可行动建议（无建议返回 undefined）。 */
export function permissionSuggestion(stat: ToolPermissionStat): string | undefined {
  if (stat.denies > 0) return `有 ${stat.denies} 次没被批准：看规则是否过严/命令是否该换写法`
  if (stat.asks >= 3 && stat.askRate >= 0.3) return `询问率 ${Math.round(stat.askRate * 100)}%：可把常用调用写进 permission.rules 的 allow（前缀写窄）或收窄 ask 规则`
  return undefined
}

/** 渲染成终端文本（`daluo auth stats` 的文本档；JSON 由调用方自己做）。 */
export function renderPermissionStats(stats: readonly ToolPermissionStat[], opts: { sessions?: number } = {}): string {
  if (stats.length === 0) return '（没有可统计的工具调用/权限询问——这段日志里没有权限裁决）\n'
  const 行: string[] = []
  行.push(`权限裁决统计${opts.sessions !== undefined ? `（最近 ${opts.sessions} 份会话日志）` : ''}：`)
  行.push('  工具            调用   询问   拒绝   询问率')
  for (const s of stats) {
    行.push(`  ${s.tool.padEnd(15)} ${String(s.calls).padStart(4)}  ${String(s.asks).padStart(4)}  ${String(s.denies).padStart(4)}  ${(s.askRate * 100).toFixed(1)}%`)
  }
  const 建议 = stats.map((s) => ({ s, 文本: permissionSuggestion(s) })).filter((x) => x.文本 !== undefined)
  if (建议.length > 0) {
    行.push('')
    行.push('建议（按询问率排序）：')
    for (const { s, 文本 } of 建议) 行.push(`  · ${s.tool}：${文本}`)
  }
  return 行.join('\n') + '\n'
}
