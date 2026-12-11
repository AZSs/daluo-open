/**
 * 按 key 的**进程内串行**（`spec/workspace-rewind.md` 硬约束④，`G3-13` 第四条）。
 *
 * **为什么需要它**：影子仓库的快照是「`git init`（首次）+ `git add` + `git commit`」一条序列，
 * 而这条序列**不是并发安全的** —— 同一 workspace 上两个会话同时改文件时：
 *   ① `git init` 会同时往同一个 `shadow.git` 拷模板 ⇒ `fatal: 无法拷贝 … info/exclude: File exists`；
 *   ② 就算 init 过了，两条 `git add` 也会撞 `index.lock`。
 * 实测（本笔开工前那次并发探针，6 并发）：**5 次失败、只成 1 次**，而失败**全被吞掉**
 * （调用方丢弃返回值）⇒ 用户以为能回退，其实那几次改动没进影子仓库。
 *
 * **为什么是「排队」而不是「拒绝」**：与 `session/writer-lock.ts` 的取舍不同 —— 那是**会话级长事务**
 * （等一轮结束不是一行代码该干的事），而快照是**毫秒级本地 git 操作** ⇒ 排队是最不伤人的选择
 * （拒绝 = 丢快照，正是要修的那个病）。
 *
 * **为什么 key 用影子仓库路径**：粒度要对得上争用面。`git` 的争用发生在**一个影子仓库**内部，
 * 不同 workspace 各有各的影子仓库 ⇒ 按它分键，既不丢保护，也不让两个无关项目互相等。
 *
 * **第二个使用者：会话日志的写入闸**（`session/event-log.ts`，issue #27）。分键换成**规范化文件路径**
 * （内存会话按标签）——争用面是「同一份日志文件」，而服务端每个请求各 `restore` 一个 `EventLog`
 * 实例 ⇒ 按实例分键挡不住跨实例并发。同一个异步上下文对同一个 key 再排队会**就地执行**（见 `已持有`），
 * 于是 `event-log` 可以把「读状态 → 算 seq → append」整段收进闸里而不会自己等自己。
 *
 * 边界（如实记）：锁是**进程内**的（`Map` / `AsyncLocalStorage` 都在模块作用域）。跨进程并发不在本模块
 * 射程：影子仓库那条路由自己的 `index.lock` 兜（退化成 `ok:false + reason`，且由调用方**出声**，
 * 见 `workspace/mutation-checkpoint.ts`）；会话日志那条路由 `session/writer-lock.ts` 的写者锁 + 磁盘
 * 身份校验兜（会 fail loud，不会静默串写）。
 */

import { AsyncLocalStorage } from 'node:async_hooks'

/** key → 该 key 上「最后一个任务的尾巴」。尾巴**永不 reject**，所以前一个失败不阻断后一个。 */
const 链 = new Map<string, Promise<unknown>>()

/**
 * 当前异步上下文**已经持有**的 key（重入检测）。
 *
 * 为什么需要：一个任务里再对**同一个 key** 排队，等于把自己排到自己后面——那段代码永远等不到执行
 * （死锁，且症状是「请求卡住」而不是报错）。真事：会话日志的 `append` 用本模块分键排队后，
 * 服务端要把「读状态 → 算 seq → append」整段收进闸里，`append` 就在闸内被再调一次（issue #27）。
 * 持有所在的异步上下文用 `AsyncLocalStorage` 认，不用调用方传 token（token 能被乱传，也会漏传）。
 *
 * 语义：内层**就地执行**（外层已经持有这个 key 的闸），不再进队。
 */
const 已持有 = new AsyncLocalStorage<ReadonlySet<string>>()

/**
 * 在 `key` 上串行跑 `任务`：同一个 key 的任务严格按提交顺序一个接一个，不同 key 互不阻塞。
 * 排队对调用方透明 —— 返回的就是 `任务` 自己的结果或异常。**同一个异步上下文里对同一 key 再调**
 * ⇒ 就地执行（见 `已持有`）。
 */
export function byKey<T>(key: string, 任务: () => Promise<T>): Promise<T> {
  const 持有 = 已持有.getStore()
  if (持有?.has(key) === true) return 任务()
  const 前一个 = 链.get(key) ?? Promise.resolve()
  const 上下文 = new Set(持有 ?? [])
  上下文.add(key)
  // 链上存的是「尾巴」（已吞掉异常），所以 `前一个` 永不 reject；第二参仍跑 `任务`，
  // 只是为了让「万一有人往链里塞了会 reject 的东西」也不传染给下一位。
  // 任务包在 `已持有.run` 里：任务内部（及其所有 await）才认得出「这个 key 我已经持有」。
  const 本次 = 前一个.then(
    () => 已持有.run(上下文, 任务),
    () => 已持有.run(上下文, 任务),
  )
  const 尾巴: Promise<void> = 本次.then(
    () => undefined,
    () => undefined,
  )
  链.set(key, 尾巴)
  // 队列空了就回收 key，别让 Map 随使用过的 workspace 无限长住。
  // 用 `.then(两边都清)` 而不是 `.finally()`：后者会返回一个新的 promise，若 `本次` reject
  // 那个新 promise 无人认领 ⇒ 变成 unhandledRejection（比不清理更糟）。
  const 回收 = (): void => {
    if (链.get(key) === 尾巴) 链.delete(key)
  }
  void 本次.then(回收, 回收)
  return 本次
}

/** 当前异步上下文是否已持有这个进程内 key 的闸（锁序感知用；不改变排队语义）。 */
export function holdsKey(key: string): boolean {
  return 已持有.getStore()?.has(key) === true
}

/** 观察内部面（判据用）：当前还在链上的 key 数。证明「队列空了会回收」真的发生。 */
export function pendingKeys(): number {
  return 链.size
}
