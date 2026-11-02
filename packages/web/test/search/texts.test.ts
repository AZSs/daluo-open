import { describe, expect, it } from 'vitest'

import {
  NO_SESSIONS_TEXT,
  NO_USABLE_HITS_TEXT,
  SEARCH_DEBOUNCE_MS,
  SEARCH_LOADING_TEXT,
  emptyBodyText,
  failedText,
  hitHeadText,
  hitMetaText,
  hitTitle,
  isSearchQueryEmpty,
  skippedNote,
  titleEmptyText,
  unavailableText,
} from '../../src/search/texts.ts'
import type { SearchHit } from '../../src/search/types.ts'

/**
 * 文案判据：**逐字对齐旧页**（`git show HEAD~1:packages/server/src/ui/page.js`，
 * 区段 `:1247-1289`/`:1547-1551`）。这些句子是用户判断「搜过没有」的唯一依据，
 * 差一个字都可能变成另一种意思（例如把「读不到」吞掉）。
 */
function hit(overrides: Partial<SearchHit>): SearchHit {
  return { file: 's-1.jsonl', seq: 3, role: 'user', snippet: '…x…', ...overrides }
}

describe('检索文案', () => {
  it('合并窗与加载态：250ms（旧页 :1269）、`检索中…`（React 侧新增）', () => {
    expect(SEARCH_DEBOUNCE_MS).toBe(250)
    expect(SEARCH_LOADING_TEXT).toBe('检索中…')
  })

  it('空查询判定：空/纯空白都算空（服务端对空 q 回 400，server.ts:1520）', () => {
    expect(isSearchQueryEmpty('')).toBe(true)
    expect(isSearchQueryEmpty('   ')).toBe(true)
    expect(isSearchQueryEmpty(' x ')).toBe(false)
  })

  it('空态/失败/跳过逐字：旧页 :1277、:1257、:1264、:1261', () => {
    expect(emptyBodyText('foo')).toBe('正文里没有匹配「foo」的内容')
    expect(NO_USABLE_HITS_TEXT).toBe('（未检索到可用的正文命中）')
    expect(unavailableText('boom')).toBe('内容检索不可用：boom')
    expect(unavailableText('500')).toBe('内容检索不可用：500')
    expect(failedText('Failed to fetch')).toBe('内容检索失败：Failed to fetch')
    expect(skippedNote(3)).toBe('3 个会话读不到，未参与检索')
  })

  it('表头/标题/元信息逐字：旧页 :1280、:1283、:1285', () => {
    expect(hitHeadText(2)).toBe('正文命中 2 条')
    expect(hitTitle(hit({ file: 's-9.jsonl', seq: 12 }))).toBe('s-9.jsonl 第 12 条')
    expect(hitMetaText(hit({ role: 'user' }))).toBe('s-1.jsonl · 第 3 条 · 用户')
    expect(hitMetaText(hit({ role: 'assistant' }))).toBe('s-1.jsonl · 第 3 条 · 助手')
  })

  it('标题本地筛的空态：旧页 :1551/:1617；真的没有会话：:1547', () => {
    expect(titleEmptyText('foo')).toBe('（标题里没有匹配「foo」的会话）')
    expect(NO_SESSIONS_TEXT).toBe('还没有会话——在下面提问就会创建第一个')
  })
})
