/**
 * dsh `ReasoningRow`（dsh @ dsh-v0.2.1-rc.5，MIT）的**结构与行为复刻**：思考块默认收起，
 * 收起态显示「思考」+ 分隔点 + 一行摘要（流式时取最近完成段的第一行）；展开态正文走
 * `children`（调用方给 markdown 渲染）。结构/属性/类名逐条对 dsh，样式在
 * `styles/reasoning-row.css`（逐字搬运，仅类名/变量前缀按本仓替换）。
 *
 * 与 dsh 的差异（**只在这些地方**）：
 *  · dsh 的 `useDisclosure` / `usePresentation` / `renderSlot` / i18n 是它自己的运行时，
 *    本仓改为由调用方传入 `expanded` / `onToggle` / `running` 与正文节点；
 *  · 摘要文案取 dsh 的 `message.think` = 「思考」（不是旧页的「思考了一会儿」）。
 */
import { type ReactNode } from 'react'

import './styles/reasoning-row.css'
import { reasoningSummary } from '../core/think.ts'
import { DisclosureRow } from './DisclosureRow.tsx'
import { TextShimmer } from './TextShimmer.tsx'
import { ThinkIcon } from './icons.tsx'

export interface ReasoningRowProps {
  /** 完整思考文本（流式时是当前全部）。 */
  text: string
  /** 是否仍在流式（决定摘要是「最近完成段」还是「第一行」，以及是否播放扫光）。 */
  running: boolean
  expanded: boolean
  onToggle: () => void
  /** 展开后的正文（调用方渲染 markdown）。 */
  children?: ReactNode
  /** 回合折叠时整行藏起来（dsh 用外层 hidden）。 */
  hidden?: boolean
}

export function ReasoningRow({ text: rawText, running, expanded, onToggle, children, hidden = false }: ReasoningRowProps): ReactNode {
  const summary = reasoningSummary(rawText, running)
  const preview = !expanded && summary !== ''
  if (hidden) return null

  return (
    <div
      className="dsh-think-root"
      data-variant="think"
      data-state={running ? 'running' : 'ok'}
      data-expanded={expanded || undefined}
      data-preview={preview || undefined}
    >
      <DisclosureRow
        rowClassName="dsh-think-row"
        leadingClassName="dsh-think-leading"
        titleClassName="dsh-think-title"
        icon={<ThinkIcon size={14} />}
        title="思考"
        running={running}
        open={expanded}
        expandable
        expandOnRowClick
        onToggle={onToggle}
        collapsedContent={(
          <>
            <span className="dsh-think-separator" data-shimmer-decoration aria-hidden />
            <span className="dsh-think-summary" data-streaming={running || undefined}>
              <span className="dsh-think-summaryText">
                <TextShimmer active={running}>{summary}</TextShimmer>
              </span>
            </span>
          </>
        )}
      >
        <div className="dsh-think-thinkBody">{children}</div>
      </DisclosureRow>
    </div>
  )
}
