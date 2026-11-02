/**
 * 标题/文件名**本地即时筛**（旧页一个框两件事的另一半，`page.js:1250` 的注释）：
 * 会话列表按 `name + title` 本地过滤（`page.js:1547-1551`/`1610-1618` 的两处筛选公式同款），
 * 正文命中走服务端 `/search`。两路同屏：列表在上，命中区附在列表之后。
 *
 * 这里只出**判定**，不出 DOM：Sidebar 的列表与命中区终究是两块（Lead 接线时各用各的）。
 */
export interface TitleRow {
  name: string
  title?: string
}

/** 一行是否被本地筛命中（空查询全通过；大小写不敏感；只看 `name` + `title`，与旧页同款）。 */
export function titleMatches(row: TitleRow, query: string): boolean {
  const needle = query.trim()
  if (needle === '') return true
  return `${row.name} ${row.title ?? ''}`.toLowerCase().includes(needle.toLowerCase())
}

/** 本地筛一列行（顺序不变；空查询原样返回新数组）。 */
export function filterByTitle<T extends TitleRow>(rows: readonly T[], query: string): T[] {
  const needle = query.trim()
  if (needle === '') return [...rows]
  const lower = needle.toLowerCase()
  return rows.filter((row) => `${row.name} ${row.title ?? ''}`.toLowerCase().includes(lower))
}
