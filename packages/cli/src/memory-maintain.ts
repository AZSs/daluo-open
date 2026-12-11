/**
 * `daluo memory maintain`（`P0-6`，spec/a4-memory.md 演进「记忆维护」）：合并 + 留存 GC——**缺省只看不动**。
 *
 * 与 `daluo gc` 的分工：`gc` 删**派生物**（溢出件/索引/残骸），本命令**不删字节**——它对项目/全局
 * `memory.jsonl` 规划并追加 `memory/invalidate` 事件（invalidate-don't-delete，详见
 * `@daluo/memory` 的 `maintenance.ts`）。所以两者在「干跑是缺省」这一条上同款，但危险等级不同：
 * 这里**随时可回看**（`recall(..., includeHistory)` 与 `daluo memory show --history` 都还在）。
 *
 * 用法：`daluo memory maintain [--apply] [--global|--project <路径>] [--min-age-days <N>] [--max-confidence <0..1>] [--json]`
 * 退出码：0 成功 / 42 用法错 / 1 应用有失败项。
 */
import { MemoryLog } from '@daluo/memory'
import {
  applyMemoryMaintenance,
  planMemoryMaintenance,
  type MaintenancePlan,
} from '@daluo/memory'
import { globalMemoryFile, projectMemoryFile } from '@daluo/core/internal'
import { EXIT } from './exit-codes.ts'
import { parseAuthorizationTarget } from './authorization-selector.ts'

export interface MemoryMaintainCommandResult {
  exitCode: number
  out: string
}

export interface MemoryMaintainInput {
  args: readonly string[]
  cwd: string
  /** 时间源（判据注入用；缺省 Date.now()）。 */
  now?: number
}

function 取值(args: readonly string[], 名: string): string | undefined {
  const i = args.findIndex((a) => a === 名 || a.startsWith(`${名}=`))
  if (i < 0) return undefined
  const 当前 = args[i]!
  return 当前.startsWith(`${名}=`) ? 当前.slice(名.length + 1) : args[i + 1]
}

/** 渲染计划（干跑与应用前共用；顶部**总是**给出扫描面与豁免数，免得空计划被读成「没有记忆」）。 */
export function renderMaintenancePlan(plan: MaintenancePlan, scope: string, apply: boolean): string[] {
  const lines: string[] = []
  lines.push(`记忆维护（${scope}）：current 条目 ${plan.scanned} 条；人工记忆豁免 ${plan.humanSkipped} 条（永不被自动合并/清退）。`)
  if (plan.merges.length === 0 && plan.retentions.length === 0) {
    lines.push('没有需要维护的条目（这是正常结果，不是「坏了」）。')
    return lines
  }
  if (plan.merges.length > 0) {
    lines.push(`合并：${plan.merges.length} 组（同命名空间的机器记忆折叠到最新一条；被合并的封口并记取代链）：`)
    for (const m of plan.merges) lines.push(`  · ${m.canonical} ← ${m.absorb.join('、')}`)
  }
  if (plan.retentions.length > 0) {
    lines.push(`留存回收：${plan.retentions.length} 条（旧 + 低置信；正文保留、可回看）：`)
    for (const r of plan.retentions) {
      lines.push(`  · ${r.key}  age ${r.ageDays.toFixed(0)}d · confidence ${r.confidence} · 留存分 ${r.score.toFixed(3)}`)
    }
  }
  if (!apply) lines.push('（干跑。确认执行就加 --apply：只追加失效事件，不删任何正文。）')
  return lines
}

/** 跑 `daluo memory maintain`。 */
export async function runMemoryMaintainCommand(input: MemoryMaintainInput): Promise<MemoryMaintainCommandResult> {
  const 解析 = parseAuthorizationTarget(input.args, input.cwd, {
    allowEnv: false,
    allowReason: false,
    extraBooleanFlags: ['--apply', '--json'],
    extraValueFlags: ['--min-age-days', '--max-confidence'],
  })
  if (!解析.ok) return { exitCode: EXIT.input, out: `daluo memory maintain: ${解析.error}\n` }
  const 全局 = 解析.target.kind === 'memory' && 解析.target.scope === 'global'
  const project = 解析.target.kind === 'memory' && 解析.target.scope === 'project' ? 解析.target.project : input.cwd
  const minAgeRaw = 取值(input.args, '--min-age-days')
  const maxConfRaw = 取值(input.args, '--max-confidence')
  const minAge = minAgeRaw === undefined ? undefined : Number(minAgeRaw)
  const maxConf = maxConfRaw === undefined ? undefined : Number(maxConfRaw)
  if (minAge !== undefined && (!Number.isFinite(minAge) || minAge < 0)) {
    return { exitCode: EXIT.input, out: `daluo memory maintain: --min-age-days 须为 ≥0 的数（收到 ${minAgeRaw}）\n` }
  }
  if (maxConf !== undefined && (!Number.isFinite(maxConf) || maxConf < 0 || maxConf > 1)) {
    return { exitCode: EXIT.input, out: `daluo memory maintain: --max-confidence 须在 [0,1]（收到 ${maxConfRaw}）\n` }
  }
  const file = 全局 ? globalMemoryFile(undefined, { create: false }) : projectMemoryFile(project, { create: false })
  const scope = 全局 ? 'global（全局记忆）' : `project ${project}`
  const apply = input.args.includes('--apply')
  const asJson = input.args.includes('--json')

  let log: MemoryLog
  try {
    log = await MemoryLog.restore(file)
  } catch (error) {
    // 读不出来（损坏/版本过高）**不是「没有记忆」**：如实报错，不静默出空计划
    return { exitCode: EXIT.corrupt, out: `daluo memory maintain: 读不了 ${file}：${error instanceof Error ? error.message : String(error)}\n` }
  }
  const policy = {
    ...(minAge !== undefined ? { retentionMinAgeDays: minAge } : {}),
    ...(maxConf !== undefined ? { retentionMaxConfidence: maxConf } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  }
  const plan = planMemoryMaintenance(log.state.facts.values(), policy)
  if (asJson && !apply) {
    return { exitCode: EXIT.ok, out: `${JSON.stringify({ scope, plan })}\n` }
  }
  const lines = renderMaintenancePlan(plan, scope, apply)
  if (!apply) return { exitCode: EXIT.ok, out: `${lines.join('\n')}\n` }

  const result = await applyMemoryMaintenance(log, plan)
  if (asJson) {
    return { exitCode: result.failures.length > 0 ? EXIT.error : EXIT.ok, out: `${JSON.stringify({ scope, plan, result })}\n` }
  }
  lines.push(`已封口 ${result.invalidated} 条（只追加失效事件；正文与来源保留）。`)
  if (result.failures.length > 0) lines.push(`⚠ ${result.failures.length} 条封口失败：${result.failures.map((f) => `${f.key}（${f.error}）`).join('、')}`)
  // 应用后再规划一次：变化后的计划应更短（幂等/可复核，不靠自我汇报）
  const after = planMemoryMaintenance(log.state.facts.values(), policy)
  lines.push(`复核：剩余可合并 ${after.merges.length} 组 / 可回收 ${after.retentions.length} 条（current ${after.scanned}）。`)
  return { exitCode: result.failures.length > 0 ? EXIT.error : EXIT.ok, out: `${lines.join('\n')}\n` }
}
