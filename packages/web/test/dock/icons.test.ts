import { describe, expect, it } from 'vitest'

import { codeArtOf, codeIconDataUri, codeIconLangOf, fileGlyph, fileIconKindOf, hasCodeArt, iconClassOf } from '../../src/dock/icon-model.ts'

/**
 * 文件图标判定（task-8 要求覆盖「文件类型判定」）：
 * 类别来自 `classifyIcon`（用户可见结果：目录 / 语言 / 传统类型），这里钉「类别 → 用哪套字形与
 * 哪个 CSS 色档」以及语言图标的 data URI 包装（CSP `img-src data:` 下唯一不拼 HTML 的画法）。
 */
describe('文件图标：类别 → 字形与色档', () => {
  it('★ 分类结果直通：目录 / 语言 / markdown / 图片 / 兜底', () => {
    expect(fileIconKindOf('src', true)).toBe('dir')
    expect(fileIconKindOf('a.ts')).toBe('code:typescript')
    expect(fileIconKindOf('main.py')).toBe('code:python')
    expect(fileIconKindOf('README.md')).toBe('markdown')
    expect(fileIconKindOf('logo.svg')).toBe('image')
    expect(fileIconKindOf('a.unknownext')).toBe('other')
    expect(fileIconKindOf('a.ts', true), '目录优先').toBe('dir')
  })

  it('★ 色档类名：目录 ft-dir、语言统一 ft-code、传统 ft-<类别>', () => {
    expect(iconClassOf('dir')).toBe('ft-dir')
    expect(iconClassOf('code:typescript')).toBe('ft-code')
    expect(iconClassOf('code:python')).toBe('ft-code')
    expect(iconClassOf('markdown')).toBe('ft-markdown')
    expect(iconClassOf('image')).toBe('ft-image')
    expect(iconClassOf('other')).toBe('ft-other')
  })

  it('★ 语言图标：data URI 包住冻结 artwork；没这门语言/不是语言档给 null', () => {
    expect(codeIconLangOf('code:typescript')).toBe('typescript')
    expect(codeIconLangOf('markdown')).toBe('')
    const uri = codeIconDataUri('code:typescript')
    expect(uri).not.toBeNull()
    expect(uri?.startsWith('data:image/svg+xml,')).toBe(true)
    const svg = decodeURIComponent(String(uri).slice('data:image/svg+xml,'.length))
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">')
    expect(svg).toContain(codeArtOf('typescript') ?? '不可能为空')
    expect(codeIconDataUri('markdown')).toBeNull()
    expect(codeIconDataUri('code:not-a-language')).toBeNull()
    expect(hasCodeArt('code:typescript')).toBe(true)
    expect(hasCodeArt('markdown')).toBe(false)
  })

  it('★ 传统字形表齐全（文件身 / 折角 / code 纹样）', () => {
    const glyph = fileGlyph()
    expect(glyph.body.length).toBeGreaterThan(0)
    expect(glyph.fold.length).toBeGreaterThan(0)
    expect(glyph.folder.length).toBeGreaterThan(0)
    expect(glyph.marks.code?.ds?.length ?? 0).toBeGreaterThan(0)
    expect(glyph.marks.markdown?.ds?.length ?? 0).toBeGreaterThan(0)
  })
})
