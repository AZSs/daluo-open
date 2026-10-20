/**
 * **跨进程文件锁**（`G2-56`，spec/tech-stack.md 演进节）。
 *
 * **要解决什么**：两个进程同时跑同一件重活会互相踩共享产物 —— 最典型的是
 * `tsc --incremental --tsBuildInfoFile <同一个文件>`：两条 `tsc` 同时跑，buildinfo 会被交错写坏
 * （下一轮增量反而更慢、甚至读不回来），而**没有任何一层知道**。`scripts/code-graph.ts` 写同一个派生索引
 * 也是同一个形状。
 *
 * **形态**：独占创建锁文件（`open('wx')` + 内容 `{ pid, token, at, 说明 }`）——
 * 拿到锁的进程跑任务，跑完**只删自己那把**（token 对得上才删，避免删掉别人接管后的锁）；
 * 抢不到就等到超时，到点**明确报错**（不静默降级成「无锁跑」——那正是要防的）。
 *
 * **陈旧锁**（持有者已死）：按 pid **三态**探活（`进程状态`）——只有 `dead` 才接管；
 * `unknown`（EPERM / 取不到进程信息）一律**不接管**（宁可等超时，也不误删活锁）。
 *
 * 边界：锁是**约定**不是强制 —— 绕过本模块直接跑 `tsc` 的进程不受约束（如实记在 spec）。
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { 进程状态 } from '../agent/proc-info.ts'

/** 缺省最长等待（毫秒）。 */
export const 缺省锁等待毫秒 = 60_000

interface 锁内容 {
  pid: number
  token: string
  at: string
  说明?: string
}

function 读锁(path: string): 锁内容 | undefined {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<锁内容>
    if (typeof v.pid !== 'number' || typeof v.token !== 'string') return undefined
    return { pid: v.pid, token: v.token, at: typeof v.at === 'string' ? v.at : '', ...(typeof v.说明 === 'string' ? { 说明: v.说明 } : {}) }
  } catch {
    return undefined
  }
}

/** 拿不到锁（等到超时）：调用方据此**明确报错**，不许静默无锁跑。 */
export class 锁占用错误 extends Error {
  /** 那把锁的文件、当时读到的持有者、以及这次等了多久（都是给人看的）。 */
  readonly 锁文件: string
  readonly 持有者: 锁内容 | undefined
  readonly 等了毫秒: number
  constructor(锁文件: string, 持有者: 锁内容 | undefined, 等了毫秒: number) {
    const 谁 = 持有者 === undefined ? '（锁内容读不出来）' : `pid ${持有者.pid}${持有者.说明 !== undefined ? `，${持有者.说明}` : ''}`
    super(`另一个进程正持有这把锁：${锁文件} ${谁} —— 等了 ${等了毫秒}ms 还没轮到。要么等它跑完，要么确认它是僵死后手工删掉锁文件。`)
    this.name = '锁占用错误'
    this.锁文件 = 锁文件
    this.持有者 = 持有者
    this.等了毫秒 = 等了毫秒
  }
}

/**
 * 在 `锁文件` 上串行跑 `任务`（**跨进程**）：抢不到就轮询等待，超时抛 `锁占用错误`。
 * 陈旧锁（持有者 pid 已死）会被接管 + `on接管` 出声。
 */
export async function 带锁运行<T>(
  锁文件: string,
  任务: () => Promise<T> | T,
  opts: { 等多久毫秒?: number; 说明?: string; on接管?: (行: string) => void } = {},
): Promise<T> {
  const 上限 = opts.等多久毫秒 ?? 缺省锁等待毫秒
  const token = randomBytes(8).toString('hex')
  const 本次: 锁内容 = { pid: process.pid, token, at: new Date().toISOString(), ...(opts.说明 !== undefined ? { 说明: opts.说明 } : {}) }
  mkdirSync(dirname(锁文件), { recursive: true })
  const 起 = Date.now()
  for (;;) {
    try {
      // `wx` = 独占创建：exists ⇒ EEXIST（原子，不含 TOCTOU 窗口）
      writeFileSync(锁文件, JSON.stringify(本次), { flag: 'wx' })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const 持有者 = 读锁(锁文件)
      // 陈旧判定只认**确定的死亡**：`进程状态` 三态；`unknown`（EPERM/取不到）一律不接管。
      if (持有者 !== undefined && 进程状态(持有者.pid) === 'dead') {
        try {
          unlinkSync(锁文件)
          opts.on接管?.(`[daluo] 接管一把陈旧锁（持有者 pid ${持有者.pid} 已不在）：${锁文件}`)
          continue
        } catch {
          /* 别人抢先删了/删不掉：下一轮再说 */
        }
      }
      if (Date.now() - 起 >= 上限) throw new 锁占用错误(锁文件, 持有者, 上限)
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  try {
    return await 任务()
  } finally {
    // **只删自己那把**：别人接管后 token 会变，删了就删掉了活锁
    if (读锁(锁文件)?.token === token) {
      try {
        unlinkSync(锁文件)
      } catch {
        /* 已经被清掉：无妨 */
      }
    }
  }
}
