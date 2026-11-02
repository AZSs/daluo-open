/**
 * 模型座（旧 `page.js:3593-3712` 的 `mmRow` / `renderModelMenu` / 打开与收起）：
 * 一颗芯片（模型名 + 窗口徽章 + 提供方）+ 两级自绘菜单（根 pane → 分组模型 pane）。
 *
 * 为什么不用原生 `<select>`：两条提供方的目录加起来两百来条，原生下拉就是一长条系统平列表——
 * 没有分组标题、没有搜索、宽度由系统定（旧页同一段判断）。这里是**展示组件**：
 * 打开态 / pane / 过滤词 / 落点都由 `Composer` 持有，菜单本身不做状态，判据可以直接喂 props。
 */
import type { KeyboardEvent, ReactNode, RefObject } from 'react'

import type { ModelGroup } from '../lib/types.ts'

import {
  hasModelRow,
  modelMenuRows,
  modelMenuRootValue,
  pickModelRow,
  type MenuStyle,
  type ModelMenuPane,
} from './models.ts'

export interface ModelSeatProps {
  open: boolean
  pane: ModelMenuPane
  query: string
  label: string
  groups: readonly ModelGroup[]
  currentModel: string | null
  style: MenuStyle | null
  buttonRef?: RefObject<HTMLButtonElement | null>
  menuRef?: RefObject<HTMLDivElement | null>
  searchRef?: RefObject<HTMLInputElement | null>
  onToggle: () => void
  onPaneChange: (pane: ModelMenuPane) => void
  onQueryChange: (query: string) => void
  onSwitch: (provider: string, providerName: string, model: string) => void
  /** 「管理模型」跳设置里的模型页。设置面板的接线由外壳给；没给就不画那行（不摆一个按不动的钮）。 */
  onManage?: () => void
  onMenuKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void
}

export function ModelSeat({
  open,
  pane,
  query,
  label,
  groups,
  currentModel,
  style,
  buttonRef,
  menuRef,
  searchRef,
  onToggle,
  onPaneChange,
  onQueryChange,
  onSwitch,
  onManage,
  onMenuKeyDown,
}: ModelSeatProps): ReactNode {
  const rows = pane === 'models' ? modelMenuRows(groups, query, currentModel) : []
  return (
    <>
      <button
        className="modelseat"
        id="model"
        type="button"
        ref={buttonRef}
        aria-haspopup="menu"
        aria-expanded={open}
        title="会话内模型与提供方（下一个请求生效）"
        onClick={onToggle}
      >
        <span className="mslabel" id="model-label">
          {label}
        </span>
        <span className="mscaret">▾</span>
      </button>
      {open ? (
        <div
          className="modelmenu"
          id="modelmenu"
          role="menu"
          ref={menuRef}
          style={style === null ? undefined : { left: style.left, bottom: style.bottom, width: style.width }}
          onKeyDown={onMenuKeyDown}
        >
          {pane === 'root' ? (
            <>
              <button className="mmcell" type="button" role="menuitem" onClick={() => onPaneChange('models')}>
                <span className="mmlabel">模型</span>
                <span className="mmvalue">{modelMenuRootValue(groups, currentModel)}</span>
              </button>
              {onManage === undefined ? null : (
                <button
                  className="mmcell"
                  type="button"
                  role="menuitem"
                  title="打开设置里的模型页（提供方 / 密钥 / 模型清单）"
                  onClick={onManage}
                >
                  <span className="mmlabel">管理模型</span>
                  <span className="mmchev">›</span>
                </button>
              )}
            </>
          ) : (
            <>
              <input
                className="mmsearch"
                type="search"
                placeholder="过滤模型名…"
                aria-label="过滤模型名"
                ref={searchRef}
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
              />
              <div className="mmlist">
                {rows.map((row, at) => {
                  if (row.kind === 'warn') {
                    return (
                      <div className="mmwarn" key={`warn:${row.provider}:${at}`}>
                        <span>{row.text}</span>
                      </div>
                    )
                  }
                  if (row.kind === 'head') {
                    return (
                      <div className="mmhead" key={`head:${row.provider}:${at}`}>
                        <span className="mmpv">{row.text}</span>
                      </div>
                    )
                  }
                  return (
                    <button
                      className="mmrow"
                      type="button"
                      role="menuitem"
                      key={`model:${row.providerId}:${row.model}:${at}`}
                      title={`${row.providerName} / ${row.model}`}
                      onClick={() => {
                        const picked = pickModelRow(row)
                        if (picked !== null) onSwitch(picked.provider, picked.providerName, picked.model)
                      }}
                    >
                      <span className="mmcheck">{row.checked ? '✓' : ''}</span>
                      <span className="mmname">{row.label}</span>
                      {row.badge === '' ? null : <span className="mmbadge">{row.badge}</span>}
                    </button>
                  )
                })}
                {hasModelRow(rows) ? null : (
                  <div className="mmempty">
                    {query.trim() === ''
                      ? '还没有可选模型——去「管理模型」里加一条'
                      : `没有匹配「${query}」的模型`}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
    </>
  )
}
