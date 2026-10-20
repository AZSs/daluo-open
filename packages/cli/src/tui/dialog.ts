/**
 * 模态层（spec/tui.md 刀16）：**一个能在消息区上取代对话的面板**，纯状态机（渲染与键位在 `app.ts`）。
 *
 * 两种形态共用一套状态：
 * - `select`：挑一项（`/model`），Enter 采纳；
 * - `info`：只读面板（`/status`），Enter/Esc 关闭——**同一种渲染**，只是没有可采纳的值。
 *   把它塞进同一个状态机而不是另起一个「信息面板」类型：它俩的键位、窗口、过滤、状态栏提示完全一样，
 *   分两套只会让「面板行为」有两份实现（本仓同族教训）。**只读面板不画光标、也不过滤**
 *   ——摆一个点不动的高亮行等于假入口（同 `commands.ts`「不登记僵尸条目」那条）。
 *
 * 三条判据：
 * ① **窗口跟着光标走**：光标移出可见区间时窗口跟着挪（`rowWindow`），否则长列表里上下键会「按了没反应」；
 * ② **过滤不猜**：只做大小写不敏感的子串匹配（`label` + `describe`），匹配为空时**如实显示「无匹配」**，
 *    不自动清空过滤词、也不静默退回全表（那会让人分不清「列表变了」与「我打错字了」）；
 * ③ **不画就别说**：没有候选时 `note` 要写清**为什么**（列模型失败的原因由调用方给），
 *    而不是给一个空列表让人猜（同 `spec/session-model.md` 决策 2 的态度）。
 */
import { clipToWidth, displayWidth, wrapToWidth } from './text-width.ts'

export interface DialogItem {
  /** 列表里显示的主文字。 */
  label: string
  /** 右侧灰色说明（没有就不画）。 */
  describe: string
  /** 采纳时交回调用方的值（`info` 面板为空串）。 */
  value: string
}

export interface DialogState {
  kind: 'select' | 'info'
  /**
   * 采纳（Enter）时**要做什么**（刀17b）：`'model'` = 切本会话模型、`'resume'` = 换会话。
   *
   * 为什么跟面板态存在一起（而不是壳里另存一份「这个面板是干嘛的」）：面板是**模态**的，
   * Enter 总要落到一个动作上；另存一份就有「异步回来的候选填进了另一个面板」这种中间态
   * （`note` 那条路已经踩过：候选回来时用户可能已经 Esc 掉、或另开了一个面板）。
   */
  intent: DialogIntent
  title: string
  /** 标题下面的一行补充（原因/提示）；空串 = 不画。 */
  note: string
  /** 全量候选（过滤前的原件）。 */
  all: readonly DialogItem[]
  filter: string
  cursor: number
}

/**
 * 面板的「采纳」语义（见 `DialogState.intent`）：
 * `'model'` = 切本会话模型（刀16）、`'resume'` = 换会话（刀17b）、`'rewind'` = 回退到某个锚点（刀17d）、
 * `'theme'` = 换主题（刀19：写进设置，跨端同一份偏好）、`'lesson'` = 采纳一条教训写进规范文件（刀77：
 * 值里放的是**候选签名**，采纳时按它重挖一遍找回当下那条——见 `lessons-accept.ts` 头注）。
 */
export type DialogIntent = 'model' | 'resume' | 'rewind' | 'theme' | 'lesson'

/** 列表可见行数（超出就开窗——面板不该长到把整屏吃掉）。 */
export const DIALOG_ROWS = 8

export function openDialog(
  kind: 'select' | 'info',
  title: string,
  items: readonly DialogItem[],
  note = '',
  intent: DialogIntent = 'model',
): DialogState {
  return { kind, intent, title, note, all: items, filter: '', cursor: 0 }
}

/** 过滤后可见的候选（大小写不敏感的子串匹配；`label` 与 `describe` 都算）。 */
export function matchItems(items: readonly DialogItem[], filter: string): DialogItem[] {
  const 词 = filter.trim().toLowerCase()
  if (词 === '') return [...items]
  return items.filter((it) => `${it.label} ${it.describe}`.toLowerCase().includes(词))
}

/** 当前光标下的那一项（空列表 ⇒ `undefined`）。 */
export function dialogCurrent(state: DialogState): DialogItem | undefined {
  return matchItems(state.all, state.filter)[state.cursor]
}

/** 打字过滤：过滤词变了就把光标归零（否则会指着一条不相关的行）。 */
export function dialogType(state: DialogState, ch: string): DialogState {
  return { ...state, filter: state.filter + ch, cursor: 0 }
}

/** 退格：删过滤词（空过滤词时是空操作——模态层不负责删别的东西）。 */
export function dialogBackspace(state: DialogState): DialogState {
  return state.filter === '' ? state : { ...state, filter: [...state.filter].slice(0, -1).join(''), cursor: 0 }
}

/** 移光标：**夹在可见范围内**（到底了就停住）——过滤词**不动**，否则没法「先过滤再挑」。 */
export function dialogMove(state: DialogState, delta: number): DialogState {
  const n = matchItems(state.all, state.filter).length
  if (n === 0) return state
  const cursor = Math.min(Math.max(0, state.cursor + delta), n - 1)
  return cursor === state.cursor ? state : { ...state, cursor }
}

/**
 * 可见窗口的起点：光标在窗内就保持不动，移出窗外才挪（保证窗口**永远含着光标**，
 * 且窗口不越过列表尾部）——即「光标不动窗口就动」。
 */
export function dialogTop(state: DialogState, rows = DIALOG_ROWS): number {
  const n = matchItems(state.all, state.filter).length
  return Math.min(Math.max(0, state.cursor - rows + 1), Math.max(0, n - rows))
}

export interface DialogRow {
  text: string
  /** 光标所在那一行（渲染层加反显）；**只读面板恒为 false**（没有可采纳的行）。 */
  selected: boolean
}

/**
 * 面板行：标题、note（可选）、过滤行、窗口内的候选、计数/无匹配提示。
 * 每行的着色由 `app.ts` 决定（这里只给文本与「是不是光标行」），与 `screen.ts` 的分工一致。
 *
 * **两种形态的排版规矩不同，这是有意的**：
 * - `select` 是一张**表**（标记 + 名字 + 说明三列）：超宽就按显示列裁，宁可少几个字——
 *   让它折行会把三列对齐与「一行一项」的窗口一起毁掉；
 * - `info` 是一份**读数**（`/status` 的日志路径就是全部价值所在）：**不裁**，但**在这里按宽折行**
 *   （刀42）、续行缩进到值列。
 *
 * **一个例外：`intent === 'lesson'`（刀77）**。它是 `select`，但每条的说明是「该怎么做 + 次数 +
 * 证据（哪份会话的哪条事件）」——裁掉尾巴正好切掉证据，而那**正是唯一能让人回去核对的信息**
 * （刀75 的判据：证据必须上屏）。所以这张表按读数折行、续行仍缩进到说明列，与 `info` 同一套折法。
 * 代价是行数会变多：教训面板的候选本来就少（缺省最多 8 条），且它是模态的——摆不下时人可以用过滤词收窄。
 */
export function dialogRows(state: DialogState, width?: number): DialogRow[] {
  const 命中 = matchItems(state.all, state.filter)
  // 「教训候选」虽然是 `select`，但也按读数折（理由见上）；其余 `select` 一律裁
  const 折行 = state.kind === 'info' || state.intent === 'lesson'
  // **只读**与**折行**是两件事（刀77 踩到）：教训面板要折、但它可采纳、也有过滤词。
  // 合用一个变量会让它把过滤行换成「（只读面板）」——那是个假口径（它明明能回车采纳）。
  const 只读 = state.kind === 'info'
  const 有宽 = width !== undefined && width > 0
  /**
   * 一行文字 → 面板行。要折的那些（只读面板与教训候选）**折**、其余**裁**。
   *
   * 只读面板此前是「不裁也不折，交给 ink」（刀16 的取舍：裁掉尾巴等于把路径答成半句话）。
   * 但 ink 按**盒宽**折、续行不补正文缩进 ⇒ 实帧里折出来的续行落到框的最左边
   * （`│ daluo-tui-e2e-…/sessions/s-….jsonl`），与它上面那行 `日志  /private/…` 完全对不上，
   * 看着像框里多了一条无主的路。所以**折在来源处**，续行缩进到**值列**（`2 + 列宽`）。
   */
  const 落 = (t: string, 悬挂 = 0): DialogRow[] =>
    (折行 && 有宽 ? wrapToWidth(t, width, 悬挂) : [有宽 ? clipToWidth(t, width) : t])
      .map((text) => ({ text, selected: false }))
  const rows: DialogRow[] = 落(state.title)
  if (state.note !== '') rows.push(...落(state.note))
  rows.push(...落(只读 ? '（只读面板）' : `过滤：${state.filter}▏`))
  if (命中.length === 0) {
    rows.push(...落('（无匹配）'))
    return rows
  }
  const top = dialogTop(state)
  // 说明列的列位：取**全部候选**里最长的 label（不是过滤后那份）——过滤时列位不跳，双栏才稳；
  // 上限 24 列，免得一个超长模型名把说明推到屏幕外。
  const 列宽 = Math.min(24, Math.max(0, ...state.all.map((it) => displayWidth(it.label)))) + 1
  // 只读面板**不画光标**：它不可采纳，画一个高亮行等于摆一个点不动的入口
  // （位置由下面的计数行如实报出：「第 a–b 项」）。
  const 可采纳 = state.kind === 'select'
  for (const [i, it] of 命中.slice(top, top + DIALOG_ROWS).entries()) {
    const 序号 = top + i
    const 标记 = 可采纳 && 序号 === state.cursor ? '❯ ' : '  '
    // 对齐说明列：按**显示列**补空格（中文标签用 `.length` 补会歪）
    const 说明 = it.describe === '' ? '' : `${' '.repeat(Math.max(1, 列宽 - displayWidth(it.label)))}${it.describe}`
    const 条目 = 落(`${标记}${it.label}${说明}`, 2 + 列宽)
    for (const r of 条目) rows.push({ text: r.text, selected: 可采纳 && 序号 === state.cursor })
  }
  if (命中.length > DIALOG_ROWS) rows.push(...落(`（共 ${命中.length} 项，第 ${top + 1}–${Math.min(top + DIALOG_ROWS, 命中.length)} 项）`))
  return rows
}

/**
 * 状态栏提示（模态层开着时状态栏**让给面板**——同刀11 的处置）。
 *
 * **按宽收档**（刀46，与 `chrome.ts` 的 `helpHint` 同一条理由）：这一行折了会把整帧撑高一行。
 * 真帧（46×24，`/status`）：`会话状态 · ↑↓/PgUp/PgDn 翻行 · Esc/Enter ` + `关闭`——末行只剩两个字，
 * 整帧正好吃掉 24 行 ⇒ **输入区那一行被顶出屏幕**（模态面板压着输入区，屏上唯一能确认它还在的地方
 * 就是那一行）。刀45 只收了帮助那一段，这一支同样是硬拼的，收法照抄：装得下就用最宽的档。
 *
 * 收档只丢「怎么用」，**不丢「怎么退」**：`Esc` 那一句是每一档的最后一段。
 * `宽` 缺省（不带宽的老调用方）⇒ 全档、不裁，行为不变。
 */
export function dialogHint(state: DialogState, 宽?: number): string {
  const 档们 = state.kind === 'info'
    ? [
      [state.title, '↑↓/PgUp/PgDn 翻行', 'Esc/Enter 关闭'],
      [state.title, 'PgUp/PgDn 翻行', 'Esc 关闭'],
      [state.title, 'Esc 关闭'],
      ['Esc 关闭'],
    ]
    : [
      [state.title, '↑↓ 选择', '打字过滤', 'Enter 采纳', 'Esc 取消'],
      [state.title, '↑↓ 选择', 'Enter 采纳', 'Esc 取消'],
      [state.title, 'Enter 采纳', 'Esc 取消'],
      [state.title, 'Esc 取消'],
      ['Esc 取消'],
    ]
  const 拼 = (段: readonly string[]): string => 段.join(' · ')
  const 选 = 宽 === undefined ? 档们[0]! : (档们.find((段) => displayWidth(拼(段)) <= 宽) ?? 档们[档们.length - 1]!)
  const 文 = 拼(选)
  return 宽 === undefined || displayWidth(文) <= 宽 ? 文 : clipToWidth(文, 宽)
}
