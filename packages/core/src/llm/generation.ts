/**
 * **请求体生成参数**（`spec/llm-transport.md`「请求体生成参数」演进节 + 演进「response_format 开关」）。
 *
 * 2026-10-22 从 `client.ts` 拆出：那里已顶到源码预算红线（800 行），而这一族是**纯函数**——
 * 「调用级 > 配置级」的逐键合并、线上键映射、结构化输出档的决策。它们只依赖 `LlmGenerationParams`
 * 一个类型（`messagesMentionJson` 连它都不依赖），搬出来零耦合，`client.ts` 只留网络层。
 *
 * 为什么单独成文件而不是塞进 `env.ts`：`env.ts` 是**配置解析**（进程 env → LlmConfig），这里
 * 是**发请求前的合成**（调用意图 × 配置 → 线上键）。两件事的输入不同、判据也不同。
 *
 * 类型上零依赖是刻意的：`messagesMentionJson` 只描述「它要访问的形状」而不是 import `ChatMessage`
 * ——否则本文件与 `client.ts` 会互相 import（虽然有 `type` 兜着能过，但读的人会以为有运行时循环）。
 */
import type { LlmGenerationParams } from './env.ts'

/**
 * 生成参数的**三级取**：调用级 > 配置级 > 不发（spec/llm-transport.md「请求体生成参数」演进节，`G7-03`）。
 *
 * **逐键**合并，不是整体替换：调用级只给 `temperature` 时，配置级的 `maxTokens` 仍要生效
 * （整对象替换会让它静默消失，而「调用点只想改温度」是最常见的用法）。两侧都没给 ⇒ `undefined`。
 *
 * 放在本文件末尾是**刻意的**：本文件有 11 处活 `file:line` 引用，新增一律追加在类闭合之后，
 * 引用（最大行号 564）一行都不位移。`fetchOnce` 里的调用靠**函数声明提升**生效。
 */
export function mergeGeneration(
  call: LlmGenerationParams | undefined,
  fromConfig: Pick<LlmGenerationParams, 'maxTokens' | 'temperature'> | undefined,
): LlmGenerationParams | undefined {
  if (call === undefined && fromConfig === undefined) return undefined
  const maxTokens = call?.maxTokens ?? fromConfig?.maxTokens
  const temperature = call?.temperature ?? fromConfig?.temperature
  const out: LlmGenerationParams = {}
  if (maxTokens !== undefined) out.maxTokens = maxTokens
  if (temperature !== undefined) out.temperature = temperature
  if (call?.toolChoice !== undefined) out.toolChoice = call.toolChoice
  // 结构化要求只有**调用级**（配置面那一半走 `responseFormatMode`，见 `resolveResponseFormat`）
  if (call?.responseFormat !== undefined) out.responseFormat = call.responseFormat
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * 生成参数 → **线上键**（snake_case，与协议同名）。判「设没设」一律 `!== undefined`，
 * **不用真值判断**：`temperature: 0` 是有意义的值（确定性），被真值判断吞掉就等于这个参数不存在。
 * 一个都没设 ⇒ 空对象：调用方展开后**不新增任何键**，与「没说要」在线上完全等价。
 */
export function generationBodyKeys(params: LlmGenerationParams | undefined): Record<string, unknown> {
  if (params === undefined) return {}
  return {
    ...(params.maxTokens !== undefined ? { max_tokens: params.maxTokens } : {}),
    ...(params.temperature !== undefined ? { temperature: params.temperature } : {}),
    ...(params.toolChoice !== undefined ? { tool_choice: params.toolChoice } : {}),
  }
}

/**
 * 配置面的**结构化输出档**（`DALUO_LLM_RESPONSE_FORMAT` / 设置 `llm.responseFormat`）。
 *
 * 三档的语义边界就是「谁有权决定发这个键」：
 * - `off`（未设或缺省）：**谁都不发**。它压过调用级要求——用户说关就关，调用方无权越界。
 * - `structured`：**调用方显式要才发**（`completeStructured` 那类「本来只要 JSON」的旁路）。
 *   主循环不显式要 ⇒ 一个字节都不变，助手正文仍是人话。
 * - `always`：**所有请求都发**，包括主循环的纯文本轮（代价：content 被强制成 JSON）。
 *
 * 为什么把「模式」与「调用级意图」分成两个入参而不是一个布尔：调用方知道「我这次要结构化」，
 * 但「用户愿不愿意让整个 run 的正文变成 JSON」只有配置知道——合成一个布尔迟早写反。
 */
export type LlmResponseFormatMode = 'off' | 'structured' | 'always'

/**
 * 算「这次请求到底发不发 `response_format`」（纯函数，判据直接喂它，不经过网络）。
 *
 * 返回 `undefined` = 不发这个键（**与改动前逐字等价**，不写 `type: 'text'` 之类的伪值——
 * 上游对未知取值的行为不该由我们猜）。
 */
export function resolveResponseFormat(
  mode: LlmResponseFormatMode | undefined,
  callLevel: 'json_object' | undefined,
): 'json_object' | undefined {
  if (mode === undefined || mode === 'off') return undefined
  if (mode === 'always') return 'json_object'
  return callLevel
}

/**
 * 本轮 messages 里**有没有出现过 `json` 字样**（大小写不敏感）。
 *
 * 为什么要有这道检查：DeepSeek 系对 `response_format` 有硬前置——prompt 里必须含 `json`
 * （实测原文 `Prompt must contain the word 'json'`），否则整个请求 400。而「在 system 里自动补一句」
 * 是**改用户的 prompt**（还会动缓存前缀），所以本仓的选择是**提前 fail loud**：
 * 与其让上游回一个语焉不详的 400，不如直接说清「你开了开关但 prompt 里没有 json」。
 *
 * 检查面是**所有 role 的文本**（system + user + assistant 正文 + tool 结果）：只要有一处提到就算过
 * ——上游的判据就是整份 prompt 里出现过这个词，我们照它的判据来，不自己发明更严的规则。
 */
export interface 可搜消息 {
  /**
   * 分段数组写成 `readonly unknown[]` 是**刻意的**：`ChatContentPart` 除了 `{type:'text', text}`
   * 还有 `{type:'image_url', image_url:{url}}`，写成 `{ text?: string }[]` 会让 `ChatMessage[]`
   * 结构上**不满足**本接口（image 成员没有 `text` 属性 ⇒ 整体不兼容）。这里只需要知道
   * 「它可能是个分段数组」，具体形状在下面就地窄化——零依赖的代价就是这一处 cast。
   */
  content?: string | null | readonly unknown[]
  tool_calls?: { function: { arguments: string } }[]
}

export function messagesMentionJson(messages: readonly 可搜消息[]): boolean {
  const 命中 = (s: string | null | undefined): boolean => typeof s === 'string' && /json/i.test(s)
  for (const m of messages) {
    if (typeof m.content === 'string' && 命中(m.content)) return true
    if (Array.isArray(m.content) && m.content.some((p) => 命中((p as { text?: string }).text))) return true
    // 工具调用参数也是 prompt 的一部分（回传时整段发给上游）
    const calls = m.tool_calls
    if (calls?.some((c) => 命中(c.function.arguments)) === true) return true
  }
  return false
}

