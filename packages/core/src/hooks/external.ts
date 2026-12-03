/**
 * 外部命令 hook（`spec/external-hooks.md`，`P1-70`）：让**用户的 shell 脚本**参与工具调用，
 * 与进程内的 cordis 决策点（`decision-points.ts`）是同一批点的两种实现。
 *
 * 三条口径（都在 spec 里，这里只重复最容易写错的地方）：
 *
 * ①**裁定必须在返回前定下来**：hook 是 spawn 出来的进程，超时到点 `SIGKILL`（不先 `SIGTERM`——
 *   hook 常是 shell 包着子进程，TERM 不保证传递），stdout 有上限（话痨 hook 不该吃掉内存）。
 *   这两件事都不许"先回来再说"：一次工具调用的裁定若晚于结果，等于没有裁定。
 *
 * ②**deny 只能收紧**：`decision: "allow"` 在本仓**不作为放行**（与参考实现的分歧，spec 决策 3）。
 *   外部 hook 排在 `dispatchPreExecute` 的水位线最前，它的 `updated_input` 之后**仍过 policy**
 *   （`dispatchPreExecute` 的调用方会拿改后的 input 走 waterfall）——没有这条，改写入参
 *   就是绕过权限的后门。
 *
 * ③**失败与拦截是两件事**：脚本崩了（退出码非 0 非 2）不等于它说"不行"，缺省按 `失败策略: open`
 *   放过去、把失败原因如实带出；`exit 2` 才是用户明示的 block（`stderr` 当原因）。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { inlineElide } from '../agent/tool-result-budget.ts'
import { resolveToolName } from '../agent/tool-aliases.ts'

/** 一条 hook 的缺省超时。够跑 lint/格式化，又短到用户不会以为「卡住了」。 */
export const DEFAULT_HOOK_TIMEOUT_MS = 10_000
/** 超时上界：再长就不该挂在一次工具调用上（该走后台任务）。 */
export const MAX_HOOK_TIMEOUT_MS = 120_000
/** 超时下界：低于这个值的 hook 没有意义（spawn 本身就要几毫秒）。 */
export const MIN_HOOK_TIMEOUT_MS = 100
/** stdout 收集上限。超了就 kill —— 裁定只需要一小段 JSON。 */
export const MAX_HOOK_STDOUT_CHARS = 1_000_000
/** stderr 只留前这么多个字符（它就是原因文本，不是载荷）。 */
const MAX_HOOK_STDERR_CHARS = 64_000
/** 追加进上下文的 hook 输出上限；超了中段截断并如实写省略量（复用结果预算那套尾注）。 */
export const MAX_HOOK_CONTEXT_CHARS = 8_000

/**
 * 装配层把「本进程的外部 hook 配置」放进 cordis 的 service 名（`ctx.provide(NAME, configs)`）。
 *
 * 为什么走 service 而不是函数参数穿透：`dispatchPreExecute` 在两处被调（首次判定 / 改后批准重检），
 * 再往下还有插件面——参数穿透会让每个中间层都多一个「跟我没关系但要传下去」的字段，而 service
 * 的缺省语义正好是「没配 = 不存在」⇒ 行为与加这个功能之前逐字相同（`plugin/ui.ts` 的先例）。
 */
export const EXTERNAL_HOOKS_SERVICE = 'externalHooks'

declare module '@daluo/cordis' {
  interface Context {
    /** 本进程的外部命令 hook（装配层 provide；缺省不存在）。 */
    externalHooks?: readonly ExternalHookConfig[]
  }
}

/**
 * 外部 hook 的事件面（`P1-j` 起 5 类；2026-11-20 补 `Stop`）：工具前后两个 + **会话起止**两个 +
 * **每次 run 收尾**的 `Stop`（与 claudecode 的 Stop 同位置：一次回答/一轮 run 结束时触发）。
 * （`UserPromptSubmit` 暂不做：本仓 prompt 注入有既有决策点，不在这条外部命令面上加第二套；
 * `SubagentStop` / `PreCompact` 尚未接线，见 `spec/external-hooks.md` 的缺项表。）
 */
export type ExternalHookEvent = 'PreToolUse' | 'PostToolUse' | 'SessionStart' | 'SessionEnd' | 'Stop' | 'SubagentStop' | 'PreCompact'
export const EXTERNAL_HOOK_EVENTS: readonly ExternalHookEvent[] = ['PreToolUse', 'PostToolUse', 'SessionStart', 'SessionEnd', 'Stop', 'SubagentStop', 'PreCompact']
const 事件闭集 = EXTERNAL_HOOK_EVENTS

export interface ExternalHookConfig {
  /** 挂在哪个点。 */
  事件: ExternalHookEvent
  /** 经 `/bin/sh -c` 执行；stdin 拿 JSON，stdout 回 JSON。 */
  命令: string
  /** 工具名匹配：`*` 通配、逗号分隔；省略（或空串）= 全部工具。**大小写敏感**（不猜）。 */
  匹配?: string
  超时ms?: number
  失败策略?: 'open' | 'closed'
}

/** 归一化的结果：能用的配置 + 丢了几条（脏配置不许让整个设置读不出来，但要能说出来）。 */
export interface NormalizedHooks {
  configs: ExternalHookConfig[]
  dropped: number
}

/**
 * 归一化用户配置：逐条判定，脏项丢并计数；数值域夹到边界（与 `settings-schema.ts` 的
 * 「越界夹到边界」同款），缺省值在这里补齐（缺省只写一处，别在消费方再猜一遍）。
 */
export function normalizeHookConfigs(原始: unknown): NormalizedHooks {
  if (!Array.isArray(原始)) return { configs: [], dropped: 0 }
  const configs: ExternalHookConfig[] = []
  let dropped = 0
  for (const 项 of 原始) {
    if (typeof 项 !== 'object' || 项 === null || Array.isArray(项)) { dropped++; continue }
    const o = 项 as Record<string, unknown>
    if (typeof o.命令 !== 'string' || o.命令.trim() === '') { dropped++; continue }
    if (typeof o.事件 !== 'string' || !事件闭集.includes(o.事件 as ExternalHookEvent)) { dropped++; continue }
    const 超时 = typeof o.超时ms === 'number' && Number.isFinite(o.超时ms)
      ? Math.min(MAX_HOOK_TIMEOUT_MS, Math.max(MIN_HOOK_TIMEOUT_MS, Math.round(o.超时ms)))
      : DEFAULT_HOOK_TIMEOUT_MS
    configs.push({
      事件: o.事件 as ExternalHookEvent,
      命令: o.命令,
      ...(typeof o.匹配 === 'string' ? { 匹配: o.匹配 } : {}),
      超时ms: 超时,
      失败策略: o.失败策略 === 'closed' ? 'closed' : 'open',
    })
  }
  return { configs, dropped }
}

/**
 * 工具名匹配（矩阵在 spec 的判据里）：省略/空串/`*` = 全部；否则按逗号列表逐项精确比。
 *
 * **大小写仍敏感**（不猜），但旧名要认：配置是用户手写的，改名（`write_file`→`write`）之后
 * 旧的 `预工具` 守卫不能静默失效——两侧都过同一套归一（旧名/别名/大小写）再比。
 */
export function matchesTool(匹配: string | undefined, toolName: string): boolean {
  const 表 = (匹配 ?? '').trim()
  if (表 === '' || 表 === '*') return true
  // **双向归一**（`T-05`）：配置侧写 `Write`/`write_file`、调用侧是 `write`，都算同一把工具；
  // 大小写仍是归一的一部分（不猜「编辑距离」那种模糊匹配），所以 `Writ` 不会命中。
  const 同一把 = (a: string, b: string): boolean =>
    a === b || resolveToolName(a, [b]) === b || resolveToolName(b, [a]) === a
  return 表.split(',').map((s) => s.trim()).filter(Boolean).some((项) => 同一把(项, toolName))
}

/**
 * **钩子身份**（`P1-j` 幂等回执的主键）：同一次「该发生的副作用」必须算出同一个 id，重放才能认出来。
 *
 * 组成：sessionId + 事件 + 命令指纹 + 工具身份（`toolCallId`/`toolName`）+ 可选 `seed`（会话钩子用）。
 * `命令指纹` 让同一个事件挂多条命令时各自独立（改了一条不该让另一条的回执失效）。
 */
export function hookIdOf(input: {
  sessionId?: string
  事件: ExternalHookEvent
  命令: string
  toolCallId?: string
  toolName?: string
  seed?: string
}): string {
  const 命令指纹 = createHash('sha256').update(input.命令).digest('hex')
  return createHash('sha256').update(JSON.stringify({
    sessionId: input.sessionId ?? null,
    event: input.事件,
    command: 命令指纹,
    toolCallId: input.toolCallId ?? null,
    toolName: input.toolName ?? null,
    seed: input.seed ?? null,
  })).digest('hex')
}

/** 回执 digest（`P1-j`）：这次 hook 产出的裁定/失败的指纹——落进 `hook/exec` 事件供审计与比对。 */
export function hookDigestOf(r: HookRunResult): string {
  return createHash('sha256').update(JSON.stringify({ verdict: r.verdict, failure: r.failure ?? null, timedOut: r.timedOut ?? false })).digest('hex')
}

/**
 * **幂等回执的读/写面**（`P1-j`，spec/external-hooks.md 演进）：由 session 层提供（事件日志支撑），
 * 本模块只负责「开跑前查、跑完记」。三态：
 * - `done` = 这条副作用**已经发生过**（重放/重跑时**不再执行**，也不重复应用改写）；
 * - `intent` = 上次**开始过但没落回执**（进程崩在中间）⇒ 结果未知，**同样不重跑**（宁可少做一次，
 *   不可做两次——外部副作用不可逆）；按 `失败策略` 决定是放过（open，如实留痕）还是拦下（closed）；
 * - `undefined` = 没发生过，正常执行。
 */
export interface HookReceipts {
  查(hookId: string): 'done' | 'intent' | undefined
  /** 追加一条回执（`phase:'intent'` 在 spawn 前、`'done'` 带 digest 在后）。 */
  记(hookId: string, phase: 'intent' | 'done', info: { 事件: ExternalHookEvent; digest?: string }): Promise<void>
}

/** hook 能表达的三件事（`allow` 故意不在其中——见文件头②）。 */
export interface HookVerdict {
  decision?: 'deny'
  reason?: string
  updatedInput?: unknown
  additionalContext?: string
}

export type HookParse = { ok: true; verdict: HookVerdict } | { ok: false; reason: string }

/**
 * 把一次 hook 的收尾读成裁定。退出码三档见 spec 的表格；**坏 JSON 按失败**（不猜成放行——猜错的方向
 * 恰好是"少拦一条"）。
 */
export function parseHookOutput(o: { stdout: string; stderr: string; code: number | null }): HookParse {
  const 错 = o.stderr.trim()
  if (o.code === 2) {
    return { ok: true, verdict: { decision: 'deny', reason: 错 === '' ? '外部 hook 拦下了这次调用（exit 2，未给原因）' : 错 } }
  }
  if (o.code !== 0) {
    const 码 = o.code === null ? '未知（进程被信号终止）' : String(o.code)
    return { ok: false, reason: `外部 hook 退出码 ${码}${错 === '' ? '' : `：${错.slice(0, 500)}`}` }
  }
  const 文本 = o.stdout.trim()
  if (文本 === '') return { ok: true, verdict: {} }
  let 解析: unknown
  try {
    解析 = JSON.parse(文本)
  } catch {
    return { ok: false, reason: '外部 hook 的 stdout 不是合法 JSON' }
  }
  if (typeof 解析 !== 'object' || 解析 === null || Array.isArray(解析)) {
    return { ok: false, reason: '外部 hook 的 stdout 不是 JSON 对象' }
  }
  const o2 = 解析 as Record<string, unknown>
  const 裁定: HookVerdict = {}
  if (o2.decision === 'deny') {
    裁定.decision = 'deny'
    if (typeof o2.reason === 'string' && o2.reason.trim() !== '') 裁定.reason = o2.reason.trim()
  }
  if (o2.updated_input !== undefined) 裁定.updatedInput = o2.updated_input
  if (typeof o2.additional_context === 'string' && o2.additional_context.trim() !== '') {
    裁定.additionalContext = o2.additional_context
  }
  return { ok: true, verdict: 裁定 }
}

/** 一次 hook 跑完的结果：裁定 + 失败原因（两者可以同时缺席——脚本什么都没说）。 */
export interface HookRunResult {
  verdict: HookVerdict
  /** 非空 = 这次 hook 没能给出裁定（超时/输出超限/退出码异常/坏 JSON），**不是** deny。 */
  failure?: string
  timedOut?: boolean
}

/** 递给脚本的 stdin 载荷（字段名对齐参考实现，spec 决策 2）。 */
export interface HookRunInput {
  cwd: string
  sessionId?: string
  事件: ExternalHookEvent
  toolName: string
  toolInput: unknown
  toolResponse?: unknown
}

/**
 * hook 的 shell：POSIX 恒 `/bin/sh`（spec 口径，行为不变）；Windows 上没有 `/bin/sh` 这个路径，
 * 走 PATH 里的 `sh`（Git for Windows/MSYS 提供）。只影响 win32，macOS/Linux 逐字不变。
 */
const hookShell = (): string => (process.platform === 'win32' ? 'sh' : '/bin/sh')

/**
 * 到点 / 超限后杀进程。POSIX 上 `SIGKILL` 杀的就是那个 `sh`；Windows 上 `kill()` 只杀 `sh` 本身，
 * 它派生的子进程（`sleep`、`node`…）会继续跑并占着管道 ⇒ `close` 迟迟不来，"到点返回"就落不了地。
 * 用 `taskkill /T` 整棵树杀掉。只影响 win32，macOS/Linux 走原来的 `kill`。
 */
function 杀掉子树(子: ChildProcess): void {
  if (process.platform === 'win32' && 子.pid !== undefined) {
    try {
      spawnSync('taskkill', ['/pid', String(子.pid), '/T', '/F'], { stdio: 'ignore' })
      return
    } catch { /* taskkill 不可用 ⇒ 退化为普通 kill */ }
  }
  子.kill('SIGKILL')
}

/** 真跑一次 hook：spawn `/bin/sh -c`，stdin 递 JSON，超时与输出上限都在这里收口。 */
export async function runExternalHook(
  cfg: ExternalHookConfig,
  输入: HookRunInput,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<HookRunResult> {
  const 载荷 = JSON.stringify({
    ...(输入.sessionId !== undefined ? { session_id: 输入.sessionId } : {}),
    cwd: 输入.cwd,
    hook_event_name: 输入.事件,
    tool_name: 输入.toolName,
    tool_input: 输入.toolInput,
    ...(输入.toolResponse !== undefined ? { tool_response: 输入.toolResponse } : {}),
  })
  const 子 = spawn(hookShell(), ['-c', cfg.命令], {
    cwd: opts.cwd ?? 输入.cwd,
    env: { ...process.env, ...opts.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  let 超时 = false
  let 溢出 = false
  子.stdin.on('error', () => { /* 脚本不读 stdin 就退出 ⇒ EPIPE；不是失败，裁决看退出码 */ })
  子.stdout.setEncoding('utf8')
  子.stdout.on('data', (块: string) => {
    stdout += 块
    if (stdout.length > MAX_HOOK_STDOUT_CHARS) {
      溢出 = true
      杀掉子树(子)
    }
  })
  子.stderr.setEncoding('utf8')
  子.stderr.on('data', (块: string) => {
    if (stderr.length < MAX_HOOK_STDERR_CHARS) stderr += 块
  })
  const 定时 = setTimeout(() => {
    超时 = true
    杀掉子树(子)
  }, cfg.超时ms ?? DEFAULT_HOOK_TIMEOUT_MS)
  const 码 = await new Promise<number | null>((落) => {
    子.on('close', (c) => { 落(c) })
    子.on('error', () => { 落(null) })
    子.stdin.end(载荷)
  })
  clearTimeout(定时)

  if (超时) return { verdict: {}, timedOut: true, failure: `外部 hook 超时（${cfg.超时ms ?? DEFAULT_HOOK_TIMEOUT_MS}ms 未返回，已 SIGKILL）` }
  if (溢出) return { verdict: {}, failure: `外部 hook 输出超过上限（>${MAX_HOOK_STDOUT_CHARS} 字符，已 kill）` }
  const 解析 = parseHookOutput({ stdout, stderr, code: 码 })
  if (!解析.ok) return { verdict: {}, failure: 解析.reason }
  return { verdict: 解析.verdict }
}

/** pre 阶段的结果：`undefined` = 没有任何 hook 命中（行为与没配 hook 逐字相同）。 */
export type PreHookResult = { kind: 'allow'; input: unknown } | { kind: 'deny'; reason: string }

export interface PreHookInput {
  cwd: string
  sessionId?: string
  toolCallId?: string
  toolName: string
  input: unknown
  /** 幂等回执（`P1-j`，可选；缺省 = 旧行为：每次都跑）。 */
  receipts?: HookReceipts
}

/** 回执三态的统一处置（`P1-j`）：返回 continue=跳过执行 / undefined=可以跑。 */
async function 回执闸(
  receipts: HookReceipts | undefined,
  id: string,
  cfg: ExternalHookConfig,
  who: string,
  事件: ExternalHookEvent,
): Promise<{ skip: true; denyReason?: string } | { skip: false }> {
  if (receipts === undefined) return { skip: false }
  const 状态 = receipts.查(id)
  if (状态 === 'done') return { skip: true }
  if (状态 === 'intent') {
    // 上次开始过、没落回执：结果未知。**绝不重跑**（外部副作用不可逆），按失败策略处置。
    const 说明 = `外部 hook 上次执行结果未知（只有 intent、没有回执，${who}）——不重跑以免副作用发生两次`
    if (cfg.失败策略 === 'closed') return { skip: true, denyReason: `外部 hook 失败：${说明}（按 closed 拦下）` }
    return { skip: true }
  }
  await receipts.记(id, 'intent', { 事件 })
  return { skip: false }
}

/**
 * 跑 `PreToolUse` 链：**串行、第一条 deny 即停**（spec 决策 5）。后一条看到的是前一条改写后的 input
 * ——「先格式化再校验」这类组合才有意义。
 */
export async function runPreToolUseHooks(
  configs: readonly ExternalHookConfig[] | undefined,
  exec: PreHookInput,
): Promise<PreHookResult | undefined> {
  const 命中 = (configs ?? []).filter((c) => c.事件 === 'PreToolUse' && matchesTool(c.匹配, exec.toolName))
  if (命中.length === 0) return undefined
  let 当前 = exec.input
  for (const cfg of 命中) {
    const id = hookIdOf({
      事件: 'PreToolUse', 命令: cfg.命令,
      ...(exec.sessionId !== undefined ? { sessionId: exec.sessionId } : {}),
      ...(exec.toolCallId !== undefined ? { toolCallId: exec.toolCallId } : {}),
      toolName: exec.toolName,
    })
    const 闸 = await 回执闸(exec.receipts, id, cfg, `${exec.toolName} ${exec.toolCallId ?? ''}`.trim(), 'PreToolUse')
    if (闸.skip) {
      if (闸.denyReason !== undefined) return { kind: 'deny', reason: 闸.denyReason }
      continue
    }
    const r = await runExternalHook(cfg, { ...exec, 事件: 'PreToolUse', toolInput: 当前 })
    await exec.receipts?.记(id, 'done', { 事件: 'PreToolUse', digest: hookDigestOf(r) })
    if (r.verdict.decision === 'deny') {
      return { kind: 'deny', reason: r.verdict.reason ?? `外部 hook 拦下了 ${exec.toolName}` }
    }
    if (r.failure !== undefined) {
      if (cfg.失败策略 === 'closed') return { kind: 'deny', reason: `外部 hook 失败：${r.failure}（按 closed 拦下）` }
      continue
    }
    if (r.verdict.updatedInput !== undefined) 当前 = r.verdict.updatedInput
  }
  return { kind: 'allow', input: 当前 }
}

export interface PostHookInput {
  cwd: string
  sessionId?: string
  toolCallId?: string
  toolName: string
  input: unknown
  output: unknown
  /** 幂等回执（`P1-j`，可选；缺省 = 旧行为）。 */
  receipts?: HookReceipts
}

/** 会话钩子（`SessionStart` / `SessionEnd`）的输入：没有工具事实，只有会话事实。 */
export interface SessionHookInput {
  cwd: string
  sessionId?: string
  receipts?: HookReceipts
  /** 会话级 seed（让「同一次会话」的 id 稳定；`SessionEnd` 用它区分多次启动尝试）。 */
  seed?: string
}

/**
 * 跑会话钩子（`P1-j`）：`SessionStart` 每个会话**只发生一次**（回执 done 即跳过，恢复后不重放），
 * 可返回 `additional_context`（装配方决定怎么注入）；`SessionEnd` 同理按 seed 幂等。
 */
export async function runSessionHooks(
  configs: readonly ExternalHookConfig[] | undefined,
  事件: 'SessionStart' | 'SessionEnd' | 'Stop' | 'SubagentStop' | 'PreCompact',
  input: SessionHookInput,
): Promise<{ additionalContext?: string; failures: string[] }> {
  const 命中 = (configs ?? []).filter((c) => c.事件 === 事件)
  const failures: string[] = []
  const contexts: string[] = []
  for (const cfg of 命中) {
    const id = hookIdOf({
      事件, 命令: cfg.命令,
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
    })
    const 闸 = await 回执闸(input.receipts, id, cfg, `会话 ${input.sessionId ?? ''} ${事件}`.trim(), 事件)
    if (闸.skip) {
      if (闸.denyReason !== undefined) failures.push(闸.denyReason)
      continue
    }
    // 会话钩子没有工具载荷：tool_name 留空、tool_input 空对象（脚本按 hook_event_name 分支）
    const r = await runExternalHook(cfg, {
      cwd: input.cwd, 事件, toolName: '', toolInput: {},
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    })
    await input.receipts?.记(id, 'done', { 事件, digest: hookDigestOf(r) })
    if (r.verdict.additionalContext !== undefined) contexts.push(r.verdict.additionalContext)
    if (r.failure !== undefined) failures.push(`外部 ${事件} hook 失败：${r.failure}`)
  }
  return {
    ...(contexts.length > 0 ? { additionalContext: contexts.join('\n\n') } : {}),
    failures,
  }
}

/**
 * 跑 `PostToolUse` 链，把各条的 `additional_context` 拼起来（`\n\n` 分隔，超长中段截断并如实写省略量）。
 *
 * **post 阶段没有 block**：结果已经产生，「把成功改判成失败」是后置诊断的既有面
 * （`tools/post-execute` 的 `block`），外部 hook 抢它会让两套判据互相覆盖。hook 的 `deny` 与失败
 * 在这里只变成一句说明——模型能看到「有个钩子不同意」，但结果本身不改判。
 */
export async function runPostToolUseHooks(
  configs: readonly ExternalHookConfig[] | undefined,
  r: PostHookInput,
): Promise<string | undefined> {
  const 命中 = (configs ?? []).filter((c) => c.事件 === 'PostToolUse' && matchesTool(c.匹配, r.toolName))
  if (命中.length === 0) return undefined
  const 片段: string[] = []
  for (const cfg of 命中) {
    const id = hookIdOf({
      事件: 'PostToolUse', 命令: cfg.命令,
      ...(r.sessionId !== undefined ? { sessionId: r.sessionId } : {}),
      ...(r.toolCallId !== undefined ? { toolCallId: r.toolCallId } : {}),
      toolName: r.toolName,
    })
    const 闸 = await 回执闸(r.receipts, id, cfg, `${r.toolName} ${r.toolCallId ?? ''}`.trim(), 'PostToolUse')
    if (闸.skip) {
      if (闸.denyReason !== undefined) 片段.push(闸.denyReason)
      continue
    }
    const 结果 = await runExternalHook(cfg, {
      cwd: r.cwd, 事件: 'PostToolUse', toolName: r.toolName, toolInput: r.input, toolResponse: r.output,
      ...(r.sessionId !== undefined ? { sessionId: r.sessionId } : {}),
    })
    await r.receipts?.记(id, 'done', { 事件: 'PostToolUse', digest: hookDigestOf(结果) })
    if (结果.verdict.additionalContext !== undefined) 片段.push(结果.verdict.additionalContext)
    if (结果.verdict.decision === 'deny') 片段.push(`外部 hook 的说明：${结果.verdict.reason ?? '它不同意这次结果'}`)
    if (结果.failure !== undefined) 片段.push(`外部 hook 失败（不影响这次结果）：${结果.failure}`)
  }
  if (片段.length === 0) return undefined
  return inlineElide(片段.join('\n\n'), MAX_HOOK_CONTEXT_CHARS)
}
