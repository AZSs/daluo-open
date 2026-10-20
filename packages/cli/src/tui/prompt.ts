/**
 * **待用户回答的那一层**（`spec/tui.md` 刀58）：权限确认与模型提问共用一套状态机 + 一条通道。
 *
 * 为什么两件事挤在同一层（它们看起来是两种 UI）：
 *
 * | | 权限确认 | 模型提问（`ask_user_question`） |
 * |---|---|---|
 * | 谁发起 | policy ask / Guardian `review` | 模型自己 |
 * | 用户要做的 | 二选一（执行 / 不执行） | 从候选里挑（或自己说） |
 * | 拿不到回答时 | **fail-safe 偏拒**（`spec/c1-permission-ask.md`） | 工具变 error（`spec/ask-user-question.md`） |
 *
 * 交互面完全一样：**屏幕上有一件东西在等你按键，别的都不能动**。分成两套只会让「等待态」有两份实现，
 * 而它恰好是「按错一个键就把一个命令放行」的地方——版本差异在这里的代价最大。
 * 键位与语义照抄两个同类实现（`dsh-TUI` `docs/interaction.md` 的「`ask_user_question` 问卷」
 * 与「工具审批」两节；`claudecode` 的选项表：候选 2–4 项、**自动提供一个自己回答的入口**）：
 *
 * - `↑↓` 移、`1..9` 直选、`Enter` 提交、`Esc`/`Ctrl+C` 取消；
 * - 取消在权限那一侧**等于拒绝**（fail-closed），不是「再想想」；
 * - 多选题 `Space` 勾选；
 * - 选项之外恒有**一行自己回答**（`Tab` 直达、或直接打字）——模型给的候选不全时不必被迫选一个错的。
 *
 * **本文件只有状态机与桥**（渲染在 `chrome.ts` 的 `promptView`，接线在 `app.ts`）。
 * 拆出来的理由同 `overlay-keys.ts`：这条状态机的每条规则都要有判据，而判据不该起 pty。
 */
import type { Key } from 'ink'

import type { UserAnswer, UserQuestion } from '@daluo/core'
import type { PermissionAnswer, PermissionRequest } from '@daluo/core/internal'
import { clipToWidth, displayWidth, sliceColumns, wrapToWidth } from './text-width.ts'

/** 候选的一项（权限那一侧由本文件生成，提问那一侧来自模型）。 */
export interface PromptOption {
  label: string
  description?: string
  /**
   * **权限**那一侧的选项 id（`PermissionOptionId`：`allow-once` / `allow-session` / `deny`…
   * 或 `allow-persist`——见 `spec/permission-response.md` 决策 1「选项由请求方给出」）。
   *
   * 有了 id，位置就不再承载语义：刀67 起确认条可能有三种答案（允许一次 / 本会话总是允许 / 拒绝），
   * 按位置认（`[0]` 允许、`[1]` 拒绝）会在插入第三档时把「拒绝」按成「本会话总是允许」。
   * 提问那一侧的候选没有 id（它们靠文案本身回给模型）。
   */
  id?: string
}

/**
 * 一件正在等回答的事。
 *
 * `id` 是桥发的序号——**壳把它当渲染状态的键**：同一个 id 下用户的按键累积在同一份 `PromptState` 里，
 * 换了 id 就重新起一份（否则上一件答案的游标会落到下一件上，`dialog.ts` 的 `intent` 那条教训同源）。
 */
export interface PendingPrompt {
  id: number
  kind: 'permission' | 'question'
  /** 权限：触发它的工具名（`bash`）；提问：空串。 */
  title: string
  question: string
  options: readonly PromptOption[]
  multiSelect: boolean
}

/** 用户的回答（桥与 UI 之间流通的形状）。 */
export type PromptReply =
  /** 权限：回**选项 id**（不猜语义——语义在 `effectOfOption` 那一处）。 */
  | { kind: 'permission'; optionId: string }
  | { kind: 'question'; answer: UserAnswer }

/**
 * 一层的**全部可变量**：游标 / 多选勾选 / 自己回答的文本。
 *
 * 游标的**最后一位是「自己回答」那一行**（`cursor === options.length`）——把它算进游标而不是另设
 * `editing: boolean`：否则「在多选第 3 项时按 Tab」会出现「游标还在 3、编辑态却是 4」这种两份真相。
 */
export interface PromptState {
  /** 属于哪一件（见 `PendingPrompt.id`）。 */
  id: number
  cursor: number
  /** 多选题勾选的**选项下标**（升序、去重）。 */
  checked: readonly number[]
  /** 「自己回答」那一行的文本。 */
  text: string
  /**
   * 「自己回答」那一行的**光标位置**（码点索引，0 = 行首）。
   *
   * **缺省 = 末尾**（刀81）：`text` 被外部直接改掉的地方（手写 state 的判据、将来的回填）不必
   * 同步它，语义也与刀81 之前一致——那时这一行只会在末尾追加，光标恒在尾。
   */
  caret?: number
}

/**
 * 权限右侧那两个答案的文案**按场景覆盖**（刀62）。
 *
 * 缺省那两句（`允许这一次` / `拒绝`）说的是**工具调用**。可这条通道不只给工具用：`/danger` 也是
 * 「要你点头才能改的一件事」，而它屏幕上写着「允许这一次 · 执行这次调用」——答非所问（刀61 那条
 * 「问句要有对象」的同一类毛病：字对，指的东西不对）。位置语义不变（`[0]` 允许 / `[1]` 拒绝）。
 */
export interface 确认选项 {
  允许?: PromptOption
  拒绝?: PromptOption
}

/** 权限那两侧的固定文案：**允诺在前、拒在后**（与 `readline` 的 `[y/N]` 同序，但默认焦点在拒）。 */
const 允许项: PromptOption = { label: '允许这一次', description: '执行这次调用（仅这次）' }
const 拒绝项: PromptOption = { label: '拒绝', description: '不执行，把「用户拒绝」回给模型' }

/**
 * 初始状态：**权限的游标落在「拒绝」上**。
 *
 * 这是 fail-safe 的一部分，不是审美选择：确认条弹出来的一瞬间用户可能正好在按 `Enter`
 * （上一个动作的惯性），焦点落在「拒绝」上则那一下只是拒绝；落在「允许」上则它成了一次放行。
 * 同类实现也把默认焦点放在拒绝（`dsh-TUI` 的审批面板：`Esc`/`Ctrl+C` 一律拒绝）。
 * 提问没有安全方向，游标从第 1 项起。
 * 例外（2026-10-19）：computer-use 的首次同意也走 question，但它是**任务级、可撤销**的授权，
 * 产品决定保留第 1 项=允许（Enter 确认、Esc 拒绝）——见 `spec/mcp-client.md` 的「应用级同意」。
 */
export function initialPromptState(p: PendingPrompt): PromptState {
  const 选项数 = p.options.length
  return {
    id: p.id,
    // 权限的「拒绝」**恒在末位**（`permissionOptionsFor` 的投影顺序，构造处也照它排）⇒ 游标取末位。
    // 不能写死第 2 项：有 `allow-session` 时第 2 项是「本会话总是允许」——把默认焦点落在放行上是
    // 一次真实的误触面（上一个动作的 Enter 惯性，见文件头）。
    cursor: p.kind === 'permission' ? Math.max(0, 选项数 - 1) : 0,
    checked: [],
    text: '',
  }
}

/** 壳拿到的东西：新状态 +（可能）这一件的回答；`consumed` 恒真（这一层是模态的）。 */
export interface PromptKeyResult {
  state: PromptState
  reply?: PromptReply
}

/** 选项的提交结果（单选）。 */
function 选(p: PendingPrompt, s: PromptState, i: number): PromptKeyResult {
  const opt = p.options[i]
  if (opt === undefined) return { state: s }
  if (p.kind === 'permission') {
    // 权限按**选项 id**取义（不按位置、也不按文案）：位置有第三档之后就不承载语义了。
    // 没有 id 的项（构造方漏了）当**拒绝**收——fail-closed，宁可多问一次也别放行。
    return { state: s, reply: { kind: 'permission', optionId: opt.id ?? 'deny' } }
  }
  return { state: s, reply: { kind: 'question', answer: { answer: opt.label, selected: [opt.label] } } }
}

/** 自由文本的提交（提问那一侧；文本为空 ⇒ 不提交——空回车不该把一件提问答成「(无回答)」）。 */
function 交文本(p: PendingPrompt, s: PromptState): PromptKeyResult {
  const text = s.text.trim()
  if (text === '') return { state: s }
  if (p.multiSelect) {
    // 多选 + 自己回答：两者都要交给模型（`answer` 是补充，`selected` 是勾选；
    // `ask-user-question.ts` 会把两者都写进工具结果——静默丢掉用户的字是不可接受的）。
    const selected = s.checked.map((i) => p.options[i]?.label).filter((x): x is string => x !== undefined)
    return { state: s, reply: { kind: 'question', answer: { answer: text, ...(selected.length > 0 ? { selected } : {}) } } }
  }
  return { state: s, reply: { kind: 'question', answer: { answer: text } } }
}

/**
 * 一件的键位。**所有键都被吞掉**（模态层：漏下去的键会在看不见的地方改输入区，同 `overlay-keys.ts`
 * 那段模态层的处置）。顺序即优先级。
 */
export function promptKey(p: PendingPrompt, s: PromptState, input: string, key: Key): PromptKeyResult {
  const 选项数 = p.options.length
  /** 「自己回答」那一行的游标位置（恒在选项之后）。 */
  const 自由行 = 选项数
  /** 提问恒有「自己回答」入口；权限没有（确认只有两个答案）。 */
  const 可自由 = p.kind === 'question'
  const 在自由行 = 可自由 && s.cursor === 自由行

  // ① 取消：权限 = 拒绝（fail-closed），提问 = 空回答（工具回 `(无回答)`）。
  if (key.escape || (key.ctrl && input === 'c')) {
    return {
      state: s,
      reply: p.kind === 'permission' ? { kind: 'permission', optionId: 'deny' } : { kind: 'question', answer: { answer: '' } },
    }
  }

  // ② 提交。
  if (key.return) {
    if (在自由行) return 交文本(p, s)
    if (p.multiSelect) {
      const selected = s.checked.map((i) => p.options[i]?.label).filter((x): x is string => x !== undefined)
      // 一个都没勾：**不提交**（空 Enter 不该被模型读成「用户什么都没选」这种事实）
      if (selected.length === 0) return { state: s }
      const text = s.text.trim()
      return {
        state: s,
        reply: { kind: 'question', answer: { answer: text, selected } },
      }
    }
    return 选(p, s, s.cursor)
  }

  // ③ 上下移（选项 + 自己回答那一行，循环）。自由行里方向键仍换行——单行文本用不到左右移动。
  if (key.upArrow || key.downArrow) {
    const 上界 = 选项数 + (可自由 ? 1 : 0)
    if (上界 <= 0) return { state: s }
    const cursor = key.upArrow ? (s.cursor <= 0 ? 上界 - 1 : s.cursor - 1) : (s.cursor + 1 >= 上界 ? 0 : s.cursor + 1)
    return { state: { ...s, cursor } }
  }

  // ④ Tab：切「选项 ↔ 自己回答」。
  if (key.tab && 可自由) return { state: { ...s, cursor: 在自由行 ? 0 : 自由行 } }

  // ⑤ 多选勾选（空格）。自由行里空格是**输入的空格**，不是勾选。
  if (input === ' ' && p.multiSelect && !在自由行) {
    const i = s.cursor
    const checked = s.checked.includes(i) ? s.checked.filter((x) => x !== i) : [...s.checked, i].sort((a, b) => a - b)
    return { state: { ...s, checked } }
  }

  // ⑥ 数字直选（选项上）：单选直接提交、多选切换勾选（`dsh-TUI` 的 `1`/`2` 与 `claudecode` 的编号）。
  if (/^[1-9]$/u.test(input) && !在自由行) {
    const i = Number(input) - 1
    if (i < 选项数) {
      if (p.multiSelect) {
        const checked = s.checked.includes(i) ? s.checked.filter((x) => x !== i) : [...s.checked, i].sort((a, b) => a - b)
        return { state: { ...s, checked } }
      }
      return 选(p, s, i)
    }
  }

  // ⑦ 权限的 `y`/`n` 快捷（`readline` 的老习惯，别让常年用 `daluo chat` 的人多学一套）。
  // **按 id 找下标**：`y` 是「允许一次」、`n` 是「拒绝」——不能按第 1/2 项取
  //（有 `allow-session` 时第 2 项是放行，`n` 会一次放行并记下会话授予）。
  if (p.kind === 'permission') {
    const 要 = input.toLowerCase() === 'y' ? 'allow-once' : input.toLowerCase() === 'n' ? 'deny' : undefined
    if (要 !== undefined) {
      const i = p.options.findIndex((o) => o.id === 要)
      if (i >= 0) return 选(p, s, i)
    }
  }

  // ⑧ 编辑「自己回答」那一行（**有光标**，刀81）。
  //
  // 此前这一格只能**末尾追加 / 末尾退格**，`←→` 什么都不做（注释还写着「单行文本用不到左右移动」）——
  // 而它恰恰是「屏上正等你开口」时唯一要打字的地方：模型给的候选不合意，你打一句话，中间打错一个字
  // 就只能把后面全删掉重打。旧实现连「看得到」都不成立（`裁首` 只留尾巴），长度一过一行就只能盲打。
  //
  // 键位与输入区（`editor.ts`）同义：`←→` 移、`Ctrl+A/E` 行首/行尾、`Ctrl+U/K/W` 删到行首/行尾/前一词、
  // `Backspace` 删光标前、`Delete` 删光标处（此前两键同义都删末尾，那是没有光标时的必然结果）。
  if (在自由行) {
    const 字 = [...s.text]
    const 光 = 光位(s)
    /** 改完文本：光标落到 `新光`（一次操作只改一处，不让两个数各算各的）。 */
    const 落 = (next: string[], 新光: number): PromptKeyResult =>
      ({ state: { ...s, text: next.join(''), caret: 新光 } })
    if (key.leftArrow) return { state: { ...s, caret: Math.max(0, 光 - 1) } }
    if (key.rightArrow) return { state: { ...s, caret: Math.min(字.length, 光 + 1) } }
    if (key.backspace) {
      if (光 === 0) return { state: s }
      字.splice(光 - 1, 1)
      return 落(字, 光 - 1)
    }
    if (key.delete) {
      if (光 >= 字.length) return { state: s }
      字.splice(光, 1)
      return 落(字, 光)
    }
    if (key.ctrl) {
      const 键 = input.toLowerCase()
      if (键 === 'a') return { state: { ...s, caret: 0 } }
      if (键 === 'e') return { state: { ...s, caret: 字.length } }
      if (键 === 'u') return 落(字.slice(光), 0)
      if (键 === 'k') return 落(字.slice(0, 光), 光)
      if (键 === 'w') {
        // 删光标前一个词：先跳过空白、再跳过非空白（与 `editor.ts` 的 `Ctrl+W` 同口径）。
        let i = 光
        while (i > 0 && 字[i - 1] === ' ') i--
        while (i > 0 && 字[i - 1] !== ' ') i--
        字.splice(i, 光 - i)
        return 落(字, i)
      }
      return { state: s }
    }
    if (key.meta || input === '') return { state: s }
    // 整段收（一个 chunk 可能两三个中文字，见文件头与 `overlay-keys.ts` 同一条注记）。
    if (input >= ' ') {
      字.splice(光, 0, ...input)
      return 落(字, 光 + [...input].length)
    }
    return { state: s }
  }

  // ⑨ 在选项行**直接打字** = 去「自己回答」并把这几个字带上（`dsh-TUI` 的「不必先 Tab」）。
  if (可自由 && !key.ctrl && !key.meta && input >= ' ' && input !== ' ') {
    const 文本 = s.text + input
    return { state: { ...s, cursor: 自由行, text: 文本, caret: [...文本].length } }
  }
  return { state: s }
}

/** 提示行的一档（从宽到窄，装不下就退一档——同 `dialogHint` / `helpHint`）。 */
function 提示档(p: PendingPrompt): string[][] {
  if (p.kind === 'permission') {
    return [
      ['↑↓ 选择', 'Enter 确认', 'y 允许', 'n 拒绝', 'Esc 拒绝'],
      ['↑↓ 选择', 'Enter 确认', 'Esc 拒绝'],
      ['Enter 确认', 'Esc 拒绝'],
      ['Esc 拒绝'],
    ]
  }
  if (p.multiSelect) {
    return [
      ['↑↓ 选择', 'Space 勾选', 'Tab 自己回答', 'Enter 提交', 'Esc 取消'],
      ['↑↓ 选择', 'Space 勾选', 'Enter 提交', 'Esc 取消'],
      ['Space 勾选', 'Enter 提交', 'Esc 取消'],
      ['Enter 提交', 'Esc 取消'],
      ['Esc 取消'],
    ]
  }
  return [
    ['↑↓ 选择', 'Tab 自己回答', 'Enter 确认', 'Esc 取消'],
    ['↑↓ 选择', 'Enter 确认', 'Esc 取消'],
    ['Enter 确认', 'Esc 取消'],
    ['Esc 取消'],
  ]
}

/** 状态栏那一行（提问占着屏时状态栏让给它——同 `dialogHint` 的处置）。 */
export function promptHint(p: PendingPrompt, 宽?: number): string {
  const 档们 = 提示档(p)
  const 拼 = (段: readonly string[]): string => 段.join(' · ')
  const 选 = 宽 === undefined ? 档们[0]! : (档们.find((段) => displayWidth(拼(段)) <= 宽) ?? 档们[档们.length - 1]!)
  const 文 = 拼(选)
  return 宽 === undefined || displayWidth(文) <= 宽 ? 文 : clipToWidth(文, 宽)
}

/** 一行渲染（`tone` 决定颜色，文本本身在纯函数里定死——判据断言文本，不测颜色）。 */
export interface PromptRow {
  text: string
  tone: '标题' | '正文' | '选项' | '选中' | '自由' | '提示'
  selected: boolean
}

/** 正文最多折几行（终端矮的时候再收一档：提问块高 3 行等于把消息区挤没了）。 */
export function 正文行数上限(termRows: number): number {
  return termRows >= 28 ? 4 : termRows >= 22 ? 3 : 2
}

/**
 * 提问块里的行（**不含边框**；渲染那边加圆角框与左右各 1 列内边距，故这里的 `宽` 是
 * `内容宽 - 4`，与 `modalPanel` 同一口径）。
 *
 * 版面（自上而下）：
 * ```
 * 需要你确认 · bash          ← 标题（强调）
 * 要执行：echo GUARD-OK      ← 正文（折行，最多 N 行；**第一行是对象**，审查模型的疑虑排最后）
 * 命令只读且无破坏性，但…
 *
 * ❯ 1. 允许这一次             ← 选项（游标行反显/强调，编号次要）
 *   2. 拒绝   不执行…
 *
 * 自己回答…  （Tab）           ← 自由行（未激活时是灰提示，激活时是输入框）
 * ```
 * 选项之间不留空行：它们是**一张表**（同一份判据的两三个答案），隔开会让「一共几个答案」读不清。
 */
export function promptRows(p: PendingPrompt, s: PromptState, 宽: number, 正文上限: number): PromptRow[] {
  const 有效宽 = Math.max(1, 宽)
  const rows: PromptRow[] = []
  const 标题 = p.kind === 'permission'
    ? `需要你确认${p.title === '' ? '' : ` · ${p.title}`}`
    : '模型在问你'
  rows.push({ text: clipToWidth(标题, 有效宽), tone: '标题', selected: false })

  const 正文 = p.question.trim() === '' ? [] : p.question.split('\n').flatMap((line) => wrapToWidth(line, 有效宽))
  for (const [i, line] of 正文.slice(0, 正文上限).entries()) {
    const 末 = i === 正文上限 - 1 && 正文.length > 正文上限
    // 截断留痕：宁可少几个字，也不让「还有话说」这件事看不出来（同 `menuRow` 的 `…`）。
    rows.push({ text: 末 ? clipToWidth(`${line} …`, 有效宽) : line, tone: '正文', selected: false })
  }
  rows.push({ text: '', tone: '正文', selected: false })

  for (const [i, opt] of p.options.entries()) {
    const 选中 = i === s.cursor
    const 勾 = p.multiSelect ? (s.checked.includes(i) ? '[x] ' : '[ ] ') : ''
    const 前 = `${选中 ? '❯ ' : '  '}${勾}${i + 1}. ${opt.label}`
    // 说明接在同一行（裁）：选项表是「一行一项」的东西，折行会把编号与说明读散（同 `menuRow`）。
    const 后 = opt.description !== undefined && opt.description !== '' ? `  ${opt.description}` : ''
    rows.push({ text: clipToWidth(`${前}${后}`, 有效宽), tone: 选中 ? '选中' : '选项', selected: 选中 })
  }

  if (p.kind === 'question') {
    const 在自由行 = s.cursor === p.options.length
    const 提示 = p.multiSelect && s.checked.length > 0 ? `（已勾 ${s.checked.length} 项）` : ''
    const 文本 = s.text === ''
      ? `${在自由行 ? '❯ ' : '  '}自己回答…${在自由行 ? '▏' : ''}${提示}`
      : `${在自由行 ? '❯ ' : '  '}${在自由行 ? 自由行窗口(s.text, 光位(s), 有效宽 - 3) : `▏${裁首(s.text, 有效宽 - 3)}`}${提示}`
    rows.push({ text: clipToWidth(文本, 有效宽), tone: 在自由行 ? '自由' : '提示', selected: 在自由行 })
  }
  return rows
}

/**
 * 「自己回答」的光标落在第几个**码点**（缺省 = 末尾，见 `PromptState.caret`），并夹进 `[0, 长度]`。
 *
 * 夹一次是必要的：`text` 与 `caret` 是两个字段，`text` 被外部改短（回填/清空）之后 `caret`
 * 会落在界外——不夹就是「光标停在字后面很远的地方」，插入与退格都跟着错位。
 */
function 光位(s: PromptState): number {
  const 长 = [...s.text].length
  return Math.min(Math.max(0, s.caret ?? 长), 长)
}

/**
 * 自由行那一格的横向窗口（刀81）：**以光标为锚**，`▏` 在光标处而不是恒在末尾。
 *
 * 为什么不是 `裁首`：裁首只留尾巴（因为旧实现光标恒在末尾），一旦光标能移到中间，留尾巴就等于
 * 「你在字中间打，屏上只显示后半句」——看不到自己改的是哪儿。窗口规则与输入区
 * （`chrome.ts` 的 `inputWindow`）同一个取舍：**光标靠右**（左侧多给，右侧至少留 1/4 好让
 * 「后面还有字」看得出来），放得下就整句显示、一个字都不裁。
 *
 * 自己写而不复用 `inputWindow`：那个函数按 **UTF-16 下标**取光标处那一个字符（`charAt`），
 * emoji 会被切掉半个代理对；这里只用码点数组，`文宽` 也只数显示列。
 */
function 自由行窗口(text: string, caret: number, 文宽: number): string {
  const 字 = [...text]
  const 光 = Math.min(Math.max(0, caret), 字.length)
  const 前 = 字.slice(0, 光).join('')
  const 后 = 字.slice(光).join('')
  const 前宽 = displayWidth(前)
  const 后宽 = displayWidth(后)
  const 宽 = Math.max(1, 文宽)
  if (前宽 + 后宽 <= 宽) return `${前}▏${后}`
  // 超宽：右侧**最多**留 1/4（光标在后面时右侧自然就没了），省下的全给左侧
  const 右显 = Math.min(后宽, Math.floor(宽 / 4))
  const 左显 = Math.min(前宽, Math.max(0, 宽 - 右显))
  const 右 = Math.min(后宽, Math.max(0, 宽 - 左显))
  return `${sliceColumns(前, Math.max(0, 前宽 - 左显), 左显)}▏${sliceColumns(后, 0, 右)}`
}

/** 长输入只留**尾巴**（正在打的字在末尾，头被裁掉看不出来——同输入区的横向开窗取舍）。 */
function 裁首(text: string, 宽: number): string {
  if (displayWidth(text) <= 宽) return text
  const 字 = [...text]
  while (字.length > 0 && displayWidth(字.join('')) > Math.max(1, 宽)) 字.shift()
  return 字.join('')
}

/** 提问块整块占几行（含上下边框）：`app.ts` 的 `height` 算式与渲染要**用同一个数**（刀29 的教训）。 */
export function promptHeight(p: PendingPrompt, s: PromptState, 宽: number, 正文上限: number): number {
  return promptRows(p, s, 宽, 正文上限).length + 2
}

// ───────────────────────────── 桥 ─────────────────────────────

/**
 * 装配方持有的那条通道：core 的 `askUser`（布尔）与 `askQuestion`（问答）都接到这里，
 * 壳（`app.ts`）订阅它、把队首那件画出来、按键后 `settle` 回去。
 *
 * **不使用 `useState` 传递**：等待发生在 React 之外（工具执行在 runner 里），只有「队列变了」这一个
 * 事件；`useSyncExternalStore` 正好是这个语义（`current` 必须返回稳定引用）。
 *
 * **一次只有一件在屏上，但队列是真队列**：子代理/团队会并发发起确认（`spec/permission-provenance.md`
 * 的来源就是它们），丢掉后来的那件会让某个工具永远等下去。FIFO 与 `dsh-TUI` 的问卷同一处置。
 */
export interface PromptBridge {
  /** 这一入口有没有 UI（headless `daluo tui <prompt>` 没有 ⇒ 不要给 core 装任何通道）。 */
  readonly 可用: boolean
  /** 权限确认（`RunInput.askUser` 的形状）。不可用 ⇒ 恒 `false`（fail-safe 偏拒）。 */
  confirm: (question: string, 选项?: 确认选项) => Promise<boolean>
  /** 模型提问（`RunInput.askQuestion` 的形状）。不可用 ⇒ 抛（工具变 error，不留悬挂）。 */
  ask: (q: UserQuestion) => Promise<UserAnswer>
  /**
   * **结构化权限确认**（`RunInput.askPermission` 的形状，刀67）：选项**由请求方给出**
   * （`PermissionOption[]`，含 `effect`），这里只负责摆出来 + 回 id。
   *
   * 与 `confirm` 的分工：`confirm` 是**布尔**通道（Guardian `review`、`/danger`、判重确认都用它），
   * 只有「要不要」这一个问题；权限 ask 走这条，因为它的答案有**不止两档**
   * （允许一次 / 本会话总是允许 / 拒绝——将来还有「写进设置」）。
   * 不可用 ⇒ `deny`（fail-closed，同 `confirm` 的 `false`）。
   */
  askPermission: (request: PermissionRequest) => Promise<PermissionAnswer>
  /** 队首那件（没有就是 `null`）——`useSyncExternalStore` 的 `getSnapshot`。 */
  current: () => PendingPrompt | null
  subscribe: (fn: () => void) => () => void
  /** 壳回答案（id 必须是队首那件；不认识/已答过 ⇒ 什么都不做）。 */
  settle: (id: number, reply: PromptReply) => void
}

interface Waiter {
  prompt: PendingPrompt
  resolve: (reply: PromptReply) => void
}

/**
 * 布尔确认摆成的两个候选：**允许在前、拒在后**（id 分别是 `allow-once` / `deny`，
 * 与结构化那条同一套 id —— 于是「按 id 取义」在两条路上是同一条规则）。
 * 文案可被这一次覆盖（见 `确认选项`）。
 */
function 权限问题(question: string, 文案?: 确认选项): { question: string; options: PromptOption[] } {
  // 第一行习惯上已经是「Guardian 拿不准…」这类句子；有换行就用第一行当标题外的正文，原样保留。
  return {
    question: question.trim(),
    options: [{ ...(文案?.允许 ?? 允许项), id: 'allow-once' }, { ...(文案?.拒绝 ?? 拒绝项), id: 'deny' }],
  }
}

/**
 * 结构化权限请求 → 摆上屏的候选（刀67）。**只丢一种选项：`modify`（改后批准）**——
 * 它要求用户把输入改掉再批，TUI 的确认条没有编辑输入的位置（模型给的 JSON 打进输入框再回填是一整套
 * 编辑器功能），记在 spec 的 Out of Scope。丢掉它不影响别的档：请求方给的其余选项原样摆出。
 */
function 权限候选(request: PermissionRequest): PromptOption[] {
  return request.options
    .filter((o) => o.effect.kind !== 'modify')
    .map((o) => ({ label: o.label, id: o.optionId, ...(o.description !== undefined ? { description: o.description } : {}) }))
}

export function createPromptBridge(opts: { 可用: boolean }): PromptBridge {
  const 队: Waiter[] = []
  const 听众 = new Set<() => void>()
  let 序号 = 0
  const 通知 = (): void => { for (const fn of 听众) fn() }

  const 问 = (件: Omit<PendingPrompt, 'id'>): Promise<PromptReply> => {
    if (!opts.可用) return Promise.reject(new Error('当前入口没有提问通道'))
    const id = ++序号
    return new Promise<PromptReply>((resolve) => {
      队.push({ prompt: { ...件, id }, resolve })
      通知()
    })
  }

  const settle = (id: number, reply: PromptReply): void => {
    const 头 = 队[0]
    if (头 === undefined || 头.prompt.id !== id) return
    队.shift()
    头.resolve(reply)
    通知()
  }

  return {
    可用: opts.可用,
    current: () => 队[0]?.prompt ?? null,
    subscribe: (fn) => { 听众.add(fn); return () => { 听众.delete(fn) } },
    settle,
    confirm: async (question: string, 选项?: 确认选项): Promise<boolean> => {
      if (!opts.可用) return false // fail-safe 偏拒（同 `createConfirmChannel` 无 tty 的处置）
      const { question: 正, options } = 权限问题(question, 选项)
      const reply = await 问({ kind: 'permission', title: '', question: 正, options, multiSelect: false })
      // 只有 `allow-once` 算放行（`deny` 与任何认不出的 id 都按拒收——fail-closed）
      return reply.kind === 'permission' && reply.optionId === 'allow-once'
    },
    askPermission: async (request: PermissionRequest): Promise<PermissionAnswer> => {
      if (!opts.可用) return { kind: 'deny' }
      const options = 权限候选(request)
      // 一个能摆的选项都没有（请求方只给了 `modify`）⇒ 拒，而不是摆一张空表
      if (options.length === 0) return { kind: 'deny' }
      const reply = await 问({ kind: 'permission', title: request.toolName, question: request.question, options, multiSelect: false })
      const 选中 = reply.kind === 'permission' ? request.options.find((o) => o.optionId === reply.optionId) : undefined
      // 语义**只从 `effect` 一处取**（同 `resolvePermissionAnswer` 的纪律：不按 id 字符串猜）
      const 效果 = 选中?.effect
      switch (效果?.kind) {
        case 'allow':
          return { kind: 'allow' }
        case 'allow-session':
          return { kind: 'allow-session' }
        case 'allow-persist':
          // 规则由请求方预置在选项里，**原样**带出去：壳不推导「该写哪条」（刀67b）
          return { kind: 'allow-persist', rule: 效果.rule }
        case 'modify':
          return { kind: 'deny' } // 上面已过滤：走到这里只可能是请求方塞了无法呈现的档
        default:
          return { kind: 'deny' }
      }
    },
    ask: async (q: UserQuestion): Promise<UserAnswer> => {
      const 候选 = Array.isArray(q.options) ? q.options.filter((o) => typeof o?.label === 'string') : []
      const reply = await 问({
        kind: 'question',
        title: '',
        question: q.question,
        options: 候选.map((o) => ({ label: o.label, ...(o.description !== undefined ? { description: o.description } : {}) })),
        multiSelect: q.multiSelect === true,
      })
      return reply.kind === 'question' ? reply.answer : { answer: '' }
    },
  }
}
