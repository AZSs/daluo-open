/**
 * `task_list`：**异步任务的唯一查询入口**（spec/tool-registry.md「统一执行态 · 归一查询」，2026-09-13）。
 *
 * **归一掉了什么**：此前查询被切成四段——`task_output`（bash 后台）/ `subagent_query`（异步子代理）/
 * `member_result`（后台成员），各自一套状态词表 + 各自一段提示词。模型要盯异步产物得记三套工具，
 * 且同一件事（「那个任务怎么样了」）在不同工具里用词还不一样。现在只剩这一个。
 *
 * **形态**（一个工具两种用法，避免再分裂出「列表工具 / 明细工具」）：
 * - 不带 `task`：列出全部异步任务，**运行中在前**，每条 `[kind:id] 状态 · 摘要`；
 * - 带 `task`（`<kind>:<id>`，id 从列表里抄）：返回该任务明细（bash = 全量输出 + exit code；
 *   子代理/成员 = 最终 reply）。
 *
 * **没归一的部分（有意）**：**「停」仍是三种**——`task_stop`（bash）/ `subagent_stop` /
 * `interrupt_agent`（成员，Lead 授权 + 不记失败）。停不只是「发个信号」：成员的 interrupt 带身份授权、
 * 且有「可再唤醒」的语义，硬归一会把授权判据和语义一起抹平。查询（本工具）无此顾虑，故先归一查询。
 */
import type { Tool } from '../tool.ts'
import { FROM_ASYNC_AGENT, FROM_BACKGROUND, FROM_MEMBER_RUN, statusLabel, TASK_STATUS_LABEL, memberRunProse } from '../task-status.ts'
import type { AsyncAgentTask } from '../async-agent.ts'
import type { BackgroundTask } from '../background.ts'
/** 成员运行态（第 7 刀后本地结构声明，同 task-status.ts 的口径——见那里的注记）。 */
type MemberRunStatus = 'running' | 'completed' | 'failed' | 'interrupted'
import { renderTask } from './task.ts'
import { TASK_LIST } from './names.ts'

/** 列表/明细的数据源（**注入**：本工具不认识任何 registry 单例，装配方给什么就查什么）。 */
export interface TaskListSources {
  /** bash 后台任务（缺省不列这一来源——最小会话也应有它）。 */
  background?: { list(): BackgroundTask[] }
  /** 异步子代理（enableSubagent 时装配）。 */
  subagents?: { list(): AsyncAgentTask[] }
  /** 后台成员（enableTeam 时装配）。 */
  members?: { listBackgroundMembers(): { name: string; status: MemberRunStatus; reply?: string }[] }
}

/** 一行摘要（截断 + 去换行）——列表只给「够判断要不要细看」的信息。 */
function brief(text: string | undefined, limit = 80): string {
  if (text === undefined) return ''
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > limit ? `${one.slice(0, limit)}…` : one
}

interface Row {
  kind: 'bash' | 'subagent' | 'member'
  id: string
  status: string // 统一态
  summary: string
  terminal: boolean
  /** 状态后缀（bash 的否定退出码标签：`exit 1｜无匹配`）——摘要行也要能看懂，不只明细（G2-20）。 */
  note: string
}

/** bash 行的状态后缀：`exit 1｜无匹配（…）`（与明细 `renderTask` 同源，只有列表少了输出正文）。 */
function taskNote(task: BackgroundTask): string {
  if (task.exitCode === undefined) return ''
  return ` exit ${task.exitCode}${task.exitLabel === undefined ? '' : `｜${task.exitLabel}`}`
}

/** 汇总三个来源（**顺序**：运行中在前，同组按 kind 再按 id —— 稳定的可读序）。 */
export function collectTaskRows(sources: TaskListSources, isTerminal: (s: string) => boolean): Row[] {
  const rows: Row[] = []
  for (const task of sources.background?.list() ?? []) {
    rows.push({ kind: 'bash', id: task.taskId, status: FROM_BACKGROUND[task.status], summary: brief(task.output.split('\n').filter((l) => l.trim() !== '').at(-1)), terminal: isTerminal(FROM_BACKGROUND[task.status]), note: taskNote(task) })
  }
  for (const task of sources.subagents?.list() ?? []) {
    rows.push({ kind: 'subagent', id: task.agentId, status: FROM_ASYNC_AGENT[task.status], summary: brief(task.reply), terminal: isTerminal(FROM_ASYNC_AGENT[task.status]), note: '' })
  }
  for (const run of sources.members?.listBackgroundMembers() ?? []) {
    rows.push({ kind: 'member', id: run.name, status: FROM_MEMBER_RUN[run.status], summary: brief(run.reply), terminal: isTerminal(FROM_MEMBER_RUN[run.status]), note: '' })
  }
  const order: Record<Row['kind'], number> = { bash: 0, subagent: 1, member: 2 }
  return rows.sort((a, b) => (a.terminal === b.terminal ? (order[a.kind] - order[b.kind] || a.id.localeCompare(b.id)) : a.terminal ? 1 : -1))
}

/** 明细渲染（按 kind 分派；未知 id → 可行动提示）。 */
function detailOf(sources: TaskListSources, kind: string, id: string): string {
  if (kind === 'bash') {
    const task = sources.background?.list().find((t) => t.taskId === id)
    return task === undefined ? `(bash 任务 ${id} 不存在或已随进程退出)` : renderTask(task)
  }
  if (kind === 'subagent') {
    const task = sources.subagents?.list().find((t) => t.agentId === id)
    if (task === undefined) return `(子代理 ${id} 不存在或已随进程退出)`
    const head = `[${id}] ${statusLabel(FROM_ASYNC_AGENT[task.status])}`
    return task.reply ? `${head}\n${task.reply}` : head
  }
  if (kind === 'member') {
    const run = sources.members?.listBackgroundMembers().find((m) => m.name === id)
    return run === undefined ? `(成员 ${id} 没有后台任务记录——可能从未用 run_in_background 派过)` : memberRunProse(id, run)
  }
  return `(未知 kind "${kind}"——可用：bash / subagent / member)`
}

export function createTaskListTool(sources: TaskListSources): Tool {
  return {
    name: TASK_LIST,
    readOnly: true, // 查询无外部副作用（与 policy 的只读契约一致；plan 模式/只读暴露面据此放行）
    description:
      '查看异步任务（唯一查询入口）：不带参数 → 列出全部（bash 后台 / 子代理 / 后台成员），运行中在前；'
      + '带 task（形如 bash:task-1 / subagent:agent-2 / member:reviewer）→ 返回该任务明细（全量输出或最终回复）。'
      + '任务仅存当前进程，重启即失效；空列表=(无异步任务)。',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '要细看的任务，形如 bash:task-1 / subagent:agent-2 / member:reviewer（缺省=列出全部）' },
      },
      required: [],
    },
    async run(input) {
      const raw = typeof input.task === 'string' ? input.task.trim() : ''
      if (raw === '') {
        const rows = collectTaskRows(sources, (s) => s !== 'running')
        if (rows.length === 0) return { kind: 'success', output: '(当前没有异步任务)' }
        const lines = rows.map((r) => `[${r.kind}:${r.id}] ${TASK_STATUS_LABEL[r.status as keyof typeof TASK_STATUS_LABEL]}${r.note}${r.summary === '' ? '' : ` · ${r.summary}`}`)
        return { kind: 'success', output: `${lines.join('\n')}\n\n（细看：${TASK_LIST} task=<kind>:<id>）` }
      }
      const sep = raw.indexOf(':')
      if (sep <= 0) {
        return { kind: 'error', message: `${TASK_LIST}: task 需形如 <kind>:<id>（bash:task-1 / subagent:agent-2 / member:reviewer），收到 "${raw}"` }
      }
      return { kind: 'success', output: detailOf(sources, raw.slice(0, sep), raw.slice(sep + 1)) }
    },
  }
}
