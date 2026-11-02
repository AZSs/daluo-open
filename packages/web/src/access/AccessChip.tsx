/**
 * 权限档芯片（决策 9）：composer 工具条上那枚 `#accesschip` + 向上开的 `#accessmenu`。
 *
 * 三条口径（旧页 `renderAccess`/`toggleAccessMenu`/`setAccessProfile` 逐字）：
 * ① 芯片显示「这个会话改过」还是「启动环境」的档；两边都没有就不画（不假装知道缺省）；
 * ② 菜单是**向上开**的 fixed 层（落点见 `position.ts`），点外面收起；
 * ③ 切档走 `POST /session-profile`：**成功**才把芯片改成新档并提示「下一次请求生效」；
 *    **失败**如实说（服务端原话），芯片不动——绝不乐观切换。
 *
 * 会话事件由调用方传进来（`events`），本组件**不读 store、不发事件流**：`policy/profile` 的 last-wins
 * 与 fold 同口径（`packages/core/src/session/event/fold.ts:178`），派生逻辑全在 `access.ts` 的纯函数里。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactElement } from 'react'

import {
  ACCESS_NO_SESSION_NOTE,
  accessFailureNote,
  accessSwitchNote,
  deriveAccessProfile,
  maxEventSeq,
  resolveAccessProfile,
  type AccessProfile,
  type ProfileOverride,
} from './access.ts'
import { AccessChipView } from './AccessChipView.tsx'
import { setSessionProfile } from './api.ts'
import { accessMenuStyleFor } from './position.ts'

import type { Ev } from '../lib/types.ts'

export interface AccessChipProps {
  /** 当前聊天会话名（旧页的 `current`）；null = 还没选会话（切档会被拒，并如实提示）。 */
  session: string | null
  /** 当前会话的事件（`policy/profile` 会 last-wins 地喂芯片）。 */
  events: readonly Ev[]
  /** 启动环境那一档（`GET /settings` 的 `profile`，store 里有）。 */
  envProfile?: string | null
  /** 提示出口（必填：切档成功/失败/没会话都必须说出来，不能静默）。接线方用 `store.note`。 */
  onNote: (message: string, tone?: 'info' | 'error') => void
}

export function AccessChip({ session, events, envProfile = null, onNote }: AccessChipProps): ReactElement {
  const [override, setOverride] = useState<ProfileOverride | null>(null)
  const [open, setOpen] = useState(false)
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined)
  const chipRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // 权限档属于会话：换会话就把上一场的本地覆盖与开合状态清掉（旧页 loadSession 同款）
  useEffect(() => {
    setOverride(null)
    setOpen(false)
  }, [session])

  const derived = deriveAccessProfile(events, envProfile)
  const effective = resolveAccessProfile(derived, override, events)

  // 打开那一刻量芯片（fixed 落点；向上开）
  useEffect(() => {
    if (!open) return
    const chip = chipRef.current
    if (chip === null) return
    setStyle(accessMenuStyleFor(chip))
  }, [open])

  // 点外面收起（旧页 document click：菜单与芯片之外）
  useEffect(() => {
    if (!open) return
    const onDocumentClick = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (chipRef.current !== null && chipRef.current.contains(target)) return
      if (menuRef.current !== null && menuRef.current.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('click', onDocumentClick)
    return () => {
      document.removeEventListener('click', onDocumentClick)
    }
  }, [open])

  const onToggle = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>): void => {
      event.stopPropagation() // 旧页 chip.onclick 的 stopPropagation：别让外层 document 点击把菜单再收起
      if (open) {
        setOpen(false)
        return
      }
      if (session === null) {
        onNote(ACCESS_NO_SESSION_NOTE)
        return
      }
      setOpen(true)
    },
    [open, onNote, session],
  )

  const onSelect = useCallback(
    (target: AccessProfile): void => {
      setOpen(false)
      if (session === null) {
        onNote(ACCESS_NO_SESSION_NOTE)
        return
      }
      const afterSeq = maxEventSeq(events)
      void setSessionProfile(session, target).then((result) => {
        if (!result.ok) {
          onNote(accessFailureNote(result.message), 'error')
          return
        }
        // **成功才**落覆盖与提示；事件流随后会把真事件送到（seq 更大的 policy/profile 会盖过它）
        setOverride({ profile: result.profile, afterSeq })
        onNote(accessSwitchNote(result.profile), 'info')
      })
    },
    [events, onNote, session],
  )

  return (
    <AccessChipView
      state={{ profile: effective.profile, inherited: effective.inherited, open, style }}
      actions={{ onToggle, onSelect, chipRef, menuRef }}
    />
  )
}
