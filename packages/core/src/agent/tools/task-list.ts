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
import { asyncAgentRegistry } from '../async-agent.ts'
import { backgroundRegistry } from '../background.ts'
import type { BackgroundTask } from '../background.ts'
/** 成员运行态（第 7 刀后本地结构声明，同 task-status.ts 的口径——见那里的注记）。 */
type MemberRunStatus = 'running' | 'completed' | 'failed' | 'interrupted'
import { renderTask } from './task.ts'
import { TASK_LIST, TASK_WAIT } from './names.ts'

/** 列表/明细的数据源（**注入**：本工具不认识任何 registry 单例，装配方给什么就查什么）。 */
export interface TaskListSources {
  /** bash 后台任务（缺省不列这一来源——最小会话也应有它）。`waitFor` = 阻塞等待（`task_wait` 用）。 */
  background?: { list(): BackgroundTask[]; waitFor?(ids: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<{ done: BackgroundTask[]; pending: BackgroundTask[] }> }
  /** 异步子代理（enableSubagent 时装配）。 */
  subagents?: { list(): AsyncAgentTask[]; waitFor?(ids: readonly string[], timeoutMs: number, signal?: AbortSignal): Promise<{ done: AsyncAgentTask[]; pending: AsyncAgentTask[] }> }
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


/** `task_wait` 的默认等待上限（毫秒；一次工具调用不该挂太久）。 */
export const TASK_WAIT_DEFAULT_MS = 60_000
/** `task_wait` 的等待上限（毫秒；再长就该让出回合而不是占着一次工具调用）。 */
export const TASK_WAIT_MAX_MS = 600_000

/**
 * **`task_wait`：等后台任务完成，或到点让出回合**（`P2` 回合让出，spec/scheduler.md 演进）。
 *
 * 缺口（研究结论）：后台任务此前只能靠模型**反复调 `task_list` 轮询**——每次轮询都是一次工具往返 +
 * 一次 LLM 请求，任务越慢烧得越多。若存的 `TaskWait` 让出回合、由后台事件唤醒；本仓按同一判据实现：
 * - 调本工具 ⇒ **进程内阻塞等**（25ms 轮询 registry，零 LLM、零工具往返）；
 * - 等到了 ⇒ 直接把终态结果带回（模型不用再查）；
 * - **到点还没完 ⇒ 让出本轮**：结果带 `daluoWait.yield=true` 与 pending 列表，`wait` step 据此让 run
 *   以 `stopReason:'waiting'` 收尾（宿主/用户可稍后继续，再调 `task_wait`/`task_list` 取结果）。
 *
 * `timeoutMs: 0` = 只看一眼（不阻塞，等价 `task_list` 的摘要形态）；`yield:false` = 超时也给普通结果、
 * 不让出回合（宿主侧批量编排时用）。registry 是**进程内运行态**（原则①豁免），不进日志。
 */
export function createTaskWaitTool(sources: TaskListSources): Tool {
  const 源s = [
    ...(sources.background !== undefined ? [{ kind: 'bash' as const, list: () => sources.background!.list(), waitFor: sources.background!.waitFor?.bind(sources.background!) }] : []),
    ...(sources.subagents !== undefined ? [{ kind: 'subagent' as const, list: () => sources.subagents!.list(), waitFor: sources.subagents!.waitFor?.bind(sources.subagents!) }] : []),
  ]
  const 摘要 = (kind: 'bash' | 'subagent', t: BackgroundTask | AsyncAgentTask): string => {
    if (kind === 'bash') {
      const b = t as BackgroundTask
      const 末行 = brief(b.output.split('\n').filter((l) => l.trim() !== '').at(-1), 120)
      return `${FROM_BACKGROUND[b.status]}${b.exitCode !== undefined ? ` exit ${b.exitCode}` : ''}${末行 !== '' ? ` · ${末行}` : ''}`
    }
    const a = t as AsyncAgentTask
    return `${FROM_ASYNC_AGENT[a.status]}${a.reply !== undefined ? ` · ${brief(a.reply, 120)}` : ''}`
  }
  return {
    name: TASK_WAIT,
    // 只读：只是等/看，不改变任何任务与工作区；可与其它只读调用并行。
    readOnly: true,
    description: `等后台任务完成（替代反复 ${TASK_LIST} 轮询）：等到了直接带回结果；到点还没完就**让出本轮**（宿主稍后继续）。`
      + `参数 task 可选（形如 bash:task-1 / subagent:agent-1；省略 = 等所有在跑的）；timeoutMs 缺省 ${TASK_WAIT_DEFAULT_MS}；`
      + 'yield=false 时超时只返回普通结果、不让出回合。',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '要等的任务（bash:<id> / subagent:<id>；省略 = 等所有在跑的任务）' },
        timeoutMs: { type: 'number', description: `最多等多久（毫秒，0–${TASK_WAIT_MAX_MS}；缺省 ${TASK_WAIT_DEFAULT_MS}）`, minimum: 0 },
        yield: { type: 'boolean', description: '超时是否让出本轮（缺省 true；false = 超时只是普通结果）' },
      },
    },
    async run(input, signal) {
      const timeoutRaw = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) ? Math.floor(input.timeoutMs) : TASK_WAIT_DEFAULT_MS
      const timeoutMs = Math.min(TASK_WAIT_MAX_MS, Math.max(0, timeoutRaw))
      const 要让出 = input.yield !== false
      // 目标解析：省略 task ⇒ 所有在跑的任务
      let 目标: { kind: 'bash' | 'subagent'; id: string }[]
      if (typeof input.task === 'string' && input.task.trim() !== '') {
        const 原始 = input.task.trim()
        const 冒号 = 原始.indexOf(':')
        const 指定类型 = 冒号 > 0 ? 原始.slice(0, 冒号) : undefined
        const id = 冒号 > 0 ? 原始.slice(冒号 + 1) : 原始
        const 候选 = 源s.filter((s) => 指定类型 === undefined || s.kind === 指定类型)
        const 找到 = 候选.find((s) => s.list().some((t) => t_id(t) === id))
        if (找到 === undefined) return { kind: 'error', message: `${TASK_WAIT}: 任务 ${原始} 不存在或已结束（${TASK_LIST} 可看当前任务）` }
        目标 = [{ kind: 找到.kind, id }]
      } else {
        目标 = 源s.flatMap((s) => s.list().filter((t) => t_status(t) === 'running').map((t) => ({ kind: s.kind, id: t_id(t) })))
        if (目标.length === 0) {
          return { kind: 'success', output: { status: 'idle', message: `没有在跑的后台任务（${TASK_LIST} 可看已结束的）` } }
        }
      }
      // 等：各来源并行等自己的 id
      const 结果s = await Promise.all(源s.map(async (s) => {
        const ids = 目标.filter((t) => t.kind === s.kind).map((t) => t.id)
        if (ids.length === 0) return { kind: s.kind, done: [], pending: [] as string[] }
        if (s.waitFor !== undefined) {
          const r = await s.waitFor(ids, timeoutMs, signal)
          return { kind: s.kind, done: r.done, pending: r.pending.map((t) => t_id(t)) }
        }
        // 来源没实现 waitFor：进程内退化为轮询（仍零 LLM/工具往返）
        const 截止 = Date.now() + timeoutMs
        for (;;) {
          const 剩 = ids.map((id) => s.list().find((t) => t_id(t) === id)).filter((t): t is BackgroundTask | AsyncAgentTask => t !== undefined)
          const 在跑 = 剩.filter((t) => t_status(t) === 'running')
          if (在跑.length === 0 || Date.now() >= 截止 || signal?.aborted === true) return { kind: s.kind, done: 剩.filter((t) => t_status(t) !== 'running'), pending: 在跑.map((t) => t_id(t)) }
          await new Promise<void>((r) => setTimeout(r, 25))
        }
      }))
      const done = 结果s.flatMap((r) => r.done.map((t) => ({ kind: r.kind, id: t_id(t), 摘要: 摘要(r.kind, t) })))
      const pending = 结果s.flatMap((r) => r.pending)
      if (pending.length === 0) {
        return { kind: 'success', output: { status: 'finished', tasks: done, message: done.map((d) => `${d.kind}:${d.id} ${d.摘要}`).join('；') } }
      }
      return {
        kind: 'success',
        output: {
          status: 'timeout',
          pending,
          ...(要让出 ? { daluoWait: { yield: true as const } } : {}),
          message: 要让出
            ? `仍 ${pending.length} 个在跑（${pending.join('、')}）——已让出本轮（waiting）。任务完成后重新发起一轮，用 ${TASK_WAIT} 或 ${TASK_LIST} 取结果。`
            : `仍 ${pending.length} 个在跑（${pending.join('、')}）——稍后再 ${TASK_WAIT} 或 ${TASK_LIST} 查。`,
        },
      }
    },
  }
}

/** 任务 id（两种来源字段名不同：bash 用 taskId、子代理用 agentId）。 */
function t_id(t: BackgroundTask | AsyncAgentTask): string {
  return 'taskId' in t ? t.taskId : t.agentId
}
function t_status(t: BackgroundTask | AsyncAgentTask): string {
  return t.status
}

/**
 * `task_list` / `task_wait` 的**缺省来源装配**（从 runner 抽出：runner 顶着源码预算 ceiling）。
 * bash 始终可用；子代理按开关加（成员源由团队分支拿到 service 后回填）。
 */
export function createTaskSources(enableSubagent: boolean, sessionId?: string): TaskListSources {
  const 全 = backgroundRegistry()
  /**
   * **按会话收窄**（`N-01` 的第二扇门）：后台 registry 是进程内共享的，服务器一个进程跑多个会话——
   * 不收窄的话，A 会话的 `task_list` 能读出 B 会话的命令与输出（而完成通知正把模型导向这个入口：
   * 「要看全量用 `task_list`」）。给了 `sessionId` 就只列**本会话**的；没给（库调用 / 旧装配）保持原样。
   */
  const background = sessionId === undefined
    ? 全
    : {
        list: (): BackgroundTask[] => 全.list().filter((t) => t.sessionId === sessionId),
        ...(全.waitFor !== undefined ? { waitFor: 全.waitFor.bind(全) } : {}),
      }
  return {
    background,
    ...(enableSubagent ? { subagents: asyncAgentRegistry() } : {}),
  }
}
