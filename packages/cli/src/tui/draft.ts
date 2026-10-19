/**
 * 草稿的两件工具（spec/tui.md 刀22）：`Ctrl+G` **外部编辑器** 与 `Ctrl+S` **暂存**。
 *
 * 与 `panels.ts` / `shell-mode.ts` 同形：**纯语义 + 依赖注入的接线**放一处，`app.ts` 只留一行调用
 * ——于是「先落哪一条、屏上有没有回执、键有没有被吞掉」在单测里可断言（真起编辑器的往返另在
 * `external-editor.ts` 判，终端交接本身由真 pty e2e 判）。
 *
 * **暂存为什么是「对调」而不是「存 / 取」两个动作**：`claudecode` 的 `Ctrl+S` 是同键 toggle
 * （输入非空 → 收进槽并清空输入区；输入空且槽里有 → 取回来）。两条规则合起来正好是
 * **槽与输入区对调**，于是第三种状态（槽里有、输入区也有内容）不必发明新键或覆盖——
 * 覆盖会**静默丢掉**刚写的那条，而对调两边都留着。取用的次序由此唯一：一个键、一条规则。
 *
 * 暂存槽只活在**这次 TUI 进程**里（claudecode 的 `stashedPrompt` 就是一个组件 state）：
 * 它是「先放一下、等下再发」的临时口袋，不是跨会话的输入历史（那个是 `historyRef` 的活）。
 * 同类 `opencode` 的 stash 是**落盘的 50 条栈 + 一个列表面板**——那是另一条路（多条目就得配
 * 浏览/删除的面板），本刀不做：先有「放一下」这件最常发生的事。
 */
import { useApp } from 'ink'
import { useState } from 'react'
import { emptyEditor, editorText, expandPastes, replaceText, type EditorState } from './editor.ts'
import { 编辑草稿, type 编辑结局 } from './external-editor.ts'

/** 一行回执（进消息区，走 `pushSystem`）——两件工具都不改消息之外的屏。 */
const 用法 = '暂存槽与输入区都是空的：`Ctrl+S` 把输入区的草稿收进暂存槽、输入区空着时再按一次取回来'

/** 草稿的一句话描述（回执里用）：屏上几行 + 折叠粘贴块几个（否则「1 行」会瞒掉一大段正文）。 */
function 描述(s: EditorState): string {
  const 行 = `${s.lines.length} 行`
  return s.pastes.size === 0 ? 行 : `${行}（含 ${s.pastes.size} 个折叠粘贴块）`
}

/** 文本行数（`\n` 分段；结尾那个换行不算一行）。 */
function 文本行数(文本: string): number {
  return 文本 === '' ? 0 : 文本.replace(/\n$/, '').split('\n').length
}

/** 草稿「算空」= 去掉空白后什么也没有（只打了几个空格不算一条草稿）。 */
function 空草稿(s: EditorState): boolean {
  return editorText(s).trim() === ''
}

export interface 暂存结果 {
  /** 对调之后的暂存槽（`undefined` = 空槽）。 */
  槽?: EditorState
  /** 对调之后的输入区（`undefined` = 不动——只在「两边都空」那一种情形下出现）。 */
  编辑?: EditorState
  /** 回执一行（**每次按键都要有一句**：这个键不改消息区，不说一句用户不知道发生了什么）。 */
  回执: string
}

/**
 * `Ctrl+S`：把暂存槽与输入区**对调**。四种情形都有确定的行为与回执（见文件头）。
 * 纯函数——槽由调用方持有（壳那边是 `useState`，见 `useDraftTools`）。
 */
export function 暂存对调(槽: EditorState | undefined, 当前: EditorState): 暂存结果 {
  if (空草稿(当前)) {
    if (槽 === undefined) return { 回执: 用法 } // 两边都空：什么也不动，只把用法说清楚
    return { 槽: undefined, 编辑: 槽, 回执: `取回暂存的草稿（${描述(槽)}）` }
  }
  if (槽 === undefined) {
    return { 槽: 当前, 编辑: emptyEditor(), 回执: `草稿已暂存（${描述(当前)}）——输入区空出来了，再按 Ctrl+S 取回` }
  }
  return {
    槽: 当前,
    编辑: 槽,
    回执: `输入区与暂存槽对调了（取回 ${描述(槽)}；原来那条 ${描述(当前)}进了暂存槽）`,
  }
}

/**
 * 外部编辑器的结局 → 「采纳什么 + 回执说什么」。**四种结局各有各的话**，尤其
 * `unavailable`：没设编辑器不是错误，但要明说「本仓不替你兜底 vi」，否则用户会以为功能坏了。
 */
export function 采纳编辑(结局: 编辑结局, 草稿: string): { 文本?: string; 回执: string } {
  switch (结局.kind) {
    case 'edited':
      return {
        文本: 结局.text,
        回执: `外部编辑器改写完了（${文本行数(结局.text)} 行）——Ctrl+Z 还能回到改之前那份`,
      }
    case 'unchanged':
      return { 回执: `编辑器里没改动（草稿仍是 ${文本行数(草稿)} 行）` }
    case 'unavailable':
      return { 回执: '没设 `$VISUAL` / `$EDITOR`——先设一个再用 Ctrl+G（本仓不替你兜底 vi）' }
    case 'failed':
      return { 回执: `外部编辑器没跑成：${结局.message}——草稿没动` }
  }
}

/** 接线要的外部世界（`app.ts` 只喂这些；`跑编辑器` 缺省就是真那一个，测试可换）。 */
export interface DraftHost {
  /** 当前草稿（**取值**给函数，闭包里存常量会过期）。 */
  当前: () => EditorState
  落编辑: (s: EditorState) => void
  落回执: (text: string) => void
  /** 输入区此刻锁着吗（回合在跑）——锁着时**不开编辑器**（见 `外部编辑` 的注释）。 */
  忙: () => boolean
  /** 终端交接（ink 的 `suspendTerminal`）：把屏让给子进程，回来强制重绘。 */
  挂起: (f: () => Promise<void>) => Promise<void>
  /** 真跑一次编辑器（缺省 `编辑草稿`；测试注入假实现，从而不必真起 vim）。 */
  跑编辑器?: (草稿: string) => Promise<编辑结局>
}

export interface DraftTools {
  /** 两个键的处理：返回 `true` = 这个键归草稿工具（调用方直接 return，别再往下分派）。 */
  按键: (input: string, key: { ctrl: boolean; meta: boolean }) => boolean
  暂存: () => void
  外部编辑: () => Promise<void>
}

export function draftTools(
  host: DraftHost,
  槽: EditorState | undefined,
  落槽: (s: EditorState | undefined) => void,
): DraftTools {
  const 跑编辑器 = host.跑编辑器 ?? ((草稿: string) => 编辑草稿(草稿))

  const 暂存 = (): void => {
    const r = 暂存对调(槽, host.当前())
    if (r.编辑 !== undefined) host.落编辑(r.编辑)
    落槽(r.槽)
    host.落回执(r.回执)
  }

  /**
   * `Ctrl+G`。**跑着的时候不开**：那一轮随时会通过 `tui.ts` 的「终端外提示」往 stdout 直接写
   * OSC（标题 / 进度条）——它不走 ink 的帧渲染，交接期间会打到编辑器的屏上。宁可让用户等一轮。
   */
  const 外部编辑 = async (): Promise<void> => {
    if (host.忙()) { host.落回执('这一轮还在跑——终端这会儿归它，跑完再按 Ctrl+G'); return }
    // 草稿在**交接之前**取一次：交接之后 raw mode 关了、ink 也停了输入，用户没机会再改它
    const 草稿 = host.当前()
    // 折叠块**先展开**：编辑器里该看到真东西，而不是 `[粘贴 #1 +42 行]`
    const 原文 = expandPastes(草稿)
    let 结局: 编辑结局 = { kind: 'unavailable' }
    try {
      await host.挂起(async () => { 结局 = await 跑编辑器(原文) })
    } catch (error) {
      host.落回执(`终端交接失败：${error instanceof Error ? error.message : String(error)}——草稿没动`)
      return
    }
    const { 文本, 回执 } = 采纳编辑(结局, 原文)
    // `replaceText`（而不是 `editorFromText`）：**保留撤销栈**——外部编辑器改错了还能 Ctrl+Z
    // 回到改之前那份草稿（同类 `claudecode` 也是在采纳前先 push 一次撤销缓冲）。
    if (文本 !== undefined) host.落编辑(replaceText(草稿, 文本))
    host.落回执(回执)
  }

  return {
    按键: (input, key) => {
      if (!key.ctrl || key.meta) return false
      if (input === 's') { 暂存(); return true }
      if (input === 'g') { void 外部编辑(); return true }
      return false
    },
    暂存,
    外部编辑,
  }
}

/**
 * React 侧的薄壳：**暂存槽必须是渲染状态**——`draftTools` 每次重渲染都会被重建，
 * 槽若活在它的闭包里就等于「每次眨眼都丢一次」。终端交接也在这里取（ink 的 `useApp().suspendTerminal`）：
 * 它是**渲染上下文里的东西**，纯函数那一层不该知道 ink。这一层只做这两件事，语义全在上面。
 */
export function useDraftTools(host: Omit<DraftHost, '挂起'>, 交接?: { 前: () => void; 后: () => void }): DraftTools {
  const [槽, 落槽] = useState<EditorState | undefined>(undefined)
  const { suspendTerminal } = useApp()
  /**
   * 交接前后各给一次机会（刀49 用：**让位期间必须关掉鼠标上报**）。
   * 为什么要有这个钩子：`suspendTerminal` 只管 alt screen 与光标（ink 自己的事），而鼠标上报是我们
   * 主动开的终端级状态——开着它进外部编辑器，那边的鼠标（拖选、点位置）就全变成转义序列打进缓冲区。
   * 放在这里而不是 `app.ts`：交接这件事**只有这里知道**（`suspendTerminal` 在这个 hook 里）。
   */
  const 挂起 = async (f: () => Promise<void>): Promise<void> => {
    交接?.前()
    try { await suspendTerminal(f) } finally { 交接?.后() }
  }
  return draftTools({ ...host, 挂起 }, 槽, 落槽)
}
