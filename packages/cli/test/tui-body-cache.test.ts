/**
 * **消息区渲染缓存与 `entries` 不可变**（刀70，`spec/tui.md` 第 70 条）。
 *
 * 现场是这样报的：「在 AI 输出内容的场景下滚动，会卡」。量化（200 条消息 / 5257 行、108 列）：
 * 滚一格 **16.6ms**、滚 20 格 **332ms** —— 因为滚动路径里 `bodyLines` 被调了**两遍**
 * （一遍算 total、一遍渲染视口），每遍都是全量重折行 + 全量 markdown 拼装；触控板一次手势连发十几格，
 * 于是拖一下就掉帧。流式那一侧每帧 **9ms**，与滚动叠加就更明显。
 *
 * 修法是两级缓存（条目级 + 整块级），而它的**前提**是 `entries` 不可变——缓存按引用认「内容变没变」，
 * 原地 `push`/`text +=` 会让引用不变而内容变了，缓存于是端出上一帧（屏上少内容，且查不出原因）。
 * 所以这个文件里有**两类**判据：缓存生效的证据（命中计数 / 引用相等），以及让它安全的契约
 * （旧 model 一个字段都不许被改）。
 */
import chalk from 'chalk'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  applyReasoningDelta,
  applyStreamDelta,
  bodyLines,
  finishAssistant,
  pushSystem,
  pushToolCall,
  resolveTool,
  submitUser,
  toggleFolds,
  屏幕缓存统计,
  type TuiModel,
} from '../src/tui/screen.ts'
import { DARK, LIGHT } from '../src/tui/theme.ts'

const 宽 = 100

function 空(): TuiModel {
  return { header: '', footer: '', entries: [], agents: [], streamTail: '', input: '', busy: false, follow: true, scrollTop: 0 }
}

/** chalk 在非 TTY 下自动关色：要断言「颜色真的打出来了」就得显式开、用完还原（同 `tui-theme.test.ts`）。 */
const 原级别 = chalk.level
function 在色深<T>(level: 1 | 3, f: () => T): T {
  chalk.level = level
  try { return f() } finally { chalk.level = 原级别 }
}

/**
 * 造一个 n 条对话的会话。每条都是 system 标题 + assistant 正文 + 工具卡三件：
 * assistant 走 markdown（**带主题色**，判「主题进没进键」只能靠它——system/plain 不上色）、
 * 工具卡走 `染色` + 折行（判折行与宽有关）。
 */
function 会话(n: number, 后缀 = ''): TuiModel {
  let m = 空()
  for (let i = 0; i < n; i += 1) {
    m = pushSystem(m, `## 第 ${i} 条\n\n第 ${i} 段正文，够长，会折行；再加一个 \`inline\` 与 [链接](https://e.com)。${后缀}`)
    m = applyStreamDelta(m, `第 ${i} 段回答：\`code\` 与 **粗体**，也够长，会折行。\n`)
    m = finishAssistant(m, '')
    m = pushToolCall(m, { toolCallId: `t${i}`, toolName: 'bash', summary: 'pnpm test' })
    m = resolveTool(m, `t${i}`, true, `+ 第 ${i} 行\n- 旧的第 ${i} 行`)
  }
  return m
}

/** 把统计清零（缓存是模块级的，跨用例共享）。 */
function 清零(): void {
  屏幕缓存统计.命中 = 0
  屏幕缓存统计.未命中 = 0
  屏幕缓存统计.条目命中 = 0
  屏幕缓存统计.条目未命中 = 0
}

/** 滚动只改 `scrollTop`/`follow`（`scrollByLines` 的语义），`entries` 引用不变。 */
const 滚动 = (m: TuiModel, scrollTop: number, follow = false): TuiModel => ({ ...m, scrollTop, follow })

describe('bodyLines 缓存（刀70）：滚动不许重算', () => {
  beforeEach(清零)

  it('★ 滚动后 `entries` 不变 ⇒ 整段行**同一个数组引用**（滚一格不再重折行）', () => {
    const m = 会话(30)
    const 首 = bodyLines(m, DARK, 宽)
    清零()
    const 滚 = 滚动(m, 7)
    const 再 = bodyLines(滚, DARK, 宽)
    expect(再, '★ 引用相等 = 整块缓存命中（没有重算）').toBe(首)
    expect(屏幕缓存统计.命中, '命中一次').toBe(1)
    expect(屏幕缓存统计.未命中, '★ 一次都没重算').toBe(0)
    expect(屏幕缓存统计.条目未命中, '★ 连条目都没重算').toBe(0)
  })

  it('滚动路径里连调两遍（算 total + 渲染视口，`app.ts` 就是这么调的）也只算一次', () => {
    let m = 会话(30)
    bodyLines(m, DARK, 宽) // 预热
    清零()
    for (let i = 0; i < 10; i += 1) {
      m = 滚动(m, i * 3)
      bodyLines(m, DARK, 宽).length // ① 算滚动上限
      bodyLines(m, DARK, 宽) //        ② 渲染
    }
    expect(屏幕缓存统计.未命中, '★ 20 次调用，一次重算都没有').toBe(0)
  })

  it('★ 流式一帧只让**尾部那一条**失效（前缀条目全部命中）', () => {
    let m = 会话(20)
    m = applyStreamDelta(m, '第一段\n第二段')
    bodyLines(m, DARK, 宽) // 预热
    清零()
    m = applyStreamDelta(m, '\n第三段（这一行是新的）')
    bodyLines(m, DARK, 宽)
    expect(屏幕缓存统计.条目未命中, '★ 只有尾部那条 assistant 换了对象 ⇒ 只它重算').toBe(1)
    // 前缀 = 20 组 × (system + assistant + tool) = 60 条，全部按引用命中
    expect(屏幕缓存统计.条目命中, '★ 前缀 60 条全部命中（整块只重算了一处）').toBe(60)
  })

  it('★ 主题与宽都进键：换主题 / 换宽度不许端出旧 ANSI 或旧折行', () => {
    // 色深 3 才打得出 hex（浅色主题的槽全是 hex）；文本带后缀，避免与别条用例共用 markdown LRU 键
    // （LRU 键里没有色深——先被无色渲过一遍，这里就再也拿不到 ANSI 了）
    在色深(3, () => {
      const m = 会话(6, '（主题判据专用）')
      const 深 = bodyLines(m, DARK, 宽)
      const 浅 = bodyLines(m, LIGHT, 宽)
      expect(浅, '换主题就得重渲（不然屏上还是上一套颜色）').not.toBe(深)
      expect(浅.join('\n'), '浅色主题的 ANSI 与深色不同').not.toBe(深.join('\n'))
      const 窄 = bodyLines(m, DARK, 60)
      expect(窄, '换宽度就得重折行（不然折点还留在旧列上）').not.toBe(深)
      expect(窄.length, '更窄 ⇒ 行数更多').toBeGreaterThan(深.length)
    })
  })

  it('★ 流式残尾**不进缓存**：它每帧在长，但不许让主体失效', () => {
    const m = 会话(8)
    const 无尾 = bodyLines(m, DARK, 宽)
    const 有尾 = bodyLines({ ...m, streamTail: '半行', busy: true }, DARK, 宽)
    expect(有尾, '带残尾 ⇒ 返回新数组（残尾要拼在后面）').not.toBe(无尾)
    expect(有尾.length, '多出残尾那几行').toBeGreaterThan(无尾.length)
    // 主体部分逐行相同（残尾是追加，不是重排）
    expect(有尾.slice(0, 无尾.length)).toEqual(无尾)
    expect(有尾.join('\n'), '忙碌标记跟着残尾走').toContain('▊')
  })
})

describe('entries 不可变（刀70）：缓存的正确性前提', () => {
  it('★ `submitUser` 不碰旧 model（原地 push 会让缓存端出上一帧）', () => {
    const m = 空()
    const 后 = submitUser(m, '你好')
    expect(m.entries, '旧 model 的数组还是空的').toHaveLength(0)
    expect(后.entries, '新的那份才有条目').toHaveLength(1)
    expect(后.entries).not.toBe(m.entries)
  })

  it('★ `applyStreamDelta` 换的是**尾部那一条的对象**（前缀对象引用不变）', () => {
    let m = pushSystem(空(), '前一条')
    m = applyStreamDelta(m, '甲\n乙\n')
    const 前对象 = m.entries[0]
    const 前数组 = m.entries
    m = applyStreamDelta(m, '丙\n')
    expect(前数组, '旧数组没被改').toHaveLength(2)
    expect(前数组[1], '旧条目对象没被改').toMatchObject({ text: '甲\n乙\n' })
    expect(m.entries[0], '★ 前缀条目的对象引用不变（否则整块缓存每帧全失效）').toBe(前对象)
    expect(m.entries[1], '尾部是**新**对象').not.toBe(前数组[1])
  })

  it('★ `applyReasoningDelta` / `finishAssistant` / `resolveTool` / `toggleFolds` 都不原地改', () => {
    let m = 会话(3)
    m = applyStreamDelta(m, '正在说的半句')
    // 一条**还在 running** 的工具卡：`resolveTool` 只认 running，否则它会走「找不到 ⇒ 原样返回」那条路，
    // 判据就成了空的（这条坑刀70 首跑踩过）
    m = pushToolCall(m, { toolCallId: 'pending-2', toolName: 'bash', summary: 'pnpm lint' })
    const 快照 = structuredClone(m)
    applyReasoningDelta(m, '想一想')
    finishAssistant(m, '这是整段回答')
    resolveTool(m, 'pending-2', false, '新预览')
    toggleFolds(m)
    expect(m, '★ 一串变更函数调下来，原 model 一个字都没变').toEqual(快照)
  })

  it('★ 工具结果换对象：同一条只改一次，其余条目引用不变', () => {
    const m = pushToolCall(会话(4), { toolCallId: 'pending-1', toolName: 'bash', summary: 'pnpm build' })
    const 目标 = m.entries.length - 1
    const 前对象 = m.entries[目标]
    const 后 = resolveTool(m, 'pending-1', false, '失败正文')
    expect(后.entries[目标], '被改的那条换了对象').not.toBe(前对象)
    expect(后.entries[目标], '状态落成 fail').toMatchObject({ toolStatus: 'fail', toolPreview: '失败正文' })
    expect(m.entries[目标], '旧 model 里还是 running').toMatchObject({ toolStatus: 'running' })
    expect(后.entries[0], '别的条目引用不变').toBe(m.entries[0])
    expect(后.entries).not.toBe(m.entries)
  })
})
