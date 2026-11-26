/**
 * 写系统剪贴板（spec/tui.md 刀76，`/copy`）。
 *
 * **为什么需要它**（2026-10-20 用户实测提出）：TUI 里复制内容目前只有一条路——**按住 Shift 拖选**
 * （`mouse.ts` 头注写的就是这笔账：程序自己开了 `1000h`+`1006h` 上报，不按 Shift 终端就把拖动当成
 * 鼠标事件交给我们）。而 alt screen 没有 scrollback ⇒ 只能复制**这一屏**里看得见的部分，
 * 一条长回复滚过去了就复制不到。所以需要「按内容复制」，而不是「按屏幕复制」。
 *
 * 与读的方向（`paste-image.ts` 的 `读剪贴板文本`）**同一套平台事实**，但各写一份而不是硬凑成一个
 * 双向抽象：读有「位图/文本/空」三种结果、写只有成败；凑在一起得到的是一堆只在一侧成立的字段。
 *
 * 三条纪律：
 * ① **空文本不写**——那等于替用户清空剪贴板（用户按了「复制」，剪贴板被清空比没复制更坏）；
 * ② 工具不存在 / 平台不支持**如实说**（列出试过哪些、最后一条错误是什么），不假装成功；
 * ③ 平台候选与 `读剪贴板文本` 同序（Wayland 先 `wl-*`，X11 先 `xclip`/`xsel`）——
 *   两边顺序不一致时，「能粘不能复制」会成为一个只在某个桌面环境下出现的怪故障。
 */
import { spawn } from 'node:child_process'

/** 写成功时报出用的是哪个工具（排障用：`pbcopy` 与 `xclip` 行为差异是真实存在的）。 */
export type 写剪贴板结果 = { ok: true; 工具: string } | { ok: false; error: string }

/**
 * 实际执行一次「把 `输入` 喂给 `cmd`」。抽成可注入的一层：判据只关心**调了谁、喂了什么**，
 * 不该为了量这件事去动真剪贴板（那会把用户手上的剪贴板内容冲掉——测试不许有这种副作用）。
 */
export type 执行者 = (cmd: string, args: readonly string[], 输入: string) => Promise<void>

/**
 * 缺省执行者：**stdin 喂文本**（`execFile` 的 `input` 选项在本仓的类型面里不可用，且这里要的就是
 * 「把一串字丢进管道」——`pbcopy` / `xclip -i` / `wl-copy` 都是这个协议）。
 *
 * 三条细节：① `stdio[1]`（stdout）丢掉——这些工具不产出；② `error`（工具不存在 ⇒ ENOENT）与
 * 非零退出**都**当失败，交给上层换下一个候选；③ 对端提前关管道对 `stdin` 是 EPIPE，
 * 不算写失败（`xclip` 收了数据就退，关闭时机由它定）。
 */
const 默认执行者: 执行者 = (cmd, args, 输入) =>
  new Promise<void>((resolve, reject) => {
    const 子 = spawn(cmd, [...args], { stdio: ['pipe', 'ignore', 'pipe'] })
    let 错 = ''
    子.stderr?.on('data', (d: Buffer) => { 错 += d.toString() })
    子.on('error', reject)
    子.stdin?.on('error', () => {})
    子.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${cmd} 退出码 ${String(code)}${错.trim() === '' ? '' : `：${错.trim()}`}`))
    })
    子.stdin?.end(输入)
  })


/** OSC 52 的上限：终端会截断过大的载荷（xterm 默认 ~100KB base64）；超出就**不试**这条（如实降级）。 */
export const OSC52_MAX_BASE64 = 100_000

/**
 * **OSC 52**：把文本经由终端自身写到**用户本机**剪贴板（`ESC ] 52 ; c ; <base64> BEL`）。
 *
 * 为什么需要它（`U-02` 对齐 CC 的 `setClipboard`）：`pbcopy` 只在**本机**有意义——SSH 里 `pbcopy`
 * 要么不存在、要么写到**远端**那台机器的剪贴板（用户根本看不到）。OSC 52 由终端解释，
 * 于是「在服务器上跑大罗、在本地粘贴」才成立。tmux 里要包一层 DCS 直通（`tmux` 默认丢弃裸 OSC 52）。
 *
 * `text` 按 UTF-8 编 base64；超出 `OSC52_MAX_BASE64` 返回 `undefined`（**不截断**——截断的粘贴内容
 * 比没有更坏）。
 */
export function osc52序列(text: string, 在tmux里 = false): string | undefined {
  const b64 = Buffer.from(text, 'utf8').toString('base64')
  if (b64.length > OSC52_MAX_BASE64) return undefined
  const 序列 = `\u001b]52;c;${b64}\u0007`
  /**
   * tmux 的 **DCS 直通**：`ESC Ptmux;` + 把内层序列里的每个 `ESC` **翻倍** + `ESC \\`。
   * 注意前缀 `ESC Ptmux;` **不再额外加一个 ESC**——内层序列本来就以 ESC 开头，翻了倍就是 `ESC ESC`，
   * 多写一个会变成 `ESC ESC ESC ]52`（tmux 收到三连 ESC，直通内容就被截坏；第一轮审查 P0 指出）。
   */
  if (!在tmux里) return 序列
  return `\u001bPtmux;${序列.replace(/\u001b/g, '\u001b\u001b')}\u001b\\`
}

/**
 * **该走哪条路**（`U-02`，对齐 CC 的 `getClipboardPath`）：
 * - 本机 macOS（且**不在 SSH 里**）⇒ 原生 `pbcopy`（最可靠）；
 * - 其余一律 **OSC 52**（SSH / Linux / Windows 都靠终端；SSH 里 `pbcopy` 写的是远端剪贴板，等于没写）。
 *
 * 为什么用 `SSH_CONNECTION` 而不是 `SSH_TTY`：tmux 面板会永久继承 `SSH_TTY`，本地重新 attach 之后
 * 它还在；`SSH_CONNECTION` 在 tmux 的默认 `update-environment` 里，本地 attach 时会被清掉。
 */
export type 剪贴板路径 = 'native' | 'osc52' | 'native-然后-osc52'

export function 剪贴板路径(平台: NodeJS.Platform, env: NodeJS.ProcessEnv): 剪贴板路径 {
  const 在ssh里 = (env.SSH_CONNECTION ?? '') !== ''
  // **SSH 里只用 OSC 52**：这时 `pbcopy`/`clip` 写的是**远端**那台机器的剪贴板，用户根本粘贴不到——
  // 「静默写错地方」比失败更坏。
  if (在ssh里) return 'osc52'
  // 本机 macOS：`pbcopy` 最可靠，只用它。
  if (平台 === 'darwin') return 'native'
  /**
   * **其余平台（Linux / Windows 本地）**：先试原生工具（`wl-copy`/`xclip`/`xsel`/`clip`），
   * 全失败再用 OSC 52 兜底。第一版把这类平台一律切到 OSC 52，等于**丢掉**了本来能用的原生通道
   * （第一轮审查 P1）。
   */
  return 'native-然后-osc52'
}

/** 平台 → 候选命令（顺序即优先级）。`undefined` = 这个平台还没实现（如实说，不假装成功）。 */
export function 剪贴板写入候选(平台: NodeJS.Platform): readonly (readonly [string, readonly string[]])[] | undefined {
  if (平台 === 'darwin') return [['pbcopy', []]]
  if (平台 === 'win32') return [['clip', []]]
  if (平台 === 'linux') {
    const wayland = (process.env.WAYLAND_DISPLAY ?? '') !== ''
    const wl = ['wl-copy', []] as const
    const xclip = ['xclip', ['-selection', 'clipboard', '-i']] as const
    const xsel = ['xsel', ['--clipboard', '--input']] as const
    return wayland ? [wl, xclip, xsel] : [xclip, xsel, wl]
  }
  return undefined
}

/**
 * 把 `text` 写进系统剪贴板。逐个候选试，**第一个成功的就返回**；全失败则把试过谁、最后一条错误说清。
 *
 * `执行者` 可注入（判据用）；缺省走真 `execFile`（stdin 喂文本，不落临时文件——临时文件会在
 * `/tmp` 留一份用户想复制的东西）。
 */
export async function 写剪贴板文本(
  text: string,
  平台: NodeJS.Platform = process.platform,
  执行者: 执行者 = 默认执行者,
  /** OSC 52 的出口（缺省 stdout；判据注入假的）。 */
  写终端: (s: string) => void = (s) => { process.stdout.write(s) },
  env: NodeJS.ProcessEnv = process.env,
): Promise<写剪贴板结果> {
  if (text === '') return { ok: false, error: '要复制的内容是空的——没有动剪贴板' }
  /**
   * **先按平台事实选路**（`U-02`）：本机 macOS 用 `pbcopy`；SSH / 其它平台走 OSC 52。
   * OSC 52 不可用（载荷太大 / 终端不认）时**回落到原来的候选工具**，并如实说明「本机终端剪贴板」。
   */
  const 路 = 剪贴板路径(平台, env)
  const 发osc52 = (): 写剪贴板结果 | undefined => {
    const 序列 = osc52序列(text, (env.TMUX ?? '') !== '')
    if (序列 === undefined) return undefined // 太大：不截断，交给下面如实报
    写终端(序列)
    return { ok: true, 工具: 'OSC 52（终端剪贴板；终端禁用 OSC 52 时无效）' }
  }
  if (路 === 'osc52') {
    const r = 发osc52()
    if (r !== undefined) return r
    return { ok: false, error: `要复制的内容太大（超过 OSC 52 上限 ${String(OSC52_MAX_BASE64)} 字符的 base64）——不会截断` }
  }
  if (路 === 'native-然后-osc52') {
    const 原生 = await 试候选工具(text, 平台, 执行者)
    if (原生.ok) return 原生
    const r = 发osc52()
    if (r !== undefined) return r
    return 原生
  }
  return 试候选工具(text, 平台, 执行者)
}

/**
 * **逐候选试**（原生工具那条路）：`pbcopy` / `clip` / `wl-copy` / `xclip` / `xsel`。
 *
 * 单独导出是因为它是**平台事实**（装没装、哪个可用），与「走不走 OSC 52」无关——
 * 判据要能分开钉两件事：①选路对不对；②选了原生工具时换不换下一个。
 */
export async function 试候选工具(
  text: string,
  平台: NodeJS.Platform = process.platform,
  执行者: 执行者 = 默认执行者,
): Promise<写剪贴板结果> {
  if (text === '') return { ok: false, error: '要复制的内容是空的——没有动剪贴板' }
  const 候选 = 剪贴板写入候选(平台)
  if (候选 === undefined) return { ok: false, error: `复制到剪贴板在 ${平台} 上还没实现（目前支持 macOS / Linux / Windows）` }
  const 试过: string[] = []
  let 最后错误 = ''
  for (const [cmd, args] of 候选) {
    try {
      await 执行者(cmd, args, text)
      return { ok: true, 工具: cmd }
    } catch (e) {
      const 说明 = e instanceof Error ? e.message : String(e)
      试过.push(cmd)
      // 工具不存在（ENOENT）⇒ 换下一个；存在但报错也换（可能只是这个工具在这个会话里不可用）
      最后错误 = 说明
    }
  }
  return {
    ok: false,
    error: `写剪贴板失败：${试过.join(' / ')} 都不可用${最后错误 === '' ? '' : `（最后一条错误：${最后错误}）`}`,
  }
}
