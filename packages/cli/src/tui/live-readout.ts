/**
 * **屏上静止时的两个心搏**：`busy` 期间「这轮已经跑了多久」（刀86）、工具执行期间
 * 「这个工具跑了多久」（刀85）。
 *
 * **为什么需要它**：工具执行期间屏上是**完全静止**的——正文不再流（模型在等结果）、工具行的
 * 字形是静态的 `◌`（不是动画），于是「一个跑了两分钟的 `npm test`」和「一个已经卡死的调用」
 * 在屏上一模一样。状态栏的 `运行中` 三个字也答不了这件事：它只说「在跑」，不说「跑了多久」。
 * 数字每秒在跳，就是「它还活着」最便宜的证据。
 *
 * 刀86 补的是**另一段静默**：一次请求里屏上真正在动的只有「正文在流」那几秒——模型首 token 之前、
 * 工具跑完等下一轮模型、core 内部重试，这三段都是 `busy` 但没有 running 工具行，屏上只有
 * 状态栏三个字「运行中」，一动不动。那时用户唯一能问的问题就是「它还在跑吗」，答案只能是
 * **一个在跳的数字**（`运行中 12.0s`）；数字大到离谱 = 该按 Ctrl+C 了。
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
 * 状态栏要的全部「活读数」（两个都是**可选**的：没量到就不给字段）。
 *
 * `elapsed` 只在**忙**的时候有：闲着的会话里「已经跑了多久」这个问题不存在（回合结束后由
 * `上轮 3.4s` 那个一次性读数接棒）。`起` 缺省也给不出来——那道门在壳侧（提交时才记）。
 */
export interface LiveReadout {
  running?: RunningToolReadout
  elapsed?: number
}

/** `liveReadout` 的入参（壳侧当下的事实，不含「现在几点」——那一项单独传，判据才好算）。 */
export interface LiveReadoutInput {
  model: TuiModel
  busy: boolean
  /** 本轮提交那一刻（`Date.now()`）；缺省 = 这一轮不是壳自己起的（或还没起）。 */
  起?: number
}

/**
 * 纯函数那一半（判据都打在这里）：`now` 由调用方给，于是「在跑多久」是可算的，不靠等真时钟。
 */
export function liveReadout(o: LiveReadoutInput, now: number): LiveReadout {
  const running = runningToolReadout(o.model, now)
  const elapsed = o.busy && o.起 !== undefined ? now - o.起 : undefined
  return {
    ...(running !== undefined ? { running } : {}),
    // 时钟回拨（`now < 起`）夹到 0：印一个负数比不印更糟
    ...(elapsed !== undefined && elapsed >= 0 ? { elapsed } : {}),
  }
}

/**
 * 壳侧那一半：**忙或有工具在跑**时每 `步` 毫秒滴一下，逼状态栏重算（空闲的会话里一个定时器
 * 都不该有——那是这一层唯一需要在意的东西）。
 *
 * `步` 取 500ms 而不是 1000：读数用 `formatDuration` 印到 0.1 秒（`3.4s`），1 秒滴一次的话
 * 屏上会是 `3.0s → 4.0s`（跳 1 秒），看起来像「它一次就走了 1 秒」；500ms 才跟得上印出来的精度。
 */
export function useLiveReadout(o: LiveReadoutInput, 步 = 500): LiveReadout {
  const 有工具 = o.model.entries.some((e) => e.role === 'tool' && e.toolStatus === 'running')
  const 要跳 = o.busy || 有工具
  const [, 滴] = useState(0)
  useEffect(() => {
    if (!要跳) return undefined
    const t = setInterval(() => 滴((n) => n + 1), 步)
    return () => { clearInterval(t) }
  }, [要跳, 步])
  return 要跳 ? liveReadout(o, Date.now()) : {}
}
