/**
 * 统一任务状态面（spec/tool-registry.md「统一执行态」，2026-09-13）。
 *
 * **要解决的问题**：同一种东西（异步任务执行态）在四处各有一套词表，而且互相打架——
 * `background.ts` 的「停了」叫 `stopped`、「失败」叫 `error`；`async-agent.ts` 的「停了」叫
 * `stopped`、「失败」叫 `failed`；`team/service.ts` 的成员运行态「被停」叫 `interrupted`；
 * workflow 节点另有 `skipped`。于是**每个渲染点各写一份文案映射**，语义对齐靠人记——
 * 真实后果：`member_result` 曾把 `interrupted` 落进「已完成」分支（被中断的成员被报成完成，
 * 因为它的 if 只列了 running/failed）。本模块把这件事收敛成**一处**。
 *
 * **两层分开**（关键设计）：成员的 `idle/provisioning/released` 是**编制态**（花名册维度），
 * 不是执行态，**不参与**本词汇——把两者混进一个枚举，正是原来那个「一个成员挂着两个 status」的
 * 混乱来源（`team/service.ts` 的 `MemberView.status` vs `MemberRun.status`）。
 *
 * **workflow 节点结果不在此列**（有意）：它是 DAG 节点的**结果**而非有生命周期的任务，且
 * `skipped`（未执行）≠「被停止」——硬映射会逼出一个误导标签；真要统一展示时再定第五个态或专用标签。
 * 它的三个字面量定义在**事件契约**（`WorkflowEndSchema`）里，改契约要按红线先改 spec + 测试。
 *
 * **穷尽映射由编译器保证**：每个来源的映射写成 `Record<来源状态, TaskStatus>`。来源新增一个字面量，
 * 这里就是**编译错误**（不是运行时漏判）——这正是「规则要有对应检查」的落法。
 */
import type { BackgroundTaskStatus } from './background.ts'
import type { AsyncAgentStatus } from './async-agent.ts'

/**
 * 成员运行态（team 引擎 2026-11-05 第 7 刀拆出后本地声明——不 import @daluo/team 防内核反向
 * 依赖能力包）。**结构即契约**：与 @daluo/team 的 `MemberRunStatus` 是同一份字面量联合
 * （`service.ts` 原文），两边任一方漂移 ⇒ 类型不匹配当场红（taskSources.members 的赋值点）。
 */
type MemberRunStatus = 'running' | 'completed' | 'failed' | 'interrupted'

/** 统一**执行态**（只有四个：四个来源的词表都能无损映射进来）。 */
export type TaskStatus = 'running' | 'completed' | 'failed' | 'cancelled'

/** 任务种类（渲染前缀/来源标注用）。 */
export type TaskKind = 'bash' | 'subagent' | 'member'

/** bash 后台 → 统一（`stopped` = 被主动停 → cancelled；`error` = failed）。 */
export const FROM_BACKGROUND: Record<BackgroundTaskStatus, TaskStatus> = {
  running: 'running',
  completed: 'completed',
  stopped: 'cancelled',
  error: 'failed',
}

/** 异步子代理 → 统一。 */
export const FROM_ASYNC_AGENT: Record<AsyncAgentStatus, TaskStatus> = {
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  stopped: 'cancelled',
}

/** 后台成员运行 → 统一（`interrupted` = 被 abort → cancelled；**这条曾漏判致误报「已完成」**）。 */
export const FROM_MEMBER_RUN: Record<MemberRunStatus, TaskStatus> = {
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  interrupted: 'cancelled',
}

/** 统一中文标签（**唯一文案来源**：所有渲染点走这里，别再各写一份）。 */
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已停止',
}

/** 终态判定（运行中的任务可等/可停；终态任务只能看结果）。 */
export function isTerminal(status: TaskStatus): boolean {
  return status !== 'running'
}

/** 取标签（渲染唯一入口）。 */
export function statusLabel(status: TaskStatus): string {
  return TASK_STATUS_LABEL[status]
}

/**
 * 后台成员的**结果文案**（`task_list` 的成员明细用它）。
 *
 * **为什么单独抽出来**：原来的分支只列了 running/failed，其余一律「已完成」——
 * `interrupted`（成员被 `interrupt_agent` 打断，`service.ts` 在 abort 时置）因此被报成完成。
 * 这里是纯函数，可直测「被中断 ≠ 已完成」。
 */
export function memberRunProse(name: string, run: { status: MemberRunStatus; reply?: string }): string {
  const status = FROM_MEMBER_RUN[run.status]
  if (status === 'running') return `${name} 仍在运行中（稍后再查，或用 list_agents 看状态）。`
  if (status === 'failed') return `${name} 执行失败：${run.reply ?? '(无错误信息)'}`
  if (status === 'cancelled') return `${name} 已取消/被中断（未产出结论）：${run.reply ?? '(无文本产出)'}`
  return `${name} 已完成：\n${run.reply ?? '(无文本产出)'}`
}
