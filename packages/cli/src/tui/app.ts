/**
 * ink TUI App：header + 可滚动消息流（spec/tui.md 刀1）+ 流式 assistant 尾 + **多行输入区**（刀8）
 * + **`/` 命令与过滤补全**（刀9）+ 状态栏（刀4）+ **`?` 帮助面板**（刀11）+ **`Ctrl+R` 反向历史搜索**（刀12）
 * + **模态层：模型选择器与 `/status` 只读面板**（刀16）+ **版式：页边距 / 栅格 / 分区线**（刀18）
 * + **主题：dark / light / 跟随终端**（刀19，色值只在 `theme.ts` 一处）+ **`!` 本机命令**（刀21）。
 * 数据模型复用 tui/screen.ts（纯函数，可测）；输入区状态机复用 tui/editor.ts；命令与键位表复用
 * tui/commands.ts；面板开窗复用 tui/panel.ts；历史搜索复用 tui/history-search.ts；
 * **模态层状态机复用 tui/dialog.ts**（过滤/光标/开窗/hint 都在那儿，这里是接线与着色）；
 * **版式常量复用 tui/layout.ts**（页边距/标记字形/分隔线/表头一行，消息区与这里共用同一份数字）。
 * 流式经 runner.onModelDelta → applyStreamDelta 逐 delta 进模型；delta 按 33ms 节流合并 flush（刀6）。
 * 用官方 ink（react-reconciler）+ ink 7 的 alternate screen（刀7），不手写 raw 键解析/渲染；交互壳可依赖，核心仍自研。
 *
 * **分区**（刀18）：表头 / 消息区 / 输入区三段，段间由**通栏分隔线**画出来（此前只有空行，读不出边界）；
 * 整页左右各留 `PAGE_MARGIN` 列页边距。超宽的行交给 ink 按盒宽折——续行落在版心左沿，
 * 而不是第 0 列（自研折行要在 ANSI/宽字符/样式三处都对才不切坏颜色，不值得；取舍写在 spec 里）。
 *
 * **键位归属**（刀8 的取舍）：`Ctrl+A/E/U/K/W`、`←→`、`Backspace/Delete`、`Ctrl+Z` 归**输入区**
 * （同类 TUI 一致的语义）；消息区滚动只留 `PgUp/PgDn`。`Ctrl+U/Ctrl+D` 是唯一的**双义键**：
 * 输入非空 → 编辑（删到行首 / 前向删除）；输入为空 → 回落到半页滚动（借 `kimi-code`
 * `custom-editor.ts:477-494` 的「只在真有可操作对象时才吞键」不变量）。补全列表打开时，
 * `↑↓`/`Tab`/`Esc` 同理先归列表（有可操作对象）。帮助面板打开时同理归面板；
 * **模态层打开时归模态层**（它压在帮助面板之前）；历史搜索打开时同理归搜索。
 * 这四类浮层的分派本身搬在 `overlay-keys.ts`（刀23：`app.ts` 的键位分派里唯一「与聊天无关」的部分，
 * 那边写着它们之间的优先级与「先关浮层再照常处理」那条纪律）——这里只剩**浮层之外**的键。
 *
 * **Enter 在搜索里是「采纳」不是「提交」**（刀12）：从历史里翻出一句话按 Enter 就把它发出去，
 * 等于按一下键花一次钱、还可能答非所问。填进输入区、再按一次 Enter 才发——多按一次，换掉一整类误触。
 * **Enter 在模态层里是「采纳这一项」**（刀16）：同一个道理，面板挡着屏时按 Enter 不该是「把面板当输入发出去」。
 */
import { createElement as h, Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Box, Text, useInput, usePaste, useStdout } from 'ink'
import type { SessionCompactBudget } from '@daluo/core'
import {
  applyReasoningDelta, applyStreamDelta, clearMessages, emptyTui, finishAssistant, historyNext, historyPrev, initialModel,
  pushSystem, pushToolCall, resolveTool, scrollReadout, submitUser, toggleFolds,
  type TuiEntry, type TuiModel, agentLines, clearAgents, 记代理用量 } from './screen.ts'
import {
  clearEditor, deleteForward, deleteToLineStart, editorAt,
  editorCursorOffset, editorEmpty, editorFromText, editorText, editorWindow, emptyEditor, expandPastes,
  insertNewline, insertPaste, insertText, moveDown, moveUp, 取图片, 编辑键,
  type EditorState, type 编辑区图片,
} from './editor.ts'
import { 贴图能力 } from './paste-image.ts'
import { 界面交付流, type ModTreeNode } from '@daluo/core/internal'
import { 渲染面板行s, 移动选中, 夹光标, 移动输入光标, 插入输入, 退格输入在, 换选项 } from './mod-pane.ts'
import { helpLines, parseCommand, 技能斜杠改写 } from './commands.ts'
import { panelWindow, scrollPanel } from './panel.ts'
import { matchHistory, searchHint, searchPreview, type SearchState } from './history-search.ts'
import { useBodySearch } from './body-search.ts'
import { applyMention } from './files.ts'
import { dialogMove, openDialog, type DialogItem, type DialogState } from './dialog.ts'
import { panelActions, type SwitchPayload } from './panels.ts'
import { useLlmBudget } from './llm-budget.ts'
import type { ModelChoice } from './models.ts'
import { 关旧鼠标, 关鼠标, 开鼠标, 处理滚轮, 是鼠标序列, 滚动消息区 } from './mouse.ts'
import { use鼠标选中 } from './selection.ts'
import { 数据摘要 } from './tool-data.ts'
import { 是Shell输入, shellActions } from './shell-mode.ts'
import { useDraftTools } from './draft.ts'
import type { Theme } from './theme.ts'
/** 补全列表的一项的类型搬在 `overlay-keys.ts`（那里还要按它采纳，见 `MenuItem`）。 */
import { completionView, overlayKeys, type MenuItem } from './overlay-keys.ts'
import { emptyVim, 回到插入, vimKey, vimToggle, type VimState } from './vim.ts'
import { bodyView, inputView, menuBlockRows, menuView, menuWindow, promptView, statusView } from './chrome.ts'
import { initialPromptState, promptHeight, promptKey, 正文行数上限, type PromptState } from './prompt.ts'
import { useStreamThrottle } from './stream.ts'
import { MAX_QUEUE, dequeue, emptyQueue, enqueue, queueLine, type QueueState } from './queue.ts'
import { statusItems, switchNotice } from './sessions.ts'
import { formatTokens, type StatusInput } from './status-bar.ts'
import { 状态素材 as statusFacts } from './status-facts.ts'
import { use后台读数 } from './background-agents.ts'
import { bodyHeight, contentWidth, divider, GLYPH, headerLine, mark, PAGE_MARGIN, shortenPath } from './layout.ts'
import { frameView, 裁到宽 } from './frame.ts'
import { 活动视图, 活动行, 窗口尾部, 静态块s, 静态视图, 静止前缀, type 静态块 } from './inline.ts'
import { use预览 } from './preview.ts'
import { useLiveReadout } from './live-readout.ts'
import { dispatchCommand, helpBody } from './dispatch.ts'
import type { FileIndex } from './file-index.ts'
import type { GitFacts, ModelDelta } from '@daluo/core'
// 契约面（props / 结果 / 壳内部小结构）搬在 `app-types.ts`（刀26：本文件贴着 800 行红线）。
import type { RunResult, ToolCallEvent, ToolResultEvent, TuiAppProps, TuiMeta, TuiSessionInfo } from './app-types.ts'

export function createTuiApp(props: TuiAppProps): ReturnType<typeof h> {
  return h(TuiApp, props)
}

/** 流式节流窗口（ms）：LLM delta 高频到达，按 ~30fps 合并 flush，避免每 delta 一次全屏重绘（借 dsh-TUI 帧节流）。 */
const STREAM_FLUSH_MS = 33

function TuiApp(props: TuiAppProps): ReturnType<typeof h> {
  /**
   * **渲染模式**（刀95）：缺省内联（普通屏、历史进 scrollback、内容自上而下）；
   * `--fullscreen` 走刀7 的全屏（自管滚动/屏内搜索/拖选）。两种模式的渲染路径在最后一段分叉，
   * 数据模型与键位共用——模式只决定「谁占着屏、历史能不能重画」。
   */
  const 内联 = props.mode !== 'fullscreen'
  /**
   * **静态世代**（刀95）：`<Static>` 只对**新追加**的项调用渲染函数，已写进 scrollback 的行收不回来。
   * 换会话 / `/clear` 是**整块替换**而不是追加——不换世代，新历史会被当成「接着上一段」只印出差异，
   * 屏幕上的两段会话就永远拼在一起。换世代 = 让 `<Static>` 重挂载、按当前内容重新开一段。
   */
  const [静态世代, set静态世代] = useState(0)
  /** `Ctrl+F` 在内联模式下按过没有（只提示一次；每次按都往消息区加一行就是噪声）。 */
  const 内联搜索提示过 = useRef(false)
  // 起手条目（`bootNotices`）的语义与空态约束都在 `screen.ts` 的 `initialModel` 里（本文件贴近 800 行红线）。
  const [model, setModel] = useState<TuiModel>(() => initialModel(props.bootNotices))
  const [editor, setEditor] = useState<EditorState>(emptyEditor)
  const [tokens, setTokens] = useState({ prompt: 0, completion: 0 }) // 状态栏累计 token（刀4）
  /**
   * vim 模式（刀24）：`vimOn` 是这一档开没开（起手值来自设置 `ui.vim`），`vim` 是**两态状态机的全部可变量**
   * （模式 / 挂起的命令 / 寄存器 / 最近一次改动）。`vimOn` 单独放一个 state 而不是塞进 `vim`：关掉之后
   * 状态机里那些东西（寄存器、`.` 的记录）还得留着，再打开时不该从零开始。
   */
  const [vimOn, setVimOn] = useState(props.initialVim)
  const [vim, setVim] = useState<VimState>(emptyVim)
  /**
   * 状态栏的**资源读数**（刀14）。三份都「没量到就不显示」，不编造：
   * · `lastPrompt` = **上一轮**的 promptTokens（= 此刻的上下文水位，不是累计——见 `status-bar.ts` 文件头①）；
   * · `lastMs` = 上一轮墙钟耗时（壳自己量的：从提交到收尾）；
   * · `cost` = 累计花费（**core 给**的 `budgetState.cost` 那份，壳不重算；没配定价就没这个数）。
   */
  const [lastPrompt, setLastPrompt] = useState<number | undefined>(undefined)
  const [lastMs, setLastMs] = useState<number | undefined>(undefined)
  /**
   * 本轮提交那一刻（刀86）：忙时状态栏靠它算「已经跑了多久」（`运行中 12.0s`）。
   * 与 `lastMs` 同源同口径（都是「用户等了多久」），只是这一个在**跑的时候**就在报——
   * 一次请求里屏上真正在动的只有「正文在流」那几秒，其余时段没有任何别的心搏。
   */
  const [轮起, set轮起] = useState<number | undefined>(undefined)
  const [cost, setCost] = useState<{ total: number; currency: string } | undefined>(undefined)
  const [git, setGit] = useState<GitFacts | null>(null) // 分支段素材（刀14）；非仓库 ⇒ isRepo:false
  /**
   * 后台在跑的子代理（刀73b）：轮询来的（间隔与理由见 `background-agents.ts` 文件头）。
   * 它**不是**本轮的读数，而是进程内的运行态——`subagent(run_in_background)` 一次返回就撒手，
   * 于是「这轮跑完了」和「其实还有 3 个在烧钱」可以同时为真，屏上必须有地方说这件事。
   */
  const 后台 = use后台读数()
  const [interrupted, setInterrupted] = useState(false) // 本回合被 Ctrl+C 中断过（状态栏可见）
  const historyRef = useRef<string[]>([]) // 已提交输入历史（刀5）
  const [histIdx, setHistIdx] = useState(-1) // -1 = 底部“当前输入”
  // 补全列表（刀9）：`menuDismissedFor` 记住「这一版输入已经按过 Esc」——输入一变就自动重开，
  // 不必用 effect 去同步「要不要显示」，避免多一份会和输入不同步的状态。
  const [menuIdx, setMenuIdx] = useState(0)
  const [menuDismissedFor, setMenuDismissedFor] = useState('')
  const [fileIdx, setFileIdx] = useState<FileIndex | null>(null) // 工作区文件索引（刀10，懒加载）
  /**
   * 帮助面板的 `top`（刀11）：`null` = 面板没开。
   *
   * 为什么用「一个可空数字」而不是 `open: boolean` + `top: number` 两份状态：两份状态一定有
   * 「开着但 `top` 是上一轮残留」的中间态，而面板**每次打开都从第一条读起**才合直觉。
   * 一个可空值把这个不变量写进了类型里：非 `null` 就是「开着，且 `top` 就该是这个数」。
   *
   * 与 `/help` 的分工：面板是**临时**的（关掉屏上不留痕），`/help` 是**打印**（留在消息区、
   * 还能往回翻）。两者共用 `commands.ts` 的同一份 `helpLines()`，不是两份内容。
   */
  const [helpTop, setHelpTop] = useState<number | null>(null)
  /**
   * 反向历史搜索（刀12）：`null` = 没在搜索。
   *
   * 同一个手法——**状态里带够信息，就不需要第二份状态**：`SearchState` 自己存着搜索词、
   * 开搜前的草稿、以及游标，于是「取消要还回什么」不用另存一个 ref，也不可能忘记更新。
   */
  const [search, setSearch] = useState<SearchState | null>(null)
  /**
   * 模态层（刀16）：`null` = 没开。同一个可空状态装**两种形态**（选择器 / 只读面板）——
   * 它们的键位、开窗、状态栏让位完全一样，分两份状态只会让「面板行为」有两处实现（同刀11 的手法：
   * 状态里带够信息，就不需要第二份状态）。
   */
  const [dialog, setDialog] = useState<DialogState | null>(null)
  /**
   * **本会话当前模型**（刀16）：初值来自装配方（`meta.model`），`/model` 采纳成功后更新它。
   * 它是壳的一份**镜像**——真相在会话日志（`session/model-changed`）与装配方那份 `llm` 里；
   * 壳只需要知道「状态栏与 `/status` 该显示哪个」，所以镜像就是够用的最小值（不重复存第二份事实）。
   */
  const [选择, set选择] = useState<ModelChoice>(props.meta.model)
  // 窗口与保留预算也是**会话当前那家**的属性（刀53）：跨家切换之后必须跟着换，否则状态栏的 `ctx` 分母
  // 与 `/context` 面板仍按旧家算（A 家 1M、B 家 128k 时读出来是 `ctx 17k/1.0M`）。切模型时由 `panels` 推回来。
  // 状态与派生都在 `llm-budget.ts`（刀92：`app.ts` 贴着 800 行红线，且那份手挑的副本漂过三次）。
  const 预算 = useLlmBudget(props.meta.compact)
  /**
   * 屏上显示的那一串：`提供方/模型`（刀53）。**显示与选择分开**——选择要 providerId+model 两个字段
   * （切换靠它），而表头/状态栏只要一行字；把显示串当状态用，切换那一步就得反解字符串（脆弱且没必要）。
   */
  const 模型 = 选择.providerName === '' ? 选择.model : `${选择.providerName}/${选择.model}`
  /**
   * **壳这一侧的会话身份镜像**（刀17 `/rename` 起、刀17b 扩成整份）：初值取装配方那份。
   * 改名只改 `title`，换会话（`/new` `/resume`）整份换掉——`/status` 与表头都读它这一处，
   * 于是「面板上说的会话」永远等于「壳以为自己在哪个会话」（不存第二份、也不会各说各的）。
   */
  const [会话, set会话] = useState<TuiSessionInfo>(props.info)
  /**
   * 主题（刀19）：初值由装配方判定（设置 + 终端底色），`/theme` 采纳后换掉。
   * 壳这份是**渲染用的当下值**——真相在设置文件里（`ui.theme`），装配方那份负责读写。
   */
  const [主题, setTheme] = useState<Theme>(props.theme)
  const busy = model.busy
  const { stdout } = useStdout()
  /**
   * 终端尺寸（刀79）：**订阅 resize，别每次渲染现读 `stdout.rows`**。
   *
   * 现读看着更省事，其实只在「别的事恰好让 React 重渲染」时才生效——而等待确认条的那一刻
   * **一次重渲染都不会发生**（实测：确认条挂着静置 1.2s，pty 收到 0 字节）。ink 那一侧也不救：
   * 它的 `calculateLayout` 只 `setWidth`（`ink.js:319`），resize 时把**上一份内容**重画一遍
   * （实测 33 行终端缩到 32 行后，帧仍是 33 行）；33 行进 32 行终端 ⇒ 终端向上滚一行 ⇒
   * **表头那一行被挤出屏幕**（用户实机截图：顶上只剩一条分隔线）。
   *
   * 口径与 `bodyHeight` 同源：这一层只负责「当前尺寸是几」，版式怎么折在这一个 state 的下游算。
   */
  const [终端, set终端] = useState<{ rows: number; cols: number | undefined }>(
    () => ({ rows: stdout?.rows ?? 24, cols: stdout?.columns }))
  useEffect(() => {
    if (stdout === undefined) return
    const 同步 = (): void => set终端((t) => {
      const rows = stdout.rows ?? 24
      const cols = stdout.columns
      return t.rows === rows && t.cols === cols ? t : { rows, cols }
    })
    同步() // 挂载到监听之间可能已经变过（窗口正好在起 TUI 时被拖动）
    stdout.on('resize', 同步)
    return () => { stdout.off('resize', 同步) }
  }, [stdout])
  const termRows = 终端.rows
  const termCols = 终端.cols
  const [modPaneFocus, setModPaneFocus] = useState(false)
  const [modPaneSelected, setModPaneSelected] = useState(0)
  const [modError, setModError] = useState<string | null>(null)
  /** 面板里正在编辑的本地值（Input 草稿 / Select 当前项）；key 是控件 key。 */
  const [modDrafts, setModDrafts] = useState<Record<string, string>>(() => Object.create(null) as Record<string, string>)
  /** mod Input 的光标（每个 key 一份；缺省 = 末尾）。AC-11：光标编辑（左/右/中间插入/退格）。 */
  const [modCursors, setModCursors] = useState<Record<string, number>>(() => Object.create(null) as Record<string, number>)
  const modPanes = useSyncExternalStore(
    props.modPane?.subscribe ?? 常量订阅,
    props.modPane?.getSnapshot ?? 空面板快照,
    props.modPane?.getSnapshot ?? 空面板快照,
  )
  const modStatus = useSyncExternalStore(
    props.modStatus?.subscribe ?? 常量订阅,
    props.modStatus?.getSnapshot ?? 空快照,
    props.modStatus?.getSnapshot ?? 空快照,
  )
  const modToast = useSyncExternalStore(
    props.modToast?.subscribe ?? 常量订阅,
    props.modToast?.getSnapshot ?? 空快照,
    props.modToast?.getSnapshot ?? 空快照,
  )
  /** 内容区宽（终端列数 - 左右页边距，刀18）：状态栏裁剪、表头硬裁、面板开窗共用这一个数。 */
  const 内容宽 = contentWidth(termCols)
  /**
   * **TUI 面板**（`X-03`）：先只读显示第一块面板（按 id 排序由 core 的 `面板树s` 保证）。
   * 高度封顶 6 行——面板与状态带合计仍要守「不把消息区挤出去」。
   */
  /**
   * **草稿只活在「当前这一帧 + 焦点在面板」里**：树一更新（mod 跑了 handler / 其它事件）就丢，
   * 否则旧的半截输入会一直压过 mod 新报的 value（复核 P1）。非焦点时也用树值渲染。
   */
  useEffect(() => { setModDrafts(Object.create(null) as Record<string, string>) }, [modPanes])
  const 草稿值s = modPaneFocus ? modDrafts : (Object.create(null) as Record<string, string>)
  const 面板行s = modPanes.length === 0
    ? []
    : modPanes.length === 1
      ? 渲染面板行s(modPanes[0]!.tree, 内容宽, MOD_PANE_MAX_ROWS, 草稿值s).map((r) => ({ ...r, 面板: modPanes[0]!.id }))
      : modPanes.flatMap((p) => {
          const 行s = 渲染面板行s(p.tree, Math.max(1, 内容宽 - 2), Math.max(1, Math.floor(MOD_PANE_MAX_ROWS / modPanes.length)), 草稿值s)
          return [{ 文本: `〔${p.id}〕`, 面板: p.id }, ...行s.map((r) => ({ ...r, 面板: p.id }))]
        })
  const 面板交互行s = 面板行s.filter((l) => l.键 !== undefined && l.控件 !== undefined)
  const 选中索引 = 面板交互行s.length === 0 ? 0 : Math.min(modPaneSelected, 面板交互行s.length - 1)
  const 选中行 = 面板交互行s[选中索引]
  const 选中键 = 选中行?.键
  useEffect(() => {
    // 面板变成无按钮/空时焦点必须退出，否则可打印键会被吞掉、用户按 Esc 才能出来
    if (面板交互行s.length === 0) { setModPaneFocus(false); setModError(null) }
  }, [面板交互行s.length])
  /** 焦点在面板时用 `❯` 标出选中按钮；不在焦点时**不加前缀**（与改动前逐字一致）。 */
  const 面板显示行s = 面板行s.map((l) =>
    modPaneFocus ? `${l.键 !== undefined && l.键 === 选中键 && l.控件 !== undefined ? '❯' : ' '} ${l.文本}` : l.文本,
  )
  /**
   * **待用户回答的那一层**（刀58）：权限确认（policy ask / Guardian `review`）与模型提问
   * （`ask_user_question`）共用一条通道。
   *
   * 用 `useSyncExternalStore` 而不是 `useState`：等待发生在 React **之外**（工具在 runner 里 await），
   * 这边只有一个「队列变了」的事件源（`prompt.ts` 的桥）。`current` 返回的是桥里那件的**同一个引用**，
   * 满足外存订阅的快照要求（每帧返回新对象会让 ink 无限重渲染）。
   */
  const pending = useSyncExternalStore(props.prompt.subscribe, props.prompt.current, props.prompt.current)
  /**
   * **mod 状态带**（`X-03`）：没装 mod 时给一对常量函数 + 空数组，`useSyncExternalStore` 会一直是同一个
   * 快照（零重渲染、零渲染行）。装了 mod 时 mod 一变就通知重画。
   */
  const modBand = useSyncExternalStore(
    props.modBand?.subscribe ?? 常量订阅,
    props.modBand?.getSnapshot ?? 空快照,
    props.modBand?.getSnapshot ?? 空快照,
  )
  /**
   * 队列（刀60）：回合跑着时按回车攒下来的那些话。
   *
   * `队列Ref` 是**同步副本**，不是冗余：`跑完一条` 在 `props.run(...).then` 里跑，那是**上一轮
   * render 的闭包**——读 `队列` state 只会看到那一刻的旧值（连排两条时发出第一条、第二条永久卡住）。
   */
  const [队列, set队列] = useState<QueueState>(emptyQueue)
  const 队列Ref = useRef<QueueState>(emptyQueue)
  /**
   * 这一件的按键累积。**用 `id` 认亲**：上一件答案的游标/勾选不该落到下一件上
   * （`dialog.ts` 的 `intent` 那条教训：两件不同的事共用一个游标，切换那一刻就是错的）。
   */
  const [答题, set答题] = useState<PromptState | null>(null)
  const 答 = pending === null ? null : 答题 !== null && 答题.id === pending.id ? 答题 : initialPromptState(pending)
  const 正文上限 = 正文行数上限(termRows)
  /** 提问块整块占几行（含边框）：与 `promptView` 里画的那份**同一个算式**（刀29 的教训）。 */
  const 提问行数 = pending !== null && 答 !== null ? promptHeight(pending, 答, 内容宽 - 4, 正文上限) : 0
  /**
   * 表头（刀18）：从**同一批事实**拼一行（标题 + 模型 + 短 cwd）——此前是装配方拼好的一整串传进来，
   * 长 cwd 把它折成两三行、还多一份模型名（状态栏里也有）。
   * 超宽**硬裁不折行**：表头折一行就少吃一行消息区，而它承载的只是「我在哪、用哪个模型」
   * （完整路径、会话 id 与全部读数在 `/status`）。
   */
  const 表头 = headerLine({
    title: 会话.title, model: 模型, cwd: 会话.cwd,
    ...(会话.home !== undefined ? { home: 会话.home } : {}),
  }, 内容宽)

  /**
   * 首屏卡片的落款（刀55）：`<家>/<模型> · <短路径> · v<版本>`。
   *
   * 三段的**来源与表头同源**（同一个 `模型` 镜像、同一份 cwd/home、同一个 `props.meta.version`），
   * 不另算一遍——首屏说的「在哪、用谁」必须与表头/状态栏说的一致。模型能中途换（刀53），
   * 所以每帧现算，不做启动常量。
   */
  const 落款 = [模型, shortenPath(会话.cwd, 会话.home), `v${props.meta.version}`].join(' · ')

  /**
   * 刷新 git 事实（刀14 的分支段）。拿不到就**不显示**（分支是读数不是功能）——
   * `readGitFacts` 本就把「不是仓库」当正常情形（`isRepo:false`），真出错也只是没这段。
   */
  const 刷新分支 = async (): Promise<void> => {
    try { setGit(await props.git()) } catch { setGit(null) }
  }
  // 挂载时取一次（不阻塞首帧：这是异步的，且状态栏本来就有 rest 撑住宽度）
  // eslint 风格的空依赖：只跑一次即可——之后由每轮收尾时再刷新（见 `submit`）。
  useEffect(() => { void 刷新分支() }, [])

  /**
   * 鼠标滚轮上报（刀49）：**必须程序自己开**——alt screen 没有 scrollback，终端默认把滚轮吞掉，
   * 于是「内容超出这一屏」时用户找不到任何滚动的办法（只有 `PgUp/PgDn`，而笔记本键盘没有这两个键）。
   * 退出（卸载）时关掉；`stdout` 不是 TTY（被管道接走）时一个字都不写，否则那些字节会混进别人读的输出。
   */
  useEffect(() => {
    // 内联模式（刀95）**不开上报**：滚轮交给终端自己的 scrollback（历史已经在那里），
    // 而开了上报会把终端原生的「按住拖选复制」抢走——那正是内联模式唯一的复制路径。
    if (内联) return
    if (stdout === undefined || !stdout.isTTY) return
    stdout.write(关旧鼠标 + 开鼠标) // 先关旧版 `1000`（升级前它可能还开着），再开 `1002`+`1006`
    return () => { stdout.write(关鼠标) }
  }, [stdout, 内联])

  const 输入原文 = editorText(editor)
  /**
   * 候选表的数据源（命令 / 文件提及）：`completionView` 在 `overlay-keys.ts`（刀60 搬出去）——
   * 它和那里的四段键位是「候选 → 采纳」这条流的两端，而 `app.ts` 贴着 800 行预算。
   */
  const { mention, items, 索引中 } = completionView({
    原文: 输入原文,
    光标: editorCursorOffset(editor),
    关: busy || pending !== null || search !== null || dialog !== null,
    已忽略: menuDismissedFor === 输入原文,
    文件: fileIdx?.files ?? null,
    忙: busy,
    技能: props.技能命令,
  })
  const menuCur = Math.max(0, Math.min(menuIdx, items.length - 1))
  const menuOpen = items.length > 0
  /**
   * 游标**跟着输入归零**（刀65 修的真 bug）：`menuIdx` 是个**下标**，而它指的那张表每敲一个字就重过滤
   * ——下标不动、表变了，它就落在另一条身上（`/e` 里游标在 `/export`，再打 `he`，Tab 采纳的是同样排第 2
   * 的 `/theme`，`/help` 从手边滑走）。↑↓/翻页不动文本，所以只按「文本变了」归零。
   */
  useEffect(() => { setMenuIdx(0) }, [输入原文])
  /** 候选表一屏摆几行（刀56）：**按终端高度给**，不拍死 6 行——把列表让出屏幕等于又把更多藏回去。 */
  const 候选上限 = Math.max(4, Math.min(12, Math.floor(termRows / 2) - 3))


  const win = editorWindow(editor)
  // 模态层开着时输入区与补全列表**都不画**（模态就是「别的都不能动」）——于是它们占的行
  // 全部让给面板（`height` 跟着变大，长候选列表才装得下）。
  // **提问层**（刀58）同理让输入区与候选表，但它只占**输入区那一块**（消息区仍可见——
  // 决定放不放行时要能看见模型刚才要干什么）。
  const 面板开 = dialog !== null
  const 提问中 = pending !== null && 答 !== null
  const editorRows = 面板开 || 提问中 ? 0 : win.rows.length
  // 候选表的可视窗口：**和 `menuView` 里画的那份同一个算式**（`menuWindow`）——画出来的行数与
  // 算出来的必须一致，否则消息区会被顶出屏幕（刀29 踩过；刀56 开窗后「上面/下面还有 N 条」
  // 那两行也必须算进来）。
  // 消息区搜索（刀82）：`Ctrl+F` 找一句话。状态机整个在 `body-search.ts`，这里只接线。
  const 体搜 = useBodySearch({
    model, 主题, 内容宽, 高: () => height,
    落滚动: (n) => setModel((m) => ({ ...m, scrollTop: n.scrollTop, follow: n.follow })),
  })
  // 同一个位置只有一个提示（刀12/刀82）：历史搜索开着时是它，否则是体搜（两者互斥）。
  const 搜索行 = search === null ? 体搜.提示行 : searchHint(search, matchHistory(historyRef.current, search.query).length)
  const menuWin = menuWindow(items.length, menuCur, 候选上限)
  // 搜索打开时先让给搜索提示行（两处——算行数/画——必须同一个条件，否则消息区被顶掉一行）。
  const 候选表开 = menuOpen && 体搜.提示行 === null
  // 这一块占几行：算式在 `chrome.ts` 的 `menuBlockRows`（刀90 搬出），与 `menuView` 画的那份同源。
  const menuRows = menuBlockRows({ 让位: 面板开 || 提问中, 候选中: 候选表开, 窗口: menuWin, 索引中, 搜索行: 搜索行 !== null })
  // 那个算式**按一项一行**数（刀29 之前它只是意图，不是事实：80 列下说明折行，6 条候选实占
  // 13 行，多出来的 7 行没算进 `height` ⇒ 消息区被顶出屏幕）。现在 `menuView` 按宽硬裁、恒一行一条。
  // 消息区行数（刀18 的分区 + 刀23 的钉底）：算式在 `layout.ts`（`CHROME_ROWS` + `bodyHeight`），
  // 这里只把「输入区 + 补全列表」实际占的行数交进去。
  // 队列条（刀60）：队空时**一行都不占**（`null`），队非空时占输入区上方一行——
  // 与提问块同理，它是一条「你有东西在等」的读数，不能挤掉消息区。
  const 队列行 = queueLine(队列, 内容宽)
  /**
   * **mod 状态带的行数必须进高度预算**（`X-03` 第一轮审查 P0）：`frameView` 会无条件把它摞进去，
   * 而消息区的 `height`（滚动、翻页、命中）全按这里算——不进预算就是「装个 mod 版式全错、底部被挤」。
   * store 侧还有总行数封顶（`MOD_BAND_MAX_LINES`），两处一起才闭合。
   */
  const 状态带行数 = modBand.length
  // 状态/提示与桌面一致：各只占 1 行（多个 mod 时不堆高）
  const 状态显示 = modStatus.slice(0, 1)
  const 提示显示 = modToast.slice(0, 1)
  const 面板总行 = 面板显示行s.length + (modError === null ? 0 : 1) + 状态显示.length + 提示显示.length
  const height = bodyHeight(termRows, editorRows + menuRows + 提问行数 + (队列行 === null ? 0 : 1) + agentLines(model.agents, Date.now(), formatTokens).length + 状态带行数 + 面板总行) // 末项两类 = 子执行体活动面板行数（2026-11-25）+ mod 状态带行数（X-03）
  // 右侧预览栏（issue #89）：模型 open_file 请求 → 非模态侧栏；输入区与消息区滚动状态都不动。
  const 预览 = use预览({ 会话文件: 会话.logFile, 高: height })
  const 会话文件Ref = useRef(会话.logFile)
  会话文件Ref.current = 会话.logFile
  const 预览视图 = 预览.视图(height, 内容宽)

  // 帮助面板（刀11）：**占用消息区**（同一块 body 区域），所以上面的 `height` 不用改。
  // 内容来自 `commands.ts` 的 `helpLines()`；开窗在这里算（`top` 每次都被夹过，状态不会漂）。
  // **折行在这里发生**（刀29：`helpLines(内容宽)`）——面板的「上面/下面还有几行」按行数算，
  // 交给 ink 折就会出现「状态栏说还有 3 行、屏上却不是那 3 行」。
  const helpOpen = helpTop !== null
  const help = panelWindow(helpLines(内容宽), helpTop ?? 0, height)

  /**
   * 搜索期间要画的模型（刀87）：`Ctrl+F` 打开时是全展开的那份副本（折叠的卡正文也得搜得到），
   * 没在搜就是 `undefined`。**下游一律用它**（`滚动读数` 与 `bodyView` 必须同一个坐标系，
   * 否则「跳过去了」但屏上是另一行）。
   */
  const 显示模型 = 体搜.模型 ?? model
  // 滚动读数只在全屏模式有意义：内联模式的历史在终端 scrollback 里，壳没有「滚到第几行」这回事。
  const 滚动读数 = 内联 ? undefined : scrollReadout(显示模型, height, 主题, 内容宽) // 刀80（实现在 `screen.ts`）
  /**
   * 内联模式的静态块（刀95）：**按 entries 引用收住**——打字、面板开合、状态栏读数变化都不该
   * 重算几千条历史（条目级缓存只省「重折行」，遍历本身仍是 O(n)）。全屏模式不计算（返回空）。
   */
  const 内联静态 = useMemo((): { 块s: 静态块[] } => {
    if (!内联) return { 块s: [] }
    const 起 = 静止前缀(model.entries)
    return { 块s: 起 > 0 ? 静态块s(model.entries.slice(0, 起), 主题, 内容宽) : [] }
  }, [内联, model.entries, 主题, 内容宽])
  // 刀85/86（实现在 `live-readout.ts`）：忙或有工具在跑才订阅定时器，空闲时一个都不开。
  const 活读数 = useLiveReadout({ model, busy, ...(轮起 !== undefined ? { 起: 轮起 } : {}) })
  /**
   * **交付文件**（`T-02`）：模型把产物交给用户 ⇒ 直接开预览面给他看。
   * 不在消息区另加回执——`send_file` 的工具结果本身就是那条记录（用户口径：不该有的文字不要有）。
   */
  // `预览.打开` 每次渲染都是新引用 ⇒ 用 ref 拿最新的那个，订阅只建一次（否则每帧重订一次）
  const 预览打开Ref = useRef(预览.打开)
  预览打开Ref.current = 预览.打开
  useEffect(() => {
    const 退订 = 界面交付流().订阅((req) => {
      // 只认当前会话（`预览` 自己在订阅里也做同样的过滤，这里判一次是为了不去开别人的文件）
      const 当前 = 会话文件Ref.current
      if (当前 !== '' && req.会话 !== 当前 && !req.会话.endsWith(`/${当前}`)) return
      void 预览打开Ref.current(req.path)
    })
    return 退订
  }, [])

  // 刀94 鼠标拖选：内容顶 = 表头 1 行 + 分隔线 1 行 ⇒ 第 3 行起；左 = PAGE_MARGIN + 1（鼠标坐标是 1 基）。
  const 选中 = use鼠标选中({
    model, height, 宽: 预览视图?.左宽 ?? 内容宽, 主题, 内容顶: 3, 内容左: PAGE_MARGIN + 1,
    回执: (line) => setModel((m) => pushSystem(m, line)),
    滚动: (delta) => setModel((m) => 滚动消息区(m, delta, { height, 主题, 宽: 预览视图?.左宽 ?? 内容宽 })),
    /**
     * **不可选行**（`U-02` ⑥ `NoSelect` 的等价物）：工具「进行中」那一行是活的状态指示（每帧可能变），
     * 复制它只会粘出一段马上过期的噪声。终态（`✓`/`✗`）照旧可选——那是结果，属于内容。
     */
    不可选行: (line) => line.startsWith(mark(GLYPH.running)),
  })

  // 第一次敲 `@` 才取索引（刀10，懒加载）；取到前列表显示「正在索引」。
  useEffect(() => {
    if (mention === null || fileIdx !== null) return
    let alive = true
    props.loadFiles().then(
      (idx) => { if (alive) setFileIdx(idx) },
      // 取不到（git 不可用且遍历也失败）：当空索引——**不报错不打断**，只是没有候选，
      // 用户仍可以手打路径（提及本来就是「省打字」，不是「唯一入口」）。
      () => { if (alive) setFileIdx({ files: [], truncated: false, source: 'walk' }) },
    )
    return () => { alive = false }
  }, [mention, fileIdx, props.loadFiles])

  /** 流式节流（刀6；刀60 搬进 `stream.ts`）：两个名字照旧，调用点一处都不用改。 */
  const { flushStream, onDelta } = useStreamThrottle(setModel)

  const 图 = 贴图能力({ cwd: 会话.cwd, setEditor, 提示: (text) => setModel((m) => pushSystem(m, text)) })

  // 终端级粘贴（ink 7 的专用通道）：bracketed paste 走这里，与按键分流——
  // 于是粘贴里的 `\r`/`\n` 永不会被当成 Enter（刀8 不变量1）。
  // 不支持 bracketed paste 的终端不触发此通道，那段文本仍会以「一次多字符 input」落到 useInput 兜底。
  usePaste((text) => {
    if (busy || dialog !== null) return // 运行中不收输入（与 handleKey 的插入闸门一致）；模态层挡住输入区时同理
    // 通道二/三（刀72）：粘进来的**恰好是一个图片文件路径**（Finder 复制文件后 `Cmd+V` 多数终端粘的就是路径）
    // ⇒ 当图收下；或者这次粘贴是**空的**（终端自己处理了位图 ⇒ 一个字符都粘不出）⇒ 回头去读剪贴板。
    // 判定与落盘都在 `paste-image.ts`。
    if (图.接粘贴(text)) { setSearch(null); return }
    // 搜索态下输入区躺的是**预览**（历史里的一条）：粘贴先落回草稿再插——粘贴是用户的文本，
    // 不能悄悄接在一条历史记录后面（那样「搜到的东西 + 粘的东西」会一起被发出去）。
    setEditor((e) => insertPaste(search === null ? e : search.draft, text))
    setSearch(null)
  })

  /** 状态栏与 `/status` 面板的**同一份素材**（刀43；装配在 `status-facts.ts`，刀64 搬出）。
   *  这里只递壳侧当下读数：`props.isDanger()` **现读**（不是 React state，靠 `/danger` 的回执重渲染）。 */
  const 状态素材 = (): StatusInput => statusFacts({
    model: 模型, ...(vimOn ? { vim: vim.mode } : {}), danger: props.isDanger(), plan: props.meta.plan,
    busy, interrupted, ...(lastPrompt !== undefined ? { lastPrompt } : {}), window: 预算.窗口,
    tokens, ...(lastMs !== undefined ? { lastMs } : {}), git, ...(cost !== undefined ? { cost } : {}),
    // 后台子代理（刀73b）：**轮询**来的读数（见 `background-agents.ts` 文件头：那是进程内运行态，
    // 订阅它等于给运行态加一套生命周期，而这里要的只是半秒一次的一个数字）
    ...(后台.length > 0 ? { background: 后台 } : {}),
    // 滚动位置（刀80）：只在**不在底部**时给（三条口径见 `screen.ts` 的 `scrollReadout`）
    ...(滚动读数 !== undefined ? { scroll: 滚动读数 } : {}),
    ...(活读数.running !== undefined ? { running: 活读数.running } : {}),
    ...(活读数.elapsed !== undefined ? { elapsed: 活读数.elapsed } : {}),
  })

  /** `/status` 面板的条目（刀16；刀17b 起读**壳那份会话镜像**——换会话后这几行跟着变）。 */
  const 会话状态条目 = (): DialogItem[] => statusItems({ 素材: 状态素材(), 会话 })

  /**
   * 把一次「换会话」的结果落到屏上（`/new` 与 `/resume` 走同一条，**只差**回执里的一个词）。
   *
   * 为什么必须清掉那几份读数：token 累计、上下文水位、上轮耗时、成本都是**上一个会话**的数字，
   * 留着它们等于在新会话的状态栏上摆别人的读数（同一条「没量到就不显示」——这里是「量到的是别人的」）。
   * 消息区**整块换掉**（不是追加）：`/clear` 的语义是「屏上不留痕」，换会话比它更彻底——屏上那些
   * 条目属于另一个会话，混在一起就再也分不清哪句是哪个会话里说的。
   */
  const 落会话切换 = (
    r: SwitchPayload<TuiSessionInfo>,
    kind: 'new' | 'resume' | 'fork' | 'rewind',
  ): void => {
    set会话(r.info)
    set选择(r.model)
    setModel({ ...emptyTui(), entries: [...r.entries, { role: 'system', text: switchNotice(kind, r.info, r.省略, r.tornTail, r.extra ?? []) }] })
    // 整块换了历史 ⇒ 让静态区重开一段（`/resume` 时把恢复的转写重新印出来；见 `静态世代`）
    set静态世代((g) => g + 1)
    setTokens({ prompt: 0, completion: 0 })
    setLastPrompt(undefined)
    setLastMs(undefined)
    set轮起(undefined)
    setCost(undefined)
    setInterrupted(false)
  }

  // 面板那几条命令（`/model` `/status` `/rename` `/new` `/resume` `/fork` `/rewind` `/compact`）的接线
  // 搬在 `panels.ts`：它们是「异步 IO + 面板状态 + 消息区回执」的三方接线，与键位/渲染无关。这里只喂依赖——
  // 镜像的**取值**给函数（闭包常量会过期），**写入**给 setter，落地换会话仍由上面那一个函数做。
  const 面板 = panelActions({
    setPanel: setDialog,
    pour: (text) => setModel((m) => pushSystem(m, text)),
    currentModel: () => 选择,
    currentLogFile: () => 会话.logFile, currentSessionId: () => 会话.sessionId,
    setCurrentModel: set选择,
    setLlmBudget: 预算.换预算,
    setSessionTitle: (title) => set会话((c) => ({ ...c, title })),
    loadModels: props.loadModels,
    switchModel: props.switchModel,
    renameSession: props.renameSession,
    loadSessions: props.loadSessions,
    loadAnchors: props.loadAnchors,
    switchSession: props.switchSession,
    runCompact: props.runCompact,
    loadTheme: props.loadTheme,
    switchTheme: props.switchTheme,
    setTheme,
    // `/danger`（刀62）：确认走 ask 那条同源通道；开关直接接到 setupSession 的可变状态上
    确认: props.confirm,
    isDanger: props.isDanger,
    setDanger: props.setDanger,
    // `/allow-dir`（刀64 加 / 刀71 删）：只加读的根目录，IO 与校验都在装配方
    readRoots: props.readRoots, readRootsWithSource: props.readRootsWithSource, allowReadRoot: props.allowReadRoot, removeReadRoot: props.removeReadRoot,
    permissionRules: props.permissionRules, permissionProofs: props.permissionProofs, permissionShadows: props.permissionShadows, removePermissionRule: props.removePermissionRule, sessionGrants: props.sessionGrants, // `/permissions`（刀69；自证 P1-04）
    loadUsage: props.loadUsage,
    // `/cost` `/context` 要的壳侧素材（刀25/刀26）：这里是**当下的**读数，故给取值函数而不是常量
    usageContext: () => ({
      窗口: 预算.窗口,
      // 阈值/保留/摘要由同一个纯函数派生（`压缩读数`）：算式只在 core 一处，判据也量得到它
      ...预算.读数(),
      ...(lastPrompt !== undefined ? { 上一轮: lastPrompt } : {}),
    }),
    exportSession: props.exportSession,
    copyToClipboard: props.copyToClipboard,
    采纳教训: props.采纳教训,
    applySwitch: 落会话切换,
    // 压缩**真的提交**了：状态栏那个「上下文水位」是**上一轮量到的** promptTokens，
    // 而历史刚被重写 ⇒ 那个数已经不对应当前历史了。作废它（下次跑完重新量），
    // 不拿 verdict 里的**估算**顶上去——读数与估算混在一起就再也分不清哪个能信。
    onCompacted: () => setLastPrompt(undefined),
  })
  // `!` 本机命令（刀21）的接线同样搬在 `shell-mode.ts`（同形：异步 IO ↔ 消息区回执）。
  const shell = shellActions({ 落: setModel, 跑: props.runShell })
  // `/vim`（刀24）的接线同样搬在 `vim.ts`（同形：写设置 ↔ 切屏 ↔ 消息区回执）。
  const 切键位 = vimToggle({
    当前: () => vimOn,
    落: (开) => { setVimOn(开); setVim((s) => (开 ? 回到插入(s) : 回到插入(s))) },
    落回执: (text) => setModel((m) => pushSystem(m, text)),
    写设置: props.switchVim,
  })
  // 刀22（`draft.ts`：暂存槽 + 终端交接）；交接前后摘掉鼠标上报（刀49：否则外部编辑器里的鼠标也变成转义序列）
  const 草稿 = useDraftTools(
    { 当前: () => editor, 落编辑: setEditor, 落回执: (t) => setModel((m) => pushSystem(m, t)), 忙: () => busy },
    { 前: () => { if (stdout?.isTTY && !内联) stdout.write(关鼠标) }, 后: () => { if (stdout?.isTTY && !内联) stdout.write(开鼠标) } },
  )

  /**
   * 执行一条命令（刀9；刀76 起分派本身在 `dispatch.ts`——`app.ts` 贴着 800 行红线，
   * 而这一段形状本来就独立：命令名 → 一个动作，不碰任何 state）。
   */
  const runCommand = (cmd: { name: string; args: string }): void => {
    dispatchCommand(cmd.name, cmd.args, {
      面板,
      切键位,
      退出: props.onExit,
      回执: (text) => setModel((m) => pushSystem(m, text)),
      清屏: () => { setModel((m) => clearMessages(m)); set静态世代((g) => g + 1) },
      打开状态面板: () => setDialog(openDialog('info', '会话状态', 会话状态条目())),
      帮助正文: () => helpBody(内容宽, helpLines),
      ...(props.modCommands === undefined ? {} : { mods: props.modCommands }),
    })
  }

  /** 采纳补全（Tab）：命令替换整段输入（它只在未进参数时出现）；文件提及只替换光标处那一段。 */
  const acceptItem = (it: MenuItem): void => {
    if (it.kind === 'command') {
      setEditor(editorFromText(it.value))
      setMenuIdx(0)
      setMenuDismissedFor(it.value) // 采纳即收（列表已完成使命，别挡着输入）
      return
    }
    if (!mention) return
    const { text: nt, col: nc } = applyMention(输入原文, mention, it.value)
    setEditor(editorAt(nt, nc))
    setMenuIdx(0)
    setMenuDismissedFor(nt)
  }

  /** **发出一条**（刀60）：用户按回车与「队列里的下一条」都走这里（两条接线纪律见 `queue.ts` 头注）。 */
  function 发出(text: string, 附图: readonly 编辑区图片[] = []): void {
    // 提交完回**插入态**：普通态下草稿被清空后接着敲字会是「命令」，屏上什么都没发生——
    // 那正是最难查的一种「坏了」（同 `vim.ts` 文件头里「交回 `/` 时也切插入态」的理由）。
    if (vimOn) setVim(回到插入)
    setHistIdx(-1)
    setMenuIdx(0)
    setInterrupted(false) // 新回合清掉上一回合的中断标记
    historyRef.current.push(text) // 入历史（刀5）：排队的那条也**在这一刻**才入，见 `queue.ts` 头注
    let cmd = parseCommand(text)
    // **技能斜杠命令**（`spec/builtin-skills.md` §2）：改写成提示词进模型；宿主命令同名时宿主优先。
    const 技能提示 = 技能斜杠改写(text, (props.技能命令 ?? []).map((c) => c.name))
    if (技能提示 !== undefined) {
      text = 技能提示
      cmd = null
    }
    // 命令与 `!` 不占 `busy` ⇒ 发完**立刻**看队列的下一条：否则排着的命令要等「下一轮」，
    // 而那一轮不存在（本轮马上就结束了）。这条是「排队的两条命令只执行第一条」的根因。
    if (cmd) { runCommand(cmd); 跑完一条(); return } // 命令走壳：不进模型、不占 busy（刀9）
    if (是Shell输入(text)) { shell.提交(text); 跑完一条(); return } // `!` 本机命令（刀21）
    setModel((m) => submitUser(m, text))
    const 起 = Date.now() // 耗时（刀14）：从提交算到收尾（含工具与重试，那是「用户等了多久」）
    set轮起(起) // 刀86：同一个起点，忙时状态栏靠它每秒报「运行中 12.0s」
    props.run(
      text,
      onDelta, // 流式增量（节流，见上）
      // **工具事件前先把待落的增量 flush 掉**：节流窗口里的那半句（模型先说的话）若不先落地，
      // 它会晚于工具条目进模型 ⇒ 排到工具卡**后面**，并与下一轮的正文并进同一条草稿、
      // 在屏上粘成一行（刀18 实帧量到：`先看一下缓存 key 是怎么算的## 排查结论`）。
      // 次序是「先说的话 → 工具卡 → 后说的话」，flush 就是把这个次序钉住。
      // 工具开始（刀3）+ 记下开始时间（刀85）：状态栏要报「这个工具跑了多久」
      (e) => { flushStream(); const at = Date.now(); setModel((m) => pushToolCall(m, { ...e, at })) },
      (e) => {
        flushStream()
        // 结构化摘要（`X-01`）：工具给了 `data` 就先铺一行结论；没有就与改动前逐字一致
        setModel((m) => resolveTool(m, e.toolCallId, e.ok, e.preview, 数据摘要(e.data)))
      }, // 工具结果（刀3 / 正文预览刀13）
      附图, // 用户附的图（刀72）：事件里只记引用，字节已在 `.daluo/tool-results/user-images/`
      (e) => setModel((m) => 记代理用量(m, e.agent.id, e)), // 子执行体每轮 usage（活动面板的 ↓tokens）
    ).then(
      (res) => {
        flushStream() // 收尾前把残余 delta 并入（不丢）
        setModel((m) => clearAgents(finishAssistant(m, res.reply)))
        setLastMs(Date.now() - 起)
        set轮起(undefined)
        const u = res.usage
        if (u) setTokens((t) => ({ prompt: t.prompt + u.promptTokens, completion: t.completion + u.completionTokens }))
        // 上下文水位（刀50）：**必须是「最后一次请求的实测 prompt」**，不是本轮累加。
        // 实机事故（2026-10-19）：这里原来写的是 `u.promptTokens`，而 `usage` 是**本 run 所有请求的累加**
        // ——一轮里十步工具调用 ⇒ 分子变成十份上下文之和，状态栏读出 `ctx 318k/128k (249%)`。
        // 没量到就**不设**（`undefined` ⇒ 状态栏不出这一格）：宁可没有，也不给一个假水位。
        // 独立于 `u` 判：`contextTokens` 是日志里的锚点（可能在上一轮），本轮没回 usage 也照样有值。
        if (res.contextTokens !== undefined) setLastPrompt(res.contextTokens)
        if (res.cost) setCost(res.cost)
        void 刷新分支() // 这一轮里 agent 可能自己换了分支 / 建了 worktree（见 props.git 的注释）
        跑完一条() // 本轮收尾 ⇒ 队列里的下一条（刀60）
      },
      (err: unknown) => {
        flushStream()
        setLastMs(Date.now() - 起) // 失败也是「用户等了这么久」，照样如实记
        set轮起(undefined)
        setModel((m) =>
          finishAssistant(m, `（运行失败）${err instanceof Error ? err.message : String(err)}`),
        )
        跑完一条() // **失败也发下一条**：排着的是用户的下一步，不是这一轮的补偿（顺序由他排）
      },
    )
  }

  /** **一条跑完了**：发队列的下一条（队空则什么都不做——「跑完自动发」只有这一处触发点）。 */
  function 跑完一条(): void {
    const r = dequeue(队列Ref.current)
    if (r.next === undefined) return
    队列Ref.current = r.queue
    set队列(r.queue)
    发出(r.next)
  }

  /**
   * 提交当前输入。`指定文本` = mod 的同帧 fill+submit 合并请求（AC-33）：直接用那段文本，
   * 不再读 editor（它此刻可能还没渲染成新草稿），也不带图片（mod 不能绑图）。
   */
  const submit = (指定文本?: string): void => {
    const text = (指定文本 ?? expandPastes(editor)).trim() // 折叠的粘贴块在此展开回原文
    const 图 = 指定文本 === undefined ? 取图片(editor) : undefined
    if (!text) return
    // 历史回填/手打的 `[图片 #N]` 没有绑定（`editorFromText` 只还原文本）：**如实警告**，别让两边都以为有图。
    if (图 !== undefined && 图.遗留.length > 0) {
      setModel((m) => pushSystem(m, `⚠ ${图.遗留.join(' ')} 没有绑定图片（历史里回填的占位符）：这一句不会带图`))
    }
    // **回合跑着的时候回车 = 排队**（刀60）。改前这里是 `if (!text || busy) return`：
    // 用户说了一句话、按了回车，屏上什么都没发生——比拒绝更糟，他会以为键没生效。
    if (busy) {
      // 队列项是**字符串**，带图排队会把图丢掉：不排也不发，草稿留在输入区并说清原因（比少一张图诚实）。
      if (图 !== undefined && 图.附件.length > 0) {
        setModel((m) => pushSystem(m, '⏸ 这一轮还在跑：带图的这句先留在输入区（排队只保留文字），等它跑完再回车'))
        return
      }
      const r = enqueue(队列Ref.current, text)
      if (r.kind === 'full') {
        setModel((m) => pushSystem(m, `⏸ 队列已满（${MAX_QUEUE} 条）：这一句没排上——等本轮跑完再发，或按 Ctrl+C 中断本轮`))
        return
      }
      队列Ref.current = r.queue
      set队列(r.queue)
      setEditor(emptyEditor()) // 已经交给队列了：留在输入区会让用户以为没生效
      if (vimOn) setVim(回到插入)
      return
    }
    setEditor(emptyEditor())
    发出(text, 图?.附件 ?? [])
  }

  /**
   * **mod 的输入框请求**（`spec/mods.md` AC-33）：`$.prompt.fill` 填 editor、`$.prompt.submit` 提交。
   * **一次只消费一条**：fill 之后下一帧才 submit，才拿得到新草稿（同帧 fill+submit 已被 store 合并成
   * 一条带 text 的 submit，不会踩这个时序）。消费后 take(seq) 把它摘掉，不会重放。
   */
  const modPrompt = useSyncExternalStore(
    props.modPrompt?.subscribe ?? 常量订阅,
    props.modPrompt?.getSnapshot ?? 空prompt快照,
    props.modPrompt?.getSnapshot ?? 空prompt快照,
  )
  useEffect(() => {
    const 请求 = modPrompt[0]
    if (请求 === undefined) return
    if (请求.kind === 'fill') setEditor(editorFromText(请求.text))
    else submit(请求.text)
    props.modPrompt?.take(请求.seq)
  }, [modPrompt])

  /** 搜索态每次变化：**同时**落状态与「敷到输入区的预览」（预览就是 Enter 会得到的那份）。
   *  无命中写回**草稿状态本身**——只留文本会丢掉折叠块表（见 `history-search.ts`）。 */
  const 落搜索 = (next: SearchState): void => {
    setSearch(next)
    const 命中 = searchPreview(next, historyRef.current)
    setEditor(命中 === undefined ? next.draft : editorFromText(命中))
  }

  /** 关搜索：`恢复` = 还草稿（取消），否则留住预览（采纳）。顺手归位线性历史游标（两份列表不同源）。 */
  const 关搜索 = (恢复: boolean): void => {
    if (恢复 && search !== null) setEditor(search.draft)
    setSearch(null)
    setHistIdx(-1)
  }

  useInput((input, key) => {
    // kitty 协议终端对同一按键会发 press + release 两个事件——只认 press，避免重复插入。
    if (key.eventType === 'release') return
    const half = Math.max(1, Math.floor(height / 2))
    const scroll = (delta: number): void => { setModel((m) => 滚动消息区(m, delta, { height, 主题, 宽: 预览视图?.左宽 ?? 内容宽 })) }

    // ⓪‴ 鼠标滚轮（刀49；处置搬在 `mouse.ts` 的 `处理滚轮`）：面板 > 帮助 > 消息区。
    // **内联模式不接**（刀95）：滚轮归终端自己的 scrollback（历史已经写在那里），程序再抢一遍
    // 只会把「往上翻看历史」变成「翻这一小块活动区」。
    if (!内联 && 处理滚轮(input, {
      面板开: dialog !== null, 帮助开: helpOpen,
      移面板: (n) => setDialog((s) => (s === null ? s : dialogMove(s, -n))),
      翻帮助: (n) => setHelpTop((t) => scrollPanel(t ?? 0, -n, helpLines(内容宽).length, height)),
      滚动: scroll,
    })) return
    // ⓪‴′ 鼠标拖选（刀94，对齐 claudecode）：左键按下/拖动/松开 → 选区 → 松开即复制。
    // 内联模式不开鼠标上报（见上面的 effect），终端原生选择直接可用，这条不接。
    if (!内联 && 选中.处理(input)) return
    // ⓪⁗ 滚轮**之外**的鼠标事件（刀52）：点击 / 拖动 / 松开也是同一套 SGR 序列，而 ink 不认它们 ——
    // 不在这里吞掉，就会被当成「用户打了这些字符」插进输入区（实机：点一下消息区长出
    // `› [<0;21;33M[<0;21;33M`，按下与松开的各一条）。与滚轮同一位置：**先于所有浮层**，
    // 否则面板开着时点击会变成面板的过滤词。什么都不做就是正确行为（本刀不引入点击语义）。
    if (是鼠标序列(input)) return

    // ⑥″ 提问层（刀58）：**排在所有浮层之前**——它是唯一「有真等待者」的层（工具在 runner 里
    // await 着一个答案），漏下去的键会在看不见的地方改输入区、翻面板、甚至中断回合。
    // 全部键都吞（`promptKey` 恒返回状态，模态层同 `overlay-keys.ts` 的处置）。
    if (pending !== null && 答 !== null) {
      const r = promptKey(pending, 答, input, key)
      if (r.state !== 答) set答题(r.state)
      if (r.reply !== undefined) {
        set答题(null) // 这一件已答完：下一件从它自己的初值起（`id` 认亲，见上）
        props.prompt.settle(pending.id, r.reply)
      }
      return
    }

    // ⓪～⑤ 浮层的键先归浮层（模态层 / 帮助面板 / 历史搜索 / 补全列表）：优先级与逐段理由在
    // `overlay-keys.ts`；返回 `true` = 这一键已被浮层处置，返回 `false` = 与浮层无关，照常往下走。
    // 编号沿用拆分前的那一套（这里是 ⓪′/⓪/①/②/⑤），所以下面从 **③** 接着数、**没有 ⑤**。
    // 这里只交**当下**这一版的读数与写入点（闭包常量会过期，所以历史给的是 getter）。
    // ⓪⁻ 消息区搜索（刀82）：**排在所有浮层之前**——它是模态，漏下去的键会改草稿。
    // 内联模式不接（刀95）：历史已经写进 scrollback，屏上只剩一小块活动区，「搜屏」没有对象。
    if (!内联 && 体搜.分派(input, key)) return

    if (overlayKeys(input, key, {
      height,
      // 帮助面板折行后的**真行数**与渲染同源（`helpLines(内容宽)`）：`↑↓`/`PgUp` 的滚动上限读它
      // ——给别人折行、给自己数另一份，就会滚不到末尾那几行（刀29 加折行时必须同改的一处）。
      内容宽,
      dialog,
      setDialog,
      面板,
      helpOpen,
      setHelpTop,
      search,
      editor,
      落搜索,
      关搜索,
      历史: () => historyRef.current,
      menuOpen,
      items,
      menuCur,
      setMenuIdx,
      setMenuDismissedFor,
      输入原文,
      采纳: acceptItem,
    })) return

    // ⑥′ mod 面板（`X-03`，AC-11）：`Ctrl+P` 进/出面板；焦点在面板时 ↑↓ 选按钮、Enter 触发、
    // Esc 退出，其余可打印键吞掉（不漏进输入区）。**排在浮层之后**：对话框是模态，先归它。
    if (key.ctrl && input === 'p') {
      if (面板交互行s.length > 0) {
        setModPaneFocus((v) => !v)
        setModPaneSelected(0)
      }
      return
    }
    if (modPaneFocus) {
      if (key.escape) { setModPaneFocus(false); setModError(null); setModDrafts(Object.create(null) as Record<string, string>); setModCursors(Object.create(null) as Record<string, number>); return }
      if (面板交互行s.length > 0 && 选中行 !== undefined) {
        if (key.upArrow) { setModPaneSelected((i) => 移动选中(i, 面板交互行s.length, -1)); return }
        if (key.downArrow) { setModPaneSelected((i) => 移动选中(i, 面板交互行s.length, 1)); return }
        const 键 = 选中行.键
        const paneId = 选中行.面板 ?? modPanes[0]?.id
        if (键 !== undefined && paneId !== undefined) {
          const 触发 = (kind: 'press' | 'submit' | 'select', value?: string): void => {
            const 结果 = props.modPane?.press?.(paneId, kind, 键, value)
            // 隔离宿主是异步的：先清错，结果到了再设（store 订阅负责重绘）
            if (结果 instanceof Promise) {
              setModError(null)
              void 结果.then((r) => { setModError(r.错误 === undefined ? null : r.错误) }).catch((e: unknown) => {
                setModError(e instanceof Error ? e.message : String(e))
              })
              return
            }
            setModError(结果 !== undefined && '错误' in 结果 && 结果.错误 !== undefined ? 结果.错误 : null)
          }
          if (选中行.控件 === 'submit' && 选中行.节点?.type === 'Input') {
            const 当前 = modDrafts[键] ?? 选中行.节点.value ?? ''
            const 光标 = 夹光标(当前, modCursors[键] ?? 当前.length)
            if (key.leftArrow || key.rightArrow) {
              setModCursors((c) => Object.assign(Object.create(null), c, { [键]: 移动输入光标(当前, 光标, key.leftArrow ? -1 : 1) }) as Record<string, number>)
              return
            }
            if (key.backspace) {
              const r = 退格输入在(当前, 光标)
              setModDrafts((d) => Object.assign(Object.create(null), d, { [键]: r.文本 }) as Record<string, string>)
              setModCursors((c) => Object.assign(Object.create(null), c, { [键]: r.光标 }) as Record<string, number>)
              return
            }
            if (key.return && !key.ctrl && !key.meta) { 触发('submit', 当前); return }
            if (!key.ctrl && !key.meta && input >= ' ') {
              const r = 插入输入(当前, 光标, input)
              setModDrafts((d) => Object.assign(Object.create(null), d, { [键]: r.文本 }) as Record<string, string>)
              setModCursors((c) => Object.assign(Object.create(null), c, { [键]: r.光标 }) as Record<string, number>)
              return
            }
          } else if (选中行.控件 === 'select' && 选中行.节点?.type === 'Select') {
            const 候选 = modDrafts[键] ?? 选中行.节点.value ?? 选中行.节点.options[0]?.value ?? ''
            const 当前 = 选中行.节点.options.some((o) => o.value === 候选) ? 候选 : (选中行.节点.options[0]?.value ?? '')
            if (key.leftArrow || key.rightArrow) {
              setModDrafts((d) => Object.assign(Object.create(null), d, { [键]: 换选项(选中行.节点!, 当前, key.leftArrow ? -1 : 1) }) as Record<string, string>)
              return
            }
            if (key.return && !key.ctrl && !key.meta) { 触发('select', 当前); return }
          } else if (key.return) {
            触发('press')
            return
          }
        }
        // 只吞**可打印键**：Ctrl+C/D/F/O/U 等控制键必须继续走到后面的壳级处理
        if (!key.ctrl && !key.meta && input >= ' ') return
      }
    }

    // ⑥′ vim 两态（刀24）：**排在浮层之后**——浮层是模态（它占着屏，那一屏的按键就不该进输入区），
    // vim 是输入区自己的模式；浮层关掉才轮到 vim 收这一键。`consumed:false` 的照常往下走
    // （编辑键、输入历史、补全、`/` `@` 入口…都在下面那几段里，vim 不抢）。
    if (vimOn) {
      // 普通态空闲时 `?` 归壳（帮助面板）：它是壳的全局入口，不是 vim 的命令。至于「草稿非空就别吞」那条
      // 不变量，`vimKey` 里没有这个概念，由这里补——同下面 ⑥ 的判定，两处用同一个 `editorEmpty`。
      const 问号归壳 = vim.mode === 'normal' && vim.command.type === 'idle' && input === '?' && editorEmpty(editor)
      if (!问号归壳) {
        const r = vimKey(vim, editor, input, key)
        if (r.vim !== vim) setVim(r.vim)
        if (r.editor !== editor) setEditor(r.editor)
        if (r.consumed) return
      }
    }

    // ③ 消息区滚动（刀1）：PgUp/PgDn 整页；预览面开着时这两键滚预览（输入区与消息区滚动都不动）。
    // 有选区时 `PgUp/PgDn` 先扩展选区（`U-02`）：翻页与选字是两种意图，选中态下更可能是后者。
    if (选中.选区 !== null && (key.pageUp === true || key.pageDown === true)) {
      // **按页**扩（不是一行）：同界面的 PgUp/PgDn 就是整页语义，选中态下不该变成一行
      选中.键盘移动(key.pageUp === true ? 'up' : 'down', Math.max(1, height - 2))
      return
    }
    // 内联模式（刀95）：历史在终端 scrollback 里，不再由壳自管视口——这两键不再滚任何东西。
    // 预览面开着时仍归预览（那是壳自己画的一块，与 scrollback 无关）。
    if (key.pageUp) {
      if (内联 && 预览.数据 === null) return
      return 预览.数据 === null ? scroll(height) : 预览.滚动(-(height - 2))
    }
    if (key.pageDown) {
      if (内联 && 预览.数据 === null) return
      return 预览.数据 === null ? scroll(-height) : 预览.滚动(height - 2)
    }

    // ④ Ctrl+C 归壳自己管（`render(..., { exitOnCtrlC: false })`）：ink 默认会**吞掉**它并直接卸载，
    // 于是 InterruptController 永远收不到 ⇒ spec 宣称的「回合中中断、空闲退出」实际是死代码。
    // 现在交回控制器（一次中断当前 turn、两次退出）；中断态在状态栏可见，不做假条目以免次序错乱。
    if (key.ctrl && input === 'c') {
      if (busy) setInterrupted(true)
      props.onInterrupt()
      return
    }

    // ⑥ 全局开关（刀11 / 刀13 / 刀15）：`?` 开帮助面板、`Ctrl+O` 折叠/展开工具卡正文与思维链。
    // `?` **只在输入为空时**才吞——用户在打「这个怎么用?」时敲下的 `?` 必须是个问号
    //（同一条「只在真有可操作对象时才吞键」不变量的另一面：没有草稿要保护，才轮得到 `?`）；
    // `Ctrl+O` 改的是消息区、不产生任何输入，故不看输入是否为空（它不动输入区，吞不吞都一样）。
    // `Ctrl+F` 搜消息区（刀82）：**不看草稿是否为空**——它不动输入区（同 `Ctrl+O`）。
    if (key.ctrl && input === 'f') {
      if (内联) {
        // 不静默吞键：按了要有回应，且说清「为什么这里没有」以及怎么拿到它。
        if (!内联搜索提示过.current) {
          内联搜索提示过.current = true
          setModel((m) => pushSystem(m, '内联模式没有屏内搜索（历史已写进终端 scrollback）：用终端自己的回滚；要屏内搜索请用 `daluo tui --fullscreen`'))
        }
        return
      }
      体搜.打开()
      return
    }
    if (key.ctrl && input === 'o') { setModel(toggleFolds); return }
    if (input === '?' && editorEmpty(editor)) { setHelpTop(0); return }

    /**
     * **选区键盘扩展**（`U-02`，对齐 CC）：`shift+←→↑↓` 动焦、锚不动。
     * **位置**：所有浮层之后、编辑器之前——浮层开着时方向键归浮层（模态吞键不变量）。
     * `PgUp/PgDn` 的选区扩展放在**滚动的那个分支里**（那支先 return，见下），不在这里。
     */
    if (!内联 && key.shift && (key.leftArrow === true || key.rightArrow === true || key.upArrow === true || key.downArrow === true)) {
      const 移动 = key.leftArrow === true ? 'left' : key.rightArrow === true ? 'right' : key.upArrow === true ? 'up' : 'down'
      if (选中.键盘移动(移动)) return
    }

    // ⑦ 输入区编辑（刀8）：**映射表搬在 `editor.ts`**（刀72 搬出——本文件顶着 800 行红线）。
    if (key.escape) {
      // 有选中时 Esc **先取消选中**（用户口径：拖选要看得见、要能取消）
      if (选中.选区 !== null) { 选中.清除(); return }
      if (预览.数据 !== null) { 预览.关闭(); return }
      setEditor(clearEditor); setHistIdx(-1); return
    }
    if (key.return) {
      if (key.shift || key.meta) { setEditor(insertNewline); return } // Shift/Alt+Enter = 换行
      submit()
      return
    }
    // Ctrl+J 换行、`←→`/`Backspace`/`Delete`/`Ctrl+A/E/K/W`/`Ctrl+Z`/`Ctrl+Y` 全是纯编辑，
    // 映射表在 `editor.ts` 的 `编辑键`（刀72 搬出）。下面只剩**双义/带状态**的那几个。
    if (key.ctrl && input === 'u') {
      if (editorEmpty(editor)) return scroll(half)
      setEditor(deleteToLineStart)
      return
    }
    if (key.ctrl && input === 'd') {
      if (editorEmpty(editor)) return scroll(-half)
      setEditor(deleteForward)
      return
    }
    /**
     * **有选区时，方向键在「输入区能走」之前先动选区**（`U-02`）：选中态下方向键的意图是「扩选」。
     * （`shift+方向键` 那支在上面——它不看草稿，此处这支兜住「已经选着、再按裸方向键」。）
     */
    if (选中.选区 !== null) {
      const 方向: 'left' | 'right' | 'up' | 'down' | undefined = key.leftArrow === true ? 'left'
        : key.rightArrow === true ? 'right' : key.upArrow === true ? 'up' : key.downArrow === true ? 'down' : undefined
      if (方向 !== undefined && 选中.键盘移动(方向)) return
    }
    {
      const 改 = 编辑键(input, key)
      if (改 !== null) { setEditor(改); return }
    }
    // ⑧ 草稿的两件工具（刀22 `Ctrl+S` 暂存对调 / `Ctrl+G` 外部编辑器）：整条链在 `draft.ts`，这里只转交按键。
    // `图.按键`（刀72 `Ctrl+V` 贴图/粘贴）并进这一行：两者都是「按一下就产出一份输入区内容」的动作。
    if (草稿.按键(input, key) || 图.按键(input, key)) return
    // ⑨ ↑↓：编辑区内还能上下走就走光标（同类一致的语义）；到头了才翻历史（刀5）。
    if (key.upArrow) {
      const moved = moveUp(editor)
      if (moved) { setEditor(moved); return }
      const r = historyPrev(historyRef.current, histIdx)
      setHistIdx(r.idx)
      if (r.text) setEditor(editorFromText(r.text))
      return
    }
    if (key.downArrow) {
      const moved = moveDown(editor)
      if (moved) { setEditor(moved); return }
      const r = historyNext(historyRef.current, histIdx)
      setHistIdx(r.idx)
      setEditor(r.text ? editorFromText(r.text) : emptyEditor())
      return
    }

    // ⑩ 文本插入：`key.ctrl`/`key.meta` 的组合键不当成文本；多字符 = 终端一次性粘贴。
    if (key.ctrl || key.meta || !input) return
    if (input.length > 1) { setEditor((e) => insertPaste(e, input)); return }
    if (input >= ' ') { setEditor((e) => insertText(e, input)); return }
  })

  // 消息区 / 状态栏（刀18 / 刀19）搬在 `chrome.ts`：它们的形状只看**各自的入参**（对话框状态、
  // 帮助窗口、消息模型），不碰组件里那一堆 state。这里只做「谁让位给谁」的接线：
  // 模态层优先（顶掉消息区**连输入区一起**），其次帮助面板，再是候选表 / 搜索行。
  const body = bodyView({ dialog, helpOpen, help, model: { ...显示模型, 身份: 落款 }, height, 宽: 预览视图?.左宽 ?? 内容宽, 主题, 关键词: 体搜.关键词, 选中: 选中.选区 })
  const menu = menuView({ 让位: 面板开 || 提问中, 候选中: 候选表开, items, cur: menuCur, 行上限: 候选上限, 索引中, 搜索行, 宽: 内容宽 }, 主题)
  // 提问块占**输入区的位置**（见 `chrome.ts` 的 `promptView`）：消息区仍在上面，
  // 输入区与候选表让位——它是一条「现在必须由你说话」的通道，背后没有草稿要保护。
  const prompt = 提问中 && pending !== null && 答 !== null ? promptView(pending, 答, 内容宽, 正文上限, 主题) : []
  const inputRows = inputView(win, editor, 面板开 || 提问中, 内容宽, 主题)
  const status = statusView({ dialog, prompt: pending, helpOpen, help, 素材: 状态素材(), 宽: 内容宽 })

  // 根布局（刀18 的栅格 + 刀23 的钉底）搬在 `frame.ts`（刀85：本文件顶着 800 行红线）：
  // 这一块只按次序把五段摞起来，不碰组件里任何 state。它的 doc 注释跟着一起搬了。
  if (内联) {
    /**
     * **内联模式**（刀95）：表头与已定稿历史走 `<Static>`——只写一次、永久留在终端 scrollback，
     * 之后只追加新块；下面那块动态区只画还在变的东西（running 条目 / 流式尾 / 浮层 / 输入 / 状态栏）。
     *
     * 为什么表头也进静态区：全屏模式里它是「每帧重画的抬头」，内联模式里没有这个位置——
     * 每帧重画一次就多一份进 scrollback。改名/换模型之后旧抬头会留在历史里，**当前值由状态栏负责说**
     * （表头承载的只是「我在哪、用哪个模型」，完整事实在 `/status`）。
     *
     * `key` 绑在 `静态世代` 上：换会话/`/clear` 是整块替换，必须让 `<Static>` 重挂载重新开一段
     * （见 `静态世代` 的定义）。
     */
    const 块s = [
      { 行s: [表头, divider(内容宽)] },
      ...内联静态.块s,
    ]
    const 活动 = dialog !== null || helpOpen
      // 面板/帮助是**临时占屏**的整块（要能翻页、要看得见全部候选）——它们照旧按 `height` 行画；
      // 关掉之后动态区自动塌回内容高度。
      ? bodyView({ dialog, helpOpen, help, model: { ...显示模型, 身份: 落款 }, height, 宽: 预览视图?.左宽 ?? 内容宽, 主题, 关键词: 体搜.关键词, 选中: 选中.选区 })
      : 活动视图(窗口尾部(活动行(model, 主题, 预览视图?.左宽 ?? 内容宽), height), 主题)
    const 主体 = 预览视图 === null ? 活动 : [h(
      Box,
      { key: 'main', flexDirection: 'row' },
      h(Box, { key: 'left', flexDirection: 'column', width: 预览视图.左宽 }, ...活动),
      h(
        Box,
        { key: 'right', flexDirection: 'column', width: 预览视图.预览宽 },
        ...预览视图.行s.map((行, i) => h(
          Text,
          { key: `pv${String(i)}`, color: 行.目标 ? 主题.色.强调 : 主题.色.次要 },
          `│ ${行.text}`,
        )),
      ),
    )]
    return h(
      Fragment,
      null,
      h(静态视图, { key: `静态-${String(静态世代)}`, 块s, 主题, 左边距: PAGE_MARGIN }),
      h(
        Box,
        { flexDirection: 'column', paddingX: PAGE_MARGIN },
        ...主体,
        h(Box, { flexDirection: 'column' }, ...menu),
        ...(面板显示行s).map((line, i) => h(Text, { key: `mp${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, 内容宽))),
        ...(modError === null ? [] : [h(Text, { key: 'mp-err', color: 主题.色.工具失败 }, 裁到宽(`⚠ ${modError}`, 内容宽))]),
        ...(modBand).map((line, i) => h(Text, { key: `mb${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, 内容宽))),
        ...(提示显示).map((line, i) => h(Text, { key: `mt${String(i)}`, color: 主题.色.强调 }, 裁到宽(line, 内容宽))),
        ...(状态显示).map((line, i) => h(Text, { key: `ms${String(i)}`, color: 主题.色.次要 }, 裁到宽(line, 内容宽))),
        h(Box, { flexDirection: 'column' }, ...prompt),
        ...agentLines(model.agents, Date.now(), formatTokens).map((line, i) => h(Text, { key: `ag${String(i)}`, color: 主题.色.次要 }, line)),
        ...(队列行 === null ? [] : [h(Text, { key: 'queue', color: 主题.色.次要 }, 队列行)]),
        h(Text, { key: 'div', color: 主题.色.次要 }, divider(内容宽)),
        h(Box, { key: 'input', flexDirection: 'column' }, ...inputRows),
        h(Text, { key: 'status', color: busy ? 主题.色.忙碌 : 主题.色.次要 }, status),
      ),
    )
  }
  return frameView({
    表头, body, menu, prompt, inputRows, status, 队列行, 代理活动: model.agents, busy, 内容宽, 主题, 预览: 预览视图, modBand,
    modPane: modError === null ? 面板显示行s : [...面板显示行s, `⚠ ${modError}`],
    modStatus: 状态显示,
    modToast: 提示显示,
  })
}

/** 面板高度封顶：面板 + 状态带合计仍要守住消息区（TUI pane 第一刀只读显示）。 */
const MOD_PANE_MAX_ROWS = 6

/** 没装 mod 时的订阅器（什么都不发生）与空快照（**同一个引用**：否则每帧都被当成「变了」）。 */
const 常量订阅 = (): (() => void) => () => {}
const 空快照 = (): readonly string[] => []
const 空面板快照 = (): readonly { id: string; tree: ModTreeNode }[] => []
/** `modPrompt` 的缺省快照要**同一引用**（`useSyncExternalStore` 的契约，别每次返回新数组）。 */
const 空prompt列表: readonly [] = []
const 空prompt快照 = (): readonly [] => 空prompt列表
