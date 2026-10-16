/**
 * 状态栏（spec/tui.md 刀14）：**分段 + 按宽度裁剪**，纯函数（着色与状态住在 `app.ts`）。
 *
 * 三件事在这里定死，因为它们都容易写成「看起来对」的假话：
 * ① **上下文占用 = 上一轮的 `promptTokens`**，不是累计值。累计 prompt 是**账单**（每轮都重发一遍历史，
 *    累计值一定是窗口的好几倍），而用户要知道的是**此刻的水位**——「还有多少余量、是不是该压缩了」。
 * ② **宽度要算显示列**（`text-width.ts`：中日韩/全角/emoji 各占两列）。按 `.length` 算会让中文行
 *    比屏幕上长一倍 ⇒ 在 80 列终端里折成两行，把输入区挤下去（ink 会把超宽的行硬折）。
 * ③ **装不下就从最低优先级丢**，而不是硬折：状态栏是一行**读数**，丢了「成本」比折行毁掉整个
 *    布局好得多。丢的次序是一份显式的优先级表（见 `statusLine`），不是「谁在右边谁先死」。
 */
import { clipToWidth, displayWidth } from './text-width.ts'
import { vim模式字样, type VimMode } from './vim.ts'

/** 状态栏要用到的全部素材（缺省 = 不显示那一段，**不显示 `0`**——那是另一句假话）。 */
export interface StatusInput {
  model: string
  /** 计划模式档（`spec/plan-mode.md`）：决定这一轮会不会写盘。 */
  plan: string
  /** 忙闲：`busy` + 本回合是否被中断过（`spec/agent-complete.md` G1）。 */
  busy: boolean
  interrupted: boolean
  /**
   * 上下文水位：`used` = **上一轮**的 `promptTokens`（见文件头①），`window` = 配置声明的窗口。
   * 还没跑过任何一轮 ⇒ 整段不出现（不是 `0/128k`）。
   */
  context?: { used: number; window: number }
  /** 本会话累计 token（账单，与上下文水位是两件事）。 */
  tokens: { prompt: number; completion: number }
  /** 上一轮耗时毫秒（`undefined` = 还没跑过）。 */
  lastMs?: number
  /** git 分支（`undefined` = 不是仓库/读不到——**不显示**，不是显示「未知」）。 */
  branch?: { name: string; changed: number; detached: boolean }
  /** 累计成本（**没配定价就不给**，`spec/pricing.md` 口径①：缺账不当 0）。 */
  cost?: { total: number; currency: string }
  /**
   * vim 模式的当前档（`spec/tui.md` 刀24；`undefined` = vim 没开 ⇒ 整段不出现）。
   * 它进**必留**段：普通态下敲字是命令、不进草稿——这一行不说，用户就是「敲了半天没反应」。
   */
  vim?: VimMode
}

/** 千位以上折成 `1.2k` / `12k` / `1.2M`（状态栏宽度是稀缺资源；精确值看 `/status`）。 */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n)
  const k = n / 1000
  if (k < 10) return `${k.toFixed(1)}k`
  // `999_999` 别写成 `1000k`（进位到 M 才对得上人的读法）
  if (k < 999.5) return `${Math.round(k)}k`
  return `${(n / 1_000_000).toFixed(1)}M`
}

/** 耗时：`850ms` / `3.4s` / `1m20s`。 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const 分 = Math.floor(ms / 60_000)
  return `${分}m${Math.round((ms % 60_000) / 1000)}s`
}

/** 百分比：窗口为 0（配置没给）时不显示；**超窗如实报 >100%**（那时正该被看见）。 */
export function formatPercent(used: number, window: number): string | undefined {
  if (window <= 0) return undefined
  return `${Math.round((used / window) * 100)}%`
}

function contextSegment(c: { used: number; window: number }): string {
  const 百分比 = formatPercent(c.used, c.window)
  const 水位 = `${formatTokens(c.used)}/${formatTokens(c.window)}`
  return 百分比 === undefined ? `ctx ${水位}` : `ctx ${水位} (${百分比})`
}

function costSegment(c: { total: number; currency: string }): string {
  const 数字 = c.total.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return c.currency === 'USD' ? `$${数字}` : `${c.currency} ${数字}`
}

/** 拼一段行（` · ` 分隔），并按**显示列宽**判长度。 */
function joinWidth(parts: readonly string[]): { text: string; width: number } {
  const text = parts.join(' · ')
  return { text, width: displayWidth(text) }
}

/**
 * 状态栏文本。`width` 缺省（拿不到终端宽度）⇒ 不裁剪，全给。
 *
 * 优先级（**从高到低**，装不下就从末尾丢）：
 * `模型`、`忙闲` → **必留**（「它是谁、它在跑吗」是这一行存在的理由）；vim 模式开着时
 * 前面还要加一段模式字样（`-- 普通 --` / `-- 插入 --`，刀24）——同样是「不看见就会误判」的那一类，故也在必留里；
 * 然后 `上下文水位` > `plan 档`（会不会写盘 > 花了多少）> `累计 token` > `分支` > `上轮耗时` > `成本`。
 */
export function statusLine(input: StatusInput, width?: number): string {
  const 忙闲 = input.busy ? (input.interrupted ? '已中断（再按 Ctrl+C 退出）' : '运行中') : '空闲'
  const 必留 = [...(input.vim === undefined ? [] : [vim模式字样(input.vim)]), input.model, 忙闲]
  const 可选: string[] = []
  if (input.context !== undefined) 可选.push(contextSegment(input.context))
  可选.push(`plan ${input.plan}`)
  可选.push(`↑${formatTokens(input.tokens.prompt)} ↓${formatTokens(input.tokens.completion)} tok`)
  if (input.branch !== undefined) {
    可选.push(`⎇ ${input.branch.detached ? '（游离 HEAD）' : input.branch.name}${input.branch.changed > 0 ? ` ±${input.branch.changed}` : ''}`)
  }
  if (input.lastMs !== undefined) 可选.push(`上轮 ${formatDuration(input.lastMs)}`)
  if (input.cost !== undefined) 可选.push(costSegment(input.cost))

  if (width === undefined) return joinWidth([...必留, ...可选]).text
  let 留 = 可选
  while (留.length > 0 && joinWidth([...必留, ...留]).width > width) 留 = 留.slice(0, -1)
  const 行 = joinWidth([...必留, ...留])
  return 行.width <= width ? 行.text : clipToWidth(行.text, width)
}
