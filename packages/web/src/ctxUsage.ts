/**
 * 上下文用量读数（输入卡里的 `ctx N%`）：把服务端给的**一句文本**解析成环形图要的两个数。
 *
 * 为什么解析而不是改接口：`contextLabel` 是 Composer 与两个视图之间的既有契约（`EmptyView` 传
 * `ctx 0%`、会话页传 `ctx —`），这里只把「显示」从纯文本换成环；解析失败/缺读数一律画空环，
 * 不猜一个百分比（猜的数字比没有更糟）。
 */

/** `ctx 42%` / `ctx 0%` → 42；没有数字（`ctx —`）→ null。越界钳到 [0,100]。 */
export function 解析上下文百分比(label: string): number | null {
  const 匹配 = /(-?\d+(?:\.\d+)?)\s*%/u.exec(label)
  if (匹配 === null) return null
  const 数 = Number(匹配[1])
  if (!Number.isFinite(数)) return null
  return Math.min(100, Math.max(0, 数))
}

/**
 * 环的颜色档：≥80% 提醒（amber）；≥90% 危险（red）；其余中性、无读数静音。
 *
 * 阈值从 ≥95 下调到 ≥90（模块 23 帧 10）：95% 时往往已经来不及收拾，90% 才是真该被看见的边界。
 * 与权限档同一套三色逻辑（中性 / 琥珀 / 红），两个读数并排时状态一致。
 */
export function 上下文档位(百分比: number | null): 'none' | 'normal' | 'warn' | 'danger' {
  if (百分比 === null) return 'none'
  if (百分比 >= 90) return 'danger'
  if (百分比 >= 80) return 'warn'
  return 'normal'
}


/** 上下文水位（`ThreadData.context`）：只含呈现要的两个口径。 */
export interface 上下文水位 {
  readonly tokens: number
  readonly window?: number
}

/** 水位的百分比（无 window 不猜）；越界钳到 [0,100]。 */
export function 上下文百分比(水位: 上下文水位): number | null {
  if (水位.window === undefined || 水位.window <= 0) return null
  const 比 = (水位.tokens / 水位.window) * 100
  if (!Number.isFinite(比)) return null
  return Math.min(100, Math.max(0, 比))
}

/** token 数的紧凑写法：`620000 → 620k`、`1000000 → 1M`、`26974 → 27k`。 */
export function 紧凑token(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) {
    const k = n / 1000
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/u, '') : String(Math.round(k))}k`
  }
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/u, '')}M`
}

/**
 * 帧 08 ⑥ 的绝对量：`620k / 1M`。
 * 没有 window 就是 `null`（「用了多少」离开「上限多少」没有意义，也不编一个分母）。
 */
export function 上下文绝对量(水位: 上下文水位): string | null {
  if (水位.window === undefined || 水位.window <= 0) return null
  return `${紧凑token(水位.tokens)} / ${紧凑token(水位.window)}`
}
