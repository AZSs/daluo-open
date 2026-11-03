interface ApprovalBarProps {
  readonly onAnswer: (answer: 'deny' | 'skip' | 'allow') => void
}

/** 需要当场确认的审批条：贴在输入卡上方，不被消息流带走（模块 2 图 06）。 */
export function ApprovalBar({ onAnswer }: ApprovalBarProps) {
  return (
    <div className="perm">
      <div className="t">
        <span className="g">!</span>需要你确认 · 写操作
        <span style={{ marginLeft: 'auto', color: 'var(--text-3)', fontWeight: 400 }}>来自 npm run build</span>
      </div>
      <div style={{ marginTop: '6px', color: 'var(--text-2)', fontSize: '12.5px' }}>
        准备删除 <code>.scratch/web-prototype/out</code> 并重建产物
      </div>
      <div className="a">
        <button className="btn" onClick={() => { onAnswer('deny') }}>
          拒绝
        </button>
        <button className="btn danger" onClick={() => { onAnswer('skip') }}>
          本次跳过
        </button>
        <button className="btn primary" onClick={() => { onAnswer('allow') }}>
          允许执行
        </button>
      </div>
    </div>
  )
}
