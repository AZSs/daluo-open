/**
 * 审批 / 提问条（`spec/ask-channel.md` / `spec/permission-response.md` 的呈现侧）。
 *
 * **两档共用同一条 bar**（旧页 `showAsk` / `showAskQuestion` 同源）：
 * - 权限档：按钮**由请求方给的 `permissionOptions`** 渲染，`optionId` 原样回传；没有选项表
 *   （旧会话）才回落到「允许 / 拒绝」两枚固定按钮。
 * - 提问档：候选按钮一项一答（`answer`+`selected` 都是 label）；多选要勾选后提交；
 *   自由回答走输入框。语义与 TUI 的 prompt 完全一致（`packages/cli/src/tui/prompt.ts`）。
 *
 * **可见性契约**（2026-11-03 修）：`page.css` 的 `#ask` 缺省 `display:none`、`.on` 才 `flex`
 * ——渲染必须带 `on` 类，否则整条永远不可见（而旧的结构断言照样绿）。判据在
 * `packages/web/test/render.test.ts`（同时检查样式表与渲染输出）。
 *
 * **历史重放里的 ask 不给按钮**：重放老会话时那些请求早已失效，弹一条注定 409 的审批条是误导
 * ——先问「此刻在不在跑」，不在跑就只说明（`.stale`）。
 */
import { useState, type ReactNode } from 'react'

import type { PendingAsk } from '../lib/types.ts'
import { store } from '../state/store.ts'

/** 来源徽章的文案（闭集与 `ask/requested.origin.kind` 同源，不猜）。 */
const 来源名 = { subagent: '子代理', 'workflow-node': '工作流节点', teammate: '团队成员' } as const

/** 风险档文案（`spec/permission-response.md` 演进 S-03）。 */
const 风险名 = { low: '低', medium: '中', high: '高', critical: '严重' } as const

export function AskBar({ ask, running }: { ask: PendingAsk | null; running: boolean }): ReactNode {
  // 三种输入态共用一份 state（同一条 bar、同一个输入框）：①提问自由回答 ②改后批准 ③不用的置空。
  const [text, setText] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [modify, setModify] = useState(false)
  if (ask === null) return null

  const 提交 = (payload: Record<string, unknown>): void => {
    void store.answer({ id: ask.id, ...payload })
  }

  if (!running) {
    return (
      <div id="ask" className="on stale" aria-label="历史提问（已失效）">
        <span className="q" id="ask-q">
          （历史里的这条请求已失效）{ask.question}
        </span>
        <span className="fnote">发起它的进程早就不在了；这里只作记录，不再能作答。</span>
      </div>
    )
  }

  const 追问 = ask.kind === 'question'
  const mode = 追问 ? 'question' : modify ? 'modify' : undefined
  const 有权限选项 = ask.kind === 'permission' && ask.permissionOptions.length > 0

  const 来源文案 =
    ask.origin === undefined
      ? undefined
      : `${来源名[ask.origin.kind]} ${ask.origin.agentId}${ask.origin.description === undefined ? '' : `：${ask.origin.description}`}`

  /** 提问档：单选项一次点击即答（label 原样回传成 answer/selected）。 */
  const 答选项 = (label: string): void => {
    提交({ answer: label, selected: [label] })
  }

  const 勾选 = (label: string): void => {
    setChecked((prev) => (prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label]))
  }

  const 交文本 = (): void => {
    const value = text.trim()
    if (mode === 'modify') {
      // 「改写后的输入」是**一整份**（core 的 resolvePermissionAnswer 就这么收）：复制原输入，
      // 只换 command —— timeoutMs/cwd 这些模型填过的项要保留。
      const 原 = typeof ask.input === 'object' && ask.input !== null ? (ask.input as Record<string, unknown>) : {}
      if (value === '') return
      提交({ optionId: 'modify', modifiedInput: { ...原, command: value } })
      return
    }
    if (追问) {
      if (ask.multiSelect) {
        // 多选：勾选是主答案，文字是补充（TUI 同款语义；空补充照发）。
        提交({ answer: value, selected: checked })
        return
      }
      if (value === '') return
      提交({ answer: value })
      return
    }
    // 权限档没有选项表时的兜底输入（旧页同款：{allow} 才是语义，文本不参与）。
    if (value === '') return
    提交({ answer: value })
  }

  const 选项按 = (optionId: string): void => {
    if (optionId === 'modify') {
      const 命令 =
        typeof ask.input === 'object' && ask.input !== null ? (ask.input as Record<string, unknown>).command : undefined
      setModify(true)
      setText(typeof 命令 === 'string' ? 命令 : '')
      return
    }
    提交({ optionId })
  }

  return (
    <div
      id="ask"
      className="on"
      aria-label="需要你拍板"
      {...(mode !== undefined ? { 'data-mode': mode } : {})}
      {...(ask.riskLevel !== undefined ? { 'data-risk': ask.riskLevel } : {})}
      {...(有权限选项 ? { 'data-opts': '1' } : {})}
    >
      {来源文案 !== undefined ? (
        <span className="originbadge" data-origin={ask.origin?.kind}>
          {来源文案}
        </span>
      ) : null}
      {ask.riskLevel !== undefined ? <span className="riskbadge">风险·{风险名[ask.riskLevel]}</span> : null}
      <span className="q" id="ask-q">
        {mode === 'modify'
          ? '改后批准：改完再提交（会重新过一遍权限判定）'
          : 追问
            ? ask.question
            : `需要你拍板：${ask.question}`}
      </span>

      {追问 ? (
        <>
          {ask.options.length > 0 ? (
            <span id="ask-opts">
              {ask.options.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  title={option.description}
                  aria-pressed={ask.multiSelect ? checked.includes(option.label) : undefined}
                  onClick={() => (ask.multiSelect ? 勾选(option.label) : 答选项(option.label))}
                >
                  {option.label}
                </button>
              ))}
            </span>
          ) : null}
          {ask.options.length === 0 || ask.multiSelect ? (
            <input
              id="ask-text"
              type="text"
              value={text}
              placeholder={ask.multiSelect ? '补充说明（可空，Enter 提交）' : '回答它的问题（Enter 提交）'}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  交文本()
                }
              }}
            />
          ) : null}
          {ask.multiSelect || ask.options.length === 0 ? (
            <button
              id="ask-send"
              type="button"
              onClick={交文本}
              disabled={ask.multiSelect ? checked.length === 0 : text.trim() === ''}
            >
              提交
            </button>
          ) : null}
        </>
      ) : (
        <>
          {有权限选项 ? (
            <span id="ask-opts">
              {ask.permissionOptions.map((option) => (
                <button
                  key={option.optionId}
                  type="button"
                  title={option.description}
                  onClick={() => 选项按(option.optionId)}
                >
                  {option.label}
                </button>
              ))}
            </span>
          ) : (
            <>
              <button id="ask-allow" type="button" onClick={() => 提交({ allow: true })}>
                允许
              </button>
              <button id="ask-deny" type="button" onClick={() => 提交({ allow: false })}>
                拒绝
              </button>
            </>
          )}
          {mode === 'modify' ? (
            <>
              <input
                id="ask-text"
                type="text"
                value={text}
                placeholder="改写后的命令（Enter 提交）"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    交文本()
                  }
                }}
              />
              <button id="ask-send" type="button" onClick={交文本} disabled={text.trim() === ''}>
                提交
              </button>
            </>
          ) : null}
        </>
      )}
    </div>
  )
}
