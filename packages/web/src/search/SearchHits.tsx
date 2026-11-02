/**
 * 命中区的**纯呈现**（无状态、无副作用）：拿 `SearchBlock` 画 DOM，点击只回调 `{file, seq}`。
 * 拆出来是为了判据能用 SSR 直接断言 DOM（本仓测试环境没有 jsdom，也没有 hook 运行环境）。
 *
 * DOM 与类名逐字对齐旧页 `appendHits`（`page.js:1273-1289`）：
 * `.fnote` 说明行 → `.hithead` 表头 → `button.hit`（`title` = `file 第 seq 条`，
 * 内含 `.hitsnip` 摘录 + `.hitmeta` 元信息）。**不包外层容器**：旧页把这几个节点直接 append 在
 * 会话列表容器里，包一层会改掉 `.hithead` 的 `border-top`/`margin-top` 与列表的间距关系。
 */
import { Fragment, createElement, type ReactElement } from 'react'

import { hitMetaText, hitTitle } from './texts.ts'
import { openPayloadOf, type SearchBlock } from './view.ts'
import type { OpenHit } from './types.ts'

export function SearchHits({
  block,
  onOpenHit,
}: {
  block: SearchBlock
  onOpenHit: (hit: OpenHit) => void
}): ReactElement {
  if (block.kind === 'loading') {
    return createElement('div', { className: 'fnote' }, block.text)
  }
  if (block.kind === 'failure') {
    return createElement(
      Fragment,
      null,
      createElement('div', { className: 'fnote' }, block.note),
      createElement('div', { className: 'sesspath' }, block.emptyText),
    )
  }
  if (block.kind === 'empty') {
    return createElement(
      Fragment,
      null,
      block.note === null ? null : createElement('div', { className: 'fnote' }, block.note),
      createElement('div', { className: 'sesspath' }, block.emptyText),
    )
  }
  return createElement(
    Fragment,
    null,
    block.note === null ? null : createElement('div', { className: 'fnote' }, block.note),
    createElement('div', { className: 'hithead' }, block.head),
    block.rows.map((hit, index) =>
      createElement(
        'button',
        {
          key: `${hit.file}\u0000${hit.seq}\u0000${index}`,
          className: 'hit',
          type: 'button',
          title: hitTitle(hit),
          onClick: () => onOpenHit(openPayloadOf(hit)),
        },
        createElement('div', { className: 'hitsnip' }, hit.snippet),
        createElement('div', { className: 'hitmeta' }, hitMetaText(hit)),
      ),
    ),
  )
}
