/**
 * 设置面板的**共用零件**：分段控件（`.segbox` + `button.seg`）与设置行（`.setrow`）。
 *
 * class/id 全部沿用旧页面（`packages/server/src/ui/html.ts:162-255` + `page.css:1738-1770`）：
 * 换渲染层不重画样式，id 对不上等于把样式重写一遍。
 */
import type { ReactNode } from 'react'

import type { SegOption } from './pref.ts'

export interface SegBoxProps {
  /** 旧页面的容器 id（`set-theme` / `set-scale` …）；插件行没有固定 id，可不传。 */
  id?: string
  options: readonly SegOption[]
  /** 当前按下的键（`segValueOf` 的结果）。 */
  value: string
  disabled?: boolean
  onPick: (value: string) => void
}

/** 分段控件。`aria-pressed` 是**语义**（样式只是外衣），判据钉的也是它。 */
export function SegBox({ id, options, value, disabled, onPick }: SegBoxProps): ReactNode {
  return (
    <span className="setctl" {...(id === undefined ? {} : { id })}>
      <span className="segbox">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className="seg"
            data-v={option.value}
            aria-pressed={option.value === value}
            disabled={disabled === true}
            onClick={() => onPick(option.value)}
          >
            {option.label}
          </button>
        ))}
      </span>
    </span>
  )
}

export interface SetRowProps {
  label: string
  /** 说明文字落在标题**下面**（旧页面决策 46 对齐 dsh 的形态）。 */
  desc?: string
  children: ReactNode
}

/** 一行设置：左 = 标题 +（可选）说明，右 = 控件。 */
export function SetRow({ label, desc, children }: SetRowProps): ReactNode {
  return (
    <div className="setrow">
      <div className="settext">
        <span className="setlabel">{label}</span>
        {desc === undefined ? null : <span className="setdesc">{desc}</span>}
      </div>
      {children}
    </div>
  )
}
