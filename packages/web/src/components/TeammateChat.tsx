import { useCallback, useEffect, useRef, useState } from 'react'

import {
  fetchTeamMember,
  sendTeamMessage,
  wakeTeamMember,
  type TeamMemberChatData,
} from '../teamChatApi.ts'
import { Thread } from './Thread.tsx'
import { 发送策略 } from '../teammateChat.ts'

interface TeammateChatProps {
  readonly session: string
  readonly name: string
  readonly onClose: () => void
}

const 状态词 = (status: TeamMemberChatData['member']['status']): string =>
  status === 'running' ? '运行中' : status === 'idle' ? '空闲' : status === 'failed' ? '失败' : status === 'provisioning' ? '启动中' : '已释放'

/**
 * 子智能体对话抽屉（模块 19；`GET /team/member` + `POST /team/message` + `POST /team/wake`）。
 *
 * - 子会话 **只读**：用与主会话同一个 `Thread` 渲染 child thread，不在子会话里放输入卡；
 * - 发消息：成员运行中 → `send_message` 入队（回执「已入队」，不写「已发送」）；
 *   成员空闲且父会话有 TeamService → `wake_member`；父会话空闲（服务端 409）→ 如实降级为投递；
 * - 状态/消息从服务端重取（不维护影子状态），每 3s 静默刷新一次（成员可能被别处唤醒）。
 */
export function TeammateChat({ session, name, onClose }: TeammateChatProps) {
  const [data, setData] = useState<TeamMemberChatData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const alive = useRef(true)

  const load = useCallback(async (silent = false): Promise<void> => {
    if (!silent) setError(null)
    try {
      const next = await fetchTeamMember(session, name)
      if (alive.current) setData(next)
    } catch (cause) {
      if (!silent) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [session, name])

  useEffect(() => {
    alive.current = true
    void load()
    const id = window.setInterval(() => { void load(true) }, 3000)
    return () => {
      alive.current = false
      window.clearInterval(id)
    }
  }, [load])

  const 提示 = (text: string): void => {
    setToast(text)
    window.setTimeout(() => { setToast(null) }, 2600)
  }

  const 发送 = async (): Promise<void> => {
    const content = draft.trim()
    if (content === '' || data === null || sending) return
    if (data.member.status === 'released' || data.member.status === 'failed') return
    setSending(true)
    setError(null)
    try {
      if (方式 === 'wake') {
        try {
          await wakeTeamMember(session, name, content)
          setDraft('')
          提示('已唤醒：未读已并入 prompt')
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause)
          // 服务端如实说「父会话没在跑」⇒ 降级为投递（不假装唤醒了）。
          if (message.includes('父会话没在跑')) {
            await sendTeamMessage(session, name, content)
            setDraft('')
            提示('父会话空闲：已入队，等下次唤醒读取（未送达）')
          } else {
            throw cause
          }
        }
      } else {
        await sendTeamMessage(session, name, content)
        setDraft('')
        提示('已入队：等它读取（未送达）')
      }
      await load(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSending(false)
    }
  }

  const member = data?.member
  const 方式 = member === undefined ? 'disabled' : 发送策略(member.status, data?.canWake === true)
  const disabled = 方式 === 'disabled' || sending

  return (
    <div className="tm-mask" onMouseDown={onClose}>
      <aside className="tm-drawer" role="dialog" aria-label="子智能体会话" onMouseDown={(event) => { event.stopPropagation() }}>
        <div className="tm-head">
          <div className="tm-avatar">◆</div>
          <div className="tm-title">
            <div className="tm-name-line">
              <span className="tm-kind">{member?.kind === 'seat' ? 'seat' : 'temp'}</span>
              <span className="tm-name">{name}</span>
              {member === undefined ? null : <span className={`tm-status ${member.status}`}>{状态词(member.status)}</span>}
            </div>
            <div className="tm-sub">{member?.description ?? ''}</div>
          </div>
          <button className="tm-close" type="button" title="关闭" onClick={onClose}>✕</button>
        </div>

        {error === null ? null : (
          <div className="tm-banner err"><span>✕</span><span>{error}</span></div>
        )}

        {data === null ? (
          <div className="tm-empty">读取成员…</div>
        ) : (
          <>
            <div className="tm-info">
              <span>子会话：<b>{data.child.readable ? '只读' : '读不到'}</b></span>
              <span>未读：<b>{String(data.member.unread)}</b></span>
              <span>待投递：<b>{String(data.messages.filter((m) => !m.delivered).length)}</b></span>
              <span className="tm-info-id">{data.member.id}</span>
            </div>

            {data.messages.length === 0 ? null : (
              <div className="tm-pending">
                <div className="tm-pending-head">我发给它的消息</div>
                {data.messages.map((message) => (
                  <div className="tm-pmsg" key={message.id}>
                    <div className="tm-pmsg-text">{message.content}</div>
                    <div className="tm-pmsg-meta">
                      <span>{message.id}</span>
                      <span className={message.delivered ? 'delivered' : 'queued'}>{message.delivered ? '已送达' : '待投递'}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="tm-thread">
              {data.child.readable && data.child.thread !== undefined ? (
                <Thread
                  view={data.child.thread}
                  loading={false}
                  error={null}
                  liveText=""
                  liveDropped={0}
                  visible={data.child.thread.total}
                  onLoadEarlier={() => undefined}
                  onRetry={() => undefined}
                  onBack={onClose}
                  questions={[]}
                  expired={[]}
                  onAnswer={async () => undefined}
                  busy={false}
                />
              ) : (
                <div className="tm-empty">
                  <div className="tm-empty-mark">◌</div>
                  <div>读不到 {name} 的子会话</div>
                  <div className="tm-empty-sub">
                    临时成员会话落在系统临时目录（<code>/tmp/daluo-peers/…</code>），清理或释放后可能已不在。
                    {data.member.status === 'released' ? ' 成员已释放：不可发消息、不可唤醒。' : ''}
                  </div>
                </div>
              )}
            </div>

            <div className="tm-composer-wrap">
              <div className="tm-composer">
                <textarea
                  className="tm-input"
                  rows={2}
                  placeholder={data.member.status === 'released' ? '成员已释放，不能发消息' : '给成员发消息（Enter 提交）'}
                  value={draft}
                  disabled={disabled}
                  onChange={(event) => { setDraft(event.target.value) }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      void 发送()
                    }
                  }}
                />
                <button className="tm-send" type="button" disabled={disabled || draft.trim() === ''} onClick={() => { void 发送() }}>
                  {sending ? '…' : '发送'}
                </button>
              </div>
              <div className="tm-note">
                {方式 === 'wake'
                  ? '成员空闲：发送将唤醒它（wake_member），并把未读一并送达。'
                  : data.member.status === 'running'
                    ? '成员运行中：发送会入队，等它这一轮结束读取（不做 live 打断）。'
                    : '父会话空闲：发送只入队（等下次唤醒读取）；唤醒需要父会话进程内的 TeamService。'}
              </div>
            </div>
          </>
        )}
        {toast === null ? null : <div className="tm-toast"><span>✓</span>{toast}</div>}
      </aside>
    </div>
  )
}
