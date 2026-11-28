/**
 * **后台任务完成通知（请求边界注入）**（`N-01`，对齐 wave #2882）。
 *
 * 缺口：后台任务跑完之后，模型只能**主动** `task_list` 才知道结果——多一次往返，而且它常常想不起来查，
 * 于是「起了个后台任务」等于「把结果丢进黑洞」。
 *
 * 落法：**在下一次请求的上下文里注入一条完成通知**（只一次），告诉它哪个任务结束了、怎么读全量输出。
 * 四条纪律：
 *
 * 1. **只通知本会话的**：后台任务 registry 是**进程内共享**的（服务器一个进程跑多个会话），
 *    不按 `sessionId` 过滤就会把别的会话的命令文本漏进这里（`BackgroundTask.sessionId`）。
 * 2. **只通知「已结束且还没通知过」的**：`running` 的不通知（它还没结果）；通知过的记进进程内集合
 *    ——同一件事只说一次（进程死即灭，重启后旧任务本来就没了）。
 * 3. **只给摘要，不给全文**：任务输出可能有几十 MB；通知里给「状态 + 退出码 + 首行 + 怎么读全量」，
 *    模型需要细节就用 `task_list task=bash:<id>`（与 `spec/bash-background.md` 同一入口）。
 * 4. **有界**：一次最多通知 N 条（多到几十条时只说「还有 N 条」），单条输出行也截断。
 */
import type { BackgroundTask } from './background.ts'
import type { ContextPart } from './context-block.ts'
import { TASK_LIST } from './tools/names.ts'
import { FROM_BACKGROUND, statusLabel } from './task-status.ts'

/** 一次最多通知几条（再多只报数量）。 */
export const MAX_BACKGROUND_NOTICES = 5
/** 单条里命令/输出的显示上限（字符）。 */
export const NOTICE_LINE_MAX = 120

/** 本进程内**已经通知过**的任务 id（进程内状态：进程死即灭、不进日志；已登记 `IN_PROCESS_STATE`）。 */
const 已通知 = new Set<string>()

/** 测试用：清掉通知记忆（生产不调用）。 */
export function 重置后台通知记忆(): void {
  已通知.clear()
}

/** 一条任务的完成通知文本（纯函数；判据直接钉它）。 */
export function renderTaskNotice(task: BackgroundTask): string {
  const 首行 = task.output.split('\n').find((l) => l.trim() !== '') ?? '（没有输出）'
  const 截断 = (s: string): string => (s.length <= NOTICE_LINE_MAX ? s : `${s.slice(0, NOTICE_LINE_MAX)}…`)
  /**
   * **状态措辞走唯一来源**（`task-status.ts` 的 `FROM_BACKGROUND` + `statusLabel`）：第一版自己写
   * 「已结束」三分支，于是 `error`（失败）与 `completed` 在通知里长得一样——而主张就是「告诉模型状态」。
   * 同一个状态在两个渲染点各写一份，迟早漂（本仓对这条已有先例教训）。
   */
  const 统一 = FROM_BACKGROUND[task.status]
  const 退出 = task.exitCode === undefined ? '' : `（exit ${task.exitCode}${task.exitLabel !== undefined ? `，${task.exitLabel}` : ''}）`
  const 状态 = `${statusLabel(统一)}${退出}`
  return `- ${task.taskId} ${状态}：\`${截断(task.command)}\`\n  首行输出：${截断(首行)}`
    + `${task.truncated === true ? '（输出超限已截断）' : ''}`
}

/**
 * 选出本轮该通知的任务并渲染成 context part。
 *
 * **有副作用**：被通知的任务会记进 `已通知`（下一次调用就不再出现）——这正是「只说一次」的落点。
 * 没有可通知的 ⇒ 空数组（调用方不用判空）。
 */
export function backgroundNoticeParts(input: {
  tasks: readonly BackgroundTask[]
  sessionId: string | undefined
  /**
   * 归属（`D-18` 技术债）：多窗口下**只通知本 host 起的那条**。
   * 只按 `sessionId` 收窄是不够的 —— 两个 host 用同一个会话名（例如同一项目开两个窗口）时，
   * A 起的任务会把通知投进 B 的模型上下文（`N-01` 要防的正是这个）。
   */
  owner?: string
  /** 最多通知几条（缺省 `MAX_BACKGROUND_NOTICES`）。 */
  max?: number
}): ContextPart[] {
  const max = input.max ?? MAX_BACKGROUND_NOTICES
  const 该通知 = input.tasks.filter((t) =>
    t.status !== 'running'
    && t.sessionId !== undefined
    && t.sessionId === input.sessionId
    // 归属也要对上（自己的 + 无归属的）：见 `owner` 的理由
    && (input.owner === undefined || t.owner === input.owner || t.owner === undefined)
    // 键带 `startedAt`：registry 重置后 taskId 会从头编号，只用 id 会把**新任务**当成「已通知」静默吞掉
    && !已通知.has(`${t.taskId}@${t.startedAt}`))
  if (该通知.length === 0) return []
  for (const t of 该通知) 已通知.add(`${t.taskId}@${t.startedAt}`)
  const 显示 = 该通知.slice(0, max)
  const 其余 = 该通知.length - 显示.length
  const 行 = [
    '后台任务有结果了（**不用再去轮询**；要看完整输出用 `' + TASK_LIST + ' task=bash:<taskId>`）：',
    ...显示.map(renderTaskNotice),
    ...(其余 > 0 ? [`- 还有 ${其余} 条也结束了（同上，用 \`${TASK_LIST}\` 查）`] : []),
  ]
  return [{ kind: 'background-done', text: 行.join('\n') }]
}
