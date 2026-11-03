import { useEffect, useRef, useState } from 'react'

import { demoAttachments, mentionCandidates, modelOptions, slashCommands } from '../data.ts'

interface ComposerProps {
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onSend: () => void
  readonly contextLabel: string
  readonly empty?: boolean
  /** 运行中：发送键变 ■ 停止，Enter 改为入队。 */
  readonly busy?: boolean
  readonly onStop?: () => void
  readonly onQueue?: () => void
}

type Menu =
  | { readonly kind: 'mention'; readonly query: string }
  | { readonly kind: 'slash'; readonly query: string }

/** 输入卡：多行自适应 + 附件/引用 chips + `@`/`/` 菜单 + 模型选择 + 发送/停止。 */
export function Composer({ value, onChange, onSend, contextLabel, empty = false, busy = false, onStop, onQueue }: ComposerProps) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [attachments, setAttachments] = useState<readonly string[]>([])
  const [refs, setRefs] = useState<readonly string[]>([])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [menuIndex, setMenuIndex] = useState(0)
  const [model, setModel] = useState('deepseek-v4')
  const [modelMenu, setModelMenu] = useState(false)

  const focus = (): void => {
    textarea.current?.focus()
  }

  useEffect(() => {
    const el = textarea.current
    if (el === null) return
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(el.scrollHeight, 220))}px`
  }, [value])

  const mentionList = menu?.kind === 'mention' ? mentionCandidates.filter((item) => item.name.includes(menu.query)) : []
  const slashList = menu?.kind === 'slash' ? slashCommands.filter((item) => item.name.includes(menu.query)) : []
  const canSend = value.trim() !== '' || refs.length > 0

  const insertMention = (name: string): void => {
    setRefs((current) => (current.includes(name) ? current : [...current, name]))
    onChange(value.replace(/@([^\s@]*)$/, ''))
    setMenu(null)
    focus()
  }

  const insertSlash = (name: string): void => {
    onChange(`${name} `)
    setMenu(null)
    focus()
  }

  const handleChange = (next: string): void => {
    onChange(next)
    if (busy) {
      setMenu(null)
      return
    }
    const mention = /@([^\s@]*)$/.exec(next)
    if (mention !== null) {
      setMenu({ kind: 'mention', query: mention[1] ?? '' })
      setMenuIndex(0)
      return
    }
    if (next.startsWith('/') && !next.includes(' ')) {
      setMenu({ kind: 'slash', query: next.slice(1) })
      setMenuIndex(0)
      return
    }
    setMenu(null)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (menu !== null) {
      const list = menu.kind === 'mention' ? mentionList : slashList
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setMenuIndex((index) => (list.length === 0 ? 0 : (index + 1) % list.length))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setMenuIndex((index) => (list.length === 0 ? 0 : (index - 1 + list.length) % list.length))
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenu(null)
        return
      }
      if (event.key === 'Enter' || (event.key === 'Tab' && menu.kind === 'slash')) {
        if (list.length === 0) return
        event.preventDefault()
        const picked = list[menuIndex] ?? list[0]
        if (picked === undefined) return
        if (menu.kind === 'mention') insertMention(picked.name)
        else insertSlash(picked.name)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (busy) {
        if (value.trim() !== '') onQueue?.()
        return
      }
      if (canSend) onSend()
    }
  }

  return (
    <div className={empty ? 'composer empty-composer' : 'composer'}>
      {refs.length > 0 || attachments.length > 0 ? (
        <div className="chips">
          {refs.map((name) => (
            <span className="att" key={`ref-${name}`}>
              <span className="g">@</span>
              {name}
              <button
                className="x"
                title="移除引用"
                onClick={() => {
                  setRefs((current) => current.filter((item) => item !== name))
                }}
              >
                ✕
              </button>
            </span>
          ))}
          {attachments.map((name) => (
            <span className="att" key={`att-${name}`}>
              <span className="g">▤</span>
              {name}
              <button
                className="x"
                title="移除附件"
                onClick={() => {
                  setAttachments((current) => current.filter((item) => item !== name))
                }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {menu?.kind === 'mention' ? (
        <div className="menu">
          <div className="menu-head">
            <span>引用文件 · 工作区 daluo</span>
            <span style={{ marginLeft: 'auto' }}>↑↓ 选择 · Enter 插入 · Esc 关闭</span>
          </div>
          {mentionList.map((candidate, index) => (
            <button
              className={index === menuIndex ? 'menu-item sel' : 'menu-item'}
              key={candidate.name}
              onMouseDown={(event) => {
                event.preventDefault()
                insertMention(candidate.name)
              }}
            >
              <span className="g">{candidate.icon}</span>
              {candidate.name}
              <span className="key">{candidate.tag}</span>
            </button>
          ))}
          {mentionList.length === 0 ? <div className="menu-item">没有匹配的文件</div> : null}
        </div>
      ) : null}

      {menu?.kind === 'slash' ? (
        <div className="menu">
          <div className="menu-head">
            <span>技能与指令</span>
            <span style={{ marginLeft: 'auto' }}>Tab 补全 · Enter 执行 · Esc 关闭</span>
          </div>
          {slashList.map((command, index) => (
            <button
              className={index === menuIndex ? 'menu-item sel' : 'menu-item'}
              key={command.name}
              onMouseDown={(event) => {
                event.preventDefault()
                insertSlash(command.name)
              }}
            >
              <span className="g">›</span>
              {command.name} {command.desc}
              <span className="key">{command.scope}</span>
            </button>
          ))}
          {slashList.length === 0 ? <div className="menu-item">没有匹配的指令</div> : null}
        </div>
      ) : null}

      <textarea
        ref={textarea}
        rows={1}
        value={value}
        placeholder="说一句话就开始（Enter 提交，Shift+Enter 换行）"
        onChange={(event) => {
          handleChange(event.target.value)
        }}
        onKeyDown={handleKeyDown}
      />

      <div className="composer-bar">
        <button
          className="tool-btn key"
          title="添加附件"
          onClick={() => {
            const next = demoAttachments.find((name) => !attachments.includes(name))
            if (next !== undefined) setAttachments((current) => [...current, next])
          }}
        >
          +
        </button>
        <button
          className="tool-btn key"
          title="引用文件 @"
          onClick={() => {
            setMenu({ kind: 'mention', query: '' })
            setMenuIndex(0)
            focus()
          }}
        >
          @
        </button>
        <button
          className="tool-btn key"
          title="跑本机命令 !"
          onClick={() => {
            onChange(`${value}!`)
            focus()
          }}
        >
          !
        </button>
        <button
          className="tool-btn key"
          title="技能与指令 /"
          onClick={() => {
            onChange('/')
            setMenu({ kind: 'slash', query: '' })
            setMenuIndex(0)
            focus()
          }}
        >
          /
        </button>
        <span className="grow" />
        <button className="tool-btn g" title="上下文用量">
          {contextLabel}
        </button>
        <span style={{ position: 'relative' }}>
          <button
            className="model-chip"
            title="选择模型"
            onClick={() => {
              setModelMenu((open) => !open)
            }}
          >
            <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--green)', display: 'inline-block' }} />
            {model}
            <span className="g g-dim" style={{ fontSize: '10px' }}>
              ▾
            </span>
          </button>
          {modelMenu ? (
            <div className="menu" style={{ position: 'absolute', bottom: '36px', right: 0, width: '280px', marginBottom: 0 }}>
              <div className="menu-head">选择模型</div>
              {modelOptions.map((option) => (
                <button
                  className={option.id === model ? 'menu-item sel' : 'menu-item'}
                  key={option.id}
                  onClick={() => {
                    setModel(option.label)
                    setModelMenu(false)
                  }}
                >
                  <span className="g">{option.id === model ? '●' : '○'}</span>
                  {option.label}
                  <span className="key">{option.note}</span>
                </button>
              ))}
            </div>
          ) : null}
        </span>
        {busy ? (
          <button className="stop" title="停止" aria-label="停止" onClick={() => onStop?.()}>
            ■
          </button>
        ) : (
          <button className="send" title="发送" aria-label="发送" disabled={!canSend} onClick={onSend}>
            <span className="g" style={{ fontSize: '16px' }}>
              ↵
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
