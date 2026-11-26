import { describe, expect, it } from 'vitest'

import { DARK } from '../src/tui/theme.ts'
import { 折行带图 } from '../src/tui/layout.ts'
import { renderMarkdownToAnsi, renderMarkdownToAnsiWithWrap, 续行哨兵 } from '../src/tui/markdown.ts'
import { bodyLines, bodyLinesWithWrap, emptyTui, finishAssistant, pushSystem, pushToolCall, resolveTool, submitUser, 屏幕缓存统计 } from '../src/tui/screen.ts'
import { 选中文本, type 选区 } from '../src/tui/selection.ts'

/**
 * **折行位图**（`U-02` 阶段 2，`spec/tui-render-layer.md`）。判据钉的是四条「已知代价」**不再发生**，
 * 以及位图与行**同长同源**（分开算必然漂）。
 */
describe('折行位图本身（AC-1 / AC-6）', () => {
  it('[AC-1] ★ 折成 3 行 ⇒ `[true, true, false]`；没折 ⇒ `[false]`', () => {
    const r = 折行带图('aaaaa', 2)
    expect(r.行s.length).toBe(3)
    expect(r.折了).toEqual([true, true, false])
    expect(折行带图('ab', 10)).toEqual({ 行s: ['ab'], 折了: [false] })
  })

  it('[AC-1] ★ 末尾恒 false（后面没有行了）', () => {
    const r = 折行带图('abcdef', 3)
    expect(r.折了.at(-1)).toBe(false)
  })

  it('[AC-6] ★ `wrapAnsiToWidth` 的按词折也标出来（英文长句断在空格处）', () => {
    const { ansi, 折了 } = renderMarkdownToAnsiWithWrap('hello world again', DARK, 12)
    expect(ansi.split('\n').length).toBeGreaterThan(1)
    expect(折了.filter(Boolean).length, '至少有一处折行').toBeGreaterThan(0)
  })
})

describe('哨兵不外泄（AC-7）', () => {
  it('[AC-7] ★ `renderMarkdownToAnsi` 的产物里**不含**哨兵（带宽容路径）', () => {
    const ansi = renderMarkdownToAnsi('一段足够长的中文正文用来触发按列折行并且每行都会撑满内容宽', DARK, 20)
    expect(ansi).not.toContain(续行哨兵)
  })

  it('[AC-7] ★ `bodyLines`（带宽）里也不含哨兵', () => {
    const m = finishAssistant(submitUser(emptyTui(), '问'), '这是一段足够长的中文回复用来触发按列折行并且撑满内容宽度继续写下去')
    for (const l of bodyLines(m, DARK, 24)) expect(l).not.toContain(续行哨兵)
  })
})

describe('位图与行同长同源（AC-2）', () => {
  it('[AC-2] ★ `bodyLinesWithWrap().行s` 与 `bodyLines()` **逐字相同且同引用**', () => {
    const m = finishAssistant(submitUser(emptyTui(), '问'), '答')
    const a = bodyLinesWithWrap(m, DARK, 40)
    const b = bodyLines(m, DARK, 40)
    expect(a.行s).toEqual(b)
    expect(a.折了.length).toBe(a.行s.length)
  })

  it('[AC-2] ★ 多条目（含系统旁白）时也同长', () => {
    let m = finishAssistant(submitUser(emptyTui(), '问'), '答')
    m = pushSystem(m, '/status：一切正常')
    for (const 宽 of [20, 40, 80]) {
      const r = bodyLinesWithWrap(m, DARK, 宽)
      expect(r.折了.length, `宽 ${String(宽)}`).toBe(r.行s.length)
    }
  })
})

describe('四条代价不再发生（AC-3 / AC-4 / AC-8）', () => {
  const 取 = (m: ReturnType<typeof emptyTui>, 宽: number): { 行s: string[]; 折了: boolean[] } => bodyLinesWithWrap(m, DARK, 宽)

  it('[AC-3] ★ 恰好满宽的**硬换行**不再被合并（复制出来的还是两段）', () => {
    const 段 = '一二三四五' // 5 个 CJK = 10 列
    const m = finishAssistant(submitUser(emptyTui(), '问'), `${段}\n下一段`)
    const { 行s, 折了 } = 取(m, 20)
    const 起 = 行s.findIndex((l) => l.includes('一二三四五'))
    expect(起).toBeGreaterThanOrEqual(0)
    // 「下一段」那一行**不是**续行（位图 false）
    const 下行 = 行s.findIndex((l) => l.includes('下一段'))
    expect(折了[下行 - 1], '硬换行 ⇒ 上一位图必须 false').toBe(false)
    const sel: 选区 = { 锚: { row: 起, col: 0 }, 焦: { row: 下行, col: 99 } }
    expect(选中文本(sel, 行s, 20, undefined, 折了)).toContain('一二三四五\n')
  })

  it('[AC-4] ★ 代码块内容行**不合并**（边框不会被拼进句子）', () => {
    // **长代码行**（必须真的在代码块里折开）——短行折不动，那条判据就测不到东西
    const 长 = `const 值 = ${'x'.repeat(60)}`
    const m = finishAssistant(submitUser(emptyTui(), '问'), `前文\n\n\`\`\`ts\n${长}\nconst b = 2\n\`\`\`\n`)
    const { 行s, 折了 } = 取(m, 30)
    const 起 = 行s.findIndex((l) => l.includes('const 值 = x'))
    const 末 = 行s.findIndex((l) => l.includes('const b = 2'))
    expect(起).toBeGreaterThanOrEqual(0)
    expect(末).toBeGreaterThan(起)
    // 代码块**区域内**的位图必须全 false（任何一处 true 都会把 `│ ` 边框拼进句子）
    for (let i = 起 - 1; i <= 末; i += 1) expect(折了[i], `第 ${String(i)} 行`).toBe(false)
  })

  it('[AC-4] ★ 表格行同样不合并（对齐填充与 `|` 不能拼进句子）', () => {
    const 表 = ['| 甲 | 乙 |', '| --- | --- |', '| 一二三四五 | 六七八九十 |'].join('\n')
    const m = finishAssistant(submitUser(emptyTui(), '问'), 表)
    const { 行s, 折了 } = 取(m, 16)
    const 起 = 行s.findIndex((l) => l.includes('甲'))
    expect(起).toBeGreaterThanOrEqual(0)
    for (let i = 起 - 1; i < 行s.length; i += 1) expect(折了[i], `第 ${String(i)} 行`).toBe(false)
  })

  it('[AC-8] ★ 工具卡正文恒不合并（等宽块/装饰行 —— 真正会被拼进去的那一类）', () => {
    const 调过 = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'ls' })
    const m = resolveTool(调过, 'c1', true, '||||||||||||||||||||\n||||||||||||||||||||', 'exit 0 · 2 行输出')
    const { 行s, 折了 } = 取(m, 12)
    const 卡 = 行s.findIndex((l) => l.includes('||||||'))
    expect(卡).toBeGreaterThanOrEqual(0)
    expect(折了.slice(卡).some((x) => x), '工具卡正文与装饰行一律 false').toBe(false)
  })

  it('★ 对照：**系统旁白**是散文，允许多行且有折行位图（别把「不合并」误用到所有非助手行）', () => {
    const m = pushSystem(emptyTui(), '这是一段足够长的系统回执用来触发按列折行并且撑满内容宽度')
    const { 折了 } = 取(m, 16)
    expect(折了.some((x) => x), '长散文应该有续行位图').toBe(true)
  })
})

describe('缓存与位图一致（接线契约）', () => {
  it('★ 第二次取（命中缓存）位图不丢、不串', () => {
    const m = finishAssistant(submitUser(emptyTui(), '问'), '一段足够长的中文回复用来触发按列折行并且撑满内容宽度继续写')
    const 一 = bodyLinesWithWrap(m, DARK, 20)
    屏幕缓存统计.命中 = 0
    const 二 = bodyLinesWithWrap(m, DARK, 20)
    expect(二).toEqual(一)
    expect(屏幕缓存统计.命中, '第二次应命中整块缓存').toBeGreaterThan(0)
    expect(二.折了.length).toBe(二.行s.length)
  })
})


/**
 * 接线（第一轮实现的变异也照出来的那一处）：`use鼠标选中` 复制时必须**真的把位图传下去**。
 *
 * 为什么用源码级断言：hook 要真 React 渲染器才能跑，而这一句是「传了/没传」的事实——
 * 漏传的后果正是**整刀白做**（回落到满宽近似），但那不会让任何纯函数判据变红。
 */
describe('接线：复制路径真的用上位图（源码级）', () => {
  it('★ `selection.ts` 的复制调用带 `bodyLinesWithWrap(...).折了`', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/tui/selection.ts', import.meta.url), 'utf8')
    const 调用 = src.split('\n').find((l) => l.includes('选中文本(结.复制'))
    expect(调用, '要找到那处调用').toBeDefined()
    expect(调用).toContain('bodyLinesWithWrap')
    expect(调用).toContain('折了')
  })
})

/** 第一轮审查补的判据（P1-1 / P1-2 / P1-3 + 「真位图端到端」）。 */
describe('审查回归（U-02 阶段 2 实现）', () => {
  const 取 = (m: ReturnType<typeof emptyTui>, 宽: number): { 行s: string[]; 折了: boolean[] } => bodyLinesWithWrap(m, DARK, 宽)

  it('★ **同引用**：`bodyLinesWithWrap().行s` 就是 `bodyLines()` 返回的那个数组（不是内容相同）', () => {
    const m = finishAssistant(submitUser(emptyTui(), '问'), '答')
    const a = bodyLinesWithWrap(m, DARK, 40)
    const b = bodyLines(m, DARK, 40)
    expect(a.行s).toBe(b)
  })

  it('★ `plainLines`：**逻辑行之间**的位图必须 false（否则两句话会被粘成一句）', () => {
    const m = submitUser(emptyTui(), '第一行\n第二行')
    const { 行s, 折了 } = 取(m, 60)
    const 二 = 行s.findIndex((l) => l.includes('第二行'))
    expect(二).toBeGreaterThan(0)
    expect(折了[二 - 1], '硬换行 ⇒ false').toBe(false)
  })

  it('★ **真位图端到端**：`bodyLinesWithWrap` 的位图喂给 `选中文本` ⇒ 长段落整段还原（不插换行）', () => {
    const 段 = '这是一段足够长的中文正文用来触发按列折行并且每一行都会撑满内容宽度继续写下去'
    const m = finishAssistant(submitUser(emptyTui(), '问'), 段)
    const { 行s, 折了 } = 取(m, 24)
    const sel: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 行s.length - 1, col: 99 } }
    const 文 = 选中文本(sel, 行s, 24, undefined, 折了)
    // 去掉**所有**非汉字字符（行首 `● `、续行缩进、用户那行的 `❯ `）后必须能拼回原段
    const 净 = 文.replace(/[^\u4e00-\u9fff]/gu, '')
    // 选区从第 0 行起（含用户那句），所以判「整段连续出现」——段中若被插入换行就拼不出这段
    expect(净, `合并结果不一致：${净.slice(0, 30)}`).toContain(段)
    expect(文.split('\n').length, '整段应该基本没有内部换行').toBeLessThan(4)
  })

  it('[AC-5] ★ 位图**长度不等于行数** ⇒ 回落近似（不拼错；老调用方零回归）', () => {
    const 行 = ['abcdefghij', 'klmnopqrst']
    const sel: 选区 = { 锚: { row: 0, col: 0 }, 焦: { row: 1, col: 10 } }
    // 给一张短位图：不能拿去逐行对（会错位）⇒ 回落到满宽近似的结果
    expect(选中文本(sel, 行, 10, undefined, [false])).toBe(选中文本(sel, 行, 10))
  })

  it('★ 流式（running）多段也带位图：整块不被长度守卫降级成全 false', () => {
    const m = pushToolCall(submitUser(emptyTui(), '问'), { toolCallId: 'c1', toolName: 'bash', summary: 'ls' })
    // running 的助手草稿：streamTail 有内容
    // **两段**已闭合块（`splitStableBlocks` 会切出 2 段）+ 一段残尾：这是位图拼接最容易错位的形态
    const 两段 = '第一段足够长的中文正文用来触发按列折行并且撑满内容宽度继续写下去\n\n第二段同样足够长的中文正文用来触发按列折行并且撑满内容宽度'
    const 带尾 = { ...m, streamTail: '流式尾巴'.repeat(8), busy: true, entries: [...m.entries, { role: 'assistant' as const, text: 两段, running: true }] }
    const { 行s, 折了 } = 取(带尾 as never, 20)
    expect(折了.length).toBe(行s.length)
    expect(折了.some((x) => x), 'running 段内应有折行位图').toBe(true)
  })
})


/**
 * 第二轮审查 P1：`mdBlockLines` 的**空行**要占位（少 push 一个空行 ⇒ 位图整体错位，
 * 而长度守卫会把整张降级成全 false，静默退化成「不合并」）。
 */
describe('空行与位图对齐（第二轮审查 P1）', () => {
  it('★ 两段落完成的助手正文：空行仍在、空行前后位图为 false、长段仍有 true', () => {
    const 段 = '这是一段足够长的中文正文用来触发按列折行并且撑满内容宽度继续写下去'
    const m = finishAssistant(submitUser(emptyTui(), '问'), `${段}\n\n第二段同样足够长${段}`)
    const { 行s, 折了 } = bodyLinesWithWrap(m, DARK, 24)
    expect(折了.length).toBe(行s.length)
    const 空 = 行s.findIndex((l) => l.trim() === '')
    expect(空, '两段之间必须有一行空行').toBeGreaterThan(0)
    // 空行前后都不能是「折出来的」（空行断开链）
    expect(折了[空 - 1], '空行前一位 false').toBe(false)
    expect(折了[空], '空行本身也 false').toBe(false)
    // 空行之后那一段仍有折行位图（证明位图没被整体降级）
    expect(折了.slice(空 + 1).some((x) => x), '第二段应有折行位图').toBe(true)
  })
})

/**
 * 第二轮审查 P1：表格**兜底分支**（`分 === undefined`，例如 4 列 × 窄宽）也不能标续——
 * 那条分支的行会被真正折开，标了续就会把 `│`/`|` 拼进复制文本。
 */
describe('表格兜底分支（第二轮审查 P1）', () => {
  it('★ 列宽算不出的宽表格：折开的行**一律不合并**', () => {
    const 表 = [
      '| 甲 | 乙 | 丙 | 丁 |',
      '| --- | --- | --- | --- |',
      '| 一二三四五六七八 | 九十 | 甲乙丙丁戊己 | 庚辛壬癸子丑 |',
    ].join('\n')
    const m = finishAssistant(submitUser(emptyTui(), '问'), 表)
    const { 行s, 折了 } = bodyLinesWithWrap(m, DARK, 8)
    const 起 = 行s.findIndex((l) => l.includes('甲'))
    expect(起).toBeGreaterThanOrEqual(0)
    for (let i = 起 - 1; i < 行s.length; i += 1) expect(折了[i], `第 ${String(i)} 行`).toBe(false)
  })
})
