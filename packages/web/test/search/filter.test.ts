import { describe, expect, it } from 'vitest'

import { filterByTitle, titleMatches } from '../../src/search/filter.ts'

/**
 * 标题/文件名**本地即时筛**判据（旧页公式：`page.js:1548-1550`/`:1612-1614`
 * `(name + ' ' + (title||'')).toLowerCase().indexOf(q.toLowerCase()) >= 0`）。
 *
 * 这一路是「一个框两件事」的一半：标题匹配在本地即时出结果，正文命中走服务端 `/search`。
 */
const rows = [
  { name: 's-1.jsonl', title: '修 Web 侧栏' },
  { name: 's-2.jsonl', title: '部署脚本' },
  { name: 's-3.jsonl' },
]

describe('本地标题/文件名筛', () => {
  it('空查询放行一切', () => {
    expect(rows.filter((row) => titleMatches(row, ''))).toHaveLength(3)
    expect(rows.filter((row) => titleMatches(row, '   '))).toHaveLength(3)
  })

  it('按 filename 命中', () => {
    expect(rows.filter((row) => titleMatches(row, 's-2'))).toEqual([rows[1]])
  })

  it('按 title 命中（大小写不敏感）', () => {
    expect(rows.filter((row) => titleMatches(row, 'WEB'))).toEqual([rows[0]])
  })

  it('name 与 title 之间的分隔不连词（旧页是拼成 `name title` 后整体 contains）', () => {
    // 「1.jsonl 修」跨了 name/title 边界：旧页公式会命中（拼成一个串），这是既有行为，照抄。
    expect(rows.filter((row) => titleMatches(row, '1.jsonl 修'))).toEqual([rows[0]])
  })

  it('没有匹配', () => {
    expect(rows.filter((row) => titleMatches(row, '不存在'))).toEqual([])
  })

  it('filterByTitle：空查询返回新数组且顺序不变；有查询只留命中', () => {
    const all = filterByTitle(rows, '')
    expect(all).toEqual(rows)
    expect(all).not.toBe(rows)
    expect(filterByTitle(rows, '部署')).toEqual([rows[1]])
  })
})
