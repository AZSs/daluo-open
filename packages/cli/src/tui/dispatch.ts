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

/** mod 命令面（`spec/mods.md` AC-32）：CLI 命令表与沙箱执行面之间的薄接线。 */
export interface DispatchMods {
  /** 当前命令声明（按 mod id 排序；不含 handler）。 */
  list: () => readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]
  /** 已装载的 mod id（含**零命令**的 mod：`/mods <id>` 要能说「它没有注册命令」而不是「没这个 mod」）。 */
  ids?: () => readonly string[]
  /** 执行一条命令；返回 manager/沙箱的判定（`错误` 是给用户看的原话）。 */
  run: (id: string, name: string, args?: string) => { readonly 错误?: string; readonly 文本?: string } | Promise<{ readonly 错误?: string; readonly 文本?: string }>
}

/** 一条 mod 命令的用法（与 `/mods` 的回执同源，不抄第二份）。 */
const MODS用法 = '用法：/mods <mod> <命令> [参数…]（不带参数列出全部）'

/** 一组命令声明 → 给用户看的行（列表与「只看一个 mod」共用）。 */
function 命令行s(声明: readonly { id: string; commands: Record<string, { description: string; argumentHint?: string; prompt?: boolean }> }[]): string[] {
  const 行: string[] = []
  for (const m of 声明) {
    for (const [名, meta] of Object.entries(m.commands)) {
      行.push(`  ${m.id} · ${名}${meta.argumentHint === undefined ? '' : ` ${meta.argumentHint}`}${meta.description === '' ? '' : ` — ${meta.description}`}`)
    }
  }
  return 行
}

/**
 * `/mods`（AC-32）：不带参数列出；`<mod> <命令> [参数…]` 执行；只给 mod 就列这个 mod 的命令。
 *
 * **mod id 按已声明 id 的最长前缀匹配**：id 来自文件名，可以含空格，按第一个 token 硬切会切坏。
 * 参数取**命令名之后的整段**，不按词重拼：命令参数是自由文本，重拼会把连续空格吃掉。
 */
async function 处理mods(args: string, d: DispatchDeps): Promise<void> {
  const 命令面 = d.mods
  if (命令面 === undefined) {
    d.回执('/mods 在本入口没有 mod 命令面')
    return
  }
  const 声明 = 命令面.list()
  const 原文 = args.trim()
  if (原文 === '') {
    if (声明.length === 0) {
      d.回执('（没有 mod 命令）')
      return
    }
    d.回执(['mod 命令（/mods <mod> <命令> [参数…]）：', ...命令行s(声明)].join('\n'))
    return
  }
  const 已知 = 命令面.ids?.() ?? 声明.map((m) => m.id)
  const 候选 = 已知
    .filter((id) => 原文 === id || 原文.startsWith(`${id} `))
    .sort((a, b) => b.length - a.length)
  /**
   * 声明里没有匹配时**回落到首个 token**：id 可能还没装上/刚坏掉，交给 manager 报
   * 「没有这个 mod（已装：…）」比在 CLI 这层猜更准。
   */
  const 首空白原文 = 原文.search(/\s/)
  const id = 候选[0] ?? (首空白原文 === -1 ? undefined : 原文.slice(0, 首空白原文))
  if (id === undefined) {
    d.回执(`没有这个 mod：${原文}（${MODS用法}）`)
    return
  }
  const 余 = 原文.slice(id.length).replace(/^\s+/, '')
  if (余 === '') {
    const 这个 = 声明.filter((m) => m.id === id)
    const 行 = 命令行s(这个)
    d.回执(行.length === 0 ? `${id} 没有注册命令` : [`${id} 的命令：`, ...行].join('\n'))
    return
  }
  const 首空白 = 余.search(/\s/)
  const 名 = 首空白 === -1 ? 余 : 余.slice(0, 首空白)
  // 分隔符吃掉一个空白，之后的原文原样交给命令（含连续空格）
  const 参数 = 首空白 === -1 ? '' : 余.slice(首空白 + 1)
  const r = await 命令面.run(id, 名, 参数)
  if (r.错误 !== undefined) {
    d.回执(`命令执行失败：${r.错误}`)
    return
  }
  d.回执(r.文本 !== undefined ? r.文本 : `已执行 ${id} · ${名}`)
}

export interface DispatchDeps {
  /** 面板那几条命令的接线（`panels.ts`）。 */
  面板: PanelActions
  /**
   * mod 命令面（`spec/mods.md` AC-32）：列表 + 执行。
   *
   * 可选：没有 mod 面的入口不传——`/mods` 要如实说「没有命令面」，不能列出一张点了就报错的表。
   */
  mods?: DispatchMods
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
    case 'mods': void 处理mods(args, d); return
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
