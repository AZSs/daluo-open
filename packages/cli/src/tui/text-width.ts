/**
 * 显示列宽 / 按宽裁剪 / 按宽折行 / 按列开窗（刀14 起，折行是刀29、开窗是刀30）：**一处实现，五处消费**
 * （状态栏 `status-bar.ts`、选择器 `dialog.ts`、版式 `layout.ts`、补全表与帮助 `chrome.ts`/`commands.ts`、
 * 输入区的横向窗口 `chrome.ts`）。
 *
 * 为什么不各写一份：宽度这件事有个只在中文下才暴露的坑——`String.length` 数的是**码元**，
 * 而中日韩/全角/emoji 在终端里占**两列**。按 `.length` 裁出来的中文行会比屏幕上长一倍，
 * 于是 ink 把超宽行**硬折**，一个「一行读数」就把上面的输入区挤下去。两处各写一份，
 * 迟早只有一处记得这件事（本仓同族教训：口径散在入口必漂移）。
 *
 * **裁还是折**（刀29 把这条规矩写成一对函数）：`clipToWidth` 给**列表**（候选表——一行一条、
 * 一眼扫过去挑一条，多出来的说明宁可截断也不能换成第二行）；`wrapToWidth` 给**文档**
 * （帮助正文——裁掉尾巴等于把一句操作说明答成半句话，宁可折行也不丢字）。
 */
import stringWidth from 'string-width'

/** 这个字符串在终端里占多少**列**（不是多少码元）。 */
export function displayWidth(text: string): number {
  return stringWidth(text)
}

/** 按显示列截断（加省略号）；装得下就**原样返回**（不加一个多余的 `…`）；`width <= 1` ⇒ 空串。 */
export function clipToWidth(text: string, width: number): string {
  if (displayWidth(text) <= width) return text
  if (width <= 1) return ''
  let out = ''
  let w = 0
  for (const ch of text) {
    const cw = displayWidth(ch)
    if (w + cw > width - 1) break
    out += ch
    w += cw
  }
  return `${out}…`
}

/**
 * 按**显示列**取一窗（刀30）：从第 `起` 列起取 `宽` 列；跨越窗口边界的宽字符**不切半格**（跳过）。
 *
 * 给**输入区**用：草稿比版心长时，屏幕上只画贴着光标的那一窗（`readline`/`bash`/`claude` 的提示行
 * 全是这个行为）。**输入区不能折行**：折出来的第二行会照样把根盒撑大 —— ink 的根盒是内容高度，
 * 而「输入区与状态栏恒在最后两行」正是整套版式（刀23 的钉底）赖以成立的前提。
 */
export function sliceColumns(text: string, 起: number, 宽: number): string {
  if (宽 <= 0) return ''
  const 止 = 起 + 宽
  let 列 = 0
  let out = ''
  for (const ch of text) {
    const w = displayWidth(ch)
    if (列 + w > 止) break
    if (列 >= 起) out += ch
    列 += w
  }
  return out
}

/**
 * **避头点**（行首禁则，刀35）：这些字符不许出现在一行**开头**。
 * 中文排版的老规矩——标点跟着前一句走；行首冒出一个句号，读起来像上一行被截断了。
 */
const 避头点 = new Set([...'、。，．：；？！）］｝〕〉》」』】〙〗〟’”｠»・…‥～%‰℃,.;:?!)]}'])

/**
 * **避尾点**（行尾禁则，刀35）：这些字符不许出现在一行**末尾**。
 * 开括号/开引号挂在行尾，等于把后半句整个甩到下一行（`│ 引用（` 后面空一片，最难看）。
 */
const 避尾点 = new Set([...'（［｛〔〈《「『【〘〖〝‘“｟«([{'])

/**
 * **ASCII 词字**（空格之后、`~` 之前的可见 ASCII）——刀39：只有断在**它中间**才值得退回空白处。
 *
 * 折行有两条断点规则：优先断在空白（不把 `rewind` 劈成 `/re` + `wind`）、没空白就按列断。
 * 中文正文里两者会打架：`—  编辑区内走光标…` 这种「一个空格后面跟着一长串中文」的句子，
 * 「最后一个装得下的空白」在**第 12 列**，而按列能折到第 74 列——退到空白等于白扔 62 列
 * （80 列实帧里 `/help` 就是这么一片参差）。中文本来就能在任意字间断，所以：**按列断会不会
 * 劈开一个 ASCII 词**才是该问的问题（URL、标识符、路径不许劈；汉字随便断）。
 */
export function 是词字(ch: string | undefined): boolean {
  return ch !== undefined && ch > ' ' && ch <= '~'
}

/**
 * 把断点退到**不违反避头尾**的位置（刀35）：一次退一个字，直到「行首那个字不是避头点」
 * 且「行尾那个字不是避尾点」。
 *
 * 为什么是**往回退**（追い出し）而不是把标点硬塞进上一行（追い込み）：塞进去就是**超宽**，
 * 终端会自己再折一次，把整行的版式打乱（刀29/31 的教训）。往回退只会让上一行少一个字、
 * 下一行多一个字——两行都还在宽里。
 *
 * `下界` 是本行起点（退到 `下界 + 1` 就打住：一行至少留一个字，否则原地打转）。
 * 连续标点（`……`、`」》`）会连着退几步，退到下界为止。
 */
export function 退回禁则(字: readonly (string | undefined)[], 断: number, 下界: number): number {
  let i = 断
  while (i > 下界 + 1) {
    const 首 = 字[i]
    const 末 = 字[i - 1]
    if (首 === undefined || 末 === undefined) break
    if (!避头点.has(首) && !避尾点.has(末)) break
    i--
  }
  return i
}

/**
 * 按**显示列**折行（刀29）：**优先在空白处断**（不会把 `rewind` 劈成 `/re` + `wind`），一段里没有空白
 * 可断（中文正文、长 token）才按列硬断；续行缩进 `indent` 列（悬挂缩进）；宽字符按 `displayWidth`
 * 记，不切半格。装得下就原样返回（**一行进一行出**，调用方不必先判一次宽度）。
 *
 * **为什么不交给 ink 折**（原来的做法，实帧量到两处翻车）：ink 按**盒宽**折、续行只重写盒的
 * padding，**不补正文自己的缩进**——候选表条目缩进 4 列、续行回到 2 列，读起来像凭空多出来几条
 * 命令；帮助正文同理（`/re` 与 `wind` 被劈到两行，还都挤在版心左沿）。而且折行发生在渲染层，
 * `panelWindow` 的「上面/下面还有几行」是按**行数**算的 ⇒ 状态栏的数字与屏上对不上。
 * 所以：**该折的地方在进窗口之前折**（`helpLines(内容宽)`），渲染层只管画定长的行。
 *
 * `width <= 0` ⇒ 原样一行（不知道宽度就不要假装知道）；`indent` 夹在 `width - 1` 以内
 * （续行的可用宽至少 1 列，否则会原地打转）。
 *
 * **避头尾（刀35）**：中文正文没有空白，硬断的断点会正好落在句号/逗号上 ⇒ 行首一个 `。`、
 * 行尾一个 `（`。断点过 `退回禁则` 往回退一格（见那里的注释）。
 *
 * **断点只在「会劈开 ASCII 词」时退到空白**（刀39）：`—  编辑区内走光标…` 这种「一个空格
 * 后面跟一长串中文」的句子，最后一个装得下的空白在第 12 列、按列能折到第 74 列——退到空白
 * 等于白扔 62 列（80 列实帧里 `/help` 就是这么一片参差）。中文任意字间都能断，所以该问的是
 * 「按列断会不会劈开一个 ASCII 词」（见 `是词字`），而不是「有没有空白」。
 */
export function wrapToWidth(text: string, width: number, indent = 0): string[] {
  if (width <= 0 || displayWidth(text) <= width) return [text]
  const 缩进 = ' '.repeat(Math.max(0, Math.min(indent, width - 1)))
  const 字 = [...text]
  const 行: string[] = []
  let i = 0
  while (i < 字.length) {
    const 前 = 行.length === 0 ? '' : 缩进
    const 可用 = width - displayWidth(前)
    let 取 = ''
    let 宽 = 0
    /** 行内**最后一个空白之后**的切点（相对于 `i`）；-1 = 这一行没有空白可断。 */
    let 切点 = -1
    let j = i
    while (j < 字.length) {
      const cw = displayWidth(字[j]!)
      if (宽 + cw > 可用) break
      if (字[j] === ' ') 切点 = j + 1 - i
      取 += 字[j]
      宽 += cw
      j++
    }
    if (j >= 字.length) { 行.push(前 + 取); break } // 剩下的全装下了
    if (取 === '') { 行.push(前 + 字[i]!); i++; continue } // 单个宽字符比可用宽还大：硬吃一个（否则死循环）
    /** 软断（断在最后一个空白处）——只在「按列断会劈开一个 ASCII 词」时才走（刀39，见 `是词字`），
     *  且断点前得真有内容（否则白白挤出一个空行）。 */
    const 劈开词 = 是词字(字[j]) && 是词字(字[j - 1])
    const 软 = 切点 > 0 && 劈开词 && 取.slice(0, 切点).trimEnd() !== ''
    // 避头尾（刀35）：中文没有空白可断时按列硬断，断点会正好落在句号/逗号上（标点成了行首）
    const 断 = 退回禁则(字, 软 ? i + 切点 : j, i)
    行.push(前 + 取.slice(0, 断 - i).trimEnd())
    i = 断
    while (i < 字.length && 字[i] === ' ') i++ // 断开处的空白不带到下一行行首
  }
  return 行
}
