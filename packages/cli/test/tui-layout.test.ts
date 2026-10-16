/**
 * 版式判据（spec/tui.md 刀18）：栅格 / 分区 / 表头。
 *
 * 为什么这些要**钉在判据里**：版式是「看起来对不对」的东西，光靠人眼在终端里看，改一次漂一次
 * （实帧量到的四条不同左边距就是这么长出来的）。这里把不变量的**度量化**：
 * 每个条目的正文都从同一列起、条目之间有且只有一行空隙、表头恒为一行。
 */
import { describe, expect, it } from 'vitest'

import {
  contentWidth, divider, GLYPH, GUTTER, headerLine, mark, PAGE_MARGIN, shortenPath,
} from '../src/tui/layout.ts'
import { displayWidth } from '../src/tui/text-width.ts'
import {
  applyReasoningDelta, applyStreamDelta, bodyLines, emptyTui, finishAssistant, pushSystem, pushToolCall,
  renderLines, resolveTool, submitUser, type TuiModel,
} from '../src/tui/screen.ts'

describe('版式常量（layout）', () => {
  it('内容宽 = 终端列数 - 左右页边距；拿不到终端宽度时用兜底', () => {
    expect(contentWidth(100)).toBe(100 - 2 * PAGE_MARGIN)
    expect(contentWidth(undefined)).toBe(80 - 2 * PAGE_MARGIN)
    // 极窄终端不返回 0 或负数（负宽会让 ink 把整行折成一个字一列）
    expect(contentWidth(2)).toBeGreaterThanOrEqual(1)
  })

  it('分隔线按显示列数给够；宽 0 ⇒ 空串（不画一条负长度的线）', () => {
    expect(displayWidth(divider(40))).toBe(40)
    expect(divider(0)).toBe('')
    expect(divider(-3)).toBe('')
  })

  it('★ 标记字形**两两不同**且各占 1 列——这是 `app.ts` 按行首判色的前提', () => {
    const 字形 = Object.values(GLYPH)
    expect(new Set(字形).size, '字形撞车会把助手正文首行染成工具色（并盖掉 markdown 的 ANSI）').toBe(字形.length)
    for (const g of 字形) expect(displayWidth(g), `${g} 必须是 1 列宽，否则栅格当场歪`).toBe(1)
    expect(displayWidth(mark(GLYPH.user))).toBe(2) // 标记 + 空格 = 正文起点
  })

  it('短路径：家目录写成 `~`、只留尾两段（表头一行装得下的关键）', () => {
    expect(shortenPath('/Users/me/proj/src/deep', '/Users/me')).toBe('~/…/src/deep')
    expect(shortenPath('/private/var/folders/t5/xyz/T/shot', undefined)).toBe('…/T/shot')
    expect(shortenPath('/Users/me/proj', '/Users/me')).toBe('~/proj') // 本来就短：原样（不硬塞 `…`）
    expect(shortenPath('/tmp', undefined)).toBe('/tmp')
    expect(shortenPath('/Users/me', '/Users/me')).toBe('~')
  })

  it('★ 表头恒为**一行**：超宽硬裁不折行（折一行就少吃一行消息区）', () => {
    const 长 = headerLine({ title: '', model: 'gpt-5-codex-preview', cwd: '/a/b/c/d/e/f/g/h' }, 30)
    expect(长).not.toContain('\n')
    expect(displayWidth(长)).toBeLessThanOrEqual(30)
    expect(长.endsWith('…')).toBe(true)
    // 没超宽就不裁（不塞多余的省略号），且**有名字用名字**（`/rename` 的用处：一屏认出是哪次会话）
    const 短 = headerLine({ title: '修好了缓存失效', model: 'm', cwd: '/tmp/x' })
    expect(短).toBe('daluo TUI · 修好了缓存失效 · m · /tmp/x')
    expect(短).not.toContain('…')
    // 没起名 ⇒ **不摆会话 id**：表头答「这是什么、在哪」，身份读数在 `/status`（id 会挤掉模型与路径）
    expect(headerLine({ title: '', model: 'm', cwd: '/tmp/x' })).toBe('daluo TUI · m · /tmp/x')
  })
})

describe('消息区栅格（screen，刀18）', () => {
  /** 一个「什么条目都有」的会话：用户 / 助手 / 工具 / 思维链 / 系统。 */
  const 全会话 = (): TuiModel => {
    let m = submitUser(emptyTui(), '看一下缓存 key')
    m = applyReasoningDelta(m, '先看构造')
    m = applyStreamDelta(m, '答案是 `hash(cwd)`\n')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: 'grep key' })
    m = resolveTool(m, 'c1', true, 'LINE-1')
    m = finishAssistant(m, '答案是 `hash(cwd)`')
    m = pushSystem(m, '已把本会话命名为「x」')
    return m
  }

  /**
   * ★ **核心判据**：所有条目的正文都从第 `GUTTER` 列起。
   * 反过来读：只要有一条条目的标记漏了（或标记后忘了空格），这一条立刻红——实帧里那四条
   * 互不相同的左边距，就是「没人量过这件事」长出来的。
   */
  it('★ 每个条目的正文从同一列起（标记 + 空格 = GUTTER 列）', () => {
    const 行 = bodyLines(全会话()).filter((l) => l !== '')
    const 标记行 = 行.filter((l) => Object.values(GLYPH).some((g) => l.startsWith(mark(g))))
    expect(标记行.length, '五种条目都该出现在这一场里').toBeGreaterThanOrEqual(5)
    const 列 = 标记行.map((l) => displayWidth(l.slice(0, GUTTER)))
    expect(new Set(列), '每条的标记列宽必须都是 2（正文从第 3 列起）').toEqual(new Set([GUTTER]))
    for (const l of 标记行) expect(displayWidth(l.slice(GUTTER, GUTTER + 1))).toBeGreaterThan(0) // 标记后紧跟正文
  })

  it('条目之间**恰好一行**空隙（块读得开，又不至于把屏幕切碎）', () => {
    const 行 = bodyLines(全会话())
    expect(行.filter((l) => l === '').length, '四条条目边界 + 助手块内自己的空行').toBeGreaterThanOrEqual(4)
    expect(行[0], '首行不留空（版式从表头下来就是内容）').not.toBe('')
    expect(行[行.length - 1], '末行不留空（否则输入区上方多一块白）').not.toBe('')
    // 连续两行空 = 多留了一块：条目之间只许一行
    for (let i = 1; i < 行.length; i++) if (行[i] === '') expect(行[i - 1]).not.toBe('')
  })

  it('工具卡正文与思维链正文挂 `│` 规则线（卡片里的内容与卡片头分层）', () => {
    const 行 = bodyLines(全会话())
    expect(行).toContain('  │ LINE-1')
    expect(行.some((l) => l.startsWith('  │ '))).toBe(true)
    expect(行.some((l) => l.startsWith(mark(GLYPH.ok)))).toBe(true)
  })

  it('headless 的输入行也用同一个标记（`/` 与用户行长得一样）', () => {
    const m = { ...emptyTui('daluo TUI'), input: '在打的草稿' }
    expect(renderLines(m).join('\n')).toContain(`${mark(GLYPH.user)}在打的草稿`)
  })
})

describe('流式残尾在工具调用处固化（刀18 顺带修掉实帧里的一处粘连）', () => {
  it('★ 上一轮的半行不会被拼到下一轮的正文上（实帧里印成 `先看一下缓存 key## 排查结论`）', () => {
    let m = emptyTui()
    m = submitUser(m, '看一下缓存 key')
    // 模型先说一句话（**没有换行**）就去调工具：这句话此刻在 streamTail 里，还没落进条目
    m = applyStreamDelta(m, '先看一下缓存 key 是怎么算的')
    expect(m.streamTail, '还没见到换行：半行不固化').not.toBe('')
    m = pushToolCall(m, { toolCallId: 'c1', toolName: 'bash', summary: 'grep' })
    expect(m.streamTail, '工具调用意味着「这一轮的话说完了」⇒ 残尾就地固化').toBe('')
    // 下一轮的正文接着流
    m = applyStreamDelta(m, '## 排查结论\n缓存靠 hash 算\n')
    const 行 = bodyLines(m)
    const 尾行 = 行.find((l) => l.includes('先看一下缓存 key 是怎么算的'))
    expect(尾行, '上一轮那句自成一行').toBeDefined()
    expect(尾行, '不粘下一轮的标题').not.toContain('排查结论')
    expect(行.some((l) => l.includes('排查结论') && !l.includes('先看一下'))).toBe(true)
  })

  it('反向：没有工具调用时残尾照旧留在 streamTail（不凭空造条目）', () => {
    let m = applyStreamDelta(emptyTui(), '半行')
    expect(m.entries).toHaveLength(0)
    expect(m.streamTail).toBe('半行')
  })
})
