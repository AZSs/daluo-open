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
 * 边界（如实记）：锁是**进程内**的（`Map` 在模块作用域）。跨进程并发打点（两个 daluo 进程指同一
 * workspace）不在本模块射程 —— 那条路由影子仓库自己的 `index.lock` 兜（退化成 `ok:false + reason`，
 * 且由调用方**出声**，见 `workspace/mutation-checkpoint.ts`）。
 */

/** key → 该 key 上「最后一个任务的尾巴」。尾巴**永不 reject**，所以前一个失败不阻断后一个。 */
const 链 = new Map<string, Promise<unknown>>()

/**
 * 在 `key` 上串行跑 `任务`：同一个 key 的任务严格按提交顺序一个接一个，不同 key 互不阻塞。
 * 排队对调用方透明 —— 返回的就是 `任务` 自己的结果或异常。
 */
export function byKey<T>(key: string, 任务: () => Promise<T>): Promise<T> {
  const 前一个 = 链.get(key) ?? Promise.resolve()
  // 链上存的是「尾巴」（已吞掉异常），所以 `前一个` 永不 reject；第二参仍是 `任务`，
  // 只是为了让「万一有人往链里塞了会 reject 的东西」也不传染给下一位。
  const 本次 = 前一个.then(任务, 任务)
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

/** 观察内部面（判据用）：当前还在链上的 key 数。证明「队列空了会回收」真的发生。 */
export function pendingKeys(): number {
  return 链.size
}
