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
import { mkdir, open, readdir, rename, stat, unlink, writeFile, realpath, chmod, lstat } from 'node:fs/promises'

import { 写后要fsync } from './fsync-knob.ts'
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
/**
 * **测试观测钩子**（`U-31`，照 `grep-glob.ts` 的 `setRgProbe` 先例）：判据要能验「要不要 fsync 这个
 * 决定真的传到了写路径」。只靠「写完内容对不对」验不出来 —— 关掉 fsync 内容照样对，
 * 那种判据看着严、其实钉不住（变异实测：关掉 fsync 变绿）。
 */
export type 写阶段 = '决定' | 'sync-前' | 'sync-后' | 'rename-前' | 'rename-后'
/** 观测探针：**必须与真正的系统调用绑在同一条语句上**（见 `触发`），否则删掉调用探针照样触发。 */
let 探针: ((阶段: 写阶段, 要: boolean) => void) | undefined
/**
 * **只记「决定了要不要 fsync」是不够的**（`U-31` 第二轮对抗审查实测）：把 `fh.sync()` 整段删掉、
 * 或把它挪到 `rename` 之后，判据都还是绿的。所以探针要能观测**阶段顺序** ——
 * 判据才能钉住「sync 真的发生了，且在 rename 之前」。
 */
export function set写盘探针(fn: ((阶段: 写阶段, 要: boolean) => void) | undefined): void {
  探针 = fn
}

export async function 原子写文件(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await 清老tmp(path)
  /**
   * **写真实目标而不是链接本身**（`U-11`，2026-11-27 真机探针）：`rename(tmp, path)` 换的是
   * **链接目录项** ⇒ 编辑一个符号链接会把链接变成普通文件，而**真实目标一个字没改**
   * （模型以为改了、文件树里看着也「对了」，实际改的是一份副本）。这里先 resolve 到真实路径。
   */
  /**
   * **软链悬空 / 自环 ⇒ 报错，不许静默把链接换成普通文件**（`U-13`，2026-11-27 对抗审查 P1）。
   *
   * 现场：`ln -s /tmp/nowhere.txt d` 之后写 `d` ⇒ `kind=success`，而**悬空链接被换成普通文件、
   * 目标从来没被创建**（用户以为写到了目标）。根因是 `realpath` 失败时 fallback 到链接路径，
   * 于是 `rename` 换掉的是**链接目录项**。
   *
   * 为什么不「按 readlink 解析出目标再写」：那样要让 `isWithinDir` / `canonicalizePath`
   * （`bash-escape.ts`）对悬空链也解析，否则**工作区内的悬空链可以指到工作区外**——
   * 修好写入目标的那一刻就变成沙箱逃逸。**报错比那个安全**，且指向明确（用户自己去建目标或删链）。
   */
  const 是链接 = await lstat(path).then((s) => s.isSymbolicLink(), () => false)
  if (是链接) {
    const 指向 = await realpath(path).catch(() => undefined)
    if (指向 === undefined) {
      throw new Error(
        `${path} 是一个**悬空的符号链接**（目标不存在或成环），拒绝写入 —— `
        + '改写它会把链接换成普通文件、而真实目标仍然没有内容。请先建好目标，或删掉这个链接再写。',
      )
    }
  }
  const 真身 = await realpath(path).catch(() => path)
  const 旧stat = await stat(真身).catch(() => undefined)
  const 旧mode = 旧stat === undefined ? undefined : 旧stat.mode & 0o7777
  /**
   * **只读文件不许静默覆盖**（`U-13` P1）：`rename` 只需要**目录**写权限，所以 444 文件会被
   * 「成功」覆盖而 `writeFile` 本会 EACCES —— 用户设的只读保护被静默绕过。
   */
  if (旧mode !== undefined && (旧mode & 0o222) === 0) {
    throw new Error(
      `${path} 是**只读文件**（权限 ${旧mode.toString(8)}，没有写位），拒绝覆盖 —— `
      + '它多半是被有意设成只读的。要改就先用 bash 的 `chmod +w` 打开写权限。',
    )
  }
  /**
   * **目标不是普通文件 ⇒ 先说清楚**（`U-26`）：`rename` 对目录报
   * `EISDIR: … rename '/…/adir.3f2a9b1c.tmp'` —— 那句话里**既有用户没见过的内部 tmp 名**，
   * 又没点出「你给的其实是一个目录」。FIFO/设备文件同理（写入会挂住或行为诡异）。
   */
  if (旧stat !== undefined && !旧stat.isFile()) {
    const 是什么 = 旧stat.isDirectory() ? '一个目录' : '一个非普通文件（FIFO/设备/套接字之类）'
    throw new Error(`${path} 是${是什么}，不是可覆盖的普通文件。要往里写请给它下面的具体文件路径。`)
  }
  const tmp = `${真身}.${randomBytes(4).toString('hex')}.tmp`
  try {
    /**
     * **`content` 是 `Buffer` 时按字节原样写**（编码已在调用方决定，这里不能再套 utf8）。
     *
     * `DALUO_FSYNC` 打开时走「写 → `fsync` → 关」：**必须在 `rename` 之前**——
     * 先 rename 再 fsync 只能保证 tmp 的数据落盘，**目录项那一步仍可能丢**
     * （掉电后文件名指向的内容是新的、目录里却没有这个名字，或反过来）。
     * 默认关：`fsync` 让每次写都付一次磁盘同步，而写文件是高频操作。
     */
    const 要fsync = 写后要fsync(process.env)
    探针?.('决定', 要fsync)
    /**
     * **权限位必须 `chmod` 补回**（`U-13` P1）：`writeFile` 的 `mode` 参数会被 **umask 再掩一次** ——
     * 同一份正确实现在 umask 022 下得到 0644、在 umask 077 下静默变成 0600（违反
     * `spec/file-write.md` 的「继承目标现有的权限位」）。`chmod` 不受 umask 影响。
     *
     * **顺序**（`U-31` 第二轮对抗审查 P1）：`chmod` 必须在 `sync` **之前** —— 否则「数据已落盘、
     * 权限位还在页缓存」的窗口里掉电，会得到一个权限位不对的文件。所以两条路径都先 `chmod` 再 `sync`。
     */
    /**
     * **探针裹住调用本身**（`U-31` 第二轮对抗审查实测）：上一版把 `探针?.('sync-前')` /
     * `('sync-后')` 写成前后两行独立的语句 —— 于是**把 `await fh.sync()` 整段删掉，两条探针照样触发**，
     * 判据全绿。现在探针是「同一条语句的 before/after」，调用没了探针也就没了。
     */
    const 触发 = async (阶段: 'sync' | 'rename', 动作: () => Promise<unknown>): Promise<void> => {
      探针?.(`${阶段}-前` as 写阶段, 要fsync)
      await 动作()
      探针?.(`${阶段}-后` as 写阶段, 要fsync)
    }
    if (要fsync) {
      const fh = await open(tmp, 'w')
      try {
        await fh.writeFile(content)
        if (旧mode !== undefined) await chmod(tmp, 旧mode)
        await 触发('sync', () => fh.sync())
      } finally {
        await fh.close()
      }
    } else {
      await writeFile(tmp, content)
      if (旧mode !== undefined) await chmod(tmp, 旧mode)
    }
    await 触发('rename', () => rename(tmp, 真身))
    /**
     * **目录项也要 `fsync`**（`U-31` 第二轮对抗审查 P1）：`rename` 换的是**目录项**，
     * 只把 tmp 的数据 `fsync` 掉，掉电后仍可能「文件名没了」或「还是旧名」。
     * 做法照 `session/storage/atomic-file.ts` 的先例：尽力而为（拿不到目录句柄就跳过，
     * 因为有的平台/文件系统不支持对目录 `fsync`），**关掉 `DALUO_FSYNC` 时不做**。
     */
    if (要fsync) {
      const dir = dirname(真身)
      const dh = await open(dir, 'r').catch(() => undefined)
      if (dh !== undefined) {
        try {
          await dh.sync()
        } catch {
          // 目录 fsync 不是所有平台都支持：拿不到保证就不假装拿到了（数据与目录项本身已 sync）
        } finally {
          await dh.close()
        }
      }
    }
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
