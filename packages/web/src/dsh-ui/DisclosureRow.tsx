/**
 * dsh `DisclosureRow`（dsh @ dsh-v0.2.1-rc.5，MIT）的**结构与行为复刻**：24px 过程行
 * （前置图标 + 标题 + 折叠摘要），行本身可点开合、键盘 Enter/Space 同效；展开时前置图标换成
 * 向上 chevron，正文只在展开时挂载。样式在 `styles/disclosure-row.css`（逐字搬运）。
 *
 * 与 dsh 的差异只在**依赖**：dsh 用 `clsx` 与自己的 icons/TextShimmer 包；本仓用模板字符串拼类名、
 * 本地 `icons.tsx` / `TextShimmer`。DOM 与 `data-*` 逐条保留。
 */
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'

import './styles/disclosure-row.css'
import { ChevronDownIcon, ChevronUpIcon } from './icons.tsx'
import { TextShimmer } from './TextShimmer.tsx'

function cx(...parts: Array<string | false | undefined>): string {
  return parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' ')
}

export interface DisclosureRowProps {
  icon: ReactNode
  title: string
  open: boolean
  expandable: boolean
  onToggle: () => void
  /** 整行标题可点（dsh 的 expandOnRowClick）。 */
  expandOnRowClick?: boolean
  running?: boolean
  /** 悬停时把前置图标换成向下 chevron（dsh 的 previewChevron）。 */
  previewChevron?: boolean
  /** 展开时仍保留折叠内容（dsh 的 keepContentWhenOpen）。 */
  keepContentWhenOpen?: boolean
  collapsedContent?: ReactNode
  /** 标题右侧的独立动作（不参与开合）。 */
  headerAccessory?: ReactNode
  children?: ReactNode
  className?: string
  rowClassName?: string
  leadingClassName?: string
  chevronClassName?: string
  titleClassName?: string
  contentClassName?: string
  contentLayoutClassName?: string
}

export function DisclosureRow({
  icon,
  title,
  open,
  expandable,
  onToggle,
  expandOnRowClick = false,
  running = false,
  previewChevron = false,
  keepContentWhenOpen = false,
  collapsedContent,
  headerAccessory,
  children,
  className,
  rowClassName,
  leadingClassName,
  chevronClassName,
  titleClassName,
  contentClassName,
  contentLayoutClassName,
}: DisclosureRowProps): ReactNode {
  const rowExpands = expandable && expandOnRowClick
  const toggleFromLeading = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    onToggle()
  }
  const toggleFromKeyboard = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!rowExpands || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    onToggle()
  }
  const collapsedLeading = previewChevron ? (
    <>
      <span className="dsh-dr-iconIdle">{icon}</span>
      <ChevronDownIcon className={cx('dsh-dr-chevronHover', chevronClassName)} />
    </>
  ) : icon
  const leading = open ? <ChevronUpIcon className={chevronClassName} /> : collapsedLeading

  return (
    <div className={cx('dsh-dr-root', className)} data-open={open || undefined}>
      <div className="dsh-dr-header" data-disclosure-header data-has-accessory={headerAccessory !== undefined || undefined}>
        <div
          className={cx('dsh-dr-row', rowClassName)}
          data-disclosure-row
          data-expandable={rowExpands || undefined}
          role={rowExpands ? 'button' : undefined}
          tabIndex={rowExpands ? 0 : undefined}
          aria-expanded={rowExpands ? open : undefined}
          onClick={rowExpands ? onToggle : undefined}
          onKeyDown={rowExpands ? toggleFromKeyboard : undefined}
        >
          {expandable && !rowExpands ? (
            <button type="button" className={cx('dsh-dr-leading', leadingClassName)} aria-label={title} aria-expanded={open} onClick={toggleFromLeading}>
              {leading}
            </button>
          ) : (
            <span className={cx('dsh-dr-leading', leadingClassName)}>{leading}</span>
          )}
          <TextShimmer active={running} className={contentClassName} contentClassName={contentLayoutClassName}>
            <TextShimmer className={cx('dsh-dr-title', titleClassName)}>{title}</TextShimmer>
            {keepContentWhenOpen || !open ? collapsedContent : null}
          </TextShimmer>
        </div>
        {headerAccessory}
      </div>
      {open ? children : null}
    </div>
  )
}
