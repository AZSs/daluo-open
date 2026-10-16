/**
 * 外部编辑器往返（spec/tui.md 刀22 `Ctrl+G`）：草稿 → 临时文件 → `$VISUAL` / `$EDITOR` → 读回来。
 *
 * 参考：`dsh-TUI` `utils/externalEditor.ts`（同一条 readline 口径：`$VISUAL` 优先、**不兜底**）、
 * `claudecode` `PromptInput.tsx`（采纳前后各 push 一次撤销缓冲）、`codex` `external_editor.rs`。
 *
 * **终端交接不在这里**：把屏让给子进程要走 ink 实例（`useApp().suspendTerminal`——它负责退出备用屏、
 * 关 raw mode、关 kitty 键盘协议，回来再强制重绘；见 `draft.ts` 的接线）。这一层只管
 * 「临时文件 + 子进程 + 归一化」，于是它可以**脱离终端**被单测（真起一个 sed/cat 当编辑器就能判）。
 *
 * 三条口径：
 * · **不兜底编辑器**：两侧都没设就如实说 `unavailable`，绝不替用户起一个 `vi`——把不知道
 *   怎么退 vi 的人丢进 vi 是陷阱（`dsh-TUI` 同处明写这条；`claudecode` 还会按 IDE 探测，
 *   那需要终端/IDE 集成面，本仓没有，不做）；
 * · **保存的结尾换行不算改动**：编辑器保存时补的那**一个** `\n` 不是用户内容（`dsh-TUI` 同），
 *   否则「打开什么也没改就退出」也会被当成一次编辑、把草稿重写一遍；
 * · **非零退出 = 没改**：`vim` 的 `:cq` 这类「放弃退出」的语义就是非零（不据此清空草稿）。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 一次往返的结局。调用方（`draft.ts`）把它映射成「采纳什么 + 回执说什么」——
 * 这里不产生任何用户可见文案，也不碰屏。
 */
export type 编辑结局 =
  | { kind: 'edited'; text: string }
  | { kind: 'unchanged' }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string }

/** CRLF → LF（编辑器/盘上可能带 CR；草稿内部一律 LF）。 */
export function 归一文本(文本: string): string {
  return 文本.replace(/\r\n?/g, '\n')
}

/**
 * 引号感知切分：`EDITOR="code --wait"` 与带空格的路径都是一**条命令行**而不是一个可执行名。
 * 支持单/双引号成对包裹（不处理转义——编辑器命令行里极少见，多写一层解析不值得）。
 */
export function 切命令(命令行: string): string[] {
  const 段: string[] = []
  let 当前 = ''
  let 引号: '"' | "'" | null = null
  let 有词 = false
  for (const 字 of 命令行) {
    if (引号 !== null) {
      if (字 === 引号) 引号 = null
      else 当前 += 字
      continue
    }
    if (字 === '"' || 字 === "'") { 引号 = 字; 有词 = true; continue }
    if (/\s/.test(字)) {
      if (当前 !== '' || 有词) 段.push(当前)
      当前 = ''
      有词 = false
      continue
    }
    当前 += 字
  }
  if (当前 !== '' || 有词) 段.push(当前)
  return 段
}

/** `$VISUAL` → `$EDITOR`（readline 口径）；都空 ⇒ `undefined`（**不兜底**，见文件头）。 */
export function 解析编辑器(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  const 原 = (env.VISUAL ?? '').trim() || (env.EDITOR ?? '').trim()
  if (原 === '') return undefined
  const 段 = 切命令(原)
  return 段.length > 0 ? 段 : undefined
}

/**
 * 保存回来的文本归一到「草稿的写法」：CRLF → LF；草稿本来**不以**换行结尾而保存的一份以换行结尾时，
 * 去掉那一个（编辑器保存时补的，不是用户敲的）。用户真加的空行（或草稿本来就有的）原样留着。
 */
export function 归一保存(保存: string, 草稿: string): string {
  const 新 = 归一文本(保存)
  const 原 = 归一文本(草稿)
  return !原.endsWith('\n') && 新.endsWith('\n') ? 新.slice(0, -1) : 新
}

/** 起编辑器并等它结束，返回退出码；**起不来**（含同步抛，如空命令）返回 `-1`。 */
function 跑子进程(命令: readonly string[], 文件: string): Promise<number> {
  return new Promise<number>((resolve) => {
    let 已决 = false
    const 结 = (码: number): void => { if (!已决) { 已决 = true; resolve(码) } }
    let 子
    try {
      // stdio 继承：编辑器要拿真终端（屏、光标、输入都归它）——这里正是「交接」的那一段
      子 = spawn(命令[0] ?? '', [...命令.slice(1), 文件], { stdio: 'inherit' })
    } catch { 结(-1); return }
    子.once('error', () => 结(-1))
    子.once('close', (码) => 结(码 ?? 1))
  })
}

/**
 * 编辑一段草稿并报出结局。**永不抛**：文件系统、起进程、读回三处的失败都归到 `failed`/`unchanged`
 * （调用方是在一场终端交接里调它的——抛出去会把 `suspendTerminal` 的 finally 变成错误路径）。
 */
export async function 编辑草稿(草稿: string, env: NodeJS.ProcessEnv = process.env): Promise<编辑结局> {
  const 命令 = 解析编辑器(env)
  if (命令 === undefined) return { kind: 'unavailable' }
  let 目录: string | undefined
  try {
    目录 = await mkdtemp(join(tmpdir(), 'daluo-draft-'))
    // `.md`：草稿多半就是 markdown，让认得扩展名的编辑器（含 `code --wait`）按它上高亮
    const 文件 = join(目录, 'draft.md')
    await writeFile(文件, 草稿, 'utf8')
    const 码 = await 跑子进程(命令, 文件)
    if (码 === -1) return { kind: 'failed', message: 命令[0] ?? '' }
    const 读回 = await readFile(文件, 'utf8').catch(() => null)
    if (码 !== 0 || 读回 === null) return { kind: 'unchanged' } // 非零退出 / 文件没了 = 放弃这次编辑
    const 文本 = 归一保存(读回, 草稿)
    return 文本 === 归一文本(草稿) ? { kind: 'unchanged' } : { kind: 'edited', text: 文本 }
  } catch (error) {
    return { kind: 'failed', message: error instanceof Error ? error.message : String(error) }
  } finally {
    // 收尾一律尽力：临时目录清不掉不该盖掉上面已经得到的结局（同族处置见 dsh-TUI 同处）
    if (目录 !== undefined) await rm(目录, { recursive: true, force: true }).catch(() => undefined)
  }
}
