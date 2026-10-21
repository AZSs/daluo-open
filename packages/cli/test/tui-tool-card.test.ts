import { describe, expect, it } from 'vitest'

import { contentLines, diffKindOf, foldRows, looksLikeDiff, TOOL_FOLD_LINES, toolCardRows } from '../src/tui/tool-card.ts'

/**
 * 工具卡正文的**纯函数**判据（spec/tui.md 刀13）。
 *
 * 这一片盯的是三件事：
 * ① **折叠**：超 5 行**头尾都留**（刀91）、中间**如实报出还剩几行**（不是默默截掉）——尾巴那几个
 *    字符是 `FAIL` / `AssertionError` 落脚的地方，只留头等于把结论丢掉；
 * ② **不误染**：只有整段像统一 diff（有 `@@` 块头）才给 `+`/`-` 上色——markdown 列表、表格横线、
 *    `--flag` 参数这些日常输出必须一律 `plain`（否则满屏红绿，比不画还糟）；
 * ③ **空预览零行**：卡片行数是布局的输入，多一行空串会把消息区挤歪。
 */
describe('刀13 工具卡正文（纯函数）', () => {
  const 长 = Array.from({ length: 12 }, (_, i) => `LINE-${i + 1}`).join('\n')

  it('★ 折叠：头 2 行 + 一行「还剩 7 行」+ **尾 3 行**（结论在末尾，刀91）', () => {
    const rows = toolCardRows(长, false)
    expect(rows.map((r) => r.text)).toEqual(['LINE-1', 'LINE-2', `… 还有 7 行（Ctrl+O 展开）`, 'LINE-10', 'LINE-11', 'LINE-12'])
    expect(rows[2]!.kind, '提示行不是正文（`more` 单独一类）').toBe('more')
    expect(rows.filter((r) => r.kind === 'more'), '只有一行提示，且它在中间').toHaveLength(1)
  })

  it('★ 折叠态**总行数**仍是 foldLines + 1（消息区的高度算式不为它变）', () => {
    expect(toolCardRows(长, false)).toHaveLength(TOOL_FOLD_LINES + 1)
    expect(toolCardRows(长, false).length, '与只留头那版同高').toBe(6)
  })

  it('★ 展开：12 行全给，一个折叠提示都不留', () => {
    const rows = toolCardRows(长, true)
    expect(rows.map((r) => r.text)).toEqual(Array.from({ length: 12 }, (_, i) => `LINE-${i + 1}`))
    expect(rows.some((r) => r.kind === 'more')).toBe(false)
  })

  it(`正好 ${TOOL_FOLD_LINES} 行 / 更少：不折（折了反而多一行提示，是负收益）`, () => {
    const 五行 = 'a\nb\nc\nd\ne'
    expect(toolCardRows(五行, false)).toHaveLength(5)
    expect(toolCardRows('a', false).map((r) => r.text)).toEqual(['a'])
  })

  it('空预览 ⇒ 零行（不是一行空串）', () => {
    expect(toolCardRows('', false)).toEqual([])
    expect(toolCardRows('   \n  ', false)).toEqual([])
    expect(toolCardRows('\n\n', true)).toEqual([])
  })

  it('只裁**末尾**空行：中间的空行是内容（代码块/段落之间），必须留着', () => {
    expect(toolCardRows('a\n\nb\n\n\n', false).map((r) => r.text)).toEqual(['a', '', 'b'])
  })

  it('CRLF 归一：`\\r\\n` 不当行内字符（否则每行尾带个 \\r，宽度全错）', () => {
    expect(toolCardRows('a\r\nb\r\n', false).map((r) => r.text)).toEqual(['a', 'b'])
  })

  describe('diff 只认 `@@` 块头（不误染的那道闸）', () => {
    it('没有 `@@` ⇒ 一概 plain，哪怕行首全是 +/-', () => {
      const 假的 = ['--- a.txt', '+++ b.txt', '- 一', '+ 二', '--flag=x', '1 - 2']
      expect(looksLikeDiff(假的)).toBe(false)
      expect(假的.map((l) => diffKindOf(l, looksLikeDiff(假的)))).toEqual(Array(6).fill('plain'))
    })

    it('有 `@@` ⇒ 块头 cyan、`+`/`-` 上色，文件头 `+++`/`---` 仍是 plain', () => {
      const 真 = ['--- a.txt', '+++ b.txt', '@@ -1,2 +1,3 @@', '- 一', '+ 二', ' 上下文']
      const 是diff = looksLikeDiff(真)
      expect(是diff).toBe(true)
      expect(真.map((l) => diffKindOf(l, 是diff))).toEqual(['plain', 'plain', 'hunk', 'del', 'add', 'plain'])
    })

    it('`@@` 在行中/行尾不算块头（正文里提到「@@ -1 +1 @@」不当成 diff 头）', () => {
      expect(looksLikeDiff(['这里写了 @@ -1 +1 @@ 这段'])).toBe(false)
    })
  })

  // 刀15 起思维链共用这把折叠尺子（阈值不同、不上 diff 色）——共用件就得有自己的判据，
  // 否则「换了个阈值的调用方」只能靠屏上那几行去反推。
  describe('折叠加归一（刀15 起思维链共用）', () => {
    it('`contentLines`：CRLF 归一、只裁末尾空行、空正文零行', () => {
      expect(contentLines('a\r\nb\n\n')).toEqual(['a', 'b'])
      expect(contentLines('  \n ')).toEqual([])
    })

    it('`foldRows` 的阈值是**参数**：同一段文本按 3 折与按 5 折给不同的行数', () => {
      const 行 = ['1', '2', '3', '4', '5', '6']
      // 头 ⌊n/2⌋、尾 ⌈n/2⌉（刀91：头少尾多）
      expect(foldRows(行, false, 3)).toEqual(['1', '… 还有 3 行（Ctrl+O 展开）', '5', '6'])
      expect(foldRows(行, false, 5)).toEqual(['1', '2', '… 还有 1 行（Ctrl+O 展开）', '4', '5', '6'])
      expect(foldRows(行, true, 3)).toEqual(行)
    })

    it('不超阈值就不折（折了反而多一行提示，是负收益）', () => {
      expect(foldRows(['1', '2', '3'], false, 3)).toEqual(['1', '2', '3'])
      expect(foldRows([], false, 3)).toEqual([])
    })
  })
})
