/**
 * **提醒提示条的文案**（`D-16`，纯函数 —— JSX 里的字符串判据碰不到）。
 *
 * 「到点只提醒、不自动跑」：这条提示**不提供任何"开始执行"的动作**，只有「知道了」。
 */
import type { ReminderData } from './api.ts'

/** 提示条文案；没有该提醒就返回空串（调用方据此不画）。 */
export function 提醒文案(条: ReminderData | undefined, 现在: Date): string {
  if (条 === undefined) return ''
  const 文本 = 条.text.trim()
  if (文本 === '') return ''
  const 过 = 现在.getTime() - Date.parse(条.at)
  const 晚了 = Number.isFinite(过) && 过 > 60_000 ? `（已过 ${String(Math.floor(过 / 60_000))} 分钟）` : ''
  return `提醒：${文本}${晚了}`
}

/** 有没有"该提醒的"（`due` 里第一条未确认的）。 */
export function 首个待提醒(due: readonly ReminderData[]): ReminderData | undefined {
  return due.find((r) => r.firedAt === undefined)
}
