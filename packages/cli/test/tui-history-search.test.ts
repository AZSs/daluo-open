/**
 * 反向历史搜索纯状态机（spec/tui.md 刀12）。
 *
 * 这里只钉**纯函数**的判据；「`Ctrl+R` 到底有没有变成那个状态」是交互层的事，
 * 由 `tui-interactive-e2e.test.ts` 的真 pty 用例管（那一层有多条 ink 归一化的坑）。
 */
import { describe, expect, it } from 'vitest'
import { editorFromText, editorText, insertPaste } from '../src/tui/editor.ts'
import {
  matchHistory, openSearch, searchCycle, searchErase, searchIndex, searchPreview, searchTyping,
} from '../src/tui/history-search.ts'

const 历史 = ['查缓存', '改一下 app.ts', '查缓存', 'git status']

describe('matchHistory：命中集（新 → 旧）', () => {
  it('子串命中，且**新 → 旧**', () => {
    expect(matchHistory(历史, '查')).toEqual(['查缓存']) // 两条「查缓存」去重后只剩一条
    expect(matchHistory(['a1', 'b', 'a2'], 'a')).toEqual(['a2', 'a1'])
  })

  it('大小写不敏感（用户记的是说过什么，不是当初的大小写）', () => {
    expect(matchHistory(['GIT status', 'npm test'], 'git')).toEqual(['GIT status'])
    expect(matchHistory(['npm test'], 'NPM')).toEqual(['npm test'])
  })

  it('命中在中间也算（不是前缀匹配）', () => {
    expect(matchHistory(['改一下 app.ts'], 'app')).toEqual(['改一下 app.ts'])
  })

  it('相同文本只留最新一条（否则同一句话问八遍要翻八次）', () => {
    expect(matchHistory(['查缓存', 'x', '查缓存'], '查')).toEqual(['查缓存'])
  })

  it('空查询 / 纯空白查询 ⇒ 没有命中集（不预览任何东西）', () => {
    expect(matchHistory(历史, '')).toEqual([])
    expect(matchHistory(历史, '   ')).toEqual([])
  })

  it('查询两端的空白不参与匹配（输入是随手敲的）', () => {
    expect(matchHistory(['  查 缓存', '别的'], ' 查 ')).toEqual(['  查 缓存'])
  })

  it('没有历史 / 没有命中 ⇒ 空集', () => {
    expect(matchHistory([], 'a')).toEqual([])
    expect(matchHistory(历史, 'zzz')).toEqual([])
  })
})

describe('游标与预览', () => {
  it('开搜索：查询为空、游标 0、**草稿原样带着**', () => {
    const 草稿 = editorFromText('写到一半')
    const s = openSearch(草稿)
    expect(s.query).toBe('')
    expect(s.idx).toBe(0)
    expect(s.draft).toBe(草稿)
    expect(searchPreview(s, 历史)).toBeUndefined() // 刚开搜索不该把草稿换成历史最后一条
  })

  it('草稿带折叠粘贴块时：存的是**状态**，取消后展开仍然是原文', () => {
    // 这是「存状态不存文本」的判据：只存文本再还原会丢掉 `pastes` 表，
    // 取消搜索后一提交就把 `[粘贴 #1 +12 行]` 原样发给模型。
    const 大段 = Array.from({ length: 12 }, (_, i) => `P${i + 1}`).join('\n')
    const 草稿 = insertPaste(editorFromText(''), 大段)
    expect(editorText(草稿), '草稿里是个占位符').toContain('[粘贴 #1 +12 行]')
    const s = openSearch(草稿)
    expect(searchPreview(s, 历史)).toBeUndefined()
    expect(s.draft).toBe(草稿) // 引用级相同：调用方直接 `setEditor(s.draft)` 就行
  })

  it('敲字符：查询追加、游标**回到第 0 条**（换词就是从最新重新找）', () => {
    let s = openSearch(editorFromText(''))
    s = searchTyping(s, '改')
    expect(s.query).toBe('改')
    s = searchCycle(s, 2, 1)
    expect(s.idx).toBe(1)
    s = searchTyping(s, '一')
    expect(s.query).toBe('改一')
    expect(s.idx).toBe(0)
    expect(searchPreview(s, 历史)).toBe('改一下 app.ts')
  })

  it('退格：删最后一个字符、游标回 0（退成空查询 ⇒ 无预览）', () => {
    let s = searchTyping(openSearch(editorFromText('')), '查')
    s = searchErase(s)
    expect(s.query).toBe('')
    expect(s.idx).toBe(0)
    expect(searchPreview(s, 历史)).toBeUndefined()
  })

  it('一次来多字符也照收（终端的一个 data chunk ≠ 一个键）；换行折成空格（搜索行只有一行）', () => {
    const s = searchTyping(openSearch(editorFromText('')), '缓存')
    expect(s.query, '中文一次来两三个字是常态，不能只取第一个字符').toBe('缓存')
    expect(searchPreview(s, 历史)).toBe('查缓存')
    expect(searchTyping(s, ' 查\n缓存\n').query, '折成空格，别把那一行撑成两行').toBe('缓存 查 缓存 ')
  })

  it('换一条：`delta` 正往更早、负往更近；**到头夹住、不绕圈**', () => {
    const base = { ...openSearch(editorFromText('')), query: '查' }
    const 总 = 2
    expect(searchIndex(searchCycle(base, 总, 1), 总)).toBe(1)
    expect(searchIndex(searchCycle(searchCycle(base, 总, 1), 总, 1), 总), '到更早那头就夹住').toBe(1)
    const 到早 = searchCycle(base, 总, 1)
    expect(searchIndex(searchCycle(到早, 总, -1), 总)).toBe(0)
    expect(searchIndex(searchCycle(base, 总, -1), 总), '到最新那头也夹住').toBe(0)
  })

  it('命中集为空时：游标一律 0（不让状态里那个越界的 idx 漏出去）', () => {
    const s = { ...openSearch(editorFromText('')), query: 'zzz', idx: 3 }
    expect(searchIndex(s, 0)).toBe(0)
    expect(searchIndex(searchCycle(s, 0, 1), 0)).toBe(0)
    expect(searchPreview(s, 历史)).toBeUndefined()
  })

  it('命中集变短时读的是**夹过的**游标（状态里的 idx 只是意向）', () => {
    const s = { ...openSearch(editorFromText('')), query: '查', idx: 1 }
    expect(searchIndex(s, 2)).toBe(1)
    expect(searchIndex(s, 1), '只剩一条时读到的是第 0 条，而不是空').toBe(0)
    expect(searchPreview(s, ['只有一条查'])).toBe('只有一条查')
  })
})
