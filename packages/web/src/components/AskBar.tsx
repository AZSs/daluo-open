/**
 * 审批 / 提问条（`spec/ask-channel.md` / `spec/permission-response.md` 的呈现侧）。
 *
 * **历史重放里的 ask 不画按钮**：重放老会话时那些请求早已失效，弹一条注定 409 的审批条是误导——
 * 先问「此刻在不在跑」，不在跑就只说明。这一条与旧页面 `showAsk` 的判据同源。
 *
 * 页面**不解释**选项语义：`optionId` 原样回传；没有选项表才用 `{allow}` 兜底。
 */
import { useState, type ReactNode } from 'react'

import type { PendingAsk } from '../lib/types.ts'
import { store } from '../state/store.ts'

export function AskBar({ ask, running }: { ask: PendingAsk | null; running: boolean }): ReactNode {
  const [text, setText] = useState('')
  if (ask === null) return null

  if (!running) {
    return (
      <div id="ask" className="history" aria-label="历史提问（已失效）">
        <span className="q" id="ask-q">
          {ask.question}
        </span>
        <span className="fnote">历史里的这条请求已失效：发起它的进程早就不在了。</span>
      </div>
    )
  }

  const submitText = (): void => {
    const value = text.trim()
    if (value === '') return
    setText('')
    void store.answer({ id: ask.id, answer: value })
  }

  return (
    <div id="ask" aria-label="需要你拍板">
      {ask.origin !== undefined ? <span className="originbadge">{ask.origin}</span> : null}
      {ask.riskLevel !== undefined ? <span className="riskbadge">{ask.riskLevel}</span> : null}
      <span className="q" id="ask-q">
        {ask.question}
      </span>
      <span id="ask-opts">
        {ask.options.map((option) => (
          <button
            key={option.id}
            className="btn"
            title={option.description}
            onClick={() => void store.answer({ id: ask.id, optionId: option.id })}
          >
            {option.label ?? option.id}
          </button>
        ))}
      </span>
      {ask.options.length === 0 ? (
        <>
          <input
            id="ask-text"
            type="text"
            value={text}
            placeholder="回答它的问题（Enter 提交）"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                submitText()
              }
            }}
          />
          <button id="ask-send" className="btn" onClick={submitText} disabled={text.trim() === ''}>
            提交
          </button>
          <button id="ask-allow" className="btn" onClick={() => void store.answer({ id: ask.id, allow: true })}>
            允许
          </button>
          <button id="ask-deny" className="btn" onClick={() => void store.answer({ id: ask.id, allow: false })}>
            拒绝
          </button>
        </>
      ) : null}
    </div>
  )
}
