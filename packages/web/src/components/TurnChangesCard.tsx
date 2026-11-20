import { useState } from 'react'

import { undoTurnChanges, type TurnChangeTurnData } from '../api.ts'
import { 已撤销标题, 撤销确认文案, 改动标题, 文件增删文本, 状态字样, 被拒文案, 增删分段, 增删文本 } from '../turnChangesText.ts'

interface 卡Props {
  readonly data: TurnChangeTurnData
  readonly session: string
  /** 点「查看变更」→ 右栏「Diff」页签（真 git diff，和这里的数字同一份事实）。 */
  readonly onViewChanges?: () => void
  /** 撤销成功后让父组件重取（卡改态，工作区已回退）。 */
  readonly onUndone: () => void
}

function 拆路径(path: string): { 名: string; 目录: string } {
  const 斜杠 = path.lastIndexOf('/')
  return 斜杠 < 0 ? { 名: path, 目录: '' } : { 名: path.slice(斜杠 + 1), 目录: path.slice(0, 斜杠 + 1) }
}

/**
 * 回合末尾的文件改动卡（Codex 式；`spec/web-turn-changes.md`）。
 *
 * 只在**回合收尾**渲染（调用方判 `回合收尾`），默认展开（用户 2026-11-04 定稿）；
 * 数字来自服务端真快照 diff（`GET /turn-changes`），本组件**不重算**也不补数。
 * 「撤销」只允许最后一轮：服务端会再校验一次（不是最后一轮 / 会话还在跑 ⇒ 409），
 * 这里只在 `data.undoable` 时给按钮，失败原因原样贴着卡报。
 */
export function TurnChangesCard({ data, session, onViewChanges, onUndone }: 卡Props) {
  // 用户定稿「默认展开」：进页面就能看到逐文件，不必再点一下
  const [展开, set展开] = useState(true)
  const [确认中, set确认中] = useState(false)
  const [撤销中, set撤销中] = useState(false)
  const [已撤销, set已撤销] = useState(false)
  const [错误, set错误] = useState<string | null>(null)
  const 文件数 = data.files.length

  const 撤销 = async (): Promise<void> => {
    set撤销中(true)
    set错误(null)
    try {
      await undoTurnChanges(session, data.key)
      set已撤销(true)
      set确认中(false)
      onUndone()
    } catch (error) {
      set错误(error instanceof Error ? error.message : String(error))
    } finally {
      set撤销中(false)
    }
  }

  return (
    <div className={已撤销 ? 'edit-card undone' : 展开 ? 'edit-card open' : 'edit-card'}>
      <div className="edit-head">
        <button type="button" className="edit-toggle" aria-expanded={展开} onClick={() => { set展开((value) => !value) }}>
          <span className="edit-icon" aria-hidden="true">▣</span>
          <span className="edit-title">{已撤销 ? 已撤销标题(文件数) : 改动标题(文件数)}</span>
          {已撤销 ? null : (
          <span className="edit-stat">
            <span className="add">{增删分段(data.added, data.removed).add}</span> <span className="del">{增删分段(data.added, data.removed).del}</span>
          </span>
        )}
        </button>
        <span className="edit-actions">
          {!已撤销 && data.undoable && !确认中 ? (
            <button type="button" className="ghost" onClick={() => { set确认中(true) }}>撤销</button>
          ) : null}
          {onViewChanges === undefined || 已撤销 ? null : (
            <button type="button" className="ghost" onClick={onViewChanges}>查看变更 ↗</button>
          )}
          <span className="edit-caret" aria-hidden="true">▾</span>
        </span>
      </div>

      {确认中 && !已撤销 ? (
        <div className="undo-bar">
          <span className="undo-warn" aria-hidden="true">⚠</span>
          <span className="grow">{撤销确认文案(文件数)}</span>
          <button type="button" className="btn" onClick={() => { set确认中(false) }}>取消</button>
          <button type="button" className="btn danger" disabled={撤销中} onClick={() => { void 撤销() }}>
            {撤销中 ? '撤销中…' : '确认撤销'}
          </button>
        </div>
      ) : null}

      {错误 === null ? null : <div className="edit-error">{错误}</div>}

      {展开 ? (
        <>
          <div className="edit-files">
            {data.files.map((file) => {
              const { 名, 目录 } = 拆路径(file.path)
              return (
                <div className="edit-row" key={file.path}>
                  <span className={已撤销 ? 'edit-name done' : 'edit-name'}>{已撤销 ? `${状态字样(file.status)} · ${名}` : 名}</span>
                  <span className="edit-dir">{目录}</span>
                  <span className="edit-fstat">
                    {已撤销 ? '已回到快照' : file.binary === true ? 文件增删文本(file) : (
                      <>
                        {增删分段(file.added, file.removed).add === '' ? null : <span className="add">{增删分段(file.added, file.removed).add}</span>}
                        {增删分段(file.added, file.removed).del === '' ? null : <span className="del">{增删分段(file.added, file.removed).del}</span>}
                      </>
                    )}
                  </span>
                </div>
              )
            })}
          </div>
          <div className="edit-foot">
            {data.denied > 0 ? <span>{被拒文案(data.denied)}。 </span> : null}
            {已撤销 ? '对话与工具行不动；工作区已回到本轮开始前的快照。' : '点「查看变更」→ 右栏「Diff」页签，看每个文件的真 diff。'}
          </div>
        </>
      ) : null}
    </div>
  )
}
