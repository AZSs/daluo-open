/**
 * 斜杠命令的**分派**（spec/tui.md 刀76 从 `app.ts` 搬出）。
 *
 * 为什么单独一支：`app.ts` 贴着 800 行红线（`scripts/source-budget.json`），而 `/copy` 要加一条分派；
 * 按纪律**拆文件**而不是入账上调。挑中这一段是因为它形状本来就独立——「命令名 → 一个动作」，
 * 不碰任何 state，只调别人给进来的那几个函数（与 `panels.ts` 的取舍同源）。
 *
 * 两条不变量（原样搬来，不是新规矩）：
 * ① **只分派已登记的命令**（`commands.ts` 表里没有的都算未知）：打字打错一条命令**不许**静默变成
 *    一次真实的 LLM 回合（既花钱又答非所问）；
 * ② 表里登记了、这里忘了接线 ⇒ **出声**（「还没接线」）。静默在这里表现成「按了没反应」，最难查。
 */
import { lookupCommand } from './commands.ts'
import { GLYPH, mark } from './layout.ts'
import { displayWidth } from './text-width.ts'
import type { PanelActions } from './panels.ts'

export interface DispatchDeps {
  /** 面板那几条命令的接线（`panels.ts`）。 */
  面板: PanelActions
  /** `/vim`（刀24）。 */
  切键位: (args: string) => void
  /** `/exit`。 */
  退出: () => void
  /** `/clear`：清空消息区（会话日志不受影响）。 */
  清屏: () => void
  /** 往消息区打一行**系统回执**（`pushSystem`）。 */
  回执: (text: string) => void
  /** `/status`（刀16）：开只读面板（条目由壳现取）。 */
  打开状态面板: () => void
  /** `/help` 打印版的正文（宽度敏感的折行在壳里算好，这里只印）。 */
  帮助正文: () => string
}

/** 执行一条命令。返回 `true` = 已处置（调用方不必再看别的）。 */
export function dispatchCommand(name: string, args: string, d: DispatchDeps): void {
  // 命令名怎么理解（刀51）：精确 > 唯一前缀 > 歧义（点名候选）> 没有这条。
  // 实机：用户敲 `/r` 想 resume，旧版只回一句「没有 /r 这条命令」——补全列表在回车那一刻已经关了，
  // 于是「其实有 /resume」这件事在报错里一个字都没有。歧义时**点名候选**，不猜。
  const 命中 = lookupCommand(name)
  if (命中.kind === 'none') {
    d.回执(`没有 /${name} 这条命令——用 /help 看全部`)
    return
  }
  if (命中.kind === 'ambiguous') {
    d.回执(`/${name} 不是一条完整命令——有 ${命中.candidates.map((c) => `/${c}`).join(' · ')}；再打几个字，或按 Tab 从补全列表里选`)
    return
  }
  const 名 = 命中.name
  switch (名) {
    // 打印版 `/help`（刀41）：**在来源处折行**——按「内容宽 - 标记宽」折、续行缩进 4 列。
    // 不带宽地交给消息区，`plainLines` 会按同一宽度再折一次，但续行只挂 2 列缩进（`CONTINUATION`），
    // 比条目正文（`GUTTER` 2 列）还浅，读起来像凭空多出来几条命令。`?` 面板那条路本来就带。
    case 'help': d.回执(d.帮助正文()); return
    case 'clear': d.清屏(); return
    // `/status` 与 `/model` 都**开面板**（刀16），不往消息区打字：面板是临时读数（关掉不留痕），
    // 消息区留给对话——而 `/help` 留在消息区是有意的（那是要往回翻的长文，与 ? 面板分工见上）。
    case 'status': d.打开状态面板(); return
    case 'model': d.面板.openModelPanel(); return
    case 'resume': d.面板.openSessionPanel(); return
    case 'new': d.面板.newSession(); return
    case 'fork': d.面板.fork(args); return
    case 'rewind': d.面板.rewind(args); return
    case 'compact': d.面板.compact(); return
    case 'rename': d.面板.rename(args); return
    // `/feedback`：只落一条元数据事件，不进模型历史（`spec/message-feedback.md`）
    case 'feedback': d.面板.feedback(args); return
    case 'theme': d.面板.theme(args); return
    case 'danger': d.面板.danger(args); return
    case 'allow-dir': d.面板.allowDir(args); return
    case 'permissions': d.面板.permissions(args); return
    case 'lessons': d.面板.lessons(); return
    // 刀76：把内容写进系统剪贴板（屏上拖选只够这一屏，见 `clipboard.ts` 头注）
    case 'copy': d.面板.复制(args); return
    case 'vim': d.切键位(args); return
    // 刀25：两条读数面板（`/context` 要的窗口/保留窗口/上一轮实测由面板那边现取）
    case 'cost':
    case 'context': d.面板.openUsagePanel(名); return
    case 'export': d.面板.导出(args); return
    case 'exit': d.退出(); return
    default:
      // 表里登记了、这里没分派 = 改了命令表忘了改分派。**出声**而不是静默——
      // 静默在这里会表现成「按了没反应」，最难查。
      d.回执(`/${名} 还没接线（命令表与分派不同步）`)
      return
  }
}

/**
 * 打印版 `/help` 的正文（刀41）：按「内容宽 - 标记宽」折、续行缩进到条目下一格。
 *
 * 与 `dispatchCommand` 同处一支因为它们**同源**：`/help` 的长度取决于终端宽度，
 * 而「谁在印、印多宽」是分派那一侧的决定（原样从 `app.ts` 搬出来，行为一变没变看判据）。
 */
export function helpBody(内容宽: number, helpLines: (宽度?: number) => string[]): string {
  return helpLines(内容宽 - displayWidth(mark(GLYPH.system))).join('\n')
}
