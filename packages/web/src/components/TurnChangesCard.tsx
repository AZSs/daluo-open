import { useState } from 'react'

import { commitTurnChanges, undoTurnChanges, type TurnChangeTurnData } from '../api.ts'
import { 已撤销标题, 撤销确认文案, 改动标题, 文件增删文本, 点文件要打开什么, 状态字样, 被拒文案, 增删分段, 增删文本 } from '../turnChangesText.ts'

interface 卡Props {
  readonly data: TurnChangeTurnData
  readonly session: string
  /** 点「查看变更」→ 右栏「变更」页签（真 git diff，和这里的数字同一份事实）。 */
  readonly onViewChanges?: () => void
  /** 点某一行的文件 → 右栏打开它（决策 96；与工具卡「看文件」同一条通道，App 负责开 dock）。缺省 = 行不可点。 */
  readonly onOpenFile?: (path: string, line: number) => void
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
/** 本轮要提交的路径（纯函数：去重、保持顺序；判据直接喂它）。 */
export function 提交路径s(data: TurnChangeTurnData): string[] {
  const 见过 = new Set<string>()
  const 出: string[] = []
  for (const f of data.files) {
    if (f.path === '' || 见过.has(f.path)) continue
    见过.add(f.path)
    出.push(f.path)
  }
  return 出
}

export interface 提交面板Props {
  readonly 文件数: number
  readonly 消息: string
  readonly 提交中: boolean
  readonly 结果: string | null
  readonly 错误: string | null
  readonly on消息: (value: string) => void
  readonly on取消: () => void
  readonly on确认: () => void
}

/**
 * 提交面板（两键确认的第二键在这里）：**说清只提交这一轮、不 push**，信息必须用户自己写。
 * 导出仅为渲染判据能直接喂它。
 */
export function 提交面板({ 文件数, 消息, 提交中, 结果, 错误, on消息, on取消, on确认 }: 提交面板Props) {
  if (结果 !== null) {
    return (
      <div className="commit-panel">
        <div className="commit-done">
          <span className="g g-ok" aria-hidden="true">✓</span> 已提交 <code>{结果}</code>（只提交这一轮改过的 {文件数} 个文件，未 push）
        </div>
      </div>
    )
  }
  return (
    <div className="commit-panel">
      <div className="commit-note">
        只提交这一轮改过的 {文件数} 个文件，<strong>不 push</strong>。提交信息由你写；服务端会再校验路径与会话是否在跑。
      </div>
      <textarea
        className="commit-msg"
        rows={2}
        value={消息}
        placeholder="提交信息（必填）"
        onChange={(event) => { on消息(event.target.value) }}
      />
      {错误 === null ? null : <div className="edit-error">{错误}</div>}
      <div className="commit-actions">
        <button type="button" className="btn" disabled={提交中} onClick={on取消}>取消</button>
        <button type="button" className="btn primary" disabled={提交中 || 消息.trim() === ''} onClick={on确认}>
          {提交中 ? '提交中…' : '确认提交'}
        </button>
      </div>
    </div>
  )
}

export function TurnChangesCard({ data, session, onViewChanges, onOpenFile, onUndone }: 卡Props) {
  // 用户定稿「默认展开」：进页面就能看到逐文件，不必再点一下
  const [展开, set展开] = useState(true)
  const [确认中, set确认中] = useState(false)
  const [撤销中, set撤销中] = useState(false)
  const [已撤销, set已撤销] = useState(false)
  const [错误, set错误] = useState<string | null>(null)
  const [提交开, set提交开] = useState(false)
  const [提交消息, set提交消息] = useState('')
  const [提交中, set提交中] = useState(false)
  const [提交结果, set提交结果] = useState<string | null>(null)
  const [提交错误, set提交错误] = useState<string | null>(null)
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

  const 提交 = async (): Promise<void> => {
    set提交中(true)
    set提交错误(null)
    try {
      const 结果 = await commitTurnChanges(提交路径s(data), 提交消息)
      set提交结果(结果.commit === '' ? '(已提交)' : 结果.commit)
      set提交开(false)
    } catch (error) {
      set提交错误(error instanceof Error ? error.message : String(error))
    } finally {
      set提交中(false)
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
          {!已撤销 && data.undoable && 提交结果 === null && !确认中 ? (
            <button type="button" className="ghost" onClick={() => { set确认中(true) }}>撤销</button>
          ) : null}
          {!已撤销 && data.undoable && 文件数 > 0 && 提交结果 === null && !提交开 ? (
            <button type="button" className="ghost" onClick={() => { set提交开(true); set展开(true) }}>提交…</button>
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
              const 打开 = 点文件要打开什么(file)
              const 内容 = (
                <>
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
                </>
              )
              // 决策 96：点一行就在右栏打开它（与工具卡「看文件」同一条通道 onOpenFile：
              // App 负责开 dock 并切到「文件」页签，Preview 自己对图片/文本/二进制各有真分支）
              return onOpenFile === undefined || 打开 === null ? (
                <div className="edit-row" key={file.path}>{内容}</div>
              ) : (
                <button
                  type="button"
                  className="edit-row"
                  key={file.path}
                  title={`在右栏打开 ${file.path}`}
                  onClick={() => { onOpenFile(打开.path, 打开.line) }}
                >
                  {内容}
                </button>
              )
            })}
          </div>
          {提交开 || 提交结果 !== null || 提交错误 !== null ? (
            <提交面板
              文件数={文件数}
              消息={提交消息}
              提交中={提交中}
              结果={提交结果}
              错误={提交错误}
              on消息={set提交消息}
              on取消={() => { set提交开(false); set提交错误(null) }}
              on确认={() => { void 提交() }}
            />
          ) : null}
          <div className="edit-foot">
            {data.denied > 0 ? <span>{被拒文案(data.denied)}。 </span> : null}
            {已撤销 ? '对话与工具行不动；工作区已回到本轮开始前的快照。' : '点任意一行 → 右栏打开这个文件；要整轮的 diff 点「查看变更」。'}
          </div>
        </>
      ) : null}
    </div>
  )
}
