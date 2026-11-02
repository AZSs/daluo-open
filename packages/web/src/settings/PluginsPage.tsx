/**
 * 插件设置页（`spec/plugin-ui.md` 决策 4/5）：**插件交数据，页面只画**。
 *
 * 三种控件（`toggle` / `select` / `text`）+ 认不出的 kind 如实说；没有行时整块 empty 提示。
 * 改值后**服务端为准**：`onSet` 只负责把（行, 按钮键）交上去，落库与重拉由编排层做
 * （`plugin.ts` 的 `applyPluginValue`：先 POST、再无条件重拉，失败如实提示）。
 */
import { useState, type ReactNode } from 'react'

import type { PluginUiRow } from '../lib/types.ts'

import { pluginRowControl, rowValueForSeg } from './plugin.ts'

export interface PluginsPageProps {
  hidden: boolean
  rows: readonly PluginUiRow[]
  loading: boolean
  error: string | null
  /** 正在 POST 的那一行（只禁用它自己的控件）。 */
  savingId: string | null
  onReload: () => void
  onSet: (row: PluginUiRow, value: unknown) => void
}

export function PluginsPage({ hidden, rows, loading, error, savingId, onReload, onSet }: PluginsPageProps): ReactNode {
  return (
    <div className="setpage" id="setpage-plugins" role="tabpanel" aria-labelledby="setnav-plugins" hidden={hidden}>
      <div className="pvtoolbar">
        <div>
          <p className="setpagetitle">插件</p>
        </div>
        <div className="pvactions">
          <button className="btn" id="plugin-refresh" type="button" onClick={onReload}>
            刷新
          </button>
        </div>
      </div>
      {error === null ? null : (
        <div className="fnote" id="plugin-error" data-state="fail">
          {error}
        </div>
      )}
      <div id="plugin-rows" hidden={rows.length === 0}>
        {rows.map((row) => (
          <PluginRowView key={row.id} row={row} savingId={savingId} onSet={onSet} />
        ))}
      </div>
      <div className="fnote" id="plugin-empty" hidden={rows.length > 0 || loading}>
        这个装配里没有插件贡献设置行。
      </div>
      {loading && rows.length === 0 ? (
        <div className="fnote" id="plugin-loading">
          读取中…
        </div>
      ) : null}
    </div>
  )
}

function PluginRowView({
  row,
  savingId,
  onSet,
}: {
  row: PluginUiRow
  savingId: string | null
  onSet: (row: PluginUiRow, value: unknown) => void
}): ReactNode {
  const control = pluginRowControl(row, savingId)
  return (
    <div className="setrow">
      <span className="setlabel">{row.label}</span>
      <span className="setctl">
        {control.kind === 'seg' ? (
          <span className="segbox">
            {control.segments.map((segment) => (
              <button
                key={segment.value}
                className="seg"
                type="button"
                data-v={segment.value}
                aria-pressed={segment.pressed}
                disabled={control.disabled}
                onClick={() => onSet(row, rowValueForSeg(row, segment.value))}
              >
                {segment.label}
              </button>
            ))}
          </span>
        ) : null}
        {control.kind === 'text' ? (
          <TextControl
            row={row}
            initial={control.value}
            disabled={control.disabled}
            onSet={(value) => onSet(row, value)}
          />
        ) : null}
        {control.kind === 'unknown' ? <span className="fnote">{control.text}</span> : null}
        {row.note === undefined ? null : <span className="fnote">{row.note}</span>}
      </span>
    </div>
  )
}

/** `text` 行：本地输入 + 保存。**初始值来自服务端**（重拉后行 key 变，输入框随之重置）。 */
function TextControl({
  row,
  initial,
  disabled,
  onSet,
}: {
  row: PluginUiRow
  initial: string
  disabled: boolean
  onSet: (value: string) => void
}): ReactNode {
  const [value, setValue] = useState(initial)
  return (
    <>
      <input
        className="pvinput"
        type="text"
        spellCheck={false}
        aria-label={row.label}
        value={value}
        disabled={disabled}
        onChange={(event) => setValue(event.target.value)}
      />
      <button className="btn" type="button" disabled={disabled} onClick={() => onSet(value)}>
        保存
      </button>
    </>
  )
}
