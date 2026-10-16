/**
 * 版式判据（spec/tui.md 刀18）：栅格 / 分区 / 表头。
 *
 * 为什么这些要**钉在判据里**：版式是「看起来对不对」的东西，光靠人眼在终端里看，改一次漂一次
 * （实帧量到的四条不同左边距就是这么长出来的）。这里把不变量的**度量化**：
 * 每个条目的正文都从同一列起、条目之间有且只有一行空隙、表头恒为一行。
 */
import { describe, expect, it } from 'vitest'

import {
  bodyHeight, CHROME_ROWS, contentWidth, divider, GLYPH, GUTTER, headerLine, mark, PAGE_MARGIN, shortenPath,
} from '../src/tui/layout.ts'
import { bodyRows, menuRow } from '../src/tui/chrome.ts'
import { displayWidth } from '../src/tui/text-width.ts'
import {
  applyReasoningDelta, applyStreamDelta, bodyLines, emptyTui, finishAssistant, pushSystem, pushToolCall,
  renderLines, resolveTool, submitUser, 起手提示, type TuiModel,
} from '../src/tui/screen.ts'

describe('版式常量（layout）', () => {
  it('内容宽 = 终端列数 - 左右页边距；拿不到终端宽度时用兜底', () => {
    expect(contentWidth(100)).toBe(100 - 2 * PAGE_MARGIN)
    expect(contentWidth(undefined)).toBe(80 - 2 * PAGE_MARGIN)
    // 极窄终端不返回 0 或负数（负宽会让 ink 把整行折成一个字一列）
    expect(contentWidth(2)).toBeGreaterThanOrEqual(1)
  })

  /**
   * ★ **钉底**（刀23）的算式不变量：`表头 + 分隔线 + 消息区 + 输入区 + 状态栏 ≡ 终端行数`。
   *
   * 为什么这条要在单测里钉着：ink 只给根节点设宽度、**不设高度**，根盒是「内容高度」——
   * 消息区一旦用 `flexGrow` 而内容为空，它拿到的是 0 行，整块塌到顶部贴在表头下面（实帧量到）。
   * 算式钉住以后，输入区与状态栏的位置就与内容多少无关了：恒在最后两行。
   */
  it('★ bodyHeight：三块的行数加起来 = 终端行数（输入区与状态栏恒在最后两行）', () => {
    const 补 = (termRows: number, extraRows: number): number => CHROME_ROWS + extraRows + bodyHeight(termRows, extraRows)
    expect(补(34, 1), '多行输入区（1 行）').toBe(34)
    expect(补(40, 6), '输入区 6 行').toBe(40)
    expect(补(24, 2), '模态层开着时输入区让位（extraRows 只剩补全列表那点）').toBe(24)
    // 终端极矮：宁可挤掉 chrome 也不给 0 行（0 行消息区 = 看不见正文），故有下限 3
    expect(bodyHeight(6, 1)).toBe(3)
    expect(bodyHeight(0, 0)).toBe(3)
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

  /**
   * ★ 刀23 的**钉底**：消息区恒占 `height` 行（内容不足补空行）。
   *
   * 为什么这条是整套版式的**支点**：ink 的根盒是内容高度（`calculateLayout` 只 `setWidth`），
   * 三块的落点只能由内容行数决定 ⇒ 只要消息区行数会随对话多少变，「输入区与状态栏钉在最后两行」
   * 就是句空话（实帧：空会话时整块塌在顶部）。这里把「行数恒定」钉死，位置那条在真 pty 里判（e2e 刀23）。
   */
  it('★ 钉底：消息区恒占 `height` 行——空会话补空行，行数不随对话长短变', () => {
    const 高 = 20
    for (const m of [emptyTui(), 全会话()]) {
      const 行 = bodyRows({ helpOpen: false, help: { lines: [] }, model: m, height: 高 })
      expect(行.length, '内容多少都一样：正好 height 行').toBe(高)
    }
    // 空会话：起手提示那两行（刀27）占住最后两行，其余全是补出来的空行
    const 空 = bodyRows({ helpOpen: false, help: { lines: [] }, model: emptyTui(), height: 高 })
    expect(空.filter((l) => l === '').length, '空会话只补得起手提示之外的行').toBe(高 - 起手提示().length)
    // 帮助面板那一路也补（面板与消息区共用这块地方，行数不一致会让输入区上下跳）
    expect(bodyRows({ helpOpen: true, help: { lines: ['甲', '乙'] }, model: emptyTui(), height: 高 }).length).toBe(高)
    // 已经够长：原样返回，不截断（截断是 ink 的折行与 `overflowY` 的事，不在这里做第二份）
    const 长 = bodyRows({ helpOpen: false, help: { lines: [] }, model: emptyTui(), height: 2 })
    expect(长.length, '高度比内容还小 ⇒ 至少不能把内容吃掉').toBeGreaterThanOrEqual(2)
  })

  /**
   * ★ 刀27 的**下沿对齐**：内容不足时空行补在**上面**（对话从输入区上方长起来）。
   *
   * 为什么（实帧看到的）：补在下面时，短会话是一坨内容吊在表头底下、输入区与它隔着二十几行空白——
   * 每看一次回答眼睛都要在屏幕两头跑一趟。补在上面之后，最新一行**永远**挨着输入区（与「吸底」
   * 是同一条语义的两种情形：内容没满时靠补白对齐，满了靠滚动对齐）。
   */
  it('★ 下沿对齐：消息区内容不足时，空行补在**上面**（最后一条内容紧挨输入区）', () => {
    const 高 = 12
    let m = emptyTui()
    m = submitUser(m, '就一句')
    const 行 = bodyRows({ helpOpen: false, help: { lines: [] }, model: m, height: 高 })
    expect(行.length, '行数照旧恒定').toBe(高)
    const 首内容 = 行.findIndex((l) => l !== '')
    expect(行[首内容], '第一行内容就是那句').toContain('就一句')
    expect(首内容, '前面全是补出来的空行（补在上面）').toBe(高 - 行.filter((l) => l !== '').length)
    expect(行[行.length - 1], '最后一行不留空：内容贴着输入区').not.toBe('')
    // 帮助面板**不跟着转**：它是文档，吸顶（判据同上一条，这里只钉方向不同）
    const 面板 = bodyRows({ helpOpen: true, help: { lines: ['甲', '乙'] }, model: m, height: 高 })
    expect(面板[0], '面板第一行就是内容（吸顶）').toBe('甲')
    expect(面板[高 - 1], '面板的空白补在下面').toBe('')
  })

  /**
   * ★ 刀27 的**空会话起手提示**：一句对话都没有时，那一屏得告诉人「能干什么」。
   *
   * 为什么把它当判据（此前是一整屏空白）：这一屏只出现一次（说过一句话就再没有这个空位），
   * 而它承载的是**入口**（`?` / `@` / `!` / `/model`）——这些入口是产品面，不该只存在于帮助面板里。
   */
  it('★ 空会话摆起手提示（入口清单），一说话就没', () => {
    const 提示 = 起手提示()
    expect(提示.length, '两三行：不占地方，也别只写一句「请输入」').toBeGreaterThanOrEqual(2)
    for (const l of 提示) expect(l.startsWith(mark(GLYPH.system)), '用系统色点 ⇒ 渲染层按行首压暗').toBe(true)
    // 每一条都是真入口（键位表 / 命令表里都有），且都要出现在提示里
    const 全文 = 提示.join('\n')
    for (const 入口 of ['Enter', 'Ctrl+J', '?', '@', '!', '/model']) expect(全文, `${入口} 是入口，提示里要提`).toContain(入口)
    expect(bodyLines(emptyTui()), '空会话 ⇒ 就是这提示').toEqual(提示)
    // 有草稿（还没提交）也还是空会话：提示不该在敲字时闪掉
    expect(bodyLines({ ...emptyTui(), input: '半句' })).toEqual(提示)
    // 一有内容（哪怕只有残尾）就换成真内容
    expect(bodyLines(全会话())).not.toContain(提示[0]!)
    expect(bodyLines(applyStreamDelta(emptyTui(), '正在想')), '有残尾 ⇒ 已经不是空会话').not.toEqual(提示)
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

/**
 * 补全候选表**一行一条**（刀29）。
 *
 * 为什么这条也得有判据：候选表的行数不是「好看不好看」，而是 `app.ts` 的 `height` 算式里的一项
 * （`menuRows` 按**一项一行**数）。80 列下说明折了行，6 条候选实占 13 行 ⇒ 多出来的 7 行没算进
 * `height`，消息区被顶出屏幕。屏上那 13 行肉眼看得见，但它**为什么**是 13 行（而不是 6 行）只有把
 * 行宽不变量钉住才说得清。
 */
describe('补全候选表一行一条（menuRow，刀29）', () => {
  it('短项：标记 + 名字 + 说明，三段拼起来就是那一行', () => {
    const r = menuRow({ label: '/help', describe: '键位与命令一览' }, 76, true)
    expect(r).toEqual({ 标记: '▸ ', 名: '/help', 说明: '键位与命令一览' })
    expect(menuRow({ label: '/help', describe: '键位与命令一览' }, 76, false).标记).toBe('  ')
  })

  it('★ 说明超宽 ⇒ 裁到 `…` 收尾（不折行：续行会看着像多出来一条候选）', () => {
    for (const 宽 of [12, 20, 40]) {
      const r = menuRow({ label: '/context', describe: '上下文读数：窗口 / 当前压力 / 上一轮实测 / 压缩保留窗口' }, 宽, true)
      const 行 = `${r.标记}${r.名}${r.说明 === '' ? '' : `  ${r.说明}`}`
      expect(displayWidth(行), `宽 ${宽} 下超了：${JSON.stringify(行)}`).toBeLessThanOrEqual(宽)
      if (r.说明 !== '') expect(r.说明.endsWith('…'), '裁了就得留痕').toBe(true)
    }
  })

  it('★ 名字自己超宽（窄终端 + 长路径）：名字也裁——一行一条是硬约束（行数进 `height` 算式）', () => {
    const r = menuRow({ label: '@packages/core/src/session/context-budget.ts', describe: '' }, 20, false)
    expect(displayWidth(`${r.标记}${r.名}`)).toBeLessThanOrEqual(20)
    expect(r.名.endsWith('…')).toBe(true)
    expect(r.说明, '文件候选本来就没有说明').toBe('')
  })

  it('宽字/emoji 说明按**显示列**算，且不会留下第二个 `…`', () => {
    const r = menuRow({ label: '/x', describe: '🚀很长的中文说明' + 'x'.repeat(30) }, 20, true)
    expect(displayWidth(`▸ /x  ${r.说明}`)).toBeLessThanOrEqual(20)
    expect(r.说明.match(/…/g)).toHaveLength(1)
  })

  it('极窄宽（比标记还窄）也不炸：宁可行是空的，也不许把这一行撑成两行', () => {
    const r = menuRow({ label: '/context', describe: '说明' }, 2, true)
    expect(r.标记).toBe('▸ ')
    expect(r.名).toBe('')
    expect(r.说明).toBe('')
  })
})
