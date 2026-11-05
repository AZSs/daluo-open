import type { SessionGroupInfo, SessionRow } from './api.ts'

/** 标签弹层的一行（键=值）；空键行在保存时丢弃，见 `rowsToLabels`。 */
export interface LabelRow {
  readonly key: string
  readonly value: string
}

/** 日志里的 `labels` 字典 → 弹层里的行（保持键序；`undefined` = 没有标签 = 零行）。 */
export function labelsToRows(labels: Readonly<Record<string, string>> | undefined): readonly LabelRow[] {
  return Object.entries(labels ?? {}).map(([key, value]) => ({ key, value }))
}

/**
 * 弹层里的行 → 要写回的字典（`/sessions/labels` 是整份覆盖，`{}` = 清空）：
 * 去首尾空白、丢弃空键行（用户点「＋ 添加标签」后没填就保存，不该落一条空键）、重复键后者覆盖前者。
 */
export function rowsToLabels(rows: readonly LabelRow[]): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (key === '') continue
    labels[key] = row.value.trim()
  }
  return labels
}

/** 已归档区的一行：会话行 + 它所属的工作目录组（取消归档要知道往哪组放）。 */
export interface ArchivedRow {
  readonly group: SessionGroupInfo
  readonly row: SessionRow
}

/**
 * `GET /sessions?grouped=1&archived=1` 的返回按 `archived` 位分成两堆：
 * 主列表只留活跃会话（组头计数/最近时间跟着只剩活跃数），归档行单独进「已归档 N」。
 * 组顺序与 `active` 标记原样保留（活动工作区仍然排最前）。
 */
export function splitArchived(groups: readonly SessionGroupInfo[]): {
  readonly active: readonly SessionGroupInfo[]
  readonly archived: readonly ArchivedRow[]
} {
  const active: SessionGroupInfo[] = []
  const archived: ArchivedRow[] = []
  for (const group of groups) {
    const rows = group.sessions.filter((row) => row.archived !== true)
    active.push({ ...group, sessions: rows })
    for (const row of group.sessions) {
      if (row.archived === true) archived.push({ group, row })
    }
  }
  return { active, archived }
}

/**
 * 消息级分叉的锚点 = 这条消息自己的 `seq`（服务端只要「每个 tool-call 都有 result」的前缀，
 * 消息边界天然满足）。助手块取块内最后一条事件的 seq —— 一条回答可能由多条事件拼成。
 */
export function assistantAnchor(parts: readonly { readonly seq: number }[]): number | null {
  const last = parts.at(-1)
  return last === undefined ? null : last.seq
}

/**
 * 这条消息能不能当分叉锚点：`anchors` 为 null = 还没取到 `/sessions/anchors`（或取失败），
 * 此时**不隐藏**按钮——服务端仍会兜底校验并回原话，前端不拿「不知道」当「不行」。
 */
export function canFork(anchors: ReadonlySet<number> | null, seq: number | null): boolean {
  if (seq === null) return false
  return anchors === null ? true : anchors.has(seq)
}
