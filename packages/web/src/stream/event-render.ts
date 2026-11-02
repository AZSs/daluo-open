/**
 * `/events` → 界面呈现的**显式映射表**（旧页面 `event-render-coverage` 闸的等价物）。
 *
 * 背景：旧页面 `render(ev)` 的末尾有一条兜底 `addSeq(el('div','meta', metaOf(ev)), ev.seq)`，
 * 而 `metaOf` 最后一行是 `return ev.type`——**任何没表态的新事件类型都会把内部 type 印给用户**
 * （`packages/server/src/ui/page.js:3377`；用户实测报过两行 `session/labels` 与一行 `ask/requested`）。
 * 旧闸 `packages/server/test/event-render-coverage.test.ts` 用源码文本切片钉住"每种类型都表过态"。
 *
 * React 版没有可切的源码文本，所以把这条闸**落成数据**：每个 `SessionEvent.type` 都必须在这里有一条
 * 规则，`mode` 二选一：
 *   · `'draw'`  —— 画。要么是特殊呈现（消息/工具结果/斜杠命令，`SPECIAL_DRAW`），要么给 `meta(event)`
 *                  返回一行过程文字（`goal/set`、`subagent/start`、`team/*` 这类元数据）；
 *   · `'skip'`  —— **显式不画**，`reason` 说清它的可见面在别处（会话头芯片、侧栏、设置面板…）。
 *
 * 两种都不做 ⇒ 落到 `unknownEventText` 的通用提示（**不读 `ev.type`**，所以原始 type 永远不会
 * 出现在界面上）。判据见 `packages/web/test/stream/event-render.test.ts`。
 */
import { short } from '../core/tool.ts'
import { arr, num, obj, str } from './field.ts'
import type { Ev } from '../lib/types.ts'

/** 一条事件类型的呈现规则。 */
export interface EventRenderRule {
  /** `'draw'` = 进对话流；`'skip'` = 显式不画。 */
  readonly mode: 'draw' | 'skip'
  /** 人话理由：为什么画 / 画成什么；不画的事件必须说清可见面在哪。 */
  readonly reason: string
  /** `draw` 且不是特殊呈现时，这一行过程文字怎么读事件（元数据类事件）。 */
  readonly meta?: (event: Ev) => string
}

/** 特殊呈现（不是一行 `.meta`）：消息、工具结果、斜杠命令的成对渲染。 */
export const SPECIAL_DRAW: ReadonlySet<string> = new Set([
  'message/user',
  'message/assistant',
  'tool/result',
  'command/run',
  'command/done',
])

/** 不认识的类型给这一行——**不含原始 type**（页面版本落后于服务端时也不把内部词表露出来）。 */
export const UNKNOWN_EVENT_TEXT = '有一条事件这个页面版本不认识（已跳过它的呈现；服务端可能比页面新）'

/** 「谁→谁」：团队消息的显示标签（身份 id 才是寻址面，这里给人看所以用名字）。 */
function who(event: Ev): string {
  const message = obj(event.message)
  const from = str(message.senderName)
  const to = str(message.targetName)
  return from === '' || to === '' ? '' : `${from}→${to}：`
}

/** 团队消息的正文（`team/message/queued` 把消息整个放在 `message` 里）。 */
function teamMessageText(event: Ev): string {
  return short(str(obj(event.message).content), 100)
}

/**
 * 映射表本体：键 = `SessionEvent` 联合里的 `type`（45 种；单一真相在
 * `packages/core/src/session/event/schema.ts` 的 `SessionEvent`，测试从 `SESSION_EVENT_TYPES` 取全集对账）。
 */
export const EVENT_RENDER: Readonly<Record<string, EventRenderRule>> = {
  // ── 特殊呈现（进对话流）──────────────────────────────────────────────────────
  'message/user': {
    mode: 'draw',
    reason: '用户消息 → 气泡；`[system ` 前缀的（完成门纠正等）→ 系统行，不占用户气泡（旧页 sysline 同款）',
  },
  'message/assistant': {
    mode: 'draw',
    reason: '助手消息 → 思维链块（先）/ 正文 Markdown / 工具卡（后）；按 content 分片顺序，空正文不留空气泡',
  },
  'tool/result': {
    mode: 'draw',
    reason: '工具结果按 toolCallId 回挂到调用卡；配不到调用（从中段重放）→ 如实标「工具结果（未配到调用）」不静默丢',
  },
  'command/run': {
    mode: 'draw',
    reason: '斜杠命令起 → 系统行（/name args）；command/done 按 commandId 接上结果（旧页 command/run 同款）',
  },
  'command/done': {
    mode: 'draw',
    reason: '斜杠命令收 → 接在对应 command/run 行尾；配不到 run → 「命令结果（未配到命令行）」',
  },

  // ── 元数据过程行（进对话流，一行 .meta）─────────────────────────────────────
  'goal/set': {
    mode: 'draw',
    reason: '目标变化是用户看得见的会话事实（旧页 metaOf 画过程行）',
    meta: (event) => `目标：${short(str(event.objective), 120)}（${str(event.status)}）`,
  },
  'goal/cleared': { mode: 'draw', reason: '目标清空是会话事实', meta: () => '目标已清空' },
  'compaction/summary': {
    mode: 'draw',
    reason: '上下文压缩是长会话自愈的可见事实（旧页 metaOf 画过程行）',
    meta: () => '上下文压缩（长会话自愈）',
  },
  'session/branch-summary': {
    mode: 'draw',
    reason: '分支摘要带出处（哪份会话、从哪一段之后），是 fork 的审计面',
    meta: (event) => {
      const abandoned = obj(event.abandoned)
      return `分支摘要：${short(str(abandoned.sessionId), 40)}（seq ${str(abandoned.fromSeq)} 之后被放弃的路径）`
    },
  },
  'session/imported': {
    mode: 'draw',
    reason: '「这段历史从哪来」是读者要先知道的事实（旧页 metaOf 画过程行）',
    meta: (event) => `导入自 ${str(event.file)}（${str(event.format)}，${num(event.entries)} 条）`,
  },
  'session/model-changed': {
    mode: 'draw',
    reason: '换模型在别处没有可见面（旧页 metaOf 画过程行）',
    meta: (event) => `模型已切到 ${str(event.model)}`,
  },
  'working-directory/change': {
    mode: 'draw',
    reason: '切目录改的是"此后命令在哪个基点跑"，读者要看得见',
    meta: (event) => `工作目录已切到 ${str(event.cwd)}`,
  },
  'verify/verdict': {
    mode: 'draw',
    reason: '独立验证的结论是审计事实（旧页 metaOf 画过程行）',
    meta: (event) => `独立验证：${str(event.verdict)}`,
  },
  'subagent/start': {
    mode: 'draw',
    reason: '子代理起是过程事实；字段名按契约读 `task`（旧页读 `ev.description` 恒空，见本文件头注释）',
    meta: (event) => `子代理起：${short(str(event.task), 120)}`,
  },
  'subagent/report': {
    mode: 'draw',
    reason: '子代理报告回主是过程事实；字段名按契约读 `result`（旧页读 `ev.task` 恒空）',
    meta: (event) => `子代理报告：${short(str(event.result), 120)}`,
  },
  'workflow/start': {
    mode: 'draw',
    reason: 'workflow 发起是过程事实；契约给的是 workflowId + nodes（旧页读 `ev.name` 恒空）',
    meta: (event) => `workflow：${short(str(event.workflowId), 40)}（${arr(event.nodes).length} 个节点）`,
  },
  'workflow/end': {
    mode: 'draw',
    reason: 'workflow 结束是过程事实',
    meta: (event) => `workflow 结束：${str(event.workflowId)}`,
  },
  'inbox/queued': {
    mode: 'draw',
    reason: '入队是用户可见的队列动作（旧页 metaOf 画过程行）',
    meta: (event) => `入队（${str(event.placement)}）：${short(str(event.content), 120)}`,
  },
  'inbox/edited': {
    mode: 'draw',
    reason: '改排队项是用户可见动作',
    meta: (event) => `入队项已改：${short(str(event.content), 120)}`,
  },
  'inbox/removed': {
    mode: 'draw',
    reason: '删排队项是用户可见动作；契约里没有 content，只如实说删了（旧页会留一个空尾巴）',
    meta: () => '入队项已移除',
  },
  'inbox/requeued': {
    mode: 'draw',
    reason: '改档（queued ⇄ steering）是用户可见动作',
    meta: (event) => `重新入队（${str(event.placement)}）`,
  },
  'team/member': {
    mode: 'draw',
    reason: '团队成员是协作真相（旧页 metaOf 画过程行）',
    meta: (event) => `团队成员：${str(obj(event.member).name)}`,
  },
  'team/task': {
    mode: 'draw',
    reason: '团队任务板变化是协作真相',
    meta: (event) => {
      const task = obj(event.task)
      const status = str(task.status)
      return `团队任务：${str(task.subject)}${status === '' ? '' : `（${status}）`}`
    },
  },
  'team/task/result': {
    mode: 'draw',
    reason: '团队任务回执是协作真相',
    meta: (event) => `团队任务结果：${short(str(obj(event.result).summary), 120)}`,
  },
  'team/message/queued': {
    mode: 'draw',
    reason: '团队消息（排队）是协作真相',
    meta: (event) => `团队消息（排队）：${who(event)}${teamMessageText(event)}`,
  },
  'team/message/delivered': {
    mode: 'draw',
    reason: '投递确认是协作真相；契约只带 messageId/targetId，说「已送达」不编内容',
    meta: (event) => `团队消息已送达：${str(event.targetId)}`,
  },

  // ── 显式不画（可见面在别处）────────────────────────────────────────────────
  'session/created': {
    mode: 'skip',
    reason: '会话出生记录（含 fork 来源）是骨架事实，不画对话行；会话身份由列表/会话头承担',
  },
  'session/renamed': {
    mode: 'skip',
    reason: '改后的标题在侧栏与会话头已有可见面，流里再画一行只是重复叙述（旧页同款）',
  },
  'session/archived': {
    mode: 'skip',
    reason: '归档态在侧栏已有可见面（旧页同款）',
  },
  'session/labels': {
    mode: 'skip',
    reason: '关联标识是 log-only 元数据（fold no-op），无处可看也无需在流里重复（旧页同款）',
  },
  'context/injected': {
    mode: 'skip',
    reason: '动态上下文块是给模型看的（日期/工作区/记忆…），不是用户说的话、也不是过程诊断（旧页同款）',
  },
  'prompt/system': {
    mode: 'skip',
    reason: 'system 提示词不进对话行，它的可见面是会话头的提示词开关（旧页同款）',
  },
  'policy/profile': {
    mode: 'skip',
    reason: '权限档元数据，可见面是 composer 上的档位芯片（旧页同款）',
  },
  'plan/mode': {
    mode: 'skip',
    reason: '计划模式元数据，可见面是会话头的计划模式芯片（旧页同款）',
  },
  'assistant/delta': {
    mode: 'skip',
    reason: '流式增量不进 /events 的呈现（旧页 render 显式 return）；实时气泡走 /live SSE',
  },
  'ask/requested': {
    mode: 'skip',
    reason: '审批/提问由下方审批条呈现（store.ask 状态，AskBar 组件），不是对话流的一行',
  },
  'ask/answered': {
    mode: 'skip',
    reason: '应答落盘 = 审批条收起，不画对话行（旧页 hideAsk）',
  },
  'feedback/recorded': {
    mode: 'skip',
    reason: '反馈是元数据事件，只投影到那条消息的动作行按钮（旧页 repaintActions），不画对话行',
  },
  'feedback/retracted': {
    mode: 'skip',
    reason: '同上：反馈状态只改动作行按钮',
  },
  'todo/update': {
    mode: 'skip',
    reason: '任务清单是 composer 上方的 dock 卡（TodoDock 组件），不是流里的一条消息（旧页 renderTodoDock 同款）',
  },
  'tool/batch': {
    mode: 'skip',
    reason: '批边界是诊断事实（每轮工具调用一条），可见面是 `daluo log`，画进流只会挤满对话（旧页同款）',
  },
  'prompt/cache-break': {
    mode: 'skip',
    reason: '缓存断裂归因是纯遥测，可见面是 `daluo usage`；不画对话行（旧页同款）',
  },
  'context/report': {
    mode: 'skip',
    reason: '上下文水位是纯遥测，可见面是 stream-json 输出；不画对话行（旧页同款）',
  },
  'memory/extract': {
    mode: 'skip',
    reason: '记忆闸裁决留痕是诊断事实，可见面是日志与 `daluo memory ls`（旧页同款）',
  },
  'compaction/reclaim': {
    mode: 'skip',
    reason: 'reclaim 闸裁决是诊断事实，可见面是日志（旧页同款）',
  },
}

/** 查一条事件的呈现规则；返回 `undefined` = 这个页面版本不认识它。 */
export function renderRule(type: string): EventRenderRule | undefined {
  return EVENT_RENDER[type]
}

/**
 * 覆盖门的**检测器**：给一批事件类型，返回其中「映射表里没有」的那些。
 * 测试用它跑真类型（必须空）与虚构类型（必须有）两个方向——闸要自证能失败。
 */
export function unmappedEventTypes(types: readonly string[]): string[] {
  return types.filter((type) => EVENT_RENDER[type] === undefined)
}
