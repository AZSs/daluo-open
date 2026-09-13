/**
 * 团队工具集（spec/agent-team.md「工具（核心闭环 6 个）」）：TeamService 的 LLM 面。
 *
 * **分层**：工具只做「参数校验 + 调 service + 渲染结果」；授权 / DAG 环检测 / CAS
 * 全在 TeamService（单一真相）——不在这里重实现一遍，否则两处规则会分叉。
 *
 * **错误处理**：dispatch **不兜底 catch**（`return tool.run(...)` 直返），故每个工具
 * 自捕 `TeamError` 转 `{kind:'error'}`——工具错误是结果不是崩溃（Tool 接口约定），
 * 让 LLM 看到原因后自己改（如 CAS 冲突后重读 revision 重试）。
 *
 * **深度闸是结构性的**（spec 决策 7）：`canSpawnTeam(depth)` 为假时 `spawn_teammate`
 * **根本不注册**——模型看不到该工具，而非调用后被拒。
 */
import type { Tool } from '../tool.ts'
import type { TeamService } from './service.ts'
import { TeamError, TASK_QUERY_DEFAULT_LIMIT, unmetObligations, type WriteScopeWarning } from './service.ts'
import { canSpawnTeam } from './peer.ts'
import { memberRunProse } from '../task-status.ts'
import {
  DISMISS_MEMBER,
  LIST_AGENTS,
  MEMBER_RESULT,
  READ_MESSAGES,
  WAKE_MEMBER,
  SEND_MESSAGE,
  SPAWN_TEAMMATE,
  TEAM_TASK_CREATE,
  TEAM_TASK_LIST,
  TEAM_TASK_GET,
  TEAM_TASK_UPDATE,
  TASK_REPORT,
  WAIT_AGENT,
  INTERRUPT_AGENT,
} from './names.ts'

export interface TeamToolDeps {
  /** 团队服务（真相来源；工具不持状态）。 */
  service: TeamService
  /** 调用者（Lead 名或成员名）——授权判据。 */
  caller: string
  /** 组队深度（0=Root/Lead，1=peer）——决定 spawn_teammate 是否注册。 */
  depth: number
}

/** 成员视图 → 一行可读文本（**status 是派生的可用性**，不是落盘 phase）。 */
function memberLine(m: { name: string; description: string; context: string; kind: 'temp' | 'seat'; status: string; unread: number; error?: string }): string {
  const unread = m.unread > 0 ? `，${m.unread} 条未读` : ''
  const hint = m.status === 'idle' ? '（空闲，可唤醒）' : m.status === 'running' ? '（正在忙）' : ''
  // 失败原因（对齐 dsh diagnostics）：只有「失败了」不够，要能归因
  const why = m.status === 'failed' && m.error ? `，失败原因：${m.error}` : ''
  // kind 显示：Lead 据此判断「干完活的成员该不该 dismiss」——席位常驻，不该释放。
  const kind = m.kind === 'seat' ? '议会席位（常驻，勿释放）' : '临时成员（用完可 dismiss 释放）'
  const duty = m.description ? `，职责：${m.description}` : ''
  return `- ${m.name}（${m.status}${hint}，${kind}，上下文 ${m.context}${unread}${duty}${why}）`
}

/** 任务 → 一行可读文本（含 revision，LLM 拿去填 expectedRevision）。 */
function taskLine(t: { id: string; subject: string; description?: string; status: string; ownerName?: string; blockedBy: readonly string[]; writeScopes: readonly string[]; obligations?: readonly string[]; revision: number; ready?: boolean }): string {
  const owner = t.ownerName ? `，owner=${t.ownerName}` : ''
  const deps = t.blockedBy.length > 0 ? `，blockedBy=[${t.blockedBy.join(',')}]` : ''
  const scopes = t.writeScopes.length > 0 ? `，写作用域=[${t.writeScopes.join(', ')}]` : ''
  // 就绪标注只在 pending 有意义（in_progress/completed 不再「可认领」）
  const ready = t.ready === true && t.status === 'pending' ? '，就绪可认领' : ''
  const ob = (t.obligations?.length ?? 0) > 0 ? `，义务=${t.obligations!.length}` : ''
  // 列表内描述**截断**（契约上限 16k，全量渲染会灌爆 context）；要全文用 team_task_get
  const desc = t.description ? `
    ${truncate(t.description, TASK_LINE_DESC_CHARS)}` : ''
  return `- ${t.id} [${t.status}] ${t.subject}（revision=${t.revision}${owner}${deps}${scopes}${ob}${ready}）${desc}`
}

/** 回执证据的宽松归一（dispatch 已按 schema 校验，这里只挡形状不对的直调）。 */
function normalizeEvidence(v: unknown): { command: string; exitCode: number; output?: string }[] | undefined {
  if (v === undefined) return []
  if (!Array.isArray(v)) return undefined
  const out: { command: string; exitCode: number; output?: string }[] = []
  for (const item of v) {
    if (typeof item !== 'object' || item === null) return undefined
    const e = item as { command?: unknown; exitCode?: unknown; output?: unknown }
    if (typeof e.command !== 'string' || e.command.trim() === '' || typeof e.exitCode !== 'number') return undefined
    out.push({
      command: e.command.trim(),
      exitCode: e.exitCode,
      ...(typeof e.output === 'string' ? { output: e.output } : {}),
    })
  }
  return out
}

function normalizeMetrics(v: unknown): { toolUses: number; durationMs: number; tokens?: number } | undefined {
  if (v === undefined) return undefined
  if (typeof v !== 'object' || v === null) return undefined
  const m = v as { toolUses?: unknown; durationMs?: unknown; tokens?: unknown }
  if (typeof m.toolUses !== 'number' || typeof m.durationMs !== 'number') return undefined
  return { toolUses: m.toolUses, durationMs: m.durationMs, ...(typeof m.tokens === 'number' ? { tokens: m.tokens } : {}) }
}

/** 列表内描述截断长度（全文走 team_task_get）。 */
const TASK_LINE_DESC_CHARS = 120

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…（截断，全文用 team_task_get）` : text
}

const TASK_STATUSES = ['pending', 'in_progress', 'completed'] as const
type TaskStatus = (typeof TASK_STATUSES)[number]

function isTaskStatus(v: unknown): v is TaskStatus {
  return typeof v === 'string' && (TASK_STATUSES as readonly string[]).includes(v)
}

/**
 * 渲染写作用域重叠告警（决策 16，advisory 不阻塞）。
 * 空数组 → 空串（调用方拼接时无需判空）。
 */
function renderScopeWarnings(warnings: readonly WriteScopeWarning[]): string {
  if (warnings.length === 0) return ''
  const lines = warnings.map(
    (w) => `  - ${w.taskId} 的 "${w.a}" 与 ${w.otherTaskId} 的 "${w.b}" 重叠`,
  )
  return `\n⚠ 写作用域重叠（并行修改可能互相覆盖，请协调）：\n${lines.join('\n')}`
}

/** 只保留与某个任务相关的告警（建任务/改作用域后回报给调用方）。 */
function warningsFor(warnings: readonly WriteScopeWarning[], taskId: string): WriteScopeWarning[] {
  return warnings.filter((w) => w.taskId === taskId || w.otherTaskId === taskId)
}

/**
 * 跑一次工具动作，把 `TeamError` 转成错误结果。
 * 非 TeamError（真 bug）照抛——不掩盖；dispatch 层会当崩溃处理。
 */
async function guard(fn: () => Promise<unknown>): Promise<{ kind: 'success'; output: unknown } | { kind: 'error'; message: string }> {
  try {
    return { kind: 'success', output: await fn() }
  } catch (error) {
    if (error instanceof TeamError) return { kind: 'error', message: error.message }
    throw error
  }
}

/**
 * 输入长度上限（对齐 dsh `validation.ts` 的 `requiredText`）。
 *
 * **为什么必须有**：此前只判非空——超长文本会**无限写进事件日志**（那是唯一真相，
 * 一旦写入不可回收）。上限值对齐 dsh：成员名 64 / subject 200 / prompt 16384。
 */
const MAX_NAME = 64
const MAX_SUBJECT = 200
/** 任务完整细节上限（对齐 dsh `requiredText(description, 16384)`）。 */
const MAX_DESCRIPTION = 16_384
/** 成员职责简述上限（对齐 dsh `requiredText(description, 200)`，roster.ts:258）。 */
const MAX_MEMBER_DESCRIPTION = 200
const MAX_PROMPT = 16_384
/** 单条消息字节上限（对齐 dsh `maxMessageBytes`）。 */
const MAX_MESSAGE = 65_536
/** `wait_agent` 等待缺省 / 上限（毫秒）——对齐 bash 的 120s 缺省 / 600s 上限惯例。 */
const WAIT_DEFAULT_MS = 120_000
const WAIT_MAX_MS = 600_000

/** 取必填字符串参数（dispatch 已按 schema 校验类型，这里补非空语义）。 */
function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key]
  return typeof v === 'string' && v.trim().length > 0 ? v : undefined
}

/**
 * 取必填字符串 + **长度上限校验**（对齐 dsh `requiredText`：trim → 非空 → 超长拒）。
 * 返回 undefined 表示不合格；调用方据此回 error 结果。
 */
function boundedStr(input: Record<string, unknown>, key: string, max: number): string | undefined {
  const v = input[key]
  if (typeof v !== 'string') return undefined
  const text = v.trim()
  if (text.length === 0) return undefined
  if (text.length > max) return undefined
  return text
}

/** 取字符串数组参数（缺省空数组）。 */
function strArray(input: Record<string, unknown>, key: string): string[] {
  const v = input[key]
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === 'string')
}

/** 任务动作（对齐 dsh `types.ts:180-189` 的 8 个）。 */
const TEAM_TASK_ACTIONS = ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'] as const
type TeamTaskAction = (typeof TEAM_TASK_ACTIONS)[number]

function isTeamTaskAction(v: unknown): v is TeamTaskAction {
  return typeof v === 'string' && (TEAM_TASK_ACTIONS as readonly string[]).includes(v)
}

/**
 * 造团队工具集。`spawn_teammate` 仅在 `canSpawnTeam(depth)` 为真时**在返回数组里**——
 * 深度超限时模型完全看不到它。
 */
export function createTeamTools(deps: TeamToolDeps): Tool[] {
  const { service, caller, depth } = deps

  const spawnTeammate: Tool = {
    name: SPAWN_TEAMMATE,
    readOnly: false,
    capability: 'team',
    description:
      '创建一个命名成员（对等协作，非从属子代理）。成员有独立会话与自己的上下文，可与其他成员互发消息、共同认领共享任务板。**仅 Team Lead 可创建**，且成员不能再创建成员（花名册扁平）。名字唯一且不可重用（失败也永久占名）。可传 model 让该成员跑在不同模型上。默认阻塞到成员返回；run_in_background=true 则后台跑（立即返回，用 member_result 查结果）。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '成员名（唯一；不可重用）' },
        description: { type: 'string', description: '职责简述（≤200 字符）——这个名字负责什么，与 prompt 的「具体初始任务」区分' },
        prompt: { type: 'string', description: '该成员的初始任务/角色指令' },
        context: { type: 'string', enum: ['fresh', 'fork'], description: '成员会话的上下文来源：fresh=全新上下文（缺省）；fork=继承已完成轮次（当前未实现，等价 fresh）。注意不是模型供应商——模型用 model 字段' },
        model: { type: 'string', description: '该成员跑的模型（缺省=会话模型）。给审查/约束类成员换一个模型，避免与提案方共享同一盲区——同模型自审等于没审。' },
        run_in_background: { type: 'boolean', description: '后台执行：立即返回不阻塞，成员在后台跑；用 member_result 查结果。适合「派活后我还要继续干别的」。' },
      },
      required: ['name', 'description', 'prompt'],
    },
    async run(input) {
      const name = boundedStr(input, 'name', MAX_NAME)
      const prompt = boundedStr(input, 'prompt', MAX_PROMPT)
      const description = boundedStr(input, 'description', MAX_MEMBER_DESCRIPTION)
      if (!name) {
        return { kind: 'error', message: `spawn_teammate: name 缺失、空白或超长（须 ≤${MAX_NAME} 字符）` }
      }
      if (!description) {
        return { kind: 'error', message: `spawn_teammate: description 缺失、空白或超长（须 ≤${MAX_MEMBER_DESCRIPTION} 字符）` }
      }
      if (!prompt) {
        return { kind: 'error', message: `spawn_teammate: prompt 缺失、空白或超长（须 ≤${MAX_PROMPT} 字符）` }
      }
      const context: 'fresh' | 'fork' = input.context === 'fork' ? 'fork' : 'fresh'
      const model = str(input, 'model')
      const background = input.run_in_background === true
      return guard(async () => {
        const outcome = await service.spawnTeammate(
          { name, description, prompt, context, ...(model ? { model } : {}), ...(background ? { background: true } : {}) },
          { caller },
        )
        if (typeof outcome !== 'string') {
          return `已创建成员 ${name}（后台运行中）——用 member_result 查它的产出。`
        }
        // 回显成员首轮回复——否则 Lead 派了活拿不到结果（真实使用暴露的闭环缺口）
        return `已创建成员 ${name}\n\n${name} 的回复：\n${outcome}`
      })
    },
  }

  const sendMessage: Tool = {
    name: SEND_MESSAGE,
    readOnly: false,
    capability: 'team',
    description:
      '给任意成员发消息（对等——成员之间也可互发，不限父子）。消息进会话日志可重放。若目标当前不在运行，消息会**滞留待其下次运行时读到**（工具会如实告知未投递）。',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: '目标成员名（任意成员，含 lead）' },
        content: { type: 'string', description: '消息内容' },
      },
      required: ['target', 'content'],
    },
    async run(input) {
      const target = boundedStr(input, 'target', MAX_NAME)
      const content = boundedStr(input, 'content', MAX_MESSAGE)
      if (!target) return { kind: 'error', message: `send_message: target 缺失、空白或超长（须 ≤${MAX_NAME} 字符）` }
      if (!content) {
        return { kind: 'error', message: `send_message: content 缺失、空白或超长（须 ≤${MAX_MESSAGE} 字符）` }
      }
      return guard(async () => {
        const r = await service.sendMessage({ caller, target, content })
        // 如实报告（审计 A3）：daluo 无 live steer，消息**只保证入队**；目标是否在跑只是观察，
        // 不是投递凭证（dsh 的 accepted 才算「目标已收到」，daluo 没有那条路）。
        return r.targetRunning
          ? `已入队给 ${target}（它正在运行，会在下一次 read_messages / 唤醒时读到）`
          : `已入队给 ${target}（它当前不在运行，消息落日志保留，待其下次运行时读到）`
      })
    },
  }

  const listAgents: Tool = {
    name: LIST_AGENTS,
    readOnly: false,
    capability: 'team',
    description: '列出花名册（成员名 + 当前状态 + 未读数）。**status 是当前可用性**：running 忙 / idle 空闲可唤醒 / failed 不可用。发消息或派活前先看一眼。',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      return guard(async () => {
        const views = service.listMemberViews()
        const base = views.length === 0
          ? `${caller}（Lead）\n(暂无其他成员)`
          : `${caller}（Lead）\n${views.map(memberLine).join('\n')}`
        // 投影期违规（fold 层校验拒绝应用的坏事件）——**不静默**：协作态可能不完整
        const failures = service.getProjectionFailures()
        if (failures.length === 0) return base
        return `${base}\n\n⚠ 协作态有 ${failures.length} 条事件被投影层拒绝（状态可能不完整）：\n${failures.map((f) => `  - ${f}`).join('\n')}`
      })
    },
  }

  const readMessages: Tool = {
    name: READ_MESSAGES,
    readOnly: false,
    capability: 'team',
    description:
      '读自己的收件箱（发给你的**未读**消息，按时间顺序）。协作中成员会给你发消息汇报进展/提问题——**定期读一次**，否则消息只写不读等于没收到。读过的不再重复返回。',
    parameters: { type: 'object', properties: {}, required: [] },
    async run() {
      return guard(async () => {
        const inbox = service.getInbox(caller)
        if (inbox.length === 0) return '(收件箱为空——暂无新消息)'
        const text = inbox.map((m) => `- 来自 ${m.senderName}：${m.content}`).join('\n')
        // 读后逐条记录**已投递**（对齐 dsh：delivered ⟺ 目标已收到）——同一批不再重复返回，
        // 也防 context 膨胀 + 重复执行同一指令（审计 A3）。
        await service.markInboxDelivered(caller)
        return text
      })
    },
  }

  const taskCreate: Tool = {
    name: TEAM_TASK_CREATE,
    readOnly: false,
    capability: 'team',
    description:
      '在共享任务板上建任务（任意成员可建）。subject 是**简短标题**、description 是**完整细节与验收标准**（两者都必填，对齐 dsh）。可带 blockedBy 声明前置任务——全部完成后该任务才可认领（DAG，不得成环、不得重复引用）。任务是**主动认领**的，不是派发的。writeScopes 声明本任务要改的文件/目录（规范化相对路径，如 src/agent/runner.ts）——多条任务作用域重叠时会告警（需至少一方在办），防两个成员并行改同一片文件互相覆盖。',
    parameters: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: '简短标题（≤200 字符）' },
        description: { type: 'string', description: '完整细节与验收标准（≤16384 字符）' },
        blockedBy: { type: 'array', items: { type: 'string' }, description: '前置任务 id（须已存在；不得重复）' },
        writeScopes: {
          type: 'array',
          items: { type: 'string' },
          description: '本任务要改的文件/目录（相对项目根，如 src/agent/runner.ts；禁绝对路径与 ..）',
        },
        obligations: {
          type: 'array',
          items: { type: 'string' },
          description: '本任务声明「完成后必须通过」的核验命令（如 npm run check）——complete 时会拿回执证据逐条核对（须跑过且 exitCode=0），核不过不让完成',
        },
      },
      required: ['subject', 'description'],
    },
    async run(input) {
      const subject = boundedStr(input, 'subject', MAX_SUBJECT)
      if (!subject) {
        return { kind: 'error', message: `team_task_create: subject 缺失、空白或超长（须 ≤${MAX_SUBJECT} 字符）` }
      }
      const description = boundedStr(input, 'description', MAX_DESCRIPTION)
      if (!description) {
        return { kind: 'error', message: `team_task_create: description 缺失、空白或超长（须 ≤${MAX_DESCRIPTION} 字符）` }
      }
      const blockedBy = strArray(input, 'blockedBy')
      const writeScopes = strArray(input, 'writeScopes')
      const obligations = strArray(input, 'obligations')
      return guard(async () => {
        const task = await service.createTask({ caller, subject, description, blockedBy, writeScopes, obligations })
        const scopeText = task.writeScopes.length > 0 ? `，写作用域=[${task.writeScopes.join(', ')}]` : ''
        return `已建任务 ${task.id}：${task.subject}（revision=${task.revision}${scopeText}）${renderScopeWarnings(warningsFor(service.writeScopeWarnings(), task.id))}`
      })
    },
  }

  const taskList: Tool = {
    name: TEAM_TASK_LIST,
    readOnly: false,
    capability: 'team',
    description:
      '列出共享任务板（状态 / 认领者 / 前置依赖 / 就绪度 / 写作用域 / revision）。可过滤：status（pending/in_progress/completed）、ownerName、ready=true（前置全完成、可认领）。任务多时用它们收窄，别拉整表（缺省每页 50，用 offset 翻页）。认领前先用 ready=true 看可认领项；变更前记下 revision 供 CAS 用。末尾列出写作用域重叠告警（并行改同一片文件的风险）。',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: '按状态过滤' },
        ownerName: { type: 'string', description: '按认领者过滤' },
        ready: { type: 'boolean', description: 'true = 只看已就绪（前置全完成）的任务' },
        limit: { type: 'number', description: `每页条数（缺省 ${TASK_QUERY_DEFAULT_LIMIT}）`, minimum: 1 },
        offset: { type: 'number', description: '跳过条数（分页；缺省 0）', minimum: 0 },
      },
      required: [],
    },
    async run(input) {
      return guard(async () => {
        const status = input.status
        const query = {
          ...(isTaskStatus(status) ? { status } : {}),
          ...(typeof input.ownerName === 'string' && input.ownerName ? { ownerName: input.ownerName } : {}),
          ...(typeof input.ready === 'boolean' ? { ready: input.ready } : {}),
          ...(typeof input.limit === 'number' && input.limit >= 1 ? { limit: Math.floor(input.limit) } : {}),
          ...(typeof input.offset === 'number' && input.offset >= 0 ? { offset: Math.floor(input.offset) } : {}),
        }
        const { tasks, total, hasMore } = service.queryTaskBoard(query)
        if (tasks.length === 0) {
          return total === 0 ? '(任务板为空或没有匹配的任务)' : `(当前过滤下无更多任务——共 ${total} 条，offset 已越界)`
        }
        const footer = hasMore ? `\n（显示 ${tasks.length}/${total} 条，还有更多——用 offset=${(query.offset ?? 0) + tasks.length} 翻页）` : ''
        return tasks.map(taskLine).join('\n') + footer + renderScopeWarnings(service.writeScopeWarnings())
      })
    },
  }

  const taskGet: Tool = {
    name: TEAM_TASK_GET,
    readOnly: false,
    capability: 'team',
    description:
      '读**单个任务的最新完整值**（含 description 全文、blockedBy、写作用域、owner、revision、就绪度）。列表（team_task_list）会截断 description 且可能分页——动手前要完整细节、或变更前要确认 revision，用它。',
    parameters: {
      type: 'object',
      properties: { taskId: { type: 'string', description: '任务 id' } },
      required: ['taskId'],
    },
    async run(input) {
      const taskId = str(input, 'taskId')
      if (!taskId) return { kind: 'error', message: 'team_task_get: 缺少 taskId' }
      return guard(async () => {
        const task = service.queryTaskBoard({ limit: Number.MAX_SAFE_INTEGER }).tasks.find((t) => t.id === taskId)
        if (!task) throw new TeamError(`team_task_get: 未知任务 "${taskId}"`, 'TEAM_UNKNOWN_TASK')
        const lines = [
          `${task.id} [${task.status}] ${task.subject}`,
          `revision=${task.revision}${task.ownerName ? `，owner=${task.ownerName}` : ''}${task.status === 'pending' && task.ready ? '，就绪可认领' : ''}`,
          `description:`,
          task.description || '(无)',
          `blockedBy: ${task.blockedBy.length > 0 ? `[${task.blockedBy.join(', ')}]` : '(无)'}`,
          `写作用域: ${task.writeScopes.length > 0 ? `[${task.writeScopes.join(', ')}]` : '(未声明)'}`,
          `义务: ${task.obligations.length > 0 ? task.obligations.map((c) => `"${c}"`).join(' / ') : '(未声明)'}`,
        ]
        // 最近回执（决策 13）：完成前必须交、完成时据此核验——「这活干成什么样」的交付面
        const result = service.latestTaskResult(task.id)
        if (result === undefined) {
          lines.push('最近回执: (无——完成前须先 task_report)')
        } else {
          lines.push(
            `最近回执: [${result.status}] by ${result.by}`,
            `  ${result.summary}`,
            ...(result.error !== undefined ? [`  error: ${result.error}`] : []),
            ...(result.evidence.length > 0
              ? [`  证据: ${result.evidence.map((e) => `${e.command} → exit ${e.exitCode}`).join(' / ')}`]
              : []),
          )
        }
        return lines.join('\n')
      })
    },
  }

  const taskReport: Tool = {
    name: TASK_REPORT,
    readOnly: false,
    capability: 'team',
    description:
      '交**执行回执**（owner 或 Lead；任务须在办）：一次执行尝试的产出报告 = 结论 summary + 证据 evidence（跑过的核验命令与 exitCode）+ 度量 metrics。status 三态：completed 干成 / failed 没干成（带 error）/ interrupted 被叫停。**完成任务前必须先交成功回执**——complete 会拿回执证据核对任务声明的 obligations（须跑过且 exitCode=0）。回执不是全文：完整过程在你自己的会话里，回执只给交付面。',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 id' },
        status: { type: 'string', enum: ['completed', 'failed', 'interrupted'], description: '本次尝试的结论' },
        summary: { type: 'string', description: '结论文本（交付面；不是全文）' },
        evidence: {
          type: 'array',
          description: '证据：跑过的核验命令与结果（与任务 obligations 逐字比对）',
          items: {
            type: 'object',
            properties: {
              command: { type: 'string' },
              exitCode: { type: 'number' },
              output: { type: 'string' },
            },
            required: ['command', 'exitCode'],
          },
        },
        metrics: {
          type: 'object',
          description: '度量（工具次数 / 耗时 ms / token）',
          properties: {
            toolUses: { type: 'number' },
            durationMs: { type: 'number' },
            tokens: { type: 'number' },
          },
          required: ['toolUses', 'durationMs'],
        },
        error: { type: 'string', description: 'status=failed 时的失败原因' },
      },
      required: ['taskId', 'status', 'summary'],
    },
    async run(input) {
      const taskId = str(input, 'taskId')
      if (!taskId) return { kind: 'error', message: 'task_report: 缺少 taskId' }
      const status = input.status
      if (status !== 'completed' && status !== 'failed' && status !== 'interrupted') {
        return { kind: 'error', message: `task_report: 非法 status '${String(status)}'（completed/failed/interrupted）` }
      }
      const summary = boundedStr(input, 'summary', MAX_DESCRIPTION)
      if (summary === undefined) {
        return { kind: 'error', message: `task_report: summary 缺失、空白或超长（须 ≤${MAX_DESCRIPTION} 字符）` }
      }
      const evidence = normalizeEvidence(input.evidence)
      if (evidence === undefined) {
        return { kind: 'error', message: 'task_report: evidence 非法（每项须含 command:string 与 exitCode:number）' }
      }
      // metrics **可选**：没传 ≠ 传错（前者合法缺省，后者才是 error）
      const metrics = input.metrics === undefined ? undefined : normalizeMetrics(input.metrics)
      if (input.metrics !== undefined && metrics === undefined) {
        return { kind: 'error', message: 'task_report: metrics 非法（须含 toolUses:number 与 durationMs:number）' }
      }
      const err = typeof input.error === 'string' && input.error.trim() !== '' ? input.error.trim() : undefined
      return guard(async () => {
        await service.reportTaskResult({
          caller,
          taskId,
          status,
          summary,
          evidence,
          ...(metrics ? { metrics } : {}),
          ...(err !== undefined ? { error: err } : {}),
        })
        const unmet = status === 'completed' ? unmetObligations(service.getTaskBoard().find((t) => t.id === taskId)?.obligations ?? [], evidence) : []
        const tail = unmet.length > 0 ? `（⚠ 仍有义务未通过：${unmet.map((c) => `"${c}"`).join('、')}——complete 会被拒）` : ''
        return `已交回执 ${taskId}：${status}${tail}`
      })
    },
  }

  const taskUpdate: Tool = {
    name: TEAM_TASK_UPDATE,
    readOnly: false,
    capability: 'team',
    description:
      '变更任务（CAS：expectedRevision 必须是当前 revision，过期即拒——拒后重读 task_list 再试）。action（对齐 dsh 8 个）：claim 认领（须 pending 且前置全完成）/ release 退回（在办任务交回池子，owner 或 Lead）/ edit 改标题或写作用域（owner 或 Lead，至少给一项）/ set_dependencies 改依赖 / complete 完成 / reopen 重开（已完成打回待办返工）/ reassign 改派（仅 Lead，给空 ownerName = 解除指派）/ delete 删除。',
    parameters: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '任务 id' },
        action: { type: 'string', enum: [...TEAM_TASK_ACTIONS], description: '变更动作' },
        expectedRevision: { type: 'number', description: '期望的当前 revision（CAS 版本）' },
        ownerName: { type: 'string', description: 'reassign 的目标成员（给空字符串 = 解除指派回 pending）' },
        blockedBy: { type: 'array', items: { type: 'string' }, description: 'set_dependencies 的新前置任务 id 列表' },
        writeScopes: {
          type: 'array',
          items: { type: 'string' },
          description: 'edit 的新写作用域（相对项目根，如 src/agent/runner.ts）',
        },
        subject: { type: 'string', description: 'edit 的新任务标题（≤200）' },
        description: { type: 'string', description: 'edit 的新完整细节（≤16384）' },
        obligations: {
          type: 'array',
          items: { type: 'string' },
          description: 'edit 的新核验义务命令列表（整体替换）',
        },
      },
      required: ['taskId', 'action', 'expectedRevision'],
    },
    async run(input) {
      const taskId = str(input, 'taskId')
      if (!taskId) return { kind: 'error', message: 'team_task_update: 缺少 taskId' }
      if (!isTeamTaskAction(input.action)) {
        return { kind: 'error', message: `team_task_update: 非法 action '${String(input.action)}'（${TEAM_TASK_ACTIONS.join('/')}）` }
      }
      if (typeof input.expectedRevision !== 'number') {
        return { kind: 'error', message: 'team_task_update: 缺少 expectedRevision（number）' }
      }
      const action = input.action
      const expectedRevision = input.expectedRevision
      const ownerName = str(input, 'ownerName')
      const blockedBy = strArray(input, 'blockedBy')
      // edit 用：subject 限长（对齐 dsh `requiredText(subject, 200)`）；writeScopes 可空数组（清空作用域）
      const subject = input.subject === undefined ? undefined : boundedStr(input, 'subject', MAX_SUBJECT)
      if (action === 'edit' && input.subject !== undefined && subject === undefined) {
        return { kind: 'error', message: `team_task_update: edit 的 subject 缺失、空白或超长（须 ≤${MAX_SUBJECT} 字符）` }
      }
      const description = input.description === undefined ? undefined : boundedStr(input, 'description', MAX_DESCRIPTION)
      if (action === 'edit' && input.description !== undefined && description === undefined) {
        return { kind: 'error', message: `team_task_update: edit 的 description 缺失、空白或超长（须 ≤${MAX_DESCRIPTION} 字符）` }
      }
      const writeScopes = input.writeScopes === undefined ? undefined : strArray(input, 'writeScopes')
      const obligations = input.obligations === undefined ? undefined : strArray(input, 'obligations')
      return guard(async () => {
        await service.updateTask({
          caller,
          taskId,
          action,
          expectedRevision,
          // reassign：ownerName 缺失/空 = 解除指派（service 的 `!input.ownerName` 分支，对齐 dsh）
          ...(ownerName ? { ownerName } : {}),
          ...(action === 'set_dependencies' ? { blockedBy } : {}),
          ...(action === 'edit' && writeScopes !== undefined ? { writeScopes } : {}),
          ...(action === 'edit' && subject !== undefined ? { subject } : {}),
          ...(action === 'edit' && description !== undefined ? { description } : {}),
          ...(action === 'edit' && obligations !== undefined ? { obligations } : {}),
        })
        const task = service.getTaskBoard().find((t) => t.id === taskId)
        const scopeText = task && task.writeScopes.length > 0 ? `，写作用域=[${task.writeScopes.join(', ')}]` : ''
        return `已 ${action} 任务 ${taskId}${scopeText}${renderScopeWarnings(warningsFor(service.writeScopeWarnings(), taskId))}`
      })
    },
  }

  const wakeMember: Tool = {
    name: WAKE_MEMBER,
    readOnly: false,
    capability: 'team',
    description:
      '唤醒一个空闲（idle）成员，让它接着干活——复用其**已有会话**（上下文保留），可给新指令。成员收件箱里的未读消息会自动并入。**running 或 failed 的成员不可唤醒**（前者用 send_message 投递，后者名字已永久占用）。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '要唤醒的成员名（须为 idle 状态）' },
        prompt: { type: 'string', description: '这次的指令/新任务（会与未读消息一起交给它）' },
        run_in_background: { type: 'boolean', description: '后台唤醒：立即返回不阻塞，用 member_result 查结果。' },
      },
      required: ['name', 'prompt'],
    },
    async run(input) {
      const name = boundedStr(input, 'name', MAX_NAME)
      const prompt = boundedStr(input, 'prompt', MAX_PROMPT)
      if (!name) return { kind: 'error', message: `wake_member: name 缺失、空白或超长（须 ≤${MAX_NAME} 字符）` }
      if (!prompt) return { kind: 'error', message: `wake_member: prompt 缺失、空白或超长（须 ≤${MAX_PROMPT} 字符）` }
      const background = input.run_in_background === true
      return guard(async () => {
        const outcome = await service.wakeMember({ name, prompt, ...(background ? { background: true } : {}) })
        if (typeof outcome !== 'string') return `${name} 已在后台被唤醒（用 member_result 查结果）。`
        return `${name} 被唤醒并回复：\n${outcome}`
      })
    },
  }

  const memberResult: Tool = {
    name: MEMBER_RESULT,
    readOnly: false,
    capability: 'team',
    description:
      '查后台成员的执行结果（run_in_background 派出的成员）。running=还在跑 / completed=有产出 / failed=失败。**进程内运行态**：进程重启后查不到（成员会话本身仍可读）。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '成员名' } },
      required: ['name'],
    },
    async run(input) {
      const name = str(input, 'name')
      if (!name) return { kind: 'error', message: 'member_result: 缺少 name' }
      return guard(async () => {
        const r = service.getMemberResult(name)
        if (!r) return `${name} 没有后台任务记录（可能从未用 run_in_background 派过）。`
        // 文案走统一词汇（agent/task-status.ts）：**被中断 ≠ 已完成**——原分支只列了
        // running/failed，`interrupted`（成员被 interrupt_agent 打断时置）会落进「已完成」
        return memberRunProse(name, r)
      })
    },
  }

  const waitAgent: Tool = {
    name: WAIT_AGENT,
    readOnly: false, // 与其它团队工具一致（团队工具统一 readOnly=false 是既有不变量）
    capability: 'team',
    description:
      '等后台成员跑完再继续（run_in_background 派出的成员）——比反复轮询 member_result 省事。传 name 等指定成员；不传则等**任一**后台成员跑完。超时不算失败：返回「仍在运行」，可稍后再等或先去干别的。已完成/未在跑的成员立即返回，不无谓阻塞。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '要等的成员名；缺省 = 等任一后台成员跑完' },
        timeoutMs: { type: 'number', description: '最长等待毫秒数（缺省 120000，上限 600000）' },
      },
      required: [],
    },
    async run(input) {
      const name = str(input, 'name')
      const raw = input.timeoutMs
      const timeoutMs = raw === undefined ? WAIT_DEFAULT_MS : Math.min(Math.max(0, Number(raw) || 0), WAIT_MAX_MS)
      return guard(async () => {
        const r = name ? await service.waitForMember(name, timeoutMs) : await service.waitForAnyMember(timeoutMs)
        if (r.status === 'idle') {
          return name ? `${name} 未在后台运行——没有待收的产出。` : '当前没有正在后台运行的成员。'
        }
        if (r.status === 'running') {
          const who = name || r.name || '成员'
          return `已等待 ${timeoutMs}ms，${who} 仍在运行中——可稍后再 wait_agent，或先干别的。`
        }
        if (r.status === 'failed') return `${r.name} 执行失败：${r.reply ?? '(无错误信息)'}`
        return `${r.name} 已完成：\n${r.reply ?? '(无文本产出)'}`
      })
    },
  }

  const interruptAgent: Tool = {
    name: INTERRUPT_AGENT,
    readOnly: false,
    capability: 'team',
    description:
      '中断正在跑的成员（**仅 Lead**）——成员跑飞或方向错了时主动叫停，别等它自己结束。中断的是「当前这次执行」：成员**不会**被记为失败，名字不占用，可再 wake_member 复用；它的收件箱消息与已读游标**原样保留**（不丢协作上下文）。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '要中断的成员名（须正在运行）' } },
      required: ['name'],
    },
    async run(input) {
      const name = boundedStr(input, 'name', MAX_NAME)
      if (!name) return { kind: 'error', message: `interrupt_agent: name 缺失、空白或超长（须 ≤${MAX_NAME} 字符）` }
      return guard(async () => {
        service.interruptMember({ caller, name })
        return `已中断成员 ${name}（本次执行已叫停；成员仍可唤醒，收件箱未动）`
      })
    },
  }

  const dismissMember: Tool = {
    name: DISMISS_MEMBER,
    readOnly: false,
    capability: 'team',
    description:
      '**释放**一个成员（临时 team 用完就散）：名字与配额随之释放，同一名字可再建新成员。成员记录仍留在日志（可审计），但不再占用额度、不再可派活。**议会席位不要释放**（席位是常驻编制，重复召集会唤醒复用）。释放后该成员不可再唤醒。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '要释放的成员名' } },
      required: ['name'],
    },
    async run(input) {
      const name = boundedStr(input, 'name', MAX_NAME)
      if (!name) return { kind: 'error', message: `dismiss_member: name 缺失、空白或超长（须 ≤${MAX_NAME} 字符）` }
      return guard(async () => {
        await service.dismissMember({ caller, name })
        return `已释放成员 ${name}（名字与配额已回收，同名可重建）`
      })
    },
  }

  const tools: Tool[] = [
    sendMessage,
    readMessages,
    listAgents,
    wakeMember,
    memberResult,
    waitAgent,
    interruptAgent,
    dismissMember,
    taskCreate,
    taskList,
    taskGet,
    taskReport,
    taskUpdate,
  ]
  // 结构性防线：深度超限时 spawn_teammate 不进工具表（模型看不到），非运行期拒绝。
  if (canSpawnTeam(depth)) tools.unshift(spawnTeammate)
  return tools
}
