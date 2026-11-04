/**
 * 轨迹页的纯逻辑（导轨四态 / 总览与用量合计 / 搜索 / 类型名）。
 *
 * 全部是投影之上的**呈现计算**：不读时钟、不写任何东西，也不重新解释日志口径——
 * 用量原样加总（缺的字段当没记，不补 0），时长/时间测不到就是 `null`（页面画空轨，不编）。
 */
import type {
  TrajectoryCellData,
  TrajectoryKind,
  TrajectoryStepData,
  TrajectoryTurnData,
  TrajectoryUsageData,
} from './api.ts'

/** 导轨四态（`spec/web-ui.md` 决策 53）：序 / 时长 / 时间 / 实际。 */
export type 导轨模式 = 'sequence' | 'duration' | 'time' | 'actual'

export const 导轨模式表: readonly { mode: 导轨模式; 名: string; 说明: string }[] = [
  { mode: 'sequence', 名: '序', 说明: '每格等宽：看清顺序与谁挨着谁（没时间戳的格也在）' },
  { mode: 'duration', 名: '时长', 说明: '条宽 = 实测时长，空档压缩：谁占了多少干活时间' },
  { mode: 'time', 名: '时间', 说明: '归零标记，空档保留：真实时间轴上的位置' },
  { mode: 'actual', 名: '实际', 说明: '位置 + 宽度：真实时间轴上实际发生在哪、各花多久' },
]

/** 画导轨只需要这几个字段（格本体还有 ref/label，但导轨不看）。 */
export type 导轨格 = Pick<TrajectoryCellData, 'kind' | 'fromSeq' | 'toSeq' | 'ts' | 'durationMs'>

export interface 导轨跨度 {
  /** 左边界百分比（0-100）。 */
  readonly left: number
  /** 宽度百分比（>0）。 */
  readonly width: number
}

/** 类型 → 中文名 + 字形（字形沿用 TUI 口径；遗漏会直接显示英文 kind，故测试钉住覆盖）。 */
export const 类型名表: readonly { kind: TrajectoryKind; 名: string; 图标: string }[] = [
  { kind: 'user', 名: '用户', 图标: '●' },
  { kind: 'assistant-text', 名: '回复', 图标: '◆' },
  { kind: 'tool-call', 名: '工具', 图标: '▸' },
  { kind: 'compaction', 名: '压缩', 图标: '◱' },
  { kind: 'ask', 名: '确认', 图标: '?' },
  { kind: 'inbox', 名: '排队', 图标: '▤' },
  { kind: 'feedback', 名: '反馈', 图标: '✎' },
  { kind: 'goal', 名: '目标', 图标: '◎' },
  { kind: 'todo', 名: '计划', 图标: '☑' },
  { kind: 'subagent', 名: '子代理', 图标: '⧉' },
  { kind: 'workflow', 名: '工作流', 图标: '⌘' },
  { kind: 'team', 名: '团队', 图标: '⚇' },
  { kind: 'system', 名: '系统', 图标: '⚙' },
  { kind: 'context', 名: '上下文', 图标: 'ⓘ' },
  { kind: 'event', 名: '事件', 图标: '·' },
]

const 类型表 = new Map(类型名表.map((item) => [item.kind, item]))

export function 类型名(kind: TrajectoryKind): string {
  return 类型表.get(kind)?.名 ?? kind
}

export function 类型图标(kind: TrajectoryKind): string {
  return 类型表.get(kind)?.图标 ?? '·'
}

const 解析 = (ts: string | undefined): number | null => {
  if (ts === undefined) return null
  const value = Date.parse(ts)
  return Number.isNaN(value) ? null : value
}

const 有界 = (value: number): number => Math.min(100, Math.max(0, value))

/**
 * 四态导轨：给每一格算横条位置与宽度（百分比）。
 *
 * 返回 `null` 表示「这一格没有这个投影所需的数据」——页面画空轨，**不画假标记**：
 * · 时长态要 `durationMs`；· 时间/实际态要 `ts`；· 实际态还要 `durationMs`（没有就给最小标记宽）。
 */
export function 导轨(cells: readonly 导轨格[], mode: 导轨模式): readonly (导轨跨度 | null)[] {
  if (mode === 'sequence') return cells.map(() => ({ left: 0, width: 100 }))

  const 时刻 = cells.map((cell) => 解析(cell.ts))
  const 有时刻 = 时刻.filter((value): value is number => value !== null)
  const 起点 = 有时刻.length > 0 ? Math.min(...有时刻) : null
  const 终点 = 有时刻.length > 0 ? Math.max(...有时刻) : null
  const 时间跨度 = 起点 === null || 终点 === null ? 0 : 终点 - 起点

  if (mode === 'duration') {
    const 总时长 = cells.reduce((sum, cell) => sum + (cell.durationMs ?? 0), 0)
    if (总时长 <= 0) return cells.map(() => null)
    let 累计 = 0
    return cells.map((cell) => {
      if (cell.durationMs === undefined) return null
      const 宽 = cell.durationMs / 总时长 * 100
      const 左 = 累计 / 总时长 * 100
      累计 += cell.durationMs
      return { left: 有界(左), width: 有界(宽) }
    })
  }

  // time / actual：同一根真实时间轴（域 = 有 ts 的格的首尾）
  return cells.map((cell, index) => {
    const time = 时刻[index] ?? null
    if (time === null || 起点 === null) return null
    const left = 时间跨度 <= 0 ? 0 : (time - 起点) / 时间跨度 * 100
    if (mode === 'time') return { left: 有界(left), width: 0.6 }
    const 宽 = 时间跨度 <= 0 ? 0 : (cell.durationMs ?? 0) / 时间跨度 * 100
    return { left: 有界(left), width: 有界(Math.max(0.4, 宽)) }
  })
}

/** 毫秒 → 人话；测不到返回 `null`（页面不显示这一行）。 */
export function 时长文本(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 1000) return `${String(Math.round(ms))} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  const 分 = Math.floor(ms / 60_000)
  const 秒 = Math.round((ms % 60_000) / 1000)
  return `${String(分)} 分 ${String(秒)} 秒`
}

const 千分 = (value: number): string => value.toLocaleString('en-US')

/** 用量一行话：只列**记录过**的字段（`cachedTokens` 没有就不写「缓存 0」）。 */
export function 格式化用量(usage: TrajectoryUsageData | undefined): string {
  if (usage === undefined) return '未记录用量'
  const parts = [`提示 ${千分(usage.promptTokens)}`, `输出 ${千分(usage.completionTokens)}`]
  if (usage.cachedTokens !== undefined) parts.push(`缓存 ${千分(usage.cachedTokens)}`)
  if (usage.reasoningTokens !== undefined) parts.push(`推理 ${千分(usage.reasoningTokens)}`)
  return parts.join(' · ')
}

export interface 总览结果 {
  readonly 轮数: number
  readonly 步数: number
  readonly 格数: number
  readonly 工具数: number
  /** 各步请求耗时之和；一步都测不到就是 `null`。 */
  readonly 时长Ms: number | null
  /** 用量合计；一条都没记录就是 `undefined`。 */
  readonly 用量?: TrajectoryUsageData
}

/** 合计用量：逐字段加，**只加出现过的**（没记的字段保持不出现）。 */
export function 合计用量(steps: readonly TrajectoryStepData[]): TrajectoryUsageData | undefined {
  let promptTokens = 0
  let completionTokens = 0
  let cachedTokens = 0
  let reasoningTokens = 0
  let 有 = false
  let 有缓存 = false
  let 有推理 = false
  for (const step of steps) {
    const usage = step.usage
    if (usage === undefined) continue
    有 = true
    promptTokens += usage.promptTokens
    completionTokens += usage.completionTokens
    if (usage.cachedTokens !== undefined) {
      有缓存 = true
      cachedTokens += usage.cachedTokens
    }
    if (usage.reasoningTokens !== undefined) {
      有推理 = true
      reasoningTokens += usage.reasoningTokens
    }
  }
  if (!有) return undefined
  return {
    promptTokens,
    completionTokens,
    ...(有缓存 ? { cachedTokens } : {}),
    ...(有推理 ? { reasoningTokens } : {}),
  }
}

export function 总览(turns: readonly TrajectoryTurnData[]): 总览结果 {
  const steps = turns.flatMap((turn) => turn.steps)
  const cells = [...turns.flatMap((turn) => turn.cells), ...steps.flatMap((step) => step.cells)]
  const 时长 = steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0)
  return {
    轮数: turns.length,
    步数: steps.length,
    格数: cells.length,
    工具数: cells.filter((cell) => cell.kind === 'tool-call').length,
    时长Ms: 时长 > 0 ? 时长 : null,
    用量: 合计用量(steps),
  }
}

/** 会话窗口：搜索为空时只给最后 `每页轮数` 轮（客户端窗口）；搜索非空时给**整会话**。 */
export interface 轨迹窗口结果 {
  /** 要迭代的轮（搜索中 = 全部轮；否则 = 最后 N 轮）。 */
  readonly 视图: readonly TrajectoryTurnData[]
  /** 窗口外还有几轮（搜索中恒 0：没有窗口）。 */
  readonly 隐藏轮数: number
}

/**
 * 搜索范围 = 整会话（2026-11-04 用户定稿③）。
 *
 * 为什么不是「只搜已载入的 8 轮」：投影本来就是一次快照全量返回，窗口只是呈现上的懒加载；
 * 按窗口筛会让「明明有却搜不到」，而页面上又看不出这个限制。搜索时忽略窗口（轮本身不过滤，
 * 命中的格由行构建器筛），无窗口就不该有「载入更早」。
 */
export function 轨迹窗口(
  turns: readonly TrajectoryTurnData[],
  every: number,
  query: string,
): 轨迹窗口结果 {
  if (query.trim() !== '') return { 视图: turns, 隐藏轮数: 0 }
  const 隐藏轮数 = Math.max(0, turns.length - every)
  return { 视图: turns.slice(隐藏轮数), 隐藏轮数 }
}

/** 启动前（preamble）：首次用户消息之前的格——空查询全留，否则按同一套格筛选。 */
export function 筛选前导(preamble: readonly TrajectoryCellData[], query: string): readonly TrajectoryCellData[] {
  const 词 = query.trim()
  if (词 === '') return preamble
  return preamble.filter((cell) => 筛选格(cell, 词))
}

/** 轨迹格搜索：查摘录 / 类型名 / 标识指针（大小写不敏感；空查询全命中）。 */
export function 筛选格(cell: Pick<TrajectoryCellData, 'kind' | 'label' | 'ref'>, query: string): boolean {
  const 词 = query.trim().toLowerCase()
  if (词 === '') return true
  const 来源 = [cell.label ?? '', 类型名(cell.kind), cell.ref ?? '']
  return 来源.some((text) => text.toLowerCase().includes(词))
}
