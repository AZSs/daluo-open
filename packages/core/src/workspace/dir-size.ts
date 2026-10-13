/**
 * 目录字节数（递归求和）—— **一处实现，两处用**（`G3-17` 的快照代价 / `G3-23` 的隔离根占用）。
 *
 * 两处各写一份递归统计必然漂移（一个跳过链接、一个算 inode、一个把软链跟进去），
 * 而「这个目录占多少」只该有一个答案。
 *
 * **永不抛**（同 `workspace/` 层的纪律）：整目录读不到 ⇒ 0；单个文件读不到 ⇒ 跳过它
 * （占用量统计不该因为一个坏文件而归零或把命令打崩）。
 */
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** 递归求 `dir` 下所有**普通文件**的字节数和（目录项本身与软链不计）。 */
export async function directoryBytes(dir: string): Promise<number> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  let total = 0
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) total += await directoryBytes(path)
    else if (entry.isFile()) {
      try {
        total += (await stat(path)).size
      } catch {
        // 读不到就跳过这一项（如实少算，不抛、不归零）
      }
    }
  }
  return total
}

/** 字节数人话（B/KB/MB/GB 一位小数）——`daluo rewind ls` 与 `daluo worktree ls --usage` **共用**。 */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`
}
