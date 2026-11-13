/**
 * Claude Code 驱动：`claude -p <task> --output-format stream-json --verbose --permission-mode dontAsk`。
 *
 * **为什么走 CLI 而不是 `@anthropic-ai/claude-agent-sdk`**（DSH 选的是 SDK）：
 * ①本包是插件包，**运行时零依赖**（`packages/plugin-codewave-gateway/src/index.ts:17-18`），
 * 引 SDK 就破了这条；②DSH 用 SDK 的一半理由是把真实 CLI 进程挂到**共享 subprocess owner** 上
 * （它的 managed-range 逐级终止）——大罗这边的进程生命周期由工具调用本身拥有，不需要那个 owner；
 * ③SDK 会把 CLI 的启动细节（`settingSources` 等）包一层，而我们要的恰恰是"跟用户手敲同一条命令"。
 *
 * **`--verbose` 不是可有可无**：`--output-format stream-json` 在 `--print` 下不带它直接报错退出
 * （实测 2.1.220：`When using --print, --output-format=stream-json requires --verbose`）。
 *
 * **原生设置是权威**（对齐 DSH）：不加 `--bare`、不改 `settingSources`，用户自己的 CLAUDE.md、
 * hooks、MCP、skills、agents 照常生效。代价必须明说：这些都会计入子任务的输入 token
 * （实测一次两字问答 input 28 万 token）——所以插件配置给了 `extraArgs` 逃生口，例如
 * `["--strict-mcp-config"]`。
 */
import { runExternal, type RunExternalResult, type TerminalOutcome } from './run.ts'

/** 一次 Claude Code 运行的全部输入。 */
export interface ClaudeRunSpec {
  /** 探测给的可执行名。 */
  readonly bin: string
  /** 自包含的任务文本（本次委派的全部内容）。 */
  readonly prompt: string
  /** 子进程工作目录 = 父会话工作目录。 */
  readonly cwd: string
  /** 产品原生模型名；省略 = 用用户自己的 Claude 设置。 */
  readonly model?: string | undefined
  /** 配置作者追加的原始参数（逃生口：`--strict-mcp-config` 之类）。 */
  readonly extraArgs?: readonly string[] | undefined
  /** 已过白名单的 env。 */
  readonly env: Record<string, string>
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs: number
  readonly onActivity?: (() => void) | undefined
}

/**
 * 固定参数。**顺序与内容都是契约**：
 * - `dontAsk`：非交互，未授权操作**直接拒绝**而不是弹提示（没人能应答）。
 * - 不传 `--dangerously-skip-permissions` / `--allow-dangerously-skip-permissions`：
 *   那两件只能由用户在自己的设置里开，插件不替用户开。
 */
export function claudeArgv(spec: Pick<ClaudeRunSpec, 'prompt' | 'model' | 'extraArgs'>): string[] {
  return [
    '-p', spec.prompt,
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', 'dontAsk',
    ...(spec.model !== undefined ? ['--model', spec.model] : []),
    ...(spec.extraArgs ?? []),
  ]
}

/** `type: "result"` 那一行是唯一的终态。 */
interface ClaudeResultLine {
  type?: unknown
  subtype?: unknown
  is_error?: unknown
  result?: unknown
  api_error_status?: unknown
}

/**
 * 解析一行 stream-json。**只有 `type === 'result'` 的行算终态**；其余（`system` / `assistant` /
 * `user` / `stream_event`）一律返回 `undefined`——它们含推理与工具活动，按纪律不进父会话。
 *
 * 成功判定照 DSH 的严口径：`subtype === 'success'` **且** `is_error === false` **且** `result`
 * 是非空白字符串。少任何一条都算失败，不拿"看起来像答案"的中间文本充数。
 */
export function parseClaudeLine(line: string): TerminalOutcome | undefined {
  let parsed: ClaudeResultLine
  try {
    parsed = JSON.parse(line) as ClaudeResultLine
  } catch {
    return undefined // 非 JSON 行（产品在某些版本会往 stdout 打日志）——不是终态，也不是错误。
  }
  if (parsed.type !== 'result') return undefined

  const ok = parsed.subtype === 'success' && parsed.is_error === false && typeof parsed.result === 'string' && parsed.result.trim() !== ''
  if (ok) return { ok: true, reply: parsed.result as string }

  return {
    ok: false,
    failure: { category: classifyClaudeFailure(parsed), detail: subtypeLabel(parsed.subtype) },
  }
}

/** 把产品的终态字段映射到固定类别。**只读固定字段**，不解析自由文本。 */
function classifyClaudeFailure(parsed: ClaudeResultLine): 'limit' | 'access-policy' | 'service' | 'product-error' | 'invalid-result' {
  const status = typeof parsed.api_error_status === 'number' ? parsed.api_error_status : undefined
  if (status === 401 || status === 403) return 'access-policy'
  if (status === 429) return 'limit'
  if (status !== undefined && status >= 500) return 'service'

  const subtype = typeof parsed.subtype === 'string' ? parsed.subtype : ''
  if (subtype.includes('max_turns') || subtype.includes('budget') || subtype.includes('limit')) return 'limit'
  if (subtype.includes('permission') || subtype.includes('denied')) return 'access-policy'
  // `success` 但答案空白：产品说成了，可没有任何可交付的文本——那是无效结果，不是失败原因不明。
  if (parsed.subtype === 'success') return 'invalid-result'
  return 'product-error'
}

function subtypeLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? `subtype=${value}` : undefined
}

/**
 * 跑一次 Claude Code 子任务。
 *
 * `timeoutMs` 由调用方（插件）给：一次委派可能跑几十分钟，上限是**用户配的策略**不是本函数的事。
 */
export async function runClaudeCode(spec: ClaudeRunSpec): Promise<RunExternalResult> {
  return await runExternal({
    bin: spec.bin,
    argv: claudeArgv(spec),
    cwd: spec.cwd,
    env: spec.env,
    signal: spec.signal,
    timeoutMs: spec.timeoutMs,
    onActivity: spec.onActivity,
    parseTerminal: parseClaudeLine,
  })
}
