/**
 * 由**当前会话派生出新会话**（spec/tui.md 刀17c：`/fork`；`/rewind` 同族）：造一份新日志，再由装配方切过去。
 *
 * 为什么与 `resume.ts` 分开：那个模块是**只读**的（看一份既有的会话）；这里是**造新的**
 * （分叉 / 回退），副作用只落在新文件上——两条纪律不同，放一起会分不清哪个函数动过磁盘。
 *
 * **新日志的文件名只有一个来源**（`newSessionFile`）：`s-<ts>.jsonl` + 同毫秒**递增避让**。
 * 一件事同时保证两件（CLI 侧 `session.ts` 同款）：不覆盖既有会话、且**身份不撞**——
 * 因为 core 的 `forkSession` 取 basename 当 sessionId（**文件名即身份**）。
 */
import { existsSync } from 'node:fs'

import { forkSession, revertToMessage, type RevertToMessageResult } from '@daluo/core/internal'
import { makeNewSessionLogFile } from '../cli-shared.ts'

/** 新会话的日志路径：`s-<ts>.jsonl`；同毫秒撞名就**递增到不撞**为止（不许覆盖既有会话）。 */
export function newSessionFile(cwd: string, ts = Date.now()): string {
  let file = makeNewSessionLogFile(cwd, ts)
  while (existsSync(file)) file = makeNewSessionLogFile(cwd, (ts += 1))
  return file
}

/**
 * 分叉：把**当前会话**的前缀复制成一份新日志（源文件一个字不改），返回新文件路径。
 *
 * 切割点（`atSeq`）的校验**只有 core 一处**（越界 / 落在回合中间 → `LifecycleUserError`，
 * 且把两侧最近的合法锚点写在消息里）——壳把那条消息原样交给用户，不另写一套判断
 * （同 `/rename` 的做法：事件语义与校验都不在这层重复）。
 */
export async function forkCurrent(o: { cwd: string; sourceFile: string; atSeq?: number }): Promise<{ file: string }> {
  const file = newSessionFile(o.cwd)
  await forkSession({
    sourceFile: o.sourceFile,
    newFile: file,
    ...(o.atSeq !== undefined ? { atSeq: o.atSeq } : {}),
  })
  return { file }
}

/**
 * 回退：把**当前会话**截到 `toSeq` 那一刻，并令**工作区文件**也回到那时的那份快照
 * （`revertToMessage`；文件侧没快照 / 影子不可用时**就不动文件**，如实记在结果里）。
 *
 * 两条纪律与 `/fork` 相同：① **源会话一个字不改**（新文件装前缀）⇒「回退错了」不需要 unrevert，
 * `/resume` 回源就是（CLI 侧 `daluo session revert` 同款）；② 能不能回**先由调用方问**
 * `planRevert`（只读、永不抛）——不能回时**一个字节都不动**（不留半截新会话），核心里那条不变量的
 * 前半段就在这里被用户看见。
 */
export async function rewindCurrent(o: {
  cwd: string
  sourceFile: string
  toSeq: number
}): Promise<{ file: string; result: RevertToMessageResult }> {
  const file = newSessionFile(o.cwd)
  const result = await revertToMessage({ sourceFile: o.sourceFile, toSeq: o.toSeq, newFile: file, cwd: o.cwd })
  return { file, result }
}
