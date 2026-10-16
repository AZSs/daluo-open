/**
 * 主题（spec/tui.md 刀19）：**色值的唯一来源**。
 *
 * 三件事分清楚：
 * ① **偏好**（`ThemeChoice` 三态 `system`/`dark`/`light`）是用户的意愿，落在设置 `ui.theme` ——
 *    与网页端**同一个键**（`spec/settings.md` 决策 5 已定下这个联合），TUI 只是把它读起来；
 * ② **判定**（`resolveTheme`）把偏好 + 环境事实折成一份具体主题，并留下**依据**（`/theme` 回执原样说）；
 * ③ **色值**（`DARK`/`LIGHT`）是渲染层唯一可引用的东西——`screen.ts`/`chrome.ts`/`markdown.ts`
 *    一律不写字面色名（此前 `'gray'`/`'yellow'` 散在几个文件里，改一处漏一处）。
 *
 * **深色预设用色名、浅色预设必须用 hex**：色名是终端自己的 16 色调色板——深色主题沿用它
 * （`green`/`yellow`/`red` 在深底上都读得清，而且这是本仓 TUI 一直以来的外观，改它没有收益）；
 * 而浅底上 **`yellow`/`white` 基本不可读**（`yellow` 对白底约 1.1:1），色名里挑不出几个能用的 ⇒
 * 浅色预设用 hex，chalk 按终端能力降级（真彩 → 256 → 16）。另有一组判据要求浅色主题
 * **每一槽对白底的对比度 ≥ 4.5:1**（WCAG AA 正文）——这条只有 hex 才算得出来（色名没有确定颜色）。
 *
 * **为什么不加 `DALUO_THEME` 这类环境旋钮**：一个偏好一个落点。`ui.theme` 已经是跨端（网页 + TUI）
 * 的那一份，再加一个 env 就是同一件事的第二份真相（还得在配置闸里登记一个「谁设置它」都答不上来的旋钮）。
 */
import chalk from 'chalk'
import { normalizeTheme } from '@daluo/core'

export type ThemeName = 'dark' | 'light'

/** 主题偏好三态（与设置 `ui.theme`、网页端同一个联合——`core` 的 `normalizeTheme` 是它的归一化口）。 */
export type ThemeChoice = 'system' | 'light' | 'dark'

/** 面板里的三个档（次序即展示次序：先说「跟随终端」，那是缺省）。 */
export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'dark', 'light']

/**
 * 一套主题里**要染的语义槽**。分成这些槽而不是照搬调用点：调用点有二十几个，语义只有这些——
 * 「工具进行中」与「忙碌」是两个调用点一个语义（都是「它在动」），但浅色主题里它们可以不同色，
 * 所以仍然是两槽（**槽的生命周期是语义，不是调用点**；两槽取同值是可以的，合并它们不行）。
 */
export interface ThemeSlots {
  /** 你说的那句（含输入区那个 `❯` —— 与消息区里它落地的行**同一字形、同一色**）。 */
  用户: string
  /** 工具进行中。 */
  工具进行中: string
  /** 工具成功。 */
  工具成功: string
  /** 工具失败（也是 diff 的删除行）。 */
  工具失败: string
  /** 系统/命令输出。 */
  系统: string
  /** 次要：分隔线、面板边框与未选中行、候选说明、搜索词、注释、引用、列表记号、代码框线。 */
  次要: string
  /** 强调：候选高亮行、markdown 标题、搜索标题。 */
  强调: string
  /** 忙碌（状态栏那一行）。 */
  忙碌: string
  /** 行内代码（`` `x` ``）与 diff 的行号段。 */
  行内代码: string
  /** 链接。 */
  链接: string
  语法关键字: string
  语法类型: string
  语法字面量: string
  语法属性: string
  语法字符串: string
  /** 语法标点/运算符/变量——深色下是 `white`，浅色下是近黑（白底上 `white` 等于没画）。 */
  语法标点: string
}

export interface Theme {
  readonly name: ThemeName
  /** 槽 → 色值（**字符串**：ink 的 `<Text color>` 只吃「色名或 hex」；要直接产 ANSI 的地方用 `染色()`）。 */
  readonly 色: Readonly<ThemeSlots>
}

/**
 * 深色主题（= 刀19 之前那些写字面色名的地方**逐字搬过来**，外观不变）。
 * 这一条是**回归判据**：缺省主题的输出与刀19 之前逐字节相同（`tui-theme.test.ts`）。
 */
export const DARK: Theme = {
  name: 'dark',
  色: {
    用户: 'green',
    工具进行中: 'yellow',
    工具成功: 'green',
    工具失败: 'red',
    系统: 'gray',
    次要: 'gray',
    强调: 'cyan',
    忙碌: 'yellow',
    行内代码: 'yellow',
    链接: 'blue',
    语法关键字: 'blue',
    语法类型: 'cyan',
    语法字面量: 'magenta',
    语法属性: 'yellow',
    语法字符串: 'green',
    语法标点: 'white',
  },
}

/**
 * 浅色主题（白/浅底终端）：**每槽都是 hex，且对白底 ≥ 4.5:1**（判据逐槽算对比度）。
 *
 * 与深色主题的**语义差异**（不是随便换个色）：浅底上 `yellow` 不可读 ⇒ 工具进行中/忙碌走深琥珀、
 * 行内代码/语法属性走深褐黄、语法字面量走深品红、语法标点走近黑；`gray` 在浅底上其实够用
 * （对比 5.0:1）但偏淡 ⇒ 次要/系统各取一档中灰，别把分隔线画得太抢眼。
 */
export const LIGHT: Theme = {
  name: 'light',
  色: {
    用户: '#1a4fbf',
    工具进行中: '#8a5a00',
    工具成功: '#0a7a3a',
    工具失败: '#b3141f',
    系统: '#5a5f66',
    次要: '#6b7075',
    强调: '#0b6e99',
    忙碌: '#8a5a00',
    行内代码: '#8a4b00',
    链接: '#0b5394',
    语法关键字: '#0b5394',
    语法类型: '#0b6e99',
    语法字面量: '#8a2f6b',
    语法属性: '#7a5c00',
    语法字符串: '#0a7a3a',
    语法标点: '#111418',
  },
}

export const THEMES: Readonly<Record<ThemeName, Theme>> = { dark: DARK, light: LIGHT }

/** 16 色名 → 染色函数（`染色` 的查表；bright 档一并收，写主题时不必记「哪个名能在 chalk 上取到」）。 */
const 色名表: Readonly<Record<string, (text: string) => string>> = {
  black: chalk.black,
  red: chalk.red,
  green: chalk.green,
  yellow: chalk.yellow,
  blue: chalk.blue,
  magenta: chalk.magenta,
  cyan: chalk.cyan,
  white: chalk.white,
  gray: chalk.gray,
  grey: chalk.grey,
  blackBright: chalk.blackBright,
  redBright: chalk.redBright,
  greenBright: chalk.greenBright,
  yellowBright: chalk.yellowBright,
  blueBright: chalk.blueBright,
  magentaBright: chalk.magentaBright,
  cyanBright: chalk.cyanBright,
  whiteBright: chalk.whiteBright,
}

/**
 * 色值 → 染色函数（**直接产 ANSI 的地方用这个**：markdown 与工具卡正文都是「一段字符串带色」，
 * 不经过 ink 的 `<Text color>`）。hex 交给 chalk 按终端能力降级；未知色名**原样返回不染**
 * （不抛、不猜——一个错字不该让整屏渲染崩掉；判据在 `tui-theme.test.ts`）。
 */
export function 染色(色: string): (text: string) => string {
  if (色.startsWith('#')) return chalk.hex(色)
  return 色名表[色] ?? ((text: string): string => text)
}

/**
 * 探测终端底色（`system` 档用）。**只认 `COLORFGBG`**——它是 xterm/konsole/urxvt 一族设的
 * `前景;背景` 色号；别的手段（向终端发 OSC 11 问底色）要读终端回答，在 ink 接管 stdin 之后
 * 那条路会与按键流互踩，代价远大于收益。
 *
 * 背景色号 0–6 = 深、8–15 = 亮、**7 说不清**（`#808080` 中灰，白底黑底上都有）⇒ 当探不到。
 */
export function 探测终端底色(
  env: Record<string, string | undefined> = process.env,
): { 底: ThemeName; 依据: string } | undefined {
  const 值 = env.COLORFGBG?.trim()
  if (值 === undefined || 值 === '') return undefined
  const 背景 = 值.split(';').at(-1)?.trim() ?? ''
  if (!/^\d+$/u.test(背景)) return undefined
  const n = Number(背景)
  if (n === 7 || n > 15) return undefined
  const 底: ThemeName = n <= 6 ? 'dark' : 'light'
  return { 底, 依据: `COLORFGBG=${值} ⇒ 背景色号 ${n}（0–6 深 / 8–15 亮）⇒ ${底 === 'dark' ? '深色' : '浅色'}终端` }
}

/** 判定结果：**具体那套主题** + 这个结论是怎么来的（`/theme` 回执原样转述，不另编一句）。 */
export interface ThemeVerdict {
  theme: Theme
  /** `setting` = 用户钉的档；`detected` = `system` 档探到了；`fallback` = `system` 档没探到，按深色。 */
  来源: 'setting' | 'detected' | 'fallback'
  依据: string
}

/**
 * 偏好 + 环境 → 具体主题。
 *
 * `system` 探不到时**按深色**：终端里深色底是多数，而且深色正是本仓 TUI 一直以来的外观——
 * 探错时的代价最小。**但依据必须说出来**（回执里写「没读到 COLORFGBG ⇒ 按深色」），
 * 不假装那是「跟随终端」的结果（同本仓「没量到就说没量到」那条）。
 */
export function resolveTheme(
  偏好: unknown,
  env: Record<string, string | undefined> = process.env,
): ThemeVerdict {
  const 选择 = normalizeTheme(偏好) // 归一化只有 core 一处（坏值 → system）
  if (选择 !== 'system') {
    return { theme: THEMES[选择], 来源: 'setting', 依据: `设置里钉的是${主题名(选择)}` }
  }
  const 探 = 探测终端底色(env)
  if (探 === undefined) {
    return { theme: DARK, 来源: 'fallback', 依据: '没读到 COLORFGBG（终端底色探不到）⇒ 按深色（深色终端是多数，这也是本仓 TUI 一贯的外观）' }
  }
  return { theme: THEMES[探.底], 来源: 'detected', 依据: 探.依据 }
}

/** 档的显示名（面板与回执**共用这一份**，别在两处各写一套中文）。 */
export function 主题名(选择: ThemeChoice): string {
  return 选择 === 'dark' ? '深色' : 选择 === 'light' ? '浅色' : '跟随终端'
}
