/**
 * 命令面板的条目与筛选（纯函数，UI 之外可单测）。
 *
 * 面板是**动作入口**而不是搜索框的替代：同一个列表里既有「动作」（新会话 / 设置 / 切主题），
 * 也有「会话」（跳转）。分组顺序固定：动作在前（全局命令），会话按最近顺序在后。
 */
export type 面板分组 = '动作' | '会话'

export interface 面板条目 {
  readonly id: string
  readonly group: 面板分组
  readonly label: string
  /** 右侧灰字：快捷键 / 分组名 / 相对时间。 */
  readonly hint?: string
  /** 额外匹配词（标题以外的别名、拼音缩写之类），不展示。 */
  readonly keywords?: string
  readonly run: () => void
}

/** 过滤：不区分大小写，匹配 label / hint / keywords 任一；空查询原样返回。 */
export function 筛选条目(items: readonly 面板条目[], query: string): readonly 面板条目[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return items
  return items.filter((item) => {
    const 源 = `${item.label} ${item.hint ?? ''} ${item.keywords ?? ''}`.toLowerCase()
    return 源.includes(needle)
  })
}

/** 键盘上下移动：越界回环（列表很小时比停住更顺手）。 */
export function 移动下标(index: number, delta: number, length: number): number {
  if (length <= 0) return 0
  return ((index + delta) % length + length) % length
}
