/**
 * 工作区选择器的**回包解析 + 行形态**（纯函数：不碰 React、不碰 DOM、不发请求）。
 * 形状以服务端为准（`server.ts:2011-2133`、`project.ts:94-145`），**不做乐观猜测**：
 * 认不出的回执回 `null`，由 `data.ts` 折成「回执不认」——绝不把失败画成空列表。
 */
import { asRecord } from './api.ts'

/** `GET /workspace`（`server.ts:2011-2030`）。 */
export interface WorkspaceInfo {
  root: string
  name: string
  roots: string[]
  lastActive: string | null
  /** 当前根在不在注册表里（`server.ts:2028`：`existsSync` 之外的另一条事实）。 */
  registered: boolean
}

/** `GET /workspaces` 的一行（`server.ts:2054-2060`）。`workspaceId` 为 `'active'` 的是活动根合成项。 */
export interface WorkspaceEntry {
  workspaceId: string
  name: string
  root: string
  active: boolean
  exists: boolean
}

export interface DirEntry {
  name: string
  path: string
}

/** `GET /fs-dirs`（`project.ts:94-101` 的 `DirListing`）。 */
export interface DirListing {
  path: string
  /** **到根为止**：本层就是允许根时没有上一层（不给出「上一层的上一层」）。 */
  parent: string | null
  dirs: DirEntry[]
  truncated: boolean
}

/** `POST /workspace` 的 200 回执（`server.ts:2127-2132`）。 */
export interface SwitchReceipt {
  root: string
  name: string
  workspaceId: string
  registered: boolean
}

/** 菜单的一行 = 回包字段 + 呈现用的两枚派生量（只在解析成功后算，不猜）。 */
export interface WorkspaceMenuRow extends WorkspaceEntry {
  /** 右侧小字：`当前` / `目录不在` / 末段目录名（旧页 `page.js:1435`）。 */
  sub: string
  /** 只有真登记项、且不是当前工作区才给「移除」（旧页 `page.js:1444-1446`；服务端对当前项 409）。 */
  canUnregister: boolean
}

/** 路径末段（项目名）：`/a/b/` → `b`。旧页只按 `/` 切；反斜杠根在 Windows 上会整串显示，这里顺带兼容。 */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part !== '')
  return parts[parts.length - 1] ?? ''
}

/** `GET /workspace` 回执 → 视图数据；缺 `root`/`name` 或形状不认回 `null`。 */
export function parseWorkspace(raw: unknown): WorkspaceInfo | null {
  const record = asRecord(raw)
  if (record === null) return null
  const { root, name } = record
  if (typeof root !== 'string' || root === '') return null
  if (typeof name !== 'string') return null
  const roots = Array.isArray(record.roots)
    ? record.roots.filter((item): item is string => typeof item === 'string')
    : []
  return {
    root,
    name,
    roots,
    lastActive: typeof record.lastActive === 'string' ? record.lastActive : null,
    // 缺省 = 未登记（`registered` 只有在服务端明确说 true 时才算真；"没答"不等于"登记了"）
    registered: record.registered === true,
  }
}

/**
 * `GET /workspaces` 回执 → 行数组；**任一行坏**就整份回 `null`（不是跳过坏行继续画）。
 * 为什么整份拒绝：菜单里少画一个已登记的根，用户就少一条回去的路——半份菜单比明说「读不到」更坏。
 */
export function parseWorkspaces(raw: unknown): WorkspaceEntry[] | null {
  const record = asRecord(raw)
  if (record === null || !Array.isArray(record.workspaces)) return null
  const entries: WorkspaceEntry[] = []
  for (const item of record.workspaces) {
    const row = asRecord(item)
    if (row === null) return null
    const { workspaceId, root } = row
    if (typeof workspaceId !== 'string' || workspaceId === '') return null
    if (typeof root !== 'string' || root === '') return null
    entries.push({
      workspaceId,
      name: typeof row.name === 'string' && row.name !== '' ? row.name : root,
      root,
      // 旧页 `page.js:1434`：`active === true` 才算当前；`exists === false` 才标「目录不在」。
      // 字段缺失时按「不知道」的保守语义：不算当前、但也不诬告它不在（`exists` 缺省当 true）。
      active: row.active === true,
      exists: row.exists !== false,
    })
  }
  return entries
}

/** `GET /fs-dirs` 回执 → 视图数据；形状不认回 `null`（**失败 ≠ 空目录**由调用方区分）。 */
export function parseDirListing(raw: unknown): DirListing | null {
  const record = asRecord(raw)
  if (record === null) return null
  const { path } = record
  if (typeof path !== 'string' || path === '') return null
  if (!Array.isArray(record.dirs)) return null
  const dirs: DirEntry[] = []
  for (const item of record.dirs) {
    const dir = asRecord(item)
    if (dir === null) return null
    const { name, path: dirPath } = dir
    if (typeof name !== 'string' || name === '') return null
    if (typeof dirPath !== 'string' || dirPath === '') return null
    dirs.push({ name, path: dirPath })
  }
  return {
    path,
    parent: typeof record.parent === 'string' && record.parent !== '' ? record.parent : null,
    dirs,
    truncated: record.truncated === true,
  }
}

/** `POST /workspace` 200 回执 → 视图数据；缺 `root` 回 `null`（调用方据此**不 reload**）。 */
export function parseSwitchReceipt(raw: unknown): SwitchReceipt | null {
  const record = asRecord(raw)
  if (record === null) return null
  const { root } = record
  if (typeof root !== 'string' || root === '') return null
  return {
    root,
    name: typeof record.name === 'string' ? record.name : root,
    workspaceId: typeof record.workspaceId === 'string' ? record.workspaceId : '',
    registered: record.registered === true,
  }
}

/** 回包行 → 菜单行（派生 `sub`/`canUnregister`，文案逐字对旧页 `page.js:1434-1446`）。 */
export function menuRows(entries: readonly WorkspaceEntry[]): WorkspaceMenuRow[] {
  return entries.map((entry) => ({
    ...entry,
    sub: entry.active ? '当前' : entry.exists === false ? '目录不在' : baseName(entry.root),
    // 活动根那条是合成的（id 固定 'active'），它本来就不在注册表里——给「移除」就是假 affordance。
    canUnregister: entry.workspaceId !== '' && entry.workspaceId !== 'active' && entry.active !== true,
  }))
}
