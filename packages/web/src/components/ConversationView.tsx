import { useEffect, useRef, useState } from 'react'

import { ApprovalBar } from './ApprovalBar.tsx'
import { Composer } from './Composer.tsx'
import { Thread } from './Thread.tsx'
import { TopBar } from './TopBar.tsx'

interface ConversationViewProps {
  readonly title: string
  readonly extraUser: readonly string[]
  readonly onToggleTheme: () => void
  readonly onSend: (text: string) => void
}

/** 会话页：顶栏 + 会话流 + 输入卡（运行中显示状态行 / 排队 / 停止）+ 审批条。 */
export function ConversationView({ title, extraUser, onToggleTheme, onSend }: ConversationViewProps) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [queued, setQueued] = useState<readonly string[]>([])
  const [seconds, setSeconds] = useState(0)
  // 审批条是「需要当场确认」的入口：`?approval=1` 用于评审该状态（真实事件流接入后由 ask 事件驱动）。
  const [approval, setApproval] = useState<boolean>(() => new URLSearchParams(location.search).get('approval') === '1')
  const threadRef = useRef<HTMLDivElement>(null)
  const lastCount = useRef(extraUser.length)

  useEffect(() => {
    const el = threadRef.current
    if (el === null) return
    if (extraUser.length <= lastCount.current) return
    lastCount.current = extraUser.length
    el.scrollTop = el.scrollHeight
  }, [extraUser])

  useEffect(() => {
    if (!busy) return
    const id = setInterval(() => {
      setSeconds((value) => value + 1)
    }, 1000)
    return () => {
      clearInterval(id)
    }
  }, [busy])

  const submit = (): void => {
    const text = draft.trim()
    if (text === '') return
    onSend(text)
    setDraft('')
    setSeconds(0)
    setBusy(true)
  }

  const enqueue = (): void => {
    const text = draft.trim()
    if (text === '') return
    setQueued((current) => [...current, text])
    setDraft('')
  }

  return (
    <div className="view" style={{ display: 'flex' }}>
      <TopBar title={title} running showShare onToggleTheme={onToggleTheme} />

      <div className="thread" ref={threadRef}>
        <div className="thread-inner">
          <Thread extraUser={extraUser} />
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

        {busy ? (
          <div className="composer-status">
            <span className="g g-run">◌</span> 运行中 · {seconds}s · 正在读取文件
            <span style={{ marginLeft: 'auto' }}>
              {queued.length > 0 ? (
                <span className="queue">
                  <span className="g">≡</span> 排队 {queued.length} 条
                </span>
              ) : null}
            </span>
          </div>
        ) : null}

        {queued.length > 0 ? (
          <div className="chips" style={{ maxWidth: '812px', margin: '0 auto 6px', padding: '0 14px' }}>
            {queued.map((text, index) => (
              <span className="queue" key={`${text}-${String(index)}`}>
                <span className="g">≡</span>
                {text.length > 18 ? `${text.slice(0, 18)}…` : text}
                <button
                  className="x"
                  title="移出队列"
                  onClick={() => {
                    setQueued((current) => current.filter((_, i) => i !== index))
                  }}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <Composer
          value={draft}
          onChange={setDraft}
          contextLabel="ctx 12%"
          busy={busy}
          onSend={submit}
          onQueue={enqueue}
          onStop={() => {
            setBusy(false)
          }}
        />
      </div>
    </div>
  )
}
