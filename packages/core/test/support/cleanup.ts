/**
 * **测试用清理**（`D-07b`）：删临时目录时要容忍「目录正在被写」。
 *
 * **为什么需要**：会起 `daluo` 子进程的测试，子进程启动时会往 `<cwd>/.daluo/` 里建目录/写账本；
 * 而 `rm -r` 是「列目录 → 逐个删」——恰在那几毫秒里出现新条目就是 `ENOTEMPTY`，
 * 而它会在**与改动无关**的测试上刷红（`serve` / `session-setup` / `permission-mode` / `project-paths`
 * 四个文件先后撞到，全在工作树里报错、单跑恒绿）。
 *
 * **这不是"掩盖问题"**：删一个**正在被写**的目录，重试是唯一正确的做法 ——
 * Node 的 `rm` 自带 `maxRetries`/`retryDelay`，正是为这种竞态准备的。
 *
 * **约定**（由 `check:test-cleanup` 闸钉住）：测试文件里只要同时出现「起子进程」与「递归删目录」，
 * 递归删就必须带 `maxRetries`，或者直接用这里的 `清理`。
 */
import { rm } from 'node:fs/promises'
import { rmSync } from 'node:fs'

/** 重试参数：对「列目录→删」的竞态足够，又不至于让清理变慢（8 × 25ms = 200ms 上限）。 */
export const 清理重试 = { maxRetries: 8, retryDelay: 25 } as const

/** 删一个临时目录（异步）。**不存在的路径不算错**（`force: true`）。 */
export async function 清理(路径: string): Promise<void> {
  await rm(路径, { recursive: true, force: true, ...清理重试 })
}

/** 删一个临时目录（同步版，给 `afterEach` 用）。 */
export function 清理同步(路径: string): void {
  rmSync(路径, { recursive: true, force: true, ...清理重试 })
}

/** 批量删（`afterEach` 里最常见的形态）。 */
export async function 清理们(路径们: readonly string[]): Promise<void> {
  await Promise.all(路径们.map((p) => 清理(p)))
}
