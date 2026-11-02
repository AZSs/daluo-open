import { describe, expect, it } from 'vitest'

import { parseSearchResponse } from '../../src/search/parse.ts'

/**
 * 回包解析判据（`GET /search`，`packages/server/src/server.ts:1511-1536`）：
 * 能认 ⇒ 结构；认不出 ⇒ `null`（调用方按失败报）。**绝不**把坏形状退化成「没有命中」——
 * 那正是把「不知道」说成「确实没有」（旧页 `page.js:1277` 的空态句会被读成事实）。
 */
const goodHit = {
  file: 's-1.jsonl',
  seq: 3,
  ts: '2026-11-02T09:00:00.000Z',
  role: 'user',
  snippet: '…hello world…',
  score: 5,
}

describe('parseSearchResponse', () => {
  it('完整回包：hits 逐字段保留，filesScanned/skipped 原样', () => {
    const parsed = parseSearchResponse({
      hits: [goodHit, { ...goodHit, file: 's-2.jsonl', seq: 9, role: 'assistant', snippet: '' }],
      filesScanned: 7,
      skipped: ['broken.jsonl'],
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.hits.length).toBe(2)
    expect(parsed?.hits[0]?.file).toBe('s-1.jsonl')
    expect(parsed?.hits[0]?.seq).toBe(3)
    expect(parsed?.hits[0]?.role).toBe('user')
    expect(parsed?.filesScanned).toBe(7)
    expect(parsed?.skipped).toEqual(['broken.jsonl'])
  })

  it('不是对象 / 没有 hits 数组 ⇒ null（按失败报，不许当空命中）', () => {
    expect(parseSearchResponse(null)).toBeNull()
    expect(parseSearchResponse('nope')).toBeNull()
    expect(parseSearchResponse({})).toBeNull()
    expect(parseSearchResponse({ hits: 'nope' })).toBeNull()
  })

  it('非空 hits 数组但一条都认不出 ⇒ null（回包坏了，不是没有命中）', () => {
    expect(parseSearchResponse({ hits: [{}, { seq: 1 }, null] })).toBeNull()
  })

  it('逐条清洗坏命中：缺 file/seq 的丢掉，其余保留', () => {
    const parsed = parseSearchResponse({
      hits: [goodHit, { file: '', seq: 2 }, { file: 's-3.jsonl', seq: 'oops' }, { file: 's-4.jsonl', seq: 4 }],
    })
    expect(parsed?.hits.map((hit) => hit.file)).toEqual(['s-1.jsonl', 's-4.jsonl'])
  })

  it('role 只有 user 算用户，其余按旧页口径落 assistant（page.js:1285）', () => {
    const parsed = parseSearchResponse({
      hits: [{ file: 's.jsonl', seq: 1, role: 'user' }, { file: 's.jsonl', seq: 2, role: 'weird' }],
    })
    expect(parsed?.hits.map((hit) => hit.role)).toEqual(['user', 'assistant'])
  })

  it('缺省字段补安全值：snippet 非串补空串、filesScanned 非数补 0、skipped 过滤非串', () => {
    const parsed = parseSearchResponse({
      hits: [{ file: 's.jsonl', seq: 1 }],
      filesScanned: 'many',
      skipped: ['a.jsonl', 3, '', null, 'b.jsonl'],
    })
    expect(parsed?.hits[0]?.snippet).toBe('')
    expect(parsed?.filesScanned).toBe(0)
    expect(parsed?.skipped).toEqual(['a.jsonl', 'b.jsonl'])
  })

  it('空 hits 是合法回包（确实没有命中）', () => {
    const parsed = parseSearchResponse({ hits: [], filesScanned: 0, skipped: [] })
    expect(parsed).not.toBeNull()
    expect(parsed?.hits).toEqual([])
  })
})
