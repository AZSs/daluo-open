interface KeyHint {
  readonly keys: readonly string[]
  readonly label: string
}

const convHints: readonly KeyHint[] = [
  { keys: ['Enter'], label: '提交' },
  { keys: ['Shift', 'Enter'], label: '换行' },
  { keys: ['@'], label: '提文件' },
  { keys: ['!'], label: '跑本机命令' },
  { keys: ['/'], label: '技能' },
]

/** 底部键位提示（与 TUI 首屏同口径）。 */
export function KeyHints() {
  return (
    <span className="kbd-row" style={{ justifyContent: 'center' }}>
      {convHints.map((hint) => (
        <span key={hint.label}>
          {hint.keys.map((key, index) => (
            <span key={key}>
              {index > 0 ? '+' : ''}
              <kbd>{key}</kbd>
            </span>
          ))}{' '}
          {hint.label}
        </span>
      ))}
    </span>
  )
}
