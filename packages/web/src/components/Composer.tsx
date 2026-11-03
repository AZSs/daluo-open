import { useEffect, useRef } from 'react'

interface ComposerProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onSend: () => void
  readonly contextLabel: string
  readonly empty?: boolean
}

/** 输入卡：大圆角浮起卡 + TUI 键位（+ @ ! /）+ ctx 读数 + 模型胶囊 + ↵ 发送。 */
export function Composer({ value, onChange, onSend, contextLabel, empty = false }: ComposerProps) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = ref.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [value])

  return (
    <div className={empty ? 'composer empty-composer' : 'composer'}>
      <textarea
        ref={ref}
        rows={1}
        value={value}
        placeholder="说一句话就开始（Enter 提交，Shift+Enter 换行）"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            onSend()
          }
        }}
      />
      <div className="composer-bar">
        <button className="tool-btn key" title="添加附件">
          +
        </button>
        <button className="tool-btn key" title="引用文件 @">
          @
        </button>
        <button className="tool-btn key" title="跑本机命令 !">
          !
        </button>
        <button className="tool-btn key" title="技能与指令 /">
          /
        </button>
        <span className="grow" />
        <button className="tool-btn g" title="上下文用量">
          {contextLabel}
        </button>
        <button className="model-chip" title="选择模型">
          <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--green)', display: 'inline-block' }} />
          deepseek-v4
          <span className="g g-dim" style={{ fontSize: '10px' }}>
            ▾
          </span>
        </button>
        <button className="send" title="发送" aria-label="发送" onClick={onSend}>
          <span className="g" style={{ fontSize: '16px' }}>
            ↵
          </span>
        </button>
      </div>
    </div>
  )
}
