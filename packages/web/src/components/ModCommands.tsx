/**
 * Dock 的「命令」页签（spec/mods.md AC-30 / AC-35）：发现 + 执行 mod / CC 命令 md。
 *
 * 为什么放在 Dock 而不是状态带：命令可能有几十条（code-modernization 一个包就 12 条），
 * 状态带只该放一两行读数。执行走已有的 `POST /mods/event kind=command`，不新增协议。
 */
import { useState, type ReactNode } from 'react'

import { 列命令, 筛选命令, 格式化命令项 } from '../modCommands.ts'
import type { ModsFrame } from './ModBand.tsx'

export interface ModCommandsViewProps {
  readonly frame: ModsFrame | null
  readonly onRun: (id: string, name: string, args?: string) => void
}

export function ModCommandsView({ frame, onRun }: ModCommandsViewProps): ReactNode {
  const [query, setQuery] = useState('')
  const [选中, set选中] = useState<string | null>(null)
  const [参数, set参数] = useState('')
  const 全部 = 列命令(frame?.commands)
  const 显示 = 筛选命令(全部, query)
  const 当前 = 全部.find((c) => `${c.id}\u0000${c.name}` === 选中)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, height: '100%', minHeight: 0 }}>
      <input
        value={query}
        onChange={(e) => { setQuery(e.target.value) }}
        placeholder="筛选命令（id / 名称 / 说明）"
        aria-label="筛选 mod 命令"
        style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--cc-border, #e4e7ec)' }}
      />
      {全部.length === 0 ? (
        <div style={{ color: 'var(--cc-text-secondary, #8a8f98)', fontSize: 12 }}>没有可用的 mod 命令</div>
      ) : (
        <div style={{ overflow: 'auto', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {显示.map((c) => {
            const key = `${c.id}\u0000${c.name}`
            return (
              <button
                key={key}
                className="dock-add-item"
                title={格式化命令项(c)}
                onClick={() => { set选中(key); set参数('') }}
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
            {当前.argumentHint === undefined ? null : <span style={{ opacity: 0.7 }}> {当前.argumentHint}</span>}
          </div>
          <input
            value={参数}
            onChange={(e) => { set参数(e.target.value) }}
            placeholder={当前.argumentHint === undefined ? '参数（可空）' : `参数 ${当前.argumentHint}`}
            aria-label="命令参数"
            style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid var(--cc-border, #e4e7ec)' }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              onRun(当前.id, 当前.name, 参数.trim() === '' ? undefined : 参数)
            }}
          />
          <button className="btn" onClick={() => { onRun(当前.id, 当前.name, 参数.trim() === '' ? undefined : 参数) }}>
            执行
          </button>
        </div>
      )}
    </div>
  )
}
