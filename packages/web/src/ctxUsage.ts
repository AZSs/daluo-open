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

/** 环的颜色档：正常用 accent；≥80% 提醒（amber）；≥95% 危险（red）；无读数用静音色。 */
export function 上下文档位(百分比: number | null): 'none' | 'normal' | 'warn' | 'danger' {
  if (百分比 === null) return 'none'
  if (百分比 >= 95) return 'danger'
  if (百分比 >= 80) return 'warn'
  return 'normal'
}
