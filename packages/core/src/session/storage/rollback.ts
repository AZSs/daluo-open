/**
 * 写失败后的回滚截断（JSONL 的 append 纪律：失败不留半行）。
 *
 * **为什么单独成模块**：`jsonl.ts` 顶着自己的源码预算上限（`scripts/source-budget.json`
 * 记 809 行），这段逻辑两个模块都要用（`jsonl.ts` 的 `appendLines` 与 `log-io.ts` 的单条 append），
 * 放进任一个都会让另一个绕回去 import——拆成小模块是「只降不升」那条棘轮要求的最小代价。
 */
import { truncate as truncateByPath } from 'node:fs/promises'

/**
 * 回滚截断：写失败后把文件退回「写前 size」。
 *
 * 为什么不在句柄上一步了事：**Windows 上以追加模式（`'a'` / `'a+'`）打开的句柄 `ftruncate` 报 EPERM**
 * （实测 Node 24 + NTFS；POSIX 正常）。失败时退回**按路径**截断——同一个文件、句柄仍开着，
 * Windows 与 POSIX 都成立（Windows 实测可行）。两条都失败才放弃：调用方仍抛**原始写错误**（与改前一致）。
 */
export async function truncateForRollback(
  file: string,
  size: number,
  handle: { truncate(size: number): Promise<void> },
): Promise<void> {
  try {
    await handle.truncate(size)
    return
  } catch {
    // 追加句柄的 ftruncate 在 Windows 不可用（EPERM），落到按路径截断。
  }
  try {
    await truncateByPath(file, size)
  } catch {
    // 回滚失败时仍把原始写错误抛给调用方。
  }
}
