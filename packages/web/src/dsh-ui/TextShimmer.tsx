/**
 * dsh `TextShimmer`（dsh @ dsh-v0.2.1-rc.5，MIT）的**结构与行为复刻**：
 *  · 真实文本用 `data-shimmer-text` + `::after{content:attr(...)}` 呈现（CSS 在
 *    `styles/text-shimmer.css`，逐字搬运），文字仍可选中/可被读屏；
 *  · 流式时另叠一层 `aria-hidden` 的装饰副本做扫光；
 *  · **嵌套实例共享外层的动画**（dsh 用 `DecorativeCopy` context：装饰副本里的嵌套实例
 *    只出纯文本，不再叠第二层装饰）——本仓同款，否则 DOM 会套娃、扫光相位也会错。
 */
import { createContext, memo, useContext, type ReactNode } from 'react'

import './styles/text-shimmer.css'

const DecorativeCopy = createContext<boolean | undefined>(undefined)

export interface TextShimmerProps {
  children: ReactNode
  /** 是否播放扫光（流式进行中）。 */
  active?: boolean
  className?: string
  /** 同一布局类同时套在本体与装饰副本上（dsh 的 contentLayoutClassName）。 */
  contentClassName?: string
}

function cx(...parts: Array<string | false | undefined>): string {
  return parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' ')
}

/** 纯文本：本体出 data 属性（装饰副本里由 CSS ::after 画），非字符串原样嵌套。 */
function TextContent({ children, className }: Pick<TextShimmerProps, 'children' | 'className'>): ReactNode {
  const decorative = useContext(DecorativeCopy)
  const generated = decorative === true && typeof children === 'string'
  return (
    <span className={cx('dsh-shimmer-text', className)} data-shimmer-text={generated ? children : undefined}>
      {generated ? null : children}
    </span>
  )
}

export const TextShimmer = memo(function TextShimmer({ children, active = false, className, contentClassName }: TextShimmerProps): ReactNode {
  const decorative = useContext(DecorativeCopy)
  if (decorative !== undefined) return <TextContent className={className}>{children}</TextContent>
  const content = typeof children === 'string' ? <TextContent>{children}</TextContent> : children
  return (
    <span className={cx('dsh-shimmer-root', className)} data-shimmer={active || undefined}>
      <DecorativeCopy.Provider value={false}>
        <span className={cx('dsh-shimmer-content', contentClassName)}>{content}</span>
      </DecorativeCopy.Provider>
      {active ? (
        <span className="dsh-shimmer-decoration" aria-hidden="true" inert>
          <span className="dsh-shimmer-sweep">
            <DecorativeCopy.Provider value>
              <span className={cx('dsh-shimmer-content', 'dsh-shimmer-highlight', contentClassName)}>{content}</span>
            </DecorativeCopy.Provider>
          </span>
        </span>
      ) : null}
    </span>
  )
})
