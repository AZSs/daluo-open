/**
 * `app.ts` 的**契约面**（刀26 从 `app.ts` 搬出来的）：装配方给壳的 props、壳回给装配方的结果、
 * 以及几个壳内部流通的小结构。**只有类型与文档，没有一行运行时代码。**
 *
 * 为什么搬出来（刀26）：`app.ts` 贴着 800 行预算红线（那一条刀之后是 **799/800**），而它里面
 * 有 153 行是「接口长什么样」——与「接线与渲染怎么写」是两件事，谁改谁不用管对方。
 * 这与会话类命令搬去 `panels.ts`、键位分派搬去 `overlay-keys.ts`（刀23）是同一种搬法：
 * **一个文件只留一件事**。
 *
 * 依赖方向：本文件只 import 别的模块的**类型**（对话框条目 / 主题 / 压缩结果 / 用量事实），
 * 不 import `app.ts`——`app.ts` 与 `tui.ts` 都从这里取，是个汇点而不是环路。
 */
import type { DialogItem } from './dialog.ts'
import type { CompactResult } from './compact.ts'
import type { Theme } from './theme.ts'
import type { UsageFacts } from './usage-panel.ts'
import type { 导出结果 } from './export.ts'
import type { 复制请求 } from './copy.ts'
import type { ModelChoice, ModelChoices, ModelTarget } from './models.ts'
import type { FileIndex } from './file-index.ts'
import type { ModPromptRequest, ModTreeNode } from '@daluo/core/internal'
import type { ModelSwitchResult, SwitchResult, SwitchTarget, ThemeSwitchResult } from './panels.ts'
import type { SessionCompactBudget } from '@daluo/core'
import type { PromptBridge, 确认选项 } from './prompt.ts'
import type { ReadRootEntry, RemoveReadRootResult } from '../read-roots.ts'
import type { 编辑区图片 } from './editor.ts'
import type { GitFacts, ModelDelta } from '@daluo/core'
import type { PermissionRule, SessionGrants, 规则自证 } from '@daluo/core/internal'

/** 工具事件（结构透传 core 的 onToolCall/onToolResult——spec/tui.md 刀3）。
 *  `preview`（刀13）= 结果正文预览（core 已按 `PREVIEW_CHARS` 裁成「头+省略标记+尾」）；
 *  **必填**：core 一定给（哪怕空串），壳这边缺了就画不出卡片正文——缺了会当场是类型错。 */
/**
 * 工具事件的**归属**（刀73）：与 core 的 `ToolEventAgent` 同形。`undefined` = 主代理自己；
 * 有值 = 某个子执行体（子代理 / 验证者 / 团队成员）——**同一批 `onToolCall` 里混着三种来源**，
 * 少了它，屏上看起来就是「主代理莫名其妙调了一堆工具」。
 */
export interface ToolEventAgent {
  kind: 'subagent' | 'workflow-node' | 'teammate' | 'verify'
  id: string
  label?: string
}
export interface ToolCallEvent { toolCallId: string; toolName: string; summary: string; agent?: ToolEventAgent }
export interface ToolResultEvent extends ToolCallEvent {
  ok: boolean
  preview: string
  /** 工具自报的结构化载荷（`X-01`）：给工具卡做一行摘要；缺省 ⇒ 与改动前逐字一致。 */
  data?: unknown
}

/**
 * 状态栏固定元信息（装配时已知——spec/tui.md 刀4 / 刀14）。
 * 窗口不单独给了：它就是 `compact.contextWindowTokens`（`P1-29` 第二批起整份预算一起交），
 * 壳不猜模型能装多少，也不另存一份副本。
 */
export interface TuiMeta {
  /** 本会话在用的那个**（带提供方，刀53）**：状态栏/表头显示成 `exampleai/deepseek-flash`。 */
  model: ModelChoice
  plan: string
  /**
   * 压缩预算（刀25 `/context`）：与自动压缩**同一份**数字（`s.compact`，装配方给）——
   * 壳不另写一份常量，否则「屏上说保留 40 条、实际按 20 条压」这种错永远查不出来。
   *
   * **`P1-29` 第二批起给的是**整份**预算**（`SessionCompactBudget`），不再是手挑出来的
   * `{messages, tokens}`：手挑的副本每次加字段都要人跟着改一遍（这正是它漂过两次的地方），
   * 而 `/context` 现在要显示阈值与摘要来源，那两件都得从这里取。
   */
  compact: SessionCompactBudget
  /**
   * CLI 版本号（刀55 首屏落款用）：装配方从 `version.ts` 取（与 `daluo mcp` 的 `serverInfo`
   * 同一个来源），壳不自己读 `package.json`。
   */
  version: string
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
  /**
   * 本轮的 token 账 = **本轮所有请求的累加**（一轮多步工具调用时每一步都把整份上下文重发一遍）。
   * 状态栏的 `↑/↓` 吃它；**上下文水位不能吃它**（看 `contextTokens`）。
   */
  usage?: { promptTokens: number; completionTokens: number }
  /**
   * 此刻上下文占了多少 token（刀50）：**最后一次请求**的实测 `promptTokens`，压缩之后的才算。
   * 状态栏的 `ctx 用它/窗口`、`/status` 的「上一轮」、`/context` 的「上一轮实测」都是这个数。
   */
  contextTokens?: number
  cost?: { total: number; currency: string }
}

/**
 * `/model` 的候选由装配方合并后给进来（刀16）：合并规则（当前恒在 / 次序 / 探不到不是错误）
 * 在 `tui/models.ts`——那里有判据，壳只负责画那张表。
 */
export interface TuiAppProps {
  /**
   * **可斜杠触发的技能名**（`spec/builtin-skills.md` §2）：`/code-review --fix` 改写成提示词进模型，
   * 而不是被当成「没有这条命令」。宿主命令同名时宿主优先（`app.ts` 用 `lookupCommand` 先查）。
   */
  技能命令?: readonly import('./commands.ts').SlashCommand[]
  /**
   * **渲染模式**（spec/tui.md 刀95）：`inline`（缺省）= 普通屏、历史进终端 scrollback、
   * 内容自上而下；`fullscreen` = 刀7 的 alt-screen 全屏（自管滚动/屏内搜索/拖选只在这个模式里成立）。
   *
   * **缺省是 `inline`**：两种模式不只是观感差别——alt screen 一进去就把普通屏内容整体替换掉，
   * 退出才恢复；内联模式不动用户屏幕，代价是历史一旦写出就不能再重画（所以没有屏内搜索）。
   * 开关走 `--fullscreen`（见 `tui.ts`），壳只按这里给的模式选渲染路径。
   */
  mode?: 'inline' | 'fullscreen'
  /**
   * **mod 状态带**（`X-03`，spec/mods.md）：`subscribe` + `getSnapshot` 一对（`useSyncExternalStore` 的形状）。
   * 宿主没装 mod 时整块不给 ⇒ 与改动前逐字一致。
   */
  modBand?: { subscribe: (f: () => void) => () => void; getSnapshot: () => readonly string[] }
  /**
   * **mod 面板**（`X-03`，spec/mods.md）：桌面端已经能画面板；TUI 先只读显示第一块，
   * 焦点/Enter 交互下一刀。快照按 id 排序，**同版本同引用**（`useSyncExternalStore` 要求）。
   */
  modStatus?: { subscribe: (f: () => void) => () => void; getSnapshot: () => readonly string[] }
  modToast?: { subscribe: (f: () => void) => () => void; getSnapshot: () => readonly string[] }
  modPane?: {
    subscribe: (f: () => void) => () => void
    getSnapshot: () => readonly { id: string; tree: ModTreeNode }[]
    /** 触发按钮（`Ctrl+P` 进面板、`Enter` 触发）。TUI 进程内直接调 manager，不走 HTTP。 */
    press?: (id: string, kind: 'press' | 'submit' | 'select', key: string, value?: string) => { readonly 错误?: string } | void | Promise<{ readonly 错误?: string }>
  }
  /**
   * **mod 命令面**（`spec/mods.md` AC-32）：`/mods` 的列表与执行。
   * 没有 mod 面的入口不传——`/mods` 会如实说没有命令面。
   */
  modCommands?: {
    list: () => readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]
    /** 已装载的 mod id（含零命令的 mod）。 */
    ids?: () => readonly string[]
    run: (id: string, name: string, args?: string) => { readonly 错误?: string; readonly 文本?: string } | Promise<{ readonly 错误?: string; readonly 文本?: string }>
  }
  /**
   * **mod 的输入框请求**（`spec/mods.md` AC-33）：`$.prompt.fill/submit` 的一次性请求。
   * 壳按序消费（fill 设 editor；submit 提交当前输入），消费后调 `take(seq)`。
   */
  modPrompt?: {
    subscribe: (f: () => void) => () => void
    getSnapshot: () => readonly ModPromptRequest[]
    take: (seq: number) => void
  }

  meta: TuiMeta
  info: TuiSessionInfo
  /**
   * **起手就要说出口的话**（`spec/settings.md` 作用域缺口段的前置条件②：被忽略的键必须如实告知）。
   *
   * 走消息区的 `role: 'system'` 条目——不是状态栏，不是弹窗：这条信息不是「此刻的状态」，
   * 而是「有个你写的配置没生效」，用户看一次就够了（且刀78 之后系统条目不会把首屏卡片赶走）。
   */
  bootNotices?: readonly string[]
  /**
   * **待用户回答的那一层**（刀58）：权限确认与模型提问共用一条通道。
   *
   * 为什么由装配方持有而不是壳自己造：等待发生在 React 之外（工具在 runner 里 await），
   * 装配方要用**同一个对象**把它接给 core（`askUser` / `askQuestion` / Guardian 的 `review`）。
   * 壳只负责「订阅、画出来、按键、settle」。
   */
  prompt: PromptBridge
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
  /** 换模型（刀53）：成功时带回新的窗口/保留预算——壳据此换掉状态栏那一格的分母。 */
  switchModel: (target: ModelTarget) => Promise<ModelSwitchResult>
  /**
   * 给本会话起名（刀17 `/rename`）：写一条 `session/renamed`，
   * `daluo ls` / `/resume` 的候选里就按这个名字显示。**失败如实回报**（进消息区，不静默）。
   */
  renameSession: (title: string) => Promise<{ ok: true } | { ok: false; error: string }>
  /** 会话身份（`/feedback` 写事件用；与 `currentLogFile` 一起构成「写哪份、写给谁」）。 */
  currentSessionId: () => string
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
   * 危险模式的运行中开关（刀62 `/danger`）：三个都是**取值/拨动**函数，装配方直接接到
   * `setupSession` 的 `setDanger` / `isDanger` 上（进程内状态，不写设置）。
   * 确认走 `confirm`——与权限 ask **同一条通道**，它本来就是「要你拍板」那条。
   */
  confirm: (question: string, 选项?: 确认选项) => Promise<boolean>
  isDanger: () => boolean
  setDanger: (on: boolean) => void
  /**
   * 可读根（刀64 `/allow-dir`）：两个函数都直接接到 `setupSession` 的同名能力上。
   * `readRoots` 列当下的那一份（技能根 + 设置里的 `permission.readRoots` + 本会话加的），
   * `allowReadRoot` 加一个——**只加读**，写工具仍旧只认工作目录。
   */
  readRoots: () => string[]
  /** 可读根 + 来源（刀71 `/allow-dir rm`）：顺序与 `readRoots` 一致，1-based 序号两边对得上。 */
  readRootsWithSource: () => ReadRootEntry[]
  allowReadRoot: (dir: string, opts?: { 保存?: boolean }) => Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }>
  /** 撤掉第 n 个可读根（刀71）：内存立刻生效；来自设置的连盘一起删；env 那份删不掉（回执会说）。 */
  removeReadRoot: (序号: number) => Promise<RemoveReadRootResult>
  /**
   * 权限规则与会话授予（刀69 `/permissions`）：`permissionRules` 是**当下生效**那份的副本，
   * `removePermissionRule` 按序号删一条（内存与设置文件一起删），`sessionGrants` 是刀67 的账本
   * （撤销走 `revoke`）。三者都直接接到 `setupSession` 的同名能力上——壳只排版与换算序号。
   */
  permissionRules: () => PermissionRule[]
  /** 每条规则的**自证结果**（`P1-04`）：与 `permissionRules()` 同序（下标对得上即可逐条附注）。 */
  permissionProofs: () => 规则自证[]
  permissionShadows: () => import('@daluo/core/internal').遮蔽[]
  removePermissionRule: (序号: number) => Promise<{ 移除: PermissionRule; 文件: string }>
  sessionGrants: SessionGrants
  /**
   * 读本会话的账（刀25 `/cost` `/context`）：装配方读会话日志派生（`usageForLog`：累计 + 按模型费用 +
   * 当前压力），壳只负责把它摆成行。**一次读、两个面板共用**——它们看的是同一份日志。
   */
  loadUsage: () => Promise<UsageFacts>
  /**
   * 把本会话转写成 Markdown 落盘（刀26 `/export`）：**IO 全在装配方**（只读重放日志 + 写文件），
   * 壳只把回执行/失败原因打进消息区。路径省略 ⇒ 装配方给缺省落点（`.daluo/exports/`）。
   */
  exportSession: (路径?: string) => Promise<导出结果>
  /**
   * 把内容写进系统剪贴板（刀76 `/copy`）：**IO 全在装配方**（只读重放日志 + 调平台的剪贴板工具），
   * 壳只把「复制了什么」或失败原因打进消息区。
   *
   * 为什么它不是「复制屏上那坨字」：屏上条目是为终端修剪过的影子（工具卡折 5 行、历史只留 200 条、
   * 混着 ANSI），复制要原文——来源与 `/export` 同一份（事件日志）。
   */
  copyToClipboard: (请求: 复制请求) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }>
  /**
   * 采纳一条教训（刀77 `/lessons` 的回车）：按候选**签名**重挖一遍，写进工作区规范文件的生成块。
   * IO 与「写哪个文件」都在装配方（壳不知道工作区根，也不该替谁挑规范文件）。
   */
  采纳教训: (签名: string) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }>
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
    /**
     * 用户随这句附上的图（刀72）：**引用**（路径/mime/字节/宽高），字节已落盘。
     * 缺省不传 = 纯文本那一轮（老调用点一字不改）。
     */
    images?: readonly 编辑区图片[],
    /** 子执行体的实测 usage（2026-11-25）：活动面板的 `↓ N tokens`。 */
    onAgentUsage?: (e: { agent: { kind: 'subagent' | 'workflow-node' | 'teammate' | 'verify'; id: string; label?: string; parentCallId?: string }; promptTokens: number; completionTokens: number }) => void,
  ) => Promise<RunResult>
  /** `!` 本机命令（刀21）：走 core 的同一条 dispatch，但**不落事件**（口径与理由见 `tui/shell-mode.ts`）。 */
  runShell: (
    命令: string, onToolCall: (e: ToolCallEvent) => void, onToolResult: (e: ToolResultEvent) => void,
  ) => Promise<{ ok: boolean; 耗时毫秒: number }>
}

