/**
 * 版式常量与分区（spec/tui.md 刀18）：**一处定义，三处消费**（消息区 `screen.ts`、壳 `app.ts`、面板 `dialog.ts`）。
 *
 * 为什么单独一个模块：这套数字此前散在三处且各不相同。2026-10-16 在真 pty 里把一整轮的帧
 * **逐字节回放成字符网格**量出来的实况（100×32）：
 * ```
 * daluo TUI · model m · t-… · cwd                    ← 表头折成两行，吃掉一行消息区
 * /private/var/folders/…/daluo-shot-BeVAUV
 * 你> 看一下缓存 key 是怎么算的                        ← 用户行顶格（`你> ` 是 4 列）
 *   ✓ bash printf 'LINE-%s\n' $(seq 1 9)             ← 工具行缩 2
 *   │ LINE-1                                        ← 卡片正文再缩 2
 * ```
 * 四条不同的左边距、条目之间零空隙——每一块都在往上跳。版式的全部问题归结为一句话：
 * **没有栅格**。这里把栅格写死成常量，三条规矩：
 *
 * ① **页边距**（`PAGE_MARGIN`）：内容不贴屏幕左右边缘（借 `dsh-TUI` `PageMargin.tsx` 的
 *    `normal` 档 = 左右各 2 列）。它同时是**折行的兜底**：超宽的行交给 ink 按盒宽折，
 *    续行落在版心左沿而不是第 0 列（自研折行要在 ANSI/宽字符/样式三者上都对，不值得——
 *    代价是续行不保持悬挂缩进，这条取舍如实写在 spec 里）。
 * ② **栅格**（`GUTTER` + `GLYPH`）：每个条目第 0–1 列是**标记列**（`❯ ` / `● ` / `✓ `…），
 *    正文一律从第 3 列起。于是「谁在说话」靠标记区分，「正文从哪开始」全屏只有**一个**答案。
 * ③ **分区**（`divider`）：表头与消息区之间、消息区与输入区之间各一条通栏线——
 *    三块区域的边界由线画出来，而不是靠空行暗示。
 *
 * **宽字符记账**：`❯ ✻ ✓ ✗` 是东亚**窄**（N），`● ◌ ·` 是**歧义**（A）——`string-width` 两者都算
 * 1 列，绝大多数终端也这么画（歧义=宽的终端少见）。选了 N/A 类的字形，避开 `⏳`（W，2 列）那种
 * 会当场把栅格顶歪的字符。
 */
import { clipToWidth, displayWidth, wrapToWidth } from './text-width.ts'

/** 页边距（左右各几列）。 */
export const PAGE_MARGIN = 2

/** 标记列宽（含标记后的那个空格）：正文从第 `GUTTER` 列起。 */
export const GUTTER = 2

/**
 * 各条目的标记字形。**必须互不相同**：`app.ts` 的 `lineColor` 按行首两列判色（着色是渲染层的活，
 * 消息区是纯字符串），字形撞车就会把助手正文的首行染成工具色——并盖掉 markdown 自己的 ANSI。
 */
export const GLYPH = {
  /** 用户说的话。 */
  user: '❯',
  /**
   * **输入区**的提示符（刀48）。
   *
   * 刀18 起输入区首行用的是 `user` 那个字形——理由是「你说的那句和它落地的那行长一样」。实机反馈
   * 证明这个取舍弊大于利：提交之后屏上是**历史那条** `❯ 你好` + 底下空的 `❯ `，两者同形同色，
   * 用户读成「输入框没清空」。历史（说过的话）与输入（还没说的话）本来就是两种东西，字形该分开：
   * `❯` 只留历史，输入区用更细的 `›`（同 bash 的次级提示符），一眼分得清哪条是正在打的。
   */
  prompt: '›',
  /** 助手正文（**不染色**：正文自带 markdown ANSI）。 */
  assistant: '●',
  /** 工具进行中（`✓`/`✗` 是终态。与助手的 `●` 分开，见上）。 */
  running: '◌',
  ok: '✓',
  fail: '✗',
  /** 思维链。 */
  reasoning: '✻',
  /** 系统/命令输出。 */
  system: '·',
} as const

/** 标记行首：`❯ ` 这样两列。 */
export function mark(glyph: string): string {
  return `${glyph} `
}

/** 续行缩进：与标记同宽（正文列对齐）。 */
export const CONTINUATION = ' '.repeat(GUTTER)

/** 卡片正文行首（工具卡输出 / 思维链正文）：`│` 落在栅格第 2 列，正文再退一格，读成「这张卡的内容」。 */
export const CARD_RULE = `${' '.repeat(GUTTER)}│ `

/** 内容区宽（终端列数 - 左右页边距）。拿不到终端宽度 ⇒ 用 `fallback`（渲染层再按需裁）。 */
export function contentWidth(termCols: number | undefined, fallback = 80): number {
  return Math.max(1, (termCols ?? fallback) - 2 * PAGE_MARGIN)
}

/** 通栏分隔线（灰色由渲染层给色）。`width <= 0` ⇒ 空串（不画一条负长度的线）。 */
export function divider(width: number): string {
  return '─'.repeat(Math.max(0, width))
}

/**
 * **消息区之外**占的固定行数（刀23）：表头(1) + 表头分隔线(1) + 空行(1) + 输入区分隔线(1) + 状态栏(1)。
 * 输入区自己那些行与补全列表/搜索行按 `bodyHeight` 的第二参另算。
 */
export const CHROME_ROWS = 5

/**
 * 消息区行数（刀18 的分区 + 刀23 的**钉底**）：`终端行数 - 消息区之外的全部行数`。
 *
 * 这是「三块钉在屏幕上」的算式，也是它唯一该被算的地方：消息区**给死高度**（不再用
 * `flexGrow`——ink 只给根节点设宽度、不设高度，根盒是内容高度，`flexGrow` 没有空间可分，
 * 空会话时整块会塌到顶部贴在表头下面）。于是 `表头 + 分隔线 + 消息区 + 输入区 + 状态栏`
 * **恒等于终端行数**，输入区与状态栏恒在最后两行。下限 3 行：终端极矮时宁可挤掉 chrome，
 * 也不给一个 0 行（0 行的消息区在任何一侧都是「看不见正文」）。
 */
export function bodyHeight(termRows: number, extraRows = 0): number {
  return Math.max(3, termRows - (CHROME_ROWS + extraRows))
}

/**
 * 路径短写：`/Users/me/proj/src` → `~/…/proj/src`（表头用）。
 *
 * 表头不是「cwd 是什么」的答案——**那个答案是 `/status` 里的完整路径**。表头只需要让人一眼认出
 * 「在哪个项目里」，所以留尾两段 + `~` 前缀；长 cwd 把表头折成两三行是实帧里量到的第一个版式问题。
 */
export function shortenPath(path: string, home?: string, keep = 2): string {
  const 归一 = home !== undefined && home !== '' && (path === home || path.startsWith(`${home}/`))
    ? `~${path.slice(home.length)}`
    : path
  const 段 = 归一.split('/').filter((s) => s !== '')
  if (段.length <= keep + 1) return 归一
  const 头 = 段[0] === '~' ? '~/' : ''
  return `${头}…/${段.slice(-keep).join('/')}`
}

/** 表头素材（壳按同一份事实拼——表头、状态栏、`/status` 读的是**同一批值**，不存三份）。 */
export interface HeaderFacts {
  /** 会话标题（`/rename` 起过名字才有；空串 = 没名字 ⇒ 这一段整个不出现）。 */
  title: string
  model: string
  cwd: string
  /** 家目录（把长路径写成 `~/…`；缺省就按原路径截）。 */
  home?: string
}

/**
 * 表头**一行**（`daluo TUI[ · <标题>] · <模型> · <短 cwd>`）。超宽**硬裁**不折行——
 * 表头折行会把消息区挤掉一行，而它承载的只是「我在哪、用哪个模型」这种一眼的事（细节在 `/status`）。
 *
 * 没起名时**不摆会话 id**：表头答的是「这是什么、在哪」，而 id 是身份、是「这是哪一次会话」的读数
 * （`/status` 里给，`daluo ls` 也给）。摆在这里的是一串 `t-<时间戳>`，18 个字符会把模型与短路径
 * 一路挤到折行边缘——标题起来了才值得占这一段（`/rename` 的用处就在这儿：一眼认出是哪次会话）。
 */
export function headerLine(f: HeaderFacts, width?: number): string {
  const 段 = ['daluo TUI', ...(f.title === '' ? [] : [f.title]), f.model, shortenPath(f.cwd, f.home)]
  const 文本 = 段.join(' · ')
  return width === undefined || width <= 0 ? 文本 : clipToWidth(文本, width)
}

/**
 * 按宽折行：装得下就原样一行（`可用` 缺省/非正 ⇒ 不折，交给渲染层）。
 *
 * 为什么在 `layout.ts`（刀54 搬过来的）：折行是**排版**的公共动作，`screen.ts`（对话/提示）与
 * `welcome.ts`（空会话首屏卡片）都要它——两份实现迟早一处改了另一处没改，而它们必须同规。
 */
/** 折行 + **位图**（`U-02` 阶段 2）：`折了[i] === true` = 第 i 行后面**直接接**第 i+1 行。 */
export interface 折行结果 {
  行s: string[]
  折了: boolean[]
}

export function 折行(text: string, 可用: number | undefined): string[] {
  return 折行带图(text, 可用).行s
}

/**
 * 折行并给出「哪些行是折出来的」（复制路径要用它做**精确**的软换行合并）。
 *
 * 位图必须由**折行这一层**产出：折完就只剩字符串，「是不是折的」这个事实再也推不回来。
 * 长度与 `行s` 相同：`折了[i]` 描述「行 i 与行 i+1 之间**不是**硬换行」。
 */
export function 折行带图(text: string, 可用: number | undefined): 折行结果 {
  if (可用 === undefined || 可用 <= 0 || displayWidth(text) <= 可用) return { 行s: [text], 折了: [false] }
  const 行s = wrapToWidth(text, 可用)
  return { 行s, 折了: 行s.map((_, i) => i < 行s.length - 1) }
}

/**
 * 一行「标记 + 正文」按宽折行：首行挂 `首`、续行挂 `续`（两者同宽 ⇒ 续行与正文列对齐）。
 * 用户行 `❯ ` / 卡片 `  │ ` 这两档都是从这儿出去的（本文件的 `GUTTER` / `CARD_RULE`）。
 */
export function 挂标(首: string, 续: string, 正文: string, 宽: number | undefined): string[] {
  return 挂标带图(首, 续, 正文, 宽).行s
}

/** 挂标 + 位图（位图与 `挂标` 的行一一对应，语义同 `折行带图`）。 */
export function 挂标带图(首: string, 续: string, 正文: string, 宽: number | undefined): 折行结果 {
  const 可用 = 宽 === undefined || 宽 <= 0 ? undefined : 宽 - displayWidth(首)
  const r = 折行带图(正文, 可用)
  return { 行s: r.行s.map((l, i) => `${i === 0 ? 首 : 续}${l}`), 折了: r.折了 }
}
