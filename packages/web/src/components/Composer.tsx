/**
 * Composer（`spec/web-ui.md` 决策 8 / 9 / 26 的 P0 部分）：输入、发送、停止、运行中两档。
 *
 * 输入语义**直接复用纯函数** `core/ime.ts` 的 `enterAction`（输入法组合期不误发、Shift+Enter 换行、
 * 按住回车不连发）——旧页面那批判据就是对着这段跑的，React 版不另写一套 IME 判断。
 * 运行中发送走 `sendWhileBusy`：`steering` 引导当前轮，`queued` 进待发队列（服务端 /queue 投影）。
 *
 * class/id 沿用旧页面（`form#composer` / `textarea#prompt` / `#send`）：样式层是逐字搬的，
 * 对不上 id 就得重写样式——那不属于「换渲染层」。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { enterAction } from '../core/ime.ts'
import type { Prefs } from '../lib/types.ts'
import { store } from '../state/store.ts'

interface ComposerProps {
  prefs: Prefs
  running: boolean
  queueCount: number
  /** 有没有当前会话（空态时提示改成「新会话从这句话开始」）。 */
  hasSession: boolean
}

export function Composer({ prefs, running, queueCount, hasSession }: ComposerProps): ReactNode {
  const [value, setValue] = useState('')
  const textarea = useRef<HTMLTextAreaElement | null>(null)
  /** 输入法组合结束后的 10ms 窗口（Safari 的收尾 keydown 在 compositionend 之后）。 */
  const composingUntil = useRef(0)

  const submit = useCallback(async () => {
    const text = value.trim()
    if (text === '') return
    setValue('')
    const accepted = await store.send(text)
    if (!accepted) {
      // 发送失败：把字还回输入框（用户不必重打），错误条由 store 给
      setValue((current) => (current === '' ? text : current))
    }
    textarea.current?.focus()
  }, [value])

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const action = enterAction(event.nativeEvent, composingUntil.current, Date.now()) as
        | 'ime'
        | 'pass'
        | 'ignore'
        | 'send'
      if (action === 'send') {
        event.preventDefault()
        void submit()
        return
      }
      if (action === 'ignore') event.preventDefault()
    },
    [submit],
  )

  useEffect(() => {
    // 焦点只在挂载时给一次：换会话不抢焦点（用户可能正在侧栏点选）
    textarea.current?.focus()
  }, [])

  const queueing = running && prefs.sendWhileBusy === 'queued'
  const hint = queueing
    ? `运行中：Enter 投进待发队列${queueCount > 0 ? `（已排队 ${queueCount}）` : ''}`
    : running
      ? '运行中：Enter 引导当前这一轮'
      : hasSession
        ? 'Enter 发送 · Shift+Enter 换行'
        : '新会话从这句话开始 · Enter 发送'

  return (
    <form
      id="composer"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <textarea
        ref={textarea}
        id="prompt"
        rows={1}
        value={value}
        placeholder="问点什么，或让它去改代码（@ 引用工作区文件；Enter 发送，Shift+Enter 换行）"
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={onKeyDown}
        onCompositionEnd={() => {
          composingUntil.current = Date.now() + 10
        }}
      />
      <div className="crow">
        <div className="tools">
          {running ? (
            <button className="btn" id="stop" type="button" title="中断这一轮（待发队列不丢）" onClick={() => void store.stop()}>
              停止
            </button>
          ) : null}
        </div>
        <div className="trailing">
          <button
            className="primary"
            id="send"
            type="submit"
            aria-label={queueing ? '排队' : '发送'}
            disabled={value.trim() === ''}
          >
            <span className="plabel">{queueing ? '排队' : '发送'}</span>
          </button>
        </div>
      </div>
      <div className="chint">{hint}</div>
    </form>
  )
}
