/** 插件页（模块 11）的纯文案/筛选逻辑：不碰 DOM，判据直接喂输入。 */

export type PluginCardKind = 'registry' | 'builtin' | 'user'
export type PluginCardState = 'active' | 'failed' | 'pending' | 'disabled'

export interface PluginCardLike {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly kind: PluginCardKind
  readonly state: PluginCardState
  readonly locked: boolean
}

export interface PluginCountsLike {
  readonly active: number
  readonly failed: number
  readonly pending: number
  readonly disabled: number
}

/** 分类标签（卡片角标）。 */
export function 分类标签(kind: PluginCardKind): string {
  if (kind === 'registry') return '注册表'
  if (kind === 'builtin') return '内置'
  return '用户插件'
}

/** 状态标签（**四种都如实**；`disabled` 不是「失败」）。 */
export function 状态标签(state: PluginCardState): string {
  if (state === 'active') return '已装载'
  if (state === 'failed') return '装载失败'
  if (state === 'pending') return '未就绪'
  return '已停用'
}

/** 页头计数：内置不允许停，所以「已停用」只可能是用户插件。 */
export function 计数文案(counts: PluginCountsLike | undefined): string {
  const c = counts ?? { active: 0, failed: 0, pending: 0, disabled: 0 }
  const parts = [`${String(c.active)} 个已装载`]
  if (c.disabled > 0) parts.push(`${String(c.disabled)} 个已停用`)
  if (c.pending > 0) parts.push(`${String(c.pending)} 个未就绪`)
  if (c.failed > 0) parts.push(`${String(c.failed)} 个装载失败`)
  return parts.join(' · ')
}

/** 筛选：空白 = 全要；按 id / 标题 / 说明（大小写不敏感）匹配。 */
export function 过滤插件<T extends { readonly id: string; readonly title: string; readonly description: string }>(
  cards: readonly T[],
  query: string,
): readonly T[] {
  const q = query.trim().toLowerCase()
  if (q === '') return cards
  return cards.filter((card) =>
    card.id.toLowerCase().includes(q) || card.title.toLowerCase().includes(q) || card.description.toLowerCase().includes(q))
}

/** 启停后的即时提示（**说清生效时机**：不是「重启后」）。 */
export function 启停提示(id: string, enabled: boolean): string {
  return enabled
    ? `已启用「${id}」：下一条消息起生效（正在跑的回合不拆）`
    : `已停用「${id}」：下一条消息起生效（正在跑的回合不拆）`
}

/** 空态原因：没配 vs 都被筛掉，两句话不能混（混了用户会以为插件被删了）。 */
export function 用户插件空态(query: string): string {
  return query.trim() === ''
    ? '没有配置用户插件。把插件写进 daluo.plugins.ts（或 DALUO_PLUGINS）后刷新即可，装载失败的原话会出现在上面。'
    : '没有匹配的用户插件——清掉筛选看看。'
}
