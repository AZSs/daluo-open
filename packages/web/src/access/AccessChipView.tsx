/**
 * 权限档芯片的**呈现层**（无 hooks）：`.accesschip` + 向上开的 `.accessmenu`。
 *
 * 判据可以直接调它（拿 handler、判 DOM 属性），接线逻辑在 `AccessChip.tsx`。
 * DOM/类名/文案逐字对齐旧页 `renderAccess` / `renderAccessMenu`（`page.js:4680-4705`）：
 * 芯片 `aria-label`/`title` 要写明这一档是「启动环境」还是「这个会话改过」；
 * 菜单三档 + 底部 `.amnote` 那句说明；`aria-current` 与 `aria-expanded` 都落在属性上。
 */

import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactElement, Ref } from 'react'

import {
  ACCESS_MENU_NOTE,
  accessChipAria,
  accessChipText,
  accessChipTitle,
  accessMenuItems,
  type AccessProfile,
} from './access.ts'

export interface AccessChipViewState {
  /** 生效档位；null ⇒ 芯片与菜单都隐藏（不假装知道缺省）。 */
  profile: string | null
  /** 这一档来自启动环境（这个会话还没改过）。 */
  inherited: boolean
  open: boolean
  /** fixed 向上开的位置（`position.ts` 算）。 */
  style?: CSSProperties
}

export interface AccessChipViewActions {
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void
  onSelect: (profile: AccessProfile) => void
  chipRef?: Ref<HTMLButtonElement>
  menuRef?: Ref<HTMLDivElement>
}

export interface AccessChipViewProps {
  state: AccessChipViewState
  actions: AccessChipViewActions
}

export function AccessChipView({ state, actions }: AccessChipViewProps): ReactElement {
  const { profile } = state
  if (profile === null) {
    return (
      <>
        <button className="accesschip" id="accesschip" type="button" hidden aria-haspopup="menu" aria-expanded="false" />
        <div className="accessmenu" id="accessmenu" role="menu" hidden />
      </>
    )
  }
  return (
    <>
      <button
        className="accesschip"
        id="accesschip"
        type="button"
        ref={actions.chipRef}
        aria-haspopup="menu"
        aria-expanded={state.open}
        aria-label={accessChipAria(profile)}
        title={accessChipTitle(profile, state.inherited)}
        onClick={actions.onToggle}
      >
        {accessChipText(profile)}
      </button>
      <div
        className="accessmenu"
        id="accessmenu"
        role="menu"
        hidden={!state.open}
        style={state.style}
        ref={actions.menuRef}
      >
        {accessMenuItems(profile).map((item) => (
          <button
            type="button"
            role="menuitem"
            key={item.profile}
            aria-current={item.current ? 'true' : 'false'}
            onClick={() => {
              actions.onSelect(item.profile)
            }}
          >
            {item.label}
          </button>
        ))}
        <div className="amnote">{ACCESS_MENU_NOTE}</div>
      </div>
    </>
  )
}
