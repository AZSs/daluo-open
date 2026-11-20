import { useEffect, useState } from 'react'

import { savePluginUi, type PluginUiRowData } from '../pluginUiApi.ts'
import { 初始草稿, 密钥状态, 行控件, 行值文案, 校验草稿 } from '../pluginUiForm.ts'

/**
 * 设置 → 某个插件的**独立分区**（2026-11-20 用户口径：插件都要有自己的分区页）。
 *
 * 通用页：把该插件经 `pluginUi` 注册的设置行按 kind 渲染成控件（宿主渲染、密钥不回显）；
 * 有自定义分区页的插件（客户端插件注册 `settings.section` 且带 `forPlugin`）不会走到这里——
 * 由 `pluginSections.ts` 按插件 id 去重。
 */
export function PluginSectionPage({
  title,
  rows,
  onChanged,
}: {
  readonly title: string
  readonly rows: readonly PluginUiRowData[]
  readonly onChanged: () => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [错误, set错误] = useState<string | null>(null)
  const [提示, set提示] = useState<string | null>(null)

  const 保存 = async (id: string, value: boolean | string): Promise<void> => {
    if (busy !== null) return
    setBusy(`row:${id}`)
    try {
      await savePluginUi(id, value)
      set提示('已保存（服务端为准）')
      set错误(null)
      await onChanged()
    } catch (cause) {
      set错误(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="plug-page">
      <div className="set-title">
        <h2>{title}</h2>
        <span className="muted">插件设置 · 宿主渲染（密钥不回显明文，保存后以服务端为准）</span>
      </div>
      {错误 === null ? null : (
        <div className="err-bar"><span className="warn">⚠</span><span className="grow">{错误}</span><button className="btn" onClick={() => { void onChanged() }}>重试</button></div>
      )}
      {提示 === null ? null : (
        <div className="save-bar"><span>✓</span><span className="grow">{提示}</span><button className="btn" onClick={() => { set提示(null) }}>知道了</button></div>
      )}
      <div className="plug-group">
        <h3>设置 <span className="plug-count">{rows.length}</span></h3>
        <div className="plug-rows">
          {rows.map((row) => (
            <PluginUiRowInput key={row.id} row={row} busy={busy} onSave={(value) => { void 保存(row.id, value) }} />
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * 一行插件设置（`spec/plugin-ui.md` 的 text/secret 扩）：控件由 kind 决定。
 *
 * `text`/`secret` 用本地草稿（用户输入中不每键都提交）；提交后**重拉**，值以服务端为准。
 * `secret` 的占位符只说「已设置 / 未设置」——页面从头到尾不持有明文。
 */
export function PluginUiRowInput({ row, busy, onSave }: {
  readonly row: PluginUiRowData
  readonly busy: string | null
  readonly onSave: (value: boolean | string) => void
}) {
  const 控件 = 行控件(row.kind)
  const [草稿, set草稿] = useState(() => 初始草稿(row))
  const 忙碌 = busy === `row:${row.id}`

  // 重拉后同步 text 草稿（以服务端为准）；secret 永不回填。
  useEffect(() => {
    if (row.kind === 'text') set草稿(初始草稿(row))
  }, [row])

  const 草稿问题 = 控件 === 'text' || 控件 === 'secret' ? 校验草稿(row, 草稿) : undefined
  const 状态 = 行值文案(row)

  return (
    <div className="plug-row">
      <div className="plug-row-label">
        <b>{row.label}</b>
        <code>{row.id}</code>
      </div>
      {row.note === undefined ? null : <div className="plug-row-note">{row.note}</div>}
      <div className="plug-row-ctl">
        {控件 === 'switch' ? (
          <button
            className={`plug-switch${row.value === true ? ' on' : ''}${忙碌 ? ' busy' : ''}`}
            role="switch"
            aria-checked={row.value === true}
            aria-label={row.label}
            disabled={busy !== null}
            onClick={() => { onSave(row.value !== true) }}
            title="立即生效（服务端为准）"
          ><span aria-hidden="true" /></button>
        ) : null}
        {控件 === 'seg' ? (
          <select
            className="plug-select"
            value={typeof row.value === 'string' ? row.value : ''}
            disabled={busy !== null}
            onChange={(event) => { onSave(event.target.value) }}
            aria-label={row.label}
          >
            {(row.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        ) : null}
        {控件 === 'text' ? (
          <>
            <input
              className="plug-input"
              value={草稿}
              disabled={busy !== null}
              onChange={(event) => { set草稿(event.target.value) }}
              aria-label={row.label}
            />
            <button className="btn" disabled={busy !== null || 草稿问题 !== undefined} onClick={() => { onSave(草稿) }}>保存</button>
          </>
        ) : null}
        {控件 === 'secret' ? (
          <>
            <input
              className="plug-input"
              type="password"
              value={草稿}
              placeholder={密钥状态(row.configured)}
              disabled={busy !== null}
              onChange={(event) => { set草稿(event.target.value) }}
              aria-label={row.label}
            />
            <button className="btn" disabled={busy !== null || 草稿 === '' || 草稿问题 !== undefined} onClick={() => { onSave(草稿) }}>保存</button>
            <button className="ghost" disabled={busy !== null} onClick={() => { onSave('') }} title="清空这个密钥（空串 = 清除）">清除</button>
          </>
        ) : null}
        {控件 === 'unsupported' ? <span className="muted">不认识的行类型（{row.kind}），只读</span> : null}
        <span className={`plug-row-state${忙碌 ? ' busy' : ''}`}>{忙碌 ? '保存中…' : 状态}</span>
      </div>
      {草稿问题 === undefined ? null : <div className="plug-row-note bad">{草稿问题}</div>}
    </div>
  )
}
