import { describe, expect, it } from 'vitest'

import { ApiError } from '../../src/lib/api.ts'
import {
  IMAGE_PREVIEW_NOTE,
  canLoadMore,
  fileExtOf,
  humanSize,
  mergePreviewText,
  nextOffsetOf,
  normalizePage,
  previewFailureOf,
  previewLinesOf,
  previewModeOf,
  previewStatusOf,
  splitPreviewPath,
} from '../../src/dock/preview.ts'

/**
 * 预览页的纯逻辑（task-8 要求覆盖「预览类型选择 text/markdown/image/binary」）：
 * 服务端错误码先说、扩展名后说；`not-text` 与 `payload-too-large` 是两句不同的话；
 * 分页状态行逐字对齐旧页（`已到第 N 行，还有更多` / `（文件末尾）`）。
 */
describe('预览：文件类型 → 渲染方式', () => {
  it('★ 扩展名与路径拆分', () => {
    expect(fileExtOf('src/a.TS')).toBe('ts')
    expect(fileExtOf('README')).toBe('')
    expect(fileExtOf('a/b.tar.gz')).toBe('gz')
    expect(fileExtOf('a/b/.gitignore')).toBe('gitignore')
    expect(splitPreviewPath('a/b/c.md')).toEqual({ dir: 'a/b/', name: 'c.md' })
    expect(splitPreviewPath('c.md')).toEqual({ dir: '', name: 'c.md' })
  })

  it('★ markdown / 图片 / 其余文本', () => {
    expect(previewModeOf('README.md')).toBe('markdown')
    expect(previewModeOf('docs/a.markdown')).toBe('markdown')
    expect(previewModeOf('docs/a.mdx')).toBe('markdown')
    expect(previewModeOf('img/logo.png')).toBe('image')
    expect(previewModeOf('img/photo.JPG')).toBe('image')
    expect(previewModeOf('a/b.txt')).toBe('text')
    expect(previewModeOf('a/b.ts')).toBe('text')
    expect(previewModeOf('a/b.bin')).toBe('text')
    expect(previewModeOf('img/logo.svg'), 'svg 是文本，服务端读得到 ⇒ 走文本预览').toBe('text')
  })

  it('★ 失败码优先于扩展名：not-text ⇒ 二进制兜底；payload-too-large ⇒ 太大', () => {
    expect(previewModeOf('a/b.png', 'not-text')).toBe('binary')
    expect(previewModeOf('README.md', 'not-text')).toBe('binary')
    expect(previewModeOf('a/b.ts', 'payload-too-large')).toBe('too-large')
    expect(previewModeOf('a/b.ts', 'not-directory')).toBe('text')
  })

  it('★ 失败文案带服务端 code，两个特殊码各补一句为什么', () => {
    const binary = previewFailureOf(new ApiError('不是 UTF-8', 415, 'not-text'))
    expect(binary.code).toBe('not-text')
    expect(binary.text).toContain('不是 UTF-8')
    expect(binary.text).toContain('not-text')
    expect(binary.text).toContain('不替换字节')

    const large = previewFailureOf(new ApiError('一页超过上限', 413, 'payload-too-large'))
    expect(large.code).toBe('payload-too-large')
    expect(large.text).toContain('payload-too-large')
    expect(large.text).toContain('服务端拒绝')

    expect(previewFailureOf(new Error('boom'))).toEqual({ text: '读不到：boom', code: '' })
    expect(previewFailureOf('x'), '非 Error 也收敛成字符串').toEqual({ text: '读不到：x', code: '' })
  })

  it('★ 图片档有据的说明（没有字节端点，不画图）', () => {
    expect(IMAGE_PREVIEW_NOTE).toContain('服务端读面只回文本')
    expect(IMAGE_PREVIEW_NOTE).toContain('没有回吐原始字节的端点')
  })
})

describe('预览：分页与状态行', () => {
  it('★ 字节数短写（旧页 humanSize 逐字）', () => {
    expect(humanSize(0)).toBe('0B')
    expect(humanSize(1023)).toBe('1023B')
    expect(humanSize(1024)).toBe('1KB')
    expect(humanSize(1536)).toBe('2KB')
    expect(humanSize(1048576)).toBe('1.0MB')
    expect(humanSize(1572864)).toBe('1.5MB')
  })

  it('★ 行拆分 / 合并 / 下一页偏移', () => {
    expect(previewLinesOf('')).toEqual([])
    expect(previewLinesOf('a\nb')).toEqual(['a', 'b'])
    expect(previewLinesOf('a\n')).toEqual(['a', ''])
    expect(mergePreviewText('', 'a')).toBe('a')
    expect(mergePreviewText('a', 'b')).toBe('a\nb')
    expect(mergePreviewText('a', '')).toBe('a')
    expect(nextOffsetOf({ offset: 1, lines: 10 })).toBe(11)
    expect(nextOffsetOf({})).toBe(1)
    expect(canLoadMore({ offset: 1, lines: 10, eof: false })).toBe(true)
    expect(canLoadMore({ offset: 1, lines: 10, eof: true })).toBe(false)
    expect(canLoadMore({ offset: 1, lines: 0, eof: false }), '一行没读到 ⇒ 没有更多').toBe(false)
  })

  it('★ 分页状态行：还有更多 / 文件末尾 / 没有更多了（带字节数）', () => {
    expect(previewStatusOf({ bytes: 2048, offset: 1, lines: 10 })).toBe('2KB · 已到第 10 行，还有更多')
    expect(previewStatusOf({ bytes: 2048, offset: 1, lines: 10, eof: true })).toBe('2KB · 已到第 10 行（文件末尾）')
    expect(previewStatusOf({ bytes: 0, offset: 1, lines: 0, eof: true })).toBe('0B · 没有更多行了')
    expect(previewStatusOf({ offset: 21, lines: 5 })).toBe('已到第 25 行，还有更多')
  })

  it('★ 响应归一：缺字段收敛成合法分页形状', () => {
    expect(normalizePage(null)).toEqual({ offset: 1, lines: 0, eof: true, text: '' })
    expect(normalizePage({ text: 'a\nb', lines: 2, offset: 1, eof: false, bytes: 4 })).toEqual({
      offset: 1,
      lines: 2,
      eof: false,
      bytes: 4,
      text: 'a\nb',
    })
    expect(normalizePage({})).toEqual({ offset: 1, lines: 0, eof: false })
  })
})
