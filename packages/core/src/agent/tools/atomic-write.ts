/**
 * 用户文件的**原子写** + **同路径串行**（`G2-37/38/39`，spec/file-write.md）。
 *
 * **为什么不是到处 `writeFile`**：三条真实的坏法 ——
 * ① 写到一半进程没了 ⇒ 用户拿到一个**半截文件**（`writeFile` 是就地截断 + 逐块写）；
 * ② 两个调用同时改同一个文件（同一批里的两个 `edit`）⇒ 各自读了同一份底稿、各自整份写回
 *    ⇒ **后写的把先写的成果整段丢掉**（lost update），而且两边都报成功；
 * ③ 写失败（权限/目标是个目录）时**留下一坨 tmp**，用户不知道哪些是垃圾。
 * 本模块一次把三条收口：同目录 tmp + `rename`、按**规范性路径**（软链解析后）串行、失败清自己的 tmp。
 *
 * **与 `session/storage/atomic-file.ts` 的分工**：那个管「配置/设置」这类**一次性 JSON 快照**
 * （`fsync` + 固定 `0600`）——用户文件不能改权限位，也不该为每次写付 `fsync` 的代价，所以是两份实现、
 * 同一个形态（同目录 tmp + rename）。
 */
import { randomBytes } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { mkdir, readdir, rename, stat, unlink, writeFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import { byKey } from '../../workspace/keyed-serial.ts'

/** 超过这个年龄的**同目标** tmp 视为上次崩溃的残留（新鲜的可能是别人正在写，绝不碰）。 */
export const 残留tmp最老毫秒 = 60 * 60 * 1000

/** 本模块生成的 tmp 名：`<目标文件名>.<8hex>.tmp`。 */
function 是自家tmp(名字: string, 目标名: string): boolean {
  const 前缀 = `${目标名}.`
  if (!名字.startsWith(前缀)) return false
  return /^[0-9a-f]{8}\.tmp$/.test(名字.slice(前缀.length))
}

/**
 * 待写路径的**规范性键**（串行队列的 key）：已存在 ⇒ 取 `realpath`（软链解析）；
 * 还不存在 ⇒ `realpath(父目录) + basename`（新文件也要落在同一个键上，否则「软链目录下的新文件」
 * 与「真身目录下的同一个文件」会各排一队）。
 *
 * **同步**（`realpathSync`）：队列的承诺是「**严格按提交顺序**」（`keyed-serial` 的契约），
 * 而异步算键会让「谁先进队」变成一个调度运气 —— 12 个并发写在判据里就翻过车（终态不是最后提交的那份）。
 * 一次写盘前多几微秒的 syscall，换顺序确定，值。
 */
export function 规范性路径(path: string): string {
  const 绝对 = resolve(path)
  try {
    return realpathSync(绝对)
  } catch {
    try {
      return join(realpathSync(dirname(绝对)), basename(绝对))
    } catch {
      return 绝对 // 父目录也不存在（等会儿 mkdir）⇒ 用归一后的绝对路径当键
    }
  }
}

/** 清掉**同一个目标**留下的老 tmp（> 1h）；清不掉不算错（下次写还会试）。 */
async function 清老tmp(path: string): Promise<void> {
  const 目录 = dirname(path)
  const 目标名 = basename(path)
  let 名字s: string[]
  try {
    名字s = await readdir(目录)
  } catch {
    return
  }
  for (const 名字 of 名字s) {
    if (!是自家tmp(名字, 目标名)) continue
    const p = join(目录, 名字)
    const info = await stat(p).catch(() => undefined)
    if (info === undefined || Date.now() - info.mtimeMs < 残留tmp最老毫秒) continue
    await unlink(p).catch(() => undefined)
  }
}

/**
 * 原子写：建父目录 → 同目录 tmp（**继承目标现有的权限位**）→ `rename` 覆盖。
 * 任何一步失败 ⇒ **清掉自己的 tmp** 再把错抛出去（调用方转成工具结果）。
 */
export async function 原子写文件(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await 清老tmp(path)
  /**
   * **写真实目标而不是链接本身**（`U-11`，2026-11-27 真机探针）：`rename(tmp, path)` 换的是
   * **链接目录项** ⇒ 编辑一个符号链接会把链接变成普通文件，而**真实目标一个字没改**
   * （模型以为改了、文件树里看着也「对了」，实际改的是一份副本）。这里先 resolve 到真实路径。
   */
  const 真身 = await realpath(path).catch(() => path)
  const 旧mode = await stat(真身).then((s) => s.mode & 0o7777, () => undefined)
  const tmp = `${真身}.${randomBytes(4).toString('hex')}.tmp`
  try {
    // `content` 是 `Buffer` 时按**字节原样**写（编码已在调用方决定，这里不能再套 utf8）
    await writeFile(tmp, content, 旧mode === undefined ? {} : { mode: 旧mode })
    await rename(tmp, 真身)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw error
  }
}

/**
 * 在**该路径的队列**里跑一段读-改-写（`G2-39`）：同一路径严格按提交顺序一个接一个，
 * 于是「读 → 算 → 写」不会再各读同一份底稿（lost update 的成因）。
 */
export function 串行写<T>(path: string, 任务: () => Promise<T>): Promise<T> {
  return byKey(规范性路径(path), 任务)
}
