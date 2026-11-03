import { useEffect, useRef, useState } from 'react'

import type { ThreadState } from '../useThread.ts'
import { ApprovalBar } from './ApprovalBar.tsx'
import { Composer } from './Composer.tsx'
import { Thread } from './Thread.tsx'
import { TopBar } from './TopBar.tsx'

interface ConversationViewProps {
  readonly title: string
  readonly thread: ThreadState
  readonly onToggleTheme: () => void
  readonly onSend: (text: string) => Promise<void>
  readonly onStop: () => void
  readonly onBack: () => void
}

/** 历史分页的步长：一次多露 12 个回合（原型 02 的「载入更早的 40 条」按条数展示，这里按回合）。 */
const 页大小 = 12

/** 会话页：顶栏 + 真会话流（`/thread` 投影 + `/events` 跟随）+ 输入卡 + 断线/失败/载入态。 */
export function ConversationView({ title, thread, onToggleTheme, onSend, onStop, onBack }: ConversationViewProps) {
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [visible, setVisible] = useState(页大小)
  // 审批条是「需要当场确认」的评审入口：`?approval=1` 看该状态（真实 ask 事件接入在后续模块）。
  const [approval, setApproval] = useState<boolean>(() => new URLSearchParams(location.search).get('approval') === '1')
  const threadRef = useRef<HTMLDivElement>(null)
  const lastTurns = useRef(0)

  useEffect(() => {
    const el = threadRef.current
    if (el === null) return
    const count = thread.view?.turns.length ?? 0
    if (count <= lastTurns.current && thread.liveText === '') return
    lastTurns.current = count
    el.scrollTop = el.scrollHeight
  }, [thread.view, thread.liveText])

  useEffect(() => {
    if (!sending) return
    const id = setInterval(() => {
      setSeconds((value) => value + 1)
    }, 1000)
    return () => {
      clearInterval(id)
    }
  }, [sending])

  const submit = (): void => {
    const text = draft.trim()
    if (text === '') return
    setDraft('')
    setSeconds(0)
    setSending(true)
    void onSend(text).finally(() => {
      setSending(false)
    })
  }

  const 重连 = (): void => {
    void thread.reload()
  }

  return (
    <div className="view" style={{ display: 'flex' }}>
      <TopBar title={title} running={sending} showShare onToggleTheme={onToggleTheme} />

      <div className="thread" ref={threadRef}>
        {thread.stream === 'closed' && thread.view !== null ? (
          <div className="conn-banner">
            <span className="warn">⚠</span>
            <span>与事件流的连接断开，自动重连中…</span>
            <button className="btn" onClick={重连}>立即重连</button>
          </div>
        ) : null}
        <div className="thread-inner">
          <Thread
            view={thread.view}
            loading={thread.loading}
            error={thread.error}
            liveText={thread.liveText}
            visible={visible}
            onLoadEarlier={() => { setVisible((value) => value + 页大小) }}
            onRetry={() => { void thread.reload() }}
            onBack={onBack}
          />
        </div>
      </div>

      <div className="composer-wrap">
        {approval ? (
          <ApprovalBar
            onAnswer={() => {
              setApproval(false)
            }}
          />
        ) : null}

        {sending ? (
          <div className="composer-status">
            <span className="g g-run">◌</span> 运行中 · {seconds}s
            <span style={{ marginLeft: 'auto' }}>
              {(thread.view?.inbox.pending.length ?? 0) === 0 ? null : `排队 ${String(thread.view?.inbox.pending.length)} 条`}
            </span>
          </div>
        ) : null}

        <Composer
          value={draft}
          onChange={setDraft}
          contextLabel="ctx —"
          busy={sending}
          onSend={submit}
          onStop={() => {
            setSending(false)
            onStop()
          }}
        />
      </div>
    </div>
  )
}
