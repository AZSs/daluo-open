/** 原型（`.scratch/web-prototype/index.html`）里的静态样例数据；接真数据时整块替换。 */

export interface SessionItem {
  readonly id: string
  readonly title: string
  readonly meta: string
  readonly running?: boolean
}

export interface SessionGroup {
  /** 目录名（分组标题） */
  readonly dir: string
  /** 目录完整路径（悬停提示；`~` 开头） */
  readonly path: string
  /** 是否当前工作区（右侧标「当前」） */
  readonly current?: boolean
  /** 该目录下最近一次会话时间（静态样例；真实数据来自会话索引） */
  readonly recent?: string
  readonly items: readonly SessionItem[]
}

/** 侧栏按**工作目录**分组（用户 2026-11-03 口径），不再按今天/昨天/更早。 */
export const sessionGroups: readonly SessionGroup[] = [
  {
    dir: 'daluo',
    path: '~/Documents/myproject/daluo',
    current: true,
    recent: '刚刚',
    items: [
      { id: 'm1', title: '规划 Mission Control 界面', meta: '', running: true },
      { id: 'm2', title: '把主页面的布局重新拆一遍', meta: '10:12' },
      { id: 'm3', title: '评估 dsh 的右栏 dock 交互', meta: '09:40' },
      { id: 'm4', title: '事件日志 fold 的边界条件', meta: '18:22' },
    ],
  },
  {
    dir: 'sirius',
    path: '~/Documents/myproject/sirius',
    recent: '3 天前',
    items: [
      { id: 's1', title: '审阅 provider 适配层改动', meta: '16:05' },
      { id: 's2', title: '写一个 TUI 折行回归用例', meta: '14:31' },
    ],
  },
  {
    dir: 'docs',
    path: '~/Documents/myproject/docs',
    recent: '5 天前',
    items: [
      { id: 'd1', title: '整理 web 前端删除清单', meta: '11:08' },
      { id: 'd2', title: 'compaction 后的重注策略', meta: '10-30' },
    ],
  },
]

export const defaultSessionTitle = '规划 Mission Control 界面'

export interface Suggestion {
  readonly icon: string
  readonly title: string
  readonly desc: string
  readonly prompt: string
}

export const suggestions: readonly Suggestion[] = [
  {
    icon: '◇',
    title: '摸清这个仓库',
    desc: '先看 spec 和目录结构，给我一张地图',
    prompt: '先带我把这个仓库摸一遍：spec 和目录结构各有什么，给我一张地图。',
  },
  {
    icon: '✓',
    title: '把 check 跑绿',
    desc: 'typecheck + 静态闸 + vitest，红了就修',
    prompt: '把 npm run check 跑一遍，红了的修到全绿，把每一步的证据贴给我。',
  },
  {
    icon: '↳',
    title: '审阅未提交的改动',
    desc: '逐文件说风险，判断要不要拆',
    prompt: '审阅一下当前未提交的改动：逐个文件说做了什么、风险在哪、该不该拆。',
  },
  {
    icon: '▤',
    title: '改主页面原型',
    desc: '布局 / 配色 / 交互，你提我改',
    prompt: '按刚才的原型改主页面：三栏比例、目标条、输入卡，哪里不对你说。',
  },
]

export interface PlanStep {
  readonly text: string
  readonly note: string
  readonly state: 'done' | 'doing' | 'todo'
}

export const planSteps: readonly PlanStep[] = [
  { text: '收敛布局骨架与尺寸', note: 'done', state: 'done' },
  { text: '定义 dsh 中性色 token', note: 'done', state: 'done' },
  { text: '写主页面静态原型（本步）', note: '进行中', state: 'doing' },
  { text: '接入真实会话数据与事件流', note: '待开始', state: 'todo' },
]

export interface FileNode {
  readonly name: string
  readonly kind: 'dir' | 'file'
  readonly depth: number
  readonly selected?: boolean
  readonly tag?: string
}

export const fileTree: readonly FileNode[] = [
  { name: 'packages', kind: 'dir', depth: 0 },
  { name: 'server', kind: 'dir', depth: 1 },
  { name: 'web.ts', kind: 'file', depth: 2, selected: true, tag: 'M' },
  { name: 'theme.ts', kind: 'file', depth: 2 },
  { name: 'core', kind: 'dir', depth: 1 },
  { name: 'fold', kind: 'dir', depth: 2 },
  { name: 'event.ts', kind: 'file', depth: 3 },
  { name: 'spec', kind: 'dir', depth: 0 },
  { name: 'web-ui.md', kind: 'file', depth: 1, tag: '改' },
  { name: 'tech-stack.md', kind: 'file', depth: 1 },
]
