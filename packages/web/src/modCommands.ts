/**
 * 桌面 Dock 的「命令」页签（spec/mods.md AC-30 / AC-35）：把 `GET /mods` 的 commands
 * 摊平成可搜索的条目。**纯函数**——列表/筛选/展示文案都能单测，不碰 React。
 */
import type { ModsFrame } from './components/ModBand.tsx'

export interface 命令项 {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly argumentHint?: string
}

/** 摊平并按 (id, name) 排序：顺序稳定，UI 与测试都不会因 Map 顺序漂。 */
export function 列命令(命令表s: NonNullable<ModsFrame['commands']> | undefined): 命令项[] {
  const 出: 命令项[] = []
  for (const 组 of 命令表s ?? []) {
    for (const [name, meta] of Object.entries(组.commands)) {
      出.push({
        id: 组.id,
        name,
        description: meta.description,
        ...(meta.argumentHint === undefined ? {} : { argumentHint: meta.argumentHint }),
      })
    }
  }
  return 出.sort((a, b) => (a.id === b.id ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.id < b.id ? -1 : 1))
}

/** 大小写不敏感的子串筛选（空查询 = 全量）。 */
export function 筛选命令(条目s: readonly 命令项[], query: string): 命令项[] {
  const q = query.trim().toLowerCase()
  if (q === '') return [...条目s]
  return 条目s.filter((c) => `${c.id} ${c.name} ${c.description}`.toLowerCase().includes(q))
}

/** 一行展示：`id · name <hint> — description`（与 TUI `/mods` 同形状）。 */
export function 格式化命令项(c: 命令项): string {
  return `${c.id} · ${c.name}${c.argumentHint === undefined ? '' : ` ${c.argumentHint}`}${c.description === '' ? '' : ` — ${c.description}`}`
}
