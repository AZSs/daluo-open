import { 提醒文案 } from '../reminderBanner.ts'
import type { ReminderData } from '../api.ts'

/**
 * **定时提醒横幅**（`D-16`）：到点**只提醒、不自动跑**。
 *
 * 这里**只有一个「知道了」按钮** —— 刻意**不提供「开始执行」**：那会把「只提醒」偷偷变成「自动跑」，
 * 正是用户否掉的边界。要开工就自己去输入框说。
 */
export function ReminderBanner({
  条,
  现在,
  onAck,
}: {
  readonly 条: ReminderData | undefined
  readonly 现在: Date
  readonly onAck: (id: string) => void
}): React.JSX.Element | null {
  const 文案 = 提醒文案(条, 现在)
  if (文案 === '' || 条 === undefined) return null
  return (
    <div className="conn-banner reminder" role="status" style={{ margin: '10px auto 0', maxWidth: '812px' }}>
      <span aria-hidden="true">⏰</span>
      <span>{文案}</span>
      <button type="button" className="btn" onClick={() => { onAck(条.id) }}>知道了</button>
    </div>
  )
}
