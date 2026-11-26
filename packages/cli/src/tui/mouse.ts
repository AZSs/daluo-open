/**
 * 鼠标滚轮（spec/tui.md 刀49）：**终端不会自己滚**——alt screen 没有 scrollback，滚轮事件
 * 只有程序主动「上报」才收得到，否则按下去什么都不会发生（用户原话：「内容无法滚动，只能展示一部分」）。
 *
 * 为什么需要一个模块而不是两行常量：这里全是**协议细节**（xterm 的按钮编码、SGR 与老式 X10 两种上报、
 * 修饰键叠在哪些位上），混进 `app.ts` 会让「谁占着屏、键归谁」那套阅读线索被打断。纯函数、可单测。
 *
 * **只认 SGR（`1006`）**：老式 X10 上报（`ESC [ M` + 三个字节）实测在 ink 里会**裂成两个 input**
 * （`[M` 与后面那三个字节各成一次 data chunk，见 `tui-interactive-e2e.test.ts` 的探针记录），
 * 而 `use-input.js` 对每个 chunk 只 `parseKeypress` 一次 ⇒ 三个字节被当粘贴文本送进来。
 * 现代终端（iTerm2 / Terminal.app / kitty / WezTerm / ghostty / Windows Terminal）都支持 1006。
 *
 * **代价与补偿**：开了上报，终端自己的「按住拖选复制」就交给程序了。补偿是**程序自己实现选中**
 * （`selection.ts`，刀94，对齐 claudecode）：左键拖选、松手写剪贴板、双击选词。仍想用终端原生选择时
 * 按 `Shift` 拖（各终端的逃生口）。`?` 帮助面板里如实说明。
 */

/**
 * 打开上报：**`1002`**（按键 + **按住拖动**的移动事件）+ `1006`（SGR 编码 `ESC [ < b ; x ; y M`）。
 *
 * **`1000` 不够**（2026-11-26 用户实机反馈「选中文字还是没有选中态」的根因）：`1000` 只报
 * 按下/松开/滚轮，**拖动的中间移动收不到** ⇒ 选区永远是零宽 ⇒ 屏上从来不会出现高亮，
 * 而双击（两个按下事件）反而会命中「选词 + 复制」那条路，于是用户看到的是「反复点击出一堆复制回执」。
 * `1002` = button-event tracking（按住时上报移动），正是拖选需要的模式。
 * 不用 `1003`（全量移动上报）：那会把每一次鼠标划过都变成一条 input，白烧 CPU。
 */
export const 开鼠标 = '\u001b[?1002h\u001b[?1006h'

/** 关掉上报（顺序与打开相反）。退出、让位给外部编辑器、以及任何「把终端交出去」的时刻都要写。 */
export const 关鼠标 = '\u001b[?1006l\u001b[?1002l'

/**
 * 兼容：**老版本发的是 `1000`**。从旧的 `1000` 状态切到新版本时先关掉它，避免两种模式叠加
 * （终端会记住 1000 还开着，退出后光标/选中行为会变得奇怪）。
 */
export const 关旧鼠标 = '\u001b[?1000l'

/** 滚一格走几行。`3` 与 vim（`scroll=3`）/ `less` 的手感一致；一屏约 26 行 ⇒ 九格一屏。 */
import { bodyLines, scrollByLines, type TuiModel } from './screen.ts'
import type { Theme } from './theme.ts'

export const 滚轮步长 = 3

/**
 * 从 ink 交上来的 `input` 里认滚轮，返回**净行数**（正 = 往上看更早的内容，与 `scrollByLines`
 * 的 `delta` 同号）。
 *
 * 为什么 input 长这样：`use-input.js` 在非 kitty 协议、非 ctrl 时把 `keypress.sequence` 原样给出，
 * 并切掉开头的 `ESC`（它把孤立的 `ESCAPE` 当成「用户按了 Esc」）⇒ 到手是 `'[<64;10;5M'`。
 * 这个形态实测过（见 spec 刀49 的取证），不靠猜。
 *
 * 按钮编码（xterm）：低 2 位是键号，`+4` shift、`+8` meta、`+16` ctrl、`+32` 拖动、`+64` 滚轮标记。
 * 所以滚轮上 = `64`、下 = `65`，按住修饰键时是 `68`/`69`/`80`/`81`……——**先剥修饰位再判方向**，
 * 否则 `Shift+滚轮` 会完全没反应（而人在终端里按 Shift 恰恰是为了拖选，这一格也没了才叫难用）。
 *
 * 一个 input 里可能紧挨着好几格（滚得快时 pty 会合并），故用 `matchAll` 累加，不做「一个 chunk 一格」的假设。
 */
export function 滚轮行数(input: string): number {
  let 行 = 0
  for (const m of input.matchAll(/\[<(\d+);\d+;\d+[Mm]/g)) {
    const 钮 = Number(m[1])
    if ((钮 & 64) === 0) continue // 不是滚轮：点击 / 拖动 / 释放
    // `& 3`：滚轮上 = 0、下 = 1；`& 2` 那两个（左右滚）我们不动消息区，返回 0
    const 向 = 钮 & 3
    if (向 === 0) 行 += 滚轮步长
    else if (向 === 1) 行 -= 滚轮步长
  }
  return 行
}

/** SGR 鼠标事件（按下 / 释放 / 拖动 / 滚轮）的整段形态；`\u001b` 可选（ink 会切掉开头的 ESC）。 */
const 鼠标事件 = /(?:\u001b)?\[<\d+;\d+;\d+[Mm]/g

/**
 * 这段 `input` **整段**是不是鼠标事件（刀52）。滚轮我们已经认了，但**点击/拖动/释放**同样会到手上，
 * 而 `use-input.js` 不认这种序列 ⇒ 它被当成「用户打了这些字符」，原样插进输入区。
 *
 * 实机（2026-10-19）：用户随手点了一下消息区，输入区里长出 `› [<0;21;33M[<0;21;33M`——两段是
 * 按下与释放各一条。**每点一次就多一串**，看起来像终端坏了。
 *
 * 判据是「**整段**都由鼠标事件组成（去掉这些序列后一个字符不剩）」：这样既不会漏（连缀多段也认），
 * 也不会误吞（真的在粘贴含 `[<` 的文本时，剩下的字符让它返回 false）。
 */
export function 是鼠标序列(input: string): boolean {
  if (input === '') return false
  return input.replace(鼠标事件, '') === ''
}

/**
 * 滚轮事件的**处置**（2026-11-25 从 `app.ts` 搬出）：先把「这一格滚谁」判完，再交给调用方给的三个动作用。
 *
 * 搬出来的理由只有体积（`app.ts` 顶着 800 行红线）；判定顺序不动：**面板 > 帮助 > 消息区**——
 * 与 `app.ts` 当年那段逐字一致。
 */
export function 处理滚轮(input: string, ctl: {
  面板开: boolean
  帮助开: boolean
  移面板: (n: number) => void
  翻帮助: (n: number) => void
  滚动: (n: number) => void
}): boolean {
  const 轮 = 滚轮行数(input)
  if (轮 === 0) return false
  if (ctl.面板开) ctl.移面板(轮)
  else if (ctl.帮助开) ctl.翻帮助(轮)
  else ctl.滚动(轮)
  return true
}

/** 消息区滚动一格（2026-11-25 从 `app.ts` 搬出；行长由**渲染后**的 `bodyLines` 现算）。 */
export function 滚动消息区(model: TuiModel, delta: number, o: { height: number; 主题: Theme; 宽: number }): TuiModel {
  return scrollByLines(model, delta, bodyLines(model, o.主题, o.宽).length, o.height)
}
