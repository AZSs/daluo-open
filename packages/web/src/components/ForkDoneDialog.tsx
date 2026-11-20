/** 一次分叉的落点与来源：弹窗要能说清「从哪条消息、哪个会话分叉的」。 */
export interface ForkDoneInfo {
  readonly session: string
  readonly source: string
  readonly sourceTitle: string
  readonly at: number
  readonly round: number
  readonly quote: string
  readonly ts?: string
  /** 被分叉的是用户消息还是助手回答：说明文案要跟着变（回答分叉 = 从这条接着聊，不是重答）。 */
  readonly kind: 'user' | 'assistant'
}

const 时刻 = (ts: string | undefined): string | null => {
  if (ts === undefined) return null
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 分叉完成弹窗（模块 14）：切到新会话后弹一次，说明「保留到这条消息为止、源只读」。 */
export function ForkDoneDialog({ info, onBackToSource, onClose }: {
  readonly info: ForkDoneInfo
  readonly onBackToSource: () => void
  readonly onClose: () => void
}) {
  const 时间 = 时刻(info.ts)
  return (
    <div
      className="modal-backdrop fork-done-backdrop"
      onClick={onClose}
    >
      <div
        className="modal-card fork-done"
        role="dialog" data-dsh-part="dialog"
        aria-label="已分叉到新会话"
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        <div className="modal-head">
          <span className="ok">✓</span> 已分叉到新会话<span className="mut">源会话只读</span>
        </div>
        <div className="modal-body">
          <blockquote className="fork-quote">「{info.quote}」</blockquote>
          <div className="fork-meta">
            <span className="chip">第 {info.round} 轮</span>
            <span>seq #{info.at}</span>
            {时间 === null ? null : <span>{时间}</span>}
            <span>源：{info.sourceTitle}</span>
          </div>
          <div className="modal-note">
            {info.kind === 'user' ? (
              <>新会话<b>保留到这句为止</b>，让大罗重新答；源会话没被改动。之后想回到原来的线，从侧栏点源会话即可。</>
            ) : (
              <>新会话<b>保留到这条回答为止</b>，从这里接着聊；源会话没被改动。之后想回到原来的线，从侧栏点源会话即可。</>
            )}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onBackToSource}>
            回到源会话
          </button>
          <button className="btn primary" onClick={onClose}>
            开始输入
          </button>
        </div>
      </div>
    </div>
  )
}

