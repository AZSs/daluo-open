import { useState } from 'react'

import { archiveSession } from '../api.ts'
import { sendPrompt } from '../chatSendApi.ts'
import { 追加助手, 追加用户, 旁路标题, type SideMessage } from '../sideChat.ts'

/**
 * 旁路对话面板（SideChat，P1-73）：独立于主会话的小对话，**不写主会话日志**。
 *
 * 首次发送时让服务端建一条新会话（`POST /chat` 不带 logFile），拿到 logFile 后**立即归档**——
 * 它不出现在侧栏主列表里；后续发送续写同一条旁路日志。回复在面板里显示（不订阅流式，等一轮结束）。
 */
export function SideChat({ open, mainTitle, onClose }: {
  readonly open: boolean
  readonly mainTitle: string | undefined
  readonly onClose: () => void
}) {
  const [消息s, set消息s] = useState<readonly SideMessage[]>([])
  const [logFile, setLogFile] = useState<string | undefined>(undefined)
  const [草稿, set草稿] = useState('')
  const [忙, set忙] = useState(false)
  const [错误, set错误] = useState<string | null>(null)

  const 发送 = async (): Promise<void> => {
    const 文 = 草稿.trim()
    if (文 === '' || 忙) return
    set草稿('')
    set错误(null)
    set消息s((list) => 追加用户(list, 文))
    set忙(true)
    try {
      const result = await sendPrompt(文, logFile)
      if (logFile === undefined) {
        setLogFile(result.logFile)
        // 旁路会话不进主列表：建完立刻归档（日志仍在，续聊照常）。
        void archiveSession(result.logFile, true).catch(() => undefined)
      }
      set消息s((list) => 追加助手(list, result.reply))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      set错误(message)
      set消息s((list) => 追加助手(list, `发送失败：${message}`))
    } finally {
      set忙(false)
    }
  }

  if (!open) return null
  return (
    <aside className="sidechat" aria-label="旁路对话">
      <div className="sidechat-head">
        <b>{旁路标题(mainTitle)}</b>
        <span className="sidechat-sub">独立小对话 · 不写主会话日志</span>
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="关闭旁路对话" aria-label="关闭旁路对话" onClick={onClose}>✕</button>
      </div>
      <div className="sidechat-list">
        {消息s.length === 0 ? <div className="sidechat-empty">问点不打断主会话的问题（例如「刚才那个报错原文是什么」）。</div> : null}
        {消息s.map((m, i) => (
          <div key={`${String(i)}-${String(m.at)}`} className={m.role === 'user' ? 'sidechat-msg user' : 'sidechat-msg ai'}>
            <div className="sidechat-role">{m.role === 'user' ? '你' : '大罗'}</div>
            <div className="sidechat-text">{m.text}</div>
          </div>
        ))}
        {忙 ? <div className="sidechat-empty">思考中…</div> : null}
      </div>
      {错误 === null ? null : <div className="sidechat-error">{错误}</div>}
      <div className="sidechat-form">
        <textarea
          value={草稿}
          rows={2}
          placeholder="问一句（Enter 发送，Shift+Enter 换行）"
          onChange={(event) => { set草稿(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void 发送()
            }
          }}
        />
        <button className="btn" disabled={忙 || 草稿.trim() === ''} onClick={() => { void 发送() }}>发送</button>
      </div>
    </aside>
  )
}
