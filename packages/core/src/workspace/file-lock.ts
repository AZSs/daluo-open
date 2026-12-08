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
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { 进程启动标识, 进程状态 } from '../agent/proc-info.ts'
import { byKey } from './keyed-serial.ts'

/** 缺省最长等待（毫秒）。 */
export const 缺省锁等待毫秒 = 60_000

interface 锁内容 {
  pid: number
  token: string
  at: string
  /** 进程启动标识：pid 被复用时它一定会变。老锁没有这个字段 ⇒ 退化成只按 pid 判。 */
  proc?: string
  说明?: string
}

function 解析锁原文(raw: string): 锁内容 | undefined {
  try {
    const v = JSON.parse(raw) as Partial<锁内容>
    if (typeof v.pid !== 'number' || typeof v.token !== 'string') return undefined
    return { pid: v.pid, token: v.token, at: typeof v.at === 'string' ? v.at : '', ...(typeof v.proc === 'string' ? { proc: v.proc } : {}), ...(typeof v.说明 === 'string' ? { 说明: v.说明 } : {}) }
  } catch {
    return undefined
  }
}

function 读锁(path: string): 锁内容 | undefined {
  try {
    return 解析锁原文(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * **原子接管陈旧锁**：先抢 `<lock>.takeover` 目录（`mkdir` 原子，只有一个赢），
 * 再复核锁文件**原文没变**，才 unlink。裸「读 → unlink」会让两个接管者互删对方的新锁
 * （GitHub #130/#131/#132 对抗复现：24 进程 6 轮有 3 轮丢更新）。
 * 返回 true = 本次清理成功，可重试抢锁；false = 别人正在接管/内容已变，继续等。
 */
function 原子清理陈旧锁(锁文件: string, 期望原文: string | undefined, on接管?: (行: string) => void, 原因?: string): boolean {
  const 接管位 = `${锁文件}.takeover`
  const ownerFile = join(接管位, 'owner')
  const token = randomBytes(8).toString('hex')
  let 拿到 = false
  for (let 试 = 0; 试 < 2 && !拿到; 试++) {
    try {
      mkdirSync(接管位)
      writeFileSync(ownerFile, token, { flag: 'wx' })
      拿到 = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        try { rmSync(接管位, { recursive: true, force: true }) } catch { /* 无妨 */ }
        return false
      }
      // 接管位有主：只有超过 10s 且 owner 在观察后没变，才把它 rename 到唯一隔离名再清。
      try {
        if (Date.now() - statSync(接管位).mtimeMs <= 10_000) return false
        const 旧owner = (() => { try { return readFileSync(ownerFile, 'utf8') } catch { return undefined } })()
        const 隔离 = `${接管位}.stale.${randomBytes(4).toString('hex')}`
        renameSync(接管位, 隔离)
        const 移走owner = (() => { try { return readFileSync(join(隔离, 'owner'), 'utf8') } catch { return undefined } })()
        if (旧owner !== undefined && 移走owner !== 旧owner) {
          // 移走的是别人刚建的新接管位：尽量原样放回；放不回也不能删它。
          try { renameSync(隔离, 接管位) } catch { /* 原路径已有新主：保留隔离目录，不删 */ }
          return false
        }
        rmSync(隔离, { recursive: true, force: true })
      } catch {
        return false
      }
    }
  }
  if (!拿到) return false
  try {
    let 当前原文: string | undefined
    try {
      当前原文 = readFileSync(锁文件, 'utf8')
    } catch {
      当前原文 = undefined
    }
    if (当前原文 !== 期望原文) return false
    try {
      unlinkSync(锁文件)
    } catch {
      return false
    }
    if (原因 !== undefined) on接管?.(原因)
    return true
  } finally {
    // **只删自己那份接管位**：owner token 被换掉 ⇒ 别人已接管，不删。
    try {
      if (readFileSync(ownerFile, 'utf8') === token) rmSync(接管位, { recursive: true, force: true })
    } catch {
      /* 已被清理/换主：无妨 */
    }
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
  const 本次: 锁内容 = { pid: process.pid, token, at: new Date().toISOString(), ...(进程启动标识(process.pid) === undefined ? {} : { proc: 进程启动标识(process.pid)! }), ...(opts.说明 !== undefined ? { 说明: opts.说明 } : {}) }
  mkdirSync(dirname(锁文件), { recursive: true })
  const 起 = Date.now()
  for (;;) {
    try {
      // `wx` = 独占创建：exists ⇒ EEXIST（原子，不含 TOCTOU 窗口）
      writeFileSync(锁文件, JSON.stringify(本次), { flag: 'wx' })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      let 原文: string | undefined
      try {
        原文 = readFileSync(锁文件, 'utf8')
      } catch {
        原文 = undefined
      }
      const 持有者 = 原文 === undefined ? undefined : 解析锁原文(原文)
      // 坏锁（空文件/半截 JSON）读不出 pid：刚写的可能正在写，等；超过 10s 的按崩溃残留清理。
      if (持有者 === undefined) {
        try {
          if (Date.now() - statSync(锁文件).mtimeMs > 10_000) {
            if (原子清理陈旧锁(锁文件, 原文, opts.on接管, `[daluo] 接管一个损坏的陈旧锁（内容读不出且已超过 10s）：${锁文件}`)) continue
          }
        } catch {
          /* 已消失/读不到：下一轮再说 */
        }
      }
      // 陈旧判定只认**确定的死亡**：`进程状态` 三态；`unknown`（EPERM/取不到）一律不接管。
      // pid 活着但启动标识变了 ⇒ 这是**复用后的另一个进程**，按陈旧处理。
      const 活=持有者 === undefined ? false : 进程状态(持有者.pid) === 'alive'
      const 当前启动 = 活 && 持有者?.pid !== undefined ? 进程启动标识(持有者.pid) : undefined
      const pid复用 = 活 && 持有者?.proc !== undefined && 当前启动 !== undefined && 当前启动 !== 持有者.proc
      if (持有者 !== undefined && (进程状态(持有者.pid) === 'dead' || pid复用)) {
        const 原因 = pid复用
          ? `[daluo] 接管一把陈旧锁（pid ${持有者.pid} 已被复用：启动标识变了）：${锁文件}`
          : `[daluo] 接管一把陈旧锁（持有者 pid ${持有者.pid} 已不在）：${锁文件}`
        if (原子清理陈旧锁(锁文件, 原文, opts.on接管, 原因)) continue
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

/**
 * 锁键规范化：已存在取 realpath，不存在取「父目录 realpath + basename」。
 * 这样 `/var/...` 与 `/private/var/...`、软链与真身共享同一把锁。
 */
function 规范锁键(文件: string): string {
  const 绝对 = resolve(文件)
  let 当前 = 绝对
  const 尾: string[] = []
  for (;;) {
    try {
      return join(realpathSync(当前), ...尾)
    } catch {
      const 父 = dirname(当前)
      if (父 === 当前) return 绝对
      尾.unshift(basename(当前))
      当前 = 父
    }
  }
}

/**
 * **文件级读改写事务锁**（GitHub #130/#131/#132）：同路径的 `load → modify → save` 必须整段串行。
 *
 * 两层缺一不可：
 * - `byKey`：同进程多请求（HTTP handler 都在一个进程）先排队；
 * - `带锁运行`：跨进程（CLI / 另一个 serve）用 `<file>.lock` 互斥；
 * - `AsyncLocalStorage`：同一异步上下文重入同一文件锁时**就地执行**，否则会自己等自己。
 *
 * 边界：锁键取文件真身（realpath）；不存在的文件取「父目录真身 + basename」。
 * 因此软链/相对路径与真身共享同一把锁；跨机器/NFS 的 realpath 语义不在本模块射程。
 */
const 文件事务已持有 = new AsyncLocalStorage<ReadonlySet<string>>()

/** 同一异步上下文反向嵌套两把文件锁（A→B 与 B→A）会死等；取锁顺序必须全局一致。 */
export class 锁序错误 extends Error {
  constructor(当前: string, 已持有: readonly string[]) {
    super(`文件锁顺序错误：已持有 ${已持有.join('、')}，却要再取更小的 ${当前}。同一上下文嵌套多把锁必须按路径字典序取。`)
    this.name = '锁序错误'
  }
}

export function withFileLock<T>(
  文件: string,
  任务: () => Promise<T> | T,
  opts: { 等多久毫秒?: number; 说明?: string } = {},
): Promise<T> {
  const key = 规范锁键(文件)
  const 持有 = 文件事务已持有.getStore()
  if (持有?.has(key) === true) return Promise.resolve().then(任务)
  if (持有 !== undefined && 持有.size > 0) {
    const 最大 = [...持有].sort().at(-1)!
    if (key < 最大) return Promise.reject(new 锁序错误(key, [...持有]))
  }
  return byKey(`file-transaction:${key}`, async () => {
    const 闸内持有 = 文件事务已持有.getStore()
    if (闸内持有?.has(key) === true) return 任务()
    return 带锁运行(
      `${key}.lock`,
      () => {
        const 下一层 = new Set(文件事务已持有.getStore() ?? [])
        下一层.add(key)
        return 文件事务已持有.run(下一层, 任务)
      },
      { 等多久毫秒: opts.等多久毫秒 ?? 5_000, 说明: opts.说明 ?? `文件读改写：${key}` },
    )
  })
}
