import { describe, expect, it } from 'vitest'

import {
  NO_USABLE_HITS_TEXT,
  SEARCH_LOADING_TEXT,
  emptyBodyText,
  hitHeadText,
  skippedNote,
} from '../../src/search/texts.ts'
import type { SearchHit } from '../../src/search/types.ts'
import {
  SEARCH_IDLE,
  SEARCH_LOADING,
  openPayloadOf,
  searchBlockOf,
  type SearchState,
} from '../../src/search/view.ts'

/**
 * 「画什么」的判定（纯函数）：状态 + 查询 ⇒ 一个块。分支对齐旧页 `appendHits`（`page.js:1273-1289`）：
 * 说明行（跳过/失败）在命中或空态**之前**；没命中时按「有没有说明」选两种空态句。
 */
const hit: SearchHit = { file: 's-1.jsonl', seq: 3, role: 'user', snippet: '…x…' }

function state(overrides: Partial<SearchState>): SearchState {
  return { ...SEARCH_IDLE, ...overrides }
}

describe('searchBlockOf', () => {
  it('空查询 ⇒ null（旧页 appendHits 开头 return，page.js:1274）', () => {
    expect(searchBlockOf('', state({ phase: 'rows', hits: [hit] }))).toBeNull()
    expect(searchBlockOf('   ', state({ phase: 'rows', hits: [hit] }))).toBeNull()
  })

  it('idle ⇒ null（还没敲过字）', () => {
    expect(searchBlockOf('foo', SEARCH_IDLE)).toBeNull()
  })

  it('加载态 ⇒ loading 块（这是 React 侧新增的）', () => {
    const block = searchBlockOf('foo', SEARCH_LOADING)
    expect(block).toEqual({ kind: 'loading', text: SEARCH_LOADING_TEXT })
  })

  it('失败 ⇒ 说明行 + 空态句（旧页 :1275/:1277 的 else 分支）', () => {
    const block = searchBlockOf('foo', state({ phase: 'failure', failure: '内容检索不可用：boom' }))
    expect(block).toEqual({
      kind: 'failure',
      note: '内容检索不可用：boom',
      emptyText: NO_USABLE_HITS_TEXT,
    })
  })

  it('失败但没有文案 ⇒ 也画一句「原因不明」，不静默', () => {
    const block = searchBlockOf('foo', state({ phase: 'failure' }))
    expect(block).toMatchObject({ kind: 'failure', note: '内容检索失败：原因不明', emptyText: NO_USABLE_HITS_TEXT })
  })

  it('有命中无跳过 ⇒ 表头 + 行，没有说明行', () => {
    const block = searchBlockOf('foo', state({ phase: 'rows', hits: [hit] }))
    expect(block).toEqual({ kind: 'rows', note: null, head: hitHeadText(1), rows: [hit] })
  })

  it('有命中且跳过 >0 ⇒ 说明行如实出现（旧页 :1261/:1275）', () => {
    const block = searchBlockOf('foo', state({ phase: 'rows', hits: [hit], skipped: 2 }))
    expect(block).toMatchObject({ kind: 'rows', note: skippedNote(2), head: hitHeadText(1) })
  })

  it('没命中且没跳过 ⇒ `正文里没有匹配「q」的内容`（旧页 :1277）', () => {
    const block = searchBlockOf(' foo ', state({ phase: 'rows' }))
    expect(block).toEqual({ kind: 'empty', note: null, emptyText: emptyBodyText('foo') })
  })

  it('没命中但有跳过 ⇒ 说明行 + `（未检索到可用的正文命中）`（旧页 :1277 else）', () => {
    const block = searchBlockOf('foo', state({ phase: 'rows', skipped: 1 }))
    expect(block).toEqual({ kind: 'empty', note: skippedNote(1), emptyText: NO_USABLE_HITS_TEXT })
  })

  it('openPayloadOf：只管 file+seq（旧页 subscribe(hit.file, hit.seq)）', () => {
    expect(openPayloadOf({ ...hit, file: 's-9.jsonl', seq: 12 })).toEqual({ file: 's-9.jsonl', seq: 12 })
  })
})
