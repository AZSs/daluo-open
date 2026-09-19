/**
 * 项目（工作区）选择与切换的宿主面（spec/settings.md 决策 2/3）。
 *
 * 上游证据：dsh `packages/api/workspace-controller/src/directory-picker.ts`（**逐字实读**）。借三条：
 * ① `list` 只回**结构**（该层 + 祖先链），不回内容；② **能力缺失就明拒、不近似**
 *    （*a verb the composition cannot serve is refused rather than approximated*）——我们不支持 `native`
 *    档（那是桌面壳的 OS 弹窗），所以只做 browse，绝不去猜一个假的系统选择框；
 * ③ 取消不是后端失败（上游把 abort 归 `gateway/cancelled`）。
 *
 * **与文件读面共用同一条纪律**：realpath 解析后的**包含判定**。区别只在「允许根」：
 * 文件面是工作区根，这里是一组可浏览的根（缺省 `[$HOME]`，可由设置加宽）。
 * **本面按设计回吐绝对路径**——选项目要的就是路径（见 spec 决策 2 里那段说明）。
 */
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'

import { FileApiError } from './files.ts'

/** 一层最多回多少个目录（超了截断并如实报）。 */
export const MAX_DIRS = 500

/** `realpath` 的可空包装（不存在/无权限 → undefined）。 */
export async function realpathOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path)
  } catch {
    return undefined
  }
}

/**
 * 允许浏览的根：设置里给了就用它（逐个 realpath，**不存在的丢掉**——配置过期不该让选择器整体不可用），
 * 没给或全无效 → `[$HOME]`。缺省收在 HOME 里是**有意的**：这是一条 cookie 就能到达的 HTTP 面，
 * 能枚举整个文件系统比这个功能需要的多得多；真要 `$HOME` 外的目录，由设置显式加宽。
 */
export async function pickerRoots(configured: readonly string[] | undefined, home = homedir()): Promise<string[]> {
  const roots: string[] = []
  for (const candidate of configured ?? []) {
    const real = await realpathOrUndefined(candidate)
    if (real !== undefined && !roots.includes(real)) roots.push(real)
  }
  if (roots.length > 0) return roots
  const realHome = await realpathOrUndefined(home)
  return realHome !== undefined ? [realHome] : []
}

/** 某个已解析的绝对路径是否落在允许根之内（等于根也算）。 */
function withinRoots(roots: readonly string[], real: string): boolean {
  return roots.some((root) => real === root || real.startsWith(root + sep))
}

/**
 * **可切换**的根 = 允许浏览的根 ∪ **已登记的工作区根**（spec/settings.md 决策 2 的修订）。
 *
 * 为什么登记过的根不受 `pickerRoots` 约束：菜单里的工作区列表来自**注册表**（`GET /workspaces`），
 * 而切换要过 `pickerRoots`（缺省 `[$HOME]`）——两者不是同一个集合，于是「登记过的项目在 D 盘」
 * 这种情形下，菜单里明明摆着它、点了却拒（用户实测 2026-09-19 的截图：切不过去：
 * 路径在允许浏览的根之外：D:\DesktopProjects\Nodejs\daluo）。**那是假 affordance**——
 * 摆一个点不动的入口比不摆更坏。而且这条路本来就是通的：CLI/`serve --cwd` 早就能以它当根启动，
 * 只有 UI 回不去，等于「切走就再也切不回来」。
 *
 * 边界：**浏览**（`/fs-dirs`，往外看点进去）仍只认 `pickerRoots`——「回到用过的项目」与
 * 「拿 cookie 就能枚举整个文件系统」是两件事，后者那条安全理由一个字没变。
 */
export function switchableRoots(roots: readonly string[], registered: readonly string[]): string[] {
  const out = [...roots]
  for (const root of registered) if (!out.includes(root)) out.push(root)
  return out
}

/**
 * 把用户给的路径解析成「允许根之内的真实目录」，越界/不存在/非目录 → `FileApiError`。
 * 空路径 = 第一个允许根（缺省 HOME）——与上游 `list(undefined)` 列 home 同款。
 */
export async function resolvePickableDir(roots: readonly string[], path: string): Promise<string> {
  if (roots.length === 0) throw new FileApiError(400, 'bad-request', '没有可浏览的根目录（设置里的 pickerRoots 全无效？）')
  if (path.trim() === '') return roots[0]!
  if (path.includes('\0')) throw new FileApiError(400, 'bad-request', 'path 不得含 NUL 字节')
  if (!path.startsWith('/') && !/^[A-Za-z]:/.test(path)) {
    throw new FileApiError(400, 'bad-request', `path 必须是绝对路径：${path}`)
  }
  const real = await realpathOrUndefined(path)
  if (real === undefined) throw new FileApiError(404, 'not-found', `没有这个目录：${path}`)
  const info = await stat(real).catch(() => undefined)
  if (info === undefined) throw new FileApiError(404, 'not-found', `读不到：${path}`)
  if (!info.isDirectory()) throw new FileApiError(400, 'not-directory', `不是目录：${path}`)
  if (!withinRoots(roots, real)) {
    throw new FileApiError(400, 'outside-workspace', `路径在允许浏览的根之外：${path}`)
  }
  return real
}

export interface DirListing {
  /** 本层目录的绝对真实路径。 */
  path: string
  /** 上一层（**到根为止**：本层就是根时省略——不给出「上一层的上一层」）。 */
  parent?: string
  dirs: { name: string; path: string }[]
  truncated: boolean
}

/**
 * 列一层的**子目录**（不递归、不列文件）。
 * **只列目录**是判断而非省事：选项目只要目录，列文件等于把整个目录树白送出去（spec 决策 2）。
 * 软链目录**照列**（`~/projects` 指向别处是很常见的布局），但它能不能进去由 containment 判——
 * 所以「点进去发现跳走了」不会发生：进去之前就被拒了。
 */
export async function listChildDirs(roots: readonly string[], path: string): Promise<DirListing> {
  const dir = await resolvePickableDir(roots, path)
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    throw new FileApiError(404, 'not-found', `读不到目录：${dir}`)
  }
  const names: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory()) {
      names.push(entry.name)
      continue
    }
    if (entry.isSymbolicLink()) {
      // 软链要**跟随后判类型**：指向目录的软链是正常布局，指向文件的不是（这里只要目录）
      const target = await stat(join(dir, entry.name)).catch(() => undefined)
      if (target?.isDirectory()) names.push(entry.name)
    }
  }
  // 点目录**排在最后但仍可选**：项目选择器里 `.config`/`.cache` 这类会挤掉真项目，
  // 但直接隐藏又会让「项目名带点」的人没路可走——排序而不是过滤，能力不丢、噪音不在前面。
  names.sort((a, b) => {
    const dotA = a.startsWith('.') ? 1 : 0
    const dotB = b.startsWith('.') ? 1 : 0
    if (dotA !== dotB) return dotA - dotB
    return a < b ? -1 : a > b ? 1 : 0
  })
  const kept = names.slice(0, MAX_DIRS)
  const parent = withinRoots(roots, dir) && roots.every((root) => dir !== root) ? dirname(dir) : undefined
  return {
    path: dir,
    ...(parent !== undefined ? { parent } : {}),
    dirs: kept.map((name) => ({ name, path: join(dir, name) })),
    truncated: names.length > MAX_DIRS,
  }
}

/** 项目名（呈现用）：目录的 basename；根目录退回完整路径（`/` 的 basename 是空串）。 */
export function projectNameOf(root: string): string {
  return basename(root) || root
}

/** 供 `/workspace` 回显用：这个根在不在允许浏览的根内（不在的话说明是启动目录，未登记）。 */
export async function isUnderPickerRoots(roots: readonly string[], root: string): Promise<boolean> {
  const real = await realpathOrUndefined(root)
  return real !== undefined && withinRoots(roots, real)
}
