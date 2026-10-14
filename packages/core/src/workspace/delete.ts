/**
 * **删完要核实**（`G2-43`，spec/project-paths.md 演进节）。
 *
 * **要解决什么**：`fs.rm(…, { recursive: true })` 有一类「**静默不删**」的坏法（上游实测：Windows + 路径含
 * 中文时 `rmSync` 返回了、目录还在）。后果不是「少删了点东西」而是**报告说了假话**：`daluo gc` 会把它
 * 计进 `removed`、会话清理会说「已删」而文件仍在——「删不掉」本来是个该让人知道的事实。
 *
 * 所以本仓的递归删除统一走这里：**删完再看一眼**，没删掉就如实回报（调用方决定是报错还是出声）。
 * 平台那一侧的根因（Node 在 Windows/中文路径上的行为）**不在本模块射程**，也不打算靠猜补；本模块要的是
 * 「**静默**」这件事在本仓不可能发生。
 */
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'

/** 可注入的删除器（判据用它模拟「返回了但没删掉」那种形状）。 */
export type 删除器 = (path: string, opts: { recursive: boolean; force: boolean }) => Promise<void>

/**
 * 递归删一个路径并**核实**：返回 `true` = 真没了；`false` = 删完它还在（**不许**静默当成功）。
 * 删除本身抛错也返回 `false`（调用方按「没删掉」处置）。
 */
export async function 删目录并核实(path: string, opts: { 删除?: 删除器 } = {}): Promise<boolean> {
  const 删 = opts.删除 ?? (async (p, o) => { await rm(p, o) })
  try {
    await 删(path, { recursive: true, force: true })
  } catch {
    return false
  }
  return !existsSync(path)
}
