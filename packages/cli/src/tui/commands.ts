/**
 * TUI 斜杠命令（spec/tui.md 刀9）：**纯注册表 + 纯过滤/解析**，不碰 React、不碰会话。
 *
 * 为什么先要「纯」：命令的**可用面**要与**执行面**分开——同类 TUI 里命令表都是声明式的
 * （`wave-agent` `constants/commands.ts:3-131`、`dsh-TUI` `commands.ts:55-125`、
 * `kimi-code` `registry.ts:147-459` 带 availability 门控），执行才用到会话。
 * 这样「有哪些命令」「输入 `/co` 命中什么」都能单测，不必起一整个 TUI。
 *
 * **只在真的能执行时才登记**（`kimi-code` 的 availability 门控精神）：命令表里没有僵尸条目——
 * 列出来却回一句「未实现」比不列更糟（用户会以为坏了）。`/model` 在刀16（模型选择器，真闭环）
 * 就登记；`/new` `/resume` 在刀17b、`/fork` 在刀17c、`/rewind` 在刀17d（换会话 / 回退真的闭环）登记；
 * `/compact` 在刀17e（真压缩闭环 + reclaim 闸如实回报）登记；`/theme` 在刀19（主题真的能换、写进设置）登记；
 * `/cost` `/context` 在刀25（读数真的读得出来：日志派生 + 与 `daluo usage` 同一份口径）登记；
 * `/vim` 在刀24（两态按键真的闭环、偏好写进设置）登记；
 * `/export` 在刀26（真落盘 + 不覆盖 + 回执说清它**不是**字节备份）登记——**到此命令表没有待做的了**。
 */
import { 技能提示词Of } from '@daluo/core/internal'
import { GUTTER } from './layout.ts'
import { wrapToWidth } from './text-width.ts'

/** 一条命令的声明面。 */
export interface SlashCommand {
  /** 命令名（不含 `/`）。 */
  name: string
  /** 用法里的参数占位（`/help` 这种无参的留空）。 */
  args?: string
  /** 一句话说明（补全列表与 `/help` 都用它）。 */
  describe: string
}

/** 命令表（按字母序——补全列表稳定，测试与截图都不会因顺序漂移）。 */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: 'allow-dir', args: '[路径] [--save] | rm <序号>', describe: '加/撤一个只读根目录（read/grep 能读它，write 仍拒；--save 写进设置；不带参数看清单与来源）' },
  { name: 'clear', describe: '清空消息区（会话日志不受影响）' },
  { name: 'compact', describe: '压缩会话历史（发给模型的那份；屏上对话与日志事件都不动）' },
  { name: 'context', describe: '上下文读数：窗口 / 当前压力 / 上一轮实测 / 压缩保留窗口（只读面板，读会话日志）' },
  // 刀76：屏上拖选只够这一屏（alt screen 没 scrollback、鼠标上报还抢拖动），按内容复制才够用
  // （刀94 补：拖选**看得见**、成功后静默写剪贴板；屏上不再刷「已复制 N 字」那种行）
  { name: 'copy', args: '[<倒数第几条>|code|all]', describe: '复制内容到系统剪贴板：最后一条回复 / 倒数第几条 / 代码块 / 整份转写' },
  // 描述要与旁边那些**一样长**：帮助面板一行一条，长了就折行，把下面的键位表顶出首屏（刀62）
  { name: 'danger', args: '[on|off]', describe: '危险模式：绕过 Guardian 审查、档位钉 danger-full（本会话，要先确认）' },
  { name: 'cost', describe: '本会话花销：按模型拆的费用 / 累计 token / 轮次（只读面板；没配定价就只报 token）' },
  { name: 'exit', describe: '收尾退出（与空闲时按 Ctrl+C 同路）' },
  { name: 'export', args: '[路径]', describe: '把本会话转写成 Markdown 落盘（省略路径 = .daluo/exports/；不覆盖既有文件）' },
  // 命令面（`spec/message-feedback.md`）：批阅产物落进会话真相，但**不进模型历史**、不改任何执行路径
  { name: 'feedback', args: '<+|-|备注…>', describe: '给最后一条回复记好评/差评（+ / -），或把一句备注记在本会话上' },
  { name: 'fork', args: '[seq]', describe: '从本会话分叉出新会话并切过去（省略 seq = 整个会话；给了就截至那条）' },
  { name: 'help', describe: '键位与命令一览' },
  // 刀75：挖掘**本工作区**会话日志里反复出现的硬失败。刻意是只读面板——写回 AGENTS.md 是另一件事
  { name: 'lessons', describe: '从会话日志里挖反复踩的坑；回车采纳一条，写进本仓规范的生成块（可回滚）' },
  { name: 'model', describe: '切换本会话的模型（落进会话日志，下一轮起生效）' },
  { name: 'mods', args: '<mod> <名称> [参数…]', describe: '插件命令面：不带参数列出；带了就执行（与 mod 面板里的控件是两条入口）' },
  { name: 'new', describe: '开一个新会话（当前这个留在日志里，可用 /resume 回来）' },
  { name: 'permissions', args: '[rm <序号>|revoke <工具>]', describe: '看现在什么不被问：设置里的规则 + 本会话授予（删一条 / 撤一个）' },
  { name: 'rename', args: '<新名字>', describe: '给本会话起个名字（落进会话日志，daluo ls 里按它显示）' },
  { name: 'resume', describe: '切到历史会话（列 .daluo/sessions 里的会话，Enter 切过去）' },
  { name: 'rewind', args: '[seq]', describe: '把对话与工作区文件一起退回某一刻（源会话一个字不改；省略 seq 会列出可回的位置）' },
  { name: 'status', describe: '模型 / 计划档 / 水位 / token / 耗时 / 分支 / 成本 + 会话与日志位置（只读面板；状态栏装不下而丢掉的读数在这儿）' },
  { name: 'theme', args: '[system|dark|light]', describe: '主题：跟随终端 / 深色 / 浅色（写进设置，与网页端同一份偏好）' },
  { name: 'vim', args: '[on|off]', describe: 'vim 按键模式：输入区分「普通/插入」两态（不带参数就切换；写进设置）' },
]

/** 键位表（刀11 的帮助面板与 `/help` **共用这一份**，不抄两处）。 */
export const KEY_BINDINGS: readonly { keys: string; action: string }[] = [
  { keys: 'Enter', action: '提交（折叠的粘贴块在此展开后发出）' },
  { keys: 'Alt+Enter / Ctrl+J', action: '输入区换行' },
  { keys: '↑ / ↓', action: '编辑区内走光标；到头则翻输入历史；模态面板（/model、/resume、/rewind、/theme、/status）里移动候选' },
  { keys: '← / →', action: '光标移动（可跨行）' },
  { keys: 'PgUp / PgDn', action: '消息区整页上下；模态面板里翻一屏候选' },
  { keys: '滚轮 / 触控板', action: '消息区一格 3 行（帮助面板与模态面板里滚它们自己）' },
  { keys: '左键拖选 / 双击', action: '拖选消息区文字（松开后仍高亮，Esc 取消）；双击选整词；滚过去的用 /copy' },
  { keys: 'Ctrl+U / Ctrl+D', action: '输入非空：删到行首 / 前向删除；为空：消息区半页' },
  { keys: 'Ctrl+A / Ctrl+E', action: '行首 / 行尾' },
  { keys: 'Ctrl+K / Ctrl+W', action: '删到行尾 / 删前一个词' },
  { keys: 'Ctrl+Z / Ctrl+- / Ctrl+Y', action: '撤销 / 撤销 / 重做（外部编辑器改完也能撤回去）' },
  { keys: 'Ctrl+G', action: '把草稿交给 `$VISUAL` / `$EDITOR` 编辑（终端交给它，回来采纳；没设编辑器就不兜底 vi）' },
  { keys: 'Ctrl+S', action: '暂存草稿：输入区与暂存槽对调（槽空 = 收进去、输入区空 = 取回来、两边都有 = 换过来）' },
  { keys: 'Tab', action: '补全当前高亮的命令或文件' },
  { keys: 'Ctrl+R', action: '反向搜索输入历史（Enter 采纳、Esc 取消、↑↓ 更早/更近）' },
  { keys: 'Ctrl+O', action: '折叠的正文 / 思维链：全展开 → 全折叠，否则全展开（工具卡按 5 行折、思维链按 3 行，折起时写明还剩几行）' },
  { keys: 'Esc', action: '关补全列表 / 关模态面板（不落任何事件）/ 关帮助面板 / 退出搜索；都没有时清空输入' },
  { keys: '?', action: '开/关帮助面板（只认空输入；有草稿时照常打出一个 ?）' },
  { keys: '!', action: '本机命令（`!git status`）：整行走本机 shell——不进模型、也不进会话日志' },
  { keys: 'Ctrl+C', action: '回合中中断；空闲（或连按两次）收尾退出；模态面板里先只关面板' },
  { keys: 'vim 模式（`/vim`）', action: 'Esc 回普通态、i/a/I/A/o/O 回插入态；普通态里 hjkl/wbe/0^$/gg/G 移动，dw/cw/yy/dd/x/r/p/u/. 编辑，f/t/;/, 查找，iw/aw/"/( 一类文本对象；当前档写在状态栏最左边' },
]

/**
 * 输入是否是「正在敲命令」：以 `/` 开头、且**还没进入参数**（不含空白）。
 * 一进参数就不该再弹补全（`/status now` 不是在找命令）。
 */
export function isCommandInput(text: string): boolean {
  return text.startsWith('/') && !/\s/.test(text)
}

/** 当前输入对应的命令名（去掉前导 `/`）；不是命令输入则 null。 */
export function commandName(text: string): string | null {
  return isCommandInput(text) ? text.slice(1) : null
}

/**
 * 过滤候选：前缀命中优先，其次「名字里含」；**前缀命中排在包含命中之前**
 * （`/co` 想要 `clear` 而不是 `exit`）。空输入（刚敲下 `/`）⇒ 全表。
 */
export function filterCommands(text: string, 额外: readonly SlashCommand[] = []): SlashCommand[] {
  const q = commandName(text)
  if (q === null) return []
  // 技能命令（`spec/builtin-skills.md` §2）作为**额外候选**并进来：宿主命令同名时不重复（宿主优先）。
  const 全部 = [...SLASH_COMMANDS, ...额外.filter((c) => !SLASH_COMMANDS.some((h) => h.name === c.name))]
  const lower = q.toLowerCase()
  if (!lower) return [...全部]
  const starts = 全部.filter((c) => c.name.startsWith(lower))
  const contains = 全部.filter((c) => !c.name.startsWith(lower) && c.name.includes(lower))
  return [...starts, ...contains]
}

/**
 * 解析要执行的命令：`'/clear'` → `{name:'clear', args:''}`；
 * 不是命令（不以 `/` 开头）→ null。命令名大小写不敏感，参数原样保留。
 */
export function parseCommand(text: string): { name: string; args: string } | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const body = trimmed.slice(1)
  const sp = body.search(/\s/)
  const name = (sp < 0 ? body : body.slice(0, sp)).toLowerCase()
  if (!name) return null
  return { name, args: sp < 0 ? '' : body.slice(sp).trim() }
}

/** 命令名是否在表内（执行前校验——表外的名字要给出「没有这条」而不是静默）。 */
export function isKnownCommand(name: string): boolean {
  return SLASH_COMMANDS.some((c) => c.name === name)
}

/**
 * 命令名**怎么理解**（刀51）：精确命中 > 唯一前缀 > 歧义 > 没有这条。
 *
 * 为什么要有它：用户实机敲 `/r` 想 resume，得到的是一句「没有 /r 这条命令」——而 `/r` 明明
 * 指向三个以 r 开头的命令（`rename` / `resume` / `rewind`）。补全列表在输入时确实列了这三条，
 * 但**回车那一刻列表就关了**，于是「有候选」这件事在报错里一个字都没有。同类工具
 * （`claudecode` / `codex`）都接受唯一前缀，歧义时点名候选。
 *
 * 三条边界：
 * ① **精确命中优先**（将来若真有一条命令叫 `r`，它不会被前缀规则抢走）；
 * ② **只在前缀唯一时才当作它**：歧义绝不猜——`/re` 猜 `resume` 会把「想 rename 的人」送去换会话，
 *    那是比报错更糟的静默错误；
 * ③ 大小写不敏感（与 `parseCommand` 同一口径）。
 */
export type CommandLookup =
  | { kind: 'exact' | 'prefix'; name: string }
  | { kind: 'ambiguous'; candidates: string[] }
  | { kind: 'none' }

export function lookupCommand(name: string): CommandLookup {
  const lower = name.toLowerCase()
  if (lower === '') return { kind: 'none' }
  if (SLASH_COMMANDS.some((c) => c.name === lower)) return { kind: 'exact', name: lower }
  const 候选 = SLASH_COMMANDS.filter((c) => c.name.startsWith(lower)).map((c) => c.name)
  if (候选.length === 1) return { kind: 'prefix', name: 候选[0]! }
  if (候选.length > 1) return { kind: 'ambiguous', candidates: 候选 }
  return { kind: 'none' }
}

/**
 * `/help` 与帮助面板共用的正文（纯数据，便于断言）。
 *
 * 给了 `内容宽` 就**按宽折行**（刀29）：帮助是**文档**——宁可折也不裁（裁掉尾巴等于把一句操作
 * 说明答成半句话）；但折行必须发生在**进窗口之前**，`panelWindow` 的「上面/下面还有几行」是按
 * 行数算的，留给渲染层去折会让状态栏的读数与屏上对不上（`overlay-keys` 的滚动上限也读同一个行数）。
 * 续行缩进到条目正文的**再下一格**（`GUTTER * 2` = 4）：这样「这是上一条的继续」一眼看得出
 * ——此前原样交给 ink 折，续行只补盒的边距、不补条目自己的缩进，续行**比条目还浅**，
 * 看着像凭空多出来几条命令（80 列实帧量到）。
 *
 * 不给宽度 ⇒ 原样返回一行一条（纯数据用：单测、`/help` 之外想拿原文的调用方）。
 * **两条路都带宽**（刀41）：`?` 面板用 `内容宽`，打印版 `/help` 用 `内容宽 - 标记宽`——宽度不同
 * 是因为消息区那一条还要先挂上 `· ` / 续行位；给对了，渲染层那道折行就成了空操作。
 */
export function helpLines(内容宽?: number): string[] {
  const 缩进 = ' '.repeat(GUTTER)
  const 命令 = SLASH_COMMANDS.map((c) => `${缩进}/${c.name}${c.args ? ` ${c.args}` : ''}  —  ${c.describe}`)
  const 键位 = KEY_BINDINGS.map((k) => `${缩进}${k.keys}  —  ${k.action}`)
  // 前缀这一行（刀51）：不写出来，用户就不知道 `/res` 能当 `/resume` 用——实机上他敲了 `/r`，
  // 得到一句「没有 /r 这条命令」，于是以为 resume 功能不存在。放在**命令表末尾**（读完表才需要这条通则）。
  const 通则 = `${缩进}（命令名可只打前缀：唯一时直接执行，如 \`/res\` = \`/resume\`；不唯一时点名候选）`
  const 行 = ['命令：', ...命令, 通则, '', '键位：', ...键位]
  return 内容宽 === undefined ? 行 : 行.flatMap((l) => wrapToWidth(l, 内容宽, GUTTER * 2))
}

/**
 * 技能斜杠行的**改写**（`spec/builtin-skills.md` §2）：`/code-review --fix` → 一句让模型调用该技能的提示词。
 *
 * 返回 `undefined` = 不是技能行（交给宿主动作/普通输入）。**宿主命令优先**：`/model` 这类即使有同名技能
 * 也不改写——用户敲 `/model` 期望换模型。
 */
export function 技能斜杠改写(text: string, 技能名们: readonly string[]): string | undefined {
  const cmd = parseCommand(text)
  if (cmd === null) return undefined
  if (!技能名们.includes(cmd.name)) return undefined
  if (lookupCommand(cmd.name).kind !== 'none') return undefined
  return 技能提示词Of(cmd.name, cmd.args)
}
