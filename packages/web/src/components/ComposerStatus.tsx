import type { ReactElement } from 'react'

interface ComposerStatusProps {
  /** 待拍板的确认条数（`permissions.length`）。 */
  readonly 等待确认: number
  /** 队列里待发的条数（`thread.view.inbox.pending.length`）。 */
  readonly 排队: number
}

/**
 * 输入卡上方的运行状态条（`spec/web-ui.md` 决策 94：**只报状态，不报秒数**）。
 *
 * 原来这里是 `◌ 运行中 · 25s`，还配了一个一秒一次 `setInterval` 只为把 `seconds` 加一。
 * 用户口径「这个时间可以去掉」：计时在对话流里那条进度行（`Thread.tsx`：「思考中，用时 N 秒…」）
 * 上已经有了，输入卡上方这颗只该回答两件事——在不在跑、还有没有东西堵着；同一个秒数再摆一份
 * 是纯噪音，顺带还让整页每秒重渲染一次。
 *
 * 右侧那半句的坑也顺手修掉：`等待确认` 不够两条时老写法会留下一个**孤零零的前导 `·`**
 * （`' · 排队 2 条'`），现在改成有哪段说哪段、按 ` · ` 拼接。
 */
export function ComposerStatus({ 等待确认, 排队 }: ComposerStatusProps): ReactElement {
  const 右侧 = [
    等待确认 > 1 ? `还有 ${String(等待确认)} 个等待确认` : '',
    排队 === 0 ? '' : `排队 ${String(排队)} 条`,
  ]
    .filter((段) => 段 !== '')
    .join(' · ')
  return (
    <div className="composer-status">
      <span className="g g-run">◌</span> 运行中
      {右侧 === '' ? null : <span style={{ marginLeft: 'auto' }}>{右侧}</span>}
    </div>
  )
}
