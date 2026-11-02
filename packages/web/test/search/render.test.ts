import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SearchHits } from '../../src/search/SearchHits.tsx'
import { SessionSearch } from '../../src/search/SessionSearch.tsx'
import {
  NO_USABLE_HITS_TEXT,
  SEARCH_LOADING_TEXT,
  emptyBodyText,
  hitHeadText,
  hitMetaText,
  hitTitle,
  skippedNote,
} from '../../src/search/texts.ts'
import type { SearchHit, OpenHit } from '../../src/search/types.ts'
import { searchBlockOf, SEARCH_LOADING, type SearchState } from '../../src/search/view.ts'

/**
 * 呈现层结构判据（SSR，无 jsdom）：命中区该有哪些节点、类名是否逐字复用旧页
 * （`.fnote`/`.sesspath`/`.hithead`/`button.hit`/`.hitsnip`/`.hitmeta`），
 * 失败/跳过是否**如实出现**，命中点击回调参数是否为 `{file, seq}`。
 */
const hitA: SearchHit = { file: 's-1.jsonl', seq: 3, role: 'user', snippet: '…用户说过这句…' }
const hitB: SearchHit = { file: 's-2.jsonl', seq: 9, role: 'assistant', snippet: '…助手回了这句…' }

function rowsState(overrides: Partial<SearchState> = {}): SearchState {
  return { phase: 'rows', hits: [hitA, hitB], skipped: 0, failure: null, ...overrides }
}

function htmlOf(state: SearchState, query = 'foo'): string {
  const block = searchBlockOf(query, state)
  if (block === null) throw new Error('预期有块')
  return renderToStaticMarkup(createElement(SearchHits, { block, onOpenHit: () => undefined }))
}

/** 在元素树里收集 `button.hit`（含 Fragment 展开），用于直接调它的 onClick。 */
function hitButtons(node: ReactNode): ReactElement[] {
  if (node === null || node === undefined || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap((child) => hitButtons(child))
  if (!isValidElement(node)) return []
  const props = node.props as { className?: unknown; children?: ReactNode }
  const found = props.className === 'hit' ? [node as ReactElement] : []
  const children = props.children
  return [...found, ...hitButtons(children)]
}

describe('SearchHits（SSR 结构）', () => {
  it('加载态：一行 `.fnote`，没有命中/空态节点', () => {
    const html = htmlOf(SEARCH_LOADING)
    expect(html).toContain(`class="fnote"`)
    expect(html).toContain(SEARCH_LOADING_TEXT)
    expect(html).not.toContain('hithead')
    expect(html).not.toContain('sesspath')
  })

  it('失败态：说明行 + `（未检索到可用的正文命中）`，**不是**「正文里没有匹配」', () => {
    const html = htmlOf({ phase: 'failure', hits: [], skipped: 0, failure: '内容检索不可用：boom' })
    expect(html).toContain('class="fnote"')
    expect(html).toContain('内容检索不可用：boom')
    expect(html).toContain(`class="sesspath"`)
    expect(html).toContain(NO_USABLE_HITS_TEXT)
    expect(html).not.toContain('正文里没有匹配')
  })

  it('空命中：`正文里没有匹配「foo」的内容`，没有表头', () => {
    const html = htmlOf({ phase: 'rows', hits: [], skipped: 0, failure: null })
    expect(html).toContain(emptyBodyText('foo'))
    expect(html).not.toContain('hithead')
  })

  it('空命中但有跳过：说明行如实出现 + `（未检索到可用的正文命中）`', () => {
    const html = htmlOf({ phase: 'rows', hits: [], skipped: 2, failure: null })
    expect(html).toContain(skippedNote(2))
    expect(html).toContain(NO_USABLE_HITS_TEXT)
  })

  it('有命中：表头 + 两条 `button.hit`，内含 hitsnip/hitmeta 与旧页元信息', () => {
    const html = htmlOf(rowsState())
    expect(html).toContain(hitHeadText(2))
    expect((html.match(/class="hit"/g) ?? []).length).toBe(2)
    expect(html).toContain(`title="${hitTitle(hitA)}"`)
    expect(html).toContain(`class="hitsnip"`)
    expect(html).toContain(hitMetaText(hitA))
    expect(html).toContain(hitMetaText(hitB))
    expect(html).toContain('· 第 3 条 · 用户')
    expect(html).toContain('· 第 9 条 · 助手')
  })

  it('有命中且有跳过：说明行在表头之前出现（旧页先 append fnote 再 append hithead）', () => {
    const html = htmlOf(rowsState({ skipped: 1 }))
    expect(html).toContain(skippedNote(1))
    expect(html.indexOf(skippedNote(1))).toBeLessThan(html.indexOf('hithead'))
  })
})

describe('命中点击', () => {
  it('回调参数是 {file, seq}（旧页 subscribe(hit.file, hit.seq)，page.js:1286）', () => {
    const block = searchBlockOf('foo', rowsState())
    if (block === null) throw new Error('预期有块')
    const opened: OpenHit[] = []
    const tree = SearchHits({ block, onOpenHit: (hit) => opened.push(hit) })
    const buttons = hitButtons(tree)
    expect(buttons).toHaveLength(2)
    const first = buttons[0]
    if (first === undefined) throw new Error('缺第一个命中按钮')
    ;(first.props as { onClick: () => void }).onClick()
    expect(opened).toEqual([{ file: 's-1.jsonl', seq: 3 }])
  })
})

describe('SessionSearch（SSR）', () => {
  it('空查询 ⇒ 不画任何东西（返回 null，也不发请求）', () => {
    const html = renderToStaticMarkup(
      createElement(SessionSearch, { query: '   ', root: '/repo', onOpenHit: () => undefined }),
    )
    expect(html).toBe('')
  })

  it('非空查询首屏是加载态（占位可见，不是空白）', () => {
    const html = renderToStaticMarkup(
      createElement(SessionSearch, { query: 'foo', root: '/repo', onOpenHit: () => undefined }),
    )
    expect(html).toContain(SEARCH_LOADING_TEXT)
  })
})
