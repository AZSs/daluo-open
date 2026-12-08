import { useState } from 'react'

import { Icon } from '../icons.tsx'
import type { AnswerBody, AskData } from '../api.ts'

/** 过期/失效的确认记录（409 后留在流里作追溯；不静默消失——用户定稿）。 */
export interface ExpiredAsk {
  readonly id: string
  readonly kind: 'permission' | 'question'
  readonly question: string
  readonly reason: string
  readonly atMs: number
}

const 风险名: Record<string, string> = { low: '低风险', medium: '中风险', high: '高风险', critical: '极高风险' }

/** 工具输入里最能说明「要批什么」的那一段（命令 / 路径 / 查询）。 */
function 目标(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  for (const key of ['command', 'path', 'file_path', 'pattern', 'url', 'query']) {
    const value = record[key]
    if (typeof value === 'string' && value !== '') return value
  }
  const text = JSON.stringify(input)
  return text === undefined ? '' : text
}

interface AnswerProps {
  readonly onAnswer: (body: AnswerBody) => Promise<void>
}

/** 审批卡：**贴输入卡旁边**（用户定稿），不内联进消息流——它挡住的是「这一轮还能不能继续」。 */
export function PermissionBar({ ask, count, onAnswer }: AnswerProps & { readonly ask: AskData; readonly count: number }) {
  const [modifyOpen, setModifyOpen] = useState(false)
  const [draft, setDraft] = useState(() => JSON.stringify(ask.input ?? {}, null, 2))
  const [parseError, setParseError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const risk = ask.riskLevel ?? 'medium'
  const danger = risk === 'high' || risk === 'critical'
  const target = 目标(ask.input)
  const options = ask.permissionOptions ?? []

  const 提交 = (body: Omit<AnswerBody, 'id'>): void => {
    setBusy(true)
    void onAnswer({ id: ask.id, ...body }).finally(() => {
      setBusy(false)
    })
  }

  const 改后批准 = (): void => {
    try {
      const parsed: unknown = JSON.parse(draft)
      setParseError(null)
      提交({ optionId: 'modify', modifiedInput: parsed })
    } catch {
      setParseError('改后的输入不是合法 JSON——没发出去')
    }
  }

  // 权限选项的展示顺序固定：拒绝 → 改写 → 允许一次（主操作在最右）。
  // 服务端返回的顺序可能按能力集排，不保证这条口径；这里只影响显示，提交仍按 optionId。
  const 选项序 = (id: string): number => (id === 'deny' ? 0 : id === 'modify' ? 1 : id === 'allow-once' ? 2 : 3)
  const 有序选项 = [...options].sort((a, b) => 选项序(a.optionId) - 选项序(b.optionId))
  const 来源 =
    ask.origin === undefined
      ? '主代理'
      : `来自 ${ask.origin.kind === 'subagent' ? '子代理' : ask.origin.kind === 'workflow-node' ? '工作流节点' : '团队成员'} ${ask.origin.agentType ?? ask.origin.agentId}`

  return (
    <div className={danger ? 'perm danger' : 'perm'}>
      <div className="t">
        <Icon name="alert" className="sm" />
        <span>需要你确认 · {ask.question}</span>
        <span className="badge">
          {风险名[risk] ?? risk}
          {ask.toolName === undefined ? '' : ` · ${ask.toolName}`}
        </span>
      </div>
      <div className="body">
        {target === '' ? null : <div className="cmd-box">{target}</div>}
        {danger ? <div className="flow-note">破坏性操作：执行后可能删改工作区内容，看清楚命令再点。</div> : null}
        {ask.expiresAt === undefined ? null : (
          <div className="flow-note">截止：{new Date(ask.expiresAt).toLocaleTimeString('zh-CN')}（超时按拒绝处理）</div>
        )}
        {count > 1 ? <div className="flow-note">还有 {count} 个等待确认</div> : null}
        {modifyOpen ? (
          <div className="perm-modify">
            <textarea value={draft} onChange={(event) => { setDraft(event.target.value) }} spellCheck={false} />
            {parseError === null ? null : <div className="err">{parseError}</div>}
            <div className="a">
              <button className="btn" onClick={() => { setModifyOpen(false) }}>取消</button>
              <button className="btn primary" disabled={busy} onClick={改后批准}>提交改后的输入</button>
            </div>
          </div>
        ) : null}
      </div>
      {modifyOpen ? null : (
        <div className="foot">
          <span>{来源}</span>
          <span className="grow" />
          {有序选项.length === 0 ? (
            <>
              <button className="btn" disabled={busy} onClick={() => { 提交({ allow: false }) }}>拒绝</button>
              {ask.allowModify === true ? (
                <button className="btn" disabled={busy} onClick={() => { setModifyOpen(true) }}>改后批准</button>
              ) : null}
              <button className="btn primary" disabled={busy} onClick={() => { 提交({ allow: true }) }}>允许执行</button>
            </>
          ) : (
            有序选项.map((option) => (
              <button
                key={option.optionId}
                className={option.optionId === 'deny' ? 'btn' : option.optionId === 'allow-once' ? 'btn primary' : 'btn'}
                title={option.description ?? option.label}
                disabled={busy}
                onClick={() => {
                  if (option.optionId === 'modify') {
                    setModifyOpen(true)
                    return
                  }
                  提交({ optionId: option.optionId })
                }}
              >
                {option.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

/** 结构化提问卡（可交互的那一份）：**钉在输入卡上方**，见 `PinnedQuestions` / 决策 95。 */
export function QuestionCard({ ask, onAnswer }: AnswerProps & { readonly ask: AskData }) {
  const [selected, setSelected] = useState<readonly string[]>([])
  const [free, setFree] = useState('')
  const [busy, setBusy] = useState(false)
  const multi = ask.multiSelect === true
  const options = ask.options ?? []

  const 提交 = (body: Omit<AnswerBody, 'id'>): void => {
    setBusy(true)
    void onAnswer({ id: ask.id, ...body }).finally(() => {
      setBusy(false)
    })
  }

  const toggle = (label: string): void => {
    if (!multi) {
      提交({ answer: label, selected: [label] })
      return
    }
    setSelected((current) => (current.includes(label) ? current.filter((item) => item !== label) : [...current, label]))
  }

  return (
    <div className="ask">
      <div className="t">
        <Icon name="info" className="sm" />
        <span>需要你回答 · {multi ? `多选${selected.length === 0 ? '' : `（${String(selected.length)} 项已选）`}` : '单选'}</span>
        {options.length === 0 ? null : <span className="badge">{options.length} 个选项</span>}
      </div>
      <div className="body">
        <div className="q">{ask.question}</div>
        {options.length === 0 ? null : (
          <div className="opts">
            {options.map((option) => {
              const sel = selected.includes(option.label)
              return (
                <button key={option.label} className={sel ? 'opt sel' : 'opt'} disabled={busy} onClick={() => { toggle(option.label) }}>
                  <span className={multi ? 'box' : 'box radio'}>{sel ? '✓' : ''}</span>
                  {option.label}
                  {option.description === undefined ? null : <span className="desc">{option.description}</span>}
                </button>
              )
            })}
          </div>
        )}
      </div>
      <div className="foot">
        <input
          className="free"
          value={free}
          placeholder="或者直接说你的想法…"
          onChange={(event) => { setFree(event.target.value) }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const text = free.trim()
            if (text !== '') 提交({ answer: text })
          }}
        />
        {multi ? (
          <button className="btn primary" disabled={busy || selected.length === 0} onClick={() => { 提交({ selected: [...selected] }) }}>
            提交这 {selected.length} 项
          </button>
        ) : (
          <span className="muted">Enter 提交</span>
        )}
      </div>
    </div>
  )
}

/**
 * 提问卡钉在输入卡上方（`spec/web-ui.md` 决策 95）。
 *
 * 原来提问卡只画在消息流末尾。截图现场：一轮跑了 161 秒，提问卡早被正文顶到几十屏之前，
 * 用户得往上翻着答、答完再翻回来——卡片和输入卡被长正文隔开。审批卡（`PermissionBar`）本来就是
 * 贴输入卡的，而提问同样**挡着这一轮**，位置没有理由不一样。
 *
 * 口径（对齐决策 91 计划条）：**可交互的卡只有一份**，就在这里；流里原位置留一行灰字占位
 * （`Thread` 的 `.ask-moved`）说明它搬去哪了——两份能点的卡各自维护选中态，只会互相打架。
 * 多条 pending 时先画第一条 + 「还有 N 条待你回答」，与 `PermissionBar` 的 `count` 同口径。
 * `key={ask.id}`：答完第一条后下一条顶上来时必须换实例，否则多选残留会串到新问题上。
 */
export function PinnedQuestions({ asks, onAnswer }: AnswerProps & { readonly asks: readonly AskData[] }) {
  const 当前 = asks[0]
  if (当前 === undefined) return null
  return (
    <div className="ask-pinned">
      <QuestionCard key={当前.id} ask={当前} onAnswer={onAnswer} />
      {asks.length > 1 ? <div className="ask-pinned-more">还有 {asks.length - 1} 条待你回答</div> : null}
    </div>
  )
}

/** 过期/失效卡：留在消息流里可追溯（409 之后显示原因与时间）。 */
export function ExpiredAskCard({ record }: { readonly record: ExpiredAsk }) {
  return (
    <div className="perm expired">
      <div className="t">
        <Icon name="clock" className="sm" />
        <span>已失效 · {record.reason}</span>
        <span className="badge">{new Date(record.atMs).toLocaleTimeString('zh-CN')}</span>
      </div>
      <div className="body">{record.kind === 'permission' ? '审批' : '提问'}：{record.question}</div>
    </div>
  )
}
