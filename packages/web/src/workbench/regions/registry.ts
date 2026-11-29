/**
 * 工作台面板注册表（纯元数据）。
 *
 * 这里**只放数据**：id、标题、默认回程区域、卡片摘要。React 组件在渲染层按 id 映射，
 * 不放进注册表——否则 `model.ts` 一 import 就会把 React 拽进纯逻辑层，单测也就跑不动了。
 *
 * 为什么默认回程要在这里派生（`spec/web-workbench-regions.md` 决策 7）：上游把默认回程写成
 * 手写常量（`model.ts:22`），加一个面板要同时改枚举、注册表、默认布局三处，漏一处就悄悄丢面板。
 * 本仓只改这一处。
 */

import { 面板ids, type 面板id, type 区域id } from './types.ts'

export interface 面板摘要 {
  readonly text: string
  readonly tone?: 'normal' | 'warn' | 'error'
}

export interface 面板定义 {
  readonly id: 面板id
  readonly 标题: string
  /** 该面板被隐藏后默认回到哪个区域。 */
  readonly 默认区域: 区域id
  /** `terminal` 这类正文面板折叠后的最小高度更高（上游 model.ts:513）。 */
  readonly 最小心高: number
  /** 新建卡片时的初始高度；`null` 表示"按内容自动"（上游 model.ts:23）。 */
  readonly 缺省高度: number | null
  /** 折叠卡片上仍显示的摘要；纯函数，不依赖组件是否挂载（AC-14）。 */
  readonly 摘要?: (数据: 面板摘要输入) => 面板摘要 | null
}

/** 摘要输入：由渲染层从已有状态里取，注册表不认识业务类型。 */
export interface 面板摘要输入 {
  readonly 会话数?: number
  readonly 变更文件数?: number
  readonly 增行?: number
  readonly 删行?: number
  readonly 终端运行中?: boolean
  readonly 可回退步数?: number
}

const 默认最小心高 = 80
const 终端最小心高 = 240

export const 面板注册表: readonly 面板定义[] = [
  {
    id: 'sessions',
    标题: '会话',
    默认区域: 'left',
    最小心高: 默认最小心高,
    缺省高度: null,
    摘要: (数据) => (数据.会话数 === undefined ? null : { text: `${String(数据.会话数)} 个会话` }),
  },
  {
    id: 'files',
    标题: '文件',
    默认区域: 'left',
    最小心高: 默认最小心高,
    缺省高度: null,
    摘要: (数据) => (数据.变更文件数 === undefined ? null : { text: `${String(数据.变更文件数)} 个文件` }),
  },
  {
    id: 'term',
    标题: '终端',
    默认区域: 'bottom',
    最小心高: 终端最小心高,
    缺省高度: 终端最小心高,
    摘要: (数据) => (数据.终端运行中 === undefined ? null : { text: 数据.终端运行中 ? '运行中' : '已停止', tone: 数据.终端运行中 ? 'normal' : 'warn' }),
  },
  {
    id: 'diff',
    标题: '变更',
    默认区域: 'right',
    最小心高: 默认最小心高,
    缺省高度: null,
    摘要: (数据) =>
      数据.增行 === undefined || 数据.删行 === undefined ? null : { text: `+${String(数据.增行)} −${String(数据.删行)}` },
  },
  {
    id: 'rewind',
    标题: '回退',
    默认区域: 'right',
    最小心高: 默认最小心高,
    缺省高度: null,
    摘要: (数据) => (数据.可回退步数 === undefined || 数据.可回退步数 <= 0 ? null : { text: `${String(数据.可回退步数)} 步` }),
  },
]

const 按id = new Map<面板id, 面板定义>(面板注册表.map((定义) => [定义.id, 定义]))

export const 取面板定义 = (id: 面板id): 面板定义 | undefined => 按id.get(id)

/** 默认回程地址：注册表说了算。 */
export const 默认回程 = (id: 面板id): 区域id => 取面板定义(id)?.默认区域 ?? 'right'

/** 注册表自检：`面板ids` 与注册表必须一一对应，漏一个就是"面板凭空消失"。 */
export const 注册表完整 = (): boolean =>
  面板ids.every((id) => 按id.has(id)) && 面板注册表.every((定义) => (面板ids as readonly string[]).includes(定义.id))

/** 折叠卡片排到展开卡片之后时用的排序键（AC-14）。 */
export const 折叠排在后面 = (a: boolean, b: boolean): number => Number(a) - Number(b)
