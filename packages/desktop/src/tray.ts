/**
 * **托盘在两个平台上的差异**（`spec/web-desktop-shell.md` 决策 27，`D-08` 扩到 Windows）。
 *
 * `D-08` 第一版只在 macOS 建托盘：菜单栏是 macOS 的常驻区，Windows 那边当时按「没有 .ico 就不建」跳过 ——
 * 于是同一份代码在两个平台上**关窗语义完全不同**（macOS = 收进托盘，Windows = 退出进程），
 * 而用户在 Windows 上关掉窗口就把正在跑的回合掐了，正是 `D-08` 要避免的事。
 *
 * 差异只有三处，且都是**判定**不是 API 调用，所以抽成纯函数由判据钉住：
 * ① 图标尺寸与「模板图」（macOS 用 alpha 遮罩跟随明暗，Windows 不用，用了会变成一片黑）；
 * ② 菜单栏标题（`Tray.setTitle` 是 **macOS 专属**，Windows 上调它是无效 API，必须按平台跳过）；
 * ③ 「收进托盘」这件事在 Windows 上**必须说一声** —— 菜单栏图标一直可见，而 Windows 的托盘图标
 *   常常被折进溢出区，用户按「关窗 = 退出」的老经验会以为应用已经关了。
 */
import type { 现场 } from './attention.ts'

export interface 托盘图标规格值 {
  /** 缩到多少像素（macOS 18、Windows 16：两边托盘区的标准尺寸）。 */
  尺寸: number
  /** 是否标成 template（**仅 macOS**：Windows 上模板图会被当成纯黑遮罩）。 */
  模板: boolean
}

export function 托盘图标规格(平台: NodeJS.Platform): 托盘图标规格值 {
  if (平台 === 'darwin') return { 尺寸: 18, 模板: true }
  return { 尺寸: 16, 模板: false }
}

/** 托盘用哪张图：macOS 必须用专用模板（App 图标的黑底会被模板遮罩吃掉，只剩白方块）。 */
export function 托盘图标文件(平台: NodeJS.Platform): 'trayTemplate.png' | 'icon.png' {
  return 平台 === 'darwin' ? 'trayTemplate.png' : 'icon.png'
}

/** `Tray.setTitle` 只在 macOS 有实现（Windows 上菜单栏图标下面没有文字位）。 */
export function 用得上菜单栏标题(平台: NodeJS.Platform): boolean {
  return 平台 === 'darwin'
}

export interface 托盘菜单项 {
  /** `分隔` 为真时是分隔线，`label` 与 `禁用` 都无意义。 */
  分隔?: true
  标签?: string
  禁用?: boolean
  /** 动作标识：主进程据此挂回调（纯函数不持 Electron 对象）。 */
  动作?: '显示主窗口' | '退出'
}

/**
 * 托盘右键菜单的内容。**动作名是标识串**，`main.ts` 负责把它们翻成 Electron 回调 ——
 * 这样判据能断言「菜单里有退出、有显示、有一行说清在跑几个」，而不必真起 Electron。
 *
 * 状态行**照旧显示 0**：它是一行「此刻现场」的读数（禁用项，不点），与 `AC-15` 钉的
 * 「空闲不挂 0 徽标 / 标题只写产品名」不是同一件事 —— 徽标和标题在**窗口外一直可见**，
 * 挂 0 是噪音；菜单是**用户主动点开**才看到的，那里写 0 才是如实。
 */
export function 托盘菜单(现在: 现场): readonly 托盘菜单项[] {
  return [
    { 标签: '显示主窗口', 动作: '显示主窗口' },
    { 分隔: true },
    { 标签: `在跑 ${String(现在.在跑回合)} 个 · 待审批 ${String(现在.等审批)} 个`, 禁用: true },
    { 分隔: true },
    { 标签: '退出大罗', 动作: '退出' },
  ]
}

/**
 * **收进托盘之后要不要说一声**。
 *
 * 判据三条：只在 Windows 说（macOS 的菜单栏图标一直看得见，说一句是噪音）；
 * 每次进程**只说一次**（每回关窗都弹，用户会学会无视它，就像「每次关都问一句」）；
 * 没有托盘时根本不会走到这条分支。
 */
export function 收进托盘要说一声(输入: { 平台: NodeJS.Platform; 本次进程已说过: boolean }): boolean {
  if (输入.平台 !== 'win32') return false
  return !输入.本次进程已说过
}

/** 「收进托盘」提示的文案（标题/正文）。 */
export function 收进托盘文案(): { title: string; body: string } {
  return {
    title: '大罗还在后台',
    body: '窗口收进托盘了，正在跑的活儿不会停。点托盘图标回到窗口；要真退出用托盘菜单的「退出大罗」。',
  }
}
