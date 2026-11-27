/**
 * daluo TUI 屏幕模型与纯渲染（B2，自研零依赖）。
 * claudecode/dsh 语义对齐的精简形态：固定 header + 可滚动消息流 + 流式 assistant 尾 + 底部输入行 + footer。
 * 纯数据 + 纯函数（renderLines / visibleBodyLines 可单测）；渲染层不碰真实 tty。
 *
 * 滚动（spec/tui.md 刀1）：消息区（bodyLines）与底部输入/footer 分离——只滚动消息区。
 * 吸底用 `follow`：true = 跟随最新；用户上滚 → false 并锚定 `scrollTop`（绝对位置），
 * 新内容不推动视口（claudecode `stickyScroll` 语义）；滚回底部自动恢复 follow。
 *
 * markdown（spec/tui.md 刀2）：assistant 完成后整块走 markdown→ANSI（tui/markdown.ts）；
 * 流式中保持纯文本（逐 delta 重渲染太贵，完成时一次性美化）。
 *
 * **条目的栅格**（刀18）：每种条目 = **标记列**（`❯ `/`● `/`✓ `，见 `layout.ts` 的 `GLYPH`）+ 正文。
 * 正文一律从第 3 列起，条目之间留一行空隙——版式的全部麻烦此前都出在「每条各有一套左边距」上
 * （实帧：用户 0 列、助手 2 列、卡片正文 4 列，四条边距互相跳）。
 */
import chalk from 'chalk'
import { renderMarkdownToAnsiWithWrap, splitStableBlocks } from './markdown.ts'
import { contentLines, foldRows, FOLD_MORE_PREFIX, toolCardRows, type ToolCardRow, type ToolLineKind } from './tool-card.ts'
import { CARD_RULE, CONTINUATION, GLYPH, mark, 折行, 挂标, 挂标带图 } from './layout.ts'
import { welcomeLines } from './welcome.ts'
import { displayWidth } from './text-width.ts'
import type { ToolEventAgent } from './app-types.ts'
import { DARK, 染色, type Theme, type ThemeSlots } from './theme.ts'

/**
 * 折一段**正文**（刀30）：`可用` 是这一段自己的可用列数；不给 / 装得下 ⇒ **原样一行**
 * （`bodyLines(m)` 的老调用方——headless 渲染、绝大多数单测——因此一个字都不变）。
 *
 * **为什么在这里折、而不是交给 ink**（80 列实帧量到的两处）：超出盒宽的行由 ink 折，而 ink 的续行
 * **不补正文自己的缩进**（也不补盒的 padding）——实帧里卡片正文的续行落到了**第 0 列**（页边距都被
 * 吃掉了）、用户长句的续行落到第 2 列（看着像新起一条没有标记的条目）。折在**拼标记之前**
 * 就没有这个问题：每一行都是我们自己按档位拼出来的。
 */

/**
 * markdown 渲染缓存：已完成的 assistant 文本固定，按 `主题 + 宽 + 文本` LRU memo（容量上限、逐条淘汰；借 dsh-TUI「不整体 clear() 防长会话卡顿」）。
 *
 * `宽` 必须进键（刀31）：markdown 现在是**按宽折行**渲出来的，同一段文本在 80 列与 100 列下是两份
 * 不同的 ANSI；不把宽进键就会把上一档宽的折行结果端到别的宽度上去（终端 resize 一下就露）。
 */
const MD_CACHE_MAX = 200
const mdCache = new Map<string, { ansi: string; 折了: boolean[] }>()
function renderMd(text: string, 主题: Theme, 宽?: number): { ansi: string; 折了: boolean[] } {
  // 缓存键**含主题名**：换了主题还按旧键命中就会把上一套颜色的 ANSI 直接端上屏
  // （判据：同一段正文在浅色主题下重渲，颜色跟着变——`tui.test.ts`）
  const key = `${主题.name}\u0000${宽 ?? ''}\u0000${text}`
  const hit = mdCache.get(key)
  if (hit !== undefined) {
    mdCache.delete(key); mdCache.set(key, hit) // LRU：命中移到末尾
    return hit
  }
  const out = renderMarkdownToAnsiWithWrap(text, 主题, 宽)
  if (mdCache.size >= MD_CACHE_MAX) {
    const oldest = mdCache.keys().next().value
    if (oldest !== undefined) mdCache.delete(oldest)
  }
  mdCache.set(key, out)
  return out
}

/** 把渲染后的 markdown ANSI 切行：**首行挂助手标记**、续行缩进到正文列（`layout.ts` 的栅格）。 */
/** 一「块」渲染产物：行 + **折行位图**（`折了[i] === true` ⇒ 第 i+1 行是第 i 行折出来的）。 */
interface 行块 {
  行s: string[]
  折了: boolean[]
}

/**
 * markdown 的 ANSI 串 → 行（带**折行位图**，`U-02` 阶段 2）。
 *
 * 续行哨兵由 `markdown.ts` 的 `折` 打上；它可能被下游前缀挤到**行中间**，所以判定是
 * 「这一行里出现哨兵」，剥除是删除该字符（不是去掉首字符）。
 */
function mdBlockLines(输入: { ansi: string; 折了: boolean[] }): 行块 {
  const { ansi } = 输入
  const 行: string[] = []
  /** `是续[i]` = 原始第 i 行是折出来的续行（哨兵在它里面）。 */
  let 挂过 = false
  for (const l of ansi.split('\n')) {
    if (l === '') { 行.push(''); continue }
    行.push(`${挂过 ? CONTINUATION : mark(GLYPH.assistant)}${l}`)
    挂过 = true
  }
  // markdown 层的位图与这里的行**一一对应**（空行也占一行 ⇒ 同长）
  return { 行s: 行, 折了: 输入.折了.length === 行.length ? 输入.折了 : 行.map(() => false) }
}

/** 工具执行状态（spec/tui.md 刀3）：running 进行中，ok/fail 终态。 */
export type ToolStatus = 'running' | 'ok' | 'fail'

/** 思维链折叠后显示几行（刀15）：比工具卡（5 行）更少——它是**过程**，默认少占屏。 */
export const REASONING_FOLD_LINES = 3

export interface TuiEntry {
  role: 'user' | 'assistant' | 'tool' | 'system' | 'reasoning'
  text: string
  running?: boolean
  /** tool 行结构化字段（刀3）：`toolId` 用于 call/result 配对就地更新状态。 */
  toolId?: string
  toolName?: string
  toolSummary?: string
  toolStatus?: ToolStatus
  /**
   * 这次调用**什么时候起的**（刀85，`Date.now()` 毫秒）。
   *
   * 只有状态栏的「⏱ bash 3.4s」用它：工具执行期间屏上每个字都不动（正文不流、字形是静态的 `◌`），
   * 一个跑了两分钟的 `npm test` 和一个卡死的调用看起来一模一样。数字在跳 = 它还活着。
   * **不进 `bodyLines`**（那会每秒让渲染缓存失效、长会话全量重折行）；缺省 = 不报耗时（旧数据/别的宿主）。
   */
  toolStartedAt?: number
  /** 工具结果正文预览（刀13）：core 侧 `previewOf` 已裁过（头+省略标记+尾），壳只折叠与着色。 */
  toolPreview?: string
  /**
   * 工具结果的**结构化摘要**（`X-01`）：有它就先铺一行结论（`exit 0 · 42 行输出`），正文照旧在下面。
   * 缺省 ⇒ 与改动前逐字一致（零回归）。
   */
  toolDataSummary?: string
  /** 该卡片正文是否展开（刀13，`Ctrl+O` 切换）；缺省 = 折叠。 */
  toolExpanded?: boolean
  /** 思维链是否展开（刀15，同一把 `Ctrl+O`）；缺省 = 折叠。 */
  reasoningExpanded?: boolean
}

/**
 * 一个**在跑的子执行体**的活动读数（2026-11-25，对齐 claudecode 输入框下方那块面板）。
 *
 * 主面板不再画子执行体的工具卡（见 `pushToolCall`），但「它在干什么、烧了多少 token」不能没有
 * 地方看：这一条就是那块地方。按 `id`（子会话 id）聚合——一次子运行只有一行。
 */
export interface AgentActivity {
  id: string
  kind: 'subagent' | 'verify' | 'teammate' | 'workflow-node'
  label?: string
  /** 哪一次工具调用派的（父卡收尾时据此撤行；没有就等整轮结束撤）。 */
  parentCallId?: string
  /** 已经跑了几个工具调用。 */
  count: number
  /** 最新那个工具名（一行里「它在干什么」）。 */
  latest: string
  /** 第一次见到它的时刻（算耗时）。 */
  startedAt: number
  promptTokens: number
  completionTokens: number
}

export interface TuiModel {
  header: string
  footer: string
  entries: TuiEntry[]
  /** 在跑的子执行体（2026-11-25）：一行一个，输入框上方的活动面板画它。 */
  agents: AgentActivity[]
  /** 进行中 assistant 流式增量（未落地，逐 delta 累积，仅整段显示由渲染端处理）。 */
  streamTail: string
  /** 底部输入行内容。 */
  input: string
  /** 忙碌（运行中，输入锁定）。 */
  busy: boolean
  /** 吸底（默认 true）：新内容自动跟随。用户上滚即 false——锁定当前阅读位置。 */
  follow: boolean
  /** 距顶滚动行数（仅 follow=false 时生效）：绝对锚定，故新内容不推动视口。 */
  scrollTop: number
  /**
   * 离开底部那一刻消息区的**总行数**（刀84）：`undefined` = 在底部、没有「新内容」这回事。
   *
   * 有了它才算得出「你走开之后下面又长出来多少行」：`总 - detachedTotal`。没有它的后果不是
   * 「难看」，是**用户翻着历史时模型一直在说话而他一个字都不知道**——`↕ 12–33/128` 的分母在涨，
   * 可没人盯着数字变（刀80 只答「你在第几屏」，不答「又来了多少」）。
   * 锚点是**走开那一刻**，不是每次滚动那一刻：离开着的时候再滚，锚点不动。
   */
  detachedTotal?: number
  /**
   * 首屏卡片的落款素材（刀55）：`<家>/<模型> · <短路径> · v<版本>`，壳拼好放进来。
   *
   * **不是会话事实**（不落日志、不进 `/status`）：模型会中途换、cwd 是启动时的，壳每帧重算即可。
   * 空串/缺省 = 不画落款（同「没量到就不显示」的口径）。
   */
  身份?: string
  message?: string
}

export function emptyTui(header = ''): TuiModel {
  return { header, footer: '', entries: [], agents: [], streamTail: '', input: '', busy: false, follow: true, scrollTop: 0 }
}

/**
 * 用户提交：记录 user 条目、清输入、进入 busy，并回吸底。
 *
 * **`entries` 一律换新数组/新对象**（本文件从刀70 起全体遵守）：渲染缓存按**引用**认「内容变没变」，
 * 原地 `push`/`+= ` 会让引用不变而内容变了——缓存就会把上一帧的行端出来（屏上少内容、且查不出原因）。
 */
export function submitUser(model: TuiModel, text: string): TuiModel {
  return { ...model, input: '', busy: true, follow: true, scrollTop: 0, entries: [...model.entries, { role: 'user', text }] }
}

/** 流式增量：累积 streamTail；收到完整行即固化进当前 assistant 草稿（整行显示，claudecode 同语义）。 */
export function applyStreamDelta(model: TuiModel, delta: string): TuiModel {
  const tail = model.streamTail + delta
  const nl = tail.lastIndexOf('\n')
  if (nl < 0) return { ...model, streamTail: tail }
  const complete = tail.slice(0, nl + 1)
  const streamTail = tail.slice(nl + 1)
  const last = model.entries[model.entries.length - 1]
  if (last !== undefined && last.role === 'assistant' && last.running) {
    // 只换尾部那一条：前缀的条目对象保持原引用 ⇒ 条目级渲染缓存只对这一条失效
    const 换 = { ...last, text: last.text + complete }
    return { ...model, streamTail, entries: [...model.entries.slice(0, -1), 换] }
  }
  return { ...model, streamTail, entries: [...model.entries, { role: 'assistant', text: complete, running: true }] }
}

/**
 * 思维链增量（刀15）：累积到**尾部那条 running 的思维链**（没有就开一条）。
 *
 * 自成一类条目（`role: 'reasoning'`），**不并进正文**——它是「看着它在想」，不是答案的一部分；
 * core 侧同样只把它放进流式载荷（`spec/llm-transport.md` 决策 Q1：reasoning 不是会话真相，
 * 不落日志、不为它改事件契约）。空增量 ⇒ 原样返回（不凭空开一个空块）。
 */
export function applyReasoningDelta(model: TuiModel, delta: string): TuiModel {
  if (delta === '') return model
  const last = model.entries[model.entries.length - 1]
  if (last !== undefined && last.role === 'reasoning' && last.running) {
    return { ...model, entries: [...model.entries.slice(0, -1), { ...last, text: last.text + delta }] }
  }
  const 新: TuiEntry = { role: 'reasoning', text: delta, running: true }
  // 正落到「刚写完的正文草稿」之后时**插在它前面**：思维链总是先于答案。真流式天然是这个次序
  // （reasoning 增量先来），而一次性响应（非 SSE 的 JSON）是「正文先、reasoning 后」一次到齐——
  // 不插的话屏上就成了「答案在上、思考在下」。有工具卡隔着（跨轮）就照常追加：那是新一轮。
  if (last !== undefined && last.role === 'assistant' && last.running) {
    const 头 = model.entries.slice(0, -1)
    return { ...model, entries: [...头, 新, last] }
  }
  return { ...model, entries: [...model.entries, 新] }
}

/** assistant 完成：把残留半行并入草稿（若有）、清尾、标完成；reply 兜底。 */
export function finishAssistant(model: TuiModel, reply: string): TuiModel {
  const tail = model.streamTail
  // 这一轮里所有「还在写」的块一起收盘：思维链（刀15）+ **正文**。正文会被工具调用切断成好几段
  // （`固化流式尾` 在工具边界把残尾固化成一条 running 草稿），只收盘最后一条的话，前面那几段会
  // 永远停在「正在流式」上——渲染每帧按未稳定尾部重排，状态也是假的（这一轮的话早说完了）。
  // 原地 `e.running = false` 会让「内容变了、引用没变」⇒ 缓存端出上一帧（刀70）。
  const 收过 = model.entries.map((e) => (e.running === true ? { ...e, running: false } : e))
  const last = 收过[收过.length - 1]
  let entries = 收过
  if (last !== undefined && last.role === 'assistant') {
    // 残留半行并入（先前 applyStreamDelta 未固化部分）
    const 文本 = last.text + tail
    entries = [...收过.slice(0, -1), { ...last, text: 文本.trim() ? 文本 : reply }]
  } else {
    // 没有正文草稿可并：**reply 优先、残尾兜底**（reply 是这一轮的权威全文，残尾只是流式累积的
    // 最后一截——宿主既流式又给了 reply 时，取 reply 才不丢中间的内容）。
    // **两者都空就不落条目**——空条目会在消息区多留一行空白（一轮里只有工具调用、模型没说话时就会踩到）。
    const 文本 = reply.trim() !== '' ? reply : tail
    if (文本.trim() !== '') entries = [...收过, { role: 'assistant', text: 文本 }]
  }
  return { ...model, streamTail: '', busy: false, entries }
}

/**
 * **起手模型**（`spec/settings.md` 作用域缺口段的前置②）：`emptyTui()` + 一串「必须在第一屏就说出口」的话。
 *
 * 为什么值得单独一个函数：`bootNotices` 那条路要满足两个约束，两处都容易做错——
 * ① 空态判据**不能**被它破坏：`isEmptySession` 只要求「没有非 system 条目」（刀78），
 *    所以首屏卡片照旧在（系统条目赶走卡片那次事故正是这条判据修的）；
 * ② 条目顺序：通知在前、卡片在后——用户先读到「你写的配置没生效」，再看入口提示。
 *
 * 零条通知 ⇒ 与 `emptyTui()` **逐字等价**（不在屏上留任何空条目）。
 */
export function initialModel(notices: readonly string[] = []): TuiModel {
  return notices.reduce((m, text) => pushSystem(m, text), emptyTui())
}

/** 系统条目（刀9：命令输出/提示）。独立 role ⇒ 不走 markdown，也不会被当成 assistant 草稿。 */
export function pushSystem(model: TuiModel, text: string): TuiModel {
  return { ...model, entries: [...model.entries, { role: 'system', text }] }
}

/** 清空消息区（刀9 `/clear`）：**只清屏上条目**，会话日志（事件流）不动——真相在日志里，不在屏上。 */
export function clearMessages(model: TuiModel): TuiModel {
  return { ...model, entries: [], streamTail: '', follow: true, scrollTop: 0 }
}

/**
 * 把**未固化的流式半行**并进尾部那条 running 的正文草稿（没有就开一条）。
 *
 * 为什么在工具调用处也要固化：`streamTail` 是模型级的「还没见到换行的残尾」，而工具调用意味着
 * **这一轮的话说完了**（模型在等结果，不会再把这句话接下去）。不固化的话，残尾会一直挂在
 * `streamTail` 上，等下一轮的正文增量到来时被拼到**同一个** `tail` 里——
 * 实帧（2026-10-16，刀18 的截帧）量到的就是这一条：屏上印成
 * `先看一下缓存 key 是怎么算的## 排查结论`，前一轮的话和后一轮的标题粘成一行。
 */
function 固化流式尾(model: TuiModel): TuiModel {
  const tail = model.streamTail
  if (tail === '') return model
  const last = model.entries[model.entries.length - 1]
  if (last !== undefined && last.role === 'assistant' && last.running) {
    return { ...model, streamTail: '', entries: [...model.entries.slice(0, -1), { ...last, text: last.text + tail }] }
  }
  return { ...model, streamTail: '', entries: [...model.entries, { role: 'assistant', text: tail, running: true }] }
}

/** 工具调用开始（spec/tui.md 刀3）：追加一条 running 工具行，按 `toolId` 待结果配对。 */
export function pushToolCall(
  model: TuiModel,
  e: { toolCallId: string; toolName: string; summary: string; agent?: ToolEventAgent; at?: number },
): TuiModel {
  const 固过 = 固化流式尾(model)
  /**
   * **子执行体（子代理 / 验证者 / 成员）的工具事件不进主消息流**（2026-11-25 用户裁定，取代刀73 的
   * 「换字形 + 标来源」）。现场：一次并行分析子代理把十几张工具卡（每条带文件正文预览）铺满了主面板，
   * 用户读到的是「主代理莫名其妙在调一堆工具」，真正要看的父级回复被挤到屏外。
   *
   * 主面板只留**父级那一张卡**（`subagent` / `verify_work` 的调用与结果）；子会话的完整轨迹在它自己的
   * 日志里（`daluo log <子会话>`）。后台子代理本来就走 `静默` 不转发（刀73），这条把前台也统一了。
   * 结果事件不在这里处理：`resolveTool` 找不到配对行时**本来就不造行**，所以子结果也自然消失。
   */
  if (e.agent !== undefined) return 记代理活动(固过, e.agent, e.toolName, e.at ?? Date.now())
  return {
    ...固过,
    entries: [...固过.entries, {
      role: 'tool', text: '', toolId: e.toolCallId, toolName: e.toolName, toolSummary: e.summary, toolStatus: 'running',
      ...(e.at !== undefined ? { toolStartedAt: e.at } : {}),
    }],
  }
}

/**
 * 工具结果：按 `toolId` 就地把最近的同名 running 行改为 ok/fail（找不到则忽略），并挂上**正文预览**（刀13）。
 * `preview` 缺省空串 = 只有状态没有正文（不解正文的宿主）；新结果一律**从折叠起**（展开状态是人的当下意图，不跨卡复用）。
 */
export function resolveTool(model: TuiModel, toolCallId: string, ok: boolean, preview = '', dataSummary?: string): TuiModel {
  // 父调用收尾 ⇒ 它派的子执行体活动行一起撤（2026-11-25）：那一行描述的是「它还在跑」。
  // **先撤**（与找不找得到那条 running 行无关）：结果晚到 / 那条卡已经被清掉时，活动行同样该消失。
  const 撤过: TuiModel = model.agents.some((a) => a.parentCallId === toolCallId)
    ? { ...model, agents: model.agents.filter((a) => a.parentCallId !== toolCallId) }
    : model
  for (let i = 撤过.entries.length - 1; i >= 0; i--) {
    const e = 撤过.entries[i]
    if (e !== undefined && e.role === 'tool' && e.toolId === toolCallId && e.toolStatus === 'running') {
      const 换 = {
        ...e,
        toolStatus: ok ? 'ok' as const : 'fail' as const,
        toolPreview: preview,
        toolExpanded: false,
        ...(dataSummary === undefined ? {} : { toolDataSummary: dataSummary }),
      }
      return { ...撤过, entries: [...撤过.entries.slice(0, i), 换, ...撤过.entries.slice(i + 1)] }
    }
  }
  return 撤过
}

/** 记一次子执行体的活动（首次见到就开一行，之后只更新计数/最新工具；纯函数）。 */
export function 记代理活动(
  model: TuiModel,
  agent: { kind: AgentActivity['kind']; id: string; label?: string; parentCallId?: string },
  toolName: string,
  at: number,
): TuiModel {
  const 旧 = model.agents.find((a) => a.id === agent.id)
  if (旧 !== undefined) {
    return {
      ...model,
      agents: model.agents.map((a) => (a.id === agent.id ? { ...a, count: a.count + 1, latest: toolName } : a)),
    }
  }
  return {
    ...model,
    agents: [...model.agents, {
      id: agent.id,
      kind: agent.kind,
      ...(agent.label === undefined ? {} : { label: agent.label }),
      ...(agent.parentCallId === undefined ? {} : { parentCallId: agent.parentCallId }),
      count: 1,
      latest: toolName,
      startedAt: at,
      promptTokens: 0,
      completionTokens: 0,
    }],
  }
}

/** 记一次子执行体的实测 usage（按 id 累加；没有那一行就忽略）。 */
export function 记代理用量(model: TuiModel, id: string, u: { promptTokens: number; completionTokens: number }): TuiModel {
  if (!model.agents.some((a) => a.id === id)) return model
  return {
    ...model,
    agents: model.agents.map((a) => (a.id === id
      ? { ...a, promptTokens: a.promptTokens + u.promptTokens, completionTokens: a.completionTokens + u.completionTokens }
      : a)),
  }
}

/** 整轮结束：全部活动行撤掉（后台子代理不在这里——它们根本不上这块面板）。 */
export function clearAgents(model: TuiModel): TuiModel {
  return model.agents.length === 0 ? model : { ...model, agents: [] }
}

/**
 * 活动面板每一行的文本（2026-11-25，对齐 claudecode 的 `↓ N tokens`；纯函数，可单测）。
 *
 * 一行说清三件事：**谁**（子代理/验证者/成员/工作流节点 + 名字）、**在干什么**（最新工具 + 次数）、
 * **多久 / 多少 token**。超过 `行上限` 条就折叠成一行「还有 N 个」——面板不能把消息区挤没。
 */
export function agentLines(
  agents: readonly AgentActivity[],
  now: number,
  /** token 格式化（cli 侧 `formatTokens`）：TUI 与状态栏同一份口径，不在这里重写一个。 */
  格式化: (n: number) => string,
  /** 最多画几行（缺省 4）；超出的折成一行。 */
  行上限 = 4,
): string[] {
  if (agents.length === 0) return []
  const 类 = (k: AgentActivity['kind']): string => (k === 'verify' ? '验证者' : k === 'teammate' ? '成员' : k === 'workflow-node' ? '工作流节点' : '子代理')
  const 行 = agents.slice(0, 行上限).map((a) => {
    const 秒 = Math.max(0, Math.round((now - a.startedAt) / 1000))
    const 名 = a.label === undefined || a.label.trim() === '' ? '' : ` ${a.label.replace(/\s+/g, ' ').trim()}`
    const token = a.promptTokens + a.completionTokens
    return `↳ ${类(a.kind)}${名} · ${a.latest} · ${String(秒)}s · ${String(a.count)} 次${token > 0 ? ` · ↓${格式化(token)}` : ''}`
  })
  if (agents.length > 行上限) 行.push(`↳ 还有 ${String(agents.length - 行上限)} 个在跑`)
  return 行
}

/** 该条目有没有可折叠的正文（刀13 的工具卡 / 刀15 的思维链）。 */
function 有折叠正文(e: TuiEntry): boolean {
  if (e.role === 'tool') return (e.toolPreview ?? '') !== ''
  if (e.role === 'reasoning') return e.text.trim() !== ''
  return false
}

/**
 * 折叠/展开**所有**有正文的块（刀13 起 `Ctrl+O`，刀15 起一并管思维链）：全展开 → 全折叠，否则全展开。
 * 一把键管所有「折着的东西」（claudecode 的 `Ctrl+O` 同此：思维链也是它）——逐块单独记忆要一套
 * 「当前光标在哪块」的模型（刀16 的选择器才有），现在不做半套。
 */
export function toggleFolds(model: TuiModel): TuiModel {
  const 可折 = model.entries.filter(有折叠正文)
  if (可折.length === 0) return model
  const 展开 = !可折.every((e) => e.toolExpanded === true || e.reasoningExpanded === true)
  return {
    ...model,
    entries: model.entries.map((e) => (有折叠正文(e)
      ? { ...e, ...(e.role === 'reasoning' ? { reasoningExpanded: 展开 } : { toolExpanded: 展开 }) }
      : e)),
  }
}

/**
 * **全部展开**（刀87）：把每张有折叠正文的卡都设成展开，返回**新模型**。
 *
 * 用途只有一个——`Ctrl+F` 搜索：刀82 的取舍是「搜的是渲染行」，于是默认折叠的工具卡正文
 * （`Ctrl+O` 才展开）里的字**一个都搜不到**，而「刚才那条命令的报错怎么写的」恰恰最常在
 * 那里面。搜索期间先把卡全展开再搜，搜完丢掉这份副本，用户的折叠状态原样回来
 * （**不原地改**：折叠与否是人的当下意图，不该被一次搜索改掉）。
 *
 * 代价可控：工具卡正文是 core 裁过的预览（`PREVIEW_CHARS = 2000`），全展开也就几十行。
 * 已经把该展的都展开着（或本来没有可折的）⇒ **返回同一引用**（渲染缓存那边按引用认内容，
 * 这条快路径省掉一次全数组重建）。
 */
export function expandFolds(model: TuiModel): TuiModel {
  const 已展 = (e: TuiEntry): boolean => e.toolExpanded === true || e.reasoningExpanded === true
  if (model.entries.every((e) => !有折叠正文(e) || 已展(e))) return model
  return {
    ...model,
    entries: model.entries.map((e) => (有折叠正文(e) && !已展(e)
      ? { ...e, ...(e.role === 'reasoning' ? { reasoningExpanded: true } : { toolExpanded: true }) }
      : e)),
  }
}

/** 行类别 → 着色（刀13）：`plain` 不染（**非 diff 一律走这里**，见 `tool-card.ts` 的判据）。 */
const TOOL_LINE_SLOT: Record<ToolLineKind, keyof ThemeSlots | null> = {
  add: '语法字符串', del: '工具失败', hunk: '语法类型', more: '次要', plain: null,
}

/** 工具卡正文行（刀13）：卡片竖线 + 按类别着色。空预览 ⇒ 零行（布局按行数算，多一行会挤歪消息区）。
 *  **先折后上色**（刀30）：着色包住**整行**时，折行的断点会把样式序列劈开（`染色` 的收尾在断点后面），
 *  所以顺序只能是「按宽折出纯文本行 → 每行各自上色」——这样每行的 ANSI 都是自洽的一对。 */
function toolPreviewLines(rows: ToolCardRow[], 主题: Theme, 宽?: number): string[] {
  const 线 = 染色(主题.色.次要)
  const 可用 = 宽 === undefined || 宽 <= 0 ? undefined : 宽 - displayWidth(CARD_RULE)
  return rows.flatMap((r) => {
    const 槽 = TOOL_LINE_SLOT[r.kind]
    const 上色 = 槽 === null ? (s: string): string => s : 染色(主题.色[槽])
    return 折行(r.text, 可用).map((l) => 线(CARD_RULE) + 上色(l))
  })
}

/**
 * 思维链块（刀15）：`✻ 思考中…` / `✻ 思考` 头 + 灰体正文（默认折到 `REASONING_FOLD_LINES` 行）。
 * 空正文 ⇒ 只有头那行不画（`contentLines` 给零行）——模型不吐思维链时屏上**一个 ✻ 都没有**。
 */
function reasoningLines(e: TuiEntry, 主题: Theme, 宽?: number): 行块 {
  const 内容 = contentLines(e.text)
  if (内容.length === 0 && e.running !== true) return { 行s: [], 折了: [] }
  const 暗 = 染色(主题.色.次要)
  const 行 = [mark(GLYPH.reasoning) + 暗(e.running === true ? '思考中…' : '思考')]
  const 可用 = 宽 === undefined || 宽 <= 0 ? undefined : 宽 - displayWidth(CARD_RULE)
  for (const l of foldRows(内容, e.reasoningExpanded === true, REASONING_FOLD_LINES)) {
    // 提示行保持原样（它自己说明「Ctrl+O 展开」），内容行压暗——思维链是过程，不该抢正文的注意力
    const 上色 = l.startsWith(FOLD_MORE_PREFIX) ? 暗 : chalk.dim
    for (const 段 of 折行(l, 可用)) 行.push(CARD_RULE + 上色(段))
  }
  // **位图恒 false**：思维链是过程态，复制它本来就少见；给 false 只会少合并，不会拼错（spec 边界）
  return { 行s: 行, 折了: 行.map(() => false) }
}

/** 工具卡（刀3 的色点 + 刀13 的正文）：`✓ bash <摘要>` 一行 + 卡片正文。 */
function toolLines(e: TuiEntry, 主题: Theme, 宽?: number): 行块 {
  const g = e.toolStatus === 'fail' ? GLYPH.fail : e.toolStatus === 'ok' ? GLYPH.ok : GLYPH.running
  // 主面板只有主代理的工具行（子执行体的不进流，见 `pushToolCall`）⇒ 字形与标签不再分支。
  const 头 = 挂标(mark(g), CONTINUATION, `${e.toolName ?? ''}${e.toolSummary ? ` ${e.toolSummary}` : ''}`, 宽)
  const 行s = [...头, ...toolPreviewLines(toolCardRows(e.toolPreview ?? '', e.toolExpanded === true, e.toolDataSummary), 主题, 宽)]
  // **位图恒 false**（spec AC-8）：工具卡正文是等宽块/装饰行，按位图合并会把 `│` 边框拼进句子
  return { 行s, 折了: 行s.map(() => false) }
}

/**
 * 助手正文：完成后整块 markdown→ANSI；流式中**已闭合块走缓存、只对未稳定尾部每帧重渲染**（刀6）。
 * 两段拼成**一整段 ANSI** 再切行——逐块切行会让每块各挂一个 `●`，读起来像「好几个助手在说话」。
 *
 * **折行在 markdown 渲染器里**（刀31）：这里的 ANSI 里既有 markdown 的版式（代码框与引用的 `│ `、
 * 列表的悬挂缩进）又有 highlight.js 的词法着色，所以走 `wrapAnsiToWidth`（认得样式序列、折点处收色 /
 * 续行重放），而不是刀30 那套「先折后上色」（那只对**整行一个色**的正文成立）。
 *
 * 交给 markdown 的可用宽 = `宽` **减掉切行时补的那两列**（首行 `● `、续行 `CONTINUATION`，两者同宽）：
 * 这是刀30 那条「折行必须在拼标记之前」的同一件事——补完标记再折就超宽两列。
 * `宽` 不给 ⇒ 不折（= 刀31 之前的行为：交给 ink 在盒内折）。
 */
function assistantLines(e: TuiEntry, 主题: Theme, 宽?: number): 行块 {
  const 可用 = 宽 === undefined || 宽 <= 0 ? undefined : 宽 - displayWidth(CONTINUATION)
  if (!e.running) return mdBlockLines(renderMd(e.text, 主题, 可用))
  const { blocks, tail } = splitStableBlocks(e.text)
  const 段 = [...blocks.map((b) => renderMd(b, 主题, 可用)), ...(tail.trim() ? [renderMarkdownToAnsiWithWrap(tail, 主题, 可用)] : [])]
  // 逐段拼接：ANSI 用换行连、位图**依次接**（每一段自己的位图只描述段内的折行）
  const ansi = 段.map((x) => x.ansi).join('\n')
  // **不要在这里补 false**（第一轮审查 P1-1）：段之间是用 `join('\n')` 连的，**不新增行**，
  // 多补一个 false 会让位图比行多一格 ⇒ `mdBlockLines` 的长度守卫把整张位图静默降成全 false。
  const 折了 = 段.flatMap((x) => x.折了)
  return mdBlockLines({ ansi, 折了 })
}

/** 用户/系统文本：逐**逻辑行**落地（首行挂标记、续行缩进）——粘贴进来的多行原文各自成行。 */
function plainLines(e: TuiEntry, 宽?: number): 行块 {
  const g = e.role === 'user' ? GLYPH.user : GLYPH.system
  const 行s: string[] = []
  const 折了: boolean[] = []
  for (const [i, l] of e.text.split('\n').entries()) {
    if (l === '') { 行s.push(''); 折了.push(false); continue }
    const 块 = 挂标带图(i === 0 ? mark(g) : CONTINUATION, CONTINUATION, l, 宽)
    行s.push(...块.行s)
    折了.push(...块.折了)
  }
  return { 行s, 折了 }
}

/**
 * 起手提示的两档文案（刀44）。
 *
 * 为什么分档而不是全交给折行：46 列实测，长句折出来是
 * `· 说一句话就开始（Enter 提交，Ctrl+J 换` + `行）`——末行只剩两个字孤悬，比短一档难看。
 * 中文任意字间都能断（刀39 的规矩），所以折行本身没错：错在**让一句话在窄屏上说全**。
 * 提示是「选讲」的东西（讲得下就讲全），短档少的是 `Ctrl+J` 与 `!` 这两条——
 * 它们的去处是 `?` 帮助面板（同一份键位表 + 命令表），不是凭空消失。
 */

/**
 * 空对话（刀48 立、**刀78 改口径**）：**还没有一句对话**——`bodyLines` 在这时画起手引导（后面跟系统回执），
 * `bodyRows` 在这时把空行补在**下面**（顶部对齐）。`/clear` 之后也回到这一态。
 *
 * **为什么不是「一个条目都没有」**（刀78，用户实机：「设置 theme 之后，顶上就没内容了」）：
 * 旧口径把**任何**一条系统回执都算成「开过口」——`/theme`、`/status`、`/copy` 的回执一进消息区，
 * 首屏卡片立刻被赶走，于是 37 行终端里只剩那一行回执、其余按对话语义补在**上面**（下沿对齐）：
 * 顶上 30 多行纯空白。判据错在**把「屏上有东西」当成「说过话」**：系统回执是这一屏的旁白，
 * 不是对话内容，它不该改变「这一屏是首屏」这件事。
 *
 * 口径按**角色**取（`system` = 旁白），不按条数：将来多出别的旁白角色也不必再改这里。
 * 残尾（`streamTail`）与忙碌态同理算「开过口」——那时屏幕上正有模型在写。
 */
export function 空对话(model: TuiModel): boolean {
  if (model.streamTail !== '') return false
  return !model.entries.some((e) => e.role !== 'system')
}

/**
 * 起手横幅（刀48）：空会话时消息区**顶部**那一行——字形 `◆` + 名字 + 一句定位。
 *
 * 为什么加（用户实机反馈：「中间没内容，应该有填充，参考其他项目」）：此前的空会话是**下沿对齐**
 * （刀27），34 行终端里 26 行纯空白、提示只贴着输入区两行——同类工具的首屏都是**顶部**有东西
 * （`claudecode` 的 logo + 版本 + 模型 + cwd 三行、`codex` 的 welcome 动画），下面留白是呼吸，
 * 上面空一片是「没加载出来」。**位置改顶部、内容加一行标识**，这两件事一起才成立：只挪位置
 * 屏上还是那两行；只加内容仍挤在最底下。
 *
 * 为什么**不**把模型/cwd 也写进来：表头（`daluo TUI · m · …/path`）已经在说了，同一屏说两遍是噪音。
 */

/**
 * 空会话的起手引导（刀27 起手提示 + 刀48 横幅）：一句对话都还没有时，消息区摆这几行。
 *
 * 为什么摆（此前那一屏**真的一片空白**）：alt screen 一进去就是整屏空，表头与输入行各挂在屏幕一头，
 * 看不出「这里能干什么」。同类工具都摆（`claudecode` 的 startup tips、`codex` 的 `>` 提示），
 * 而这一屏是唯一一次能把入口讲清楚的地方——说过一句话之后就再也没有这个空位了。
 *
 * **每一条都是真入口**（与键位表 / 命令表同源，不摆点不动的东西）：Enter 提交、`Ctrl+J` 换行（刀8）、
 * `?` 帮助（刀11）、`@` 提文件（刀10）、`!` 跑本机命令（刀21）、`/model` 换模型（刀16）、
 * `PgUp/PgDn`（刀1）、`Ctrl+O`（刀13）、`Ctrl+C`（刀8）。
 * **它是内容，不是占位行**：一说话就被顶上去。刀18 删掉的那类占位（`⏳ 运行中…`）是**重复状态栏**
 * 已经在说的话；这几行说的是状态栏与表头都没说的「你能做什么」，不重复。
 *
 * **按宽收档**（刀44/48）：两条横幅与三组提示里挑「每句都不许折」的写法（判据就是 `displayWidth`，
 * 不是拍一个列数阈值——文案一改阈值就漂）。装不下（极窄）才交给折行兜底。
 *
 * 标记用系统色点 `·`：`bodyView` 的 `lineColor` 会按行首字形把它压暗（提示是路标，不该抢注意力）；
 * 横幅用 `◆` 走强调色（它是这一屏的「标题」，压暗了就没有横幅的意义）。
 */
export function 起手提示(宽?: number, 身份?: string): string[] {
  // 刀54：一行横幅 + 三行提示在 34 行终端里仍然「一条线浮在空屏上」（用户实机截图圈出上下两片空白）。
  // 画法与收档全搬进 `welcome.ts`（盒子的宽度/栏数/折行/图形/落款都在那儿算，本文件只转手）。
  return welcomeLines(宽, 身份)
}

/**
 * **消息区的渲染缓存（刀70）**：两级，都是 `WeakMap`（键是对象引用 ⇒ 条目被换掉时自动回收，
 * 不必手工算容量；长会话不该把旧行一直攒着——那是 dsh-TUI 记下的坑）。
 *
 * ① **条目级**（键 = 单个 `TuiEntry`）：这条内容没变就复用它的行；
 * ② **整块级**（键 = `entries` 数组引用）：**滚动**只改 `scrollTop`/`follow`，`entries` 不变 ⇒
 *    整段行一次命中，`bodyLines` 变成 O(1)。改动前的实测（200 条消息、5257 行）：
 *    滚一格 16.6ms（每格要算两遍全量折行），滚动 20 格 332ms——触控板一次手势连发十几格 ⇒ 卡顿。
 *
 * **前提是 `entries` 必须不可变**（本文件刀70 起全体遵守）：缓存按**引用**认「内容变没变」，
 * 原地 `push`/`text +=` 会让引用不变而内容变了 ⇒ 缓存把上一帧的行端出来（屏上少内容，且查不出原因）。
 *
 * 键里必带 `主题.name + 宽`：只按引用会跨主题/跨宽度端出旧 ANSI（刀19/刀31 各踩过一次）。
 * **返回的数组只读**——它现在是共享的，调用方拿去改会污染缓存（`visibleBodyLines` 只 `slice`）。
 */
const 条目缓存 = new WeakMap<TuiEntry, Map<string, 行块>>()
const 整块缓存 = new WeakMap<readonly TuiEntry[], Map<string, 行块>>()
/** 观测口（判据用）：两级缓存各命中/未命中多少次。**不是读数面板的素材**，只给测试判「缓存到底有没有生效」。 */
export const 屏幕缓存统计 = { 命中: 0, 未命中: 0, 条目命中: 0, 条目未命中: 0 }

/**
 * 一条条目的**行 + 折行位图**（带条目级缓存）。零行 = 这个条目不上屏（例如空思维链块）。
 *
 * 位图与行**同一次计算、同一个缓存**（`spec/tui-render-layer.md` 的接线契约）：分开算必然漂。
 */
function 条目块(e: TuiEntry, 主题: Theme, 宽?: number): 行块 {
  const 键 = `${主题.name}\u0000${宽 ?? ''}`
  let 表 = 条目缓存.get(e)
  if (表 === undefined) { 表 = new Map<string, 行块>(); 条目缓存.set(e, 表) }
  const 有 = 表.get(键)
  if (有 !== undefined) { 屏幕缓存统计.条目命中 += 1; return 有 }
  屏幕缓存统计.条目未命中 += 1
  const 块 = e.role === 'reasoning'
    ? reasoningLines(e, 主题, 宽)
    : e.role === 'tool'
      ? toolLines(e, 主题, 宽)
      : e.role === 'assistant' ? assistantLines(e, 主题, 宽) : plainLines(e, 宽)
  表.set(键, 块)
  return 块
}

/**
 * **单条条目的行**（刀95，内联模式按条目提交用）：与消息区同一份画法、同一个条目级缓存，
 * 故「整块画出来的样子」与「一条一条画再摞起来」逐字一致（判据见 `tui-inline.test.ts`）。
 * 零行 = 这条不上屏（空思维链等）——调用方据此跳过，不留孤立空行。
 */
export function entryLines(e: TuiEntry, 主题: Theme = DARK, 宽?: number): string[] {
  return 条目块(e, 主题, 宽).行s
}

/**
 * 消息区行（header 与底部输入/footer 之外）——滚动的对象。每条 = 标记 + 正文，
 * 条目之间**留一行空隙**（实帧里它们首尾相接、读成一整片）。
 *
 * `宽`（刀30）= 整行可用列数（`contentWidth(termCols)`）；**不给就是老行为**（不折，交给 ink）。
 * 折行必须在**这里**（进窗口之前）：`visibleBodyLines` 的上下裁剪与 `scrollByLines` 的滚动上限
 * 都按**行数**算 —— 折行留在渲染层就会出现「状态栏的读数与屏上对不上、滚不到末尾」。
 */
/**
 * 首屏卡片后面的**旁白行**（刀78）：`/theme`、`/status`、`/copy` 这类回执，以及将来任何
 * `role: 'system'` 的条目。零条 ⇒ 空数组（卡片独自占屏，形状与刀54/刀55 完全一致）。
 *
 * 与对话行同一套画法（`条目行`），只是前面多一个空行——**卡片是这一屏的标题，旁白是它下面的话**；
 * 贴在一起会读成卡片内容的一部分。
 */
function 旁白块(model: TuiModel, 主题: Theme, 宽?: number): 行块 {
  const 行s: string[] = []
  const 折了: boolean[] = []
  for (const e of model.entries) {
    const 块 = 条目块(e, 主题, 宽)
    if (块.行s.length === 0) continue
    if (行s.length > 0) { 行s.push(''); 折了.push(false) }
    行s.push(...块.行s)
    折了.push(...块.折了)
  }
  return { 行s, 折了 }
}

/**
 * 消息区行 + **折行位图**（`U-02` 阶段 2）。
 *
 * `折了[i] === true` ⇒ 第 i+1 行是第 i 行**折出来的续行**（复制时该直接拼接，不插换行）。
 * 位图与行**同一次计算、同一次缓存**——分开算必然漂（spec 的接线契约）。
 */
export function bodyLinesWithWrap(model: TuiModel, 主题: Theme = DARK, 宽?: number): 行块 {
  // 空对话（刀27/刀48/刀78）：还没有一句对话 ⇒ 摆起手卡片，**再把旁白接在它后面**。
  if (空对话(model)) {
    const 卡 = 起手提示(宽, model.身份)
    const 旁 = 旁白块(model, 主题, 宽)
    return { 行s: 卡.concat(旁.行s), 折了: [...卡.map(() => false), ...旁.折了] }
  }
  const 键 = `${主题.name}\u0000${宽 ?? ''}`
  let 表 = 整块缓存.get(model.entries)
  if (表 === undefined) { 表 = new Map<string, 行块>(); 整块缓存.set(model.entries, 表) }
  let 主体 = 表.get(键)
  if (主体 === undefined) {
    屏幕缓存统计.未命中 += 1
    const 行s: string[] = []
    const 折了: boolean[] = []
    for (const e of model.entries) {
      const 块 = 条目块(e, 主题, 宽)
      // 条目之间留一行空隙；空条目（零行）不留空隙
      if (块.行s.length === 0) continue
      if (行s.length > 0) { 行s.push(''); 折了.push(false) }
      行s.push(...块.行s)
      折了.push(...块.折了)
    }
    主体 = { 行s, 折了 }
    表.set(键, 主体)
  } else {
    屏幕缓存统计.命中 += 1
  }
  if (model.streamTail === '') return 主体
  // 残尾属于尾部那条对话草稿（模型还没写到换行）：紧接着它续行，不另起一段。
  // **它不进缓存**：这一截每帧都在长，进缓存就等于每帧让整块失效（那正是刀70 之前的样子）。
  const last = model.entries[model.entries.length - 1]
  const 挂续行 = last !== undefined && last.role === 'assistant' && last.running
  const 尾 = 挂标(mark(GLYPH.assistant), CONTINUATION, model.streamTail + (model.busy ? ' ▊' : ''), 宽)
  // 流式尾**不参与合并**（未闭合块，spec AC-8）
  return 主体.行s.length > 0 && !挂续行
    ? { 行s: [...主体.行s, '', ...尾], 折了: [...主体.折了, false, ...尾.map(() => false)] }
    : { 行s: [...主体.行s, ...尾], 折了: [...主体.折了, ...尾.map(() => false)] }
}

/** 消息区行（`bodyLinesWithWrap` 的**行**那一半；签名与语义逐字不变）。 */
export function bodyLines(model: TuiModel, 主题: Theme = DARK, 宽?: number): string[] {
  return bodyLinesWithWrap(model, 主题, 宽).行s
}

/**
 * 行首标记 → 颜色（**色值来自主题**：字符串交给 ink 的 `<Text color>`，故这里只给槽，不给画法）。
 *
 * 认的是 `layout.ts` 的**标记字形**——所以那些字形必须互不相同（助手正文的 `●` 与工具进行中的 `◌`
 * 分开正是为此）：撞车就会把助手正文首行染成工具色，并盖掉 markdown 自己的 ANSI。
 * 助手正文返回 `undefined`（**不加外层色**）：它自带 markdown 的 ANSI，外面再套一层会把它压掉。
 */
export function lineColor(line: string, 主题: Theme = DARK): string | undefined {
  // 起手横幅（刀48）走强调色：它是空会话那一屏的「标题」。
  if (line.startsWith('◆ ')) return 主题.色.强调
  // 空会话首屏卡片（刀54）：**边框压暗、正文用系统色**。整框同色会让一屏全是框线，
  // 同亮度的高亮更糟（像是选中了什么）；两档都与卡片的「信息 vs 边界」分工对应。
  if (/^[╭╰]/.test(line) || /^│\s*│$/.test(line)) return 主题.色.次要
  // 首屏图形里的星点（刀55）走强调色：整块同色时那几行只是几根灰线，亮起来才读得出是「星」。
  // 判定用「行内含 `✦`/`◆`」——比行首字形窄得多，只可能命中那几行图形（正文在 `entries` 里，不在这里）。
  if (/^│.*[✦◆]/.test(line)) return 主题.色.强调
  if (line.startsWith('│')) return 主题.色.系统
  if (line.startsWith(mark(GLYPH.running))) return 主题.色.工具进行中
  if (line.startsWith(mark(GLYPH.ok))) return 主题.色.工具成功
  if (line.startsWith(mark(GLYPH.fail))) return 主题.色.工具失败
  if (line.startsWith(mark(GLYPH.user))) return 主题.色.用户
  if (line.startsWith(mark(GLYPH.system))) return 主题.色.系统
  return undefined
}

/**
 * **消息区滚到哪儿了**（刀80）：`undefined` = 没有「滚到哪」这回事（在底部，或内容不够一屏）。
 *
 * 为什么要有：alt screen 没有 scrollback（刀7 的取舍），滚过之后屏上原本**一个字都不说**
 * 自己现在在哪——按两下 `PgUp` 只能靠记忆找位置。读数由 `status-bar.ts` 的 `scrollSegment` 拼。
 *
 * 三条口径：
 * ① **吸底时整段不出现**（`model.follow`）：在底部是常态，这一格常驻就是噪声；
 * ② 数的是**渲染行**（与 `visibleBodyLines` 同一个 `bodyLines`、同一个 `宽`），不是消息条数——
 *    报「条数」的话折叠一块、折一次行就全错了；
 * ③ 内容还不满一屏（`总 <= height`）⇒ 也没有「滚到哪」这回事，同样不给。
 *
 * `top` 这里**不 +1**（0 基，与 `scrollTop` 同一口径）；转成给人看的 1 基是 `scrollSegment` 的事——
 * 两个地方各加一次就会缺一行，一处都不加就会印出 `↕ 0–27/44`。
 */
export function scrollReadout(
  model: TuiModel, height: number, 主题: Theme = DARK, 宽?: number,
): { top: number; height: number; total: number; 新?: number } | undefined {
  if (model.follow || height <= 0) return undefined
  const 总 = bodyLines(model, 主题, 宽).length
  if (总 <= height) return undefined
  // 夹一次：`scrollTop` 是「上一次算出来的」值，内容一删（`/clear`、压缩）它就落在界外了
  const top = Math.min(Math.max(0, model.scrollTop), 总 - height)
  // 刀84「走开之后又长出来多少行」：内容被压缩/折叠变短时为负，夹到 0（那时不该说「新 -3 行」）。
  // 只在真加了行时才给这个字段——`新: 0` 不出现在状态栏上。
  const 新 = model.detachedTotal === undefined ? 0 : Math.max(0, 总 - model.detachedTotal)
  return { top, height, total: 总, ...(新 > 0 ? { 新 } : {}) }
}

/**
 * 视口窗口：吸底时取最后 height 行；否则从 scrollTop 起的 height 行（绝对锚定）。
 * `宽` 必须与 `bodyLines` 用同一个（刀30）：两边折出来的行数不一致，视口就会多裁或少裁。
 */
export function visibleBodyLines(model: TuiModel, height: number, 主题: Theme = DARK, 宽?: number): string[] {
  const all = bodyLines(model, 主题, 宽)
  if (height <= 0 || all.length <= height) return all
  if (model.follow) return all.slice(all.length - height)
  const maxTop = all.length - height
  const top = Math.min(Math.max(0, model.scrollTop), maxTop)
  return all.slice(top, top + height)
}

/**
 * **顶部补行数**（`U-02` 真机 bug 的结构性修复）：内容比消息区短时，`bodyRows` 会在**顶上**补空行
 * 把内容贴底。**渲染**（把窗口第 i 行换算成正文行）与**取点**（把终端行换算成正文行）必须用**同一个**
 * 公式——第一版是各写一份，取点那份漏了补行，于是短会话（最常见那种）整块可见区域都选错位。
 *
 * 三支（与 `bodyRowsRaw` 的排版一一对应）：
 * - 不缺行 ⇒ 0；
 * - **空对话**（首屏卡片）⇒ **贴顶**，最多补 1 行（`缺 > 2` 才补，刀54 的用户实机结论）；
 * - 有对话 ⇒ 缺多少补多少（内容贴底、顶上是空行）。
 */
export function 顶部补行(input: { 空对话: boolean; height: number; 可见行数: number }): number {
  const 缺 = Math.max(0, Math.min(input.height, input.height - input.可见行数))
  if (缺 === 0) return 0
  return input.空对话 ? (缺 > 2 ? 1 : 0) : 缺
}

/** 用户滚动：delta>0 向上看更早（朝顶），<0 向下。滚到底部即恢复吸底。clamp 到 [0, total-height]。 */
export function scrollByLines(model: TuiModel, delta: number, total: number, height: number): TuiModel {
  const maxTop = Math.max(0, total - height)
  const cur = model.follow ? maxTop : Math.min(Math.max(0, model.scrollTop), maxTop)
  const scrollTop = Math.min(Math.max(0, cur - delta), maxTop)
  const follow = scrollTop >= maxTop
  // 刀84：离开底部那一刻把「当时的总行数」记成锚点，回到底部就跟 `follow` 一起清掉。
  // 已经离开着就不动它（拿 `??` 而不是直接覆盖）——否则每次翻页锚点都跟着走，「新来多少」永远算成 0。
  const detachedTotal = follow ? undefined : model.follow ? total : model.detachedTotal ?? total
  return { ...model, scrollTop, follow, detachedTotal }
}

/** 直接吸底（发消息、跳到底）。 */
export function scrollToBottom(model: TuiModel): TuiModel {
  if (model.follow && model.scrollTop === 0 && model.detachedTotal === undefined) return model
  return { ...model, follow: true, scrollTop: 0, detachedTotal: undefined }
}

/** 输入历史（spec/tui.md 刀5）：↑ → 上一条（`idx<0` 表示在底部“当前输入”）。返回新 idx 与文本。 */
export function historyPrev(history: string[], idx: number): { idx: number; text: string } {
  if (history.length === 0) return { idx, text: '' }
  const i = idx < 0 ? history.length - 1 : Math.max(0, idx - 1)
  return { idx: i, text: history[i] ?? '' }
}

/** 输入历史：↓ → 下一条；越过末条回到底部“当前输入”（空）。 */
export function historyNext(history: string[], idx: number): { idx: number; text: string } {
  if (idx < 0) return { idx: -1, text: '' }
  const i = idx + 1
  return i >= history.length ? { idx: -1, text: '' } : { idx: i, text: history[i] ?? '' }
}

/** 渲染成字符串（含头部清屏/归位 ANSI 由 draw 层负责；此处纯行内容）。headless 用全量。 */
export function renderLines(model: TuiModel, 主题: Theme = DARK): string[] {
  const lines: string[] = []
  if (model.header) lines.push(model.header, '')
  lines.push(...bodyLines(model, 主题))
  lines.push('', `${model.busy ? '' : mark(GLYPH.user)}${model.input}`)
  if (model.footer) lines.push(model.footer)
  return lines
}

/** 渲染为可直接 draw 的整屏字符串（home + 行 + 清剩余）。 */
export function renderScreen(model: TuiModel): string {
  const lines = renderLines(model)
  return `\x1b[H${lines.join('\n')}\x1b[J`
}
