/**
 * 状态栏（spec/tui.md 刀14）：**分段 + 按宽度裁剪**，纯函数（着色与状态住在 `app.ts`）。
 *
 * 三件事在这里定死，因为它们都容易写成「看起来对」的假话：
 * ① **上下文占用 = 上一次请求实测的 `promptTokens`**（一次请求，不是本轮累加）。累计 prompt 是**账单**
 *    （每轮都重发一遍历史，累计值一定是窗口的好几倍；一轮里每一步工具调用也是一次请求），
 *    而用户要知道的是**此刻的水位**——「还有多少余量、是不是该压缩了」。素材来自 core 的
 *    `RunOutput.contextTokens`（刀50 起；此前这里吃的是那个累加值，实机读出过 `ctx 318k/128k (249%)`）。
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
   * 上下文水位：`used` = **上一次请求**实测的 `promptTokens`（一次请求，不是本轮累加——见文件头①），
   * `window` = 配置声明的窗口。还没跑过任何一轮 ⇒ 整段不出现（不是 `0/128k`）。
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
   * **消息区滚到哪儿了**（刀80）。`undefined` = 在底部（吸底是常态，这一行不该多一个字）。
   *
   * 三个数都是**渲染行**（`bodyLines` 出来的那一份），不是消息条数：
   * `top` = 窗口顶那一行（0 基）、`height` = 当前可见行数、`total` = 消息区总行数。
   * 口径只有一份（`app.ts` 现算、`visibleBodyLines` 用的是同一对数）——两处各算一次迟早对不上，
   * 那时屏上会出现「读数说 12–33，画出来的却是另外 22 行」这种最难查的错。
   */
  scroll?: { top: number; height: number; total: number; 新?: number }
  /**
   * 正在跑的工具（刀85）：`bash` + 已跑多久；`count` 是**同时在跑几个**（刀89，`> 1` 时屏上
   * 先说个数）。工具执行期间屏上静止，这一格是「它还活着」的证据。
   */
  running?: { name: string; ms: number; count: number }
  /**
   * 本轮已经跑了多久（刀86）。**它进必留段**（拼在「运行中」后面），不是可选段——
   * 可选段装不下就被从尾部丢，而这一格的全部意义就是「一直都在」（等模型首 token、等下一轮、
   * 重试，这三段屏上没有任何别的动静）。忙时不报它 ⇒ 用户看到的是静态三个字「运行中」。
   */
  elapsed?: number
  /**
   * vim 模式的当前档（`spec/tui.md` 刀24；`undefined` = vim 没开 ⇒ 整段不出现）。
   * 它进**必留**段：普通态下敲字是命令、不进草稿——这一行不说，用户就是「敲了半天没反应」。
   */
  vim?: VimMode
  /**
   * 危险模式是否开着（`spec/tui.md` 刀62：`/danger` 改的就是它）。
   * `undefined`/`false` ⇒ 整段不出现（常态下这行不该多一个字）；开着时进**必留**段。
   */
  danger?: boolean
  /**
   * **还在跑的后台子代理**（刀73b）。`undefined`/空数组 ⇒ 整段不出现——**不显示 `0`**：
   * 常态下这行不该多一个字，而一个永远挂着的 `0` 会让人以为它坏了（同 `context` 的口径）。
   *
   * 它是「用户按 Ctrl+C 也打不断、屏上又看不见」的那类东西（`subagent(run_in_background)`
   * 一次返回就撒手），所以排位**紧跟忙闲**：`abc` 说这轮跑完了、后台却还有 3 个在烧钱，
   * 那是用户此刻最该知道的一件事。
   */
  background?: readonly { id: string; label?: string }[]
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
  return 百分比 === undefined ? 水位 : `${水位} (${百分比})`
}

function costSegment(c: { total: number; currency: string }): string {
  const 数字 = c.total.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return c.currency === 'USD' ? `$${数字}` : `${c.currency} ${数字}`
}

function branchSegment(b: { name: string; changed: number; detached: boolean }): string {
  return `${b.detached ? '（游离 HEAD）' : b.name}${b.changed > 0 ? ` ±${b.changed}` : ''}`
}

/**
 * 后台子代理那段（刀73b）：`↳2 后台`。`↳` 是刀73 给子执行体的字形（工具行/这里同一套语汇）。
 *
 * **只有一个的时候带上名字**（`↳ log-forensics`）：一个不说话的 `↳1` 会让人去翻 `task_list`；
 * 名字裁到 16 列（状态栏是稀缺资源，且这一段本来就能丢）。多个时**只报数**——把 3 个名字
 * 挤进一行会让这一行把上下文水位挤掉，而「谁在跑」有 `/status` 一条一个的地方。
 */
function backgroundSegment(agents: readonly { id: string; label?: string }[]): string {
  const n = agents.length
  const 名 = n === 1 ? agents[0]?.label?.replace(/\s+/g, ' ').trim() : undefined
  return 名 === undefined || 名 === '' ? `↳${n} 后台` : `↳ ${clipToWidth(名, 16)}`
}

/**
 * 消息区滚动读数（刀80）：`↕ 12–33/128`——**看得见的是第几到第几行、一共多少行**。
 *
 * 为什么需要它：alt screen 没有 scrollback（刀7 的取舍），所以「我滚到哪儿了、下面还有多少」
 * 在屏上**一个字都没有**——按两下 PgUp 之后，人只能靠记住刚才那一屏来找位置。同类实现的
 * 解法是让终端自己管滚动条，我们没有那个东西，就只能如实报两个行号。
 *
 * 为什么是行号不是百分比：百分比是**估算**（`top/total` 换个说法），而「下面还有 95 行」是
 * 可以直接换算成「再按几下」的事实。行号取 1 基（`top` 是 0 基内部坐标，屏上没人从 0 数）。
 */
export function scrollSegment(s: { top: number; height: number; total: number; 新?: number }): string {
  const 位 = `↕ ${s.top + 1}–${s.top + s.height}/${s.total}`
  // 刀84：走开之后下面又长出来多少行。只在真加了行时才缀上去（`新: 0` 不出现）——
  // 这一格本来只在「不在底部」时才有，再常驻一个 `新 0 行` 就是纯噪声。
  // 装不下时它跟着整行被从尾部丢（`statusLine` 的纪律），不会把 `↕` 那三个数挤掉。
  return s.新 !== undefined && s.新 > 0 ? `${位} · 新 ${s.新} 行` : 位
}

/**
 * 正在跑的工具（刀85）：`⏱ bash 3.4s`。
 *
 * 时间用 `formatDuration`（与「上轮 3.4s」同一个印法）：两个时间读数印成两种样子，
 * 用户会以为是两种量（本仓刀43 的老账）。工具名按 16 列裁——`mcp__very-long-server__tool`
 * 这种名字会把整行吃掉，而这一段不是必留项。
 */
export function runningToolSegment(r: { name: string; ms: number; count: number }): string {
  // 多个并行时先说个数（刀89）：`⏱ 3 个 · bash 12.0s`——耗时是**最久的那个**的（见
  // `runningToolReadout` 的理由）。单个时保持老文案，不为「1 个」多印两个字。
  const 头 = r.count > 1 ? `⏱ ${r.count} 个 · ` : '⏱ '
  return `${头}${clipToWidth(r.name, 16)} ${formatDuration(r.ms)}`
}

/**
 * 这几段的**文案口径**（刀43）：`/status` 面板也读这一份。
 *
 * 为什么必须同一份：状态栏是「装不下就从尾部丢」的一行读数（见文件头③），窄终端下分支/耗时/成本
 * 会**一个都看不见**；面板就是它们的去处。两处各写一遍数字格式，迟早会漂成两种说法（同一个成本
 * 一边 `$0.0123` 一边 `$0.012`），那时用户面对的是「两个都不像假话」的局面。
 * 小前缀（`ctx` / `⎇`）留在 `statusLine` 那一侧：面板每行已经有 label，再带一个记号是噪声。
 */
export const 状态段文案 = { context: contextSegment, cost: costSegment, branch: branchSegment, background: backgroundSegment }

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
 * 危险模式（`spec/tui.md` 刀62）同理：**审查被绕过**这件事不摆在屏上，用户会以为刚才那几刀还在被审。
 * 然后 `后台子代理`（刀73b：这轮结束了但还有东西在烧钱）> `上下文水位` > `plan 档`（会不会写盘 > 花了多少）
 * > `累计 token` > `分支` > `上轮耗时` > `成本`。
 *
 * **丢掉的读数有去处**（刀43）：`/status` 面板读**同一份素材**、把它们一条不少地列出来（`sessions.ts`
 * 的 `statusItems`）。此前 46–80 列终端里分支/耗时/成本是**静默消失**的，而面板里也没有 ⇒ 那几项
 * 等于这条命令不存在（`/cost` 只给账、`/context` 只给水位）。
 */
export function statusLine(input: StatusInput, width?: number): string {
  // 中断标记要**留到下一轮**（刀62 顺带）：只写在「还在收尾」的那几帧里，等于几乎看不见——
  // 中断与回合收尾之间常常只隔几毫秒（React 一合并就再也画不出来），用户看到的是「按了 Ctrl+C，屏上什么都没变」。
  const 忙闲 = input.interrupted
    ? (input.busy ? '已中断（再按 Ctrl+C 退出）' : '已中断')
    // 忙时把「已经跑了多久」拼进来（刀86）：它不是可选段，所以任何宽度下都在。
    // 中断态不走这里：那时该说的是「再按一次退出」，不是「跑了 42 秒」。
    : (input.busy ? (input.elapsed === undefined ? '运行中' : `运行中 ${formatDuration(input.elapsed)}`) : '空闲')
  const 必留 = [
    ...(input.danger === true ? ['⚠ 危险'] : []),
    ...(input.vim === undefined ? [] : [vim模式字样(input.vim)]),
    input.model,
    忙闲,
  ]
  const 可选: string[] = []
  // 滚动位置**最先**（刀80）：它只在「你刚滚过」时才存在，那一刻这一行最该回答的就是
  // 「你现在看的是第几行」——而其余读数（水位/plan/token/分支）此时一个字没变，
  // 窄屏上把它们挤掉换这一格是划算的（「从这里往下还有多少」直接决定再按几下）。
  const 滚动全档 = input.scroll === undefined ? undefined : scrollSegment(input.scroll)
  if (滚动全档 !== undefined) 可选.push(滚动全档)
  // 正在跑的工具（刀85）：排在 `↕` 之后、后台之前——「在跑什么、跑了多久」与「我在第几行」
  // 是同一档的当下事实（都与「现在」有关），后台子代理答的是「这轮结束了但还有东西在烧」。
  if (input.running !== undefined) 可选.push(runningToolSegment(input.running))
  // 后台子代理**最先**（见 `StatusInput.background` 的理由）：它是「这轮结束了但还有东西在跑」
  if (input.background !== undefined && input.background.length > 0) 可选.push(backgroundSegment(input.background))
  if (input.context !== undefined) 可选.push(`ctx ${contextSegment(input.context)}`)
  可选.push(`plan ${input.plan}`)
  可选.push(`↑${formatTokens(input.tokens.prompt)} ↓${formatTokens(input.tokens.completion)} tok`)
  if (input.branch !== undefined) 可选.push(`⎇ ${branchSegment(input.branch)}`)
  if (input.lastMs !== undefined) 可选.push(`上轮 ${formatDuration(input.lastMs)}`)
  if (input.cost !== undefined) 可选.push(costSegment(input.cost))

  if (width === undefined) return joinWidth([...必留, ...可选]).text
  let 留 = 可选
  let 滚动降过档 = false
  while (留.length > 0 && joinWidth([...必留, ...留]).width > width) {
    // 刀84：滚动读数在**丢自己之前先退一档**——把「新 N 行」摘掉、留下 `↕ 12–33/128`。
    // 不这么做的后果是实测到的：宽度刚好等于「必留 + 三个行号」时，多出来的几个字会让
    // 整段（连行号一起）被丢掉，而刀80 的纪律恰恰是「窄屏先丢别的段、留下这一格」。
    if (!滚动降过档 && input.scroll !== undefined && input.scroll.新 !== undefined) {
      滚动降过档 = true
      const 降档 = scrollSegment({ ...input.scroll, 新: undefined })
      留 = 留.map((x) => (x === 滚动全档 ? 降档 : x))
      continue
    }
    留 = 留.slice(0, -1)
  }
  const 行 = joinWidth([...必留, ...留])
  return 行.width <= width ? 行.text : clipToWidth(行.text, width)
}
