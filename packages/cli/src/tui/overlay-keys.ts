/**
 * 浮层的按键归属（spec/tui.md 刀23）：**谁占着屏幕，键就先归谁**。
 *
 * 为什么单独一支：`app.ts` 贴着源码预算红线（800 行），而这一段是它里面唯一「与聊天无关」的部分
 * ——模态层 / 帮助面板 / 历史搜索 / 补全列表四者的键位规则**只取决于各自的状态**（开着没开着、
 * 选中第几条），不碰消息区、不碰 LLM、不进回传。留在 `app.ts` 里只能与「打字 / 提交 / 滚动」挤在
 * 一处（`chrome.ts` 拆「外框三块」是同一个理由，那边拆的是**渲染**，这边拆的是**键位**）。
 *
 * 契约：返回 `true` = 这一键**已被浮层处置**；返回 `false` = 与浮层无关，**照常往下走**
 * （`app.ts` 接着分派打字 / 滚动 / 中断 / 暂存）。四段的先后就是优先级，**不能重排**：
 * 模态层（压着输入区，漏下去的键会在看不见的地方改文本）＞ 帮助面板 ＞ 历史搜索（输入区此刻显示的
 * 是预览，改它等于改错了东西）＞ 补全列表；`Ctrl+R` 开搜索夹在搜索与补全之间（搜索开着时它是
 * 「更早一条」，菜单开着时它是「开搜索」——两处都要在它之前有机会说话）。
 *
 * 两条贯穿的纪律（`app.ts` 文件头与 `spec/tui.md` 都写着，搬过来时一字未改）：
 * ①「**只在真有可操作对象时才吞键**」——没有候选就不吞 `↑↓`，没有草稿才轮得到 `?`；
 * ② 落到「先关浮层」那一步的键**不吞**（安静地做错事比多按一次糟），所以那些分支返回 `false`。
 */
import type { Dispatch, SetStateAction } from 'react'
import type { Key } from 'ink'
import { helpLines } from './commands.ts'
import { DIALOG_ROWS, dialogBackspace, dialogMove, dialogType, type DialogState } from './dialog.ts'
import type { EditorState } from './editor.ts'
import { matchHistory, openSearch, searchCycle, searchErase, searchTyping, type SearchState } from './history-search.ts'
import { scrollPanel } from './panel.ts'
import type { PanelActions } from './panels.ts'

/** 补全列表的一项（从 `app.ts` 搬来）：两套候选源（刀9 命令 / 刀10 文件提及）**归一成同一种条目**。 */
export interface MenuItem {
  kind: 'command' | 'file'
  /** 列表里显示的文字（含 `/` 或 `@` 前缀）。 */
  label: string
  /** 右侧灰色说明（文件项留空）。 */
  describe: string
  /** 采纳时写进输入区的内容（命令含其后的空格；文件是裸路径）。 */
  value: string
}

/** 浮层按键这一处用到的**当下**读数与写入点（值都取最新的那份：闭包常量会过期）。 */
export interface OverlayKeyDeps {
  /** 屏幕行数：帮助面板整页滚动 = 一屏（与消息区那一页同一个数）。 */
  height: number
  /** 内容区宽：帮助正文**折行后的真行数**由它算（与渲染那份同源，见下 `行数`）。 */
  内容宽: number
  /** 模态层（刀16）：`null` = 没开。 */
  dialog: DialogState | null
  setDialog: Dispatch<SetStateAction<DialogState | null>>
  /** 模态层的落地面（`panels.ts` 的动作：切模型 / 换会话 / 换主题 / 回退）。 */
  面板: PanelActions
  /** 帮助面板（刀11）：`top` 非 `null` 即开着。 */
  helpOpen: boolean
  setHelpTop: Dispatch<SetStateAction<number | null>>
  /** 历史搜索（刀12）：`null` = 没在搜。 */
  search: SearchState | null
  /** 当下草稿（`Ctrl+R` 开搜索要把**它**交给搜索态，取消时原样还回来）。 */
  editor: EditorState
  /** 搜索态每一步都走这两个回调（它们同时管「状态」与「敷到输入区的预览」，见 `app.ts`）。 */
  落搜索: (next: SearchState) => void
  关搜索: (恢复: boolean) => void
  /** 已提交输入历史（搜索的命中集从这里来）。 */
  历史: () => readonly string[]
  /** 补全列表当下这一版。 */
  menuOpen: boolean
  items: readonly MenuItem[]
  menuCur: number
  setMenuIdx: Dispatch<SetStateAction<number>>
  setMenuDismissedFor: Dispatch<SetStateAction<string>>
  输入原文: string
  /** 采纳一项（命令替换整段输入、文件只替换光标处那一段）。 */
  采纳: (it: MenuItem) => void
}

export function overlayKeys(input: string, key: Key, d: OverlayKeyDeps): boolean {
  // ⓪′ 模态层（刀16）：**压在帮助面板之前**——它是模态的（占着屏、挡着输入区），
  // 让键漏下去就会在**看不见的地方**改文本（同刀11 的那条理由，这里更强：模态层把输入区整个顶掉了）。
  // 归面板的：`↑↓`/`PgUp`/`PgDn` 移光标、`select` 形态的打字过滤与 `Backspace`、`Enter` 采纳/关闭、`Esc` 关闭。
  // 其余键（含 `info` 形态的打字——只读面板不过滤）：**先关面板再照常处理**，同刀11 的「不吞想做的事」。
  // 一律走函数式更新（不读闭包里的 `dialog`）：同一次 flush 里来两个键会互相覆盖（刀11 踩过）。
  if (d.dialog !== null) {
    const 面板态 = d.dialog
    const 改 = (f: (s: DialogState) => DialogState): void => d.setDialog((s) => (s === null ? s : f(s)))
    if (key.upArrow) { 改((s) => dialogMove(s, -1)); return true }
    if (key.downArrow) { 改((s) => dialogMove(s, 1)); return true }
    if (key.pageUp) { 改((s) => dialogMove(s, -DIALOG_ROWS)); return true }
    if (key.pageDown) { 改((s) => dialogMove(s, DIALOG_ROWS)); return true }
    if (面板态.kind === 'select' && key.backspace) { 改(dialogBackspace); return true }
    if (key.escape) { d.setDialog(null); return true }
    if (key.return) {
      // `select` 有两种语义（`intent`）：切模型 / 换会话——面板态自己带着这个标签（见 `DialogState.intent`）
      if (面板态.kind === 'select') {
        if (面板态.intent === 'resume') d.面板.acceptSession(面板态)
        else if (面板态.intent === 'rewind') d.面板.acceptRewind(面板态)
        else if (面板态.intent === 'theme') d.面板.acceptTheme(面板态)
        else d.面板.acceptModel(面板态)
      } else d.setDialog(null) // 只读面板：Enter 就是关
      return true
    }
    // 整段收（不是「取一个字符」）：一个 data chunk 可能带多个字符（中文一次两三个字是常态）
    if (面板态.kind === 'select' && !key.ctrl && !key.meta && input >= ' ') { 改((s) => dialogType(s, input)); return true }
    d.setDialog(null) // 落到这里：先关面板，再让这个键做它本来该做的事
  }

  // ⓪ 帮助面板（刀11）：开着时 ↑↓/PgUp/PgDn 归面板；`Esc`/`?` 关；**其他键先关面板再照常处理**。
  // 最后那条是关键取舍：若让「其他键」在面板开着时照常生效，用户会在**看不见自己打了什么**的
  // 情况下把字打进输入区（面板压着消息区，视觉上像是没反应）——安静地做错事比多按一次糟。
  // 反过来也不吞键（先关后照常处理），所以「想打字」的意图不会丢，只是要再敲一下。
  // 不加 `q` 当关闭键：那样 `q` 会被吞掉而 `w` 不会，同一个面板里两种「字母键」行为不同，
  // 读完规则还得记例外——宁可少一个快捷键。
  if (d.helpOpen) {
    // **折叠后的**行数（与渲染那份同源）。原来读 `helpLines().length`（不折）也没错，因为那时折行
    // 发生在渲染层；刀29 把折行提到 `helpLines(内容宽)` 之后，这里不跟着给宽度就会**滚不到末尾**。
    const 行数 = helpLines(d.内容宽).length
    // 用**函数式更新**（不读闭包里那个 `help.top`）：这类「按当前值算下一值」的写法天生是闭包陷阱，
    // 同一次 flush 里来两个键就会互相覆盖。这里不留这个雷——代价是零。
    //
    // **顺带记一条 ink 的硬约束**（写 e2e 时踩到的）：`use-input.js` 对**每个 stdin data chunk**
    // 只调一次 `parseKeypress(data)` ⇒ 一个 chunk 里塞进多个转义序列（比如把 40 个 `\x1b[A`
    // 一口气写完）只会解出**一个**畸形键，其余全丢。所以：① 壳这侧不要假设「一次 data = 一个键」；
    // ② 测试里写方向键必须**一写一键**（`e2e` 里那个连按循环因此带 sleep）。
    const 面板滚动 = (delta: number): void => {
      if (delta !== 0) d.setHelpTop((t) => scrollPanel(t ?? 0, delta, 行数, d.height))
    }
    if (key.upArrow) { 面板滚动(-1); return true }
    if (key.downArrow) { 面板滚动(1); return true }
    if (key.pageUp) { 面板滚动(-d.height); return true }
    if (key.pageDown) { 面板滚动(d.height); return true }
    if (key.escape || input === '?') { d.setHelpTop(null); return true }
    d.setHelpTop(null) // 落到这里：先关，再用这个键做它本来该做的事
  }

  // ① 反向历史搜索（刀12）：**开着时几乎吞掉所有键**。因为输入区此刻显示的是「预览」，
  // 键落下去改的是预览而不是草稿——那比不做更糟（改完的东西会被当成草稿发出去）。
  // 归搜索的只有五类：可打印字符进查询、退格删字符（**空查询时退格 = 退出**，`claudecode` 同）、
  // `Ctrl+R`/`↑`/`↓` 换一条、`Enter` 采纳、`Esc`/`Ctrl+C` 取消。
  // **其余键（`PgUp`、`←→`、`Ctrl+*`…）先取消搜索（还原草稿）再照常处理**——同刀11 的取舍：
  // 按这些键的人想做的不是搜索，别让搜索把它吞掉。
  if (d.search !== null) {
    const 搜索态 = d.search
    const 匹配数 = matchHistory(d.历史(), 搜索态.query).length
    // `Ctrl+C` 必须在这里被接住：漏下去就会走到 onInterrupt（空闲连按两次 = 退出），
    // 而搜索**不是**一个回合，按 Ctrl+C 想关的是搜索（`codex` 同一处的处置）。
    if (key.escape || (key.ctrl && input === 'c')) { d.关搜索(true); return true }
    if ((key.ctrl && input === 'r') || key.upArrow) { d.落搜索(searchCycle(搜索态, 匹配数, 1)); return true }
    if (key.downArrow) { d.落搜索(searchCycle(搜索态, 匹配数, -1)); return true }
    if (key.return) { d.关搜索(false); return true } // 采纳：只填进输入区，**不提交**（理由见文件头）
    if (key.backspace) {
      if (搜索态.query === '') { d.关搜索(true); return true } // 退到空再退一次 = 退出搜索
      d.落搜索(searchErase(搜索态))
      return true
    }
    // 可打印文本一律当搜索词。**整段收**（不是「取一个字符」）：一个 data chunk 可能有多个字符
    // ——中文一次来两三个字就是常态（刀11 量到的那条 ink 约束，别在这里重犯）。
    if (!key.ctrl && !key.meta && input >= ' ') { d.落搜索(searchTyping(搜索态, input)); return true }
    d.关搜索(true) // 落到这里：先还草稿，再让这个键做它本来该做的事
  }

  // ② `Ctrl+R` 开搜索（刀12）：把**当前草稿**一并交给搜索态（取消时原样还回来）。
  // 放在 ① 之后：搜索开着时 `Ctrl+R` 是「更早一条」，不该被这里重新开成一个空搜索。
  if (key.ctrl && input === 'r') { d.落搜索(openSearch(d.editor)); return true }

  // ⑤ 补全列表（刀9 命令 / 刀10 文件提及）：列表打开时 ↑↓/Tab/Esc 先归列表——同一条不变量
  // 「只在真有可操作对象时才吞键」（否则 ↑ 会去翻历史、Tab 会去打出一个制表符）。
  // 本段返回 `false` 的情形（`↑↓` 之外的键）正是要靠这条不变量放行：`PgUp` 去翻消息区、`Enter` 去提交。
  if (d.menuOpen) {
    if (key.upArrow) { d.setMenuIdx(d.menuCur <= 0 ? d.items.length - 1 : d.menuCur - 1); return true }
    if (key.downArrow) { d.setMenuIdx(d.menuCur + 1 >= d.items.length ? 0 : d.menuCur + 1); return true }
    if (key.tab) { const it = d.items[d.menuCur] ?? d.items[0]; if (it) d.采纳(it); return true }
    if (key.escape) { d.setMenuDismissedFor(d.输入原文); return true } // 关列表但**不**清输入
  }

  return false
}
