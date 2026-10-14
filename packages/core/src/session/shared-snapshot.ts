/**
 * **可复制状态的共享快照**（`G10-39`，spec/shared-snapshot.md）：结构共享的不变 revision + 增量。
 *
 * **要解决什么**：同一份派生结果被**反复重算**（服务端每拉一次会话列表就把每份日志全量折一遍）。
 * 上游 pi 的 `chord` 给出的形态是「一次变更 = 一个 revision，订阅者收到 snapshot + delta」；这里取它的
 * **前半**（结构共享 + 单调 revision + 增量），后半（推送订阅）**不落** —— 本仓今天没有一个真订阅者
 * （Web 的 SSE 是**每会话**的流，没有全局总线），没有消费方的推送面就是空壳（spec 的边界节写明）。
 *
 * **它不是第二真相**（`spec/no-second-truth.md`）：条目的新鲜度由**源指纹**（如 `size:mtime`）决定，
 * 指纹对不上就重派生；整份快照删掉重建与逐轮重算**等价**（C1 可丢弃）。所以它只能挂在**派生/展示**路径上。
 *
 * **结构共享指什么**：指纹没变的条目，`刷新` **按引用复用**上一轮的对象（`toBe` 相等），
 * 且**不调派生函数**（判据直接数派生次数）。这是「不变的东西不重算」这句承诺的可判据形态。
 *
 * 派生函数收 `(源, 指纹)`：指纹里有调用方自己编码的新鲜度信息（会话列表把 `mtime` 编在里面，
 * 派生时直接解出来用）—— 这样不必在闭包里另存一份「本轮各源的状态」（并发刷新时会读串）。
 */

/** 一个待刷新的源：键 + 指纹（指纹怎么算由调用方定 —— 本模块不解释它）。 */
export interface 源条目 {
  /** 稳定键（会话列表里是日志 basename）。 */
  源: string
  /** 新鲜度指纹（会话列表里是 `size:mtimeMs:账本mtimeMs`）。同指纹 = 不需要重派生。 */
  指纹: string
}

export interface 快照刷新<T> {
  /**
   * 单调 revision：**只在真的变了时 +1**。没变就是同一个值 —— 「这份快照还是那一份」因此可判据
   * （调用方拿它做「这次要不要重建视图」的唯一依据，不必比内容）。
   */
  revision: number
  /** 新增或重派生过的条目（引用是**新的**）。 */
  changed: T[]
  /** 这一轮消失的源键。 */
  removed: string[]
  /** 当前全量，**顺序 = 本次传入的源顺序**（排序由调用方定，本模块不排序）。 */
  全量: T[]
  /** 本轮真跑了派生的条数（判据看它：全都没变 ⇒ 0）。 */
  重派生数: number
}

export class 共享快照<T> {
  private readonly 派生: (源: string, 指纹: string) => Promise<T | undefined>
  private 条目s = new Map<string, { 指纹: string; 值: T }>()
  private 当前revision = 0

  constructor(派生: (源: string, 指纹: string) => Promise<T | undefined>) {
    this.派生 = 派生
  }

  get revision(): number {
    return this.当前revision
  }

  /**
   * 刷新到这个源列表：只重派生**指纹变了**的源；未变的**按引用复用**。
   * 派生返回 `undefined`（读不了 / 不算一条）⇒ 该源不进全量，原先有的话算 `removed`。
   */
  async 刷新(源s: readonly 源条目[]): Promise<快照刷新<T>> {
    const 新 = new Map<string, { 指纹: string; 值: T }>()
    const changed: T[] = []
    const 全量: T[] = []
    let 重派生数 = 0
    for (const { 源, 指纹 } of 源s) {
      const 旧 = this.条目s.get(源)
      if (旧 !== undefined && 旧.指纹 === 指纹) {
        新.set(源, 旧) // 结构共享：同一个对象引用，派生一次都不跑
        全量.push(旧.值)
        continue
      }
      重派生数 += 1
      const 值 = await this.派生(源, 指纹)
      if (值 === undefined) continue
      新.set(源, { 指纹, 值 })
      changed.push(值)
      全量.push(值)
    }
    const removed: string[] = []
    for (const 源 of this.条目s.keys()) if (!新.has(源)) removed.push(源)
    this.条目s = 新
    if (changed.length > 0 || removed.length > 0) this.当前revision += 1
    return { revision: this.当前revision, changed, removed, 全量, 重派生数 }
  }
}
