/**
 * `ask/requested` → `PendingAsk` 的**纯投影**（`spec/ask-channel.md` 决策 1）。
 *
 * 为什么单拆一层（而不是在 store 里就地拼对象）：
 * ①事件字段是**协议**（`kind` / `permissionOptions` / `options` / `origin` 对象 / `multiSelect`），
 * 界面只该拿「已经收窄过」的形状——收窄规则要有判据（`packages/web/test/state/ask.test.ts`），
 * 否则漏一个字段就是「条画得出来、答不对」或「整条不显示」（2026-11-03 用户实测的那次）；
 * ②store 的 `pushEvent` 只做「事件镜像 + 调这里」，投影错了能单测，不靠组件渲染去发现。
 *
 * 收窄原则与事件 schema 同款（`packages/core/src/session/event/schema.ts` 的 AskRequestedSchema）：
 * **不猜、不发明**。认不出的 `riskLevel` / 半截 `origin` 一律丢掉（无徽章），
 * 不把「没声明」画成「声明过某个值」；缺 `id` 的请求答不了（`/answer` 要 id）⇒ 不投影。
 */
import type { AskOrigin, AskRiskLevel, Ev, PendingAsk } from '../lib/types.ts'

const 风险档 = new Set<AskRiskLevel>(['low', 'medium', 'high', 'critical'])
const 来源档 = new Set<AskOrigin['kind']>(['subagent', 'workflow-node', 'teammate'])

function 对象(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function 文本(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** 提问候选：只认 `label` 非空的项（空 label 的按钮点下去等于没选）。 */
function 候选表(value: unknown): PendingAsk['options'] {
  if (!Array.isArray(value)) return []
  const 表: PendingAsk['options'] = []
  for (const raw of value) {
    const row = 对象(raw)
    if (row === null) continue
    const label = 文本(row.label)
    if (label === undefined) continue
    const description = 文本(row.description)
    if (description === undefined) 表.push({ label })
    else 表.push({ label, description })
  }
  return 表
}

/** 权限按钮：`optionId` 与 `label` 都非空才画（选项语义由服务端解析，页面只回传 id）。 */
function 权限选项表(value: unknown): PendingAsk['permissionOptions'] {
  if (!Array.isArray(value)) return []
  const 表: PendingAsk['permissionOptions'] = []
  for (const raw of value) {
    const row = 对象(raw)
    if (row === null) continue
    const optionId = 文本(row.optionId)
    const label = 文本(row.label)
    if (optionId === undefined || label === undefined) continue
    const description = 文本(row.description)
    表.push({ optionId, label, ...(description !== undefined ? { description } : {}), ...(row.effect !== undefined ? { effect: row.effect } : {}) })
  }
  return 表
}

function 来源(value: unknown): AskOrigin | undefined {
  const row = 对象(value)
  if (row === null) return undefined
  const kind = row.kind
  const agentId = 文本(row.agentId)
  if (typeof kind !== 'string' || !来源档.has(kind as AskOrigin['kind']) || agentId === undefined) return undefined
  const description = 文本(row.description)
  return { kind: kind as AskOrigin['kind'], agentId, ...(description !== undefined ? { description } : {}) }
}

/**
 * 一条 `ask/requested` 的界面形状；不是该类型 / 缺 `id` ⇒ null（不画）。
 *
 * 缺 `kind` 的旧事件按 **permission** 收：`kind` 是 2026-09 之后加进 schema 的字段，
 * 而当时的 ask 只有权限确认那一档——猜成提问会逼用户打字去「回答」一个确认，语义更错。
 */
export function projectAsk(event: Ev): PendingAsk | null {
  if (event.type !== 'ask/requested') return null
  const id = 文本(event.id)
  if (id === undefined) return null
  const kind: PendingAsk['kind'] = event.kind === 'question' ? 'question' : 'permission'
  const riskLevel = typeof event.riskLevel === 'string' && 风险档.has(event.riskLevel as AskRiskLevel)
    ? (event.riskLevel as AskRiskLevel)
    : undefined
  const origin = 来源(event.origin)
  const toolName = 文本(event.toolName)
  const expiresAt = 文本(event.expiresAt)
  return {
    id,
    kind,
    question: typeof event.question === 'string' ? event.question : '',
    options: kind === 'question' ? 候选表(event.options) : [],
    permissionOptions: kind === 'permission' ? 权限选项表(event.permissionOptions) : [],
    input: event.input,
    multiSelect: event.multiSelect === true,
    allowModify: event.allowModify === true,
    ...(toolName !== undefined ? { toolName } : {}),
    ...(riskLevel !== undefined ? { riskLevel } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
  }
}
