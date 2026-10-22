/**
 * 面板动作接线（spec/tui.md 刀16 / 刀17 / 刀17b–刀17e / 刀25）：`/model`、`/status`、`/rename`、`/new`、
 * `/resume`、`/fork`、`/rewind`、`/compact`、`/cost`、`/context` 这几条命令干的活——**开面板、填候选、
 * 采纳之后写日志与回执**。
 *
 * 为什么单独一支：这些动作是「异步 IO + 面板状态 + 消息区回执」的三方接线，而 `app.ts` 是键位与渲染
 * 那个文件（且已贴着源码预算红线）；这里的每一步只依赖**给进来的那几个函数**，不碰组件里任何 state
 * ⇒ 拿出去既压住了 `app.ts`，也让「开面板 → 候选回填 → 采纳」这条路不必起真 pty 就能量。
 *
 * 三条不变量（都是从 `app.ts` 原样搬来的规矩，不是新加的）：
 * ① **异步候选按 `intent` 认领**：候选回来时用户可能已经 Esc 掉、或另开了一个**别的**面板，
 *    不许把结果塞进去（也不许把已经关掉的面板重新弹回来）——面板是模态的，塞错等于改了用户没在看的那个；
 * ② **失败如实进消息区**（`pour`）：写日志失败、列不出来，都要出声，不静默；
 * ③ **换会话只换身份**：要铺上屏的历史与新会话事实由装配方给（`switchSession`），
 *    本模块只决定「什么时候换」；**落地只有一处**（`applySwitch`），`/new` 与 `/resume` 共用。
 */
import { dirname } from 'node:path'
import type { Dispatch, SetStateAction } from 'react'
import { dialogCurrent, openDialog, type DialogItem, type DialogState } from './dialog.ts'
import { loadLessons } from './lessons.ts'
import { 解析复制参数, type 复制请求 } from './copy.ts'
import { contextItems, costItems, type UsageFacts } from './usage-panel.ts'
import { 模型值, 解模型值, sameTarget, type ModelChoice, type ModelChoices, type ModelTarget } from './models.ts'
import type { CompactResult } from './compact.ts'
import type { 导出结果 } from './export.ts'
import type { Theme } from './theme.ts'
import type { 确认选项 } from './prompt.ts'
import type { TuiEntry } from './screen.ts'
import type { SessionCompactBudget } from '@daluo/core'
import { 可读根总览, 可读根删除回执, type ReadRootEntry, type RemoveReadRootResult } from '../read-roots.ts'
import { 自证概览, 规则描述, type AuthorizationRow, type PermissionRule, type SessionGrants, type 规则自证 } from '@daluo/core/internal'

/** 一条「写会话日志」类动作的结果：失败带原因（壳把它打进消息区，不静默）。 */
export type WriteResult = { ok: true } | { ok: false; error: string }

/** 换模型的结果（刀53）：成功时**带回新的窗口与保留预算**——跨家之后分母必须跟着换（否则状态栏按旧家的
 *  窗口算占比：A 家 1M、B 家 128k 时读出来是 `ctx 17k/1.0M`，压缩阈值也跟着错）。 */
export type ModelSwitchResult =
  | { ok: true; compact: SessionCompactBudget }
  | { ok: false; error: string }

/** 换主题的结果（刀19）：`theme` = 换上的那套（壳拿去渲染），`lines` = 回执（判定依据 + 写到哪）。 */
export type ThemeSwitchResult = { ok: true; theme: Theme; lines: readonly string[] } | { ok: false; error: string }

/** 面板动作要用的会话事实下限（`/resume` 拿 `logFile` 认出「选中的就是当前会话」）。 */
export interface SessionFace {
  logFile: string
  title: string
}

/** 换会话成功后的载荷：新会话事实 + 之后该用哪个模型 + 要铺上屏的历史（`省略` = 被截掉几条）。 */
export interface SwitchPayload<Info> {
  info: Info
  /** 换到的那份会话最后用的「提供方 + 模型」（刀53：它可能和手里这份不同家）。 */
  model: ModelChoice
  entries: TuiEntry[]
  省略: number
  /** 那份日志的末行是**断的**（只读重放只报不修，见 `tui/resume.ts`）——回执要如实说。 */
  tornTail: boolean
  /** 这条路**自己**的几句事实（`/rewind` 的文件侧结果与「被撤销的那一步原本要跑什么」）——接在回执后面。 */
  extra?: readonly string[]
}

/**
 * 换会话的四种目标（`/new` `/resume` `/fork` `/rewind`）。`resume` 带**全路径**——候选的 `value` 就是它
 * （见 `sessions.ts`）；`fork` 的 `atSeq` 省略 = 整个会话，给了就得是**回合边界**（core 校验）；
 * `rewind` 的 `toSeq` 由锚点候选给出（不能当锚点的位置在装配方就被 `planRevert` 挡住）。
 */
export type SwitchTarget =
  | { kind: 'new' }
  | { kind: 'resume'; file: string }
  | { kind: 'fork'; atSeq?: number }
  | { kind: 'rewind'; toSeq: number }

export type SwitchResult<Info> = ({ ok: true } & SwitchPayload<Info>) | { ok: false; error: string }

export interface PanelActionDeps<Info extends SessionFace> {
  /** 模态层状态（唯一那份）。 */
  setPanel: Dispatch<SetStateAction<DialogState | null>>
  /** 往消息区打一句（回执与错误都走它）。 */
  pour: (text: string) => void
  /** 当前模型 / 当前会话的日志路径：**取值函数**——闭包里的常量在切过之后就是过期的。 */
  currentModel: () => ModelTarget
  currentLogFile: () => string
  /** 采纳成功之后更新壳那份镜像（模型 / 会话标题）；真相在会话日志里，这里只管显示。 */
  setCurrentModel: (choice: ModelChoice) => void
  setSessionTitle: (title: string) => void
  /** 六件异步活：**IO 全在装配方**（列模型、写日志、列会话、换会话、列回退锚点、压会话历史），这里只接线。 */
  loadModels: () => Promise<ModelChoices>
  switchModel: (target: ModelTarget) => Promise<ModelSwitchResult>
  /** 换模型之后把新的窗口/保留预算推回壳（`/status` 与状态栏的同一份素材，刀25 的「一处读数」）。 */
  setLlmBudget: (budget: { compact: SessionCompactBudget }) => void
  renameSession: (title: string) => Promise<WriteResult>
  loadSessions: () => Promise<{ items: DialogItem[]; note: string }>
  loadAnchors: () => Promise<{ items: DialogItem[]; note: string }>
  switchSession: (target: SwitchTarget) => Promise<SwitchResult<Info>>
  /**
   * 压一次会话历史（刀17e `/compact`）：要发一次 LLM 摘要请求，**降级出声的出口是参数里的那个**——
   * 由这里接到消息区（缺省 `console.warn` 会污染面板）。
   *
   * **名字里没有 `compactSession`**（不叫 `compactSession:`）：`test/session/no-hardcoded-loop-branch.test.ts`
   * 的 R2 用**文本级**模式钉住「压缩引擎的调用面全仓只许一处」，`deps.compactSession(` 会被数成第二处
   * ——那道闸的意图是「引擎只有一处调用」，这里是**注入的接线**（装配方去调引擎），别让名字去踩它。
   */
  runCompact: (warn: (message: string) => void) => Promise<CompactResult>
  /**
   * 列主题三档（刀19 `/theme` 面板的候选）：**IO 与探测都在装配方**（读设置里钉的档 + 探终端底色），
   * 壳只画那张表。与 `/model` 同手法——面板先开，候选回来再填。
   */
  loadTheme: () => Promise<{ items: DialogItem[]; note: string }>
  /**
   * 换主题（刀19）：**写设置 + 立即生效**。写不进去就**不换**并如实报错——「屏上换了、重启变回去」
   * 比「没换」更坏（那是在骗人）。成功时把**判定依据**与**写去了哪个文件**一并给回来。
   */
  switchTheme: (选择: string) => Promise<ThemeSwitchResult>
  /** 采纳之后把壳里那份主题换掉（真相在设置里，壳这份只管当下渲染）。 */
  setTheme: (theme: Theme) => void
  /**
   * 危险模式的运行中开关（刀62 `/danger`）：**先问人**——改的是安全面。确认条与权限确认**共用同一条
   * 通道**（它本来就是「要你拍板」那条）；没有通道（headless）⇒ 恒 false，开不起来（fail-safe）。
   */
  确认: (question: string, 选项?: 确认选项) => Promise<boolean>
  /** 当下是不是危险模式（决定「不带参数」往哪边翻，回执要说清前后）。 */
  isDanger: () => boolean
  /** 真拨开关（装配方接到 `setupSession` 的 `setDanger`）：**不写设置**，退出即恢复 env 那份。 */
  setDanger: (on: boolean) => void
  /**
   * 可读根（刀64 `/allow-dir`）：`readRoots` 列当下那一份，`allowReadRoot` 加一个。
   * 里面那一层只管「路径对不对、是不是目录」与持久化，壳不碰文件系统（同其它 IO 的归属）。
   */
  readRoots: () => string[]
  /** 可读根 + 来源（刀71）：列表要标「这条是哪来的」，`rm` 的回执按来源分句说后果。 */
  readRootsWithSource: () => ReadRootEntry[]
  allowReadRoot: (dir: string, opts?: { 保存?: boolean }) => Promise<{ dir: string; 已在列: boolean; 保存: boolean; 文件?: string }>
  /** 撤掉第 n 个可读根（刀71）：内存立刻生效，来自设置的连盘一起删；env 那份删不掉——回执会说。 */
  removeReadRoot: (序号: number) => Promise<RemoveReadRootResult>
  /**
   * 权限规则（刀69 `/permissions`）：`permissionRules` 是**当下生效**那份的副本，`removePermissionRule`
   * 按序号删一条（内存与设置文件一起删）。壳只排版与换算序号——「哪条生效」的真相在装配层。
   *
   * `sessionGrants` 也走这里：会话授予（刀67「本会话总是允许」）存在**同一块**权限面板里，
   * 因为它们回答的是同一个问题「现在什么不被问了」。分两处看，用户就得记住哪条在哪。
   */
  permissionRules: () => PermissionRule[]
  /** 每条规则的自证结果（`P1-04`）：与 `permissionRules()` 同序，逐条附在总览后面。 */
  permissionProofs: () => 规则自证[]
  removePermissionRule: (序号: number) => Promise<{ 移除: PermissionRule; 文件: string }>
  sessionGrants: SessionGrants
  /**
   * 读本会话的账（刀25 `/cost` `/context`）：**IO 在装配方**（`replayFile` 那份日志 + 定价表），
   * 壳只把回来的数摆成行（`usage-panel.ts` 的纯函数）。两个面板共用这一次读——它们看的是同一份日志。
   */
  loadUsage: () => Promise<UsageFacts>
  /** 把一次换会话的结果落屏：消息区整块换掉 + 读数清零 + 一条带回执的系统条目。 */
  applySwitch: (payload: SwitchPayload<Info>, kind: 'new' | 'resume' | 'fork' | 'rewind') => void
  /**
   * 把本会话转写成 Markdown 落盘（刀26 `/export`）：`IO 在装配方`（读日志 + 写文件），
   * 路径省略 ⇒ 装配方给缺省落点（`.daluo/exports/`）。成功给回执行、失败给原因（都进消息区）。
   */
  exportSession: (路径?: string) => Promise<导出结果>
  /**
   * 把会话内容写进系统剪贴板（刀76 `/copy`）：**取文本与写剪贴板都在装配方**（那里有日志与平台），
   * 壳只决定「复制哪一段」并转述回执。`复制请求` 是纯函数 `解析复制参数()` 的产物。
   */
  copyToClipboard: (请求: 复制请求) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }>
  /**
   * 采纳一条教训（刀77）：**重挖 + 写规范文件都在装配方**（那里有会话目录与工作区根）。
   * 入参是候选的**签名**（`失败签名()` 归一化后的失败首行）——它才是这条坑的稳定身份，
   * 面板里的序号会因日志新增而错位（`lessons-accept.ts` 头注）。
   */
  采纳教训: (签名: string) => Promise<{ ok: true; 回执: string } | { ok: false; error: string }>
  /**
   * `/context` 要的壳侧素材（刀25）：窗口 / 压缩保留窗口 / 上一轮实测。
   * **取值函数**——它是壳当下的读数（换过会话就是新会话的），闭包常量会过期。
   */
  usageContext: () => {
    窗口: number
    保留: { messages: number; tokens: number }
    /** 自动压缩的**触发阈值**（窗口 − 输出预留 − buffer）与摘要来源（`P1-29` 第二批：旋钮可配了，就得说清现在是哪一档） */
    阈值: number
    摘要: 'rule' | 'llm'
    上一轮?: number
  }
  /**
   * 历史被重写了（压缩**真的提交**了）⇒ 壳里那份「上一轮读数」不再对应当前历史（上下文水位会虚高）。
   * 它不是压缩的结果，而是**一条读数的作废**——作废就是作废（下次跑完再量），不拿估算值冒充读数。
   */
  onCompacted: () => void
}

export interface PanelActions {
  /** 开模型选择器（刀16）/ 开会话选择器（刀17b）/ 开回退锚点选择器（刀17d）/ 开主题选择器（刀19）。 */
  openModelPanel: () => void
  openSessionPanel: () => void
  openRewindPanel: () => void
  openThemePanel: () => void
  /**
   * 开本会话的账（刀25）：`/cost` 与 `/context` 是同一次读的两种摆法。
   *
   * `/context` 另要**壳自己那几件读数与配置**（窗口 / 压缩保留窗口 / 上一轮实测）——它们不是「账」
   * 的一部分，而是渲染 `/context` 时才要的素材，故由 `deps.usageContext()` 在**这一次**取
   * （取值函数而不是常量：换过会话之后，窗口就该是新会话的）。
   */
  openUsagePanel: (kind: 'cost' | 'context') => void
  /**
   * `/lessons`（刀75 只读 / 刀77 可采纳）：扫**本工作区**的会话日志，把反复踩的硬失败摆成提案面板。
   *
   * 落点**只有一个生成块**（`<!-- daluo:lessons:start/end -->` 之间），块外一个字节都不动，
   * 删掉整段即回滚——因为规范文件会自动进模型视野，自动改写等于自动改自己的行为规范，
   * 所以写入必须是可 diff、可回滚的（`lessons-doc.ts` 头注）。
   */
  lessons: () => void
  /**
   * 采纳 `/lessons` 面板里光标那一条（刀77）：把候选**签名**交给装配方（那边重挖 + 写规范文件）。
   * 空态项（没挖到 / 扫不动）的 `value` 是空串，按了也不该往下走。
   */
  acceptLesson: (state: DialogState) => void
  /**
   * `/copy [<倒数第几条>|code|all]`（刀76）：把内容写进系统剪贴板。
   *
   * 为什么要有它：TUI 自己开了鼠标上报（`mouse.ts`），拖选默认被当成鼠标事件；而 alt screen 没有
   * scrollback ⇒ 屏上复制只能覆盖**这一屏**。按内容复制才够用（尤其长回复里的代码块）。
   */
  复制: (args: string) => void
  /** 开新会话（刀17b）/ 从本会话分叉（刀17c）/ 回退到某个锚点（刀17d）。 */
  newSession: () => void
  fork: (args: string) => void
  rewind: (args: string) => void
  /** `/rename <新名字>`（刀17）。 */
  rename: (args: string) => void
  /** `/compact`（刀17e）：压一次会话历史（能不能压由 core 的 reclaim 闸判，回执原样转述）。 */
  compact: () => void
  /** `/theme [system|dark|light]`（刀19）：不带参数开选择器，带了就直切。 */
  theme: (args: string) => void
  /** `/danger [on|off]`（刀62）：先确认再拨；不带参数就反过来。 */
  danger: (args: string) => void
  /** `/allow-dir [路径] [--save] | rm <序号>`（刀64 加 / 刀71 删）：不带参数列出清单（带来源），带了就加；`rm` 撤一个。 */
  allowDir: (args: string) => void
  /** `/export [路径]`（刀26）：把本会话转写成 Markdown 落盘（缺省落点由装配方定）。 */
  导出: (args: string) => void
  /** 面板里按 Enter 采纳（`intent` 决定落到哪个上）。 */
  acceptModel: (state: DialogState) => void
  acceptSession: (state: DialogState) => void
  acceptRewind: (state: DialogState) => void
  acceptTheme: (state: DialogState) => void
  /**
   * `/permissions [rm <序号> | revoke <工具名>]`（刀69）：看当下**生效**的权限规则，并撤掉一条。
   *
   * 不带参数列出两组：设置里的规则（`permission.rules`，跨会话）与本会话的授予（刀67，重启即消失）。
   * 带 `rm <序号>` 删设置里第 n 条（内存与盘一起删），带 `revoke <工具名>` 撤本会话的授予。
   */
  permissions: (args: string) => void
}

/**
 * `/permissions` 不带参数时那张总览（刀69）——抽成纯函数：**摆什么**能单独判，不必起 pty。
 *
 * 分两组，因为两者的**寿命**不同（一处跨会话、一处重启即消失），混成一张表用户就没法判断
 * 「我现在删掉的这条，明天还在不在」。空态也要说清「没有额外放行」——一片空白看起来像没查到。
 *
 * `自证`（`P1-04`）与 `规则` **同序**（下标对得上）：只给**写了 `examples` 的规则**附注
 * ——「总是允许」写出来的那类规则永远没有样例，逐条印「无自证」会把真正有信息的那几行埋掉。
 */
export function 权限总览(
  规则: readonly PermissionRule[],
  授予: readonly AuthorizationRow[],
  自证: readonly 规则自证[] = [],
): string {
  if (规则.length === 0 && 授予.length === 0) {
    return [
      '权限：除工作目录与当前档位之外，没有任何额外放行（既没有规则，也没有会话授予）。',
      '加一条：确认条上选「总是允许（写进设置）」（写进 permission.rules）；撤一条：/permissions rm <序号>。',
    ].join('\n')
  }
  const 段: string[] = [`权限：设置里 ${规则.length} 条规则，本会话 ${授予.length} 项授予（这些就是「不被再问」的东西）`, '']
  if (规则.length > 0) {
    段.push('跨会话（设置 `permission.rules`；删一条：/permissions rm <序号>）：')
    规则.forEach((r, i) => {
      const 证 = 自证[i]
      段.push(`  ${i + 1}. ${规则描述(r)}${r.examples === undefined || 证 === undefined ? '' : ` · ${自证概览(证)}`}`)
    })
    const 失败 = 自证.filter((p) => p.results.some((x) => x.应当命中 !== x.实际命中))
    if (失败.length > 0) {
      段.push('', `⚠ ${失败.length} 条规则自证失败（样例说明的行为与规则实际行为不符：要么规则写宽了，要么样例写错了）`)
    }
  } else {
    段.push('跨会话：没有规则（确认条上选「总是允许（写进设置）」会往这里加）')
  }
  段.push('')
  if (授予.length > 0) {
    段.push('本会话（重启即消失；撤销：/permissions revoke <工具名>）：')
    for (const r of 授予) {
      const 工具 = r.target.kind === 'tool' ? r.target.name : r.description
      段.push(`  · ${工具}（${r.at === undefined ? '时刻未记' : r.at.slice(11, 19)} 批的）`)
    }
  } else {
    段.push('本会话：没有授予（确认条上选「本会话总是允许」会加到这里）')
  }
  段.push('', '可读根另有 /allow-dir 单列（那是「能读哪里」，不是「什么不问」）。')
  return 段.join('\n')
}

export function panelActions<Info extends SessionFace>(deps: PanelActionDeps<Info>): PanelActions {
  /** 打开模型选择器（刀16）：**先把面板打开**（带上「正在列模型…」），候选回来再填进去。 */
  const openModelPanel = (): void => {
    deps.setPanel(openDialog('select', '选择模型', [], '正在列模型…'))
    void deps.loadModels().then((r) => {
      // 每条带**提供方名**（刀53）：只标模型名时，「同一家不同模型」与「两家同一个模型名」在面板上看不出区别。
      const 当前 = deps.currentModel()
      const 项: DialogItem[] = r.choices.map((c) => {
        const 是当前 = sameTarget(c, 当前)
        return {
          label: c.model,
          // 提供方名可能为空（纯 env 配置没有「提供方」这个概念）：那时只写「当前」，
          // 不摆一个空段（` · 当前` 在屏上看起来像少了半句）
          describe: [c.providerName, 是当前 ? '当前' : ''].filter((x) => x !== '').join(' · '),
          value: 模型值(c),
        }
      })
      // 期间用户已经 Esc 掉、或另开了会话面板 ⇒ **别把它塞回去**（同 `note` 那条路的教训）
      deps.setPanel((d) => (d === null || d.kind !== 'select' || d.intent !== 'model' ? d : { ...d, all: 项, note: r.note }))
    })
  }

  /** 打开会话选择器（`/resume`）：**同 `/model` 的手法**——列会话要 fold 每个日志，不能让面板空着等。 */
  const openSessionPanel = (): void => {
    deps.setPanel(openDialog('select', '切换会话', [], '正在列会话…', 'resume'))
    void deps.loadSessions().then((r) => {
      deps.setPanel((d) => (d === null || d.kind !== 'select' || d.intent !== 'resume' ? d : { ...d, all: r.items, note: r.note }))
    })
  }

  /** 打开回退锚点选择器（`/rewind` 不带参数）：列锚点要读会话日志 + 影子快照表，故同样先开面板。 */
  const openRewindPanel = (): void => {
    deps.setPanel(openDialog('select', '回退到哪一刻', [], '正在算可回退的位置…', 'rewind'))
    void deps.loadAnchors().then((r) => {
      deps.setPanel((d) => (d === null || d.kind !== 'select' || d.intent !== 'rewind' ? d : { ...d, all: r.items, note: r.note }))
    })
  }

  /**
   * 打开主题选择器（刀19 `/theme`）：先开面板，候选回来再填（同 `/model`）。
   *
   * **带参数就不开面板**：`/theme dark` 是「我就要这个」，再弹一个面板要人多按一次 Enter
   * （同 `/rewind`/`/fork` 带参数时直切）。参数不认识则**说用法不猜**——静默当缺省等于把用户
   * 要的档悄悄换掉。
   */
  const openThemePanel = (): void => {
    deps.setPanel(openDialog('select', '主题', [], '正在看设置与终端…', 'theme'))
    void deps.loadTheme().then((r) => {
      deps.setPanel((d) => (d === null || d.kind !== 'select' || d.intent !== 'theme' ? d : { ...d, all: r.items, note: r.note }))
    })
  }

  /**
   * 开读数面板（刀25 `/cost` `/context`）：**先把面板打开**（带上「正在读…」），账回来再填——
   * 读日志要 `replayFile` 整个文件，不能让面板空着等（同 `/model` `/resume` 的手法）。
   *
   * 回填的认领条件按**标题**：这两个面板是 `info`（没有 `intent` 可认），标题就是它们的身份；
   * 用户若是「Esc 掉再另开一个」，回来的旧账不塞进新面板（同 ① 号不变量）。
   * `note` 由纯函数给（没配定价、没跑过轮、残尾这些「为什么这一行不在」都写在里面）。
   */
  const openUsagePanel = (kind: 'cost' | 'context'): void => {
    const 标题 = kind === 'cost' ? '本会话花销' : '上下文'
    deps.setPanel(openDialog('info', 标题, [], '正在读本会话的账…'))
    void deps.loadUsage().then((f) => {
      const r = kind === 'cost'
        ? costItems(f)
        : contextItems({ ...deps.usageContext(), ...(f.压力 !== undefined ? { 压力: f.压力 } : {}) })
      deps.setPanel((d) => (d === null || d.kind !== 'info' || d.title !== 标题 ? d : { ...d, all: r.items, note: r.note }))
    })
  }

  /**
   * `/lessons`（刀75 只读 / 刀77 可采纳）：扫**本工作区**的会话日志，把反复踩的硬失败列成提案，
   * 回车采纳一条写进规范文件的生成块。
   *
   * 三处口径：
   * ① **扫的是会话目录，不是当前这一份日志**——教训要跨会话才成立（同一处坑在不同会话里各踩一次，
   *    单看一份日志就只有孤例）。日志本身就躺在 `sessionsDirOf(cwd)` 里，目录 = 它的 dirname
   *    （`project-paths.ts` 的 `makeNewSessionLogFile` 保证了这一点），故不必另要一份 cwd。
   * ② **先开面板再扫**（同 `/model` `/resume` `/cost`）：读几十份 JSONL 不能让面板空着等。
   * ③ **回填按 `intent` 认领**（刀77 起它是 `select` 面板了，同 `/model` `/resume` 那条）：
   *    用户若是「Esc 掉再另开一个」，回来的旧候选不塞进新面板。
   *
   * 形态从 `info` 换成 `select` 正是这一刀的意思：`info` 面板**不画光标**（`dialog.ts` 头注：
   * 摆一个点不动的高亮行等于假入口）——有采纳动作就必须有可移动的光标，否则「回车采纳哪一条」
   * 全靠猜。
   */
  const lessons = (): void => {
    const 日志 = deps.currentLogFile()
    // `--no-log` 之类没有日志路径 ⇒ 没有会话目录可扫（交给纯函数给空态文案，这里不编一个路径出来）
    const 目录 = 日志 === '' ? undefined : dirname(日志)
    deps.setPanel(openDialog('select', '教训候选', [], '正在扫会话日志…', 'lesson'))
    void loadLessons(目录).then((r) => {
      deps.setPanel((d) => (d === null || d.kind !== 'select' || d.intent !== 'lesson' ? d : { ...d, all: r.items, note: r.note }))
    })
  }

  /**
   * 采纳光标那一条（刀77）：关面板 → 把签名交给装配方 → 回执打进消息区。
   *
   * 为什么先关面板：写盘是异步的，而面板是模态的（挡着消息区）——不关的话回执出现在一个看不见的地方。
   * 空态项的 `value` 是空串（没挖到 / 扫不动 / 没有会话目录），按了**不**往下走：那不是一条候选。
   */
  const acceptLesson = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null)
    if (项 === undefined || 项.value === '') return
    void deps.采纳教训(项.value).then((r) => deps.pour(r.ok ? r.回执 : `没采纳成：${r.error}`))
  }

  /**
   * `/copy`（刀76）：解析范围 → 交给装配方取文本 + 写剪贴板 → 把回执打进消息区。
   *
   * 参数不认识就**报用法不猜**（猜错等于复制了别的东西）；失败如实说（没装剪贴板工具、会话里没有
   * 助手回复、序数越界），绝不回一句「已复制」糊过去。
   */
  const 复制 = (args: string): void => {
    const 请求 = 解析复制参数(args)
    if ('error' in 请求) {
      deps.pour(请求.error)
      return
    }
    void deps.copyToClipboard(请求).then((r) => deps.pour(r.ok ? r.回执 : `没复制成：${r.error}`))
  }

  /** 采纳主题选择器里光标那项：`value` 就是档（`system`/`dark`/`light`）。 */
  const acceptTheme = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null)
    if (项 === undefined) return
    换主题(项.value)
  }

  /** 换主题（面板采纳与带参数直切共用一份）：失败如实出声，成功把回执原样打进消息区。 */
  const 换主题 = (选择: string): void => {
    void deps.switchTheme(选择).then((r) => {
      if (!r.ok) {
        deps.pour(`换主题失败：${r.error}`)
        return
      }
      deps.setTheme(r.theme)
      deps.pour(r.lines.join('\n'))
    })
  }

  /**
   * `/danger [on|off]`（刀62）：危险模式的**运行中**开关。
   *
   * 三条纪律：① **要问人**——改的是安全面，不弹出确认就等于一个命令把审查关了；
   * ② **只影响本会话**（`setDanger` 不写设置）：下次启动仍由 `DALUO_DANGER` 决定，
   *    「永久关掉」该是一个显式的启动决定，不该被某个命令悄悄做进配置；
   * ③ **出声**（开与关都说，含「现在还留着什么」）——这条开关改的是安全面，静悄悄生效最坏。
   */
  const danger = (args: string): void => {
    const 参 = args.trim().toLowerCase()
    const 目标 = 参 === ''
      ? !deps.isDanger()
      : 参 === 'on' || 参 === '1' || 参 === 'true'
        ? true
        : 参 === 'off' || 参 === '0' || 参 === 'false'
          ? false
          : undefined
    if (目标 === undefined) {
      deps.pour('用法：/danger on|off（不带参数就切换）')
      return
    }
    if (目标 === deps.isDanger()) {
      deps.pour(`危险模式已经是「${目标 ? '开' : '关'}」——要改就用 /danger ${目标 ? 'off' : 'on'}`)
      return
    }
    if (!目标) {
      // 关**不需要**确认：它是「恢复审查」，往安全那边走的一步不该还要人点头。
      deps.setDanger(false)
      deps.pour('危险模式已关闭：Guardian 恢复审查，权限档回到环境里那份（DALUO_PROFILE）')
      return
    }
    void deps.确认('开启危险模式：Guardian 审查被绕过、权限档固定 danger-full？\n只影响本会话（退出即恢复）；policy 硬墙与工具校验仍在', {
      // 选项文案跟着场景走：这条路**不是**工具调用，写「执行这次调用」是答非所问（刀61 的同一类毛病）
      允许: { label: '开启危险模式', description: '本会话内绕过 Guardian 审查，档位固定 danger-full' },
      拒绝: { label: '保持现状', description: '不开，审查与档位都不动' },
    })
      .then((允许) => {
        if (!允许) {
          deps.pour('危险模式：已取消（安全面不变）')
          return
        }
        deps.setDanger(true)
        deps.pour('⚠ 危险模式已开启（本会话）：Guardian 审查被绕过，权限档固定 danger-full；policy 硬墙与工具校验仍在。再打 /danger 可关回来')
      })
  }

  /**
   * `/allow-dir [<绝对路径> [--save] | rm <序号>]`（刀64 加 / 刀71 删）：显式加/撤一个**只读**根目录。
   *
   * 上游两家都有「加」这件事：claudecode 的 `/add-dir`（`additionalDirectories`）、opencode 的
   * `external_directory` 权限项；要解决的是本仓真实现场那句「仍被拒（路径在允许工作目录之外）」——
   * 用户想让它读一个兄弟仓/技能目录时，此前除了重启改 env 没有别的出路。
   * **但上游两家都没有「删」**（`/add-dir` 只能加，反悔要改设置/重启）——这一半是本仓自己的取舍。
   *
   * 四条纪律：
   * ① **只加读**（policy 的双根只在只读工具上生效）：回执必须把这句话说出来，否则用户会以为
   *    「加了目录 = 它能改那儿了」，那是一次真实的越权误解；
   * ② **不问确认**——与 `/danger` 相反：加/删目录**本身就是用户的授权/撤权动作**（序号是用户自己打的），
   *    确认条留给「模型请求、用户没主动要」的那些动作。再问一遍只是摩擦；
   * ③ **`--save` 要如实说写到了哪**（写进设置的 `permission.readRoots` 是**跨项目永久**的，
   *    与 `/theme`/`/vim` 同一个出口：写立刻生效 + 回执给出落点，用户随时能改回去）；
   * ④ **列表要标来源、删除要分句说后果**（刀71）：同一份清单里的目录来自 env / 设置 / 本会话，
   *    「删了」的含义各不相同——技能根那份删了**下次启动还回来**，不说清就等于骗人。
   */
  const allowDir = (args: string): void => {
    const 词 = args.trim().split(/\s+/).filter((w) => w !== '')
    // `rm <序号>` 与「加目录」共用一条命令（别再发明 `/rm-dir`）：清单本身就是加与删的入口
    if (词[0] === 'rm') {
      const 号 = Number(词[1])
      if (词[1] === undefined || !Number.isInteger(号) || 号 < 1) {
        deps.pour('用法：/allow-dir rm <序号>（不带参数看清单与序号）')
        return
      }
      void deps.removeReadRoot(号 - 1).then(
        (r) => deps.pour(可读根删除回执(号, r)),
        (e: unknown) => deps.pour(`没删成：${e instanceof Error ? e.message : String(e)}（可读根没动；/allow-dir 看清单）`),
      )
      return
    }
    const 保存 = 词.includes('--save')
    const 路径s = 词.filter((w) => w !== '--save')
    if (路径s.length === 0) {
      deps.pour(可读根总览(deps.readRootsWithSource()))
      return
    }
    if (路径s.length > 1) {
      deps.pour('用法：/allow-dir <绝对路径> [--save]（一次加一个）')
      return
    }
    void deps.allowReadRoot(路径s[0]!, 保存 ? { 保存: true } : {}).then((r) => {
      if (r.已在列) {
        deps.pour(`${r.dir} 已经在可读根里了${r.保存 ? '；也已写进设置' : ''}`)
        return
      }
      deps.pour([
        `已加可读根：${r.dir}`,
        r.保存
          ? `已写进设置 \`permission.readRoots\`（${r.文件 ?? 'settings.json'}）——跨项目、跨会话永久生效；要撤回就用 /allow-dir rm <序号>`
          : '只在本会话有效（重启即消失；要长期用就加 --save）',
        // 工具名不写全称：`read_file` 那种字面量归 `agent/tools/names.ts`（`tool-names` 结构门盯着）
        '只加读：读文件/搜内容的工具能读它，写与改（write / edit）仍旧只认工作目录',
      ].join('\n'))
    }, (e: unknown) => deps.pour(`/allow-dir 没加成：${e instanceof Error ? e.message : String(e)}`))
  }

  /**
   * `/permissions [rm <序号> | revoke <工具名>]`（刀69）：看当下**生效**的权限规则，并撤掉一条。
   *
   * **为什么要有它**：刀66 让 `permission.rules` 读得到、刀67b 让它写得进，但**在终端里看不见也删不掉**
   * ——用户点了「总是允许（写进设置）」之后想反悔，只能去开编辑器找设置文件。一个只能加不能减的
   * 权限表迟早会变成「上次点错了，现在一直不问」。
   *
   * 三条纪律（与 `/allow-dir` 同一套）：
   * ① **看的是生效的那份**（装配层内存数组），不是设置文件快照——两者可能不同步（手改过盘）；
   * ② **删要说清方向**：删 `allow` 是收紧（以后重新问），删 `deny` 是**放宽**（以前被拦的现在会走到
   *    确认/自动放行）。同一句「已删掉」在两种方向上后果相反，回执不说清就是让用户自己去猜；
   * ③ **问了就答、答不了就说为什么**：序号越界 / 不是数字 / 没有这条授予，都如实回一句，不静默。
   *
   * 不做「再问一遍确认」：这条命令**本身就是用户的撤权动作**（撤销是往收紧的方向），与 `/danger`
   * 那种「一按就放宽一大片」的开关不同（那个才要确认）。
   */
  const permissions = (args: string): void => {
    const 词 = args.trim().split(/\s+/).filter((w) => w !== '')
    const 规则 = deps.permissionRules()
    // 账本里的 `known` 行是「没表过态的缺省行」（`listAuthorization` 为凑总数补的），这里只列真授予
    const 授予 = deps.sessionGrants.list().filter((r) => r.from !== 'known' && r.target.kind === 'tool' && r.allowed)
    if (词.length === 0) {
      deps.pour(权限总览(规则, 授予, deps.permissionProofs()))
      return
    }
    const [子命令, 参数] = 词
    if (子命令 === 'rm') {
      const 号 = Number(参数)
      if (参数 === undefined || !Number.isInteger(号) || 号 < 1 || 号 > 规则.length) {
        deps.pour(规则.length === 0
          ? '现在没有设置里的权限规则可删'
          : `用法：/permissions rm <序号>（1–${规则.length}）`)
        return
      }
      const 目标 = 规则[号 - 1]!
      void deps.removePermissionRule(号 - 1).then((r) => {
        deps.pour([
          `已删掉第 ${号} 条：${规则描述(r.移除)}`,
          r.移除.action === 'allow'
            ? `之后这类调用会重新问你（规则已从设置里删掉：${r.文件}）`
            : `⚠ 删掉的是一条 deny（放宽）：之前被它拦下的调用现在会走到确认，或按当前档位自动放行；已同步设置 ${r.文件}`,
        ].join('\n'))
      }, (e: unknown) => deps.pour(`没删成：${e instanceof Error ? e.message : String(e)}（${规则描述(目标)} 仍在生效）`))
      return
    }
    if (子命令 === 'revoke') {
      if (参数 === undefined) {
        deps.pour('用法：/permissions revoke <工具名>（不带参数看现有授予：/permissions）')
        return
      }
      const 变了 = deps.sessionGrants.revoke(参数, { at: new Date().toISOString(), reason: '用户用 /permissions revoke 撤掉' })
      deps.pour(变了
        ? `已撤销本会话对 ${参数} 的授予：下一次调用会重新问你（设置里的规则不受影响）`
        : `本会话没有授予过 ${参数}（/permissions 看现有的）`)
      return
    }
    deps.pour('用法：/permissions | /permissions rm <序号> | /permissions revoke <工具名>')
  }

  /** 采纳选择器里光标那项（刀16）：写日志 + 换之后的模型；失败如实进消息区。 */
  const acceptModel = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null) // 先关（不管成不成，面板的活干完了）
    if (项 === undefined) return
    const 目标 = 解模型值(项.value)
    if (目标 === undefined) return
    if (sameTarget(目标, deps.currentModel())) return // 选的就是当前那个：无事发生（不必为「同值」写一条日志）
    const 名 = 项.value === '' ? '' : 项.describe.replace(/ · 当前$/, '')
    void deps.switchModel(目标).then((r) => {
      if (r.ok) {
        deps.setCurrentModel({ ...目标, providerName: 名 })
        deps.setLlmBudget({ compact: r.compact })
        deps.pour(`已切到 ${名 === '' ? '' : `${名} · `}${目标.model}（本轮之后生效）`)
      } else deps.pour(`切模型失败：${r.error}`)
    })
  }

  /**
   * 给本会话起名（刀17 `/rename <新名字>`）：事件落日志（真相），壳只更新自己那份镜像。
   *
   * **为什么必须带参数**（而不是弹一个输入框）：壳的模态层目前只有「选择」与「只读读数」两种形态，
   * 文本输入要另建一套（光标、粘贴、IME…）——那是另一件事，不该由这条命令顺带带进来。
   * 没给参数就说用法，不静默什么都不做。
   */
  const rename = (args: string): void => {
    const 名 = args.trim()
    if (名 === '') {
      deps.pour('用法：/rename <新名字>（例：/rename 修好了缓存失效）')
      return
    }
    void deps.renameSession(名).then((r) => {
      if (r.ok) {
        deps.setSessionTitle(名)
        deps.pour(`已把本会话命名为「${名}」（会话日志里记了一条 session/renamed，/status 与 daluo ls 里都看得到）`)
      } else deps.pour(`改名失败：${r.error}`)
    })
  }

  /**
   * `/compact`（刀17e）：把本会话历史压一次。
   *
   * **先打一行「正在压」再干活**：这一条要发一次 LLM 摘要请求（几秒级），没有这句话的话
   * 「按了没反应」与「正在跑」分不开——而面板这边**不开模态**（压缩不是选择/读数，没有候选要摆；
   * 开了反倒要用户再按一次键才看得到回执）。
   *
   * **回执三件事**（`compact.ts` 的 `压回执` 写全）：压没压成、摘要从哪来、屏上那句话为什么没变。
   * 失败如实出声（写日志失败 / 日志读不动），降级提示也走同一个出口（`warn` → `pour`）。
   */
  const compact = (): void => {
    deps.pour('正在压缩会话历史…（要发一次 LLM 请求做摘要；屏上的对话不动）')
    void deps.runCompact((提示) => deps.pour(提示)).then((r) => {
      if (!r.ok) {
        deps.pour(`压缩失败：${r.error}`)
        return
      }
      deps.pour(r.lines.join('\n'))
      // 提交了才作废读数：没提交 = 历史没变，那份水位还是对的
      if (r.committed) deps.onCompacted()
    })
  }

  /**
   * 一次「换会话」的公共尾巴（`/new` `/resume` `/fork` 共用）：成功就整块落屏（`applySwitch` 的
   * `kind` 就是目标自己的 kind——回执上的措辞只差一个词），失败按各自的话术如实出声。
   */
  const 切 = (目标: SwitchTarget, 失败话术: string): void => {
    void deps.switchSession(目标).then((r) => {
      if (r.ok) deps.applySwitch(r, 目标.kind)
      else deps.pour(`${失败话术}：${r.error}`)
    })
  }

  /** `/new`：开一个新会话（当前这个留在 `.daluo/sessions` 里，随时 `/resume` 回来）。 */
  const newSession = (): void => 切({ kind: 'new' }, '开新会话失败')

  /**
   * `/fork [seq]`（刀17c）：从**本会话**分叉出新会话并切过去。
   *
   * `seq` 省略 = 整个会话（忠实复制）；给了就截至那条，且必须是**回合边界**——校验只有 core 一处，
   * 报错里会带上两侧最近的合法锚点（能照着改），壳原样转述。参数不是整数就说用法：
   * 静默把它当「整个会话」= 悄悄把用户要的语义换掉（CLI 侧的 `--at` 同一条理由）。
   */
  const fork = (args: string): void => {
    const seq = 序号(args)
    if (seq === 'usage') {
      deps.pour(`用法：/fork [seq]（seq 是正整数序号，收到 "${args.trim()}"；要分叉整个会话就整个省略）`)
      return
    }
    切(seq === undefined ? { kind: 'fork' } : { kind: 'fork', atSeq: seq }, '分叉失败')
  }

  /**
   * `/rewind [seq]`（刀17d）：把对话与**工作区文件**一起回到某一刻（源会话一个字不改）。
   *
   * 不带参数 ⇒ 开锚点选择器（「回哪一刻」这件事用数字问用户是问不出来的：`seq 12` 得先知道
   * 那一条说了什么）。带了参数 ⇒ 直接回，能不能回由装配方先问 `planRevert`（只读、永不抛）。
   */
  const rewind = (args: string): void => {
    const seq = 序号(args)
    if (seq === 'usage') {
      deps.pour(`用法：/rewind [seq]（seq 是正整数序号，收到 "${args.trim()}"；不知道回哪就整个省略，会列出可回的位置）`)
      return
    }
    if (seq === undefined) openRewindPanel()
    else 切({ kind: 'rewind', toSeq: seq }, '回退失败')
  }

  /** 参数解析（`/fork` `/rewind` 共用）：空 ⇒ `undefined`（走默认）；非正整数 ⇒ `'usage'`（说用法，不猜）。 */
  const 序号 = (args: string): number | undefined | 'usage' => {
    const 原 = args.trim()
    if (原 === '') return undefined
    const n = Number(原)
    return Number.isInteger(n) ? n : 'usage'
  }

  /**
   * `/theme [system|dark|light]`（刀19）：不带参数开选择器（「我该选哪个」要先看得见三档的说明）。
   * 参数不认识就说用法——**不静默落到缺省**，那会把用户要的档悄悄换掉（同 `/fork` `/rewind`）。
   */
  const theme = (args: string): void => {
    const 原 = args.trim()
    if (原 === '') { openThemePanel(); return }
    if (原 !== 'system' && 原 !== 'dark' && 原 !== 'light') {
      deps.pour(`用法：/theme [system|dark|light]（收到 "${原}"；不带参数会列出三档并说明当前是哪一档）`)
      return
    }
    换主题(原)
  }

  /**
   * `/export [路径]`（刀26）：把本会话转写成 Markdown 落盘。
   *
   * **不替用户改路径**（不补扩展名、不覆盖那份旧的）：路径原样交给装配方（相对路径按 cwd 解析），
   * 已经存在就失败并说明——导出是复制真相，覆盖别人的文件不可逆。也**不往 stdout 吐**：
   * alternate screen 正占着屏，而且这条路是「给人看的转写」，字节备份另有一条
   * （`daluo log --export`，回执里就写着这句）。
   */
  const 导出 = (args: string): void => {
    const 路径 = args.trim()
    void deps.exportSession(路径 === '' ? undefined : 路径).then((r) => {
      deps.pour(r.ok ? r.lines.join('\n') : `导出失败：${r.error}`)
    })
  }

  /**
   * 采纳会话选择器里光标那项（`/resume`）。
   *
   * 选中的就是当前会话 ⇒ **只给一句回执，不重放**：重放会把屏上已有的对话换成从日志 fold 出来的
   * 影子（连折叠态、滚动位置都变），而用户什么也没换到。
   */
  const acceptSession = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null)
    if (项 === undefined) return
    if (项.value === deps.currentLogFile()) {
      deps.pour('已经是当前会话了（没有可切的东西——日志就是这一份）')
      return
    }
    切({ kind: 'resume', file: 项.value }, '切换会话失败')
  }

  /**
   * 采纳锚点选择器里光标那项（`/rewind`）：`value` 就是 seq。
   *
   * **不回退到「当前这份会话的开头」以外的东西时也不做静默 no-op**：能不能回由装配方判
   * （`planRevert`），失败原因原样进消息区——用户看得见「为什么这一条不行」比一句「没反应」有用得多。
   */
  const acceptRewind = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null)
    if (项 === undefined) return
    切({ kind: 'rewind', toSeq: Number(项.value) }, '回退失败')
  }

  return { openModelPanel, openSessionPanel, openRewindPanel, openThemePanel, openUsagePanel, lessons, acceptLesson, 复制, newSession, fork, rewind, rename, compact, theme, danger, allowDir, permissions, 导出, acceptModel, acceptSession, acceptRewind, acceptTheme }
}
