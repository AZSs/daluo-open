/**
 * **窗口分区的回收**（`D-18` 技术债）：每开一个窗口就多一份 `persist:win-N`，跨启动累积。
 *
 * ## 为什么不能直接删目录
 *
 * `persist:` 分区的落盘位置是 Electron 的内部实现（`<userData>/Partitions/win-N/`），
 * 而我们**不该**去猜它的目录结构去 `rm` —— 猜错就是删用户的缓存。
 * 正确做法是**只用公开 API**：`session.fromPartition(名).clearStorageData()`。
 *
 * ## 什么时候回收
 *
 * **窗口关闭时**（那时没人再用它）：清 storage，然后让它成为「下次可复用」的编号。
 * 不回收"正在用的"分区（会打断那个窗口的页面）。
 *
 * ## 编号怎么复用
 *
 * 维护一个「上次用到的序号」，每次开窗口 +1；关闭的编号进**回收池**，下次优先用它 ——
 * 这样长期只开一两个窗口的用户不会攒出 `win-1..win-999`。
 */
export interface 分区登记 {
  /** 下一个新编号（单调递增）。 */
  readonly 下一个: number
  /** 已释放、可复用的编号（升序）。 */
  readonly 回收池: readonly number[]
}

export const 空登记: 分区登记 = { 下一个: 1, 回收池: [] }

/** 取一个编号：优先用回收池里最小的，否则用 `下一个`。 */
export function 借编号(登记: 分区登记): { 编号: number; 登记: 分区登记 } {
  if (登记.回收池.length > 0) {
    const [编号, ...剩] = 登记.回收池
    return { 编号: 编号!, 登记: { 下一个: 登记.下一个, 回收池: 剩 } }
  }
  return { 编号: 登记.下一个, 登记: { 下一个: 登记.下一个 + 1, 回收池: 登记.回收池 } }
}

/** 归还一个编号（进回收池，保持升序去重）。 */
export function 还编号(登记: 分区登记, 编号: number): 分区登记 {
  if (登记.回收池.includes(编号)) return 登记
  return { 下一个: 登记.下一个, 回收池: [...登记.回收池, 编号].sort((a, b) => a - b) }
}

export function 解析分区登记(raw: string | undefined): 分区登记 {
  if (raw === undefined || raw.trim() === '') return 空登记
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return 空登记
  }
  const 源 = (typeof v === 'object' && v !== null ? v : {}) as { 下一个?: unknown; 回收池?: unknown }
  const 下 = typeof 源.下一个 === 'number' && Number.isInteger(源.下一个) && 源.下一个 >= 1 ? 源.下一个 : 1
  const 池 = Array.isArray(源.回收池)
    ? [...new Set(源.回收池.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1))].sort((a, b) => a - b)
    : []
  return { 下一个: 下, 回收池: 池 }
}

export function 序列化分区登记(登记: 分区登记): string {
  return `${JSON.stringify({ 下一个: 登记.下一个, 回收池: 登记.回收池 }, null, 2)}\n`
}
