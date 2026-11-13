/**
 * Codex 驱动：`codex exec <task> --json --skip-git-repo-check --color never --ephemeral`。
 *
 * **为什么走 CLI 而不是 `codex app-server --stdio`**（DSH 选的是 app-server，JSON-RPC）：
 * ①本包运行时零依赖，也不该维护一条长连接的生命周期；②DSH 用 app-server 是为了**进程池**复用，
 * 一次性委派池化收益为零；③`codex exec` 就是用户手敲的那条命令，产品升级不需要本包跟版本。
 *
 * **一次性**：`--ephemeral` 让这次运行不落 session 文件。理由不是洁癖——本包的契约明写
 * 「不能续接」，可若会话还留在用户 `~/.codex/sessions` 里，下次他能在 Codex 里续上，那契约就是
 * 假的。这个 flag 也把本包的最低版本钉到 0.168.0（见 `detect.ts`：没实测过的版本不假装支持）。
 *
 * **原生设置是权威**（对齐 DSH）：不传 `-s/--sandbox`、不传 `--ignore-user-config`——沙箱策略与
 * 配置用用户自己的（要收紧就写 `args: ["-s", "read-only"]`，那是配置作者的选择，不替他默认）。
 * 与 Claude Code 那边不同：`codex exec` 本来就是非交互（审批默认 never），不需要像
 * `--permission-mode dontAsk` 那样强制关掉提示——它不会挂在一个没人能应答的确认上。
 *
 * **退出码不能用来判成败**（实测 0.168.0）：会被 `turn.failed` 否定，也会被警告打乱。
 * 唯一判据是终态事件 `turn.completed` / `turn.failed`。
 */
import { runExternal, type RunExternalResult, type TerminalOutcome } from './run.ts'

/** 一次 Codex 运行的全部输入（与 `ClaudeRunSpec` 同形，工具层据此按产品分派）。 */
export interface CodexRunSpec {
  /** 探测给的可执行名。 */
  readonly bin: string
  /** 自包含的任务文本（本次委派的全部内容）。 */
  readonly prompt: string
  /** 子进程工作目录 = 父会话工作目录。 */
  readonly cwd: string
  /** 产品原生模型名；省略 = 用用户自己的 Codex 设置。 */
  readonly model?: string | undefined
  /** 配置作者追加的原始参数（逃生口：`-s read-only` / `-c ...` 之类）。 */
  readonly extraArgs?: readonly string[] | undefined
  /** 已过白名单的 env。 */
  readonly env: Record<string, string>
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs: number
  readonly onActivity?: (() => void) | undefined
}

/**
 * 固定参数。**顺序与内容都是契约**：
 * - `exec` 子命令 + 任务作为**位置参数**（不是 stdin：stdin 流式读入在某些版本上会挂住）；
 * - `--json`：stdout 只出 JSONL；
 * - `--skip-git-repo-check`：任务的工作目录不保证是 git 仓库（`/tmp`、产物目录）；
 * - `--color never`：避免 ANSI 混进 JSONL 行（颜色在 auto 下由 tty 决定，而我们是管道）；
 * - `--ephemeral`：不落会话文件（见文件头）。
 */
export function codexArgv(spec: Pick<CodexRunSpec, 'prompt' | 'cwd' | 'model' | 'extraArgs'>): string[] {
  return [
    'exec', spec.prompt,
    '--json',
    '--skip-git-repo-check',
    '--color', 'never',
    '--ephemeral',
    // `-C` 与 spawn 的 cwd 同值：spawn 决定进程在哪跑，`-C` 决定 Codex 把哪当 workspace 根
    //（沙箱边界、相对路径都按它）——两者不同会让"在哪干活"出现两份答案。
    '-C', spec.cwd,
    ...(spec.model !== undefined ? ['-m', spec.model] : []),
    ...(spec.extraArgs ?? []),
  ]
}

/** 只取用到的那几个字段，其余（推理、命令执行、文件改动）一律不看。 */
interface CodexEvent {
  type?: unknown
  item?: { type?: unknown; text?: unknown }
  error?: { message?: unknown }
}

/**
 * 造一个**有状态**的终态解析器（`runExternal` 要的是逐行 `parseTerminal`）。
 *
 * 与 Claude 那边的纯函数不同：Codex 把答案和终态拆在两个事件里——`item.completed` 带
 * `agent_message.text`，`turn.completed` 只带 usage。所以必须先攒下最后一条 agent 消息，
 * 等 `turn.completed` 到了才能判成功。
 */
export function createCodexTerminalParser(): (line: string) => TerminalOutcome | undefined {
  let lastAnswer = ''
  return (line: string): TerminalOutcome | undefined => {
    let event: CodexEvent
    try {
      event = JSON.parse(line) as CodexEvent
    } catch {
      return undefined // 非 JSON 行：不是终态，也不是错误（与 Claude 那边的口径一致）
    }

    if (event.type === 'item.completed') {
      // 只认 agent_message。`item.completed{type:'error'}` **不能**当失败证据：
      // 实测 Codex 会把"配置里有没识别的字段"这种**警告**也发成 error item（用户 config.toml 里
      // 一个废弃键就够），照它判失败会把能跑的运行判成失败。
      if (event.item?.type === 'agent_message' && typeof event.item.text === 'string') lastAnswer = event.item.text
      return undefined
    }

    if (event.type === 'turn.completed') {
      if (lastAnswer.trim() === '') {
        // 产品说这一轮成了，却没有任何可交付文本 ⇒ 无效结果（不是"原因不明"）
        return { ok: false, failure: { category: 'invalid-result', detail: '轮次完成但没有任何回答正文' } }
      }
      return { ok: true, reply: lastAnswer }
    }

    if (event.type === 'turn.failed') {
      return { ok: false, failure: classifyCodexFailure(event.error?.message) }
    }

    return undefined
  }
}

/**
 * 把 `turn.failed.error.message` 映射到固定类别。
 *
 * 产品原文里会带 URL、请求 id、配置路径（实测："unexpected status 404 ... url: https://..."）——
 * 所以**原文一律丢弃**，只回固定类别与人话短语。要看原文就自己手敲一遍那条命令。
 */
export function classifyCodexFailure(message: unknown): { category: 'limit' | 'access-policy' | 'service' | 'transport' | 'product-error'; detail: string } {
  const text = typeof message === 'string' ? message.toLowerCase() : ''
  if (/\b401\b|\b403\b|unauthorized|invalid api key|forbidden|authentication|not logged in/.test(text)) {
    return { category: 'access-policy', detail: '认证或权限被拒绝' }
  }
  if (/\b429\b|rate limit|quota|usage limit|too many requests/.test(text)) {
    return { category: 'limit', detail: '额度或速率受限' }
  }
  if (/\b5\d\d\b|service unavailable|bad gateway|internal server error|overloaded/.test(text)) {
    return { category: 'service', detail: '上游服务出错' }
  }
  if (/econnrefused|enotfound|etimedout|econnreset|network|connection (refused|reset)|dns/.test(text)) {
    return { category: 'transport', detail: '网络连不上' }
  }
  return { category: 'product-error', detail: '产品自己报错' }
}

/**
 * 跑一次 Codex 子任务。
 *
 * `timeoutMs` 由调用方（插件）给：上限是**用户配的策略**，不是本函数的事。
 */
export async function runCodexCode(spec: CodexRunSpec): Promise<RunExternalResult> {
  return await runExternal({
    bin: spec.bin,
    argv: codexArgv(spec),
    cwd: spec.cwd,
    env: spec.env,
    signal: spec.signal,
    timeoutMs: spec.timeoutMs,
    onActivity: spec.onActivity,
    parseTerminal: createCodexTerminalParser(),
  })
}
