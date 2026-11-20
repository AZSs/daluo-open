/**
 * 客户端插件注册表的**纯逻辑**（`spec/plugin-client.md`）：槽位 → 有序条目 + 订阅。
 *
 * 不依赖 React/DOM（判据能脱离浏览器跑）；`slots.tsx` 只做「订阅 + 渲染」这一层。
 * 重复 key（同槽位 + 同插件 + 同条目标识）抛错：静默覆盖会让「页面上这块是谁画的」失真
 * （与宿主侧 pluginUi 行的 id 纪律同口径）。
 */

/** 一条注册项（Component 的类型面保持 unknown：本模块不 import React）。 */
export interface 槽位条目 {
  slot: string
  pluginId: string
  id: string
  order: number
  Component: unknown
  /** 设置分区等「带标题」的槽位用（导航项文案）；其它槽位可省。 */
  title?: string
  /**
   * 这个分区**代表哪个宿主插件**（如 `popo-channel`）。
   * 设置面板据此去重：插件已有自己的分区页时，不再给它生成通用的「设置行」分区。
   */
  forPlugin?: string
}

/** 注册形状问题（注册期即抛）。 */
export class 槽位注册错误 extends Error {
  constructor(message: string) {
    super(message)
    this.name = '槽位注册错误'
  }
}

const 键 = (entry: Pick<槽位条目, 'slot' | 'pluginId' | 'id'>): string => `${entry.slot}\u0000${entry.pluginId}\u0000${entry.id}`

/** 槽位注册表（全局一份；插件卸载时调用返回的 disposer）。 */
export class 槽位注册表 {
  private entries: 槽位条目[] = []
  private readonly listeners = new Set<() => void>()
  private version = 0

  /** 注册一条；返回 disposer（幂等）。形状不合法 / 重复 → 抛错。 */
  register(
    pluginId: string,
    entry: { slot: string; id: string; order?: number; Component: unknown; title?: string; forPlugin?: string },
  ): () => void {
    if (typeof pluginId !== 'string' || pluginId === '') throw new 槽位注册错误('pluginId 必须是非空字符串')
    if (typeof entry.slot !== 'string' || entry.slot === '') throw new 槽位注册错误('slot 必须是非空字符串')
    if (typeof entry.id !== 'string' || entry.id === '') throw new 槽位注册错误('id 必须是非空字符串')
    if (entry.Component === undefined || entry.Component === null) throw new 槽位注册错误(`slot ${entry.slot} 的 Component 为空`)
    const order = entry.order ?? 100
    if (!Number.isFinite(order)) throw new 槽位注册错误(`order 必须是有限数字（收到 ${String(entry.order)}）`)
    const 记录: 槽位条目 = {
      slot: entry.slot,
      pluginId,
      id: entry.id,
      order,
      Component: entry.Component,
      ...(typeof entry.title === 'string' && entry.title !== '' ? { title: entry.title } : {}),
      ...(typeof entry.forPlugin === 'string' && entry.forPlugin !== '' ? { forPlugin: entry.forPlugin } : {}),
    }
    if (this.entries.some((item) => 键(item) === 键(记录))) {
      throw new 槽位注册错误(`重复注册：${entry.slot} / ${pluginId} / ${entry.id}`)
    }
    this.entries.push(记录)
    this.emit()
    let done = false
    return () => {
      if (done) return
      done = true
      const index = this.entries.indexOf(记录)
      if (index >= 0) {
        this.entries.splice(index, 1)
        this.emit()
      }
    }
  }

  /** 某个槽位的条目（先按 order 升序，同 order 按注册顺序——可预期、可复现）。 */
  componentsOf(slot: string): readonly 槽位条目[] {
    return this.entries
      .map((entry, index) => ({ entry, index }))
      .filter((item) => item.entry.slot === slot)
      .sort((a, b) => (a.entry.order - b.entry.order) || (a.index - b.index))
      .map((item) => item.entry)
  }

  /** 订阅变化（React 的 `useSyncExternalStore` 用）。返回退订。 */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 版本号（订阅快照；每次注册/注销 +1）。 */
  getVersion = (): number => this.version

  /** 清空（只给判据/热重置用——生产路径靠 disposer）。 */
  clear(): void {
    this.entries = []
    this.emit()
  }

  private emit(): void {
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }
}

/** 全局注册表（页面只有一份；客户端插件模块通过运行时拿到它）。 */
export const 全局槽位注册表 = new 槽位注册表()
