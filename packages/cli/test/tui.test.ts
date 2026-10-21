import { describe, expect, it } from 'vitest'
import chalk from 'chalk'

import {
  applyReasoningDelta, applyStreamDelta, bodyLines, emptyTui, expandFolds, finishAssistant, historyNext, historyPrev, pushSystem,
  pushToolCall, renderLines, resolveTool, scrollByLines, scrollReadout, scrollToBottom, submitUser, toggleFolds,
  visibleBodyLines, type TuiModel,
} from '../src/tui/screen.ts'
import { KeyParser } from '../src/tui/keys.ts'
import { renderMarkdownToAnsi, splitStableBlocks } from '../src/tui/markdown.ts'
import { displayWidth } from '../src/tui/text-width.ts'
import { bodyRows } from '../src/tui/chrome.ts'
import { 起手提示, 空对话 } from '../src/tui/screen.ts'

describe('TUI 屏幕模型（screen）', () => {
  it('submitUser：记 user、清输入、busy；render 含 header/行', () => {
    let m = emptyTui('daluo TUI')
    m = submitUser(m, '如何运行测试')
    expect(m.busy).toBe(true)
    expect(m.input).toBe('')
    const lines = renderLines(m)
    expect(lines.join('\n')).toContain('daluo TUI')
    expect(lines.join('\n')).toContain('❯ 如何运行测试')
  })

  it('流式：整行落地进 assistant 草稿，未完成半行留 streamTail（claudecode 语义）', () => {
    let m = emptyTui()
    m = applyStreamDelta(m, '你')
    expect(m.streamTail).toBe('你') // 半行不固化
    m = applyStreamDelta(m, '好，\n这是')
    expect(m.streamTail).toBe('这是') // 完整行已固化进草稿
    const assistant = m.entries[m.entries.length - 1]
    expect(assistant && assistant.role === 'assistant').toBe(true)
    expect(assistant && 'text' in assistant ? String(assistant.text) : '').toContain('你好，')
    m = finishAssistant(m, '你好，这是完整回答')
    expect(m.streamTail).toBe('')
    expect(m.busy).toBe(false)
    const last = m.entries[m.entries.length - 1]
    expect(last && last.role === 'assistant').toBe(true)
    const text = last && 'text' in last ? String(last.text) : ''
    expect(text).toContain('这是') // 半行并入草稿
  })
})

describe('TUI 滚动视口（spec/tui.md 刀1）', () => {
  // 每条工具卡 = 标记行 + （条目之间的）一行空隙 ⇒ n 条卡 = 2n-1 行：`行i` 落在第 `2i` 行。
  const build = (n: number): TuiModel => {
    let m = emptyTui()
    for (let i = 0; i < n; i++) m = pushToolCall(m, { toolCallId: `t${i}`, toolName: `行${i}`, summary: '' })
    return m
  }

  it('visibleBodyLines：吸底时显示最后 height 行', () => {
    const m = build(10)
    expect(visibleBodyLines(m, 3)).toEqual(['◌ 行8', '', '◌ 行9'])
    expect(bodyLines(m).length).toBe(19) // 10 条 + 9 行空隙（刀18）
  })

  it('不足一屏时全显示，不报错', () => {
    const m = build(2)
    expect(visibleBodyLines(m, 5)).toEqual(['◌ 行0', '', '◌ 行1'])
  })

  it('scrollByLines：向上看历史；clamp 到顶/底', () => {
    let m = build(10)
    m = scrollByLines(m, 3, bodyLines(m).length, 3) // 上滚 3 行（从底 maxTop=16 → 13）
    expect(m.follow).toBe(false)
    expect(m.scrollTop).toBe(13)
    expect(visibleBodyLines(m, 3)).toEqual(['', '◌ 行7', ''])
    m = scrollByLines(m, 100, bodyLines(m).length, 3) // 超顶 → clamp 到 0
    expect(m.scrollTop).toBe(0)
    expect(visibleBodyLines(m, 3)).toEqual(['◌ 行0', '', '◌ 行1'])
    m = scrollByLines(m, -100, bodyLines(m).length, 3) // 超底 → 回吸底
    expect(m.follow).toBe(true)
    expect(visibleBodyLines(m, 3)).toEqual(['◌ 行8', '', '◌ 行9'])
  })

  /**
   * 滚动位置读数（刀80）：三个数都是**渲染行**，且「没有这回事」的两种情形要一起判——
   * 只判「滚过之后报得对」会漏掉「底部也常驻一个 ↕」这种噪声（那才是这条最容易写错的地方）。
   */
  it('scrollReadout：吸底 / 不满一屏 ⇒ 不给；滚过之后 top/height/total 都按渲染行', () => {
    const m = build(10)
    expect(bodyLines(m).length).toBe(19)
    expect(scrollReadout(m, 3), '吸底时不报').toBeUndefined()
    expect(scrollReadout(build(2), 5), '内容不满一屏 ⇒ 没有「滚到哪」这回事').toBeUndefined()
    expect(scrollReadout(build(2), 0), '高度为 0 时不报（除零/负宽会印出鬼数）').toBeUndefined()

    const 滚 = scrollByLines(m, 3, bodyLines(m).length, 3)
    expect(scrollReadout(滚, 3), 'top 是 0 基（+1 是 `scrollSegment` 的事）').toEqual({ top: 13, height: 3, total: 19 })
    expect(scrollReadout(scrollByLines(m, 100, 19, 3), 3), '到顶 ⇒ top 0').toEqual({ top: 0, height: 3, total: 19 })
  })

  it('scrollReadout：内容变短之后 scrollTop 落在界外（夹回去，别印 300–327/12）', () => {
    const 滚 = scrollByLines(build(10), 100, 19, 3) // 到顶：scrollTop=0
    const 越界: TuiModel = { ...滚, follow: false, scrollTop: 300 } // /clear、压缩之后的残值
    expect(scrollReadout(越界, 3)).toEqual({ top: 19 - 3, height: 3, total: 19 })
  })

  /**
   * 刀84：**走开之后下面又长出来多少行**。锚点是「离开底部那一刻的总行数」，不是每次滚动那一刻
   * ——后者会让新行数永远算成 0（翻一页锚点就跟着走），这是这一刀最容易写错的地方。
   */
  it('刀84：离开底部时记锚点，之后新来的行数 = 现在总行数 - 锚点', () => {
    let m = build(10)
    const 总0 = bodyLines(m).length
    expect(总0).toBe(19)
    m = scrollByLines(m, 3, 总0, 3) // 上滚 ⇒ 离开底部
    expect(m.detachedTotal, '走开那一刻记下当时的总行数').toBe(总0)
    expect(scrollReadout(m, 3)?.新, '刚走开、还没新内容 ⇒ 不给这个字段（不是给 0）').toBeUndefined()

    m = pushToolCall(m, { toolCallId: 'x1', toolName: '行10', summary: '' })
    m = pushToolCall(m, { toolCallId: 'x2', toolName: '行11', summary: '' })
    const 总 = bodyLines(m).length
    expect(总, '内容真长了，判据不是空的').toBeGreaterThan(总0)
    expect(scrollReadout(m, 3)?.新, '新来的行数按**渲染行**算').toBe(总 - 总0)

    // 再翻一页：锚点不许动（否则「新来多少」永远算成 0）
    m = scrollByLines(m, 1, 总, 3)
    expect(m.follow).toBe(false)
    expect(m.detachedTotal, '离开着的时候再滚，锚点不动').toBe(总0)
    expect(scrollReadout(m, 3)?.新).toBe(总 - 总0)

    // 回到底部：锚点跟 follow 一起清掉
    m = scrollByLines(m, -999, 总, 3)
    expect(m.follow).toBe(true)
    expect(m.detachedTotal).toBeUndefined()
    expect(scrollReadout(m, 3), '回底之后整段读数都不在，更谈不上「新」').toBeUndefined()
  })

  it('刀84：内容变短（压缩、/clear 的残值）⇒ 夹到 0，不说「新 -3 行」', () => {
    const 走开 = scrollByLines(build(10), 3, 19, 3)
    const 变短: TuiModel = { ...走开, detachedTotal: 40 } // 走开时有 40 行，现在只剩 19
    expect(scrollReadout(变短, 3)?.新).toBeUndefined()
  })

  it('刀84：scrollToBottom 连锚点一起清（发消息、跳到底不该留一个幽灵「新 N 行」）', () => {
    const 走开 = scrollByLines(build(10), 3, 19, 3)
    const 回底 = scrollToBottom(走开)
    expect(回底.follow).toBe(true)
    expect(回底.detachedTotal).toBeUndefined()
  })

  /**
   * 刀87：**全展开**（搜索期间用的那份副本）。三条：真展开了 / 不改原模型（折叠状态是人的意图）/
   * 已经全展开时返回**同一引用**（渲染缓存按引用认内容，不该白白重建一次数组）。
   */
  it('刀87：expandFolds 展开每张可折的卡，且**不改原模型**', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: '', at: 1 })
    m = resolveTool(m, 'c1', true, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6'].join('\n'))
    m = applyReasoningDelta(m, 'THINK-A\nTHINK-B')
    expect(m.entries.some((e) => e.toolExpanded === true), '前置：一开始是折叠的').toBe(false)

    const 展 = expandFolds(m)
    const 工具 = 展.entries.find((e) => e.role === 'tool')
    const 思维 = 展.entries.find((e) => e.role === 'reasoning')
    expect(工具?.toolExpanded, '工具卡展开').toBe(true)
    expect(思维?.reasoningExpanded, '思维链也展开（同一把尺子）').toBe(true)
    expect(m.entries.some((e) => e.toolExpanded === true), '★ 原模型一个字节都不动').toBe(false)

    expect(expandFolds(展), '已经全展开 ⇒ 同一引用（快路径）').toBe(展)
    const 空 = emptyTui()
    expect(expandFolds(空), '没有可折的 ⇒ 同一引用').toBe(空)
  })

  it('吸底：follow 时新内容自动跟随', () => {
    let m = build(3)
    m = scrollToBottom(m)
    m = pushToolCall(m, { toolCallId: 't3', toolName: '行3', summary: '' })
    expect(m.follow).toBe(true)
    expect(visibleBodyLines(m, 2)).toEqual(['', '◌ 行3'])
  })

  it('上滚锁定：follow=false 时新内容到来不改变窗口（stickyScroll 释放）', () => {
    let m = build(10)
    m = scrollByLines(m, 2, bodyLines(m).length, 3)
    expect(m.follow).toBe(false)
    const before = visibleBodyLines(m, 3)
    m = pushToolCall(m, { toolCallId: 'tnew', toolName: '新行', summary: '' })
    expect(visibleBodyLines(m, 3)).toEqual(before) // 阅读位置不动
  })

  it('submitUser 回吸底：上滚后发消息，恢复 follow', () => {
    let m = build(10)
    m = scrollByLines(m, 5, bodyLines(m).length, 3)
    expect(m.follow).toBe(false)
    m = submitUser(m, '新问题')
    expect(m.follow).toBe(true)
  })
})

describe('TUI markdown 渲染（spec/tui.md 刀2）', () => {
  it('标题/粗体/行内代码：剥掉 markdown 记号留文本', () => {
    const out = renderMarkdownToAnsi('# 标题\n\n**粗体**与`代码`')
    expect(out).toContain('标题')
    expect(out).toContain('粗体')
    expect(out).toContain('代码')
    expect(out).not.toContain('**')
  })

  it('代码块：画成框（`┌ <语言>` / `│ <源码>` / `└─`）而不是把 ``` 记号印出来；未注册语言不报错', () => {
    const out = renderMarkdownToAnsi('```js\nconst a = 1\n```')
    expect(out).toContain('const a = 1')
    expect(out).toContain('┌ js')
    expect(out).toContain('│ const a = 1')
    expect(out).toContain('└─')
    expect(out, '围栏是 markdown 的记号不是内容，不该印在屏上').not.toContain('```')
    // 未注册的语言（hljs 里没有）也要出框、源码原样保留
    expect(renderMarkdownToAnsi('```nope\nx = 1\n```')).toContain('│ x = 1')
  })

  it('标题：不印 `#` 记号（层级用加粗/下划线区分）', () => {
    const out = renderMarkdownToAnsi('## 排查结论')
    expect(out).toContain('排查结论')
    expect(out, 'md 的 `#` 是标记不是内容').not.toContain('#')
  })

  /**
   * 表格列宽对齐（刀23）：**每列按本表各列的最大显示宽补齐**，于是竖线逐行落在同一列。
   *
   * 为什么这条要钉着：原先「不做列宽对齐」的理由是「终端宽窄不一」——那个理由不成立（对齐只看
   * 这张表自己），实帧里不对齐的样子是竖线随内容长短左右跳，一张三列表读起来像三行散句。
   * 宽度记账必须走**显示列宽**：中文一字两列，按码元数补出来的「对齐」在屏上是歪的。
   */
  it('★ 表格：每列按最大显示宽补齐，竖线逐行同列（含中文与行内代码）', () => {
    const out = renderMarkdownToAnsi([
      '| 位置 | 现状 | 改动 |',
      '|---|---|---|',
      '| `cache/key.ts` | 拼绝对路径 | 归一后再拼 |',
      '| `cache/store.ts` | 不做归一 | 复用 `buildKey` |',
    ].join('\n'))
    const 行 = out.split('\n').filter((l) => l.includes('│'))
    expect(行.length, '表头 + 两行数据').toBe(3)
    /** 第 n 根竖线落在哪一**列**（显示列，不是码元下标）：取它前面那一段的显示宽。 */
    const 竖线列 = (l: string, n: number): number => {
      let 余 = l
      for (let i = 0; i < n; i++) 余 = 余.slice(余.indexOf('│') + 1)
      return displayWidth(余.slice(0, 余.indexOf('│')))
    }
    expect(行.map((l) => 竖线列(l, 0)), '第一根竖线逐行同列——「对齐」就是这个')
      .toEqual([displayWidth('cache/store.ts') + 1, displayWidth('cache/store.ts') + 1, displayWidth('cache/store.ts') + 1])
    // 次列：中文按**两列**记账（`拼绝对路径` = 10 列；按码元数补的话这里会少 5 列）
    expect(行.map((l) => 竖线列(l, 1)), '第二根竖线同理').toEqual(行.map(() => 竖线列(行[0] ?? '', 1)))
    expect(displayWidth('现状'), '前提：这一格 4 列').toBe(4)
    expect(displayWidth('拼绝对路径'), '前提：这一格 10 列').toBe(10)
    // 末列**不补空格**（补出来的只有行尾空白，看不见却要多字节）
    for (const l of 行) expect(l.endsWith(' ')).toBe(false)
  })

  it('表格：列宽只由**本表**决定（与终端多宽无关）；单列表/空格子不抛', () => {
    /**
     * 表头第一格的**内容宽**：切到第一根竖线处再减 1（`' │ '` 的分隔符自己在竖线前
     * 留了一个空格，那一个空格不属于格子内容）。
     */
    const 首列宽 = (md: string): number => {
      const 头 = renderMarkdownToAnsi(md).split('\n').find((l) => l.includes('│')) ?? ''
      return displayWidth(头.slice(0, 头.indexOf('│'))) - 1
    }
    expect(首列宽('| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |'), '本表最宽一格只有 1 列').toBe(1)
    expect(首列宽('| a | b | c |\n|---|---|---|\n| 很长很长的一格内容 | 2 | 3 |')).toBe(displayWidth('很长很长的一格内容'))
    expect(() => renderMarkdownToAnsi('| x |\n|---|\n| |')).not.toThrow()
  })

  it('assistant 流式与完成后都走 markdown（无 ** 记号）', () => {
    let m = emptyTui()
    m = submitUser(m, '问')
    m = applyStreamDelta(m, '**加粗**\n')
    const streaming = bodyLines(m).join('\n')
    expect(streaming).toContain('加粗') // 流式：也渲染 markdown（刀6）
    expect(streaming).not.toContain('**')
    m = finishAssistant(m, '**加粗**')
    const final = bodyLines(m).join('\n')
    expect(final).toContain('加粗')
    expect(final).not.toContain('**')
  })
})

describe('TUI markdown 按宽折行（spec/tui.md 刀31）', () => {
  /** 窄终端下的 markdown 可用宽（比正文版心再窄一点，折起来快）。 */
  const 宽 = 40

  /** 每行都不得超宽（按显示列算）。 */
  const 每行不超 = (行: string[]): void => {
    for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(宽)
  }

  it('不给宽度 ⇒ 一行不折（刀31 之前的调用方逐字不变）', () => {
    const 代码行 = 'x'.repeat(100)
    const out = renderMarkdownToAnsi(`长段落：${'字'.repeat(100)}\n\n\`\`\`\n${代码行}\n\`\`\``)
    expect(out.split('\n').some((l) => l.includes(代码行)), '长代码行原样留着').toBe(true)
    expect(out.split('\n').some((l) => l.includes('字'.repeat(100))), '长段落也原样').toBe(true)
  })

  it('★ 代码框：长行折、续行**每行都补 `│ `**（此前交给 ink 折 ⇒ 续行掉到版心左沿、框破口）', () => {
    const 代码行 = 'x'.repeat(100)
    const 行 = renderMarkdownToAnsi(`\`\`\`\n${代码行}\n\`\`\``, undefined, 宽).split('\n')
    每行不超(行)
    const 框行 = 行.filter((l) => l.includes('x'))
    expect(框行.length, '100 列代码在 40 列里必须折成多行').toBeGreaterThan(1)
    for (const l of 框行) expect(l.startsWith('│ '), `续行丢了边框：${JSON.stringify(l)}`).toBe(true)
    expect(框行.map((l) => l.slice(2, -2).replace(/ +$/, '')).join(''), '正文一字不差（去掉右边框与补齐的空白）').toBe(代码行)
    expect(行[0]!.startsWith('┌') && 行[0]!.endsWith('┐'), '上边闭合').toBe(true)
    expect(行[行.length - 1]!.startsWith('└') && 行[行.length - 1]!.endsWith('┘'), '下边闭合').toBe(true)
  })

  it('★ 引用：长句折、续行同样补 `│ `（引文的每一行都在框里）', () => {
    const 行 = renderMarkdownToAnsi(`> ${'长'.repeat(60)}`, undefined, 宽).split('\n')
    每行不超(行)
    expect(行.length, '60 个宽字在 40 列里必须折').toBeGreaterThan(1)
    for (const l of 行) expect(l.startsWith('│ '), `引文的每一行都该在框里：${JSON.stringify(l)}`).toBe(true)
    expect(行.map((l) => l.slice(2)).join('')).toBe('长'.repeat(60))
  })

  it('★ 列表：续行缩进到**正文列**（前缀的显示宽），不是掉回第 0 列', () => {
    const 行 = renderMarkdownToAnsi(`- ${'长'.repeat(60)}`, undefined, 宽).split('\n')
    每行不超(行)
    expect(行.length, '必须折').toBeGreaterThan(1)
    expect(行[0]!.startsWith('• '), '首行挂记号').toBe(true)
    for (const l of 行.slice(1)) {
      expect(l.startsWith('  '), `续行缩到正文列：${JSON.stringify(l)}`).toBe(true)
      expect(l.slice(2).startsWith('长'), '续行紧接着正文').toBe(true)
    }
    // 有序列表的前缀更宽（`3. ` 仍是 2 列，`10. ` 是 4 列）⇒ 悬挂缩进跟着前缀走
    const 有序 = renderMarkdownToAnsi(`10. ${'长'.repeat(60)}`, undefined, 宽).split('\n')
    每行不超(有序)
    expect(有序[0]!.startsWith('10. '), '序号原样').toBe(true)
    for (const l of 有序.slice(1)) expect(l.startsWith('    '), `4 列悬挂：${JSON.stringify(l)}`).toBe(true)
  })

  it('★ 长段落与长链接也折（正文按显示列走：中文一字两列，不会超宽）', () => {
    const 行 = renderMarkdownToAnsi(`${'中文段落'.repeat(12)}`, undefined, 宽).split('\n')
    每行不超(行)
    expect(行.length).toBeGreaterThan(1)
    expect(行.join('')).toBe('中文段落'.repeat(12))
    const 链 = renderMarkdownToAnsi(`看这里：[文字](https://example.com/${'a'.repeat(80)})`, undefined, 宽).split('\n')
    每行不超(链)
    expect(链.length).toBeGreaterThan(1)
  })

  it('★ 折行不许把样式劈开：续行**重放**边框与它的色（否则终端里高亮会掉、框破了口）', () => {
    // vitest 的 stdout 不是 tty ⇒ chalk 默认降级成无色；要判 ANSI 得临时把能力拨到 16 色
    const 原级 = chalk.level
    chalk.level = 1
    try {
      const 行 = renderMarkdownToAnsi(`> ${'长'.repeat(60)}`, undefined, 宽).split('\n')
      expect(行.length, '必须折成多行').toBeGreaterThan(1)
      for (const l of 行) {
        // ① 每一行的**边框**都带着它自己的色（续行的悬挂前缀是重放出来的，不是干巴巴的 `│ `）
        expect(l, `续行的边框没重放：${JSON.stringify(l)}`).toMatch(/^\x1b\[[0-9;]+m│ /)
        // ② 一行的样式**成对**（开着就必须在本行里收掉）——折点劈开序列的话这里会是奇数个
        //    （本用例的正文无色、只有边框有色，所以「成对」与「闭合」是一回事；代码高亮那类
        //    上下叠过几层样式的行不适用这条，故只用引文量）
        const 序列 = l.match(/\x1b\[[0-9;]*m/g) ?? []
        expect(序列.length % 2, `样式没成对（折行劈开了序列）：${JSON.stringify(l)}`).toBe(0)
      }
      // 每行都有自己的 `│ `（悬挂前缀）⇒ 拼回去时先把它剥掉，剩下的必须还是那句原文
      expect(行.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/^│ /, '')).join('')).toBe('长'.repeat(60))
    } finally {
      chalk.level = 原级
    }
  })
})

describe('TUI 段内软换行不再被当成一行（spec/tui.md 刀88）', () => {
  /**
   * 模型输出几乎每段都带软换行，而 `breaks: true` 把单换行变成 `<br>` → `\n`。
   * 旧行为：`paragraph` 把含 `\n` 的**整段**交给「折一行」的函数 ⇒ 换行既不是行界、
   * 又留在参与宽度计算的那串字符里，折点就错位（100 列实帧：第二句只用 30 列就断）。
   */
  const 段 = '缓存失效的根因在 key 的构造：`hash(cwd + prompt)` 把工作目录拼进去了，\n于是同一句话在不同目录下算出两个 key。'

  it('★ 宽够时：两句话就是两行，第二句整句留着（旧行为在这里被折成两行）', () => {
    const 行 = renderMarkdownToAnsi(段, undefined, 96).split('\n')
    expect(行.length, `实际：${JSON.stringify(行)}`).toBe(2)
    expect(行[0]).toContain('把工作目录拼进去了')
    expect(行[1], '第二句必须整句在一行里').toContain('于是同一句话在不同目录下算出两个 key。')
  })

  it('★ 折出来的行里不许凭空多出空行（旧行为在 68 列下会多一行纯空白）', () => {
    // 68 列下两句话各自都装得下 ⇒ 结果就该是两行、没有空的第三行。
    const 行 = renderMarkdownToAnsi(段, undefined, 68).split('\n')
    expect(行.filter((l) => l === ''), `实际：${JSON.stringify(行)}`).toEqual([])
  })

  it('★ 宽不够时仍然按宽折（这一条防的是「干脆不折」那种修法）', () => {
    const 行 = renderMarkdownToAnsi(段, undefined, 20).split('\n')
    expect(行.length, '20 列里这两句话放不下 ⇒ 必须折成多行').toBeGreaterThan(2)
    for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(20)
  })
})

describe('TUI markdown 代码框补右边框（spec/tui.md 刀32）', () => {
  /** 一行剥掉 ANSI 之后的显示宽（对齐判据量的是屏上的列）。 */
  const 宽 = (l: string): number => displayWidth(l)

  it('★ 四边闭合：上下边补 `─`、右边缘落在同一列（框宽按本块最长行，不拉满终端）', () => {
    const 行 = renderMarkdownToAnsi('```ts\nconst a = 1\nlet bb = 22\n```', undefined, 60).split('\n')
    expect(行[0], '上边：`┌ <语言> ` + 补 `─` + `┐`').toMatch(/^┌ ts ─+┐$/)
    expect(行[行.length - 1], '下边').toMatch(/^└─+┘$/)
    for (const l of 行.slice(1, -1)) expect(l, `体行右侧有线：${JSON.stringify(l)}`).toMatch(/ │$/)
    expect(new Set(行.map(宽)).size, '框的每一行一样宽（右边缘同列 = 这就是「闭合」）').toBe(1)
    // 框宽 = 最长体行 + 4（`│ ` 与 ` │`）：短代码块不该拖出一条长尾巴
    expect(宽(行[0]!), '按内容定宽，不是按可用宽 60').toBe(宽('│ let bb = 22 │'))
    expect(宽(行[0]!)).toBeLessThan(60)
  })

  it('★ 长行折行后框拉到可用宽、短行补空格对齐（右边缘仍在同一列）', () => {
    const 行 = renderMarkdownToAnsi(`\`\`\`\n${'x'.repeat(60)}\n\`\`\``, undefined, 40).split('\n')
    expect(new Set(行.map(宽)).size, '每一行都是 40 列').toBe(1)
    expect(宽(行[0]!)).toBe(40)
    expect(行[2], '短的那一行补空格到同宽').toMatch(/^│ x+ +│$/)
  })

  it('★ 宽度记账走显示列：中文代码行、空行、语言名带中文都不歪', () => {
    const 行 = renderMarkdownToAnsi('```\n中文行\n\n结尾\n```', undefined, 40).split('\n')
    expect(new Set(行.map(宽)).size).toBe(1)
    expect(行[2], '空行也在框里（不是断开的）').toMatch(/^│ +│$/)
    const 中 = renderMarkdownToAnsi('```\n中文\n```', undefined, 40).split('\n')
    // `中文` = 4 列 ⇒ 框宽 4 + 4 = 8（按码元数记账的话这里会是 6）
    expect(宽(中[0]!), '中文按两列记账').toBe(8)
  })

  it('不给宽 ⇒ 老外观（只有左边框、不折）——纯函数调用方逐字不变', () => {
    expect(renderMarkdownToAnsi('```ts\nconst a = 1\nlet bb = 22\n```'))
      .toBe('┌ ts\n│ const a = 1\n│ let bb = 22\n└─')
  })
})

describe('TUI 表格按列宽折行（spec/tui.md 刀33）', () => {
  /** 3 列表：`名称` 列最长一格是 24 列的长 token、`说明` 列最宽 72 列、`状态` 列 4 列。 */
  const 表 = [
    '| 名称 | 说明 | 状态 |',
    '| --- | --- | --- |',
    `| ${'A'.repeat(24)} | ${'说明文字'.repeat(9)} | 待办 |`,
    `| 短 | ${'B'.repeat(50)} | 完成 |`,
  ].join('\n')
  /** 一行的各段显示宽（末列为空的行只有 `列数 - 1` 段：那条分隔符也一并省掉了）。 */
  const 段宽 = (l: string): number[] => l.split(' │ ').map((s) => displayWidth(s))
  /** 表头下那条 `─┼─` 分隔线（刀34）不是数据行，量列宽的判据要跳过它。 */
  const 是线 = (l: string): boolean => l.includes('┼')
  const 画 = (宽?: number): string[] => renderMarkdownToAnsi(表, undefined, 宽).split('\n').filter((l) => l !== '')

  it('装得下 ⇒ 不折也不缩：每列按本表的理想宽补齐', () => {
    const 行 = 画(120)
    expect(行.length, '四行：表头 + 分隔线 + 两行数据').toBe(4)
    expect(是线(行[1]!), '表头下面就是分隔线').toBe(true)
    for (const l of 行.filter((x) => !是线(x))) expect(段宽(l)).toEqual([24, 72, 4])
  })

  it('★ 超宽 ⇒ 在单元格内折：每行不超宽、每行都是完整的行、同列等宽（旧实况：整行一折，列全散）', () => {
    const 宽 = 80
    const 行 = 画(宽)
    expect(行.length, '折过 ⇒ 行数变多').toBeGreaterThan(3)
    for (const l of 行.filter((x) => !是线(x))) {
      expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(宽)
      // 每行都还带分隔符（末列空的行只是少了它自己那条）⇒ 不会折出「半张表」的孤儿行
      expect(段宽(l).length, `行结构破了：${JSON.stringify(l)}`).toBeGreaterThanOrEqual(2)
      expect(段宽(l)[0], `名称列的竖线位置逐行一致：${JSON.stringify(l)}`).toBe(24)
      // 末列这行没内容 ⇒ 连分隔符一起省掉（否则行尾悬空一根 `│`，像表格被截断）
      if (段宽(l).length === 2) expect(l.trimEnd().endsWith('│'), `悬空的竖线：${JSON.stringify(l)}`).toBe(false)
    }
    for (const l of 行.filter((x) => !是线(x) && 段宽(x).length === 3)) {
      expect(段宽(l)[1], `说明列等宽（竖线对齐）：${JSON.stringify(l)}`).toBe(46)
    }
  })

  it('★ 折行不丢字：按列拼回来就是原文（折点吃掉的空格不算）', () => {
    const 行 = 画(80)
    const 列 = [0, 1, 2].map((i) => 行.filter((x) => !是线(x)).map((l) => l.split(' │ ')[i] ?? '').join('').replace(/\s+/g, ''))
    expect(列[0]).toBe(`名称${'A'.repeat(24)}短`)
    expect(列[1]).toBe(`说明${'说明文字'.repeat(9)}${'B'.repeat(50)}`)
    expect(列[2], '末列的内容只在它自己那一行').toBe('状态待办完成')
  })

  it('★ 窄列省下的空间要还回去：余量全给最宽的列（平均水位那种分法会白扔一整列）', () => {
    const 行 = 画(100)
    const 满 = Math.max(...行.map((l) => displayWidth(l)))
    // 可用 = 100 - 两条分隔符 × 3 列 = 94；每列取整最多各丢 1 列 ⇒ 满行至少到 97
    expect(满, '空间没被浪费').toBeGreaterThanOrEqual(97)
    expect(满, '但绝不超宽').toBeLessThanOrEqual(100)
  })

  it('列多到每列连 3 列都给不出 ⇒ 退回首版整行折（不把表压成一条条竖排的碎字）', () => {
    const 列 = Array.from({ length: 10 }, (_, i) => `col${i}`)
    const 体 = Array.from({ length: 10 }, () => 'abcdef')
    const 十列 = [`| ${列.join(' | ')} |`, `|${'---|'.repeat(10)}`, `| ${体.join(' | ')} |`].join('\n')
    const 行 = renderMarkdownToAnsi(十列, undefined, 40).split('\n').filter((l) => l !== '')
    expect(行.length, '退回整行折 ⇒ 多行').toBeGreaterThan(2)
    for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(40)
    // 退回的标志：列宽**不被压**（第一列还是它自己的 6 列宽）。
    // 硬缩到 1~2 列的话，`abcdef` 会变成一列一列的竖排碎字（每行一个字母）。
    const 竖线列 = 行.filter((l) => l.includes('│')).map((l) => displayWidth(l.slice(0, l.indexOf('│'))))
    expect(Math.max(...竖线列), '硬缩了（第一列被压窄）而不是退回').toBeGreaterThan(3)
  })

  it('不给宽度 ⇒ 与「装得下」时逐字一致（刀33 之前的调用方不受影响）', () => {
    const 剥 = (行: string[]): string[] => 行.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''))
    expect(剥(画())).toEqual(剥(画(120)))
  })

  it('★ 单元格里的行内代码（带色）也按列对齐，折行不劈开样式', () => {
    const 原级 = chalk.level
    chalk.level = 1 // vitest 的 stdout 不是 tty，默认无色；要判 ANSI 得临时拨到 16 色
    try {
      const md = `| 名 | \`${'code'.repeat(12)}\` |\n|---|---|\n| ${'长'.repeat(20)} | x |`
      const 行 = renderMarkdownToAnsi(md, undefined, 40).split('\n').filter((l) => l !== '')
      expect(行.length, '两列都折').toBeGreaterThan(3)
      for (const l of 行) {
        expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(40)
        const 序列 = l.match(/\x1b\[[0-9;]*m/g) ?? []
        expect(序列.length % 2, `样式没成对（折行劈开了序列）：${JSON.stringify(l)}`).toBe(0)
      }
      // 末列为空的行没有分隔符（刀33 省掉了悬空的那根），只看带竖线的行
      const 竖线列 = 行.filter((l) => l.includes('│')).map((l) => displayWidth(l.slice(0, l.indexOf('│'))))
      expect(new Set(竖线列).size, '竖线逐行对齐').toBe(1)
    } finally {
      chalk.level = 原级
    }
  })
})

describe('TUI 表格分隔线与列对齐（spec/tui.md 刀34）', () => {
  /** 某个字符落在第几列（按显示列；用来判 `┼` 是否正对 `│`）。 */
  const 位置 = (l: string, ch: string): number[] => {
    const 出: number[] = []
    let 列 = 0
    for (const c of l) {
      if (c === ch) 出.push(列)
      列 += displayWidth(c)
    }
    return 出
  }
  const 表 = [
    '| 项 | 数量 | 说明 |',
    '| --- | ---: | :---: |',
    '| a | 1 | 居中 |',
    '| 长长长 | 12345 | 中间 |',
  ].join('\n')
  const 画 = (宽?: number): string[] => renderMarkdownToAnsi(表, undefined, 宽).split('\n').filter((l) => l !== '')

  it('★ 表头下有一条分隔线：`┼` 正对每根 `│`（多行表格一眼能看出表头到哪儿结束）', () => {
    const 行 = 画(80)
    expect(行.length, '表头 + 分隔线 + 两行数据').toBe(4)
    expect(行[1], '只有横线与十字').toMatch(/^─+┼─+┼─+$/)
    expect(位置(行[1]!, '┼'), '十字落在竖线的列上').toEqual(位置(行[0]!, '│'))
    expect(new Set(行.map((l) => displayWidth(l))).size, '整块一样宽').toBe(1)
  })

  it('★ 列对齐：`---:` 顶到段尾（补齐在左）、`:---:` 两边空格差 ≤ 1', () => {
    for (const l of 画(80).slice(2)) {
      const 段 = l.split(' │ ')
      const 数量 = 段[1]!
      expect(displayWidth(数量), `段宽仍是列宽：${JSON.stringify(l)}`).toBe(5)
      expect(数量, `右对齐：内容顶到段尾，补齐在左：${JSON.stringify(l)}`).toBe(数量.trimEnd())
      const 居中 = 段[2]!
      const 左 = 居中.length - 居中.trimStart().length
      const 右 = 居中.length - 居中.trimEnd().length
      expect(Math.abs(左 - 右), `居中：两边空格差 ≤ 1（差一格是多出来的那列给右边）：${JSON.stringify(l)}`).toBeLessThanOrEqual(1)
    }
  })

  it('★ 末列声明 `---:` 也补齐（不补就看不出「靠右」：表格没有右边框，右边界跟着最长那行走）', () => {
    const 两列 = ['| 项 | 数量 |', '| --- | ---: |', '| a | 1 |', '| 长长长 | 12345 |'].join('\n')
    const 行 = renderMarkdownToAnsi(两列, undefined, 40).split('\n').filter((l) => l !== '')
    expect(new Set(行.map((l) => displayWidth(l))).size, '每行一样宽').toBe(1)
    for (const l of 行.slice(2)) {
      const 末 = l.split(' │ ')[1]!
      expect(displayWidth(末), '末列补齐到列宽').toBe(5)
      expect(末, '内容顶到段尾').toBe(末.trimEnd())
    }
  })

  it('不给宽度也画分隔线（与给了「装得下」的宽逐字一致）', () => {
    const 剥 = (行: string[]): string[] => 行.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''))
    expect(剥(画())).toEqual(剥(画(120)))
  })

  it('超宽折行时分隔线跟着缩（宽度 = 各列宽 + 分隔符，不超可用宽）', () => {
    const 行 = 画(20)
    const 线 = 行.find((l) => l.includes('┼'))
    expect(线, '折行时也得有分隔线').toBeDefined()
    expect(displayWidth(线!), '分隔线不超宽').toBeLessThanOrEqual(20)
  })
})

/**
 * 刀35：避头尾在**版式层**也得成立（段落 / 列表都走 `折`）。
 * 起因是实帧：80 列里一段中文，第二行以 `，` 开头——每一行都不超宽，但一眼就是机器折的。
 * 引用块不在这条判据里：它还有一层「折两次」的老问题（内层先折、外层再加 `│ ` 重折），另刀处理。
 */
describe('TUI markdown 避头尾（spec/tui.md 刀35）', () => {
  const 行首禁则 = '、。，．：；？！）］｝』」%'

  it('★ 段落按列硬断时，断点落在逗号上就往回退一个字', () => {
    const 行 = renderMarkdownToAnsi('甲乙丙丁戊，己庚辛壬癸', undefined, 10).split('\n').filter((l) => l !== '')
    expect(行).toEqual(['甲乙丙丁', '戊，己庚辛', '壬癸'])
    for (const l of 行.slice(1)) expect(行首禁则.includes(l[0]!), `行首是标点：${l}`).toBe(false)
  })

  it('★ 列表（悬挂缩进 + 前缀）里也一样：续行不以逗号开头', () => {
    const 行 = renderMarkdownToAnsi('- 甲乙丙丁戊，己庚辛壬癸', undefined, 10).split('\n').filter((l) => l !== '')
    expect(行[0]).toBe('• 甲乙丙丁')
    expect(行[1], '退掉「丁」，续行仍从正文列起').toBe('  戊，己庚')
    for (const l of 行.slice(1)) expect(行首禁则.includes(l.slice(2, 3)), `行首是标点：${l}`).toBe(false)
  })
})

/**
 * 刀36：**块级前缀要先从折行可用宽里扣掉**（引用块的 `│ `、列表的 `• ` / `10. `）。
 *
 * 起因：引用块是「内层先按全宽折一遍 → 外层加 `│ ` 再折一遍」，内层折出来的行已经吃满全宽，
 * 加 2 列前缀就超 ⇒ 外层只能把每行再断一次，引文折成一串残行（12 列下实测 `│ 话，` / `│ 不` /
 * `│ 会撞脸吧。`）。判据因此盯的是「**除最后一行外，每行都吃到大致的满宽**」——残行一眼就能量出来。
 */
describe('TUI 引用块与列表：块级前缀先扣宽（spec/tui.md 刀36）', () => {
  const 宽 = 12

  /** 除最后一行外，每行都得接近满宽（残行 = 折了两次的痕迹）。 */
  const 无残行 = (行: string[], 上限: number, 前缀宽: number): void => {
    for (const l of 行.slice(0, -1)) {
      expect(displayWidth(l), `折出了残行：${JSON.stringify(l)}`).toBeGreaterThanOrEqual(上限 - 前缀宽)
    }
  }

  it('★ 引用块：正文按「全宽 − 2」折，不再折出 `│ 不` 这种残行', () => {
    const 行 = renderMarkdownToAnsi('> 甲乙丙丁戊，己庚辛壬癸子丑寅卯', undefined, 宽).split('\n').filter((l) => l !== '')
    expect(行, '四行，每行都是满的（旧实况：六行残行）').toEqual(['│ 甲乙丙丁', '│ 戊，己庚辛', '│ 壬癸子丑寅', '│ 卯'])
    for (const l of 行) expect(displayWidth(l)).toBeLessThanOrEqual(宽)
    无残行(行, 宽, 2)
  })

  it('★ 引用块里的嵌套列表也跟着扣宽（前缀一层层加起来，不靠外层再折）', () => {
    const 行 = renderMarkdownToAnsi('> - 甲乙丙丁戊己庚辛', undefined, 宽).split('\n').filter((l) => l !== '')
    expect(行).toEqual(['│ • 甲乙丙丁', '│   戊己庚辛'])
  })

  it('★ loose list：item 正文（`paragraph`）也先扣前缀宽，续行不出现残行', () => {
    const 行 = renderMarkdownToAnsi('- 甲乙丙丁戊己庚辛壬癸子丑寅卯\n\n- 第二项也是很长的一句中文内容', undefined, 14)
      .split('\n').filter((l) => l !== '')
    for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(14)
    // 每一项按「14 − 2」折：残行的样子是「一条只剩两个字」的尾巴（旧实况每项都折出三条）
    expect(行).toEqual(['• 甲乙丙丁戊己', '  庚辛壬癸子丑', '  寅卯', '• 第二项也是很', '  长的一句中文', '  内容'])
  })

  it('不给宽 ⇒ 老外观逐字不变（纯函数调用方不受影响）', () => {
    expect(renderMarkdownToAnsi('> 甲乙丙丁戊，己庚辛壬癸子丑寅卯')).toBe('│ 甲乙丙丁戊，己庚辛壬癸子丑寅卯')
    expect(renderMarkdownToAnsi('- 甲\n- 乙')).toBe('• 甲\n• 乙')
  })
})

/**
 * 刀37：块级元素的**视觉分层**（标题三档 / 分隔线画满 / 任务项一个记号）。
 * 起因是把一份两级的真实回答渲出来看：`#` 与 `##` 长得一模一样、`---` 只有 20 列短得像打错字、
 * 任务项顶着 `• [x]` 两个记号。三条都不影响「能不能读」，但都让版心看着像半成品。
 */
describe('TUI 块级元素的视觉分层（spec/tui.md 刀37）', () => {
  const 线 = (宽?: number): string =>
    renderMarkdownToAnsi('上\n\n---\n\n下', undefined, 宽).split('\n').find((l) => l.includes('─'))!

  it('★ 分隔线按可用宽画满（旧实况：固定 20 个 `─`，76 列里短得像打错字）', () => {
    expect(displayWidth(线(40))).toBe(40)
    expect(displayWidth(线(76))).toBe(76)
    expect(displayWidth(线()), '不给宽 ⇒ 维持 20（纯函数调用方逐字不变）').toBe(20)
  })

  it('★ 任务项只有一个记号（旧实况 `• [x] 甲`：两个记号叠在一起）', () => {
    const 行 = renderMarkdownToAnsi('- [x] 甲\n- [ ] 乙\n- 普通项', undefined, 20).split('\n').filter((l) => l !== '')
    expect(行, '任务项交给 `[x]`/`[ ]`，普通项仍挂 `• `').toEqual(['[x] 甲', '[ ] 乙', '• 普通项'])
  })

  it('★ 任务项的续行缩到 `[x] ` 之后（4 列），不回到第 0 列', () => {
    const 行 = renderMarkdownToAnsi('- [x] 一条很长的任务项内容甲乙丙丁戊己庚辛', undefined, 20).split('\n').filter((l) => l !== '')
    expect(行[0]).toBe('[x] 一条很长的任务项')
    for (const l of 行.slice(1)) expect(l.startsWith('    '), `续行缩进 4 列：${JSON.stringify(l)}`).toBe(true)
    for (const l of 行) expect(displayWidth(l)).toBeLessThanOrEqual(20)
  })

  it('★ 三级标题三种外观（旧实况：`#` 与 `##` 都是「粗体 + 下划线」，视觉同权）', () => {
    const 原级 = chalk.level
    chalk.level = 1 // vitest 的 stdout 不是 tty，默认无色；要判下划线/色系得临时拨到 16 色
    try {
      const 序 = (s: string): string => (s.match(/\x1b\[[0-9;]*m/g) ?? []).join('')
      const 一 = renderMarkdownToAnsi('# 一级')
      const 二 = renderMarkdownToAnsi('## 二级')
      const 三 = renderMarkdownToAnsi('### 三级')
      expect(序(一), '一级带下划线').toContain('\u001b[4m')
      expect(序(二), '二级不带下划线').not.toContain('\u001b[4m')
      expect(序(三), '三级换色系（次要色），不是「只少一条下划线」').not.toBe(序(二))
      for (const s of [一, 二, 三]) expect(s, '`#` 是标记不是内容').not.toContain('#')
    } finally {
      chalk.level = 原级
    }
  })
})

/**
 * 刀38：链接与图片的**记号处理**。
 *
 * 两条实帧问题：①「文本就是地址」的链接（autolink、`[url](url)`、`[src/x.ts](src/x.ts)`）
 * 会把同一串 URL 印两遍，第二遍还常把段落挤出一行孤零零的 `(https://…)`；
 * ② 图片原样印 `![alt](url)` —— `#`、```、`|` 那些记号都不印，图片不该例外。
 * 一条不能碰的底线：**地址不裁不省**（终端里链接不可点，唯一的用处是复制）。
 */
describe('TUI 链接与图片（spec/tui.md 刀38）', () => {
  const 剥 = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
  const 出现次数 = (s: string, 子: string): number => s.split(子).length - 1

  it('★ 文本就是地址 ⇒ 只印一次（autolink 与 `[url](url)` 两种写法）', () => {
    const 地 = 'https://example.com/a/b'
    for (const md of [`<${地}>`, `[${地}](${地})`]) {
      const out = renderMarkdownToAnsi(md, undefined, 76)
      expect(剥(out), `${md} 把同一串地址印了两遍`).toBe(地)
      expect(出现次数(剥(out), 地), '一次').toBe(1)
    }
    const 原级 = chalk.level
    chalk.level = 1 // vitest 的 stdout 不是 tty，默认无色；要判「下划线」得临时拨到 16 色
    try {
      expect(renderMarkdownToAnsi(`<${地}>`, undefined, 76), '只印一次也还是「链接」的样子').toContain('\u001b[4m')
    } finally {
      chalk.level = 原级
    }
  })

  it('★ 相对路径的同文链接也只印一次（模型最常见的写法）', () => {
    expect(renderMarkdownToAnsi('改 [src/tui/markdown.ts](src/tui/markdown.ts) 即可。', undefined, 76))
      .toBe('改 src/tui/markdown.ts 即可。')
  })

  it('★ 文本与地址不同 ⇒ 仍补 ` (地址)`（信息不丢）', () => {
    expect(renderMarkdownToAnsi('详见 [官方文档](https://a.b/c) 这一节。', undefined, 76))
      .toBe('详见 官方文档 (https://a.b/c) 这一节。')
  })

  it('★ 地址不裁不省：超长 URL 折行也一字不少（终端里它唯一的用处是复制）', () => {
    const 地 = `https://example.com/${'x'.repeat(80)}`
    const out = 剥(renderMarkdownToAnsi(`[文档](${地})`, undefined, 40))
    expect(out.replace(/\n/g, ''), '完整地址还在').toContain(地)
  })

  it('★ 图片不印 `![alt](url)` 记号：画成 `[图] alt (地址)`，没 alt 就只有地址', () => {
    expect(renderMarkdownToAnsi('![架构图](https://a.b/x.png)', undefined, 76)).toBe('[图] 架构图 (https://a.b/x.png)')
    expect(renderMarkdownToAnsi('![](https://a.b/x.png)', undefined, 76), '没有 alt 就别留两个空格').toBe('[图] (https://a.b/x.png)')
  })
})

describe('TUI 流式 markdown 切块（spec/tui.md 刀6）', () => {
  it('按 marked 顶层块边界切；末尾内容块为未稳定尾部、块内含其尾随空行', () => {
    // lexer：['a', '\n\n', 'b', '\n\n'] → 内容块 2 个 → 前一个稳定、后一个为尾部
    expect(splitStableBlocks('a\n\nb\n\n')).toEqual({ blocks: ['a\n\n'], tail: 'b\n\n' })
    expect(splitStableBlocks('a\n\nb')).toEqual({ blocks: ['a\n\n'], tail: 'b' })
    expect(splitStableBlocks('第一段\n\n第二段\n\n第三段')).toEqual({ blocks: ['第一段\n\n', '第二段\n\n'], tail: '第三段' })
    expect(splitStableBlocks('no boundary')).toEqual({ blocks: [], tail: 'no boundary' })
  })

  it('块内空行/围栏不误切（块边界来自 lexer 而非 \\n\\n 近似）', () => {
    const text = '```\ncode\n\nmore\n```\n\nafter'
    const r = splitStableBlocks(text)
    expect(r.blocks).toEqual(['```\ncode\n\nmore\n```\n\n']) // 代码块内的空行不切
    expect(r.tail).toBe('after')
    expect(r.blocks.join('') + r.tail).toBe(text) // 拼回原文
  })
})

describe('TUI 输入历史（spec/tui.md 刀5）', () => {
  it('historyPrev：从底部依次上翻，到顶停住', () => {
    const h = ['a', 'b', 'c']
    let r = historyPrev(h, -1)
    expect(r).toEqual({ idx: 2, text: 'c' })
    r = historyPrev(h, r.idx)
    expect(r).toEqual({ idx: 1, text: 'b' })
    expect(historyPrev(h, 0)).toEqual({ idx: 0, text: 'a' }) // 到顶停住
  })

  it('historyNext：下翻；越过末条回底部空', () => {
    const h = ['a', 'b']
    expect(historyNext(h, 0)).toEqual({ idx: 1, text: 'b' })
    expect(historyNext(h, 1)).toEqual({ idx: -1, text: '' })
    expect(historyNext(h, -1)).toEqual({ idx: -1, text: '' }) // 已在底部
  })

  it('空历史：不进不退', () => {
    expect(historyPrev([], -1)).toEqual({ idx: -1, text: '' })
  })
})

describe('TUI 按键解析（keys）', () => {
  it('字符 / Enter / Backspace / Ctrl+C / 中文多字节', () => {
    const p = new KeyParser()
    const ev = p.feed(Buffer.from('a\r'))
    expect(ev).toEqual([{ type: 'char', char: 'a' }, { type: 'enter' }])
    const back = new KeyParser().feed(Buffer.from([127]))
    expect(back).toEqual([{ type: 'backspace' }])
    const ctrl = new KeyParser().feed(Buffer.from([3]))
    expect(ctrl).toEqual([{ type: 'ctrl-c' }])
    const zh = new KeyParser().feed(Buffer.from('你', 'utf8'))
    expect(zh).toEqual([{ type: 'char', char: '你' }])
  })

  it('多字节跨 chunk：拆开喂 → 等完整后出字符（无替换符）', () => {
    const bytes = Buffer.from('你', 'utf8') // 3 字节
    const p = new KeyParser()
    expect(p.feed(bytes.subarray(0, 2))).toEqual([]) // 等完整
    const ev = p.feed(bytes.subarray(2))
    expect(ev).toEqual([{ type: 'char', char: '你' }])
  })
})

describe('TUI 工具行结构化（spec/tui.md 刀3）', () => {
  it('pushToolCall：追加 running 行；resolveTool 按 id 更新为 ok/fail', () => {
    let m = emptyTui('daluo TUI')
    m = submitUser(m, '跑测试')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: 'pnpm test' })
    expect(bodyLines(m).join('\n')).toContain('◌ bash pnpm test') // running
    m = resolveTool(m, 'c1', true)
    expect(bodyLines(m).join('\n')).toContain('✓ bash pnpm test') // ok
    m = pushToolCall(m, { toolCallId: 'c2', toolName: 'grep', summary: '关键词' })
    m = resolveTool(m, 'c2', false)
    expect(bodyLines(m).join('\n')).toContain('✗ grep 关键词') // fail
  })

  it('resolveTool：未知 id 不误伤（忽略）', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: '' })
    m = resolveTool(m, 'nope', false)
    expect(bodyLines(m).join('\n')).toContain('◌ bash') // 仍 running
  })

  it('工具行与 assistant 流式共存（互不干扰）', () => {
    let m = emptyTui()
    m = submitUser(m, '问')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'grep', summary: '关键词' })
    m = applyStreamDelta(m, '正在处理')
    m = finishAssistant(m, '完成')

    const text = renderLines(m).join('\n')
    expect(text).toContain('grep 关键词') // 工具行仍在
    expect(text).toContain('完成') // assistant 回复也在
  })

  // 刀18 实帧量到的两条（都在「模型先说半句 → 调工具 → 再说答案」这条路上）：
  it('★ 工具边界固化出的正文段，整轮收尾时也一并收盘（不留「还在流式」的假状态）', () => {
    let m = submitUser(emptyTui(), '问')
    m = applyStreamDelta(m, '先说半句没有换行的话') // 残尾：还没见到换行
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: 'seq' }) // 边界固化 → 一条 running 草稿
    m = resolveTool(m, 'c1', true, '')
    m = applyStreamDelta(m, '答案')
    m = finishAssistant(m, '答案')
    // 两段正文都在，且**都不再是 running**（只收盘最后一条的话，第一段会永远挂着流式态）
    expect(m.entries.filter((e) => e.role === 'assistant').map((e) => e.text)).toEqual(['先说半句没有换行的话', '答案'])
    expect(m.entries.filter((e) => e.running === true)).toEqual([])
  })

  it('★ 收尾时既没有草稿也没有 reply：不落空条目（空条目会在消息区多留一行空白）', () => {
    let m = submitUser(emptyTui(), '问')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: 'seq' })
    m = resolveTool(m, 'c1', true, '')
    const 收尾前 = bodyLines(m).length
    m = finishAssistant(m, '')
    expect(m.entries.some((e) => e.role === 'assistant')).toBe(false)
    expect(bodyLines(m).length).toBe(收尾前) // 屏上行数一行都不多
  })
})

describe('TUI 工具卡正文（spec/tui.md 刀13）', () => {
  const 十二行 = Array.from({ length: 12 }, (_, i) => `LINE-${i + 1}`).join('\n')

  it('★ 结果正文挂到卡上：默认折成「头 2 + 一行还剩几行 + 尾 3」，Ctrl+O 展开后全给、再按折回', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'seq' })
    m = resolveTool(m, 'c1', true, 十二行)
    const 折 = bodyLines(m)
    // 刀91：尾巴要留着——工具的结论与报错几乎总在输出末尾（core `truncateMiddle` 的同一条理由）
    expect(折, '头两行').toContain('  │ LINE-2')
    expect(折, '尾三行').toContain('  │ LINE-12')
    expect(折, '中段折成一行读数').not.toContain('  │ LINE-6')
    expect(折.join('\n')).toContain('… 还有 7 行（Ctrl+O 展开）')

    m = toggleFolds(m)
    expect(bodyLines(m), '展开：12 行全在').toContain('  │ LINE-12')
    expect(bodyLines(m).join('\n'), '展开后不再有折叠提示').not.toContain('还有 7 行')

    m = toggleFolds(m)
    expect(bodyLines(m), '再按一次折回').not.toContain('  │ LINE-6')
  })

  it('缺省 preview（旧调用点/不解正文的宿主）：卡上只有工具行，不冒空正文行', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'read_file', summary: 'a.txt' })
    m = resolveTool(m, 'c1', true)
    expect(bodyLines(m)).toEqual(['✓ read_file a.txt'])
  })

  it('没有可展开的卡时，Ctrl+O 是**空操作**（模型引用不变，不产生一行空条目）', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'x' })
    m = resolveTool(m, 'c1', true, '')
    const before = bodyLines(m)
    expect(toggleFolds(m)).toEqual(m)
    expect(bodyLines(m)).toEqual(before)
  })

  it('新结果一律**从折叠起**：展开状态是当下意图，不跨卡复用', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'a' })
    m = resolveTool(m, 'c1', true, 十二行)
    m = toggleFolds(m) // 用户展开了
    m = pushToolCall(m, { toolCallId: 'c2', toolName: 'bash', summary: 'b' })
    m = resolveTool(m, 'c2', true, 十二行)
    const 行 = bodyLines(m)
    // 两张卡都在，但 c2 是折着的：屏幕上「还有 7 行」这句只该来自新卡
    expect(行.join('\n')).toContain('… 还有 7 行（Ctrl+O 展开）')
    expect(行.filter((l) => l === '  │ LINE-5'), '只有第一张卡是展开的（第二张折着，中段没有）').toHaveLength(1)
    expect(行.filter((l) => l === '  │ LINE-12'), '尾行两张都有——刀91 之后折叠态也留尾').toHaveLength(2)
  })

  it('Ctrl+O 的规则：**全展开才折**，只要还有一张折着就全展开（不做半套的逐卡记忆）', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'a' })
    m = resolveTool(m, 'c1', true, 十二行)
    m = pushToolCall(m, { toolCallId: 'c2', toolName: 'bash', summary: 'b' })
    m = resolveTool(m, 'c2', true, 十二行)
    m = toggleFolds(m) // 有一张折着 ⇒ 全部展开
    expect(bodyLines(m).filter((l) => l === '  │ LINE-12'), '两张都展开').toHaveLength(2)
    m = toggleFolds(m) // 全展开 ⇒ 全折
    expect(bodyLines(m).join('\n')).not.toContain('  │ LINE-6')
  })
})

describe('TUI 思维链块（spec/tui.md 刀15）', () => {
  const 六行 = Array.from({ length: 6 }, (_, i) => `THINK-${i + 1}`).join('\n')

  it('★ 思维链自成一类条目：默认折到 3 行 + 写明还剩几行，Ctrl+O 展开看全、再按折回', () => {
    let m = emptyTui()
    m = applyReasoningDelta(m, 六行)
    const 折 = bodyLines(m)
    expect(折).toContain('✻ 思考中…') // 流式中：如实标「还在想」
    // 刀91：头 1 尾 2——思考的结论也在末尾；而尾巴在流式时一直动，等于免费的「它还活着」
    expect(折).toContain('  │ THINK-1')
    expect(折).toContain('  │ THINK-6')
    expect(折, '中段折掉').not.toContain('  │ THINK-3')
    expect(折.join('\n')).toContain('… 还有 3 行（Ctrl+O 展开）')

    m = toggleFolds(m)
    expect(bodyLines(m), '展开：6 行全在').toContain('  │ THINK-6')
    expect(bodyLines(m).join('\n'), '展开后不再有折叠提示').not.toContain('还有 3 行')

    m = toggleFolds(m)
    expect(bodyLines(m), '再按一次折回').not.toContain('  │ THINK-4')
  })

  it('回合收尾：头从「思考中…」变成「思考」——不收的话屏幕上永远停着假话', () => {
    let m = emptyTui()
    m = applyReasoningDelta(m, '想一下')
    m = finishAssistant(m, '答案')
    const 行 = bodyLines(m).join('\n')
    expect(行).toContain('✻ 思考')
    expect(行).not.toContain('思考中')
  })

  it('增量续接同一条：多片思维链归到一个块里，不一片一个 ✻', () => {
    let m = emptyTui()
    m = applyReasoningDelta(m, '第一片\n')
    m = applyReasoningDelta(m, '第二片')
    expect(m.entries.filter((e) => e.role === 'reasoning')).toHaveLength(1)
    expect(m.entries[0]?.text).toBe('第一片\n第二片')
  })

  it('空增量 ⇒ 原样返回：不凭空开一个空块', () => {
    const m = emptyTui()
    expect(applyReasoningDelta(m, '')).toEqual(m)
  })

  it('模型不吐思维链（没有 reasoning 增量）⇒ 屏上**一个 ✻ 都没有**（不表态就不画）', () => {
    let m = emptyTui()
    m = applyStreamDelta(m, '只有正文\n')
    m = finishAssistant(m, '只有正文')
    expect(bodyLines(m).join('\n')).not.toContain('✻')
  })

  it('次序：思维链在答案之前——一次性响应（正文先到、reasoning 后到）也插在前面', () => {
    let m = emptyTui()
    m = applyStreamDelta(m, '答案正文\n') // 先到的是正文（非 SSE 的 JSON 响应就是一次给齐）
    m = applyReasoningDelta(m, '先想了想')
    const 行 = bodyLines(m)
    const i思考 = 行.findIndex((l) => l.includes('✻'))
    const i答案 = 行.findIndex((l) => l.includes('答案正文'))
    expect(i思考, '思考块在屏上').toBeGreaterThanOrEqual(0)
    expect(i答案, '答案在屏上').toBeGreaterThanOrEqual(0)
    expect(i思考).toBeLessThan(i答案)
    m = finishAssistant(m, '答案正文')
    // 收尾时不再多出一段重复的正文（草稿原位收尾，不新推一条）
    expect(bodyLines(m).join('\n').match(/答案正文/g)).toHaveLength(1)
  })
})

/**
 * **首屏卡片不该被一条系统回执赶走**（刀78，用户实机：「设置 theme 之后，顶上就没内容了」）。
 *
 * 现场：旧口径的「空会话」= `entries.length === 0`。`/theme` 的回执一进消息区，判定就变成「说过话了」
 * ⇒ `bodyLines` 换成对话画法（只剩那一行回执）、`bodyRows` 换成下沿对齐（补在上面）⇒ 37 行终端里
 * 顶上三十多行纯空白、一行字贴底。判据错在**把「屏上有东西」当成「说过话」**：系统回执是这一屏的旁白，
 * 不是对话内容，它不该改变「这一屏还是首屏」这件事。
 */
describe('首屏卡片与系统回执（spec/tui.md 刀78）', () => {
  const 只有回执 = (): TuiModel => pushSystem(emptyTui(), '主题：浅色 ⇒ 现在用浅色')

  it('★ 只来了系统回执 ⇒ 仍算「还没说过话」（旁白不改变这一屏是什么）', () => {
    expect(空对话(emptyTui())).toBe(true)
    expect(空对话(只有回执()), '★ 一行回执就把首屏判成「说过话了」').toBe(true)
    // 真说过话就不算：user / assistant 任一条都算；残尾与忙碌态同理（屏幕上正有模型在写）
    expect(空对话(submitUser(emptyTui(), '你好'))).toBe(false)
    expect(空对话({ ...emptyTui(), streamTail: '半' })).toBe(false)
  })

  it('★ 卡片与回执**都在**：卡片在前、回执接在它后面（不是二选一）', () => {
    const 行 = bodyLines(只有回执())
    const 文 = 行.join('\n')
    expect(文, '★ 首屏卡片没了（用户实机看到的就是这一屏全空）').toContain('◆ 大罗 daluo')
    expect(文, '★ 回执没了').toContain('主题：浅色 ⇒ 现在用浅色')
    const 卡 = 行.findIndex((l) => l.includes('◆ 大罗 daluo'))
    const 回 = 行.findIndex((l) => l.includes('主题：浅色'))
    expect(卡, '★ 顺序反了：回执跑到卡片前面').toBeLessThan(回)
  })

  it('零条回执 ⇒ 形状与刀54/刀55 完全一致（不多出一行空行）', () => {
    expect(bodyLines(emptyTui())).toEqual(起手提示())
  })

  it('★ 有回执也仍按首屏排版（贴顶、余量补下面）；不是「对话语义」的下沿对齐', () => {
    // 这一条钉的是 `bodyRows` 的分支：判成对话就会把那一行推到屏幕最底下（实机那一屏的样子）
    const 高 = 20
    const 行 = bodyRows({ helpOpen: false, help: { lines: [] }, model: 只有回执(), height: 高 })
    expect(行.length).toBe(高)
    const 首 = 行.findIndex((l) => l !== '')
    expect(首, '★ 顶上留了三十多行空白：走了下沿对齐').toBeLessThanOrEqual(1)
  })
})
