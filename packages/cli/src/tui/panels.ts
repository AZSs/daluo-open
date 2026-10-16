/**
 * 面板动作接线（spec/tui.md 刀16 / 刀17 / 刀17b）：`/model`、`/status`、`/rename`、`/new`、`/resume`
 * 这五条命令干的活——**开面板、填候选、采纳之后写日志与回执**。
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
import type { Dispatch, SetStateAction } from 'react'
import { dialogCurrent, openDialog, type DialogItem, type DialogState } from './dialog.ts'
import type { TuiEntry } from './screen.ts'

/** 一条「写会话日志」类动作的结果：失败带原因（壳把它打进消息区，不静默）。 */
export type WriteResult = { ok: true } | { ok: false; error: string }

/** 面板动作要用的会话事实下限（`/resume` 拿 `logFile` 认出「选中的就是当前会话」）。 */
export interface SessionFace {
  logFile: string
  title: string
}

/** 换会话成功后的载荷：新会话事实 + 之后该用哪个模型 + 要铺上屏的历史（`省略` = 被截掉几条）。 */
export interface SwitchPayload<Info> {
  info: Info
  model: string
  entries: TuiEntry[]
  省略: number
  /** 那份日志的末行是**断的**（只读重放只报不修，见 `tui/resume.ts`）——回执要如实说。 */
  tornTail: boolean
}

/** 换会话的三种目标（`/new` `/resume` `/fork`）。`resume` 带**全路径**——候选的 `value` 就是它
 *  （见 `sessions.ts`）；`fork` 的 `atSeq` 省略 = 整个会话，给了就得是**回合边界**（core 校验）。 */
export type SwitchTarget = { kind: 'new' } | { kind: 'resume'; file: string } | { kind: 'fork'; atSeq?: number }

export type SwitchResult<Info> = ({ ok: true } & SwitchPayload<Info>) | { ok: false; error: string }

export interface PanelActionDeps<Info extends SessionFace> {
  /** 模态层状态（唯一那份）。 */
  setPanel: Dispatch<SetStateAction<DialogState | null>>
  /** 往消息区打一句（回执与错误都走它）。 */
  pour: (text: string) => void
  /** 当前模型 / 当前会话的日志路径：**取值函数**——闭包里的常量在切过之后就是过期的。 */
  currentModel: () => string
  currentLogFile: () => string
  /** 采纳成功之后更新壳那份镜像（模型 / 会话标题）；真相在会话日志里，这里只管显示。 */
  setCurrentModel: (model: string) => void
  setSessionTitle: (title: string) => void
  /** 五件异步活：**IO 全在装配方**（列模型、写日志、列会话、换会话），这里只接线。 */
  loadModels: () => Promise<{ models: readonly string[]; note: string }>
  switchModel: (model: string) => Promise<WriteResult>
  renameSession: (title: string) => Promise<WriteResult>
  loadSessions: () => Promise<{ items: DialogItem[]; note: string }>
  switchSession: (target: SwitchTarget) => Promise<SwitchResult<Info>>
  /** 把一次换会话的结果落屏：消息区整块换掉 + 读数清零 + 一条带回执的系统条目。 */
  applySwitch: (payload: SwitchPayload<Info>, kind: 'new' | 'resume' | 'fork') => void
}

export interface PanelActions {
  /** 开模型选择器（刀16）/ 开会话选择器（刀17b）。 */
  openModelPanel: () => void
  openSessionPanel: () => void
  /** 开新会话（刀17b）/ 从本会话分叉（刀17c）。 */
  newSession: () => void
  fork: (args: string) => void
  /** `/rename <新名字>`（刀17）。 */
  rename: (args: string) => void
  /** 面板里按 Enter 采纳（`intent` 决定落到哪个上）。 */
  acceptModel: (state: DialogState) => void
  acceptSession: (state: DialogState) => void
}

export function panelActions<Info extends SessionFace>(deps: PanelActionDeps<Info>): PanelActions {
  /** 打开模型选择器（刀16）：**先把面板打开**（带上「正在列模型…」），候选回来再填进去。 */
  const openModelPanel = (): void => {
    deps.setPanel(openDialog('select', '选择模型', [], '正在列模型…'))
    void deps.loadModels().then((r) => {
      const 项: DialogItem[] = r.models.map((m) => ({ label: m, describe: m === deps.currentModel() ? '当前' : '', value: m }))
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

  /** 采纳选择器里光标那项（刀16）：写日志 + 换之后的模型；失败如实进消息区。 */
  const acceptModel = (state: DialogState): void => {
    const 项 = dialogCurrent(state)
    deps.setPanel(null) // 先关（不管成不成，面板的活干完了）
    if (项 === undefined) return
    if (项.value === deps.currentModel()) return // 选的就是当前那个：无事发生（不必为「同值」写一条日志）
    void deps.switchModel(项.value).then((r) => {
      if (r.ok) deps.setCurrentModel(项.value)
      else deps.pour(`切模型失败：${r.error}`)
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
    const 原 = args.trim()
    if (原 === '') {
      切({ kind: 'fork' }, '分叉失败')
      return
    }
    const seq = Number(原)
    if (!Number.isInteger(seq)) {
      deps.pour(`用法：/fork [seq]（seq 是正整数序号，收到 "${原}"；要分叉整个会话就整个省略）`)
      return
    }
    切({ kind: 'fork', atSeq: seq }, '分叉失败')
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

  return { openModelPanel, openSessionPanel, newSession, fork, rename, acceptModel, acceptSession }
}
