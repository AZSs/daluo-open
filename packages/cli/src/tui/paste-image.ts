/**
 * 粘贴图片（刀72；spec/tui.md 第 72 条）：**把一张图从系统剪贴板/文件路径弄进输入区**。
 *
 * 为什么必须自己读剪贴板：终端的「粘贴」是**文本通道**——`Cmd+V` 由终端应用自己处理（macOS 上
 * 更是**编辑器的快捷键**，键根本不到程序），剪贴板是位图时它粘不出任何东西。所以位图只能由壳自己
 * 去问系统要（上游 `dsh-TUI` 的 `clipboard.ts` 同一条路：`Ctrl+V`/`Alt+V` → `osascript`/`wl-paste`）。
 *
 * 于是收图的通道有三条，缺一不可（各自失效的场景见 `贴图能力`）：
 * ① `Ctrl+V`（raw mode 下键能到程序）；② `Alt+V`（终端把 `Ctrl+V` 也绑成粘贴时的兜底）；
 * ③ 「粘贴文本是图片绝对路径」与「一次空粘贴 ⇒ 去问剪贴板」——接住终端自己处理掉的那两次。
 *
 * 三条纪律：
 * ① **不猜平台能力**：读不到就如实回 `unavailable`/`error`（带原因），绝不返回空数组冒充「你没贴图」；
 * ② **字节落到 `.daluo/tool-results/user-images/`**（与工具图同族）：事件里只记引用，会话日志可分享、
 *    可回放——这是本仓「日志只记真相、不搬运大对象」的同一条纪律；
 * ③ **不缩图**（同 `read-file.ts`）：超限就如实拒绝并给出缩的办法，不在用户不知情时改像素。
 */
import { execFile } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { TOOL_IMAGE_MAX_BYTES } from '@daluo/core/internal'

import { insertImage, insertPaste, type EditorState } from './editor.ts'

const exec = promisify(execFile)

/** 一次粘贴拿到的图（字节 + 媒体类型；落盘是调用方的事，这里不写盘）。 */
export interface 读到图片 {
  bytes: Uint8Array
  mediaType: string
}

export type 剪贴板结果 =
  | ({ kind: 'image' } & 读到图片)
  | { kind: 'empty' }
  | { kind: 'unavailable'; 说明: string }
  | { kind: 'error'; 说明: string }

/** 支持的图片类型（能读头拿尺寸、且 OpenAI 兼容端收的那四种）。 */
export type 图片媒体类型 = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

/**
 * 从字节头认出图片类型（**不信任扩展名**：粘贴来的文件常叫 `截图.png` 却是 JPEG）。
 * 认不出就 `undefined`——调用方据此拒绝，别把 PDF 当图发出去。
 */
export function 认图片类型(bytes: Uint8Array): 图片媒体类型 | undefined {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif'
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp'
  return undefined
}

/**
 * 读图片尺寸（PNG/JPEG/GIF/WebP 四种头，纯 JS 不引库）。
 *
 * 为什么要它：回执要说清「贴的是哪一张」——两张截图在终端里都只是一个 token，
 * 用户唯一能对上号的线索就是尺寸与体积。读不出就 `undefined`（**不编**）。
 */
export function 图片尺寸(bytes: Uint8Array): { width: number; height: number } | undefined {
  const 类型 = 认图片类型(bytes)
  const 有 = (n: number): boolean => bytes.length >= n
  if (类型 === 'image/png' && 有(24)) {
    const width = 读BE(bytes, 16, 4)
    const height = 读BE(bytes, 20, 4)
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  if (类型 === 'image/gif' && 有(10)) {
    const width = 读LE(bytes, 6, 2)
    const height = 读LE(bytes, 8, 2)
    return width > 0 && height > 0 ? { width, height } : undefined
  }
  if (类型 === 'image/jpeg') {
    // 扫段找 SOF（C0–CF，排除 C4/DHT、C8/JPG、CC/DAC）
    let i = 2
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return undefined
      const marker = bytes[i + 1]!
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2
        continue
      }
      const 段长 = 读BE(bytes, i + 2, 2)
      if (段长 < 2) return undefined
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const height = 读BE(bytes, i + 5, 2)
        const width = 读BE(bytes, i + 7, 2)
        return width > 0 && height > 0 ? { width, height } : undefined
      }
      i += 2 + 段长
    }
    return undefined
  }
  if (类型 === 'image/webp' && 有(30)) {
    const 块 = String.fromCharCode(...bytes.slice(12, 16))
    if (块 === 'VP8X') {
      const width = 读LE(bytes, 24, 3) + 1
      const height = 读LE(bytes, 27, 3) + 1
      return { width, height }
    }
    if (块 === 'VP8L' && 有(25)) {
      const bits = 读LE(bytes, 21, 4)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    if (块 === 'VP8 ' && 有(30)) {
      const width = 读LE(bytes, 26, 2) & 0x3fff
      const height = 读LE(bytes, 28, 2) & 0x3fff
      return width > 0 && height > 0 ? { width, height } : undefined
    }
  }
  return undefined
}

function 读BE(b: Uint8Array, at: number, n: number): number {
  let v = 0
  for (let i = 0; i < n; i += 1) v = v * 256 + (b[at + i] ?? 0)
  return v
}

function 读LE(b: Uint8Array, at: number, n: number): number {
  let v = 0
  for (let i = n - 1; i >= 0; i -= 1) v = v * 256 + (b[at + i] ?? 0)
  return v
}

/** 人读的体积（回执用）：`236 KB` 这种，不显示原始字节数。 */
export function 人读体积(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 一条图片附件在输入区里的**一句话描述**（token 文本 + 回执共用同一份事实）。 */
export function 图片描述(图: { mediaType: string; bytes: number; width?: number; height?: number }): string {
  const 类型 = 图.mediaType.replace('image/', '').toUpperCase()
  const 尺寸 = 图.width !== undefined && 图.height !== undefined ? `${图.width}×${图.height} ` : ''
  return `${尺寸}${类型} ${人读体积(图.bytes)}`
}

/**
 * 粘贴文本是不是**一个图片文件路径**（通道二，见 spec 第 72 条）：
 * Finder 里复制文件后到终端 `Cmd+V`，多数终端粘出来的是**路径文本**——那就把它当图收下，
 * 而不是让模型读一段它根本打不开的路径字符串。
 *
 * 保守失败语义（上游 `pastedImagePath.ts` 同款）：**只认绝对路径、必须真存在、必须是图片头**，
 * 任一条不满足就返回 `undefined`（照常当文本插入）。多行/带空白的一律不认——
 * 用户真贴了一段提到某张图的话，不该被悄悄换成附件。
 */
export async function 认粘贴的图片路径(text: string): Promise<{ path: string; bytes: Uint8Array; mediaType: 图片媒体类型 } | undefined> {
  const t = text.trim().replace(/^file:\/\//, '')
  if (t === '' || /\s/.test(t)) return undefined
  if (!isAbsolute(t)) return undefined
  const path = resolve(t)
  try {
    if (!(await stat(path)).isFile()) return undefined
    const bytes = new Uint8Array(await readFile(path))
    const mediaType = 认图片类型(bytes)
    if (mediaType === undefined) return undefined
    return { path, bytes, mediaType }
  } catch {
    return undefined
  }
}

/**
 * 读系统剪贴板里的**位图**（通道一）。
 *
 * 平台分叉：macOS 用 `osascript` 把剪贴板写成 PNG（上游同款；`pngpaste` 是第三方依赖，不引）；
 * Linux 先 `wl-paste` 后 `xclip`/`xsel`；Windows 暂不实现——**如实说没实现**，不假装剪贴板为空。
 * 剪贴板里没有位图（是文本/空）就回 `empty`：那说明用户贴的不是图，按键该安静地什么都不做。
 */
export async function 读剪贴板图片(平台: NodeJS.Platform = process.platform): Promise<剪贴板结果> {
  try {
    if (平台 === 'darwin') return await 读剪贴板darwin()
    if (平台 === 'linux') return await 读剪贴板linux()
    return { kind: 'unavailable', 说明: `粘贴图片在 ${平台} 上还没实现（目前支持 macOS / Linux）` }
  } catch (e) {
    return { kind: 'error', 说明: e instanceof Error ? e.message : String(e) }
  }
}

/** macOS：剪贴板里是 PNG/TIFF 就当图取出来；写成临时文件再读回（AppleScript 不能把二进制交给 stdout）。 */
async function 读剪贴板darwin(): Promise<剪贴板结果> {
  const 临时 = join(await mkdirTemp(), 'paste.png')
  // 一次脚本做完「检查类型 + 导出」：分两次调用会有 TOCTOU（两次之间用户换了剪贴板）
  const 脚本 = [
    'set outPath to POSIX file "' + 临时 + '"',
    'try',
    '  set pngData to (the clipboard as «class PNGf»)',
    'on error',
    '  try',
    '    set tiffData to (the clipboard as «class TIFF» )',
    '  on error',
    '    return "EMPTY"',
    '  end try',
    '  set pngData to tiffData',
    'end try',
    'try',
    '  set fh to open for access outPath with write permission',
    '  set eof fh to 0',
    '  write pngData to fh',
    '  close access fh',
    'on error errMsg',
    '  return "ERR:" & errMsg',
    'end try',
    'return "OK"',
  ].join('\n')
  const { stdout } = await exec('osascript', ['-e', 脚本], { timeout: 5000 })
  const 结果 = stdout.trim()
  if (结果 === 'EMPTY') return { kind: 'empty' }
  if (结果 !== 'OK') return { kind: 'error', 说明: `osascript 导出剪贴板失败：${结果.replace(/^ERR:/, '')}` }
  const bytes = new Uint8Array(await readFile(临时))
  if (bytes.length === 0) return { kind: 'empty' }
  const mediaType = 认图片类型(bytes) ?? 'image/png'
  return { kind: 'image', bytes, mediaType }
}

/** Linux：按会话类型挑工具（Wayland 先 wl-paste，X11 先 xclip/xsel）；都没有就如实说不可用。 */
async function 读剪贴板linux(): Promise<剪贴板结果> {
  const wayland = (process.env.WAYLAND_DISPLAY ?? '') !== ''
  const 候选 = wayland
    ? [['wl-paste', ['-t', 'image/png']], ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']], ['xsel', ['--clipboard', '--output']]]
    : [['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']], ['xsel', ['--clipboard', '--output']], ['wl-paste', ['-t', 'image/png']]]
  let 最后错误 = ''
  for (const [cmd, args] of 候选) {
    try {
      const { stdout } = await exec(cmd as string, args as string[], { timeout: 5000, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 })
      const bytes = new Uint8Array(stdout as unknown as Buffer)
      if (bytes.length === 0) return { kind: 'empty' }
      const mediaType = 认图片类型(bytes)
      if (mediaType === undefined) return { kind: 'empty' } // 剪贴板里是文本：不是「读失败」
      return { kind: 'image', bytes, mediaType }
    } catch (e) {
      最后错误 = e instanceof Error ? e.message : String(e)
      // 工具不存在（ENOENT）就换下一个；存在但报错（空剪贴板）也算空
      if (最后错误.includes('ENOENT')) continue
      return { kind: 'empty' }
    }
  }
  return { kind: 'unavailable', 说明: `读剪贴板需要 wl-paste / xclip / xsel 之一（都没装到）${最后错误 === '' ? '' : `：${最后错误}`}` }
}

/**
 * 读剪贴板里的**文本**（刀72c）：`Ctrl+V` 在剪贴板没有图时退化成一次普通粘贴。
 *
 * **为什么需要这条**：macOS 上 `Cmd+V` 由终端/编辑器处理，不是程序能收到的键——
 * VS Code 内置终端的 `TerminalInstance.paste()` 是「先 `readText()`，再退回 `readResources()`（复制的文件），
 * 两者都空就 `_paste(undefined)`」，而 xterm 的 `paste('')` 一个字节都不会写到 pty。所以截图 + `Cmd+V`
 * 在这种终端里**没有任何信号**能到达程序（不是我们没接，是根本没发）。
 *
 * 唯一能符合习惯的办法是让 `Cmd+V` 发 `\x16`（= `Ctrl+V`）给 pty——**VS Code 自己就这么干**：
 * `workbench.action.terminal.pastePwsh` 在「剪贴板既没文本也没资源」时执行
 * `sendSequence {text:"\x16"}`，把粘贴交给程序。一旦用户照此把 `Cmd+V` 绑成 `\u0016`，
 * 那个键就成了**唯一**的粘贴入口 ⇒ 它必须也能粘文本，否则「粘文字」这个习惯当场断掉。
 *
 * 读不到（没装工具/平台不支持）就 `undefined`：调用方安静收手，不编一段空文本。
 */
export async function 读剪贴板文本(平台: NodeJS.Platform = process.platform): Promise<string | undefined> {
  const 试 = async (cmd: string, args: string[]): Promise<string | undefined> => {
    try {
      const { stdout } = await exec(cmd, args, { timeout: 3000, maxBuffer: 16 * 1024 * 1024 })
      return stdout
    } catch {
      return undefined // 工具不存在 / 剪贴板空 / 超时：都按「没读到」
    }
  }
  if (平台 === 'darwin') return 试('pbpaste', [])
  if (平台 === 'win32') return 试('powershell', ['-NoProfile', '-Command', 'Get-Clipboard -Raw'])
  if (平台 === 'linux') {
    const wayland = (process.env.WAYLAND_DISPLAY ?? '') !== ''
    const 候选 = wayland
      ? [['wl-paste', ['--no-newline']], ['xclip', ['-selection', 'clipboard', '-o']], ['xsel', ['--clipboard', '--output']]]
      : [['xclip', ['-selection', 'clipboard', '-o']], ['xsel', ['--clipboard', '--output']], ['wl-paste', ['--no-newline']]]
    for (const [cmd, args] of 候选) {
      const r = await 试(cmd as string, args as string[])
      if (r !== undefined) return r
    }
    return undefined
  }
  return undefined
}

async function mkdirTemp(): Promise<string> {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  return mkdtemp(join(tmpdir(), 'daluo-paste-'))
}

/** 检查一条字节是否超过单张上限（超了要**如实拒绝**，不缩图）。 */
export function 超过单张上限(bytes: number): boolean {
  return bytes > TOOL_IMAGE_MAX_BYTES
}

/** 扩展名（落盘用）。 */
function 扩展名(mediaType: string): string {
  if (mediaType === 'image/jpeg') return '.jpg'
  if (mediaType === 'image/webp') return '.webp'
  if (mediaType === 'image/gif') return '.gif'
  return '.png'
}

/**
 * 把图落到会话的 artifact 目录并返回**绝对路径**。
 *
 * 为什么复制而不引用原文件：Finder 里的截图常在临时目录或会被用户删掉的地方，而会话日志要能回放
 * （引用原路径的话，第二天重放就少一张图）。文件名带时间戳与序号，不只是给排序——同一秒贴两张
 * 同名文件时不会互相覆盖。
 */
export async function 保存用户图片(dir: string, bytes: Uint8Array, mediaType: string, 序号 = 0): Promise<string> {
  await mkdir(dir, { recursive: true })
  const 时刻 = new Date().toISOString().replace(/[:.]/g, '-')
  const path = join(dir, `paste-${时刻}${序号 === 0 ? '' : `-${序号}`}${扩展名(mediaType)}`)
  await writeFile(path, bytes)
  return path
}

/** 用户图片目录（与 `mcp-images` / `cua-images` 同族；装配方传 `.daluo/tool-results` 的绝对路径）。 */
export function 用户图片目录(toolResultsDir: string): string {
  return join(toolResultsDir, 'user-images')
}

/** 图片文件的媒体类型（按扩展名兜底——只在读不到头时用）。 */
export function 按扩展名猜类型(path: string): 图片媒体类型 | undefined {
  const ext = extname(path).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.webp') return 'image/webp'
  return undefined
}

/** `准备用户图片` 的产物：要么一张可插进输入区的图，要么一句**该让用户看见**的说明，要么什么都不说。 */
export type 贴图结果 =
  | { kind: 'ok'; 图: { path: string; mediaType: string; bytes: number; width?: number; height?: number; 描述: string } }
  /** 剪贴板里不是图（是文本/空）：**安静**什么都不做——那种粘贴终端已经处理了，再插一条提示只是噪音。 */
  | { kind: 'silent' }
  | { kind: 'warn'; 说明: string }

/**
 * 「把剪贴板里的图弄成一张可插入的附件」的完整一步：读 → 校验 → 落盘。
 *
 * 组合成一处的理由：这三步的**失败语义**必须一致（读不到/不是图/太大各有各的说法），
 * 分散在壳里接三处错误处理，迟早会出现「某一处静默 return」——用户贴了图、屏上什么都没发生。
 */
export async function 准备用户图片(cwd: string, 读: typeof 读剪贴板图片 = 读剪贴板图片): Promise<贴图结果> {
  const r = await 读()
  if (r.kind === 'empty') return { kind: 'silent' }
  if (r.kind === 'unavailable') return { kind: 'warn', 说明: `⚠ 读不到剪贴板里的图：${r.说明}` }
  if (r.kind === 'error') return { kind: 'warn', 说明: `⚠ 读剪贴板失败：${r.说明}` }
  if (超过单张上限(r.bytes.byteLength)) {
    return {
      kind: 'warn',
      说明:
        `⚠ 这张图 ${人读体积(r.bytes.byteLength)}，超过单张上限 ${人读体积(TOOL_IMAGE_MAX_BYTES)}：` +
        `本仓不缩图（缩图要引图像库）。先缩一份再贴，例如 \`sips -Z 1600 <in> --out /tmp/small.png\`（macOS）`,
    }
  }
  const 尺寸 = 图片尺寸(r.bytes)
  const path = await 保存用户图片(用户图片目录(join(cwd, '.daluo', 'tool-results')), r.bytes, r.mediaType)
  const 图 = {
    path,
    mediaType: r.mediaType,
    bytes: r.bytes.byteLength,
    ...(尺寸 === undefined ? {} : { width: 尺寸.width, height: 尺寸.height }),
    描述: 图片描述({ mediaType: r.mediaType, bytes: r.bytes.byteLength, ...(尺寸 === undefined ? {} : 尺寸) }),
  }
  return { kind: 'ok', 图 }
}

/** `准备路径图片` 的产物：`silent` = 这段粘贴**不是**图片路径（照常当文本处理）。 */
export async function 准备路径图片(cwd: string, text: string): Promise<贴图结果> {
  const 认了 = await 认粘贴的图片路径(text)
  if (认了 === undefined) return { kind: 'silent' }
  if (超过单张上限(认了.bytes.byteLength)) {
    return { kind: 'warn', 说明: `⚠ ${认了.path} 有 ${人读体积(认了.bytes.byteLength)}，超过单张上限 ${人读体积(TOOL_IMAGE_MAX_BYTES)}：本仓不缩图，先缩一份再贴` }
  }
  const 尺寸 = 图片尺寸(认了.bytes)
  // 复制到会话 artifact 目录（不引用原路径：Finder 里的截图常在临时目录，第二天重放就少一张图）
  const path = await 保存用户图片(用户图片目录(join(cwd, '.daluo', 'tool-results')), 认了.bytes, 认了.mediaType)
  return {
    kind: 'ok',
    图: {
      path,
      mediaType: 认了.mediaType,
      bytes: 认了.bytes.byteLength,
      ...(尺寸 === undefined ? {} : { width: 尺寸.width, height: 尺寸.height }),
      描述: 图片描述({ mediaType: 认了.mediaType, bytes: 认了.bytes.byteLength, ...(尺寸 === undefined ? {} : 尺寸) }),
    },
  }
}

/**
 * 把「粘贴图片」的三条入口收成一个对象（刀72）：`app.ts` 里只留一行接线。
 *
 * 为什么不写成 `useXxx` hook：这里**没有 React 状态**（编号在编辑器的 `imageSeq` 里、
 * 字节在磁盘上），只是三个「拿到东西就写进去」的动作。写成普通工厂就不必守 hook 顺序，
 * 也不会让人误以为它持有状态。
 */
export interface 贴图能力面 {
  /** `Ctrl+V` / `Alt+V`：有图贴图，没图就当普通粘贴。返回 `true` = 这一键归它（无论成没成）。 */
  按键: (input: string, key: { meta?: boolean; ctrl?: boolean }) => boolean
  /** 粘贴的文本**恰好是图片路径**（或终端发来一次**空粘贴**）时收下并返回 `true`；否则 `false`。 */
  接粘贴: (text: string) => boolean
}

export function 贴图能力(deps: {
  cwd: string
  setEditor: (up: (e: EditorState) => EditorState) => void
  提示: (text: string) => void
  /** 只有测试会传：真剪贴板在 pty 里造不出来，而「哪个键归它、空粘贴会不会去读」必须被打红。 */
  读?: typeof 读剪贴板图片
  /** 同上（刀72c）：剪贴板没有图时退化成文本粘贴，这条也要能被判据钉住。 */
  读文本?: typeof 读剪贴板文本
}): 贴图能力面 {
  const 读 = deps.读 ?? 读剪贴板图片
  const 读文本 = deps.读文本 ?? 读剪贴板文本
  const 插入 = (图: { path: string; mediaType: string; bytes: number; width?: number; height?: number; 描述: string }): void => {
    deps.setEditor((e) => insertImage(e, 图).editor)
  }
  const 按键 = (input: string, key: { meta?: boolean; ctrl?: boolean }): boolean => {
    // `Ctrl+V` 是主键、`Alt+V` 是别名：macOS 上 **`Cmd+V` 由终端应用自己处理**（VS Code 内置终端里
    // 那是编辑器的 paste 命令，键根本不到程序），而 `Ctrl+V` 在 raw mode 下能到 —— 但有些终端也把它
    // 绑成了粘贴，于是留 `Alt+V` 兜底（上游 dsh-TUI 同样是「Ctrl+V/Cmd+V 默认 + Alt+V 别名」）。
    if (input !== 'v' || (key.ctrl !== true && key.meta !== true)) return false
    void (async () => {
      const r = await 准备用户图片(deps.cwd, 读)
      if (r.kind === 'ok') { 插入(r.图); return }
      if (r.kind === 'warn') { deps.提示(r.说明); return }
      // 剪贴板里没有图（`silent`）⇒ **当成一次普通粘贴**（刀72c）。为什么必须有这一步：
      // 用户想把 `Cmd+V` 绑成 `\u0016`（VS Code 自己在 pwsh 上就这么干），那一绑之后它就成了唯一的
      // 粘贴键——若这里只认图，「粘文字」会当场失效。读到空/读不到就安静收手。
      const 文本 = await 读文本()
      if (文本 !== undefined && 文本 !== '') deps.setEditor((e) => insertPaste(e, 文本))
    })()
    return true
  }
  const 接粘贴 = (text: string): boolean => {
    // 位图真正的「Cmd+V」通道（刀72b）：终端自己处理了粘贴 ⇒ 剪贴板是位图时**一个字符都粘不出来**，
    // 我们收到的是一次**空粘贴**。这时去读剪贴板：有图就收下，没有就什么也不做（空粘贴本来也无字可插）。
    // 这条能成立的前提是终端愿意发一个空 paste 事件；若它一个字节都不发（VS Code 内置终端就是这样），
    // 那就只能按 `Ctrl+V` / `Alt+V` —— 屏上读不到键，屏下也就没法补救，如实写进 spec。
    if (text === '') {
      void 准备用户图片(deps.cwd, 读).then((r) => {
        if (r.kind === 'ok') 插入(r.图)
        else if (r.kind === 'warn') deps.提示(r.说明)
      })
      return true
    }
    // 先做一个**同步**的「这一段看起来像图片路径」判断（usePaste 的调用方要立刻决定走哪条路）；
    // 真正的判定与落盘在异步里。万一异步那边最后否了（读失败/超大/类型不符），把原文**补回去**
    // ——宁可多一段文字，也不能吞掉用户贴进来的东西。
    const 认领 = /^\s*(?:file:\/\/)?\/\S+\.(?:png|jpe?g|gif|webp)\s*$/i.test(text)
    if (!认领) return false
    void 准备路径图片(deps.cwd, text).then((r) => {
      if (r.kind === 'ok') { 插入(r.图); return }
      if (r.kind === 'warn') deps.提示(r.说明)
      deps.setEditor((e) => insertPaste(e, text))
    })
    return true
  }
  return { 按键, 接粘贴 }
}
