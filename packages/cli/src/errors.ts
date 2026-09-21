/**
 * CLI 错误分类（spec/b1-cli.md）：顶层 catch 统一分类 → 可操作 hint + 稳定退出码（脚本可判）。
 * classifyCliError 纯函数（收 error，不碰 process）——注入可测。沿 error.cause 收集全部 message 再判定。
 */

export type CliErrorKind = 'config' | 'corrupt' | 'network' | 'timeout' | 'interrupted' | 'usage' | 'unknown'

export interface ClassifiedCliError {
  kind: CliErrorKind
  /** 稳定退出码：config=3 corrupt=4；usage=2（调用方直接打 usage）；interrupted=130（128+SIGINT）；network/timeout/unknown=1。 */
  exitCode: number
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
  for (const issue of issues as { path?: unknown[]; message?: unknown; code?: unknown }[]) {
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

export function classifyCliError(error: unknown): ClassifiedCliError {
  const text = collectMessages(error).join('\n')
  const name = error instanceof Error ? error.name : ''
  const msg = error instanceof Error ? error.message : String(error)

  // config：LLM env schema（loadLlmConfig zod parse）缺/非法 DALUO_LLM_*
  if (text.includes('DALUO_LLM_')) {
    const userMessage = zodIssuesToUserMessage(error)
    return {
      kind: 'config',
      exitCode: 3,
      ...(userMessage ? { message: userMessage } : {}),
      hint: '配 DALUO_LLM_BASE_URL / DALUO_LLM_API_KEY / DALUO_LLM_MODEL 三项：放进项目根 .env、环境变量，或运行 `daluo config` 写入用户级配置（见 README「配置」）。',
    }
  }
  // corrupt：会话/记忆日志损坏或版本过高（EventLog/loadEvents restore throw）
  if (/corrupt session log|corrupt memory log|format version|需升级以读取/.test(text)) {
    return {
      kind: 'corrupt',
      exitCode: 4,
      hint: '日志文件损坏或版本过高。可忽略（重新 run/chat）或删除对应 .jsonl 重建——见 daluo ls 标注 [corrupt]。',
    }
  }
  // interrupted：用户主动中断（Ctrl-C → AbortController.abort('user-interrupt')）。
  // **必须与 timeout 分开**：中断是用户意图，提示「可重试」是误导（自审 #4）。
  const isUserInterrupt = /user-interrupt/.test(text) || /This operation was aborted/i.test(text)
  if (isUserInterrupt) {
    return { kind: 'interrupted', exitCode: 130 } // 130 = 128 + SIGINT，shell 惯例
  }
  // timeout：显式超时。**按类名认**——`LlmTimeoutError` 是本仓传输层的超时类（`core/llm/retry.ts:34`），
  // 而靠文案会漏：流式 idle watchdog 的原文是「idle 超过 Xms 无数据（watchdog）」，一个 timeout 字样
  // 都没有 ⇒ 落到 `unknown`（退出码仍是 1，但 kind 与 hint 全错，用户看不到「可重试」）。
  // 2026-09-21 查 2026-09-14 那条「致命错误仍 exit 0」的 TODO 时发现并修。
  // 文案匹配留作兜底：Node/undici 的 `TimeoutError` 与本仓之外的超时仍认得出。
  // **不含 AbortError**：那可能是用户中断（见上一条），两条语义必须分开。
  if (name === 'LlmTimeoutError' || name === 'TimeoutError' || /timeout|timed out/i.test(text)) {
    return {
      kind: 'timeout',
      exitCode: 1,
      hint: '请求超时，可重试。若持续超时，检查网络到 DALUO_LLM_BASE_URL 的连通性。',
    }
  }
  // network：fetch 失败 / 连接
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|network|connect/i.test(text)) {
    return {
      kind: 'network',
      exitCode: 1,
      hint: '网络/连接失败。检查网络与 DALUO_LLM_BASE_URL。',
    }
  }
  // hint 不重复 message——否则输出「daluo: X」+「提示：X」同一句打两遍（自审 #9）
  return { kind: 'unknown', exitCode: 1 }
}
