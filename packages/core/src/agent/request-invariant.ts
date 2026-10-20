/**
 * 请求不变式检查（spec/llm-transport.md 演进3；对齐 dsh `packages/core/agent-loop/src/invariant.ts`）。
 *
 * **为什么要有它**：本仓此前的缓存判据**全都**是「按同一份内存态再算一遍」——对「状态本身被就地
 * 改过」这类失效不敏感（`to-llm.ts` 的 `freezeMessage` 只挡住一部分形状）。dsh 的做法是每次请求
 * **从会话日志独立重建**一遍再与真发出去的比对，让**活跃内存态不能给自己背书**——原则是
 * 「模型可见 ⟺ 已持久引用」（dsh `.agents/notes/implemented/architecture/2026-07-05-reconstructable-requests.zh.md`）。
 *
 * **三处接缝**（设计和开关都是写死的，不在这里选）：
 * - 重建的材料：`EventLog` 暴露 `readonly file`（`session/event-log.ts:17`）⇒ `EventLog.restore(file)`
 *   拿一份**全新**日志再折一遍，不碰活跃内存态；
 * - 比对点：request step 里 `request` 已 dispatch、正要发出去（`agent/request-step.ts`）；
 * - 比 `messages.slice(1)`（去掉静态 system）——system 不在 fold 投影里（它走 `prompt/system` 事件）。
 *
 * **决策 7 之后这条比对可以是严格的**（`spec/system-prompt.md` 决策 7）：动态上下文块现在也是日志里的
 * `context/injected` 事件，折出来就在重建结果里 ⇒ **不需要剥掉它**——这正是决策 7 换来的性质之一
 * （此前块是每轮临时重建的、根本不在重建结果里，剥不剥都不对）。所以这条严格比对本身也是
 * 「块真的进了日志」的活体判据。
 *
 * **必须 opt-in**（`DALUO_INVARIANTS=1`，缺省关）：一次检查 = 一次全量 JSONL IO（restore + 全量重放），
 * 每请求一次 ⇒ 不能缺省开。dsh 那边同样是「被选用时才装」。
 *
 * **失败形态：fail loud**（抛错 + 精确 diff 摘要），不静默记一笔——「请求不可从日志重建」是硬信号
 * （模型看到过日志解释不了的内容），降级成一条告警就等于没测。
 */
import { EventLog } from '../session/event-log.ts'
import { foldToLlmMessages } from './to-llm.ts'
import { planToolImages, planUserImages } from './tool-images.ts'
import type { ChatMessage } from '../llm/client.ts'

/** 重建入参：`vision` 必须与 request step 喂给 `planToolImages` 的**同一个值**（否则图那条会假红）。 */
export interface RebuildOptions {
  /** 模型是否声明视觉（缺省 false = fail-closed，与 `planToolImages` 缺省一致）。 */
  vision?: boolean
}

/**
 * 从**会话日志文件**独立重建这一轮该发出去的消息（不含静态 system）。
 *
 * 全新 `EventLog.restore` + 纯投影（`foldToLlmMessages`）——**不读活跃内存态**，所以「内存里的
 * 状态被就地改过」在这条路上不存在。工具结果的图与用户附的图都按同一判据重算
 * （`planToolImages` / `planUserImages`，纯决策 + 读文件）——**两处漏一处就会假红**：真发出去的那份带了图、
 * 重建的这份没带，不变式会报一个根本不存在的漂移。
 */
export async function rebuildMessagesFromLog(
  file: string,
  opts: RebuildOptions = {},
): Promise<readonly ChatMessage[]> {
  const fresh = await EventLog.restore(file)
  const toolImages = await planToolImages(fresh.state, { vision: opts.vision === true })
  const userImages = await planUserImages(fresh.state, { vision: opts.vision === true })
  return foldToLlmMessages(fresh.state, toolImages, userImages)
}

/**
 * **请求协议自证**（`G2-64`）：不查日志、不做 IO，纯扫一遍**要发出去的那份消息**，问三件事：
 *
 * 1. **首条是 `system`**：静态提示必须在最前（有的 provider 直接要求第一条 system；
 *    我们自己也靠它把「不随历史变化的指令」钉在稳位置 —— 前缀缓存那条纪律的第一格）。
 * 2. **每条 `tool_call` 后面都有 tool 消息**（且在**下一条 assistant/user 之前**）：缺一条，
 *    OpenAI 兼容端就 400（「assistant 带 tool_calls 却没有 tool 结果」）—— 那一段对话再也发不出去。
 *    投影层会为「断头调用」补一条如实说明（见 `to-llm.ts`），所以这条检查同时也是那条补偿的判据。
 * 3. **没有孤儿 tool 消息**（`tool_call_id` 找不到对应的调用）：结果对不上调用 = 请求形状坏了。
 *
 * 返回一句人读的违规说明（合规 ⇒ `undefined`）。**纯函数**，所以「每请求都跑」是免费的。
 */
export function 请求协议违规(
  messages: readonly ChatMessage[],
  opts: { 要求首条system?: boolean } = {},
): string | undefined {
  // 「首条 system」只在拿到**整份**消息时才查（`assertRequestRebuildable` 的入参是 `slice(1)` ——
  // 那份本来就**不含**静态 system，拿它查这条会当场误报）
  const 首 = messages[0]
  if ((opts.要求首条system ?? true) && (首 === undefined || 首.role !== 'system')) {
    return `首条消息不是 system（实际 ${首?.role ?? '(空)'}）——静态提示必须在最前`
  }
  /** 当前「正在等结果」的那条 assistant 消息的 tool_call id 集合；遇到下一条 assistant/user 就清空。 */
  let 待结果: Set<string> | undefined
  const 见过的调用 = new Set<string>()
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i]!
    if (m.role === 'assistant') {
      if (待结果 !== undefined && 待结果.size > 0) {
        return `第 ${i + 1} 条 assistant 之前，上一条 assistant 的 tool_call 还缺 tool 结果：${[...待结果].join(', ')}`
      }
      待结果 = new Set()
      for (const tc of m.tool_calls ?? []) {
        待结果.add(tc.id)
        见过的调用.add(tc.id)
      }
      continue
    }
    if (m.role === 'tool') {
      if (!见过的调用.has(m.tool_call_id)) return `第 ${i + 1} 条 tool 消息的 tool_call_id 没有对应的调用：${m.tool_call_id}`
      待结果?.delete(m.tool_call_id)
      continue
    }
    // user / 其它角色：上一轮该结的账必须已结
    if (待结果 !== undefined && 待结果.size > 0) {
      return `第 ${i + 1} 条 ${m.role} 消息之前，上一条 assistant 的 tool_call 还缺 tool 结果：${[...待结果].join(', ')}`
    }
  }
  if (待结果 !== undefined && 待结果.size > 0) {
    return `末尾那条 assistant 的 tool_call 还缺 tool 结果：${[...待结果].join(', ')}`
  }
  return undefined
}

/** 一句话摘要（防超长单条消息把错误信息灌爆；stringify 失败也如实给点东西）。 */
function 摘要(value: unknown): string {
  let text: string
  try {
    text = JSON.stringify(value) ?? String(value)
  } catch {
    text = String(value)
  }
  return text.length > 240 ? `${text.slice(0, 240)}…（共 ${text.length} 字符）` : text
}

/**
 * **纯函数**：逐条 `JSON.stringify` 比对，返回**第一处差异**的一句话；相等 ⇒ `undefined`。
 *
 * 序号是**入参序列内**的 1-based 位置——调用方传的是 `request.messages.slice(1)`（去掉静态 system
 * 之后那一段），所以「第 1 条」= 第一条非 system 消息。条数不一致也算差异（并指出是哪一侧多出、
 * 多出来的那条长什么样）。
 */
export function requestInvariantViolation(
  sent: readonly ChatMessage[],
  rebuilt: readonly ChatMessage[],
): string | undefined {
  if (sent.length !== rebuilt.length) {
    const 多出的一侧 = sent.length > rebuilt.length ? '真发出去的' : '日志独立重建的'
    const 第一条多出 = Math.min(sent.length, rebuilt.length)
    const 那条 = sent.length > rebuilt.length ? sent[第一条多出] : rebuilt[第一条多出]
    return `条数不一致：真发出去 ${sent.length} 条，日志独立重建 ${rebuilt.length} 条`
      + `（从第 ${第一条多出 + 1} 条起「${多出的一侧}」多出，那一条是 ${摘要(那条)}）`
  }
  for (let i = 0; i < sent.length; i += 1) {
    const 发 = 摘要(sent[i])
    const 重建 = 摘要(rebuilt[i])
    if (发 !== 重建) return `第 ${i + 1} 条消息不一致：真发出去 ${发}；日志独立重建 ${重建}`
  }
  return undefined
}

export interface AssertRequestRebuildableInput extends RebuildOptions {
  /** 会话日志文件（`EventLog.file`）。 */
  file: string
  /** **真发出去的那一份**消息（`request.messages.slice(1)`，不含静态 system）。 */
  sent: readonly ChatMessage[]
}

/**
 * 独立重建 + 比对，不可重建就 **fail loud**（抛错，带精确 diff）。
 *
 * 不返回布尔、不返回告警：调用方**只有一条路**——本次请求出问题了必须立即可见。
 */
export async function assertRequestRebuildable(input: AssertRequestRebuildableInput): Promise<void> {
  // 先做**免费的**协议自证（`G2-64`），再做要 IO 的重建比对 —— 形状坏了就没必要读日志了
  const 形状 = 请求协议违规(input.sent, { 要求首条system: false })
  if (形状 !== undefined) {
    throw new Error(`请求协议自证失败（这一轮请求的形状违反 provider 协议）：${形状}`)
  }
  const rebuilt = await rebuildMessagesFromLog(input.file, input.vision === undefined ? {} : { vision: input.vision })
  const violation = requestInvariantViolation(input.sent, rebuilt)
  if (violation === undefined) return
  throw new Error(
    `请求不变式违规（这一轮请求不可从会话日志重建）：${violation}\n`
    + `  日志：${input.file}\n`
    + '  含义：模型这一轮看到的消息里，有日志解释不了的内容。典型成因是「就地改了派生历史」'
    + '——它正是把前缀缓存悄悄弄坏的那一类改动（前缀中间改一个词 ⇒ 命中 0，实测见 spec/llm-transport.md 演进3）。'
    + '改历史的唯一正路是往事件日志 append（fold 是纯函数，改日志 = 改下一轮的真值）。',
  )
}
