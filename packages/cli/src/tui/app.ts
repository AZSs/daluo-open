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
import { createElement as h, useEffect, useRef, useState } from 'react'
import { Box, Text, useInput, usePaste, useStdout } from 'ink'
import {
  applyReasoningDelta, applyStreamDelta, bodyLines, clearMessages, emptyTui, finishAssistant, historyNext, historyPrev,
  pushSystem, pushToolCall, resolveTool, scrollByLines, submitUser, toggleFolds,
  type TuiEntry, type TuiModel,
} from './screen.ts'
import {
  backspace, clearEditor, deleteForward, deleteToLineEnd, deleteToLineStart, deleteWordBefore, editorAt,
  editorCursorOffset, editorEmpty, editorFromText, editorText, editorWindow, emptyEditor, expandPastes,
  insertNewline, insertPaste, insertText, moveDown, moveLeft, moveLineEnd, moveLineStart, moveRight, moveUp,
  redo, undo, type EditorState,
} from './editor.ts'
import { filterCommands, helpLines, isKnownCommand, parseCommand } from './commands.ts'
import { panelWindow } from './panel.ts'
import { matchHistory, searchIndex, searchPreview, type SearchState } from './history-search.ts'
import { applyMention, mentionAt, rankPaths } from './files.ts'
import { openDialog, type DialogItem, type DialogState } from './dialog.ts'
import { panelActions, type SwitchPayload, type SwitchResult, type SwitchTarget, type ThemeSwitchResult } from './panels.ts'
import { 是Shell输入, shellActions } from './shell-mode.ts'
import { useDraftTools } from './draft.ts'
import type { CompactResult } from './compact.ts'
import type { Theme } from './theme.ts'
/** 补全列表的一项的类型搬在 `overlay-keys.ts`（那里还要按它采纳，见 `MenuItem`）。 */
import { overlayKeys, type MenuItem } from './overlay-keys.ts'
import { emptyVim, 回到插入, vimKey, vimToggle, type VimState } from './vim.ts'
import { bodyView, inputView, menuView, statusView } from './chrome.ts'
import { statusItems, switchNotice } from './sessions.ts'
import type { UsageFacts } from './usage-panel.ts'
import type { ModelChoices } from './models.ts'
import { bodyHeight, contentWidth, divider, headerLine, PAGE_MARGIN } from './layout.ts'
import type { FileIndex } from './file-index.ts'
import type { GitFacts, ModelDelta } from '@daluo/core'

/** 工具事件（结构透传 core 的 onToolCall/onToolResult——spec/tui.md 刀3）。
 *  `preview`（刀13）= 结果正文预览（core 已按 `PREVIEW_CHARS` 裁成「头+省略标记+尾」）；
 *  **必填**：core 一定给（哪怕空串），壳这边缺了就画不出卡片正文——缺了会当场是类型错。 */
export interface ToolCallEvent { toolCallId: string; toolName: string; summary: string }
export interface ToolResultEvent extends ToolCallEvent { ok: boolean; preview: string }

/**
 * 状态栏固定元信息（装配时已知——spec/tui.md 刀4 / 刀14）。
 * `contextWindow` 是配置声明的**上下文窗口**（`compact.contextWindowTokens`）——壳不猜模型能装多少。
 */
export interface TuiMeta {
  model: string
  plan: string
  contextWindow: number
  /**
   * 压缩保留窗口（刀25 `/context`）：与自动压缩**同一份**数字（`s.compact`，装配方给）——
   * 壳不另写一份常量，否则「屏上说保留 40 条、实际按 20 条压」这种错永远查不出来。
   */
  compactKeep: { messages: number; tokens: number }
}
/**
 * 会话元信息（`/status` 用——刀9）：由装配方提供，壳不自己推算。
 * `logFile` 是**事件日志**落点，用户想知道「这次会话存在哪」时的唯一答案。
 */
export interface TuiSessionInfo {
  sessionId: string
  logFile: string
  cwd: string
  /**
   * 家目录（刀18，表头把长路径写成 `~/…` 用；`undefined` = 不缩写）。
   * 它**不是**会话事实（不落日志、不进 `/status`），只是渲染表头的一件环境素材。
   */
  home?: string
  /**
   * 会话标题（刀17 `/rename`）：空串 = 还没起过名字。**不显示「未命名」这种兜底字**——
   * 没名字就是没名字（与状态栏「没量到就不显示」同口径），起了名字才多一行。
   */
  title: string
}
/** 一轮结果：回复 + token 账（累计进状态栏）+ 花费（刀14，没配定价就没有）。 */
export interface RunResult {
  reply: string
  usage?: { promptTokens: number; completionTokens: number }
  cost?: { total: number; currency: string }
}

/**
 * `/model` 的候选由装配方合并后给进来（刀16）：合并规则（当前恒在 / 次序 / 探不到不是错误）
 * 在 `tui/models.ts`——那里有判据，壳只负责画那张表。
 */
export interface TuiAppProps {
  meta: TuiMeta
  info: TuiSessionInfo
  /**
   * Ctrl+C（`exitOnCtrlC: false` 后归壳自己管）：语义由 `InterruptController` 定
   * ——回合中中断当前 turn、空闲时退出（spec/agent-complete.md G1「一次中断、两次退出」）。
   */
  onInterrupt: () => void
  /** 收尾退出（`/exit`；与空闲 Ctrl+C 同路——都由调用方的 dispose 负责收尾）。 */
  onExit: () => void
  /**
   * 工作区文件索引（刀10 `@` 提及）：**第一次敲 `@` 才调**（懒加载，TUI 启动不为大仓库多等一拍），
   * 由装配方给（`tui/file-index.ts`：`git ls-files` 优先、非 git 回落遍历）。返回的 promise 会被缓存。
   */
  loadFiles: () => Promise<FileIndex>
  /**
   * git 事实（刀14 状态栏的分支段）：复用 core 的 `git/facts.ts`（唯一来源）。
   * 面板在**挂载时**与**每轮跑完**各调一次——后者不是多余：agent 自己会 `git checkout`/建 worktree，
   * 分支显示一挂载就冻住的话，跑完一小时回头看的是**别的分支名**。
   */
  git: () => Promise<GitFacts>
  /**
   * 列可选模型（刀16 `/model` 面板的候选）：**合并规则在装配方**（当前 + 设置里声明的 + 探到的），
   * 壳只负责画。探不到不是错误（spec/session-model.md 决策 2）——失败时把原因放进 `note` 如实显示，
   * 而不是给一张空表让用户猜。
   */
  loadModels: () => Promise<ModelChoices>
  /**
   * 切本会话的模型（刀16）：写一条 `session/model-changed`，之后的请求都用新模型
   * （spec/session-model.md 决策 1 + 决策 4）。**失败如实回报**——壳把原因打进消息区，不静默。
   */
  switchModel: (model: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /**
   * 给本会话起名（刀17 `/rename`）：写一条 `session/renamed`，
   * `daluo ls` / `/resume` 的候选里就按这个名字显示。**失败如实回报**（进消息区，不静默）。
   */
  renameSession: (title: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /**
   * 列历史会话（刀17b `/resume` 面板的候选）：**IO 在装配方**（列目录 + fold 摘要），壳只画那张表。
   * 同 `/model`：面板先开（带一句「正在列会话…」），候选回来再填。
   */
  loadSessions: () => Promise<{ items: DialogItem[]; note: string }>
  /**
   * 列可回退的锚点（刀17d `/rewind` 面板的候选）：**IO 在装配方**——core 的 `planRevertAnchors`
   * 逐条算「这个 seq 能不能当锚点、真回退时文件侧会怎样」（它**永不抛**：不可回也是一种结果，
   * 不能回的那些也得如实摆出来），「那一刻说了什么」另读事件本体。壳只画那张表。
   */
  loadAnchors: () => Promise<{ items: DialogItem[]; note: string }>
  /**
   * 压一次本会话历史（刀17e `/compact`）：**IO 与判断都在装配方**（core 的 reclaim 闸决定压不压），
   * 壳只把回执那几行打进消息区、并在**真的压了**之后作废那份过期的读数。
   * 降级提示走传进来的 `warn`（壳把它接到消息区——缺省 `console.warn` 会把面板写花）。
   * 名字不叫 `compactSession`：那个名字被结构门当「压缩引擎的调用面」数（见 `panels.ts` 同名处）。
   */
  runCompact: (warn: (message: string) => void) => Promise<CompactResult>
  /**
   * 起手那套主题（刀19）：**装配方判定**（设置里钉的档 + `system` 档探终端底色），壳只管渲染。
   * 它是一份**具体主题**而不是偏好——壳不需要知道「为什么是深色」，那是回执要说的事。
   */
  theme: Theme
  /** 列主题三档（`/theme` 面板的候选）：当前是哪一档由装配方标（它才知道设置里钉的是什么）。 */
  loadTheme: () => Promise<{ items: DialogItem[]; note: string }>
  /** 换主题（刀19）：写设置 + 立即生效；写不进去就**不换**并如实报错（见 `panels.ts` 同名处）。 */
  switchTheme: (选择: string) => Promise<ThemeSwitchResult>
  /**
   * 读本会话的账（刀25 `/cost` `/context`）：装配方读会话日志派生（`usageForLog`：累计 + 按模型费用 +
   * 当前压力），壳只负责把它摆成行。**一次读、两个面板共用**——它们看的是同一份日志。
   */
  loadUsage: () => Promise<UsageFacts>
  /**
   * 起手那一档 vim 模式（刀24）：**装配方读设置**（`ui.vim`）——壳不需要知道设置文件在哪，
   * 只需要知道「这一刻它是开着还是关着」。
   */
  initialVim: boolean
  /**
   * 把 vim 模式这一档写进设置（刀24 `/vim`）。**只写设置**，切屏由壳自己做——但两条纪律同 `/theme`：
   * 先写成功再切屏（写不进去就不换），失败要把**原因**返回给壳去说（壳不编）。
   */
  switchVim: (开: boolean) => Promise<{ ok: true; path: string } | { ok: false; error: string }>
  /**
   * 换会话（刀17b `/new` 与 `/resume` 采纳）：装配方换掉会话身份（id / 日志 / 标题 / 记忆注入账）
   * 并把要上屏的历史回放出来；壳把 `entries` 铺进消息区、把 `info` 换进自己那份镜像。
   *
   * **失败如实回报**（进消息区）：换会话失败时**旧的会话必须还在**——所以装配方是「先备好新的、
   * 再换」，不在中途把旧的拆掉。
   */
  switchSession: (target: SwitchTarget) => Promise<SwitchResult<TuiSessionInfo>>
  /**
   * 跑一轮（流式增量经 `onDelta`——正文与思维链同一条通道，`kind` 在载荷里，刀15；
   * 工具 call/result 结构化落行——spec/agent-complete.md G2 / tui.md 刀3）。
   */
  run: (
    prompt: string,
    onDelta: (d: ModelDelta) => void,
    onToolCall: (e: ToolCallEvent) => void,
    onToolResult: (e: ToolResultEvent) => void,
  ) => Promise<RunResult>
  /** `!` 本机命令（刀21）：走 core 的同一条 dispatch，但**不落事件**（口径与理由见 `tui/shell-mode.ts`）。 */
  runShell: (
    命令: string, onToolCall: (e: ToolCallEvent) => void, onToolResult: (e: ToolResultEvent) => void,
  ) => Promise<{ ok: boolean; 耗时毫秒: number }>
}

export function createTuiApp(props: TuiAppProps): ReturnType<typeof h> {
  return h(TuiApp, props)
}

/** 补全列表最多显示几行（超出只显示前 N 条——列表是提示不是内容，不该挤掉消息区）。 */
const MAX_MENU_ROWS = 6

/** 流式节流窗口（ms）：LLM delta 高频到达，按 ~30fps 合并 flush，避免每 delta 一次全屏重绘（借 dsh-TUI 帧节流）。 */
const STREAM_FLUSH_MS = 33

function TuiApp(props: TuiAppProps): ReturnType<typeof h> {
  const [model, setModel] = useState<TuiModel>(() => emptyTui())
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
  const [cost, setCost] = useState<{ total: number; currency: string } | undefined>(undefined)
  const [git, setGit] = useState<GitFacts | null>(null) // 分支段素材（刀14）；非仓库 ⇒ isRepo:false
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
  const [模型, set模型] = useState(props.meta.model)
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
  const pendingRef = useRef({ text: '', reasoning: '' }) // 未 flush 的流式 delta 累积（正文与思维链分开，节流同一拍）
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const busy = model.busy
  const { stdout } = useStdout()
  const termRows = stdout?.rows ?? 24
  const termCols = stdout?.columns
  /** 内容区宽（终端列数 - 左右页边距，刀18）：状态栏裁剪、表头硬裁、面板开窗共用这一个数。 */
  const 内容宽 = contentWidth(termCols)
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
   * 刷新 git 事实（刀14 的分支段）。拿不到就**不显示**（分支是读数不是功能）——
   * `readGitFacts` 本就把「不是仓库」当正常情形（`isRepo:false`），真出错也只是没这段。
   */
  const 刷新分支 = async (): Promise<void> => {
    try { setGit(await props.git()) } catch { setGit(null) }
  }
  // 挂载时取一次（不阻塞首帧：这是异步的，且状态栏本来就有 rest 撑住宽度）
  // eslint 风格的空依赖：只跑一次即可——之后由每轮收尾时再刷新（见 `submit`）。
  useEffect(() => { void 刷新分支() }, [])

  const 输入原文 = editorText(editor)
  // 光标处的 `@` 提及（刀10）：定位在**整段文本**的坐标系里，故用扁平偏移。
  // 搜索态下整段关掉提及：此刻输入区显示的是**预览**（历史里的一条），拿它去索引文件毫无意义。
  const mention = search !== null || menuDismissedFor === 输入原文 ? null : mentionAt(输入原文, editorCursorOffset(editor))

  /** 补全候选：命令源优先（`/` 开头），否则文件提及源。两源都无 ⇒ 列表不弹。 */
  const 候选 = ((): { items: MenuItem[]; more: number } => {
    if (busy || search !== null || dialog !== null || menuDismissedFor === 输入原文) return { items: [], more: 0 }
    const cmds = filterCommands(输入原文)
    if (cmds.length > 0) {
      const all = cmds.map((c) => ({
        kind: 'command' as const,
        label: `/${c.name}${c.args ? ` ${c.args}` : ''}`,
        describe: c.describe,
        value: `/${c.name}${c.args ? ' ' : ''}`,
      }))
      return { items: all.slice(0, MAX_MENU_ROWS), more: all.length - Math.min(all.length, MAX_MENU_ROWS) }
    }
    if (mention && fileIdx) {
      // 多要一条：拿它判断「还有更多」（`rankPaths` 只给截断后的，不给总数）。
      const ranked = rankPaths(fileIdx.files, mention.query, MAX_MENU_ROWS + 1)
      const items = ranked.slice(0, MAX_MENU_ROWS).map((p) => ({ kind: 'file' as const, label: `@${p}`, describe: '', value: p }))
      return { items, more: ranked.length - items.length }
    }
    return { items: [], more: 0 }
  })()
  const items = 候选.items
  /** 提及已触发但索引还在取（第一次敲 `@`）：列表里给一行「正在索引」而不是什么都不弹。 */
  const 索引中 = mention !== null && fileIdx === null && menuDismissedFor !== 输入原文 && !busy
  const menuCur = Math.max(0, Math.min(menuIdx, items.length - 1))
  const menuOpen = items.length > 0
  const hasMore = 候选.more > 0

  // 搜索提示行（刀12）：画在补全列表那一行的位置（输入区上方、离手最近；搜索态下列表本来就关着）。
  // 计数读**夹过的**游标：状态里的 `idx` 只是意向，命中集可能刚变短。
  const 搜索匹配 = search === null ? [] : matchHistory(historyRef.current, search.query)
  const 搜索行 = search === null
    ? null
    : `“${search.query}” · ${
        搜索匹配.length === 0 ? (search.query.trim() === '' ? '输入关键字' : '无匹配') : `第 ${searchIndex(search, 搜索匹配.length) + 1}/${搜索匹配.length} 条`
      } · ↑ 更早 · ↓ 更近 · Enter 采纳 · Esc 取消`

  const win = editorWindow(editor)
  // 模态层开着时输入区与补全列表**都不画**（模态就是「别的都不能动」）——于是它们占的行
  // 全部让给面板（`height` 跟着变大，长候选列表才装得下）。
  const 面板开 = dialog !== null
  const editorRows = 面板开 ? 0 : win.rows.length
  const menuRows = 面板开 ? 0 : menuOpen ? items.length + (hasMore ? 1 : 0) : (索引中 || 搜索行 !== null ? 1 : 0)
  // 消息区行数（刀18 的分区 + 刀23 的钉底）：算式在 `layout.ts`（`CHROME_ROWS` + `bodyHeight`），
  // 这里只把「输入区 + 补全列表」实际占的行数交进去。
  const height = bodyHeight(termRows, editorRows + menuRows)

  // 帮助面板（刀11）：**占用消息区**（同一块 body 区域），所以上面的 `height` 不用改。
  // 内容来自 `commands.ts` 的 `helpLines()`；开窗在这里算（`top` 每次都被夹过，状态不会漂）。
  const helpOpen = helpTop !== null
  const help = panelWindow(helpLines(), helpTop ?? 0, height)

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

  /** 把累积的流式 delta 一次性并入模型（节流 flush；发消息/收尾前也会显式调用，保证不丢）。 */
  const flushStream = (): void => {
    if (timerRef.current !== null) { clearTimeout(timerRef.current); timerRef.current = null }
    const { text, reasoning } = pendingRef.current
    if (!text && !reasoning) return
    pendingRef.current = { text: '', reasoning: '' }
    // 思维链先于正文并入（同一拍里两者都有时也保持「先想后答」的次序）
    setModel((m) => applyStreamDelta(applyReasoningDelta(m, reasoning), text))
  }
  /** 流式增量入口（刀15：正文与思维链**同一条通道**，kind 在载荷里——core 就是这么发的，壳别分两支）。 */
  const onDelta = (d: ModelDelta): void => {
    if (d.kind === 'reasoning') pendingRef.current.reasoning += d.text
    else pendingRef.current.text += d.text
    if (timerRef.current === null) timerRef.current = setTimeout(flushStream, STREAM_FLUSH_MS)
  }
  useEffect(() => () => { if (timerRef.current !== null) clearTimeout(timerRef.current) }, [])

  // 终端级粘贴（ink 7 的专用通道）：bracketed paste 走这里，与按键分流——
  // 于是粘贴里的 `\r`/`\n` 永不会被当成 Enter（刀8 不变量1）。
  // 不支持 bracketed paste 的终端不触发此通道，那段文本仍会以「一次多字符 input」落到 useInput 兜底。
  usePaste((text) => {
    if (busy || dialog !== null) return // 运行中不收输入（与 handleKey 的插入闸门一致）；模态层挡住输入区时同理
    // 搜索态下输入区躺的是**预览**（历史里的一条）：粘贴先落回草稿再插——粘贴是用户的文本，
    // 不能悄悄接在一条历史记录后面（那样「搜到的东西 + 粘的东西」会一起被发出去）。
    setEditor((e) => insertPaste(search === null ? e : search.draft, text))
    setSearch(null)
  })

  /** `/status` 面板的条目（刀16；刀17b 起读**壳那份会话镜像**——换会话后这几行跟着变）。 */
  const 会话状态条目 = (): DialogItem[] => statusItems({ 模型, 计划档: props.meta.plan, tokens, 会话 })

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
    set模型(r.model)
    setModel({ ...emptyTui(), entries: [...r.entries, { role: 'system', text: switchNotice(kind, r.info, r.省略, r.tornTail, r.extra ?? []) }] })
    setTokens({ prompt: 0, completion: 0 })
    setLastPrompt(undefined)
    setLastMs(undefined)
    setCost(undefined)
    setInterrupted(false)
  }

  // 面板那几条命令（`/model` `/status` `/rename` `/new` `/resume` `/fork` `/rewind` `/compact`）的接线
  // 搬在 `panels.ts`：它们是「异步 IO + 面板状态 + 消息区回执」的三方接线，与键位/渲染无关。这里只喂依赖——
  // 镜像的**取值**给函数（闭包常量会过期），**写入**给 setter，落地换会话仍由上面那一个函数做。
  const 面板 = panelActions({
    setPanel: setDialog,
    pour: (text) => setModel((m) => pushSystem(m, text)),
    currentModel: () => 模型,
    currentLogFile: () => 会话.logFile,
    setCurrentModel: set模型,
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
    loadUsage: props.loadUsage,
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
  const 草稿 = useDraftTools({ 当前: () => editor, 落编辑: setEditor, 落回执: (t) => setModel((m) => pushSystem(m, t)), 忙: () => busy }) // 刀22（`draft.ts`：暂存槽 + 终端交接）

  /**
   * 执行一条命令（刀9）：**只分派已登记的命令**（`commands.ts` 表里没有的都算未知）。
   * `claudecode` 同约定：`/` 开头即命令，未知则报错而**不**交给模型——
   * 否则「打字打错一条命令」会静默变成一次真实的 LLM 回合（既花钱又答非所问）。
   */
  const runCommand = (cmd: { name: string; args: string }): void => {
    if (!isKnownCommand(cmd.name)) {
      setModel((m) => pushSystem(m, `没有 /${cmd.name} 这条命令——用 /help 看全部`))
      return
    }
    switch (cmd.name) {
      case 'help': setModel((m) => pushSystem(m, helpLines().join('\n'))); return
      case 'clear': setModel((m) => clearMessages(m)); return
      // `/status` 与 `/model` 都**开面板**（刀16），不往消息区打字：面板是临时读数（关掉不留痕），
      // 消息区留给对话——而 `/help` 留在消息区是有意的（那是要往回翻的长文，与 ? 面板分工见上）。
      case 'status': setDialog(openDialog('info', '会话状态', 会话状态条目())); return
      case 'model': 面板.openModelPanel(); return
      case 'resume': 面板.openSessionPanel(); return
      case 'new': 面板.newSession(); return
      case 'fork': 面板.fork(cmd.args); return
      case 'rewind': 面板.rewind(cmd.args); return
      case 'compact': 面板.compact(); return
      case 'rename': 面板.rename(cmd.args); return
      case 'theme': 面板.theme(cmd.args); return
      case 'vim': 切键位(cmd.args); return
      // 刀25：两条读数面板。素材里「窗口 / 保留窗口 / 上一轮实测」是壳当下的读数（换过会话就是新会话的）。
      case 'cost':
      case 'context': {
        面板.openUsagePanel(cmd.name, {
          窗口: props.meta.contextWindow,
          保留: props.meta.compactKeep,
          ...(lastPrompt !== undefined ? { 上一轮: lastPrompt } : {}),
        })
        return
      }
      case 'exit': props.onExit(); return
      default:
        // 表里登记了、这里没分派 = 改了命令表忘了改分派。**出声**而不是静默——
        // 静默在这里会表现成「按了没反应」，最难查。
        setModel((m) => pushSystem(m, `/${cmd.name} 还没接线（命令表与分派不同步）`))
        return
    }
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

  const submit = (): void => {
    const text = expandPastes(editor).trim() // 折叠的粘贴块在此展开回原文
    if (!text || busy) return
    setEditor(emptyEditor())
    // 提交完回**插入态**：普通态下草稿被清空后接着敲字会是「命令」，屏上什么都没发生——
    // 那正是最难查的一种「坏了」（同 `vim.ts` 文件头里「交回 `/` 时也切插入态」的理由）。
    if (vimOn) setVim(回到插入)
    setHistIdx(-1)
    setMenuIdx(0)
    setInterrupted(false) // 新回合清掉上一回合的中断标记
    historyRef.current.push(text) // 入历史（刀5）
    const cmd = parseCommand(text)
    if (cmd) { runCommand(cmd); return } // 命令走壳：不进模型、不占 busy（刀9）
    if (是Shell输入(text)) { shell.提交(text); return } // `!` 本机命令（刀21）
    setModel((m) => submitUser(m, text))
    const 起 = Date.now() // 耗时（刀14）：从提交算到收尾（含工具与重试，那是「用户等了多久」）
    props.run(
      text,
      onDelta, // 流式增量（节流，见上）
      // **工具事件前先把待落的增量 flush 掉**：节流窗口里的那半句（模型先说的话）若不先落地，
      // 它会晚于工具条目进模型 ⇒ 排到工具卡**后面**，并与下一轮的正文并进同一条草稿、
      // 在屏上粘成一行（刀18 实帧量到：`先看一下缓存 key 是怎么算的## 排查结论`）。
      // 次序是「先说的话 → 工具卡 → 后说的话」，flush 就是把这个次序钉住。
      (e) => { flushStream(); setModel((m) => pushToolCall(m, e)) }, // 工具开始（刀3）
      (e) => { flushStream(); setModel((m) => resolveTool(m, e.toolCallId, e.ok, e.preview)) }, // 工具结果（刀3 / 正文预览刀13）
    ).then(
      (res) => {
        flushStream() // 收尾前把残余 delta 并入（不丢）
        setModel((m) => finishAssistant(m, res.reply))
        setLastMs(Date.now() - 起)
        const u = res.usage
        if (u) {
          setTokens((t) => ({ prompt: t.prompt + u.promptTokens, completion: t.completion + u.completionTokens }))
          setLastPrompt(u.promptTokens) // 上下文水位 = **这一轮**发出去多少（不是累计）
        }
        if (res.cost) setCost(res.cost)
        void 刷新分支() // 这一轮里 agent 可能自己换了分支 / 建了 worktree（见 props.git 的注释）
      },
      (err: unknown) => {
        flushStream()
        setLastMs(Date.now() - 起) // 失败也是「用户等了这么久」，照样如实记
        setModel((m) =>
          finishAssistant(m, `（运行失败）${err instanceof Error ? err.message : String(err)}`),
        )
      },
    )
  }

  /**
   * 搜索态的每次变化都走这里：**同时**落状态与「敷到输入区的预览」。
   * 预览是直接写进 `editor`（而不是渲染时另算一份）——于是输入区（光标、多行、绕行开窗）
   * 一行都不用改，而且「看到的就是 Enter 会得到的」。
   * 无命中 / 查询为空时写回**草稿状态本身**（不是草稿文本——折叠的粘贴块会丢，见 `history-search.ts`）。
   */
  const 落搜索 = (next: SearchState): void => {
    setSearch(next)
    const 命中 = searchPreview(next, historyRef.current)
    setEditor(命中 === undefined ? next.draft : editorFromText(命中))
  }

  /**
   * 关搜索。`恢复` = 把草稿还回去（取消）；不恢复 = 留住当前预览（采纳，输入区已经就是它了）。
   * 顺手把线性历史的游标归位（刀5 的 `histIdx`）：采纳之后这个草稿算「新的输入」，
   * 而线性历史与搜索命中集**不是同一个列表**（后者去重过），游标不能跨着复用。
   */
  const 关搜索 = (恢复: boolean): void => {
    if (恢复 && search !== null) setEditor(search.draft)
    setSearch(null)
    setHistIdx(-1)
  }

  useInput((input, key) => {
    // kitty 协议终端对同一按键会发 press + release 两个事件——只认 press，避免重复插入。
    if (key.eventType === 'release') return
    const half = Math.max(1, Math.floor(height / 2))
    const scroll = (delta: number): void =>
      setModel((m) => scrollByLines(m, delta, bodyLines(m, 主题).length, height))

    // ⓪～⑤ 浮层的键先归浮层（模态层 / 帮助面板 / 历史搜索 / 补全列表）：优先级与逐段理由在
    // `overlay-keys.ts`；返回 `true` = 这一键已被浮层处置，返回 `false` = 与浮层无关，照常往下走。
    // 编号沿用拆分前的那一套（这里是 ⓪′/⓪/①/②/⑤），所以下面从 **③** 接着数、**没有 ⑤**。
    // 这里只交**当下**这一版的读数与写入点（闭包常量会过期，所以历史给的是 getter）。
    if (overlayKeys(input, key, {
      height,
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

    // ③ 消息区滚动（刀1）：PgUp/PgDn 整页。Ctrl+U/D 的双义见文件头（空输入才兜底半页）。
    // （浮层那四段里也有 `PgUp`/`PgDn`——它们只在自己占着屏时接，接不到才轮到这里。）
    if (key.pageUp) return scroll(height)
    if (key.pageDown) return scroll(-height)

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
    if (key.ctrl && input === 'o') { setModel(toggleFolds); return }
    if (input === '?' && editorEmpty(editor)) { setHelpTop(0); return }

    // ⑦ 输入区编辑（刀8）。
    if (key.escape) { setEditor((e) => clearEditor(e)); setHistIdx(-1); return }
    if (key.return) {
      if (key.shift || key.meta) { setEditor(insertNewline); return } // Shift/Alt+Enter = 换行
      submit()
      return
    }
    // Ctrl+J 换行：Node 把 `\n` 命名为 `enter`（而非 `return`）且 `ctrl=false`，
    // 所以这里只能认序列本身——ink 在非 ctrl 时 `input = keypress.sequence`，即 `'\n'`。
    if (input === '\n') { setEditor(insertNewline); return }
    if (key.backspace) { setEditor(backspace); return }
    if (key.delete) { setEditor(deleteForward); return }
    if (key.leftArrow) { setEditor(moveLeft); return }
    if (key.rightArrow) { setEditor(moveRight); return }
    if (key.ctrl && input === 'a') { setEditor(moveLineStart); return }
    if (key.ctrl && input === 'e') { setEditor(moveLineEnd); return }
    if (key.ctrl && input === 'k') { setEditor(deleteToLineEnd); return }
    if (key.ctrl && input === 'w') { setEditor(deleteWordBefore); return }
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
    // Ctrl+- 想当撤销：实测 Node 对它 `name=undefined`、`ctrl=false`（只有 0x1f 序列），
    // 所以 ink 给出的 `input` 就是 `'\x1f'` 本身，只能按序列认。
    if (key.ctrl && (input === 'z' || input === '\x1f')) { setEditor(undo); return }
    if (key.ctrl && input === 'y') { setEditor(redo); return }
    // ⑧ 草稿的两件工具（刀22 `Ctrl+S` 暂存对调 / `Ctrl+G` 外部编辑器）：整条链在 `draft.ts`，这里只转交按键
    if (草稿.按键(input, key)) return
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
  const body = bodyView({ dialog, helpOpen, help, model, height, 宽: 内容宽, 主题 })
  const menu = menuView({ 让位: 面板开, 候选中: menuOpen, items, cur: menuCur, hasMore, 索引中, 搜索行 }, 主题)
  const inputRows = inputView(win, editor, 面板开, 主题)
  const status = statusView({
    dialog,
    helpOpen,
    help,
    素材: {
      model: 模型,
      // vim 档（刀24）只放**当前模式**：状态栏只要那几个字，两态状态机里其余东西（寄存器、`.` 的记录）
      // 不是给人看的状态。关着就不给这一段（`status-bar.ts` 那边是「`undefined` ⇒ 整段不出现」）。
      ...(vimOn ? { vim: vim.mode } : {}),
      plan: props.meta.plan,
      busy,
      interrupted,
      // 水位的分母是**配置声明的窗口**（装配方给），分子是上一轮的 promptTokens（上面那个 state）
      ...(lastPrompt !== undefined ? { context: { used: lastPrompt, window: props.meta.contextWindow } } : {}),
      tokens,
      ...(lastMs !== undefined ? { lastMs } : {}),
      ...(git !== null && git.isRepo && git.branch !== undefined
        ? { branch: { name: git.branch, changed: git.changed.length, detached: git.detached === true } }
        : {}),
      ...(cost !== undefined ? { cost } : {}),
    },
    宽: 内容宽,
  })

  /**
   * 根布局（刀18 的栅格 + 刀23 的**钉底**）：左右页边距 + 三段分区（表头 / 消息区 / 输入区），
   * 段间通栏分隔线，输入区与状态栏**恒在屏幕最后两行**。
   *
   * 为什么整页 `paddingX` 而不是给每块加前缀空格：ink 的折行按**盒**的内容宽算——盒有边距，
   * 超宽行的续行就落在版心左沿；靠前缀空格凑出来的边距，折行时续行会顶回第 0 列。
   *
   * **钉底落在「消息区恒占 `height` 行」上**（不做在这里、在 `chrome.ts` 的 `bodyRows`）：ink 的
   * `calculateLayout` 只给根节点 `setWidth(终端列数)`、从不设高度 ⇒ 根盒与 `flexGrow` 都没有可分配
   * 的空间，三块的落点只能由**内容行数**决定（实帧：空会话时消息区两三行 ⇒ 整块塌在顶部，
   * 输入区离屏幕底还差二十几行）。所以下面这个盒仍是 `flexGrow`（写法与刀18 一致，别改它——见
   * `bodyRows` 里那条「给盒写死 height 会被 ink 的裁剪吃掉第一行」的记录）。
   */
  return h(
    Box,
    { flexDirection: 'column', height: '100%', paddingX: PAGE_MARGIN },
    h(Text, { bold: true }, 表头),
    h(Text, { color: 主题.色.次要 }, divider(内容宽)),
    h(Box, { flexDirection: 'column', flexGrow: 1, overflowY: 'hidden' }, ...body),
    h(Box, { flexDirection: 'column' }, ...menu),
    h(Text, { color: 主题.色.次要 }, ' '),
    h(Text, { color: 主题.色.次要 }, divider(内容宽)),
    h(Box, { flexDirection: 'column' }, ...inputRows),
    h(Text, { color: busy ? 主题.色.忙碌 : 主题.色.次要 }, status),
  )
}
