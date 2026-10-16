/**
 * 终端**外提示**（spec/tui.md 刀20）：终端标题 / OSC 9;4 进度 / 跑完通知——三样都是往 stdout 写一串
 * **零宽**转义（不占字符、不动光标），所以 alt screen 与 ink 的帧渲染都不受影响。
 *
 * 为什么单独一支：这三个东西全是**纯字符串构造 + 一条纯判定**（什么时候该响），可以不起 pty 就单测；
 * 「谁在什么时候写」是装配方（`tui.ts`）的事——它才知道回合的起止与本会话的标题。
 *
 * **三条口径**（同类一致：`claudecode` `ink/termio/osc.ts` + `services/notifier.ts`、
 * `dsh-TUI` `terminal-notification.ts`、`kimi-code`、`codex` `notifications/mod.rs`）：
 * ① **通知只发给认得它的终端**（iTerm2 / kitty / ghostty 协议）。探不到就**什么都不发**——
 *    拿 BEL 兜底等于「半夜在别人的会议室里响一声」，宁可少一样功能；
 * ② 标题与进度**无条件发**：认不得的终端会静默丢弃（既不进滚屏也不写字符），探测反而更差
 *    （探到了却猜错才真出洋相）；
 * ③ 多路复用（tmux / screen）要**包一层 DCS**：它们会把 OSC 当自己的命令拦下吃掉，包了才到得了外层终端。
 *    tmux 3.3+ 需要 `allow-passthrough on`（缺省关）——关着时 tmux 静默丢掉整段，不会更坏。
 *
 * **一处真终端的事实**：iTerm2 那条通知的抬头与正文用 `\n` 分隔，而 tty 的 OPOST/ONLCR 会把输出的
 * `\n` 改写成 `\r\n` ⇒ 真终端与 pty 里看到的是 CRLF。两种 iTerm2 都认（照 claudecode 的原样抄），
 * 但**判据**（e2e 里搜字节）必须容得下那个 `\r`——本刀头一次跑就是拿裸 `\n\n` 去搜，判成「没响」。
 */

const ESC = '\u001b'
const BEL = '\u0007'
/** String Terminator：kitty 收到 BEL 结尾的 OSC 会**响一声**，故它那条路用 ST。 */
const ST = `${ESC}\\`

/**
 * 剥掉控制字符。**这一步是安全边界，不是美化**：会话标题是用户输入的（`/rename` 写进日志，
 * 切会话时回读）——把它原样拼进 OSC 等于给了一条「从标题注入转义序列」的路
 * （改终端标题、甚至伪造别的 OSC 命令）。于是标题一律先过这里再进序列。
 */
export function 剥控制符(文本: string): string {
  return 文本.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '')
}

/** 终端标题文案：没起名字就是 `daluo`（**不摆会话 id**——同刀18 表头降噪的口径）。 */
export function 标题文案(会话标题: string, 忙: boolean): string {
  const 名 = 剥控制符(会话标题).trim()
  return `${忙 ? '⏳ ' : ''}daluo${名 === '' ? '' : ` · ${名}`}`
}

/** 设终端标题（OSC 0：标题 + 图标名一起设——只设标题在部分终端里图标名会留着旧的）。 */
export function 标题序列(标题: string): string {
  return `${ESC}]0;${剥控制符(标题)}${BEL}`
}

/** 清终端标题：交还「终端自己决定的缺省标题」（退出时用——不该把 `daluo` 留在别人的标签页上）。 */
export function 清标题序列(): string {
  return `${ESC}]0;${BEL}`
}

/** 进度三种形态（OSC 9;4：iTerm2 / Windows Terminal / WezTerm / Ghostty 认识，其余静默丢弃）。 */
export type 进度阶段 = '运行中' | '出错' | '完成'

/**
 * 进度序列。`运行中` 用**不确定态**（3）——我们不知道这一轮还剩多少，画一条假进度条不如画个转圈；
 * `完成` 是**清除**（0）：一轮跑完 tab 就该回到常态，而不是留一条 100% 的条；`出错` 留在那（2），
 * 它是这一轮的结果，直到下一轮开跑才被覆盖。
 */
export function 进度序列(阶段: 进度阶段): string {
  return `${ESC}]9;4;${阶段 === '运行中' ? 3 : 阶段 === '出错' ? 2 : 0};${BEL}`
}

/** 认得的通知协议（探不到就是 `undefined` ⇒ 什么都不发）。 */
export type 通知通道 = 'iterm2' | 'kitty' | 'ghostty'

/**
 * 探终端认哪种通知协议：**只看环境声明**（`TERM_PROGRAM` / `TERM`），不问终端要回答
 * （同刀19 只认 `COLORFGBG` 的理由：向终端发问要读它的回答，会与 ink 抢 stdin 字节）。
 * 探不到返回 `undefined`——**不是错误**，只是这条终端上不响。
 */
export function 通知通道(env: Record<string, string | undefined> = process.env): 通知通道 | undefined {
  const 程序 = env['TERM_PROGRAM'] ?? ''
  const term = env['TERM'] ?? ''
  if (程序 === 'iTerm.app' || env['LC_TERMINAL'] === 'iTerm2') return 'iterm2'
  if (程序 === 'kitty' || term === 'xterm-kitty') return 'kitty'
  if (程序 === 'ghostty' || term === 'xterm-ghostty') return 'ghostty'
  return undefined
}

export interface 通知载荷 {
  /** 通知的标题行（终端标题栏/系统通知的抬头）。 */
  标题: string
  /** 通知正文。 */
  正文: string
}

/**
 * kitty 协议要给每条通知一个 id（**同一个 id 的后续帧是「更新」那一条，不是新的**）。
 * 用一个定值：一屏堆着好几条「上一轮跑完了」没有意义，新的覆盖旧的正是想要的语义
 * （同类里 `claudecode` 每次随机取一个 id、让它们各占一条；我们只要一条，也就不需要那个计数器）。
 */
const KITTY通知ID = 1

/** 通知序列（按通道给各自的协议；返回的串可能包含多条 OSC，别假设只有一条）。 */
export function 通知序列(通道: 通知通道, n: 通知载荷): string {
  const 标题 = 剥控制符(n.标题)
  const 正文 = 剥控制符(n.正文)
  if (通道 === 'iterm2') {
    // iTerm2：`OSC 9 ; <正文>`，抬头与正文用换行分开（官方示例就是 `\n\n` + 标题 + 换行 + 正文）
    return `${ESC}]9;\n\n${标题}\n${正文}${BEL}`
  }
  if (通道 === 'kitty') {
    const id = KITTY通知ID
    // 三条：标题帧、正文帧、显示帧（`d=1` 才会真的弹出来）
    return `${ESC}]99;i=${id}:d=0:p=title;${标题}${ST}`
      + `${ESC}]99;i=${id}:p=body;${正文}${ST}`
      + `${ESC}]99;i=${id}:d=1:a=focus;${ST}`
  }
  return `${ESC}]777;notify;${标题};${正文}${BEL}`
}

/**
 * 多路复用包装：tmux / GNU screen 会把 OSC 当自己的命令吃掉，得包进 DCS 直接转发给外层终端。
 *
 * - tmux：`ESC P tmux ; <序列，里面的 ESC 全都要写成两个> ESC \`；
 * - screen：`ESC P <序列> ESC \`（**不转义** ESC——screen 的 passthrough 只认这一种）。
 *
 * 两者都取决于用户自己的配置（tmux 要 `allow-passthrough on`）；没开时整段被静默丢掉，
 * 于是「没包装」与「包装了但被丢掉」的差别只是**能不能亮**，不会更坏。
 */
export function 包装多路复用(序列: string, env: Record<string, string | undefined> = process.env): string {
  if (env['TMUX'] !== undefined && env['TMUX'] !== '') {
    return `${ESC}Ptmux;${序列.split(ESC).join(ESC + ESC)}${ST}`
  }
  if (env['STY'] !== undefined && env['STY'] !== '') return `${ESC}P${序列}${ST}`
  return 序列
}

/**
 * 「跑得够久才响」的阈值。**为什么不是一跑完就响**：短回合用户根本没走开，响一声纯属打扰
 * （同类里 `claudecode` `useNotifyAfterTimeout` 也是这个思路——它的判据是「距上次交互超过 6 秒」）。
 * 取 10 秒：比 6 秒更保守，因为我们的判据更粗（只有回合总时长，没有「用户最后一次敲键是什么时候」）。
 */
export const 通知阈值毫秒 = 10_000

/** 该不该响：**只按耗时判**。 */
export function 该响(耗时毫秒: number, 阈值 = 通知阈值毫秒): boolean {
  return 耗时毫秒 >= 阈值
}

/**
 * 一轮跑完时的外提示（`''` = 什么都不写）。
 *
 * 三个条件全中才响：① 这条终端认得某种协议；② 这一轮够久（`该响`）；③ 不是被用户中断的
 * （他刚按了 Ctrl+C，人就在跟前——再弹一条通知等于报告他自己刚做的事）。失败**要**响：
 * 「跑挂了」正是最该告诉已经走开的用户的那件事，而它此前在屏上只在那一行状态里。
 */
export function 完成提示序列(o: {
  env?: Record<string, string | undefined>
  耗时毫秒: number
  会话标题: string
  失败: boolean
  /** 用户按下 Ctrl+C 中断过（`signal.aborted`）——这一类不响。 */
  被中断?: boolean
}): string {
  if (o.被中断 === true) return ''
  if (!该响(o.耗时毫秒)) return ''
  const 通道 = 通知通道(o.env)
  if (通道 === undefined) return ''
  const 秒 = Math.round(o.耗时毫秒 / 1000)
  return 包装多路复用(
    通知序列(通道, {
      标题: 标题文案(o.会话标题, false),
      正文: o.失败 ? `这一轮出错了（跑了 ${秒} 秒）` : `这一轮跑完了（用了 ${秒} 秒）`,
    }),
    o.env,
  )
}
