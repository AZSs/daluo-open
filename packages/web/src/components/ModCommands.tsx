/**
 * Dock 的「命令」页签（spec/mods.md AC-36）：发现 + 执行 mod / CC 命令 md。
 *
 * 为什么放在 Dock 而不是状态带：命令可能有几十条（code-modernization 一个包就 12 条），
 * 状态带只该放一两行读数。执行走已有的 `POST /mods/event kind=command`，不新增协议。
 *
 * 三个用户可见的要求（对抗验收 P1）：**失败要显示原话**、**执行中不能再点**、**参数可多行**。
 */
import { useState, type ReactNode } from 'react'

import { 列命令, 筛选命令, 格式化命令项, 命令执行哨兵, 命令按钮态, type 命令项 } from '../modCommands.ts'
import type { ModsFrame } from './ModBand.tsx'

/** 与 core 的 `MOD_ARGS_MAX` 对齐：前端先挡一层，超长时给出可见提示而不是静默失败。 */
const 参数上限 = 8192

export interface ModCommandsViewProps {
  readonly frame: ModsFrame | null
  readonly onRun: (id: string, name: string, args?: string) => Promise<{ ok: boolean; error?: string }>
  /** 当前是否在会话视图：提示词命令只有在会话视图里才有输入框可交付（AC-44）。 */
  readonly 会话视图?: boolean
}

export function ModCommandsView({ frame, onRun, 会话视图 = false }: ModCommandsViewProps): ReactNode {
  const [query, setQuery] = useState('')
  const [选中, set选中] = useState<string | null>(null)
  const [参数, set参数] = useState('')
  const [执行中, set执行中] = useState(false)
  const [错误, set错误] = useState<string | null>(null)
  const 全部 = 列命令(frame?.commands)
  const 显示 = 筛选命令(全部, query)
  const 当前 = 全部.find((c) => `${c.id}\u0000${c.name}` === 选中)

  const 执行 = (c: 命令项): void => {
    if (执行中) return
    const 拒绝 = 命令执行哨兵(c, 会话视图)
    if (拒绝 !== undefined) { set错误(拒绝); return }
    set执行中(true)
    set错误(null)
    void onRun(c.id, c.name, 参数.trim() === '' ? undefined : 参数)
      .then((r) => { if (!r.ok) set错误(r.error ?? '命令执行失败（服务端未给原因）') })
      .finally(() => { set执行中(false) })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 0 }}>
      <input
        value={query}
        onChange={(e) => { setQuery(e.target.value) }}
        placeholder="筛选命令（id / 名称 / 说明）"
        aria-label="筛选 mod 命令"
        style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--cc-border, #e4e7ec)' }}
      />
      {frame === null ? (
        <div style={{ color: 'var(--cc-text-secondary, #8a8f98)', fontSize: 12 }}>正在加载命令面…（拉取失败也会停在这里）</div>
      ) : 全部.length === 0 ? (
        <div style={{ color: 'var(--cc-text-secondary, #8a8f98)', fontSize: 12 }}>没有可用的 mod 命令</div>
      ) : (
        <div style={{ overflow: 'auto', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {显示.map((c) => {
            const key = `${c.id}\u0000${c.name}`
            return (
              <button
                key={key}
                className="dock-add-item"
                title={c.prompt === true ? `${格式化命令项(c)}（提示词命令${会话视图 ? '' : '，需会话视图'}）` : 格式化命令项(c)}
                onClick={() => { set选中(key); set参数(''); set错误(null) }}
                style={key === 选中 ? { outline: '1px solid var(--cc-action-primary, #4f7cff)' } : undefined}
              >
                {格式化命令项(c)}
              </button>
            )
          })}
          {显示.length === 0 ? <div style={{ fontSize: 12, opacity: 0.7 }}>没有匹配的命令</div> : null}
        </div>
      )}
      {当前 === undefined ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid var(--cc-border, #e4e7ec)', paddingTop: 8 }}>
          <div style={{ fontSize: 12 }}>
            <b>{当前.id}</b> · {当前.name}
            {当前.prompt === true ? <span style={{ opacity: 0.7 }}>（提示词命令）</span> : null}
            {当前.argumentHint === undefined ? null : <span style={{ opacity: 0.7 }}> {当前.argumentHint}</span>}
          </div>
          <textarea
            value={参数}
            rows={3}
            maxLength={参数上限}
            onChange={(e) => { set参数(e.target.value) }}
            placeholder={当前.argumentHint === undefined ? '参数（可空；Shift+Enter 换行）' : `参数 ${当前.argumentHint}（Shift+Enter 换行）`}
            aria-label="命令参数"
            style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--cc-border, #e4e7ec)', resize: 'vertical' }}
            onKeyDown={(e) => {
              // 输入法用 Enter 上屏时不能当成提交（全仓同款缺失，这里先补）
              if (e.nativeEvent.isComposing) return
              if (e.key !== 'Enter' || e.shiftKey) return
              e.preventDefault()
              执行(当前)
            }}
          />
          {(() => {
            const 态 = 命令按钮态(当前, 会话视图, 执行中)
            return (
              <>
                <button className="btn" disabled={态.禁用} onClick={() => { 执行(当前) }}>{态.标签}</button>
                {态.提示 === undefined ? null : (
                  <div style={{ fontSize: 12, opacity: 0.75 }}>{态.提示}</div>
                )}
              </>
            )
          })()}
          {错误 === null ? null : (
            <div role="alert" style={{ fontSize: 12, color: 'var(--cc-color-danger, #e03131)' }}>命令失败：{错误}</div>
          )}
        </div>
      )}
    </div>
  )
}
