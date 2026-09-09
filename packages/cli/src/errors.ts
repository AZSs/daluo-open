/**
 * CLI 错误分类（spec/b1-cli.md）：顶层 catch 统一分类 → 可操作 hint + 稳定退出码（脚本可判）。
 * classifyCliError 纯函数（收 error，不碰 process）——注入可测。沿 error.cause 收集全部 message 再判定。
 */

export type CliErrorKind = 'config' | 'corrupt' | 'network' | 'timeout' | 'usage' | 'unknown'

export interface ClassifiedCliError {
  kind: CliErrorKind
  /** 稳定退出码：config=3 corrupt=4；usage=2（调用方直接打 usage）；network/timeout/unknown=1。 */
  exitCode: number
  hint?: string
}

/** 沿 cause 链收集全部 message（fetch 的 ECONNREFUSED 常在 cause 不在顶层 message）。 */
function collectMessages(error: unknown): string[] {
  const out: string[] = []
  let cur: unknown = error
  while (cur instanceof Error) {
    if (!out.includes(cur.message)) out.push(cur.message)
    cur = (cur as { cause?: unknown }).cause
  }
  return out
}

export function classifyCliError(error: unknown): ClassifiedCliError {
  const text = collectMessages(error).join('\n')
  const name = error instanceof Error ? error.name : ''
  const msg = error instanceof Error ? error.message : String(error)

  // config：LLM env schema（loadLlmConfig zod parse）缺/非法 DALUO_LLM_*
  if (text.includes('DALUO_LLM_')) {
    return {
      kind: 'config',
      exitCode: 3,
      hint: '在项目根 .env 或环境变量配 DALUO_LLM_BASE_URL / DALUO_LLM_API_KEY / DALUO_LLM_MODEL（见 spec/llm-transport.md）后重试。',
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
  // timeout：AbortError / 显式超时
  if (name === 'AbortError' || name === 'TimeoutError' || /timeout|timed out|aborted/i.test(text)) {
    return {
      kind: 'timeout',
      exitCode: 1,
      hint: '请求超时。可重试，或调大超时（环境 API_TIMEOUT_MS）。',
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
  return { kind: 'unknown', exitCode: 1, hint: msg }
}
