/**
 * CLI 错误分类（spec/b1-cli.md）：顶层 catch 统一分类 → 可操作 hint + 稳定退出码（脚本可判）。
 * classifyCliError 纯函数（收 error，不碰 process）——注入可测。沿 error.cause 收集全部 message 再判定。
 */

import type { RunStopReason } from '@daluo/core'
import { classifyLlmError, isLlmError, LlmResponseFormatError, LlmToolArgsError } from '@daluo/core/internal'

import { EXIT } from './exit-codes.ts'

export type CliErrorKind =
  | 'config'
  | 'corrupt'
  | 'network'
  | 'timeout'
  | 'interrupted'
  | 'usage'
  | 'unknown'
  // 2026-09-28 新增（spec/llm-errors.md 决策 6）：此前 429（限流）与 401/403（认证）都落 `unknown`
  // （**没有 hint**）。现在由 core 的分类表定类，给出可操作提示。**退出码仍是 1**（沿用「非 0 = 没干完」
  // 那一档）——脚本依赖的**稳定退出码契约不动**。
  | 'rate-limit'
  | 'auth'
  /**
   * **模型输出不可用**（2026-10-22，GitHub issue #5）：模型给出的 `tool_calls[].arguments` 不是合法 JSON
   * （长参数被截断时常见）。此前落 `unknown` ⇒ `retryable: false`，等于告诉宿主「放弃吧」——
   * 而这类失败**重新采样一次大概率就好**。与 `unknown` 的分界就是这条：知道是哪一类，且知道该怎么办。
   */
  | 'model-output'
  /**
   * **输出被 max_tokens 截断**（GitHub issue #9，`finish_reason=length`）。与 `model-output` 同一症状
   * （tool 参数是坏 JSON）但处置相反：那是「重采样大概率就好」（`retryable: true`），
   * 这是「同配置重跑还会在同一个位置断掉」（`retryable: false`，要调输出上限或分段）。
   * 合成一档就会让宿主对截断做无用自动重试——正是 issue 指出的「分不清」。
   */
  | 'truncated'

export interface ClassifiedCliError {
  kind: CliErrorKind
  /** 稳定退出码**档位**：见 `exit-codes.ts` 的 `EXIT` 码表（输入错误 42 / 轮数超限 53 / 配置 3 /
   * 日志损坏 4 / 用户中断 130 / 一般错误 1）。值只在码表里定义，这里不重复数字。 */
  exitCode: number
  /**
   * **宿主视角**的可重试性（2026-10-22 加，GitHub issue #3）：把 daluo 当子进程管的编排器据它决定
   * 「自动重试」还是「报给人」。取值只来自下面 `HOST_RETRYABLE` 那张表，**不在这里按 code 分支猜**。
   *
   * ⚠️ **与 core 的 `retryable` 不是同一个问题**（`llm/error-classify.ts:121-129`）：那边答的是
   * 「进程内**立刻**重发有没有用」——超时在那里是 `false`（fail fast，防卡循环）；这里答的是
   * 「宿主**换个时刻**拿同样输入再跑一次有没有机会成功」——超时是 `true`（CLI 的 hint 一直就写着
   * 「请求超时，可重试」）。两个语义都成立，但**不可互抄**：抄 core 会把"可重试"的提示和
   * 字段值说成相反的话，那正是本仓最忌的「同一件事两处各说一套」。
   */
  retryable: boolean
  /**
   * 用户可读的主信息（**覆盖** error.message）。缺省 undefined = 直接用 error.message。
   *
   * 为什么需要它：zod 的 ZodError.message 是一坨内部 JSON（`"code":"invalid_type"` 十余行），
   * 对用户毫无意义。这里把它转成人话（缺哪项、怎么配），对齐 claudecode 的错误文案常量思路。
   */
  message?: string
  hint?: string
}

/**
 * **宿主视角**的可重试性表（`ClassifiedCliError.retryable` 的唯一来源）。
 *
 * 为什么是 `Record<CliErrorKind, boolean>` 而不是在 8 个返回处各写一个字面量：新增一档时
 * **typecheck 当场报错**逼你表态——与 `STOP_REASON_EXIT_CODES` 同一个纪律（默认值会把新档
 * 静默归进某一侧，而"静默归错侧"正是这类表要防的事）。
 *
 * 取值理由（判据是「换个时刻重跑同一件事」）：
 * - `network` / `timeout` / `rate-limit`：**环境/上游的临时状态**，等一下大概率能成 ⇒ `true`；
 * - `auth` / `config`：**凭据或配置错**，重跑一百次也一样 ⇒ `false`（先改配置）；
 * - `corrupt`：日志坏了要人来处理，自动重试只会重复撞同一块坏数据 ⇒ `false`；
 * - `interrupted`：用户自己按的 Ctrl+C，自动重试等于对抗用户意图 ⇒ `false`；
 * - `usage`：命令行用法错 ⇒ `false`；
 * - `unknown`：**不知道就不敢自动重试**——无人值守的自动重试在未知错上会放大故障（保守侧）。
 */
export const HOST_RETRYABLE: Readonly<Record<CliErrorKind, boolean>> = {
  config: false,
  corrupt: false,
  network: true,
  timeout: true,
  interrupted: false,
  usage: false,
  unknown: false,
  'rate-limit': true,
  // 模型吐坏 JSON：重新采样（同一 prompt 再跑一次）大概率正常 ⇒ 与 network/timeout 同侧。
  // 注意它**不是** `unknown`：unknown 保守取 false（不知道就不敢自动重试），这条是知道该怎么办。
  'model-output': true,
  // 输出被截断（finish_reason=length）：换个时刻重跑**同样配置**会在同一个位置再断一次
  // —— 要改的是输出上限（maxTokens）或让它分段，不是重试。所以与 model-output 相反。
  truncated: false,
  auth: false,
}

/**
 * 把 zod 的 ZodError 转成用户可读文案（缺哪项 / 哪项非法）。
 *
 * 只认 zod 的 `issues` 结构（不 parse message 字符串）：ZodError 有 `issues: {path,message}[]`。
 * 返回 undefined = 不是 zod 错误（或无可读 issue），调用方回退原 message。
 */
function zodIssuesToUserMessage(error: unknown): string | undefined {
  const issues = (error as { issues?: unknown }).issues
  if (!Array.isArray(issues) || issues.length === 0) return undefined
  const missing: string[] = []
  const invalid: string[] = []
  /**
   * `custom` issue 的**可读文案**（`V-03` P2）：`superRefine` 写的是一句人话（如「缺 DALUO_LLM_API_KEY：
   * … 不是本机回环端点」），而旧实现只读 `issue.path`、把它归成「非法值 DALUO_LLM_API_KEY」——
   * 恰好把「没填」说成「填错了」。这里原样采用 message（并已由 env 侧去掉 baseUrl 的 userinfo）。
   */
  const custom: string[] = []
  for (const issue of issues as { path?: unknown[]; message?: unknown; code?: unknown }[]) {
    if (issue.code === 'custom' && typeof issue.message === 'string' && issue.message.trim() !== '') {
      custom.push(issue.message.trim())
      continue
    }
    const key = Array.isArray(issue.path) ? issue.path.join('.') : ''
    if (!key) continue
    // zod 的 code：invalid_type + received undefined = 没配；其余 = 配了但非法
    const isMissing = issue.code === 'invalid_type' && typeof issue.message === 'string' && issue.message.includes('received undefined')
    if (isMissing) missing.push(key)
    else invalid.push(key)
  }
  const parts: string[] = []
  if (missing.length > 0) parts.push(`未配置 ${missing.join(' / ')}`)
  if (invalid.length > 0) parts.push(`非法值 ${invalid.join(' / ')}`)
  if (custom.length > 0) parts.push(custom.join('；'))
  return parts.length > 0 ? `配置有误：${parts.join('；')}` : undefined
}

/**
 * 沿 cause 链收集全部 message（fetch 的 ECONNREFUSED 常在 cause 不在顶层 message）。
 *
 * **必须防环**：`Error.cause` 可以是任意值，自引用（`e.cause = e`）或环状链会让朴素 while 死循环
 * ——daluo 自审自身代码时实测（真实输入，非臆测）。用 seen 集合 + 深度上限双保险。
 */
const MAX_CAUSE_DEPTH = 10

function collectMessages(error: unknown): string[] {
  const out: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = error
  let depth = 0
  while (cur instanceof Error && depth < MAX_CAUSE_DEPTH) {
    if (seen.has(cur)) break // 环（含自引用）
    seen.add(cur)
    if (!out.includes(cur.message)) out.push(cur.message)
    cur = (cur as { cause?: unknown }).cause
    depth += 1
  }
  return out
}

/**
 * 命令行**用法错**（缺命令 / 缺 prompt / 带值选项缺值 / 参数值非法）。
 *
 * 为什么要一个类，而不是各分支 `console.error` + `process.exit(EXIT.input)`：那些分支**绕过了分类器**，
 * 于是 `--output-format json` 下拼错档位（`bogus`）时 stdout 一个字节都没有 —— 宿主（把 daluo 当子进程）
 * 只能去 regex stderr，而 `spec/cli-structured-output.md` §6 的契约本该覆盖所有失败。
 * 抛它 ⇒ 顶层 `catch` 统一出 `{"type":"error","code":"usage",…}` + 退出码 42。
 */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CliUsageError'
  }
}

/** 分类本体：命中哪一档、退出码、人话与 hint（`retryable` 由外层按表补，见 `HOST_RETRYABLE`）。 */
function classifyKind(error: unknown): Omit<ClassifiedCliError, 'retryable'> {
  const text = collectMessages(error).join('\n')
  const name = error instanceof Error ? error.name : ''
  const msg = error instanceof Error ? error.message : String(error)

  // usage：命令行用法错。**必须排在最前**——它的 message 里可能带用户自己敲的任意字样
  // （比如把一个路径写成 `DALUO_LLM_xxx`），按文案匹配会被下一条误认成 config 错。
  if (error instanceof CliUsageError) {
    return { kind: 'usage', exitCode: EXIT.input }
  }
  // 结构化输出开关的搭配错（2026-10-22）：开了 `response_format` 但 prompt 里没有 json 字样
  // ⇒ 上游必 400。**必须排在下面那条文案匹配之前**——它的 message 里带着 `DALUO_LLM_RESPONSE_FORMAT`
  // 这个名字，落进「缺 DALUO_LLM_* 配置」那支会给出「配 BASE_URL/API_KEY/MODEL 三项」的误导 hint。
  if (error instanceof LlmResponseFormatError) {
    return {
      kind: 'config',
      exitCode: EXIT.config,
      hint: '把 DALUO_LLM_RESPONSE_FORMAT（或设置 llm.responseFormat）设回 off，或在 prompt 里说明希望的 JSON 形状。',
    }
  }
  // config：LLM env schema（loadLlmConfig zod parse）缺/非法 DALUO_LLM_*
  if (text.includes('DALUO_LLM_')) {
    const userMessage = zodIssuesToUserMessage(error)
    return {
      kind: 'config',
      exitCode: EXIT.config,
      ...(userMessage ? { message: userMessage } : {}),
      hint: '配 DALUO_LLM_BASE_URL / DALUO_LLM_API_KEY / DALUO_LLM_MODEL 三项：放进项目根 .env、环境变量，或运行 `daluo config` 写入用户级配置（见 README「配置」）。本机 endpoint（Ollama 等，baseUrl 为 localhost / 127.0.0.1 / [::1]）可不填 key。',
    }
  }
  // corrupt：会话/记忆日志损坏或版本过高（EventLog/loadEvents restore throw）
  if (/corrupt session log|corrupt memory log|format version|需升级以读取/.test(text)) {
    return {
      kind: 'corrupt',
      exitCode: EXIT.corrupt,
      hint: '日志文件损坏或版本过高。可忽略（重新 run/chat）或删除对应 .jsonl 重建——见 daluo ls 标注 [corrupt]。',
    }
  }
  // LLM 错误的**类型化判决**（spec/llm-errors.md 决策 6）：判定源是 core 的那张分类表，类名与文案退居「输入」。
  // **必须先过 `isLlmError` 门**：分类表的兜底分支把「其余」当**传输层网络错**，而那条件启发式只在传输层内
  // 成立；本函数收到的是**任意**错误（fs / zod / 业务）——盲信类别会把未知错误判成网络错、提示「检查网络」。
  const 判决 = isLlmError(error) ? classifyLlmError(error) : undefined

  // interrupted：用户主动中断（Ctrl-C → AbortController.abort('user-interrupt')；或任何 AbortError）。
  // **必须与 timeout 分开**：中断是用户意图，提示「可重试」是误导（自审 #4）。
  const isUserInterrupt = 判决?.category === 'aborted' || /user-interrupt/.test(text) || /This operation was aborted/i.test(text)
  if (isUserInterrupt) {
    return { kind: 'interrupted', exitCode: EXIT.interrupted } // 128 + SIGINT，shell 惯例
  }
  // timeout：分类表判 `timeout`（本仓的 `LlmTimeoutError`：整体超时 / 流式 idle watchdog）。
  // 历史上这条靠「类名 + 文案正则」猜，而流式 idle watchdog 的原文「idle 超过 Xms 无数据（watchdog）」
  // 一个 timeout 字样都没有 ⇒ 落到 `unknown`（退出码仍是 1，但 kind 与 hint 全错，用户看不到「可重试」）；
  // 2026-09-21 改成「按类名认」，本片再进一步：**由分类表定类**。
  // 文案匹配留作兜底：Node/undici 的 `TimeoutError` 与本仓之外的超时仍认得出。
  // **不含 AbortError**：那可能是用户中断（见上一条），两条语义必须分开。
  if (判决?.category === 'timeout' || name === 'TimeoutError' || /timeout|timed out/i.test(text)) {
    return {
      kind: 'timeout',
      exitCode: EXIT.error,
      hint: '请求超时，可重试。若持续超时，检查网络到 DALUO_LLM_BASE_URL 的连通性。',
    }
  }
  // truncated：`finish_reason=length` 下的坏 tool 参数（issue #9）。判定源仍是 core 那张表
  // （`LlmToolArgsError.finishReason`），这里只负责成「宿主看得懂的档 + 可操作 hint」。
  if (判决?.category === 'truncated') {
    const 工具 = error instanceof LlmToolArgsError && error.toolName !== undefined ? `（工具 ${error.toolName} 的参数不完整）` : ''
    return {
      kind: 'truncated',
      exitCode: EXIT.error,
      message: `模型输出被 max_tokens 截断${工具}`,
      hint: '输出到上限就断了：调大输出上限（设置 llm.maxTokens 或 DALUO_LLM_MAX_TOKENS），或让它分段输出；'
        + '同配置重跑大概率还会在同一个位置截断。',
    }
  }
  // model-output：模型吐了非法工具参数（issue #5）。**必须按类型认，不能按文案**——
  // 兜底会把普通 Error 归进网络错（`classifyLlmError` 的启发式），那会给「检查网络」的误导 hint。
  if (error instanceof LlmToolArgsError) {
    return {
      kind: 'model-output',
      exitCode: EXIT.error,
      message: `模型输出的工具参数不是合法 JSON${error.toolName === undefined ? '' : `（工具 ${error.toolName}）`}`,
      hint: '模型采样异常（工具参数被截断/不合法）：重跑一次通常就好；长参数工具建议缩短单次参数，或换更稳的模型。',
    }
  }
  // rate-limit：429。此前落 `unknown`（无 hint）——限流是可操作的（等一等 / 查额度），不该没提示。
  if (判决?.category === 'rate-limit') {
    return {
      kind: 'rate-limit',
      exitCode: EXIT.error,
      hint: '上游限流（429）：稍等重发；持续出现先查额度/余额，或换更轻的模型（DALUO_LLM_MODEL）。',
    }
  }
  // auth：401/403。此前落 `unknown`（无 hint）——凭据问题最需要明确指向。
  if (判决?.category === 'auth') {
    return {
      kind: 'auth',
      exitCode: EXIT.error,
      hint: '认证失败（401/403）：检查 DALUO_LLM_API_KEY 是否有效，以及与 DALUO_LLM_BASE_URL 是否同一个服务。',
    }
  }
  // network：分类表判 `network`（传输层）或文案兜底（`fetch failed` / 连接类）
  if (判决?.category === 'network' || /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|network|connect/i.test(text)) {
    return {
      kind: 'network',
      exitCode: EXIT.error,
      hint: '网络/连接失败。检查网络与 DALUO_LLM_BASE_URL。',
    }
  }
  // hint 不重复 message——否则输出「daluo: X」+「提示：X」同一句打两遍（自审 #9）
  return { kind: 'unknown', exitCode: EXIT.error }
}

/**
 * 分类的唯一出口：本体的结果 + 表里的 `retryable`。
 *
 * **薄壳是有意的**：宿主侧字段（`retryable`）集中在一张表里，分类本体（8 档判据）保持原样——
 * 两者改动的原因不同（前者随宿主需求变，后者随错误形态变），分开才能各自单测。
 */
export function classifyCliError(error: unknown): ClassifiedCliError {
  const 本体 = classifyKind(error)
  return { ...本体, retryable: HOST_RETRYABLE[本体.kind] }
}

/**
 * **终态 ⇒ 退出码**：run 收了尾但「没干完」也要非 0。
 *
 * 口径来自上游实读（claudecode，本仓指定的教材；不按记忆、逐行取源）：
 * - `src/cli/print.ts:965` 一行定码——`gracefulShutdownSync(lastMessage?.type === 'result'
 *   && lastMessage?.is_error ? 1 : 0)`：退出码由**终态**（result 的 `is_error`）决定，
 *   而不是「进程有没有崩」；
 * - `is_error: true` 覆盖三种终态：`error_max_turns`（`src/QueryEngine.ts:853`）、
 *   `error_max_budget_usd`、`error_during_execution`（`src/QueryEngine.ts:1085`，
 *   由 `isResultSuccessful`（`src/utils/queryHelpers.ts:56`）判「终态是否有效」）。
 * ⇒ **「没干完」（轮次/预算耗尽）在上游就是非 0。** 子运行（子代理）里发生的失败若被模型吸收、
 * 且整轮以有效终态收尾，上游仍是 0——判的是**终态**，不是「过程中有没有报过错」。
 *
 * daluo 的对应物是结构化的 `RunStopReason`（即上游 `result.subtype` 的位置）。表里唯一算成功的档是
 * `plan-submitted`：它是「已交计划」这种**有意收尾**（spec/plan-mode.md），不是被截断。
 *
 * **这张表是穷尽的**（`Record<RunStopReason, number>`）：将来加一档新 stopReason 而不到这里站队，
 * `npm run typecheck` 当场报错——「新档必须显式表态」不靠自觉。（之所以这么设计：默认值会把新档
 * **静默**归进某一侧，而漏报失败正是这条要防的事。）
 *
 * 码值：除 `budget-turns` **单列成 `53`**（G9-03，对齐 gemini-cli headless 的「超出轮数限制」）外，
 * 其余「没干完」的档一律走通用失败 `1`（与 `network`/`timeout`/`unknown` 同档）——CI 判「非 0」即可，
 * 需要更细分支时才认 `53`。
 */
export const STOP_REASON_EXIT_CODES: Readonly<Record<RunStopReason, number>> = {
  // 有意收尾：计划已提交（`exit_plan_mode` 结束回合）——**成功**，不是异常停
  'plan-submitted': EXIT.ok,
  // 有意收尾：回合让出等待后台任务（`P2`）——**成功**收尾，宿主按 stopReason 决定何时继续
  waiting: EXIT.ok,
  // 「超出轮数限制」单列（G9-03）：脚本要能把它与「网络挂了」那种通用失败分开。
  'budget-turns': EXIT.turnLimit,
  // 用户中断（`aborted`）：语义与 `EXIT.interrupted`（128+SIGINT）同一档——按了停不是「它坏了」。
  // 改前这一档根本不存在（run 被中断时 stopReason 是 undefined），CLI 各入口靠自己的 signal 兜；
  // 现在核心产物自证了，退出码也跟上（2026-12-04，外部审计 `agent-loop.md`）。
  aborted: EXIT.interrupted,
  // 以下都是「这次没干完」，但没有更细的对外契约 ⇒ 统一走通用失败档
  'budget-tokens': EXIT.error,
  // 成本上限（G7-31）同样归「没干完」的通用档：没有更细的对外契约，未来要单列再加。
  'budget-cost': EXIT.error,
  'budget-time': EXIT.error,
  'goal-incomplete': EXIT.error,
  'verification-missing': EXIT.error,
  'denial-loop': EXIT.error,
  'repeat-loop': EXIT.error,
  'plan-unconverged': EXIT.error,
  'compaction-failed': EXIT.error,
  // 结果未知未确认（P0-2）：同样是「没干完」，脚本据 structured stopReason 分辨具体原因
  'unknown-outcome': EXIT.error,
}

/** `daluo run` 收尾时的退出码：没有 stopReason（正常跑完）= 0，其余查穷尽表。 */
export function exitCodeForStopReason(stopReason: RunStopReason | undefined): number {
  return stopReason === undefined ? 0 : STOP_REASON_EXIT_CODES[stopReason]
}
