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
