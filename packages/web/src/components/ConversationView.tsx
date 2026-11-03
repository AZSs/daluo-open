import { useEffect, useRef, useState } from 'react'

import { Composer } from './Composer.tsx'
import { EnvBar } from './EnvBar.tsx'
import { KeyHints } from './KeyHints.tsx'
import { Thread } from './Thread.tsx'
import { TopBar } from './TopBar.tsx'

interface ConversationViewProps {
  readonly title: string
  readonly extraUser: readonly string[]
  readonly onToggleTheme: () => void
  readonly onSend: (text: string) => void
}

/** 会话页：顶栏 + 会话流 + 输入卡 + 环境条 + 键位提示。 */
export function ConversationView({ title, extraUser, onToggleTheme, onSend }: ConversationViewProps) {
  const [draft, setDraft] = useState('')
  const threadRef = useRef<HTMLDivElement>(null)
  const lastCount = useRef(extraUser.length)

  useEffect(() => {
    const el = threadRef.current
    if (el === null) return
    if (extraUser.length <= lastCount.current) return
    lastCount.current = extraUser.length
    el.scrollTop = el.scrollHeight
  }, [extraUser])

  return (
    <div className="view" style={{ display: 'flex' }}>
      <TopBar title={title} running showShare onToggleTheme={onToggleTheme} />

      <div className="thread" ref={threadRef}>
        <div className="thread-inner">
          <Thread extraUser={extraUser} />
        </div>
      </div>

      <div className="composer-wrap">
        <Composer
          value={draft}
          onChange={setDraft}
          contextLabel="ctx 12%"
          onSend={() => {
            const text = draft.trim()
            if (text === '') return
            onSend(text)
            setDraft('')
          }}
        />
        <EnvBar rightText="事件流已连接 · seq 1,284" align="composer" />
        <div className="composer-hint">
          <KeyHints />
        </div>
      </div>
    </div>
  )
}
