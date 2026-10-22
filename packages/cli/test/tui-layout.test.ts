/**
 * 版式判据（spec/tui.md 刀18）：栅格 / 分区 / 表头。
 *
 * 为什么这些要**钉在判据里**：版式是「看起来对不对」的东西，光靠人眼在终端里看，改一次漂一次
 * （实帧量到的四条不同左边距就是这么长出来的）。这里把不变量的**度量化**：
 * 每个条目的正文都从同一列起、条目之间有且只有一行空隙、表头恒为一行。
 */
import { describe, expect, it } from 'vitest'
import chalk from 'chalk'

import {
  bodyHeight, CARD_RULE, CHROME_ROWS, contentWidth, CONTINUATION, divider, GLYPH, GUTTER, headerLine, mark,
  PAGE_MARGIN, shortenPath,
} from '../src/tui/layout.ts'
import { bodyRows, dialogPadRows, dialogPanelHeight, helpHint, inputWindow, menuBlockRows, menuRow, menuTopPad, menuView, menuWindow } from '../src/tui/chrome.ts'
import { DARK } from '../src/tui/theme.ts'
import { openDialog } from '../src/tui/dialog.ts'
import { displayWidth } from '../src/tui/text-width.ts'
import {
  applyReasoningDelta, applyStreamDelta, bodyLines, emptyTui, finishAssistant, initialModel, pushSystem, pushToolCall,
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
    // 空会话：横幅 + 三条入口（刀48）**居中偏上**，其余是补出来的空行
    const 空 = bodyRows({ helpOpen: false, help: { lines: [] }, model: emptyTui(), height: 高 })
    const 非空 = (ls: string[]): number => ls.filter((l) => l !== '').length
    expect(非空(空), '非空行数 = 起手提示那几条（其余是补出来的空行）').toBe(非空(起手提示()))
    const 首 = 空.findIndex((l) => l !== '')
    // 最后一个**非空**行的下标。别写成 `空.map(...).at(-1)`：末行是补出来的空行时它恒为 -1，
    // 于是「下方留白」那条算出来永远是 `height`，看着绿、其实什么都没判（刀48 第一版就这个毛病）。
    const 末 = 空.reduce((a, l, i) => (l === '' ? a : i), -1)
    expect(空[首], '★ 横幅是第一条内容（刀48）').toContain('◆')
    // 空会话是**首屏**，不是对话：上 40% / 下 60%（刀48）。两个方向都要钉——
    // 变异实测：把 `Math.floor(缺 * 0.4)` 改成 `0`（贴顶，刀48 之前那版），只写「不贴顶」这类
    // 松判据仍然绿，因为下沿对齐时空行全在下面，`首 > 0` 靠提示自带的那行空行也能凑出来。
    const 缺 = 高 - 起手提示().length
    // 刀54：首屏是**贴顶**的入口卡片（表头下留一行），不是刀48 的「居中偏上」——
    // 40% 上留白在卡片撑满宽之后反过来读成「上面空一片」（用户实机截图圈的就是那块）。
    const 上 = 缺 > 2 ? 1 : 0
    expect(首, '★ 上方只留一口气（卡片贴顶）').toBe(上)
    expect(高 - 1 - 末, '★ 其余全补在下面（补在上面会让上留白不止一行）').toBe(缺 - 上)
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
  it('★ 空会话摆一张**入口卡片**（顶边带名字、六段入口、一条示例），一说话就没', () => {
    const 提示 = 起手提示()
    // 刀54：从「一行横幅 + 三行提示」换成**带边框的卡片**——用户在 34 行终端里圈出上下两片空白，
    // 说「太空了」；有边界的块本身就在说「这一屏是完整的」（同 claude code / dsh-TUI 的首屏）。
    expect(提示[0], '★ 顶边：`╭─ ◆ 大罗 daluo …`').toMatch(/^╭─ ◆ 大罗 daluo/)
    expect(提示.at(-1), '★ 底边').toMatch(/^╰─+╯$/)
    // 80 列 ⇒ 大字单列：边框 2 + 空行 2 + 图形/六段 6 + 空行 1 + 示例 2 + 空行 1 = 13
    // （落款那两行要壳传 `身份` 才画，`bodyLines(emptyTui())` 这里没有 ⇒ 13；刀55 的判据另钉）
    expect(提示.length, '大字卡片 13 行（80 列：图形 6 行 + 六段单列）').toBe(13)
    for (const l of 提示) {
      expect(l.startsWith('╭') || l.startsWith('╰') || l.startsWith('│'), '每一行都是卡片的一部分').toBe(true)
    }
    for (const 段名 of ['开始', '文件', '模型', '会话', '浏览', '其它']) {
      expect(提示.join('\n'), `★ 六段入口都在（与 \`?\` 键位表同源）：${段名}`).toContain(段名)
    }
    expect(提示.join('\n'), '一条「能照着打的」示例').toContain('试试')
    // 每一条都是真入口（键位表 / 命令表里都有），且都要出现在提示里
    const 全文 = 提示.join('\n')
    for (const 入口 of ['Enter', 'Ctrl+J', '?', '@', '!', '/model']) expect(全文, `${入口} 是入口，提示里要提`).toContain(入口)
    expect(bodyLines(emptyTui()), '空会话 ⇒ 就是这提示').toEqual(提示)
    // 有草稿（还没提交）也还是空会话：提示不该在敲字时闪掉
    expect(bodyLines({ ...emptyTui(), input: '半句' })).toEqual(提示)
    // 一有内容（哪怕只有残尾）就换成真内容
    expect(bodyLines(全会话()).some((l) => l.startsWith('◆ ')), '横幅只在空会话出现').toBe(false)
    expect(bodyLines(applyStreamDelta(emptyTui(), '正在想')), '有残尾 ⇒ 已经不是空会话').not.toEqual(提示)
  })

  /**
   * 起手通知（`bootNotices`，`spec/settings.md` 作用域缺口段的前置②）。
   *
   * 这两条钉的是**做错的两个方向**：① 零条通知却改了屏（多一行空条目 ⇒ 首屏多一片空白）；
   * ② 有通知就把入口卡片顶掉（刀78 之前的事故：系统条目被当成「已经有对话」）。
   */
  it('★ 零条起手通知 ⇒ 与 emptyTui() 逐字等价（不在屏上留空条目）', () => {
    const 空 = emptyTui()
    const 起手 = initialModel()
    // 逐字等价：模型整份相等（不只是「屏上看起来一样」——空条目在屏上是一行空白，肉眼容易漏）
    expect(起手, '无通知 ⇒ 模型与 emptyTui() 相等').toEqual(空)
    expect(起手.entries.length, '不许多出空条目').toBe(0)
    expect(bodyLines(initialModel()), '屏上也必须是那张卡片').toEqual(起手提示())
    expect(bodyLines(initialModel([])), '显式空数组同义').toEqual(起手提示())
  })

  it('★ 有起手通知 ⇒ 卡片照旧在（系统条目不算「已经说过话」），且通知排在卡片之前', () => {
    const 通知 = "项目级设置：.daluo/settings.json 里 3 项被忽略（permission.* 只能用户级）"
    const m = initialModel([通知])
    // ① 空会话判据没被破坏：bodyLines 仍然是「卡片 + 旁白」，不是只印通知
    const 屏 = bodyLines(m)
    expect(屏[0], '首屏第一行仍是卡片顶边，不是通知').toMatch(/^╭─ ◆ 大罗 daluo/)
    expect(屏.join('\n'), '卡片六段入口还在').toContain('试试')
    expect(屏.join('\n'), '★ 通知也得真说出来（不能只进模型不渲染）').toContain('被忽略')
    // ② 顺序：通知在卡片**之后**行里的旁白位置——即卡片整块先出现
    const 卡片 = 起手提示()
    expect(屏.slice(0, 卡片.length), '卡片是完整一块，通知不许插进卡片中间').toEqual(卡片)
    expect(屏.slice(卡片.length).join('\n'), '旁白区里就是那条通知').toContain('permission.*')
    // ③ 多条的相对顺序保留（先发生的在上）
    const 多条 = initialModel(['第一件', '第二件']).entries.map((e) => e.text)
    expect(多条.slice(-2)).toEqual(['第一件', '第二件'])
    expect(initialModel(['第一件', '第二件']).entries.every((e) => e.role === 'system'), '起手通知是系统条目').toBe(true)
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

/**
 * ★ 刀56：候选表**开窗滚动**（以前是硬截断 6 条 + 一行「…还有更多（继续打字收窄）」）。
 *
 * 为什么截断是错的那一版：真帧里 `/` 的候选表停在 `/export`，下面一行「…还有更多（继续打字收窄）」——
 * 于是 `/vim` 这种排在字母序末尾的命令**游标根本走不到**，只能靠继续打字收到它，而收窄的前提是
 * 你已经知道那条命令叫什么。用户圈的就是这行字：要「滚出来或者全展示」。
 *
 * 判据为什么落在 `menuWindow` 这个纯函数上：它是「屏上摆哪几条」的唯一算式，而 `app.ts` 的
 * `menuRows` 用同一份算高（画的行数与算的行数必须一致，否则消息区被顶出屏幕——刀29 踩过）。
 */
describe('候选表的滚动窗口（menuWindow，刀56）', () => {
  it('候选比一屏少 ⇒ 全展示，上下都不出读数', () => {
    const w = menuWindow(4, 2, 9)
    expect(w).toEqual({ start: 0, end: 4, 上: 0, 下: 0 })
  })

  it('★ 游标在前几行时窗口不动（贴顶，不出「上面还有」）', () => {
    const w = menuWindow(16, 3, 9)
    expect(w.start).toBe(0)
    expect(w.end).toBe(9)
    expect(w.上, '顶部不留「上面还有 0 条」这种话').toBe(0)
    expect(w.下).toBe(7)
  })

  it('★ 游标走到哪儿窗口跟到哪儿（贴底滚动），到底时最后一条在窗口里', () => {
    const w = menuWindow(16, 15, 9)
    expect(w.end, '到底：窗口贴住末尾').toBe(16)
    expect(w.下).toBe(0)
    expect(w.上).toBe(7)
    // 游标必须可见——这是「以前选不到」那个 bug 的正向判据
    expect(15 >= w.start && 15 < w.end, '游标落在窗口内').toBe(true)
  })

  it('上限比总数还大 / 为 0 / 游标越界：都不炸，且夹在合法范围里', () => {
    expect(menuWindow(3, 0, 99)).toEqual({ start: 0, end: 3, 上: 0, 下: 0 })
    expect(menuWindow(5, 0, 0)).toEqual({ start: 0, end: 0, 上: 0, 下: 5 })
    const w = menuWindow(5, 99, 2)
    expect(w.end).toBeLessThanOrEqual(5)
    expect(w.上 + w.end - w.start + w.下, '三段加起来恒等于总数').toBe(5)
  })
})

/**
 * ★ 刀90：**候选表顶上留一行呼吸**。
 *
 * 缺口来自 118×37 的真帧：消息区最后一行 `改完记得跑一次 npm test。` 与候选项 `▸ /allow-dir …`
 * **紧贴**，两处缩进还都是 4 列 ⇒ 补全表读起来像正文的续行（正文自己也可能以 `/` 开头）。
 *
 * 判据分两层：
 * ① 那行空白**真的画出来了**（`menuView` 的首行是 `' '`——不是空串，刀18：`''` 会被 ink 裁掉）；
 * ② **画的行数 == 算的行数**：`app.ts` 把 `menuRows` 交给 `height` 算式，多算一行就把消息区顶出屏幕
 *    （刀29 踩过），少算一行就把状态栏顶出屏幕。两处现在读同一个 `menuBlockRows`，这里逐组比。
 */
describe('候选表顶上的一行呼吸（刀90）', () => {
  /**
   * 一个元素里的**文字**（`menuView` 返回 `createElement` 的产物，`props` 在这一层没有具名类型；
   * 候选行的 children 是「标记 + 名字 + 说明元素」的数组，说明是嵌套元素 ⇒ 只拼字符串那几段）。
   */
  const 文本 = (node: unknown): string => {
    const c = (node as { props?: { children?: unknown } } | undefined)?.props?.children
    return Array.isArray(c) ? c.filter((x): x is string => typeof x === 'string').join('') : typeof c === 'string' ? c : ''
  }

  const 画 = (o: { items: number; cur: number; 上限: number; 让位?: boolean; 索引中?: boolean; 搜索行?: string | null }): {
    items: readonly { label: string }[]
    cur: number
    行上限: number
    让位: boolean
    候选中: boolean
    索引中: boolean
    搜索行: string | null
    宽: number
  } => ({
    items: Array.from({ length: o.items }, (_, i) => ({ label: `/cmd${String(i)}` })),
    cur: o.cur,
    行上限: o.上限,
    让位: o.让位 === true,
    候选中: o.让位 !== true,
    索引中: o.索引中 === true,
    搜索行: o.搜索行 ?? null,
    宽: 80,
  })

  it('★ 候选中恒多占一行；不候选时一行都不占', () => {
    expect(menuTopPad(true)).toBe(1)
    expect(menuTopPad(false)).toBe(0)
    expect(menuBlockRows({ 让位: false, 候选中: false, 窗口: menuWindow(3, 0, 9), 索引中: false, 搜索行: false })).toBe(0)
  })

  it('★ 首行是一行空白（写成空格，不是空串）', () => {
    const rows = menuView(画({ items: 3, cur: 0, 上限: 12 }), DARK)
    expect(rows.length, '呼吸 + 3 条候选').toBe(4)
    expect(文本(rows[0]), '空行要给个空格——空串那行会被 ink 裁掉').toBe(' ')
    expect(文本(rows[1]), '第二行才是第一条候选').toContain('/cmd0')
  })

  it('★ 画的行数 == 算的行数（多种条数/游标/上限，含上/下读数）', () => {
    for (const o of [
      { items: 0, cur: 0, 上限: 12 },
      { items: 3, cur: 0, 上限: 12 },
      { items: 16, cur: 0, 上限: 9 },
      { items: 16, cur: 3, 上限: 9 },
      { items: 16, cur: 15, 上限: 9 },
      { items: 5, cur: 0, 上限: 0 },
    ]) {
      const 入参 = 画(o)
      const w = menuWindow(入参.items.length, 入参.cur, 入参.行上限)
      expect(menuView(入参, DARK).length, `候选中 ${String(o.items)} 条、上限 ${String(o.上限)}`).toBe(
        menuBlockRows({ 让位: false, 候选中: true, 窗口: w, 索引中: false, 搜索行: false }),
      )
    }
  })

  it('★ 让位（面板/提问）⇒ 一行不画也不算；索引中/搜索行各占一行、不带呼吸', () => {
    const 让位 = 画({ items: 3, cur: 0, 上限: 12, 让位: true })
    expect(menuView(让位, DARK)).toEqual([])
    expect(menuBlockRows({ 让位: true, 候选中: false, 窗口: menuWindow(3, 0, 12), 索引中: true, 搜索行: true })).toBe(0)

    const 索引 = menuView({ ...画({ items: 0, cur: 0, 上限: 12 }), 候选中: false, 索引中: true }, DARK)
    expect(索引.length).toBe(1)
    expect(文本(索引[0]), '索引提示不是空行').toContain('索引')

    const 搜 = menuView({ ...画({ items: 0, cur: 0, 上限: 12 }), 候选中: false, 搜索行: 'foo' }, DARK)
    expect(搜.length).toBe(1)
    expect(menuBlockRows({ 让位: false, 候选中: false, 窗口: menuWindow(0, 0, 12), 索引中: false, 搜索行: true })).toBe(1)
  })
})

/**
 * ★ 刀30：**消息区的正文自己折行**（80 列实帧量到的三处）。
 *
 * 为什么必须自己折（不能再交给 ink）：ink 折超宽行时只重写**盒的** padding、**不补正文自己的缩进**——
 * 实帧里 ① 用户长句的续行落到第 2 列（与 `❯` 同列，看着像新起一条没有标记的条目）、
 * ② 工具卡正文的续行落到**第 0 列**（`  │ ` 那 4 列页边距被整段吃掉）、
 * ③ 长草稿把整帧撑到 39 行（消息区超了 `height`，状态栏被顶出屏幕）。
 *
 * 折行只能发生在**进窗口之前**（`bodyLines`）：`visibleBodyLines` 的裁剪与 `scrollByLines` 的滚动上限
 * 都按**行数**算——折在渲染层就会「状态栏读数与屏上对不上、滚不到末尾」（刀29 的 `overlay-keys` 同源）。
 *
 * 边界（刀30 写下、**刀31 改掉了**）：那会儿写着「assistant 的 markdown 行不折，自带版式，交给 ink」。
 * 80 列实帧证明交给 ink 是错的——ink 折超宽行时**不补正文自己的前缀**：代码框与引用的 `│ ` 在续行上
 * 消失、段落/列表续行掉回版心左沿、长链接被从中间劈开。刀31 因此自研了 ANSI-aware 折行
 * （`ansi-wrap.ts`），markdown 现在**按宽折**（在渲染器里折，续行跟着重放前缀），判据也跟着改成
 * 「折了，且每一行都还是完整的一版」（见下面那条边界的用例）。
 */
describe('消息区按宽折行（screen，刀30）', () => {
  /** 窄终端下的内容宽：40 列去掉左右页边距。 */
  const 窄 = 40 - 2 * PAGE_MARGIN

  /** 折行时每行都不得超宽（按**显示列**算：中文/宽字/emoji 都算 2 列的地方不能漏）。 */
  const 每行不超 = (行: string[], 宽: number): void => {
    for (const l of 行) expect(displayWidth(l), `超宽：${JSON.stringify(l)}`).toBeLessThanOrEqual(宽)
  }

  it('不给宽度 ⇒ 一行不折（老调用方与 headless 渲染逐字不变）', () => {
    const 长 = 'x'.repeat(200)
    let m = submitUser(emptyTui(), 长)
    m = pushSystem(m, 长)
    const 行 = bodyLines(m)
    expect(行, '长句还是一行').toContain(`${mark(GLYPH.user)}${长}`)
    expect(行).toContain(`${mark(GLYPH.system)}${长}`)
  })

  it('★ 用户长句：续行以 `CONTINUATION` 起头（2 列缩进），且拼回原文一字不差', () => {
    // 没有空白的长话：断点只会落在字与字之间 ⇒ 拼回来必须**一字不差**（有空白时断点处的空白是允许丢的）
    const 原话 = '这是一句很长的话'.repeat(8)
    const 行 = bodyLines(submitUser(emptyTui(), 原话), undefined, 窄)
    每行不超(行, 窄)
    expect(行.length, '长句必须折成多行').toBeGreaterThan(1)
    expect(行[0]!.startsWith(mark(GLYPH.user)), '首行挂 `❯`').toBe(true)
    for (const l of 行.slice(1)) expect(l.startsWith(CONTINUATION), '续行缩到正文列（旧行为：落在第 2 列）').toBe(true)
    // 续行去掉缩进、首行去掉标记，拼起来必须还是那句原话（折行不许吃字、不许塞字）
    const 拼回 = 行[0]!.slice(mark(GLYPH.user).length) + 行.slice(1).map((l) => l.slice(CONTINUATION.length)).join('')
    expect(拼回).toBe(原话)
  })

  it('★ 工具卡正文：**每一行**都以 `CARD_RULE` 起头（旧行为：续行落到第 0 列，页边距被吃掉）', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'printf' })
    m = resolveTool(m, 'c1', true, 'X'.repeat(200))
    const 行 = bodyLines(m, undefined, 窄)
    每行不超(行, 窄)
    const 正文 = 行.filter((l) => l.includes('X'))
    expect(正文.length, '200 个 X 在 36 列里必须折成多行').toBeGreaterThan(1)
    for (const l of 正文) expect(l.startsWith(CARD_RULE), '卡片正文的每一行都从 `  │ ` 起（0 列是刀30 的 bug）').toBe(true)
  })

  it('★ 工具行头（`✓ bash …`）也折，且折完的行数 = 屏上行数（`bodyRows` 与 `bodyLines` 同源）', () => {
    let m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'S'.repeat(120) })
    m = resolveTool(m, 'c1', true, 'ok')
    const 宽 = 60 - 2 * PAGE_MARGIN
    const 行 = bodyLines(m, undefined, 宽)
    每行不超(行, 宽)
    expect(行.filter((l) => l.includes('S')).length, '摘要撑不下 ⇒ 折行').toBeGreaterThan(1)
    // 视口用的行数必须与渲染用的一致（否则状态栏的「上面/下面还有」与屏上对不上）
    const 高 = 40
    const 视口 = bodyRows({ helpOpen: false, help: { lines: [] }, model: m, height: 高, 宽 })
    expect(视口.length, '钉底：折出来的行多了，补的空行就得少').toBe(高)
    expect(视口.filter((l) => l !== '').length).toBe(行.length)
  })

  it('★ 思维链正文也折（卡片正文里的每一行都从 `│` 起，行内样式没丢）', () => {
    // 折行发生在**上色之前**，所以断言「每行自己带一对完整的 ANSI」——这只有在颜色确实开着时才看得见
    // （vitest 的 stdout 不是 tty ⇒ chalk 默认降级成无色）：这里临时把 chalk 的能力拨到 16 色。
    const 原级 = chalk.level
    chalk.level = 1
    try {
      let m = applyReasoningDelta(emptyTui(), '甲'.repeat(80))
      m = applyStreamDelta(m, '答案\n')
      m = finishAssistant(m, '答案')
      const 行 = bodyLines(m, undefined, 窄)
      每行不超(行, 窄)
      const 正文 = 行.filter((l) => l.includes('甲'))
      expect(正文.length, '80 个宽字在 36 列里必须折成多行').toBeGreaterThan(1)
      for (const l of 正文) {
        expect(l.startsWith(CARD_RULE), '正文行从 `│` 起').toBe(true)
        // 「先折后上色」的证据：每一行**自己**有一对起止序列（老做法把样式包住整段，断点会把序列劈开）
        expect(l, '折完还得是上了色的').toContain('\x1b[')
        expect(l, `一行的 ANSI 必须自洽：${JSON.stringify(l)}`).toMatch(/\x1b\[[0-9;]*m$/)
      }
      // 拼回来还是原文（折行不许吃字）
      expect(正文.map((l) => l.slice(CARD_RULE.length).replace(/\x1b\[[0-9;]*m/g, '')).join('')).toBe('甲'.repeat(80))
    } finally {
      chalk.level = 原级
    }
  })

  it('★ 边界（刀31 起改了）：assistant 的 markdown 长行**也折**，代码框续行仍以 `│ ` 起（框不破口）', () => {
    const 代码行 = 'x'.repeat(200)
    const m = finishAssistant(emptyTui(), `看这段：\n\n\`\`\`\n${代码行}\n\`\`\``)
    const 行 = bodyLines(m, undefined, 窄)
    每行不超(行, 窄)
    const 框行 = 行.filter((l) => l.includes('x'))
    expect(框行.length, '200 个 x 在 36 列里必须折成多行').toBeGreaterThan(1)
    for (const l of 框行) {
      // 每行先过 `mdBlockLines` 的栅格（首行 `● `、续行 `CONTINUATION`），再是 markdown 自己的 `│ `
      expect(l.startsWith(mark(GLYPH.assistant)) || l.startsWith(CONTINUATION), `行首是助手栅格：${JSON.stringify(l)}`).toBe(true)
      expect(l.slice(CONTINUATION.length).startsWith('│ '), `代码框的边框在续行上不能丢：${JSON.stringify(l)}`).toBe(true)
    }
    // 剥掉栅格、左框与**右边框**（刀32 起框是四边闭合的）再拼回来：还是那行代码
    // （折行不许吃字、也不许把代码块之外的东西塞进来）
    expect(框行.map((l) => l.slice(CONTINUATION.length + 2).replace(/ +\│$/, '')).join('')).toBe(代码行)
  })

  it('★ 残尾（流式中还没换行的半句）也折，续行缩到正文列（`▊` 留在末尾）', () => {
    const m = { ...applyStreamDelta(emptyTui(), '半句'.repeat(30)), busy: true }
    const 行 = bodyLines(m, undefined, 窄)
    每行不超(行, 窄)
    expect(行[0]!.startsWith(mark(GLYPH.assistant)), '首行挂 `●`').toBe(true)
    for (const l of 行.slice(1)) expect(l.startsWith(CONTINUATION), '续行缩到正文列').toBe(true)
    expect(行[行.length - 1], '光标留在最后一行的末尾').toContain('▊')
  })

  /**
   * 刀44：起手提示**按宽收档**。旧行为是「长句硬折」——46 列实测折出
   * `· 说一句话就开始（Enter 提交，Ctrl+J 换` + `行）`，末行两个字孤悬。
   * 现在的判据：宽够就长档（讲全），不够就短档（`Ctrl+J` 与 `!` 让位给 `?` 面板），
   * **两档都以「每条不折行」为准**——判的是 `displayWidth`，不是拍一个列数阈值。
   */
  it('★ 空会话首屏三档收档：三行提示（极窄）→ 单栏卡片（中屏）→ 大字/两栏卡片（宽屏），每档都不超宽', () => {
    // 极窄（< 40）：不画盒——盒在那种宽度里只剩边框和半句话，不如老实给三条短句（刀44 的老兜底）
    const 极窄 = 起手提示(24)
    每行不超(极窄, 24)
    expect(极窄.some((l) => l.startsWith('╭')), '太窄就不画盒').toBe(false)
    expect(极窄.filter((l) => l.startsWith(mark(GLYPH.system))).length, '三条短句各一行').toBe(3)

    // 中屏（46，e2e 的窄档）：**单栏卡片**——六段各一行，上下边框都在；没有图形（放不下）
    const 中 = 起手提示(46, 'exampleai/deepseek-flash · ~/…/daluo · v0.1.0')
    每行不超(中, 46)
    expect(中[0]!.startsWith('╭'), '顶边').toBe(true)
    expect(中.at(-1)!.startsWith('╰'), '底边').toBe(true)
    expect(中.join('\n'), '单栏时六段顺序排、一段不少').toMatch(/开始[\s\S]*文件[\s\S]*模型[\s\S]*会话[\s\S]*浏览[\s\S]*其它/u)
    expect(中.length, '单栏 = 边框 2 + 空行共 3 + 六段 + 两行示例 + 空行 + 落款').toBe(15)

    // 宽屏（100）：**大字两栏**——同一行摆两组（左「开始/文件/模型」右「会话/浏览/其它」），左侧图形
    const 宽 = 起手提示(100)
    每行不超(宽, 100)
    expect(宽.length, '大字两栏 13 行（高度由图形那 6 行定的，不比单栏矮）').toBe(13)
    const 内容行 = 宽.filter((l) => /开始|文件|模型/.test(l))
    expect(内容行, '左栏三段').toHaveLength(3)
    for (const l of 内容行) expect(l, '同一行里也带着右栏那一组').toMatch(/会话|浏览|其它/)

    // 宽屏**撑满**（盒宽 = 可用宽，两栏左右分列）：120 列里留一个窄盒会读成「没画满」
    const 满 = 起手提示(120)
    expect(displayWidth(满[0]!), '120 列 ⇒ 盒宽 120（撑满）').toBe(120)
    const 右栏 = 满.filter((l) => l.includes('会话'))[0]!
    expect(displayWidth(右栏.trimEnd()), '右栏那行也顶到右边框（分列而不是挤在左半屏）').toBe(120)
    expect(右栏.trimEnd().endsWith('│'), '右边框还在（不是被内容顶掉）').toBe(true)

    // ★ 宽度不变量扫描（同刀44/45 的做法）：任何宽度都不许有一行超宽——
    //   这一条专治「某个宽度上又折了」；盒子是按 `displayWidth` 拼的（中文两列）
    for (const w of [10, 16, 24, 30, 36, 40, 46, 52, 60, 68, 76, 84, 100, 120, 160]) 每行不超(起手提示(w), w)
  })

  /**
   * ★ 刀55：首屏的品牌图形与落款。
   *
   * 为什么要判（而不是「看着还行」）：这两样都是**按宽度收档**的东西——图形只在宽屏画、落款装不下
   * 就从尾部丢段。收档写错的表现不是崩溃，而是「某个宽度上边框歪一格」或「窄屏上一行废话被截半句」，
   * 这两种都只能靠 `displayWidth` 的判据抓（真帧里一格之差肉眼看不出来）。
   */
  it('★ 首屏：宽屏画品牌图形、窄屏不画；落款按宽度从尾部丢段（模型永远留着）', () => {
    const 身份 = 'exampleai/deepseek-flash · ~/…/daluo · v0.1.0'
    const 宽 = 起手提示(120, 身份)
    const 全文 = 宽.join('\n')
    expect(全文, '★ 图形画出来了（层天：三层 + 顶上一个星点）').toContain('╭───────╮')
    expect(全文, '图形里的星点（强调色的那一行靠它认）').toMatch(/[✦◆]/u)
    expect(全文, '★ 落款三段齐全：模型 · 路径 · 版本').toContain('exampleai/deepseek-flash')
    expect(全文).toContain('~/…/daluo')
    expect(全文).toContain('v0.1.0')
    // 落款是**底边之上最后一条内容行**（`底边` 前面还留一空行——落款不能贴着框线）
    const 内容 = 宽.slice(1, -1).filter((l) => l.replaceAll('│', '').trim() !== '')
    expect(内容.at(-1), '★ 最后一条内容行就是落款').toContain('v0.1.0')
    expect(宽[宽.length - 2]!.replaceAll('│', '').trim(), '落款与底边之间留一空行').toBe('')

    // 46 列：图形放不下（不画）、落款丢掉版本那一段——**丢的是整段**，不是截半句
    const 窄 = 起手提示(46, 身份)
    expect(窄.join('\n'), '窄屏不画图形').not.toContain('╭───────╮')
    const 窄落款 = 窄.filter((l) => l.includes('exampleai')).at(0)!
    expect(窄落款, '留下的段是完整的（模型 + 路径都在）').toContain('exampleai/deepseek-flash · ~/…/daluo')
    expect(窄落款, '装不下的段整段丢').not.toContain('v0.1.0')
    // 再窄（40 = 画盒的下限，内宽 38）：模型 + 路径正好塞满，版本照旧丢掉
    const 更窄 = 起手提示(40, 身份).filter((l) => l.includes('exampleai')).at(0)!
    expect(更窄, '模型与路径还在（38 列内容塞进 38 列内宽）').toContain('exampleai/deepseek-flash · ~/…/daluo')
    expect(更窄, '版本仍在尾部丢掉，不留「· v0.1.0」半截').not.toMatch(/v0\.1\.0|·$/)
    // 再往下（< 40）整块换成三行提示——落款这件事在那里根本不画（不截、不缩）

    // 没给身份 ⇒ 不画落款那两行（空串 = 不显示，同「没量到就不显示」）
    expect(起手提示(120).join('\n'), '没身份就没有落款').not.toContain('v0.1.0')
  })

  /**
   * ★ 刀55（终端档）：图形只用「box-drawing + 单列几何符号」这一族字形。
   *
   * 品牌在 web 侧是描摹出来的祥云（`packages/server/src/brand.ts` 的单一几何来源，三处使用位同源）。
   * 终端这一档**刻意不复用那份 path**——实测把 32 格 viewBox 栅格化到 24 列只会糊成半调噪点
   * （卷云头的曲率半径比像素还小），放大到能读的 32 列 × 10 行又让卡片涨到 19 行、超出 24 行终端的
   * 18 行正文区。代价是终端档必须留在几何字形这一族里：一旦有人换成盲文点阵（`⠿`）或块字符
   * （`█▀▄`），它就成了「把 web 的 path 位图化」，与顶边 `◆` 的字形同源关系断掉、视觉也立刻变脏。
   * 判据按**字符集**写（不按哪一行写），两条反例 + 一条正例：反例保证没人偷偷换回去，正例保证
   * 没人为了让反例过而把图形换成纯 ASCII 折线。
   */
  it('★ 刀55（终端档）：卡片里不出现盲文点阵/块字符（终端档是独立几何，不是位图栅格化）', () => {
    const 卡 = 起手提示(120, 'exampleai/deepseek-flash · ~/…/daluo · v0.1.0').join('\n')
    expect(卡, '不许出现盲文点阵（U+2800–U+28FF）').not.toMatch(/[\u2800-\u28FF]/u)
    expect(卡, '不许出现块字符（▀▄█ 那一族）').not.toMatch(/[\u2580-\u259F]/u)
    expect(卡, '图形还在（换了字符族也要认得出是层天：星点 + 明珠）').toContain('✦')
  })

  it('极窄宽（比标记还窄）不折也不打转、不丢字（超宽那一行留给终端自己裁）', () => {
    const 话 = '中文正文'
    const 行 = bodyLines(submitUser(emptyTui(), 话), undefined, 1)
    expect(行, '预算比标记还窄 ⇒ 原样一行，不做无谓的逐字折').toEqual([`${mark(GLYPH.user)}${话}`])
  })
})

/**
 * ★ 刀45：帮助面板那行提示**绝不折行**。
 *
 * 46×24 真帧（`?` 打开面板）：原来那行是硬拼的 50 列字符串 > 内容宽 44 ⇒ ink 折成两行 ⇒ 整帧
 * **25 行**（终端 24 行），版式被顶上去了。这一行是**读数**（同刀14 的状态栏）：丢了比折行好。
 */
describe('帮助面板的提示行（helpHint，刀45）', () => {
  it('宽裕：带标题 + 句子写法的读数，一行放得下', () => {
    const 行 = helpHint({ above: 0, below: 69 }, 78)
    expect(行).toBe('键位与命令 · ↑↓ 逐行 · PgUp/PgDn 翻页 · Esc/? 关闭 · 下面还有 69 行')
    expect(helpHint({ above: 12, below: 69 }, 78), '上面也有内容时也报（句子放不下就换记号）').toContain('↑12 行')
  })

  it('★ 46 列（内容宽 44）：省掉标题、读数换记号——仍然一行、仍然说得清怎么退', () => {
    const 行 = helpHint({ above: 0, below: 69 }, 44)
    expect(displayWidth(行)).toBeLessThanOrEqual(44)
    expect(行, '省掉的是标题（这一屏就是键位表，自明）').not.toContain('键位与命令')
    expect(行, '退出方式永远在').toContain('Esc/? 关闭')
    expect(行, '读数换记号（句子写法放不下）').toContain('↓69 行')
  })

  it('极窄：先丢读数、再丢滚动键，退出方式留到最后', () => {
    expect(helpHint({ above: 0, below: 69 }, 26)).toBe('Esc/? 关闭 · ↓69 行')
    expect(helpHint({ above: 0, below: 69 }, 18)).toBe('Esc/? 关闭')
  })

  it('★ 不变量：任何宽度下都不超宽、不含换行（折一行就是撑高整帧）', () => {
    for (const 宽 of [0, 1, 8, 18, 26, 30, 44, 50, 66, 78, 120]) {
      for (const 状态 of [{ above: 0, below: 0 }, { above: 0, below: 69 }, { above: 12, below: 69 }]) {
        const 行 = helpHint(状态, 宽)
        expect(displayWidth(行), `宽=${宽} 状态=${JSON.stringify(状态)}`).toBeLessThanOrEqual(宽)
        expect(行).not.toContain('\n')
      }
    }
  })

  it('没有可滚的行 ⇒ 不画读数（不写「下面还有 0 行」）', () => {
    const 行 = helpHint({ above: 0, below: 0 }, 78)
    expect(行).not.toContain('还有')
    expect(行).toContain('Esc/? 关闭')
  })
})

/**
 * ★ 刀47：模态面板**钉底**——面板 + 补行恒等于消息区高度。
 *
 * 真帧（46×24，`/model`）：整帧只有 **12 行**内容（面板 6 行 + 表头 + 分隔线 + 提示），
 * 终端下半屏留着上一帧的像素（重影）。根因：`bodyView` 的面板分支**绕过**了 `bodyRows` 的钉底
 * ——「消息区恒占 `height` 行」这条不变量只在对话/帮助两条路上落了地。
 */
describe('模态面板钉底（dialogPanelHeight / dialogPadRows，刀47）', () => {
  const 项 = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `m${i}`, describe: '', value: `m${i}` }))

  it('★ 短面板（/model 那种）：面板占几行 + 补几行 = 消息区高度', () => {
    const d = openDialog('select', '选择模型', 项(1))
    const 占 = dialogPanelHeight(d, 44, 20)
    expect(占, '标题 + 过滤 + 1 项 + 上下框').toBe(5)
    expect(占 + dialogPadRows(d, 44, 20), '★ 加起来正好是消息区高度（少一行就重影）').toBe(20)
  })

  it('长面板：先被 `DIALOG_ROWS` 夹住、再被可用高度夹住，剩余照样补（绝不超出消息区）', () => {
    const d = openDialog('select', '选择模型', 项(50))
    expect(dialogPanelHeight(d, 44, 20), '50 项也不会把面板撑到 20 行以上').toBeLessThanOrEqual(20)
    expect(dialogPanelHeight(d, 44, 5), '可用高度更小时按它夹（上下框各占 1）').toBe(5)
    expect(dialogPadRows(d, 44, 5)).toBe(0)
  })

  it('不变量：任何高度下 `面板 + 补行 === 高度`，且补行不为负', () => {
    // 高度 < 3 时面板自己最小也要 3 行（上下框 + 一行正文），这一档靠 ink 裁——不在本不变量的射程内。
    for (const 高度 of [3, 5, 12, 20, 34]) {
      for (const 条 of [1, 5, 50]) {
        const d = openDialog('select', '选择模型', 项(条))
        const 占 = dialogPanelHeight(d, 44, 高度)
        expect(占 + dialogPadRows(d, 44, 高度), `高度=${高度} 条=${条}`).toBe(高度)
        expect(dialogPadRows(d, 44, 高度)).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

/**
 * ★ 刀30：**输入区的横向开窗**。草稿比版心长时不能折行——ink 的根盒是内容高度，多出来的行会把
 * 输入区与状态栏顶出屏幕（80 列实帧里长草稿让整帧长到 39 行）。屏幕只画贴着光标的那一窗，
 * 与 `readline`/`bash`/`claude` 的提示行同一行为。
 *
 * 三条不变量（都是「屏上几行」这件事的直接后果）：① 一窗 + 标记列 **正好**装进版心（多一列就折行）；
 * ② 光标**恒定可见**；③ 宽字符不切半格。
 */
describe('输入区横向开窗（inputWindow，刀30）', () => {
  /** 一窗 + 标记列拼起来的显示宽（上游就是按它判「会不会折行」的）。 */
  const 窗宽 = (w: { 左: string; 光标: string; 右: string }): number =>
    displayWidth(w.左) + displayWidth(w.光标) + displayWidth(w.右)

  it('短草稿：左沿不动（0），整行原样给出来', () => {
    const w = inputWindow('半句', 1, 76)
    expect(w).toEqual({ 起: 0, 左: '半', 光标: '句', 右: '' })
  })

  it('★ 一窗正好装进可用宽（长草稿 + 光标行尾）', () => {
    const 长 = 'x'.repeat(200)
    const w = inputWindow(长, 200, 76)
    expect(窗宽(w), '窗 + 标记列 = 版心，不许溢出（溢出就被 ink 折成两行）').toBe(76)
    expect(w.起, '光标在最右沿：左沿跟着往右挪').toBe(125)
    expect(w.光标, '行尾那个光标是**空格**（反色块）').toBe(' ')
  })

  it('★ 光标恒在窗内：无论光标走到哪一列', () => {
    const 长 = 'x'.repeat(300)
    for (const col of [0, 1, 40, 75, 76, 77, 200, 299, 300]) {
      const w = inputWindow(长, col, 76)
      expect(窗宽(w), `col=${col} 时窗超宽了`).toBeLessThanOrEqual(76)
      // 光标那一段在屏上的起点 = 标记列 + 左段宽；它必须落在 [0, 76) 里
      expect(displayWidth(w.左), `col=${col} 时光标被推到窗外了`).toBeLessThan(76)
    }
  })

  it('★ 宽字符光标（两列）也算进预算：不多出一列', () => {
    const 长 = '中'.repeat(100)
    for (const col of [0, 79, 80, 81, 199, 200]) {
      const w = inputWindow(长, col, 76)
      expect(窗宽(w), `col=${col} 时窗超宽了`).toBeLessThanOrEqual(76)
    }
    const w = inputWindow(长, 80, 76)
    expect(displayWidth(w.光标), '光标下那个字是两列').toBe(2)
  })

  it('窗口在草稿之外（列比整行还长）：不炸、空窗', () => {
    const w = inputWindow('短', 99, 76)
    expect(窗宽(w)).toBeLessThanOrEqual(76)
    expect(w.左 + w.光标 + w.右, '光标被夹到行尾（编辑器自己也夹，这是第二道保险）').toBe('短 ')
  })
})

describe('消息区行 · 搜索高亮接线（刀83）', () => {
  // 单测 `highlightMatch` 只钉了「染色本身」；这里钉的是**接线**——`bodyRows` 真的把 `关键词`
  // 传下去、只染含关键词的行、空行不染、缺省时逐字不变。少了这一层，`app.ts` 哪天忘了传
  // `关键词`，整刀就是空转：单测全绿，屏上一个色都没有。
  const m = (): TuiModel =>
    submitUser(submitUser(emptyTui(), '找一下 MARK 这个词'), '这一行没有那个词')
  const 画 = (关键词?: string): string[] =>
    bodyRows({ helpOpen: false, help: { lines: [] }, model: m(), height: 20, 宽: 100, 关键词 })

  it('★ 接线：传了关键词，含关键词的行才带反色', () => {
    const 行 = 画('MARK')
    const 含 = 行.filter((l) => l.includes('MARK'))
    const 无 = 行.filter((l) => !l.includes('MARK') && l.trim() !== '')
    expect(含.length).toBeGreaterThan(0)
    for (const l of 含) expect(l, `这一行该有反色：${JSON.stringify(l)}`).toContain('\u001b[7m')
    for (const l of 无) expect(l, `这一行不该有反色：${JSON.stringify(l)}`).not.toContain('\u001b[7m')
  })

  it('★ 缺省/空白：不传关键词时逐字不变（高亮不能顺带改动任何一行）', () => {
    const a = 画()
    expect(画('   ')).toEqual(a)
    expect(a.join('\n')).not.toContain('\u001b[7m')
    expect(a.length).toBe(20) // 版式契约没被高亮改掉
  })

  it('★ 空白补行不染（否则整屏空行都挂着一段反色转义）', () => {
    const 行 = 画('MARK')
    expect(行.filter((l) => l === '').length).toBeGreaterThan(0) // 真有空行，判据不是空的
    expect(行.length).toBe(20)
  })
})
