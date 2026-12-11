import { appendEventLocked } from './event-log.ts'
/**
 * **协议化外部会话导入**（`spec/external-import.md`；`TODO.md` 的 `G3-06`）。
 *
 * 上游（sirius `session/external-import.ts` + `claude-import.ts` + `codex-import.ts`）要的是
 * **双源扫描 / 去重 / resync / 分源统计**。本仓此前**一条都没有** —— 换过来的人手里那份历史
 * （Claude Code 的 `~/.claude/projects/<slug>/<uuid>.jsonl`、Codex 的
 * `~/.codex/sessions/.../rollout-*.jsonl`）**进不了 daluo**，只能重讲一遍背景。
 *
 * ## 三条纪律（都进判据）
 *
 * ① **保真而不假装完整**：只映射**对话骨架**（user / assistant / tool-call / tool-result），
 *    **映射不了的条目按类型计数如实报出**（`skipped: {kind,count}`）——「导入成功」这话本身
 *    不该让人以为「全都在里面了」。本仓没有的能力（思维链不进日志、附件字节、外部权限/快照记录）
 *    一律**跳过并计数**，不编一条假事件去凑。
 * ② **去重与 resync 靠源身份 + 游标**，不靠猜内容：目标会话里落一条 `session/imported`
 *    （源文件 / 格式 / 已导入条目数 / **digest**）。再导入时**逐条校验已导入前缀未变**：
 *    变了 ⇒ fail loud（源被改写 ≠ 新内容），目标一个字节都不动。
 * ③ **导入进来要真能用**：目标是**合法会话**（`EventLog.restore` 可读、请求可重建、
 *    工具调用有配对结果）——不是「看起来像对话的一段文本」。
 *
 * ## 格式（形状照**真样本**核对，判据用合成夹具）
 *
 * - **Claude Code**：每行一个对象，`type` ∈ {user, assistant, system, summary, mode, attachment,
 *   file-history-*…}；对话在 `message.content`（字符串或块数组：`text` / `tool_use` / `tool_result`）。
 * - **Codex rollout**：每行 `{timestamp, ordinal, type, payload}`，`type='response_item'` 时
 *   `payload.type` ∈ {message, reasoning, function_call, function_call_output, item_completed…}。
 *
 * **边界（如实记）**：外部格式是**它们的产品格式**，会变；本片按实测形状映射，遇到**不认识**的
 * 条目一律**计数跳过**（不抛、也不猜）——导入是「尽力保真」，不是「保证等价」。
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

import { EventLog } from './event-log.ts'
import { LifecycleUserError } from './lifecycle.ts'
import { appendEvents, fileIdentity } from './storage/jsonl.ts'
import type { ContentPart, SessionEvent as SessionEventType } from './event/schema.ts'

export type ExternalFormat = 'claude' | 'codex'

/** 映射出来的一条**待写事件体**（不含 seq / sessionId / ts——那三个由导入器统一给）。 */
export type ImportedBody =
  | { type: 'message/user'; content: string }
  | { type: 'message/assistant'; content: ContentPart[] }
  | { type: 'tool/result'; toolCallId: string; output: unknown }

export interface ParsedExternal {
  format: ExternalFormat
  /** 源会话 id（Claude 的 `sessionId` / Codex 的 `session_meta.payload.id`）。 */
  sourceSessionId?: string
  /** 映射出的对话骨架（按源里的出现序）。 */
  entries: ImportedBody[]
  /** **如实记账**：跳过的东西按 kind 计数（`kind` = 源里的 type 名或原因名）。 */
  skipped: { kind: string; count: number }[]
}

/** 计数累加器（`skipped` 的单一来源；顺序 = 首次出现序，便于目视对账）。 */
class SkipTally {
  private readonly counts = new Map<string, number>()
  add(kind: string, n = 1): void {
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + n)
  }
  list(): { kind: string; count: number }[] {
    return [...this.counts].map(([kind, count]) => ({ kind, count }))
  }
  /** 累计条数（用来判「这一条已经记过原因了吗」——同一格不许被重复计数）。 */
  total(): number {
    let n = 0
    for (const c of this.counts.values()) n += c
    return n
  }
}

/** 纯文本块判定（外部格式的文本块名字各家不同：text / input_text / output_text）。 */
function textOf(part: Record<string, unknown>): string | undefined {
  const t = part['type']
  if (t !== 'text' && t !== 'input_text' && t !== 'output_text') return undefined
  return typeof part['text'] === 'string' ? part['text'] : undefined
}

/**
 * 把「一串外部块」映射成 daluo 的 ContentPart（只认文本与工具调用；别的交给调用方计数）。
 *
 * 两种**本仓表达不了**的调用块按原因计数跳过（纪律①：映射不了就记账，不编一条假事件去凑）：
 * - 缺 id 或缺 name（issue #17 起的契约要求非空）——写进去会被 schema 拒收，整批导入当场失败；
 * - 同一条消息内 id 重复（`MessageAssistantSchema` 的 refine 拒收）——只留第一条，第二条计数跳过。
 * 被跳过的调用其 `tool_result` 随后自然落进 `orphan-tool-result`，两笔账对得上。
 */
function contentPartsOf(
  blocks: readonly unknown[],
  tally: SkipTally,
): ContentPart[] {
  const out: ContentPart[] = []
  const 本消息id = new Set<string>()
  for (const b of blocks) {
    if (typeof b !== 'object' || b === null) { tally.add('unsupported-block'); continue }
    const part = b as Record<string, unknown>
    const text = textOf(part)
    if (text !== undefined) { out.push({ type: 'text', text }); continue }
    if (part['type'] === 'tool_use') {
      const toolCallId = String(part['id'] ?? '')
      const toolName = String(part['name'] ?? '')
      if (toolCallId === '' || toolName === '') { tally.add('incomplete-tool-call'); continue }
      if (本消息id.has(toolCallId)) { tally.add('duplicate-tool-call'); continue }
      本消息id.add(toolCallId)
      out.push({ type: 'tool-call', toolCallId, toolName, input: part['input'] })
      continue
    }
    if (part['type'] === 'thinking' || part['type'] === 'reasoning') { tally.add('thinking'); continue }
    tally.add('unsupported-block')
  }
  return out
}

/**
 * Claude Code：`~/.claude/projects/<slug>/<uuid>.jsonl`。
 *
 * 只认 `type === 'user' | 'assistant'` 两类（对话本体），其余（mode / permission-mode / attachment /
 * file-history-* / ai-title / queue-operation / system / summary / last-prompt…）**按 type 名计数跳过**。
 * `user` 的 `message.content` 里 `tool_result` 块映射成 `tool/result`（它的 `tool_use_id` 必须指向
 * 前面见过的调用，否则是**孤儿** ⇒ 计数跳过：写进日志会被 `EventLog.append` 拒收）。
 */
export function parseClaudeSession(text: string): ParsedExternal {
  const tally = new SkipTally()
  const entries: ImportedBody[] = []
  const seenCalls = new Set<string>()
  /** 已经映射过结果的 callId（第二条结果计数跳过——一次调用一条结果，issue #18）。 */
  const seenResults = new Set<string>()
  let sourceSessionId: string | undefined

  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      tally.add('unparsable-line')
      continue
    }
    // **合法 JSON 但不是对象**（`null` / `123` / `"str"`）：`JSON.parse` 成功不代表能当对象取字段。
    // 此前 `null` 在 `o['sessionId']` 上解引用 ⇒ 裸 TypeError（issue #31）；数组行本来就走
    // `unknown-entry`，口径一致。
    if (typeof o !== 'object' || o === null || Array.isArray(o)) {
      tally.add('unknown-entry')
      continue
    }
    if (typeof o['sessionId'] === 'string' && sourceSessionId === undefined) sourceSessionId = o['sessionId']
    const type = o['type']
    if (type !== 'user' && type !== 'assistant') { tally.add(typeof type === 'string' ? type : 'unknown-entry'); continue }
    if (o['isMeta'] === true) { tally.add('meta'); continue }
    const message = o['message']
    if (typeof message !== 'object' || message === null) { tally.add('no-message'); continue }
    const content = (message as Record<string, unknown>)['content']

    if (typeof content === 'string') {
      if (content.trim() === '') { tally.add('empty'); continue }
      if (type === 'user') entries.push({ type: 'message/user', content })
      else entries.push({ type: 'message/assistant', content: [{ type: 'text', text: content }] })
      continue
    }
    if (!Array.isArray(content)) { tally.add('unsupported-content'); continue }

    // `tool_result` 块（Claude 把它塞在 user 轮的 content 里）**先摘出来**：它映射成 `tool/result`，
    // 不是「不认识的块」——否则同一格会被 `unsupported-block` + `empty` 重复计数（如实记账不能靠猜）。
    const toolResults = content.filter(
      (b): b is Record<string, unknown> => typeof b === 'object' && b !== null && (b as Record<string, unknown>)['type'] === 'tool_result',
    )
    const rest = content.filter((b) => typeof b !== 'object' || b === null || (b as Record<string, unknown>)['type'] !== 'tool_result')
    const 本条前 = tally.total()
    const parts = contentPartsOf(rest, tally)
    let pushed = 0
    for (const block of toolResults) {
      const callId = String(block['tool_use_id'] ?? '')
      if (!seenCalls.has(callId)) { tally.add('orphan-tool-result'); continue }
      // 同一个 callId 的第二条结果（源里的重复块）：本仓「一次调用一条结果」（issue #18），记账跳过
      if (seenResults.has(callId)) { tally.add('duplicate-tool-result'); continue }
      seenResults.add(callId)
      const output = o['toolUseResult'] !== undefined ? o['toolUseResult'] : block['content']
      entries.push({ type: 'tool/result', toolCallId: callId, output })
      pushed += 1
    }
    for (const p of parts) if (p.type === 'tool-call') seenCalls.add(p.toolCallId)
    // 「这条什么都没映射出来」只在**上面没记过原因**时才记 `empty`——同一格不重复计数（如实记账要准）
    if (parts.length === 0 && pushed === 0) { if (tally.total() === 本条前) tally.add('empty'); continue }
    if (type === 'user') {
      const textOnly = parts.filter((p) => p.type === 'text') as { type: 'text'; text: string }[]
      if (textOnly.length > 0) entries.push({ type: 'message/user', content: textOnly.map((p) => p.text).join('\n') })
    } else {
      entries.push({ type: 'message/assistant', content: parts })
    }
  }
  return { format: 'claude', ...(sourceSessionId !== undefined ? { sourceSessionId } : {}), entries, skipped: tally.list() }
}

/**
 * Codex rollout：`~/.codex/sessions/<年>/<月>/<日>/rollout-*.jsonl`。
 *
 * `response_item` 里 `message`（user/assistant 文本）、`function_call`、`function_call_output` 映射；
 * `reasoning`（**思维链不进本仓日志**）、其余 `payload.type`、以及非 `response_item` 的顶层类型
 * （`session_meta` / `event_msg` / `world_state` / `turn_context` / `token_usage_record` / `compacted`）
 * **按名计数跳过**。
 */
export function parseCodexSession(text: string): ParsedExternal {
  const tally = new SkipTally()
  const entries: ImportedBody[] = []
  const seenCalls = new Set<string>()
  /** 已经映射过结果的 callId（第二条结果计数跳过——一次调用一条结果，issue #18）。 */
  const seenResults = new Set<string>()
  let sourceSessionId: string | undefined

  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      tally.add('unparsable-line')
      continue
    }
    // 同 Claude 分支（issue #31）：`null` / 标量行取字段即裸 TypeError，按 `unknown-entry` 记账跳过。
    if (typeof o !== 'object' || o === null || Array.isArray(o)) {
      tally.add('unknown-entry')
      continue
    }
    const type = o['type']
    const payload = o['payload']
    if (typeof payload !== 'object' || payload === null) { tally.add(typeof type === 'string' ? type : 'unknown-entry'); continue }
    const p = payload as Record<string, unknown>
    if (type === 'session_meta' && typeof p['id'] === 'string') sourceSessionId = p['id']
    if (type !== 'response_item') { tally.add(typeof type === 'string' ? type : 'unknown-entry'); continue }

    const ptype = p['type']
    if (ptype === 'function_call') {
      const rawArgs = p['arguments']
      let input: unknown = rawArgs
      if (typeof rawArgs === 'string') { try { input = JSON.parse(rawArgs) } catch { input = rawArgs } }
      const toolCallId = String(p['call_id'] ?? '')
      const toolName = String(p['name'] ?? '')
      // 缺 id / 缺 name 的调用本仓表达不了（issue #17 起 schema 拒收空值）⇒ 记账跳过，不写坏日志
      if (toolCallId === '' || toolName === '') { tally.add('incomplete-tool-call'); continue }
      seenCalls.add(toolCallId)
      entries.push({ type: 'message/assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] })
      continue
    }
    if (ptype === 'function_call_output') {
      const callId = String(p['call_id'] ?? '')
      if (!seenCalls.has(callId)) { tally.add('orphan-tool-result'); continue }
      if (seenResults.has(callId)) { tally.add('duplicate-tool-result'); continue }
      seenResults.add(callId)
      entries.push({ type: 'tool/result', toolCallId: callId, output: p['output'] })
      continue
    }
    if (ptype === 'message') {
      const role = p['role']
      if (role !== 'user' && role !== 'assistant') { tally.add(`message/${String(role)}`); continue }
      const raw = p['content']
      const blocks = Array.isArray(raw) ? raw : []
      const 本条前 = tally.total()
      const parts = contentPartsOf(blocks, tally)
      const text = parts.filter((x) => x.type === 'text').map((x) => (x as { type: 'text'; text: string }).text).join('\n')
      if (text.trim() === '') { if (tally.total() === 本条前) tally.add('empty'); continue }
      if (role === 'user') entries.push({ type: 'message/user', content: text })
      else entries.push({ type: 'message/assistant', content: [{ type: 'text', text }] })
      continue
    }
    tally.add(typeof ptype === 'string' ? ptype : 'unknown-response-item')
  }
  return { format: 'codex', ...(sourceSessionId !== undefined ? { sourceSessionId } : {}), entries, skipped: tally.list() }
}

/** 从行内容**识别**源格式（认得出才有资格导入；认不出 ⇒ 调用方 fail loud，绝不猜）。 */
export function detectExternalFormat(text: string): ExternalFormat | undefined {
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const payload = o['payload']
    if (typeof payload === 'object' && payload !== null && typeof o['ordinal'] === 'number') return 'codex'
    const message = o['message']
    if ((o['type'] === 'user' || o['type'] === 'assistant') && typeof message === 'object' && message !== null) return 'claude'
  }
  return undefined
}

/** 解析（`format` 给了就用它；没给就识别——识别不出 ⇒ fail loud）。 */
export function parseExternalSession(text: string, format?: ExternalFormat): ParsedExternal {
  const 用 = format ?? detectExternalFormat(text)
  if (用 === undefined) {
    throw new LifecycleUserError(
      'importExternalSession: 识别不出外部会话格式（本仓支持 Claude Code 的 projects/*.jsonl 与 Codex 的 rollout-*.jsonl）' +
        '——可用 `--from claude|codex` 显式指定',
    )
  }
  return 用 === 'claude' ? parseClaudeSession(text) : parseCodexSession(text)
}

/** 条目 digest（sha256 前 16）——resync 的游标校验靠它（同内容同值、逐字节可复算）。 */
export function externalEntriesDigest(entries: readonly ImportedBody[]): string {
  return createHash('sha256').update(JSON.stringify(entries), 'utf8').digest('hex').slice(0, 16)
}

export interface ImportExternalSessionOptions {
  /** 源文件（Claude / Codex 的会话历史）。 */
  sourceFile: string
  /** 目标 daluo 会话日志；不存在 ⇒ 新造（`s-<ts>.jsonl` 的命名由调用方给）。 */
  targetFile: string
  /** 显式指定格式（缺省自动识别）。 */
  format?: ExternalFormat
  /** 事件 ts（判据注入固定值）。 */
  now?: () => string
  /** 新会话的 sessionId（缺省取目标文件名——与主路径同一约定）。 */
  sessionId?: string
}

export interface ImportExternalSessionResult {
  targetFile: string
  format: ExternalFormat
  sourceFile: string
  sourceSessionId?: string
  /** 本次**新增**的条目数（resync 的第二次可能是 0）。 */
  imported: number
  /** 源里映射出的条目总数（= 新游标）。 */
  total: number
  /** 如实记账：跳过的东西（重放时同样的源给同样的表）。 */
  skipped: { kind: string; count: number }[]
  digest: string
  /** 本次是否**新造**了目标会话（false = resync）。 */
  created: boolean
}

/**
 * 把外部会话导入目标 daluo 会话（不存在 ⇒ 新造；存在且是导入来的 ⇒ resync）。
 *
 * **先校验、后副作用**：源被改写 / 目标不是导入来的 / 源比已导入的还短 —— 都在**写任何字节之前**拒掉。
 */
export async function importExternalSession(
  opts: ImportExternalSessionOptions,
): Promise<ImportExternalSessionResult> {
  let text: string
  try {
    text = await readFile(opts.sourceFile, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new LifecycleUserError(`importExternalSession: 源文件不存在：${opts.sourceFile}`)
    }
    throw error
  }
  const parsed = parseExternalSession(text, opts.format)
  if (parsed.entries.length === 0) {
    throw new LifecycleUserError(
      `importExternalSession: 这份源里没有可导入的对话（映射 0 条；跳过的有：` +
        `${parsed.skipped.map((s) => `${s.kind}×${s.count}`).join('、') || '无'}）`,
    )
  }
  const digest = externalEntriesDigest(parsed.entries)
  const now = opts.now ?? (() => new Date().toISOString())
  const 源basename = basename(opts.sourceFile)

  if ((await fileIdentity(opts.targetFile)) === undefined) {
    // 新造：created → imported（游标）→ 全部条目。**一次批写**（同 fork 的理由：逐条 fsync 会慢到不可用）
    const sessionId = opts.sessionId ?? basename(opts.targetFile).replace(/\.jsonl$/, '')
    if (sessionId === '') throw new LifecycleUserError(`importExternalSession: 目标文件名无法作为会话 id：${opts.targetFile}`)
    const ts = now()
    const events: SessionEventType[] = [
      { sessionId, seq: 1, ts, type: 'session/created' },
      { sessionId, seq: 2, ts, type: 'session/imported', file: 源basename, format: parsed.format,
        ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
        entries: parsed.entries.length, digest },
      ...parsed.entries.map((body, i): SessionEventType => ({ ...body, sessionId, seq: i + 3, ts } as SessionEventType)),
    ]
    await appendEvents(opts.targetFile, events)
    return {
      targetFile: opts.targetFile, format: parsed.format, sourceFile: opts.sourceFile,
      ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
      imported: parsed.entries.length, total: parsed.entries.length, skipped: parsed.skipped, digest, created: true,
    }
  }

  // resync：读游标 → 校验前缀未变 → 只追加新增
  const log = await EventLog.restore(opts.targetFile)
  const prev = log.state.importedFrom
  if (prev === undefined) {
    throw new LifecycleUserError(
      `importExternalSession: 目标会话 "${basename(opts.targetFile)}" 不是导入来的（没有 session/imported）——` +
        `要导入到它请另给一个目标文件名（本仓不往自己的会话里塞外部历史）`,
    )
  }
  if (prev.file !== 源basename) {
    throw new LifecycleUserError(
      `importExternalSession: 目标会话是从 "${prev.file}" 导入的，不是 "${源basename}"——` +
        `不同源不能 resync 到同一个目标（另给一个目标文件名）`,
    )
  }
  if (parsed.entries.length < prev.entries) {
    throw new LifecycleUserError(
      `importExternalSession: 源比已导入的还短（已导入 ${prev.entries} 条，源现在只有 ${parsed.entries.length} 条）——` +
        `源被截短了，不猜：目标未动`,
    )
  }
  const 前缀 = externalEntriesDigest(parsed.entries.slice(0, prev.entries))
  if (前缀 !== prev.digest) {
    throw new LifecycleUserError(
      `importExternalSession: 源里**已导入的那 ${prev.entries} 条**变了（digest ${prev.digest} → ${前缀}）——` +
        `源被改写 ≠ 新内容，不猜也不重复导入：目标未动`,
    )
  }
  const 新增 = parsed.entries.slice(prev.entries)
  if (新增.length === 0) {
    return {
      targetFile: opts.targetFile, format: parsed.format, sourceFile: opts.sourceFile,
      ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
      imported: 0, total: parsed.entries.length, skipped: parsed.skipped, digest: prev.digest, created: false,
    }
  }
  const sessionId = log.state.sessionId ?? log.state.importedFrom?.sessionId ?? 'imported'
  const ts = now()
  for (const body of 新增) {
    await appendEventLocked(log, { ...body, sessionId, ts } as SessionEventType)
  }
  await appendEventLocked(log, {
    sessionId, ts, type: 'session/imported',
    file: 源basename, format: parsed.format,
    ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
    entries: parsed.entries.length, digest,
  })
  return {
    targetFile: opts.targetFile, format: parsed.format, sourceFile: opts.sourceFile,
    ...(parsed.sourceSessionId !== undefined ? { sourceSessionId: parsed.sourceSessionId } : {}),
    imported: 新增.length, total: parsed.entries.length, skipped: parsed.skipped, digest, created: false,
  }
}
