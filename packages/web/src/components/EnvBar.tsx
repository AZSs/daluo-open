interface EnvBarProps {
  readonly rightText: string
  readonly align?: 'composer'
}

/** 输入卡下方的环境条：本地 / 工作目录 / 分支（原型口径：目录与分支在底部）。 */
export function EnvBar({ rightText, align }: EnvBarProps) {
  const style = align === 'composer' ? { maxWidth: '812px', margin: '10px auto 0', padding: '0 14px' } : undefined
  return (
    <div className="env-bar" style={style}>
      <button className="env-pill" title="选择工作环境">
        <span className="g">◻</span> 本地
        <span className="g chev">▾</span>
      </button>
      <button className="env-pill" title="选择工作目录">
        <span className="g">▤</span> daluo
        <span className="g chev">▾</span>
      </button>
      <button className="env-pill" title="切换分支">
        <span className="g">⑂</span> main
        <span className="g chev">▾</span>
      </button>
      <span className="env-right">
        <span className="g">·</span> {rightText}
      </span>
    </div>
  )
}
