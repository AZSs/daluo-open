/**
 * 工作台多区域停靠：位置树与不变量。
 *
 * **设计参考**：位置树算法照 `the-snowpear/omp-studio` v0.2.12 的 `apps/renderer/src/dock/model.ts`
 * 写（照设计写，未复制源码），按 `spec/web-workbench-regions.md` 一期范围裁剪：
 * 删除 floating / agent / browser / file / diagram / preset / 受管实例（`@n`）分支。
 *
 * 搬过来**原样保留**的关键语义（改一处就会错，不要"简化"）：
 * 1. `落点.index` 是**移除前**列表里的空隙；`索引 = 空隙 − 移除前空隙前的自身元素数`（AC-4）；
 * 2. `hide` 写回程地址时，同区域同组里"已隐藏且槽位 ≤ 当前"的项各让一格（AC-6 前半）；
 * 3. `open` 恢复时按同区域同组"更早隐藏项"的数量回退（AC-6 后半）——两者互逆，反序重开仍还原原顺序；
 * 4. 组上限 2：split 只在原有一组时发生；已有两组时外缘落点选现有组，绝不建第三组（AC-5）；
 * 5. `settle` 只收敛**载入**时空的区域；本次会话显式打开的空区域保持打开（AC-8）；
 * 6. no-op 返回同一引用（数据契约 7）。
 */

import { 默认回程, 取面板定义, 折叠排在后面 } from './registry.ts'
import {
  每区域最多组数,
  是面板id,
  比例范围,
  尺寸范围,
  面板ids,
  type 布局,
  type 布局动作,
  type 标签组,
  type 位置,
  type 落点,
  type 面板id,
  type 卡片偏好,
} from './types.ts'

const 夹取 = (值: number, 最小: number, 最大: number): number => Math.min(最大, Math.max(最小, 值))
const 数 = (值: unknown, 缺省: number): number => (typeof 值 === 'number' && Number.isFinite(值) ? 值 : 缺省)
const 记录 = (值: unknown): Record<string, unknown> =>
  值 !== null && typeof 值 === 'object' && !Array.isArray(值) ? (值 as Record<string, unknown>) : {}
const 布尔 = (值: unknown, 缺省: boolean): boolean => (typeof 值 === 'boolean' ? 值 : 缺省)
const 相同 = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const 是区域 = (值: unknown): 值 is 'left' | 'rail' | 'right' | 'bottom' =>
  值 === 'left' || 值 === 'rail' || 值 === 'right' || 值 === 'bottom'

/** 尺寸单点规则（AC-10）。 */
export const 夹取尺寸 = (区域: 'left' | 'rail' | 'right' | 'bottom', 值: unknown): number => {
  const 范围 = 尺寸范围[区域]
  const 原始 = 数(值, 范围.缺省)
  return 区域 === 'left' || 区域 === 'rail' ? 夹取(原始, 范围.min, 范围.max) : Math.max(范围.min, 原始)
}

/** 比例单点规则（AC-10）。 */
export const 夹取比例 = (值: unknown): number => 夹取(数(值, 比例范围.缺省), 比例范围.min, 比例范围.max)

/** 缺省布局：左栏文件、底部终端（隐藏）、右栏空（隐藏），其余面板按注册表给回程（AC-1）。 */
export function 缺省布局(): 布局 {
  const 布局: 布局 = {
    version: 1,
    left: { visible: true, width: 尺寸范围.left.缺省, ratio: 0.46, panels: ['sessions', 'files'] },
    // rail 默认隐藏：它没有默认卡片，展开只会白占一列（2026-11-29 截图实测）。用户放入工具后就按 lastMode 展开。
    rail: { mode: 'hidden', lastMode: 'expanded', width: 尺寸范围.rail.缺省, panels: [] },
    right: { visible: false, size: 尺寸范围.right.缺省, ratio: 比例范围.缺省, groups: [] },
    bottom: {
      visible: false,
      expanded: false,
      size: 尺寸范围.bottom.缺省,
      ratio: 比例范围.缺省,
      groups: [{ id: 'bottom-main', panels: ['term'], active: 'term' }],
    },
    hidden: {},
    cards: {} as Record<面板id, 卡片偏好>,
  }
  for (const id of 面板ids) {
    布局.cards[id] = { collapsed: false, height: 取面板定义(id)?.缺省高度 ?? null }
  }
  // 默认回程由注册表派生（决策 7）：不在 live 树上的面板都要有地址。
  for (const id of 面板ids) if (!定位面板(布局, id)) 布局.hidden[id] = { region: 默认回程(id) }
  return 布局
}

/** hidden 里的面板没有 live 位置，它们的归处在 `hidden`（回程地址表）。 */
export function 定位面板(布局: 布局, id: 面板id): 位置 | undefined {
  for (const 区域 of ['left', 'rail'] as const) {
    const 索引 = 布局[区域].panels.indexOf(id)
    if (索引 >= 0) return { region: 区域, index: 索引 }
  }
  for (const 区域 of ['right', 'bottom'] as const) {
    for (const 组 of 布局[区域].groups) {
      const 索引 = 组.panels.indexOf(id)
      if (索引 >= 0) return { region: 区域, groupId: 组.id, index: 索引 }
    }
  }
  return undefined
}

function 复制(布局: 布局): 布局 {
  return {
    ...布局,
    left: { ...布局.left, panels: [...布局.left.panels] },
    rail: { ...布局.rail, panels: [...布局.rail.panels] },
    right: { ...布局.right, groups: 布局.right.groups.map((组) => ({ ...组, panels: [...组.panels] })) },
    bottom: { ...布局.bottom, groups: 布局.bottom.groups.map((组) => ({ ...组, panels: [...组.panels] })) },
    hidden: Object.fromEntries(Object.entries(布局.hidden).map(([id, 地址]) => [id, { ...地址! }])),
    cards: Object.fromEntries(Object.entries(布局.cards).map(([id, 卡]) => [id, { ...卡 }])) as Record<面板id, 卡片偏好>,
  }
}

const 所有组 = (布局: 布局): 标签组[] => [...布局.right.groups, ...布局.bottom.groups]

/** 原地移除（会写 alloc 到 `布局`），并同步清掉它们的回程地址。 */
function 移除(布局: 布局, 面板: 面板id[]): void {
  const 选中 = new Set(面板)
  布局.left.panels = 布局.left.panels.filter((id) => !选中.has(id))
  布局.rail.panels = 布局.rail.panels.filter((id) => !选中.has(id))
  for (const 组 of 所有组(布局)) {
    const 原激活索引 = 组.panels.indexOf(组.active)
    组.panels = 组.panels.filter((id) => !选中.has(id))
    if (!组.panels.includes(组.active) && 组.panels.length) {
      组.active = 组.panels[Math.min(原激活索引, 组.panels.length - 1)]!
    }
  }
  for (const id of 面板) delete 布局.hidden[id]
}

/** 丢空组；不足两组时比例回 0.5（数据契约 4）。 */
function 清理(布局: 布局): void {
  for (const 区域 of ['right', 'bottom'] as const) {
    布局[区域].groups = 布局[区域].groups.filter((组) => 组.panels.length > 0)
    if (布局[区域].groups.length < 每区域最多组数) 布局[区域].ratio = 比例范围.缺省
  }
}

/** 关闭：位置与卡片偏好一起删（与"隐藏"不是一回事）。 */
export function 移除面板(布局: 布局, 面板: 面板id[]): 布局 {
  if (!面板.length) return 布局
  const 下一 = 复制(布局)
  移除(下一, 面板)
  for (const id of 面板) delete 下一.cards[id]
  清理(下一)
  return 下一
}

const 区域空 = (布局: 布局, 区域: 'right' | 'bottom'): boolean => 布局[区域].groups.length === 0

const 有序面板 = (布局: 布局): 面板id[] => [
  ...布局.left.panels,
  ...布局.rail.panels,
  ...所有组(布局).flatMap((组) => 组.panels),
]

function 唯一组id(布局: 布局, 基础: string): string {
  const 已用 = new Set(所有组(布局).map((组) => 组.id))
  let id = 基础
  let 序号 = 2
  while (已用.has(id)) id = `${基础}-${String(序号++)}`
  return id
}

/**
 * 空区域收敛：载入时一律收起；`前一版` 里本来就空的（本次会话显式打开）保持打开（AC-8）。
 */
export function 收敛(布局: 布局, 前一版?: 布局): void {
  for (const 区域 of ['right', 'bottom'] as const) {
    if (!区域空(布局, 区域)) continue
    if (前一版 && 区域空(前一版, 区域)) continue
    布局[区域].visible = false
  }
}

function 显形(布局: 布局, 地址: 位置, 面板: 面板id): void {
  if (地址.region === 'left') 布局.left.visible = true
  else if (地址.region === 'rail') {
    if (布局.rail.mode === 'hidden') 布局.rail.mode = 布局.rail.lastMode
  } else {
    布局[地址.region].visible = true
    if (地址.region === 'bottom') 布局.bottom.expanded = true
    const 组 = 布局[地址.region].groups.find((项) => 项.id === 地址.groupId)
    if (组) 组.active = 面板
  }
}

/** `落点.index` 是移除前的空隙；返回实际落进列表的面板。 */
function 移动(布局: 布局, 请求: 面板id[], 落点: 落点): 面板id[] {
  // 与上游一致：`hidden` 里的面板也在可移动集合里（否则"从隐藏状态直接拖走"会静默失败）。
  const 有序 = [...有序面板(布局), ...(Object.keys(布局.hidden) as 面板id[])]
  // 去重：入参若同时出现在 live 与 hidden（本该被规范化消除），也不能把同一面板插两次。
  const 面板 = [...new Set(有序.filter((id) => 请求.includes(id)))]
  if (!面板.length) return []
  const 源组 = 所有组(布局).find((组) => 面板.every((id) => 组.panels.includes(id)))
  const 激活 = 源组 && 面板.includes(源组.active) ? 源组.active : 面板[0]!
  const 整组id = 源组 && 源组.panels.length === 面板.length ? 源组.id : undefined
  const 旧组 = 落点.region === 'right' || 落点.region === 'bottom' ? 布局[落点.region].groups : []
  let 目标组 = 旧组.find((组) => 组.id === 落点.groupId) ?? 旧组[0]
  // 已有两组时，外缘落点选现有组，绝不建第三组（AC-5）。
  if (落点.split && 旧组.length === 每区域最多组数) {
    目标组 = 落点.split === 'before' ? 旧组[0] : 旧组[1]
  }
  const 分屏 = Boolean(落点.split) && 旧组.length === 1
  const 原列表 =
    落点.region === 'left' || 落点.region === 'rail' ? 布局[落点.region].panels : (目标组?.panels ?? [])
  // NaN / 非有限值一律当"末尾"：`splice(NaN, …)` 会静默插到 0，这是上游没踩到的坑。
  const 空隙 =
    落点.index === undefined
      ? 原列表.length
      : 夹取(Math.floor(数(落点.index, 原列表.length)), 0, 原列表.length)
  // AC-4：先按移除前坐标算，再减去被移除的前置元素数量。
  const 索引 = 空隙 - 原列表.slice(0, 空隙).filter((id) => 面板.includes(id)).length
  移除(布局, 面板)
  if (落点.region === 'left' || 落点.region === 'rail') {
    布局[落点.region].panels.splice(索引, 0, ...面板)
    显形(布局, { region: 落点.region }, 激活)
  } else {
    const 区域 = 布局[落点.region]
    if (分屏 || !目标组) {
      const 参照 = 目标组
      清理(布局)
      目标组 = {
        id: 唯一组id(布局, 整组id ?? 落点.groupId ?? `${落点.region}-group`),
        panels: [],
        active: 激活,
      }
      const 参照索引 = 参照 ? 区域.groups.indexOf(参照) : -1
      区域.groups.splice(参照索引 < 0 ? 区域.groups.length : 参照索引 + (落点.split === 'after' ? 1 : 0), 0, 目标组)
      区域.ratio = 比例范围.缺省
    }
    目标组.panels.splice(分屏 ? 0 : 索引, 0, ...面板)
    显形(布局, { region: 落点.region, groupId: 目标组.id }, 激活)
  }
  清理(布局)
  return 面板
}

export function 布局动作(布局: 布局, 动作: 布局动作, 锁定 = false): 布局 {
  if (锁定 && (动作.type === 'move' || 动作.type === 'resize' || 动作.type === 'left-card-shares')) return 布局
  // apply 是外部整树替换的入口：必须过规范化，否则缺 cards / 超两组 / 越界尺寸都能绕过数据契约。
  if (动作.type === 'apply') {
    const 规范 = 规范化(动作.layout)
    return 相同(布局, 规范) ? 布局 : 规范
  }
  const 下一 = 复制(布局)
  switch (动作.type) {
    case 'move': {
      if (!移动(下一, 动作.panels, 动作.target).length) return 布局
      break
    }
    case 'open': {
      let 地址 = 定位面板(下一, 动作.panel)
      if (!地址) {
        const 旧 = 下一.hidden[动作.panel]
        if (!旧) return 布局
        // 被隐藏的组可以按任意顺序重开：更早隐藏的标签仍占着保存时的槽位，但不在当前列表里。
        const 更早隐藏 = Object.entries(下一.hidden).filter(
          ([id, 项]) =>
            id !== 动作.panel &&
            项!.region === 旧.region &&
            项!.groupId === 旧.groupId &&
            项!.index !== undefined &&
            旧.index !== undefined &&
            项!.index < 旧.index,
        ).length
        const 恢复: 落点 = {
          ...旧,
          ...(旧.index === undefined ? {} : { index: Math.max(0, 旧.index - 更早隐藏) }),
        }
        移动(下一, [动作.panel], 恢复)
        地址 = 定位面板(下一, 动作.panel)
      }
      if (地址) 显形(下一, 地址, 动作.panel)
      下一.cards[动作.panel] ??= { collapsed: false, height: 取面板定义(动作.panel)?.缺省高度 ?? null }
      下一.cards[动作.panel].collapsed = false
      break
    }
    case 'reveal': {
      const 地址 = 定位面板(下一, 动作.panel)
      if (!地址) break
      显形(下一, 地址, 动作.panel)
      下一.cards[动作.panel] ??= { collapsed: false, height: 取面板定义(动作.panel)?.缺省高度 ?? null }
      下一.cards[动作.panel].collapsed = false
      break
    }
    case 'hide': {
      const 存档 = 动作.panels.map((面板) => {
        const 地址 = 定位面板(下一, 面板)
        if (地址?.index !== undefined && (地址.region === 'left' || 地址.region === 'rail' || 地址.groupId)) {
          // AC-6 前半：同区域同组里已隐藏且槽位不晚于当前的项，各让一格。
          const 已隐藏槽位 = Object.values(下一.hidden)
            .filter((旧) => 旧!.region === 地址.region && 旧!.groupId === 地址.groupId && 旧!.index !== undefined)
            .map((旧) => 旧!.index!)
            .sort((a, b) => a - b)
          for (const 槽 of 已隐藏槽位) if (槽 <= 地址.index) 地址.index++
        }
        return [面板, 地址] as const
      })
      移除(
        下一,
        存档.filter(([, 地址]) => 地址).map(([面板]) => 面板),
      )
      for (const [面板, 地址] of 存档) if (地址) 下一.hidden[面板] = 地址
      清理(下一)
      break
    }
    case 'activate': {
      const 组 = 所有组(下一).find((项) => 项.id === 动作.groupId)
      if (组?.panels.includes(动作.panel)) 组.active = 动作.panel
      break
    }
    case 'region':
      if (动作.region === 'rail') 下一.rail.mode = 动作.visible ? 下一.rail.lastMode : 'hidden'
      else 下一[动作.region].visible = 动作.visible
      break
    case 'railMode':
      下一.rail.mode = 动作.mode
      if (动作.mode !== 'hidden') 下一.rail.lastMode = 动作.mode
      break
    case 'bottomExpanded':
      下一.bottom.expanded = 动作.expanded
      if (动作.expanded) 下一.bottom.visible = true
      break
    case 'card': {
      const 卡 = (下一.cards[动作.panel] ??= {
        collapsed: false,
        height: 取面板定义(动作.panel)?.缺省高度 ?? null,
      })
      if (动作.collapsed !== undefined) 卡.collapsed = 动作.collapsed
      if (!锁定 && 动作.height !== undefined) {
        const 下限 = 取面板定义(动作.panel)?.最小心高 ?? 80
        卡.height = 动作.height === null ? null : Math.max(下限, 动作.height)
        if (动作.height === null) delete 卡.leftShare
      }
      break
    }
    case 'left-card-shares':
      for (const id of 下一.left.panels) {
        const 份额 = 动作.shares[id]
        if (份额 === null) delete 下一.cards[id]!.leftShare
        else if (份额 !== undefined) 下一.cards[id]!.leftShare = 份额
      }
      break
    case 'resize': {
      const 区域 = 下一[动作.region]
      if (动作.ratio !== undefined && 'ratio' in 区域) 区域.ratio = 夹取比例(动作.ratio)
      if (动作.size !== undefined) {
        if (动作.region === 'left') 下一.left.width = 夹取尺寸('left', 动作.size)
        else if (动作.region === 'rail') 下一.rail.width = 夹取尺寸('rail', 动作.size)
        else if (动作.region === 'right') 下一.right.size = 夹取尺寸('right', 动作.size)
        else 下一.bottom.size = 夹取尺寸('bottom', 动作.size)
      }
      break
    }
  }
  // 折叠卡排到展开卡之后（AC-14）；排序放在最后，因为 move 过程中列表会短暂变形。
  下一.left.panels.sort((a, b) => 折叠排在后面(下一.cards[a]!.collapsed, 下一.cards[b]!.collapsed))
  收敛(下一, 布局)
  return 相同(布局, 下一) ? 布局 : 下一
}

/**
 * 唯一的反序列化边界：版本门（AC-9）、字段兜底与夹紧（AC-10）、未知与重复 id（AC-11）、
 * 组上限 2、卡片偏好补全、回程地址补全。
 */
export function 规范化(值: unknown): 布局 {
  const 原 = 记录(值)
  if (原.version !== 1) return 缺省布局()
  const 布局 = 缺省布局()
  const 缺省 = 缺省布局()
  const 见过 = new Set<面板id>()
  const 已用组id = new Set<string>()
  const 面板列 = (值: unknown): 面板id[] =>
    Array.isArray(值)
      ? 值.filter((id): id is 面板id => {
          if (!是面板id(id) || 见过.has(id)) return false
          见过.add(id)
          return true
        })
      : []
  const 读组id = (值: unknown, 兜底: string): string => {
    const 基础 = typeof 值 === 'string' && 值 ? 值 : 兜底
    let id = 基础
    let 序号 = 2
    while (已用组id.has(id)) id = `${基础}-${String(序号++)}`
    已用组id.add(id)
    return id
  }
  const 组列 = (值: unknown, 前缀: string): 标签组[] => {
    if (!Array.isArray(值)) return []
    const 结果: 标签组[] = []
    for (const 项 of 值) {
      const 组 = 记录(项)
      const 成员 = 面板列(组.panels)
      if (!成员.length) continue
      // 组上限 2：第 3 组起并入第 2 组（AC-11 的装配侧）。
      if (结果.length === 每区域最多组数) 结果[1]!.panels.push(...成员)
      else
        结果.push({
          id: 读组id(组.id, `${前缀}-${String(结果.length + 1)}`),
          panels: 成员,
          active: 是面板id(组.active) && 成员.includes(组.active) ? 组.active : 成员[0]!,
        })
    }
    return 结果
  }

  const 左 = 记录(原.left)
  const 导轨 = 记录(原.rail)
  const 右 = 记录(原.right)
  const 底 = 记录(原.bottom)
  布局.left = {
    visible: 布尔(左.visible, true),
    width: 夹取尺寸('left', 左.width),
    ratio: 夹取比例(左.ratio),
    panels: 面板列(左.panels),
  }
  const 模式 = 导轨.mode === 'expanded' || 导轨.mode === 'compact' ? 导轨.mode : 'hidden'
  布局.rail = {
    mode: 模式,
    lastMode: 模式 !== 'hidden' ? 模式 : 导轨.lastMode === 'compact' ? 'compact' : 'expanded',
    width: 夹取尺寸('rail', 导轨.width),
    panels: 面板列(导轨.panels),
  }
  布局.right = {
    visible: 布尔(右.visible, false),
    size: 夹取尺寸('right', 右.size),
    ratio: 夹取比例(右.ratio),
    groups: 组列(右.groups, 'right'),
  }
  布局.bottom = {
    // 与缺省布局一致（false）。上游此处兜 true，与它自己的工厂默认值矛盾，属于历史偏差，不搬。
    visible: 布尔(底.visible, false),
    expanded: 布尔(底.expanded, false),
    size: 夹取尺寸('bottom', 底.size),
    ratio: 夹取比例(底.ratio),
    groups: 组列(底.groups, 'bottom'),
  }

  const 原卡片 = 记录(原.cards)
  const 原回程 = 记录(原.hidden)
  布局.hidden = {}
  for (const id of 面板ids) {
    const 卡 = 记录(原卡片[id])
    const 下限 = 取面板定义(id)?.最小心高 ?? 80
    布局.cards[id] = {
      collapsed: 布尔(卡.collapsed, false),
      height:
        卡.height === null
          ? null
          : typeof 卡.height === 'number' && Number.isFinite(卡.height)
            ? Math.max(下限, 卡.height)
            : (缺省.cards[id]?.height ?? null),
    }
    const 份额 = 卡.leftShare
    if (typeof 份额 === 'number' && Number.isFinite(份额) && 份额 > 0) 布局.cards[id].leftShare = 份额
    if (见过.has(id)) continue
    const 旧 = 记录(原回程[id])
    const 兜底区域 = 定位面板(缺省, id)?.region ?? 默认回程(id)
    布局.hidden[id] = {
      region: 是区域(旧.region) ? 旧.region : 兜底区域,
      ...(typeof 旧.groupId === 'string' ? { groupId: 旧.groupId } : {}),
      ...(typeof 旧.index === 'number' && Number.isFinite(旧.index) ? { index: Math.max(0, Math.floor(旧.index)) } : {}),
    }
  }

  布局.left.panels.sort((a, b) => 折叠排在后面(布局.cards[a]!.collapsed, 布局.cards[b]!.collapsed))
  清理(布局)
  // 旧配置可能留着空区域开着；载入时一律收敛（AC-8 后半）。
  收敛(布局)
  return 布局
}
