import { describe, expect, it } from 'vitest'

import { 下载链接 } from '../src/downloadLink.ts'

/**
 * 预览栏的「下载」（`T-02`）：交付给用户的产物要能真拿走。
 * 钉两件：路径要 encode（不然 `?`/`#`/空格会把 query 拆坏）、`download` 只给文件名。
 */
describe('下载链接（T-02）', () => {
  it('★ 普通路径：href 走 /file/raw 并 encode；download 只取 basename', () => {
    expect(下载链接('out/report.md')).toEqual({ href: '/file/raw?path=out%2Freport.md', download: 'report.md' })
  })

  it('★ 带空格 / 井号 / 问号 / 中文的路径不许把 query 拆坏', () => {
    expect(下载链接('a b/#1?.md').href).toBe('/file/raw?path=a%20b%2F%231%3F.md')
    expect(下载链接('目录/产物.xlsx').download).toBe('产物.xlsx')
  })

  it('★ 空路径 / 全斜杠：download 退回 `file`（不给空串）', () => {
    expect(下载链接('').download).toBe('file')
    expect(下载链接('///').download).toBe('file')
  })
})
