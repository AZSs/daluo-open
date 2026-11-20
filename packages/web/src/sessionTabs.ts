/**
 * 会话页签（P1-73 子项「多会话标签」；2026-11-20 起做）：打开过的会话在顶栏形成一条页签，
 * 可切换、可关闭、刷新后还在。
 *
 * 纯状态操作放这里（打开/关闭/关闭后的落点/持久化），组件只画：
 * - 页签身份是**会话文件名**（与服务端 `?session=` 同一口径，不引入新 id）；
 * - 上限 12 条（超出丢最久未用的那条，避免 localStorage 无限长）；
 * - 关掉当前页签后的落点 = 相邻页签（右邻优先，没有就左邻，再没有就回新建会话）。
 */
import type { StorageLike } from './dock.ts'

export const 页签存储键 = 'daluo.web.tabs'
export const 页签上限 = 12

/** 会话文件名的形状门（与服务端 resolveSessionFile 的宽松侧一致：非空、无分隔符、.jsonl）。 */
function 合法会话名(name: unknown): name is string {
  return typeof name === 'string' && name !== '' && name.endsWith('.jsonl') && !name.includes('/') && !name.includes('\\')
}

/** 读页签：坏值/重复/非法名逐条丢掉，最多 `页签上限` 条。 */
export function 读页签(storage: StorageLike | null): string[] {
  if (storage === null) return []
  try {
    const raw: unknown = JSON.parse(storage.getItem(页签存储键) ?? '[]')
    if (!Array.isArray(raw)) return []
    const 出: string[] = []
    for (const item of raw) {
      if (!合法会话名(item) || 出.includes(item)) continue
      出.push(item)
      if (出.length >= 页签上限) break
    }
    return 出
  } catch {
    return []
  }
}

export function 存页签(storage: StorageLike | null, list: readonly string[]): void {
  if (storage === null) return
  try {
    storage.setItem(页签存储键, JSON.stringify(list))
  } catch {
    // 隐私模式：记不住不影响本次
  }
}

/** 打开会话：已在列表里就**保持原位置**（不因再次点击跳序），否则追加到末尾并裁到上限。 */
export function 加页签(list: readonly string[], name: string): string[] {
  if (!合法会话名(name)) return [...list]
  if (list.includes(name)) return [...list]
  const next = [...list, name]
  return next.length > 页签上限 ? next.slice(next.length - 页签上限) : next
}

export function 关页签(list: readonly string[], name: string): string[] {
  return list.filter((item) => item !== name)
}

/**
 * 关掉某条页签后该激活哪条：关的不是当前 → 当前不变；关的是当前 → 右邻（原位置的那条）优先，
 * 没有右邻取左邻，列表空了回 `null`（调用方回新建会话）。
 */
export function 关闭后激活(list: readonly string[], closed: string, active: string | null): string | null {
  if (active !== closed) return active
  const 位置 = list.indexOf(closed)
  const 剩余 = 关页签(list, closed)
  if (剩余.length === 0) return null
  return 剩余[Math.min(位置 < 0 ? 0 : 位置, 剩余.length - 1)] ?? null
}
