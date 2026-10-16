/**
 * 读一份历史会话（spec/tui.md 刀17b：`/resume` 采纳时用）：**只读**重放日志 → 折成要上屏的条目。
 *
 * 为什么单独一支（而不是留在装配方 `tui.ts` 里）：`tui.ts` 另有一条读真相的路径
 * （`EventLog.restore`，`/rename` 与 `/model` 要一份**活**的日志来写事件），
 * 而本仓的「读真相 × 损坏策略」注册表是**一文件一条**
 * （`core/src/session/corruption-policy.ts` + 其守卫的「条目保真」那条）——
 * 两条读入口挤在一个文件里，就没有地方说清「各自遇到损坏怎么办」。
 *
 * 两条路的策略**本来也不同**，这才是分家的真理由：
 * - 写事件那条要活的日志：容忍末行残行、顺带落修复账（`EventLog.restore`）；
 * - 回放这条要**只读**：末行残行只报不修、不截断、不落账（`replayFile` 的「三不」见
 *   `core/src/session/replay.ts` 文件头）——把正在看的日志顺手改掉，看的就是改完的那份。
 *
 * 末行残行**不吞**（注册表的 notice 栏要的正是这句话）：它随返回值出去，壳在换会话的回执里写明。
 */
import { replayFile } from '@daluo/core/internal'

import { historyEntries } from './sessions.ts'
import type { TuiEntry } from './screen.ts'

/** 读完一份会话交回装配方的东西：身份（**日志里那条**）、标题、要铺上屏的历史、以及两份「少了什么」。 */
export interface OpenedSession {
  /** 日志里的会话 id；空日志（还没建会话）⇒ `undefined`，回落由装配方定。 */
  sessionId: string | undefined
  title: string
  entries: TuiEntry[]
  /** 历史超上限被截掉的条数。 */
  省略: number
  /** 末行是**断的**（物理残行，`replayFile` 只报不修）——回执要如实说。 */
  tornTail: boolean
}

/** 只读重放 + 裁成上屏条目：`sessionId`/`title` 一概不新造（日志里没有就是没有）。 */
export async function readSession(file: string): Promise<OpenedSession> {
  const { state, truncated } = await replayFile(file)
  const { entries, 省略 } = historyEntries(state.messages)
  return { sessionId: state.sessionId, title: state.title ?? '', entries, 省略, tornTail: truncated !== undefined }
}
