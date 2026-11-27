/**
 * **后台在场感**的判定层（`spec/web-desktop-shell.md` 决策 12，`D-08`）。
 *
 * **为什么单独成模块且是纯函数**：桌面端关窗后"还在不在干活"是用户的第一疑问，而 Web 版天生回答不了。
 * 但这里最容易错的三处都不是 Electron API，而是**判定**：
 * ① 空闲时也挂个 `0` 徽标（比不挂更烦）；② 窗口在前台还弹通知（弹就是噪音）；
 * ③ 每次轮询都对「已经完成的任务」通知一遍（用户会被同一件事骚扰 N 次）。
 *
 * 所以把判定抽成纯函数，判据直接喂状态；Electron 那层只负责「把结论画出来」。
 */

/** 后台任务的一行（与 `/tasks` 的形状对齐，只取判定要用的字段）。 */
export interface 任务行 {
  id: string
  状态: 'running' | 'completed' | 'stopped' | 'error'
  /** 人话标签（缺省用 id）：`npm test` / `bash: …`。 */
  标签: string
}

/** 某一刻的现场（每次轮询重算）。 */
export interface 现场 {
  /** 进行中的回合数（`/runs?status=running` 的 `running`）。 */
  在跑回合: number
  /** 等待应答的审批数（`/sessions` 的 `waiting`）。 */
  等审批: number
  /** 后台任务表（`/tasks`）。 */
  任务: readonly 任务行[]
}

const 是终态 = (s: 任务行['状态']): boolean => s !== 'running'

/**
 * **只对状态迁移通知**：旧表里还在跑（或用户还没见过它）、新表里已经结束 ⇒ 算「新完成」。
 *
 * 三条口径：
 * - 一直完成 ⇒ 不再算（否则每轮轮询都通知一遍）；
 * - **首次看到就已结束**（比如桌面端重启后 `/tasks` 里已经有一堆完成记录）⇒ 算一次，
 *   因为用户确实不知道它结束过；
 * - 从列表里**消失** ⇒ 不算（那是被清了，不是结束）。
 */
export function 新完成(旧: readonly 任务行[], 新: readonly 任务行[]): 任务行[] {
  const 旧表 = new Map(旧.map((t) => [t.id, t]))
  const 出: 任务行[] = []
  for (const t of 新) {
    if (!是终态(t.状态)) continue
    const 前 = 旧表.get(t.id)
    if (前 === undefined || 前.状态 === 'running') 出.push(t)
  }
  return 出
}

/** Dock 徽标数字：`等审批 + 未查看的完成`。**0 就是 0**（调用方据此清空徽标，不挂一个 0）。 */
export function 徽标数字(现场: 现场, 未查看: number): number {
  return Math.max(0, 现场.等审批) + Math.max(0, 未查看)
}

/**
 * 菜单栏标题。**短**（托盘宽度有限），但两个"要人管"的东西必须在：
 * 在跑的数量、等审批的数量。
 */
export function 托盘标题(现场: 现场): string {
  const 部分: string[] = []
  if (现场.在跑回合 > 0) 部分.push(`${String(现场.在跑回合)} 在跑`)
  if (现场.等审批 > 0) 部分.push(`${String(现场.等审批)} 待审批`)
  return 部分.length === 0 ? '大罗' : `大罗 · ${部分.join(' · ')}`
}

/** **窗口在前台就不弹**：用户正看着，弹通知是噪音（macOS 自己也不弹前台应用）。 */
export function 该弹通知(窗口在前台: boolean): boolean {
  return !窗口在前台
}

export interface 通知内容 {
  title: string
  body: string
}

/** 通知文案：说清**哪个任务**、**结果如何**。失败不许写成完成。 */
export function 通知文案(kind: '任务完成' | '等待审批', 行: 任务行): 通知内容 {
  if (kind === '等待审批') {
    return { title: '大罗 · 等待你的确认', body: `${行.标签} 需要你点一下` }
  }
  const 结果 = 行.状态 === 'error' ? '失败' : 行.状态 === 'stopped' ? '已停止' : '完成'
  return { title: `大罗 · 后台任务${结果}`, body: 行.标签 }
}

/**
 * **本轮轮询的结论**（`U-32` 审查 P1-2）。
 *
 * 原实现的失败形态很坏：任一端点失败 ⇒ 用 `undefined` 顶替 ⇒ 变成 `{0,0,[]}` ⇒
 * 托盘显示"空闲"、徽标清零、而且**把「失败」写进 `上一刻`** —— 于是下一轮又"发现"所有任务都完成了，
 * 弹一堆通知。**静默失败伪装成「一切空闲」**，用户看到的是"它不干活了"。
 *
 * 现在的规则：**任一端点失败 ⇒ 整轮放弃**（不更新托盘、不更新徽标、不推进 `上一刻`）。
 * 宁可显示上一条已知状态，也不显示一条编出来的状态。
 */
export type 轮询结论 =
  | { ok: true; 现场: 现场 }
  | { ok: false; 原因: string }

export function 本轮结论(input: {
  任务?: unknown
  运行?: unknown
  会话?: unknown
}): 轮询结论 {
  const 任务 = input.任务 as { tasks?: unknown } | undefined
  const 运行 = input.运行 as { running?: unknown } | undefined
  const 会话 = input.会话 as { sessions?: unknown } | undefined
  if (任务 === undefined || !Array.isArray(任务.tasks)) return { ok: false, 原因: '/tasks 取不到或形状不对' }
  if (运行 === undefined || typeof 运行.running !== 'number') return { ok: false, 原因: '/runs 取不到或形状不对' }
  if (会话 === undefined || !Array.isArray(会话.sessions)) return { ok: false, 原因: '/sessions 取不到或形状不对' }

  const 任务行们: 任务行[] = (任务.tasks as { taskId?: unknown; status?: unknown; command?: unknown }[])
    .filter((t) => typeof t.taskId === 'string')
    .map((t) => ({
      id: t.taskId as string,
      状态: (typeof t.status === 'string' ? t.status : 'running') as 任务行['状态'],
      标签: typeof t.command === 'string' && t.command !== '' ? t.command : (t.taskId as string),
    }))
  const 等审批 = (会话.sessions as { waiting?: unknown }[]).filter((s) => s.waiting === true).length
  return { ok: true, 现场: { 在跑回合: 运行.running, 等审批, 任务: 任务行们 } }
}

/** 关窗确认要问的东西：**后台任务也要真的算进去**（`U-32` 审查 P1-1，原来恒 0）。 */
export function 关窗时的在跑(现场: 现场): { 运行中回合: number; 后台任务: number } {
  return {
    运行中回合: Math.max(0, 现场.在跑回合),
    后台任务: 现场.任务.filter((t) => t.状态 === 'running').length,
  }
}
