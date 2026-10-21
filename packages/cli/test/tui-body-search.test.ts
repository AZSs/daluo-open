/**
 * 消息区搜索的纯函数（`spec/tui.md` 刀82）。
 *
 * 三处必须钉死的地方：
 * 1. **搜的是渲染行**（`bodyLines` 的产物）——包括**带 ANSI 的**行：不去色就会「屏上明明有这个词、
 *    搜出来 0 条」（`●` 那类标记行整行都被染过色）。
 * 2. **新 → 旧**的顺序：刚看过的那句在近处，按一下 `Ctrl+F` 打关键词，第一个跳的该是它。
 * 3. **取消要回原位**（`origin`）：搜了一圈没找到，`Esc` 之后视口不能停在最后一个命中上。
 */
import { describe, expect, it } from 'vitest'
import chalk from 'chalk'
import type { Key } from 'ink'

import {
  bodySearchHint, bodySearchKey, centerOn, currentHit, matchBody, openBodySearch,
  type BodyHit, type BodySearchState,
} from '../src/tui/body-search.ts'
import { highlightMatch } from '../src/tui/highlight-match.ts'
import {
  applyStreamDelta, bodyLines, emptyTui, expandFolds, finishAssistant, pushSystem, pushToolCall, resolveTool, submitUser,
  type TuiModel,
} from '../src/tui/screen.ts'
import { DARK } from '../src/tui/theme.ts'
import { displayWidth, 去Sgr } from '../src/tui/text-width.ts'

/** 一份「什么都没按」的 key（ink 的 `Key` 字段全是必填）。 */
function 键(改: Partial<Key> = {}): Key {
  return {
    upArrow: false, downArrow: false, leftArrow: false, rightArrow: false,
    pageDown: false, pageUp: false, home: false, end: false,
    return: false, escape: false, ctrl: false, shift: false, tab: false,
    backspace: false, delete: false, meta: false, ...改,
  } as Key
}

/** 一屏消息：`MARK-1..MARK-6` 六条旁白（每条一行，行与行之间有空行 ⇒ 实际行号要算）。 */
function 会话(): TuiModel {
  let m = emptyTui()
  for (let i = 1; i <= 6; i++) m = pushSystem(m, `MARK-${i}`)
  return m
}

const 命中行 = (hits: readonly BodyHit[]): number[] => hits.map((h) => h.行)

describe('消息区搜索：命中集（matchBody）', () => {
  it('空查询 / 纯空白 ⇒ 空集（还没说要找什么，别先把视口拽走）', () => {
    expect(matchBody(会话(), undefined, '')).toEqual([])
    expect(matchBody(会话(), undefined, '   ')).toEqual([])
  })

  it('★ 带 ANSI 的行也搜得到，且命中文本是**去色之后**的', () => {
    // chalk 在非 TTY 测试环境里默认**禁色**（level 0），不打开就造不出带色行——那这条判据是空的。
    const 原级 = chalk.level
    chalk.level = 1
    // 助手正文走 markdown → ANSI（代码块带词法着色），这是**真的**带色行；旁白是纯文本。
    const m = finishAssistant(
      applyStreamDelta(submitUser(emptyTui(), '看下代码'), '```ts\nconst CODEWORD = 1\n```'),
      '```ts\nconst CODEWORD = 1\n```',
    )
    expect(bodyLines(m).some((l) => l.includes('\u001b[')), '这一屏确实带色（否则这条判据是空的）').toBe(true)
    const hits = matchBody(m, undefined, 'CODEWORD')
    chalk.level = 原级
    expect(hits, '带色的行也要搜得到（屏上有，就该搜得着）').toHaveLength(1)
    expect(hits[0]!.文本, '★ 命中文本带着转义序列 —— 它要进提示行/判据，读的得是人看得见的那部分').not.toContain('\u001b[')
  })

  it('大小写不敏感（用户记的是那句话，不是它当初的大小写）', () => {
    expect(命中行(matchBody(会话(), undefined, 'mark-4'))).toHaveLength(1)
  })

  it('★ 新 → 旧：第一个命中是最靠近底部的那条', () => {
    const m = 会话()
    const hits = matchBody(m, undefined, 'MARK')
    expect(hits).toHaveLength(6)
    expect(命中行(hits), '升序就等于从最旧开始找，翻的第一下落在很早以前').toEqual([...命中行(hits)].sort((a, b) => b - a))
    expect(hits[0]!.文本).toContain('MARK-6')
  })

  it('行号是 `bodyLines` 的 0 基下标（`centerOn` 与视口同一套坐标）', () => {
    const m = 会话()
    const 行们 = bodyLines(m)
    for (const h of matchBody(m, undefined, 'MARK')) {
      expect(行们[h.行]!.replace(/\u001b\[[0-9;]*m/gu, '')).toContain(h.文本)
    }
  })
})

describe('消息区搜索：视口（centerOn / currentHit）', () => {
  it('摆在窗口中间（上下文各一半），且**不重开吸底**', () => {
    const r = centerOn(10, 4, 100)
    expect(r).toEqual({ scrollTop: 8, follow: false })
  })

  it('贴顶/贴底时夹住（不露出空白）', () => {
    expect(centerOn(0, 10, 100).scrollTop).toBe(0)
    expect(centerOn(99, 10, 100).scrollTop, '夹到 maxTop').toBe(90)
    expect(centerOn(5, 10, 8).scrollTop, '内容还不满一屏').toBe(0)
  })

  it('命中集变短时 `currentHit` 夹一次（`idx` 可能落在界外）', () => {
    const hits: BodyHit[] = [{ 行: 3, 文本: 'x' }]
    const s: BodySearchState = { query: 'x', origin: { scrollTop: 0, follow: true }, idx: 9 }
    expect(currentHit(hits, s)).toEqual(hits[0])
    expect(currentHit([], s)).toBeUndefined()
  })
})

describe('消息区搜索：键位（bodySearchKey）', () => {
  const 环境 = { height: 10, 总行数: 100 }
  const 起始 = (): BodySearchState => openBodySearch({ scrollTop: 7, follow: false })

  it('Esc / Ctrl+C ⇒ 取消；Enter ⇒ 留下（两者都不改状态，收尾在壳里）', () => {
    expect(bodySearchKey(起始(), [], '', 键({ escape: true }), 环境).关闭).toBe('cancel')
    expect(bodySearchKey(起始(), [], 'c', 键({ ctrl: true }), 环境).关闭).toBe('cancel')
    expect(bodySearchKey(起始(), [], '', 键({ return: true }), 环境).关闭).toBe('confirm')
  })

  it('字符追加、Backspace 退格（退成空 ⇒ 回原位）', () => {
    const 一 = bodySearchKey(起始(), [], 'MARK', 键(), 环境).state
    expect(一.query).toBe('MARK')
    const 二 = bodySearchKey(一, [], '', 键({ backspace: true }), 环境)
    expect(二.state.query).toBe('MAR')
    const 空 = bodySearchKey({ ...一, query: 'M' }, [], '', 键({ backspace: true }), 环境)
    expect(空.state.query).toBe('')
    expect(空.滚动, '★ 退成空 ⇒ 视口回到打开前（不能停在上一次的命中上）').toEqual({ scrollTop: 7, follow: false })
  })

  it('↑ 更早一条 / ↓ 更近一条，两端循环；并给出居中的滚动位置', () => {
    const hits: BodyHit[] = [{ 行: 90, 文本: 'a' }, { 行: 50, 文本: 'b' }, { 行: 10, 文本: 'c' }]
    const s = 起始()
    const 上1 = bodySearchKey(s, hits, '', 键({ upArrow: true }), 环境)
    expect(上1.state.idx).toBe(1)
    expect(上1.滚动).toEqual(centerOn(50, 10, 100))
    const 上到顶 = bodySearchKey({ ...s, idx: 2 }, hits, '', 键({ upArrow: true }), 环境)
    expect(上到顶.state.idx, '循环回最新那条').toBe(0)
    const 下 = bodySearchKey(s, hits, '', 键({ downArrow: true }), 环境)
    expect(下.state.idx, '↓ 在 0 处循环到最旧').toBe(2)
    expect(bodySearchKey(s, [], '', 键({ upArrow: true }), 环境).滚动, '没有命中 ⇒ 不动').toBeUndefined()
  })

  it('★ 其它键都被吞（返回的 state 不变，但调用方一律 `return`）', () => {
    const s = 起始()
    for (const k of [{ tab: true }, { pageUp: true }, { ctrl: true }, { meta: true }]) {
      expect(bodySearchKey(s, [], '', 键(k), 环境).state, JSON.stringify(k)).toEqual(s)
    }
  })
})

describe('消息区搜索：提示行（bodySearchHint）', () => {
  const s: BodySearchState = { query: 'MARK', origin: { scrollTop: 0, follow: true }, idx: 2 }

  it('宽裕档：查询词 + 命中序号/总数 + 三个键位', () => {
    const 行 = bodySearchHint(s, 11, 120)
    expect(行).toContain('/ MARK▏')
    expect(行).toContain('命中 3/11')
    for (const 段 of ['↑↓ 翻', 'Enter 留下', 'Esc 取消']) expect(行).toContain(段)
  })

  it('没命中 / 还没输入 说的是不同的话（`0/0` 那种读数等于没说）', () => {
    expect(bodySearchHint(s, 0, 120)).toContain('没有命中')
    expect(bodySearchHint({ ...s, query: '' }, 0, 120)).toContain('输入关键词')
  })

  it('★ 宽度不变量：每一档都不超宽，且极窄时仍留着「怎么退出去」', () => {
    for (const 宽 of [8, 14, 20, 30, 44, 60, 80, 120]) {
      const 行 = bodySearchHint(s, 11, 宽)
      expect(displayWidth(行), `${宽}: ${JSON.stringify(行)}`).toBeLessThanOrEqual(宽)
    }
    // 18 列起够放最短档（`/ MARK▏ · 3/11 · Esc`），退出口必须还在——丢了就等于把人关在搜索里
    for (const 宽 of [20, 30, 44, 60, 80, 120]) {
      expect(bodySearchHint(s, 11, 宽), `${宽} 列`).toContain('Esc')
    }
  })
})

/**
 * 命中处**标出来**（刀83）：跳过去之后还得让人一眼看见「哪个词是你要找的」。
 *
 * 这一组的第一判据不是「有没有反色」，而是**可见文本一个字都没变**——`highlightMatch` 插的是
 * SGR 序列（零宽），一旦它顺手改了字符，外层的「按宽折行 / 裁剪」就全错了（多折一行 = 又吃掉
 * 一格消息区）。第二条才是「原样式没被搞坏」：`bodyLines` 的行里有词法着色，反色得与它共存。
 */
/**
 * 刀87：**折叠起来的正文也搜得到**。这是刀82 自己记下的边界（「要搜它得先 `Ctrl+O` 展开」），
 * 而「刚才那条命令的报错怎么写的」恰恰最常在那里面。做法：搜索期间用 `expandFolds` 的副本。
 * 这里判的是**两份模型的对照**——同一句话，折叠态搜不到、展开态搜得到；顺带钉住展开后
 * 行号坐标变了（所以壳必须用**同一份**模型去画，见 `BodySearchApi.模型`）。
 */
describe('搜得到折叠起来的正文（刀87）', () => {
  const 造 = (): TuiModel => {
    let m = submitUser(emptyTui(), '跑一条命令')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: '' })
    // 12 行 > 折叠阈值 5 ⇒ **中段**（`ONLY-LINE-6`）默认折在卡里，屏上看不见。
    // 末行 `ONLY-LINE-12` 例外：刀91 起折叠态也留尾，它本来就是可见的（下面第二条判据钉这一点）。
    return resolveTool(m, 'c1', true, Array.from({ length: 12 }, (_, i) => `ONLY-LINE-${i + 1}`).join('\n'))
  }

  it('★ 对照：折叠态搜不到中段、展开态搜得到（同一句话，两个答案）', () => {
    const m = 造()
    expect(matchBody(m, 100, 'ONLY-LINE-6'), '折叠着 ⇒ 渲染行里没有它').toEqual([])
    const 展 = expandFolds(m)
    const 中 = matchBody(展, 100, 'ONLY-LINE-6')
    expect(中.length, '展开之后恰好一条').toBe(1)
    expect(中[0]!.文本).toContain('ONLY-LINE-6')
    // 行号是**展开后**坐标系里的：用它去切 `bodyLines(展)` 必须切到同一行
    expect(去Sgr(bodyLines(展, DARK, 100)[中[0]!.行] ?? '')).toContain('ONLY-LINE-6')
  })

  it('★ 折叠态**尾行本来就看得见**（刀91 起折叠加了尾巴）⇒ 它也搜得到', () => {
    // 这条不是刀87 的补充，而是刀91 改了折叠形状之后**必须重判**的一件事：那条「折叠态搜不到」
    // 的判据换成了中段样本，尾行则反过来可搜——两句话都得钉住，否则「搜不到」会被误当成通用结论。
    expect(matchBody(造(), 100, 'ONLY-LINE-12').length, '折叠态就画出来了').toBe(1)
  })

  it('★ 展开后总行数变大（所以壳那一侧必须换成同一份模型去画）', () => {
    const m = 造()
    expect(bodyLines(expandFolds(m), DARK, 100).length).toBeGreaterThan(bodyLines(m, DARK, 100).length)
  })
})

describe('命中处高亮（highlightMatch，刀83）', () => {
  const 反 = '\u001b[7m'
  const 收 = '\u001b[27m'

  it('★ 可见文本与显示宽**一点都不变**（插的是零宽序列）', () => {
    for (const line of ['abMARKcd', '\u001b[32m● \u001b[39mMARK x', '中🙂MARK文']) {
      const 高亮 = highlightMatch(line, 'MARK')
      expect(去Sgr(高亮), line).toBe(去Sgr(line))
      expect(displayWidth(高亮), line).toBe(displayWidth(line))
    }
  })

  it('命中处包上反色（前后紧贴，不多不少）', () => {
    expect(highlightMatch('abMARKcd', 'MARK')).toBe(`ab${反}MARK${收}cd`)
  })

  it('★ 原样式保留：命中前后的着色序列原样不动', () => {
    const 行 = '\u001b[32m● 工具\u001b[39m 要跑 MARK 这条'
    const 高亮 = highlightMatch(行, 'MARK')
    expect(高亮.startsWith('\u001b[32m● 工具\u001b[39m 要跑 ')).toBe(true)
    expect(高亮).toContain(`${反}MARK${收}`)
  })

  it('★ 命中区间里遇到 `\\u001b[0m`（全重置）要**补回**反色（否则后半截没标上）', () => {
    const 行 = `\u001b[31mMAR\u001b[0mK\u001b[39m 结尾`
    const 高亮 = highlightMatch(行, 'MARK')
    const 位置 = 高亮.indexOf('\u001b[0m')
    expect(高亮.slice(位置 + '\u001b[0m'.length), '★ 重置之后反色没补回来').toContain(`${反}K`)
  })

  it('大小写不敏感；没有命中 / 空词 ⇒ 原样返回（同一个字符串）', () => {
    expect(highlightMatch('xx mark yy', 'MARK')).toContain(`${反}mark${收}`)
    const 原 = 'abc'
    expect(highlightMatch(原, 'MARK'), '没命中').toBe(原)
    expect(highlightMatch(原, '   '), '空词').toBe(原)
  })

  it('一行里同一个词只标**第一处**（全标会把那一行刷成一片）', () => {
    const 高亮 = highlightMatch('MARK-MARK', 'MARK')
    expect(高亮.split(反)).toHaveLength(2)
  })

  it('中文与 emoji 按码点推进（不劈代理对）', () => {
    expect(highlightMatch('中🙂MARK文', 'MARK')).toBe(`中🙂${反}MARK${收}文`)
  })
})
