/**
 * `@` 引用（`composer/refs.ts`）判据：
 * ① 只在**光标处**是 `@` token 时触发（多行输入只认当前行）；
 * ② 服务端回包三种键名都认，但只认数组；`directory`/`dir` 都映射成目录；
 * ③ 选中后的插入文本走 `core/ref.ts` 的 `formatMention`（带空格的路径加引号——旧页直接拼 `@path` 时那种提及读不回来）。
 */
import { describe, expect, it } from 'vitest'

import { formatMention } from '../../src/core/ref.ts'
import {
  cycleIndex,
  insertMention,
  lineBeforeCaret,
  mapRefCandidates,
  refTokenAt,
} from '../../src/composer/refs.ts'

describe('lineBeforeCaret', () => {
  it('多行输入只取光标所在那一行（之前的行不算）', () => {
    expect(lineBeforeCaret('第一行\n第二行 abc', 3)).toBe('第一行')
    expect(lineBeforeCaret('第一行\n第二行 abc', 12)).toBe('第二行 abc')
  })

  it('光标越界也夹回文本范围', () => {
    expect(lineBeforeCaret('abc', 99)).toBe('abc')
    expect(lineBeforeCaret('abc', -3)).toBe('')
  })
})

describe('refTokenAt', () => {
  it('行内 `@` + 无空白前缀是引用 token', () => {
    expect(refTokenAt('看下 @src/co', 10)).toEqual({ prefix: '@src/co', query: 'src/co', quoted: false })
  })

  it('引用必须紧贴光标：光标后还有字就不算（那是已经写完的提及）', () => {
    expect(refTokenAt('看下 @src/co 这个', 10)).toEqual({ prefix: '@src/co', query: 'src/co', quoted: false })
    expect(refTokenAt('看下 @src/co 这个', 15)).toBeUndefined()
  })

  it('引号形态保留引号前缀（路径带空格时用）', () => {
    expect(refTokenAt('看下 @"my dir/fi', 15)).toEqual({ prefix: '@"my dir/fi', query: 'my dir/fi', quoted: true })
  })

  it('没有 @ 或 @ 前面不是空白都不触发（邮箱不算提及）', () => {
    expect(refTokenAt('看下 src/co', 9)).toBeUndefined()
    expect(refTokenAt('mail@example.com', 16)).toBeUndefined()
  })
})

describe('mapRefCandidates：只认数组，三种键名都认', () => {
  it('服务端真形状 {candidates}：directory 映射成目录', () => {
    expect(
      mapRefCandidates({
        candidates: [
          { path: 'src', kind: 'directory' },
          { path: 'README.md', kind: 'file' },
        ],
        truncated: false,
      }),
    ).toEqual([
      { path: 'src', kind: 'directory' },
      { path: 'README.md', kind: 'file' },
    ])
  })

  it('RefHit 投影的 `dir` 也映射成目录，未知 kind 当文件', () => {
    expect(mapRefCandidates({ hits: [{ path: 'a', kind: 'dir' }, { path: 'b' }] })).toEqual([
      { path: 'a', kind: 'directory' },
      { path: 'b', kind: 'file' },
    ])
    expect(mapRefCandidates({ refs: [{ path: 'c', kind: 'file' }] })).toEqual([{ path: 'c', kind: 'file' }])
  })

  it('形状不对/空路径 ⇒ 空列表（不造候选）', () => {
    expect(mapRefCandidates(null)).toEqual([])
    expect(mapRefCandidates({})).toEqual([])
    expect(mapRefCandidates({ candidates: 'x' })).toEqual([])
    expect(mapRefCandidates({ candidates: [{ path: '' }, null, 3] })).toEqual([])
  })
})

describe('cycleIndex：↑↓ 在候选间循环', () => {
  it('未选中时向下从 0 开始、向上从末尾开始', () => {
    expect(cycleIndex(-1, 1, 3)).toBe(0)
    expect(cycleIndex(-1, -1, 3)).toBe(2)
  })

  it('首尾相接', () => {
    expect(cycleIndex(2, 1, 3)).toBe(0)
    expect(cycleIndex(0, -1, 3)).toBe(2)
  })

  it('空列表没有选中项', () => {
    expect(cycleIndex(-1, 1, 0)).toBe(-1)
    expect(cycleIndex(0, -1, 0)).toBe(-1)
  })
})

describe('insertMention：把光标前的 token 换成提及语法', () => {
  it('文件：插入 @路径，光标落在其后', () => {
    const token = refTokenAt('看下 @REA', 7)
    expect(token).toBeDefined()
    const result = insertMention('看下 @REA', 7, token ?? { prefix: '', query: '', quoted: false }, {
      path: 'README.md',
      kind: 'file',
    })
    expect(result).toEqual({ value: '看下 @README.md', caret: 13 })
  })

  it('目录补尾斜杠（继续往里打字）', () => {
    const token = refTokenAt('@sr', 3)
    const result = insertMention('@sr', 3, token ?? { prefix: '', query: '', quoted: false }, {
      path: 'src',
      kind: 'directory',
    })
    expect(result?.value).toBe('@src/')
    expect(result?.caret).toBe(5)
  })

  it('路径带空格用引号形态（旧页直接拼 @path 时这种提及读不回来）', () => {
    const token = refTokenAt('看 @"my fi', 9)
    const result = insertMention('看 @"my fi', 9, token ?? { prefix: '', query: '', quoted: false }, {
      path: 'my file.txt',
      kind: 'file',
    })
    expect(result?.value).toBe('看 @"my file.txt"')
  })

  it('语法表示不了就不插入（返回 undefined，不写读不回的提及）', () => {
    const result = insertMention('@x', 2, { prefix: '@x', query: 'x', quoted: false }, {
      path: 'bad"quote',
      kind: 'file',
    })
    expect(result).toBeUndefined()
  })

  it('插入结果与 core 的 formatMention 同源（不是这里另写一套）', () => {
    expect(formatMention({ path: 'a b.txt', kind: 'file' }, false)).toBe('@"a b.txt"')
  })
})
