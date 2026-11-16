/**
 * 流式 `tool_calls` delta 的聚合（spec/streaming.md §3；GitHub issue #20）。
 *
 * **为什么单独成一个模块**：①`client.ts` 里这段是「按 index 收片」的全部逻辑，判据要能直接喂分片
 * （不需要起 fetch + 造 SSE 体）；②`client.ts` 在源码预算上贴着红线（799 / redline 800），
 * 加规则必须先把逻辑搬出来——搬出来之后 `client.ts` 只留接线。
 *
 * **谁的字段算身份**（本模块唯一要回答的问题）：
 *   · `id` 是**调用身份**——`tool/result` 也只按它配对（spec/session-event.md，issue #17）；
 *   · `index` 是**上游给的槽号**，只在分片里出现，不落日志；
 *   · 两者互相矛盾时不替上游挑一个（见 `槽号` 的两条 throw）。
 *
 * 改前的两处静默（issue #20 的探针就是打这两处）：`tc.index ?? 0` 让**所有**不带 index 的分片落进
 * 0 号槽 ⇒ 第二个调用的 id/name 覆盖第一个、arguments 拼成非法 JSON，一个调用从结果里消失；
 * 收尾的 `filter(tc => tc.id && tc.name)` 又不看参数，于是合并后的「一个调用」被原样返回。
 */
import { LlmStreamError } from './error-classify.ts'

/** 流式分片里的一个 tool_call（`delta.tool_calls[]` 的元素，字段全是可选的——分片就是残缺的）。 */
export interface ToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

/** 一个槽的累计值。`type` 不存：它恒为 `'function'`（OpenAI 兼容面只有这一种），输出时由调用方补。 */
interface ToolCallSlot {
  id: string
  name: string
  arguments: string
}

/** 聚合出的调用（与 `LlmToolCall` 同形，只差 `type`）。 */
export interface AggregatedToolCall {
  id: string
  name: string
  arguments: string
}

/** 聚合状态：槽 → 累计值；id → 槽（同一调用的后续分片可能既不带 index 也不带 id）。 */
export interface ToolCallAcc {
  slots: Map<number, ToolCallSlot>
  /** id → 槽号。**没有它**，交错到达的无 index 分片会把同一调用开成两个槽。 */
  按id: Map<string, number>
  /** 最近一次落片的槽：分片既无 id 又无 index 时（纯 arguments 续片）只能落这里。 */
  当前槽: number | undefined
}

export function createToolCallAcc(): ToolCallAcc {
  return { slots: new Map(), 按id: new Map(), 当前槽: undefined }
}

/** 最小空闲槽号（不是 `max+1`：槽号只是分片间的临时句柄，中间有洞不影响正确性）。 */
function 空槽号(acc: ToolCallAcc): number {
  let n = 0
  while (acc.slots.has(n)) n += 1
  return n
}

/**
 * 这一片该落进哪个槽。**三条判定**（顺序即是优先级）：
 *   1. 带 `index` ⇒ 就是它；但两个槽里已有不同 id（或这个 id 已在别的槽）⇒ **矛盾，fail loud**。
 *      为什么不「信 id、无视 index」：两个字段都是上游给的，矛盾时我们没有事实依据判断哪个是笔误，
 *      而静默挑一个会让读这段代码的人永远不知道 index 被谁吃掉了。上游修好这一处即可。
 *   2. 不带 `index` 但带 `id` ⇒ 见过的 id 回到原槽（交错并行调用），新 id 开新槽。
 *      这条正是 issue #20 的主案：**兼容不带 index 的上游**，而不是把它们全塞进 0 号槽。
 *   3. 都不带 ⇒ 纯 arguments 续片，落「当前槽」（一次也没有过就落 0，与改前同）。
 *      这一条**本质不可判定**（分片里没有任何身份字段），交错续片仍会拼错——由收尾的
 *      「两个 JSON 值拼在一起」痕迹检查兜住（见 `finishToolCalls`）。
 */
function 槽号(acc: ToolCallAcc, index: number | undefined, id: string): number {
  if (index !== undefined) {
    const 已见槽 = id === '' ? undefined : acc.按id.get(id)
    if (已见槽 !== undefined && 已见槽 !== index) {
      throw new LlmStreamError(
        `LLM streaming: tool_calls 分片的 index 与 id 互相矛盾（id='${id}' 已在槽 ${已见槽}，这一片却写 index=${index}）` +
          '——本仓不替上游挑一个：信 index 会让同一调用被拆成两个、信 id 会让 index 作废',
      )
    }
    const 已占 = acc.slots.get(index)
    if (id !== '' && 已占 !== undefined && 已占.id !== '' && 已占.id !== id) {
      throw new LlmStreamError(
        `LLM streaming: tool_calls 分片把两个不同的调用写进了同一个槽（槽 ${index} 已有 id='${已占.id}'，又收到 id='${id}'）` +
          '——拼下去会让前一个调用的 arguments 被污染成非法 JSON、且它从结果里消失',
      )
    }
    return index
  }
  if (id !== '') return acc.按id.get(id) ?? 空槽号(acc)
  return acc.当前槽 ?? 0
}

/** 吃一批分片（一个 chunk 的 `delta.tool_calls`）。 */
export function pushToolCallDeltas(acc: ToolCallAcc, deltas: readonly ToolCallDelta[]): void {
  for (const d of deltas) {
    const id = typeof d.id === 'string' ? d.id : ''
    const 槽 = 槽号(acc, d.index, id)
    const slot = acc.slots.get(槽) ?? { id: '', name: '', arguments: '' }
    // 空 id 不覆盖已记的 id：分片里 `id: ''` 与「不带 id」同义，都表示「这一片不声明身份」。
    if (id !== '') {
      slot.id = id
      acc.按id.set(id, 槽)
    }
    if (d.function?.name) slot.name = d.function.name
    if (d.function?.arguments) slot.arguments += d.function.arguments
    acc.slots.set(槽, slot)
    acc.当前槽 = 槽
  }
}

/**
 * 第一个完整 JSON 值的结束位置（不算字符串里的括号）；不是一个以 `{`/`[` 开头的完整值时返回 -1。
 *
 * 为什么要手扫而不是「试 `JSON.parse` 的每个前缀」：前缀法在长参数上是 O(n²)，且无法区分
 * 「截断」与「拼接」——而这两者是两种完全不同的归因（截断 = 模型/`max_tokens`，拼接 = 我们聚合错了）。
 */
function 首个值结束(s: string): number {
  const open = s[0]
  if (open !== '{' && open !== '[') return -1
  const close = open === '{' ? '}' : ']'
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === open) depth += 1
    else if (c === close) {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/**
 * 是不是「两个 JSON 值拼在一起」的痕迹：`{"path":"/a"}{}` —— 一个完整值后面还跟着东西。
 *
 * **只用于报错，不改值**。这是 issue #20 里那条不可判定的残余形态（无 index、无 id 的交错续片）的兜底：
 * 单看字符串无法知道它来自两个调用还是一个坏模型，所以报错只描述**形状**与**成因**，不谎称知道是哪一种。
 * 截断（`{"path":` 这种前缀）**不会**命中——它不是「完整值 + 余料」，那是模型侧 / `max_tokens` 的事，
 * 归因留给下游的 `LlmToolArgsError`（带 `finish_reason`，见 request-step）。
 */
function 两个值拼接(s: string): boolean {
  const 结束 = 首个值结束(s)
  return 结束 > 0 && s.slice(结束).trim() !== ''
}

/** 收尾：槽 → 调用（保序）。缺 id 或缺 name 的槽**照旧不出现在结果里**（改前的 filter 行为不变）。 */
export function finishToolCalls(acc: ToolCallAcc): AggregatedToolCall[] {
  const out: AggregatedToolCall[] = []
  for (const [槽, slot] of acc.slots) {
    // 拼接痕迹**先查、且对缺 id/name 的槽也查**：两个调用的参数拼在一起时，这次响应已经没有可信的读法，
    // 而「上游根本没发 tool_calls」是个**错的**归因（它发了，只是每一片都没带身份）。
    if (两个值拼接(slot.arguments)) {
      const 谁 = slot.name === '' ? `槽 ${槽}` : `tool-call '${slot.name}'（槽 ${槽}）`
      throw new LlmStreamError(
        `LLM streaming: ${谁} 的 arguments 是两个 JSON 值拼在一起的：` +
          `${slot.arguments.length > 120 ? `${slot.arguments.slice(0, 120)}…` : slot.arguments}` +
          '——典型成因是两个调用的 arguments 分片落进了同一个槽（上游分片既不带 index 也不带 id 时无从判定）',
      )
    }
    if (slot.id === '' || slot.name === '') continue
    out.push({ id: slot.id, name: slot.name, arguments: slot.arguments })
  }
  return out
}
