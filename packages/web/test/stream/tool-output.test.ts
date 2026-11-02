/**
 * 工具输出的形态判定判据（文本 / diff / ANSI 终端）。
 * 判定必须保守：认不出就是纯文本——不假装会高亮/上色。
 */
import { describe, expect, it } from 'vitest'

import { ansiView, looksLikeDiff, outputView } from '../../src/stream/tool-output.ts'

const DIFF = [
  'diff --git a/a.txt b/a.txt',
  'index 111..222 100644',
  '--- a/a.txt',
  '+++ b/a.txt',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old',
  '+new',
].join('\n')

describe('looksLikeDiff', () => {
  it('真 unified diff（含 diff --git 头）⇒ true', () => {
    expect(looksLikeDiff(DIFF)).toBe(true)
  })

  it('没有 diff --git 头，但 ---/+++/@@ 三件齐 ⇒ true（git log -p 片段）', () => {
    expect(looksLikeDiff(['--- a/x', '+++ b/x', '@@ -1 +1 @@', '-a', '+b'].join('\n'))).toBe(true)
  })

  it('只靠减号/列表 ⇒ false（不然日志正文全被当 diff）', () => {
    expect(looksLikeDiff('- 第一项\n- 第二项\n+ 加一项')).toBe(false)
    expect(looksLikeDiff('普通输出\n没有补丁头')).toBe(false)
  })

  it('只有 @@ 或只有一侧文件头 ⇒ false', () => {
    expect(looksLikeDiff('@@ -1,2 +1,2 @@\n-a\n+b')).toBe(false)
    expect(looksLikeDiff('--- a/x\n@@ -1 +1 @@')).toBe(false)
  })
})

describe('outputView', () => {
  it('空输出 ⇒ 纯文本（卡片画空 pre，不造装订线）', () => {
    expect(outputView('')).toEqual({ kind: 'text', text: '' })
  })

  it('带 SGR ⇒ ANSI 形态，段样式的语义来自 core（色号已解析成 #rrggbb）', () => {
    const view = outputView('\u001b[31m红\u001b[0m 素')
    expect(view.kind).toBe('ansi')
    if (view.kind !== 'ansi') return
    const flat = view.lines.flat()
    expect(flat.map((span) => span.text).join('')).toBe('红 素')
    // 红 → core 的语义 token（逐条照搬 dsh 的 8/16 色表）
    expect(flat[0]?.style.fg).toBe('var(--daluo-alias-state-error-primary)')
  })

  it('ANSI 优先于 diff：彩色输出的行不该被 diff 判定抢走', () => {
    const view = outputView(`\u001b[32m+new\u001b[0m\n${DIFF}`)
    expect(view.kind).toBe('ansi')
  })

  it('diff ⇒ 每行都过 core 的 diffLineRole（add/del/hunk/meta/context）', () => {
    const view = outputView(DIFF)
    expect(view.kind).toBe('diff')
    if (view.kind !== 'diff') return
    const roles = view.lines.map((line) => line.role)
    expect(roles).toContain('hunk')
    expect(roles).toContain('add')
    expect(roles).toContain('del')
    const oldLine = view.lines.find((line) => line.text === '-old')
    const newLine = view.lines.find((line) => line.text === '+new')
    expect(oldLine?.role).toBe('del')
    expect(newLine?.role).toBe('add')
  })

  it('普通文本 ⇒ 原样纯文本（不做任何重排）', () => {
    expect(outputView('第一行\n第二行')).toEqual({ kind: 'text', text: '第一行\n第二行' })
  })
})

describe('ansiView', () => {
  it('\\r 进度重放只留最终一行（core 的光标重放），不把每一步都画出来', () => {
    const lines = ansiView('下载 10%\r下载 55%\r下载 100%\n完成')
    expect(lines.map((line) => line.map((span) => span.text).join(''))).toEqual(['下载 100%', '完成'])
  })

  it('样式标志位（bold/dim/italic/underline/strike）原样带出，交给渲染层摆 CSS', () => {
    const lines = ansiView('\u001b[1m粗\u001b[0m \u001b[2m暗\u001b[0m \u001b[3m斜\u001b[0m \u001b[4m线\u001b[0m \u001b[9m删\u001b[0m')
    const styleOf = (text: string) => lines.flat().find((span) => span.text === text)?.style
    expect(styleOf('粗')?.bold).toBe(true)
    expect(styleOf('暗')?.dim).toBe(true)
    expect(styleOf('斜')?.italic).toBe(true)
    expect(styleOf('线')?.underline).toBe(true)
    expect(styleOf('删')?.strike).toBe(true)
  })
})
