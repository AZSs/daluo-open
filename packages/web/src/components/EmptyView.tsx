import { useState } from 'react'

import { suggestions } from '../data.ts'
import { Composer } from './Composer.tsx'
import { EnvBar } from './EnvBar.tsx'
import { KeyHints } from './KeyHints.tsx'
import { TopBar } from './TopBar.tsx'

interface EmptyViewProps {
  readonly onToggleTheme: () => void
  readonly onSend: (text: string) => void
}

/** 新建会话（空态）：层天字标 + 标题 + 输入卡 + 环境条 + 建议卡。 */
export function EmptyView({ onToggleTheme, onSend }: EmptyViewProps) {
  const [draft, setDraft] = useState('')

  const send = (): void => {
    const text = draft.trim()
    if (text === '') return
    onSend(text)
    setDraft('')
  }

  return (
    <div className="view" style={{ display: 'flex' }}>
      <TopBar title="新会话" running={false} onToggleTheme={onToggleTheme} />

      <div className="empty-body">
        <div className="empty-wrap">
          <div className="empty-inner">
            <div className="empty-hero">
              <pre className="empty-mark">
                {'      '}
                <span className="star">✦</span>
                {'\n  ╭───────╮\n  │ · '}
                <span className="star">◆</span>
                {' · │\n╭─┴───────┴─╮\n│ ·  '}
                <span className="star">✦</span>
                {'  · '}
                <span className="star">✦</span>
                {' │\n╰───────────╯'}
              </pre>
              <h1 className="empty-title">有什么可以帮你的？</h1>
              <p className="empty-sub">说一句话就开始</p>
            </div>

            <Composer value={draft} onChange={setDraft} contextLabel="ctx 0%" onSend={send} empty />

            <EnvBar rightText="事件流已连接" />

            <div className="suggestions">
              {suggestions.map((item) => (
                <button
                  className="sugg"
                  key={item.title}
                  onClick={() => {
                    setDraft(item.prompt)
                  }}
                >
                  <span className="ico">{item.icon}</span>
                  <span>
                    <span className="t">{item.title}</span>
                    <span className="d">{item.desc}</span>
                  </span>
                </button>
              ))}
            </div>

            <div className="empty-foot">
              <KeyHints />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
