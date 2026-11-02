import { describe, expect, it } from 'vitest'

import { browseRows, candidateRows, searchModeOf, splitBrowseQuery } from '../../src/dock/search.ts'
import type { DockDirEntry, DockRefCandidate } from '../../src/dock/types.ts'

/**
 * 文件页按名搜索的两条通道（旧页 `page.js:6980-7060` 实测行为）：
 * ① 无斜杠 ⇒ `/refs?query=`（与 @ 引用同引擎），顺序**保持服务端打分**，客户端不重排；
 * ② 有斜杠 ⇒ `/files?path=<前缀>` 单层列出 + 客户端片段过滤，目录在前、点目录继续下钻。
 */
describe('文件搜索：通道选择与行拆解', () => {
  it('★ 查询含不含斜杠决定走哪条通道（空词回树）', () => {
    expect(searchModeOf('')).toBe('tree')
    expect(searchModeOf('   ')).toBe('tree')
    expect(searchModeOf('a')).toBe('refs')
    expect(searchModeOf('a/b')).toBe('browse')
    expect(searchModeOf('a/')).toBe('browse')
    expect(searchModeOf('/')).toBe('browse')
    expect(searchModeOf('  a  '), '裁剪首尾空白后再判').toBe('refs')
  })

  it('★ 浏览通道拆词：斜杠前是目录、斜杠后是片段', () => {
    expect(splitBrowseQuery('a/b/c')).toEqual({ dir: 'a/b', fragment: 'c' })
    expect(splitBrowseQuery('a/')).toEqual({ dir: 'a', fragment: '' })
    expect(splitBrowseQuery('/')).toEqual({ dir: '', fragment: '' })
    expect(splitBrowseQuery('nope')).toEqual({ dir: '', fragment: 'nope' })
  })

  it('★ /refs 候选 → 行：名字、目录前缀、目录带尾斜杠、下钻词（顺序不重排）', () => {
    const candidates: DockRefCandidate[] = [
      { path: 'a/b/c.ts', kind: 'file' },
      { path: 'src', kind: 'directory' },
    ]
    expect(candidateRows(candidates)).toEqual([
      { path: 'a/b/c.ts', name: 'c.ts', isDir: false, dirPrefix: 'a/b/', drill: '' },
      { path: 'src', name: 'src/', isDir: true, dirPrefix: '', drill: 'src/' },
    ])
    expect(candidateRows([{ path: 'z.ts' }]), '缺 kind 当文件').toEqual([
      { path: 'z.ts', name: 'z.ts', isDir: false, dirPrefix: '', drill: '' },
    ])
    expect(candidateRows([])).toEqual([])
  })

  it('★ 浏览通道：片段过滤大小写不敏感、目录在前、名字序、目录行带下钻词', () => {
    const entries: DockDirEntry[] = [
      { name: 'y.md', type: 'file' },
      { name: 'X.ts', type: 'file' },
      { name: 'dir2', type: 'directory' },
      { name: 'Dir', type: 'directory' },
    ]
    const rows = browseRows(entries, 'pkg', '')
    expect(rows.map((row) => row.name)).toEqual(['Dir/', 'dir2/', 'X.ts', 'y.md'])
    expect(rows[0]).toEqual({ path: 'pkg/Dir', name: 'Dir/', isDir: true, dirPrefix: 'pkg/', drill: 'pkg/Dir/' })
    expect(rows[1]).toEqual({ path: 'pkg/dir2', name: 'dir2/', isDir: true, dirPrefix: 'pkg/', drill: 'pkg/dir2/' })
    expect(rows[2]).toEqual({ path: 'pkg/X.ts', name: 'X.ts', isDir: false, dirPrefix: 'pkg/', drill: '' })
    expect(browseRows(entries, 'pkg', 'y').map((row) => row.name), '片段过滤').toEqual(['y.md'])
    expect(browseRows(entries, 'pkg', 'DIR').map((row) => row.name), '大小写不敏感').toEqual(['Dir/', 'dir2/'])
    expect(browseRows(entries, '', 'z').map((row) => row.dirPrefix), '根目录没有前缀').toEqual([])
  })
})
