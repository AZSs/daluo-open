/**
 * 「现在在跑哪个工具、跑了多久」（spec/tui.md 刀85）。
 *
 * **为什么需要它**：工具执行期间屏上是**完全静止**的——正文不再流（模型在等结果）、工具行的
 * 字形是静态的 `◌`（不是动画），于是「一个跑了两分钟的 `npm test`」和「一个已经卡死的调用」
 * 在屏上一模一样。状态栏的 `运行中` 三个字也答不了这件事：它只说「在跑」，不说「跑了多久」。
 * 数字每秒在跳，就是「它还活着」最便宜的证据。
 *
 * **为什么不进消息区**：那会让 `bodyLines` 的输出每秒变一次 ⇒ 刀70 的渲染缓存（键是 `entries`
 * 引用 + 宽 + 主题）每秒全失效，长会话里每秒全量重折行（刀70 量过的老路是 353ms/次）。
 * 状态栏每帧都重算、不缓存，放这里代价是零。
 */
import { useEffect, useState } from 'react'

import type { TuiModel } from './screen.ts'

/** 状态栏要的那一个数：工具名 + 已经跑了多少毫秒。 */
export interface RunningToolReadout {
  name: string
  ms: number
}

/**
 * 从消息模型里读出「正在跑的那一个工具」。
 *
 * **取最后一条**：并行工具调用（core 会一次派好几个）时用户最关心的是「最近起的那个」，
 * 也是屏上最靠下的那一行——报最老的那个反而会让人以为卡在了早就不动的那一步。
 *
 * 三种情形都给 `undefined`（口径同「没量到就不显示」）：没有 running 的工具行、
 * 那一行没有 `toolStartedAt`（旧数据/别的宿主）、时间戳在未来（时钟回拨）——`ms` 夹到 0 也行，
 * 但那说明数据本来就不对，不如不报。
 */
export function runningToolReadout(model: TuiModel, now: number): RunningToolReadout | undefined {
  for (let i = model.entries.length - 1; i >= 0; i--) {
    const e = model.entries[i]
    if (e === undefined || e.role !== 'tool' || e.toolStatus !== 'running') continue
    if (e.toolName === undefined || e.toolStartedAt === undefined) return undefined
    const ms = now - e.toolStartedAt
    return ms >= 0 ? { name: e.toolName, ms } : undefined
  }
  return undefined
}

/**
 * 上面那个的壳侧版本：有 running 工具时每 `步` 毫秒滴一下，逼状态栏重算（没有 running 时不订阅，
 * 空闲的会话里一个定时器都不该有）。
 *
 * `步` 取 500ms 而不是 1000：读数用 `formatDuration` 印到 0.1 秒（`3.4s`），1 秒滴一次的话
 * 屏上会是 `3.0s → 4.0s`（跳 1 秒），看起来像「它一次就走了 1 秒」；500ms 才跟得上印出来的精度。
 */
export function useRunningTool(model: TuiModel, 步 = 500): RunningToolReadout | undefined {
  const 有 = model.entries.some((e) => e.role === 'tool' && e.toolStatus === 'running')
  const [, 滴] = useState(0)
  useEffect(() => {
    if (!有) return undefined
    const t = setInterval(() => 滴((n) => n + 1), 步)
    return () => { clearInterval(t) }
  }, [有, 步])
  return 有 ? runningToolReadout(model, Date.now()) : undefined
}
