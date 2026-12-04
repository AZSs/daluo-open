/**
 * tool-dispatch step（spec/tool-loop.md 决策 3 + spec/parallel-tools.md）：
 * 消费 fold 态 toolCalls map 中「待执行」的 call，三阶段 waterfall（pre-execute→execute→post-execute）→ append tool/result → 回 request。
 * 执行并行 + append 串行（工具 run 并发，tool/result 事件按 seq 顺序写——事件日志真相有序）。
 * 单一真相源：不反向扫描 messages（fold 已把 tool-call 提取进 toolCalls）——原则①。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import { hookReceiptsFor } from '../hooks/session-hooks.ts'
import type { EventLog } from '../session/event-log.ts'
import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { asPolicyDenied, POLICY_DENY_PREFIX } from './denial.ts'
import { resolvePermissionAsk, 会话已授予 } from './permission-ask-flow.ts'
import { dispatchPreExecute, dispatchExecute, dispatchPostExecute } from '../hooks/decision-points.ts'
import { MODS_SERVICE } from '../mods/service.ts'
import { 当前工作目录 } from '../session/working-directory.ts'
import { replContextFor } from './repl-session.ts'
import type { PermissionAnswer, PermissionRequest } from '../session/ask-channel.ts'
import { sessionWrittenPaths } from './session-files.ts'
import type { ToolPreExecution, ToolExecution, ToolPostResult } from '../hooks/decision-points.ts'
import { parametersToZod } from './tool-schema.ts'
import { budgetTurn, resultLimitFromEnv, 结果展示预览 } from './tool-result-budget.ts'
import { checkpointBeforeMutation, checkpointTurnStart } from '../workspace/mutation-checkpoint.ts'
import { gateFileAccess, recordFileState, type ExpectedWriteStamp, type FileState, type ReadSlice } from './file-gate.ts'
import { normalizePath } from './path-identity.ts'
import { BUDGET_GUARD_STEP_ID } from './budget.ts'
import { BASH, LOAD_TOOLS } from './tools/names.ts'
import { 整份查看的文件, 输出完整 } from './shell-views.ts'
import { ToolRegistry } from './tool-registry.ts'
import { 建命令通道 } from './command-stream.ts'
import { 建界面请求通道 } from './interface-requests.ts'
import type { ToolMetadata, ToolOutcome } from './tool.ts'
import { runToolWithDeadline } from './tool-deadline.ts'
import type { ToolResultImage, AskOrigin } from '../session/event/schema.ts'
import type { ExitSemantics } from './command-semantics.ts'
import type { FalseGreenEvidence } from './false-green.ts'
import type { EventBody } from './tools/subagent.ts'

/** 待执行的 call = fold toolCalls 里无 output 的 entry（刚声明未执行；历史已执行的都有 output）。 */
function pendingCalls(log: EventLog): { toolCallId: string; toolName: string; input: unknown }[] {
  return [...log.state.toolCalls.values()].filter((c) => !('output' in c))
}

/**
 * 执行意图里的参数摘要（`P0-1`）：只算 `sha256` 与字符数，**不落原参数**——意图只需回答
 * 「开始过没有」，原参数已经在 assistant 消息里（日志不再多一份敏感面，spec/session-event.md）。
 */
function 意图摘要(input: unknown): { inputDigest: string; inputChars: number } {
  let text: string
  try {
    text = JSON.stringify(input) ?? String(input)
  } catch {
    text = String(input)
  }
  return { inputDigest: createHash('sha256').update(text, 'utf8').digest('hex'), inputChars: text.length }
}

/**
 * 一行参数摘要（spec/agent-complete.md G2）：供 UI 显示「正在做什么」。
 * 优先展示最可辨识的字段（path/pattern/command），截断防长参数刷屏；无可用字段则回退紧凑 JSON。
 */
export function toolCallSummary(input: unknown): string {
  const d = (input ?? {}) as Record<string, unknown>
  for (const key of ['path', 'file_path', 'command', 'pattern', 'query', 'url', 'prompt']) {
    const v = d[key]
    if (typeof v === 'string' && v.trim()) return truncate(v.trim())
  }
  // multiedit/其它结构化参数：取首个可用字符串值
  for (const v of Object.values(d)) {
    if (typeof v === 'string' && v.trim()) return truncate(v.trim())
  }
  const keys = Object.keys(d)
  return keys.length > 0 ? `{${keys.join(',')}}` : ''
}

function truncate(s: string, max = 120): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

/** 从已校验 input 取文件路径与 read 窗口（单 path 工具 = path；multiedit = edits[].path）。 */
function filePaths(input: unknown): { path: string; slice?: ReadSlice }[] {
  const d = (input ?? {}) as Record<string, unknown>
  const sliceOf = (o: Record<string, unknown>): ReadSlice | undefined => {
    const offset = typeof o.offset === 'number' ? o.offset : undefined
    const limit = typeof o.limit === 'number' ? o.limit : undefined
    return offset !== undefined || limit !== undefined ? { offset, limit } : undefined
  }
  /**
   * **先归一成绝对路径再进门**（S1/S7 的系统性根因）：此前 gate 用原始相对路径当 `fileState` 键，
   * 工具用 `解析路径`（会话 cwd）算绝对路径 ⇒ multiedit 相对路径下两边键对不上、CAS 直接 miss。
   * cwd 由 dispatch 的 `cwdScoped` 注入（write/edit/multiedit 都声明了）。
   */
  const cwd = typeof d.cwd === 'string' && d.cwd !== '' ? d.cwd : undefined
  const 归一 = (p: string): string => normalizePath(p, cwd)
  if (typeof d.path === 'string') return [{ path: 归一(d.path), slice: sliceOf(d) }]
  if (Array.isArray(d.edits)) {
    return d.edits
      .filter((e): e is Record<string, unknown> => !!e && typeof (e as Record<string, unknown>).path === 'string')
      .map((e) => ({ path: 归一(e.path as string) }))
  }
  return []
}

/** 从工具提取执行元数据（供 pre/post-execute 判别）。 */
/**
 * 工具声明 → 执行元数据（**policy 读的就是这里的字段**）。
 *
 * **导出给判据**：这是「声明 → meta → policy 分支」那条链的接缝。2026-09-18 活体抓到它漏了一个字段
 * （`interactiveShell` 没进这份清单 ⇒ 终端工具在真跑里**门根本没生效**、沙箱也没注入，
 * 而当时的判据是**手造 meta** 喂 policy 的，所以全绿——手造形状看不见接线）。
 * 判据：`message-shape` 那类「全绿 ≠ 形状被覆盖」的同族，见 `terminal-tool.test.ts` 的接线判据。
 */
export function toolMetaOf(registered: import('./tool.ts').Tool | undefined): ToolMetadata | undefined {
  if (!registered) return undefined
  return {
    readOnly: registered.readOnly,
    pathScoped: registered.pathScoped,
    fileAccess: registered.fileAccess,
    shell: registered.shell,
    interactiveShell: registered.interactiveShell,
    ownershipScoped: registered.ownershipScoped,
    capability: registered.capability,
    external: registered.external,
    maxResultSizeChars: registered.maxResultSizeChars,
    guardianReview: registered.guardianReview,
  }
}

/**
 * 批内并发上限（spec/parallel-tools.md 演进节）：对齐 claudecode `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY`(10)
 * 与 dsh `DEFAULT_MAX_PARALLEL_TOOL_CALLS`(10)。防「模型一次吐 30 个 bash → 真起 30 个进程」。
 */
export const DEFAULT_MAX_PARALLEL_TOOLS = 10

/**
 * 有界并发 + **保序**（下标回填）：limit 个 worker 轮流取下标的 item，
 * 结果按输入顺序落位——append 仍按 calls 顺序 seq 连续（事件日志真相约束）。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`tool-dispatch: 非法并发上限 limit ${limit} —— 须为 ≥1 的整数`)
  }
  const results: R[] = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor
      cursor += 1
      const item = items[i]
      if (i >= items.length || item === undefined) return
      results[i] = await fn(item, i)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * 单 call 执行——三阶段 waterfall（spec/tool-registry.md 批E）：
 * pre-execute（policy 返回 outcome）→ 文件门（确定性）→ execute（innermost=schema+run）→ record → post-execute（diag）。
 * 可并发。
 */
/**
 * 执行一次工具调用（**单一执行路径**）：agent 循环与 MCP tool server 共用它，
 * 所以 policy / 文件门 / 去重 / 结果预算对两条入口一致——MCP 侧绕不过策略。
 */

/**
 * **mods 的 `tool.call` 观察钩子**（spec 决策 10）：只读 + **可选 deny**，不改 input。
 * 返回拒绝原话（第一条带 `deny` 的结果）；没有就 `undefined`。
 */
/** `tool.call` 的 payload 输入上限（字节级近似：JSON 字符数）。 */
export const MOD_TOOL_INPUT_MAX = 64 * 1024

/**
 * **把工具 input 变成可安全交给 mod 的数据**：过大截断、循环/不可序列化给标记。
 * 不这样做的话，一个 10MB 的 write content 会被逐 handler JSON 化 + 进 context，拖慢真正的执行。
 */
export function mod钩子输入(input: unknown): unknown {
  let 文本: string
  try {
    文本 = JSON.stringify(input)
  } catch {
    return { unserializable: true }
  }
  if (typeof 文本 !== 'string') return null
  if (文本.length > MOD_TOOL_INPUT_MAX) {
    return { truncated: true, bytes: 文本.length, preview: 文本.slice(0, 2048) }
  }
  return input
}

export function mod工具拒绝(结果s: readonly { 结果s?: readonly unknown[]; 错误?: string }[]): string | undefined {
  for (const r of 结果s) {
    for (const v of r.结果s ?? []) {
      if (typeof v === 'object' && v !== null && typeof (v as { deny?: unknown }).deny === 'string' && (v as { deny: string }).deny !== '') {
        return (v as { deny: string }).deny
      }
    }
  }
  return undefined
}

export async function executeCall(
  decision: import('@daluo/cordis').Context,
  tools: ToolRegistry,
  call: { toolCallId: string; toolName: string; input: unknown },
  readSet: Set<string>,
  fileState: FileState,
  askUser?: (question: string) => Promise<boolean>,
  planMode = false,
  signal?: AbortSignal,
  /** 会话归属（本会话写过的文件）：只对声明了 `ownershipScoped` 的工具注入，见 Tool.ownershipScoped。 */
  sessionWrittenPaths?: readonly string[],
  /** 本次调用的**会话出处**（`{sessionId, seq}`，seq = 该 tool-call 所在事件）：只对 `provenanceScoped` 注入。 */
  provenance?: { sessionId: string; seq: number },
  progress?: {
    onToolCall?: (e: { toolCallId: string; toolName: string; summary: string }) => void
    /** `preview`（刀13）= 结果**正文**预览：口径与理由见 `结果展示预览`（那是唯一一处算法）。 */
    /**
     * `data`（`X-01`）：工具自报的结构化载荷，给**渲染层**做一行摘要（`spec/tool-result-data.md`）。
     * 可选 ⇒ 老宿主逐字不变；core 不解释它（形状由产出工具与渲染层约定）。
     */
    onToolResult?: (e: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string; data?: unknown }) => void
  },
  /**
   * 结构化权限确认通道（`spec/permission-response.md`）：**优先于** `askUser`（布尔旧路）。
   * 放在**末尾新增**（不是替换第 6 个位置参数）：`askUser` 有几十处调用点（含判据）盯着它，
   * 一字不动就是零破坏；两条路都给了时以本参数为准。
   */
  askPermission?: (request: PermissionRequest) => Promise<PermissionAnswer>,
  /**
   * **本会话的授予读门**（`spec/permission-response.md` 决策 3）：`allow-session` 选中过、且这次 ask
   * 的选项里有 `allow-session` ⇒ 直接放行、不再问。**只读接口**——写入在 `session/ask-channel.ts`
   * （应答那一侧，唯一入口是「真的给了那个按钮且客户端回了它的 id」）。
   *
   * 缺省不传 ⇒ **现状逐字不变**（每次确认都照问）。
   */
  sessionGrants?: { has(toolName: string): boolean },
  /**
   * 本次 run 的**来源**（`spec/permission-provenance.md`）：子运行（子代理 / workflow node / 团队成员）
   * 发起时由装配方给出 ⇒ 每次请求都带上它。放在**末尾新增**（与 `askPermission` 同一做法：
   * 前面那些位置参数有几十处调用点盯着，一字不动就是零破坏）。
   */
  permissionOrigin?: AskOrigin,
  /**
   * **会话当前工作目录**（`G3-43`）：与 `planMode` 同一条路子——由 dispatch 那一步从**会话日志的 fold**
   * 现取并注入（不叫 policy 去猜、也不放进进程内状态）。policy 拿它当**执行基点**（相对路径按谁解析、
   * bash 在哪跑）；缺省不传 = 边界根（行为与加它之前逐字相同）。
   */
  工作目录?: string,
  /**
   * **本会话的日志文件**（`G2-44`，spec/command-stream.md）：命令类工具的过程帧按它分会话
   * （与 `/live`、`/events` 的 `session` 同一个键）。**末尾新增**：前面十几个位置参数有几十处
   * 调用点（含判据）盯着，追加一位就是零破坏。
   */
  会话日志?: string,
  /**
   * **执行意图回调**（`P0-1`）：pre-execute / 权限确认 / 文件门**全部放行之后**、`tool.run` 之前调一次。
   * dispatch 用它 append `tool/intent`（串行写由调用方负责）；不传 ⇒ 不记录意图（其它入口保持旧行为）。
   */
  onIntent?: (call: { toolCallId: string; toolName: string; input: unknown }) => Promise<void>,
  /**
   * **外部 hook 的幂等回执上下文**（`P1-j`）：会话 id + 事件日志支撑的回执面。**末尾新增**
   * ⇒ 其它入口（MCP 等）不传就是旧行为（hook 每次照跑）。
   */
  hookContext?: { sessionId?: string; receipts?: import('../hooks/external.ts').HookReceipts },
  /**
   * **本会话 id**（`R-01`）：REPL 的会话级 vm 以它为键。**末尾新增**（同一做法：前面那些位置参数
   * 有几十处调用点盯着，追加一位就是零破坏）。不传 ⇒ 用 `hookContext.sessionId`，再没有就 `'no-session'`。
   */
  会话id?: string,
  /**
   * 工具组激活态（`V-07`，spec/tool-groups.md）：**组门的唯一实现就在本函数入口**。
   * 主路径与 REPL 内层都走同一个 `executeCall` ⇒ REPL 脚本不能绕过组门。
   * 不传 ⇒ 空激活集（未配置工具组时无影响）。
   */
  激活组?: ReadonlySet<string>,
): Promise<ToolCallResult> {
  // **工具组门**（P1-1：下沉到 executeCall，单一实现）：未激活 ⇒ 在 policy/文件门/工具 run 之前拒。
  const 组配置 = tools.toolGroups
  if (组配置 !== undefined) {
    const 激活 = 激活组 ?? new Set<string>()
    if (!组配置.可见(call.toolName, 激活)) {
      const 组们 = 组配置.组们(call.toolName)
      return {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        output: {
          error: `工具 ${call.toolName} 属于组 ${组们.join(' / ')}，但该组尚未激活：先调用 ${LOAD_TOOLS} 激活它（下一轮才能调用）。`,
          code: 'tool-group-inactive',
        },
      }
    }
  }
  const registered = tools.get(call.toolName)
  const meta = toolMetaOf(registered)
  const budgetMeta = { toolName: call.toolName, maxResultSizeChars: registered?.maxResultSizeChars }
  // 进度外发（G2）：工具开始执行——含早退分支（deny/ask 拒/dedupe）也算「这次调用发生过了」，
  // 故在下游各 return 前统一用 finish() 收口，保证 call/result 配对不丢。
  const summary = toolCallSummary(call.input)
  progress?.onToolCall?.({ toolCallId: call.toolCallId, toolName: call.toolName, summary })
  const finish = (
    output: unknown,
    images?: readonly ToolResultImage[],
    exitSemantics?: ExitSemantics,
    falseGreen?: FalseGreenEvidence,
    unchanged?: true,
    data?: unknown,
  ): ToolCallResult => {
    const ok = !toolResultFailed(output)
    const preview = 结果展示预览(output, call.toolName, (images?.length ?? 0) > 0)
    progress?.onToolResult?.({
      toolCallId: call.toolCallId, toolName: call.toolName, ok, summary, preview,
      ...(data === undefined ? {} : { data }),
    })
    return {
      toolCallId: call.toolCallId,
      ...budgetMeta,
      output,
      ...(images !== undefined && images.length > 0 ? { images } : {}),
      // 退出码语义**不过结果预算**（spec/session-event.md 的 tool/result.exitSemantics）：与 images 同理，
      // 它是判定事实、不是模型正文——预算换 stub 时它必须原样留在事件上。
      ...(exitSemantics === undefined ? {} : { exitSemantics }),
      // 假绿证据同款（G5-48）：正文会被预算换成 stub，而「这条命令自称零用例」不能被冲掉。
      ...(falseGreen === undefined ? {} : { falseGreen }),
      // 等待自报（spec/repeat-reminder.md 决策 10）：与上面两位同理——它是**判定事实**（两层重复门
      // 据此决定「这算不算打转」），不能挂在会被预算换成 stub 的 output 上，也不该让结果预算改写它。
      ...(unchanged === true ? { unchanged: true as const } : {}),
      // 结构化载荷（`X-01`）：与上面三位同理不过预算；**不喂 LLM**（`to-llm` 不是它的读者）
      ...(data === undefined ? {} : { data }),
    }
  }

  // 段1：pre-execute waterfall（policy 挂这，返回 allow/deny/ask/complete）
  // **归属注入**（spec/web-git.md 演进节）：声明了 ownershipScoped 的工具拿到「本会话写过的文件」清单——
  // 它是从事件日志推导的（不是新状态），权限判定与执行都看这一份。
  const 带归属 = registered?.ownershipScoped === true
    ? { ...(call.input as Record<string, unknown>), sessionWrittenPaths: [...(sessionWrittenPaths ?? [])] }
    : (call.input as Record<string, unknown>)
  const callInput = registered?.provenanceScoped === true && provenance !== undefined
    ? { ...带归属, provenance }
    : 带归属
  /**
   * **本次调用**的 id（S-06，`spec/permission-provenance.md` 决策 3）：声明了 `toolCallScoped` 的工具
   * 拿到它——子代理 / workflow 用它当 `origin.parentToolCallId`（「哪一次调用派的」）。
   *
   * 为什么走注入而不是进程内单例：与 `provenanceScoped` 同一条理由——dispatch 那一步**同时握着
   * log 与 call**，是唯一不需要新状态的地方；进程内单例在并发会话里会互相改写 ⇒ 写出假溯源。
   */
  const 带调用号 = registered?.toolCallScoped === true
    ? { ...callInput, toolCallId: call.toolCallId }
    : callInput
  /**
   * **会话当前工作目录**（`Tool.cwdScoped`）：声明了它的工具拿到 `input.cwd`（取自 fold，与 policy
   * 的执行基点是**同一个值**——两处各取一次会把「在哪跑」变成两份真相）。
   *
   * 为什么必须在这里注入：`shell` 类由 policy 在 pre-execute 里改 input、`pathScoped` 类从参数里取路径，
   * 一个两者都不是的插件工具**没有任何路**能拿到 cwd，只能退到 `process.cwd()`——而 HTTP server 的
   * `opts.cwd` 与进程 cwd 可以不同，那会让它在错的目录里干活且不报错。
   */
  const 带工作目录 = registered?.cwdScoped === true && 工作目录 !== undefined
    ? { ...带调用号, cwd: 工作目录 }
    : 带调用号
  /**
   * **脚本执行面注入**（`R-01`，`spec/repl-tool.md` 决策 6）：REPL 声明了 `replScoped`，由这里注入
   * ① 会话级 `state`（跨调用变量）②「执行一次内层调用」的回调。
   *
   * 三条都写死在这段里，因为它们正是「脚本里比外面松」的破口：
   * - 内层调用走**同一个** `executeCall`（policy / guardian / 权限 ask 一个不少）；
   * - **不传 `onIntent`**（内层不落 `tool/intent`——脚本里的调用没有 assistant 消息可挂，硬落就是孤儿）；
   * - 合成 `toolCallId`（`repl#<n>`）带上 REPL 自己的 id，便于把内层与父调用关联起来排障。
   */
  const 带脚本面 = registered?.replScoped === true
    ? (() => {
        /**
         * **vm 的键 = 会话日志的绝对路径**（第一轮审查 P1-5 的修法）：`sessionId` 只活在日志里，
         * 而 server 的删除路由只知道**文件名** ⇒ 用 id 当键就无法在删除时清理。用日志路径当键：
         * ①同一文件续跑仍共享变量；②删除路由拿得到同一个绝对路径（`log.file`）。
         */
        const 会话 = 会话日志 ?? 会话id ?? hookContext?.sessionId ?? 'no-session'
        const 上下文 = replContextFor(会话)
        let 内层序 = 0
        return {
          ...带工作目录,
          replState: 上下文.state,
          replExec: async (toolName: string, innerInput: unknown, opts: { signal?: AbortSignal } = {}) => {
            内层序 += 1
            const r = await executeCall(
              decision, tools,
              { toolCallId: `${call.toolCallId}#repl${内层序}`, toolName, input: innerInput },
              readSet, fileState, askUser, planMode, opts.signal ?? signal, sessionWrittenPaths, provenance,
              progress, askPermission, sessionGrants, permissionOrigin, 工作目录, 会话日志,
              undefined, // **不传 onIntent**：内层不落 tool/intent
              hookContext,
              undefined, // 会话 id：沿用 hookContext.sessionId（不另造）
              激活组,
            )
            return r.output !== undefined && typeof r.output === 'object' && r.output !== null && 'error' in r.output
              ? { ok: false, output: (r.output as { error: unknown }).error }
              : { ok: true, output: r.output }
          },
        }
      })()
    : 带工作目录
  const preExec: ToolPreExecution = {
    toolCallId: call.toolCallId, toolName: call.toolName, input: 带脚本面, meta,
    mode: planMode ? 'plan' : 'normal',
    // `P1-j`：hook 回执身份/存储随 dispatch 载荷走（与 mode/工作目录同为「取自会话」的事实）
    ...(hookContext?.sessionId !== undefined ? { sessionId: hookContext.sessionId } : {}),
    ...(hookContext?.receipts !== undefined ? { receipts: hookContext.receipts } : {}),
    // 会话工作目录（`G3-43`）：与 `mode` 同款——取自 fold，交给 policy 当**执行基点**。
    // 缺席（无工作区）就不带这个字段 ⇒ policy 落回边界根（行为与加它之前逐字相同）。
    ...(工作目录 !== undefined ? { 工作目录 } : {}),
  }
  const pre = await dispatchPreExecute(decision, preExec)
  let input: unknown = 带工作目录
  if (pre.kind === 'deny') {
    // 前缀用共享常量（denial.ts）：拒绝计数靠它识别，两处各写字面量必然漂移
    return finish(asPolicyDenied(`${POLICY_DENY_PREFIX}${pre.reason}`, pre.reason)) // 结构 + 人读文案（G10-25）
  }
  /**
   * **mods `tool.call` 钩子**（spec 决策 10）：在策略放行/询问之后、真正执行之前观察。
   * 只允许 `deny`（更严格），不允许改 input/替策略放行——mods 不该成为绕过策略的通道。
   */
  {
    const mods = decision.get(MODS_SERVICE) as
      | { 钩子?: (名: string, payload?: unknown) => readonly { 结果s?: readonly unknown[]; 错误?: string }[] | Promise<readonly { 结果s?: readonly unknown[]; 错误?: string }[]> }
      | undefined
    if (typeof mods?.钩子 === 'function') {
      try {
        const 结果s = await Promise.resolve(mods.钩子('tool.call', {
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: mod钩子输入(带脚本面),
          ...(hookContext?.sessionId === undefined ? {} : { sessionId: hookContext.sessionId }),
        }))
        const deny = mod工具拒绝(结果s)
        if (deny !== undefined) return finish(asPolicyDenied(`${POLICY_DENY_PREFIX}mod:${deny}`, deny))
      } catch {
        // 钩子面坏了不该让工具执行失败
      }
    }
  }
  if (pre.kind === 'ask' && 会话已授予(pre, sessionGrants, call.toolName)) {
    // 本会话此前批过「总是允许」这个工具 ⇒ 不再打断（兑现的正是那个按钮的字面承诺）
    input = pre.input ?? callInput
  } else if (pre.kind === 'ask') {
    // 唯一的 ask 收口（选项 / 改后批准 / 重检 / 有界，见 resolvePermissionAsk 的头注）
    const 结果 = await resolvePermissionAsk({
      decision,
      preExec,
      first: pre,
      callInput,
      toolName: call.toolName,
      ...(registered !== undefined ? { tool: registered } : {}),
      ...(askUser !== undefined ? { askUser } : {}),
      ...(askPermission !== undefined ? { askPermission } : {}),
      ...(permissionOrigin !== undefined ? { permissionOrigin } : {}),
      // run 的中止信号（2026-10-31）：ask 等待绑定 run 生命周期，不靠 5 分钟超时兜底
      ...(signal !== undefined ? { signal } : {}),
    })
    if (结果.kind === 'deny') return finish(asPolicyDenied(结果.error)) // deny 一律带结构化 code（识别不靠文案）
    if (结果.kind === 'complete') return finish(结果.output)
    input = 结果.input
  } else if (pre.kind === 'allow') {
    input = pre.input
  } else if (pre.kind === 'complete') {
    return finish(pre.output) // 短路带结果
  }

  // 段2：文件门（确定性阶段，meta.fileAccess.op 驱动）——read 去重 / write·edit read-first/防陈旧（多 path 循环）
  const fileOp = registered?.fileAccess?.op
  const filePathsList = fileOp ? filePaths(input) : []
  if (fileOp) {
    for (const p of filePathsList) {
      const gate = await gateFileAccess({
        op: fileOp,
        path: p.path,
        slice: fileOp === 'read' ? p.slice : undefined,
        state: fileState,
        readSet,
      })
      if (gate.action === 'deny') return finish({ error: gate.message })
      if (gate.action === 'dedupe') return finish(gate.output) // 跳过真读（单 path read）
    }
  }

  /**
   * **S1-B2：给写工具注入「锁外算好的期望指纹」**。gate 在锁外，两个 node 可以都通过、再依次进锁写；
   * 工具在**自己的串行段里**用 `校验写前指纹` 复核，把「比较 + 写」放进同一临界区。
   */
  const 期望戳: Record<string, ExpectedWriteStamp> = {}
  if (fileOp === 'write' || fileOp === 'edit') {
    for (const p of filePathsList) {
      const st = fileState.get(p.path)
      if (st === undefined) {
        // 新文件创建：gate 放行时磁盘不存在；拿锁后若已被别人创建，锁内复核必须报错（S1 复审阻塞 1）
        if (fileOp === 'write') 期望戳[p.path] = { absent: true }
        continue
      }
      期望戳[p.path] = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        ...(st.contentHash === undefined ? {} : { contentHash: st.contentHash }),
      }
    }
  }

  // 段3 之前：**记录执行意图**（`P0-1`）。位置就是判据——在 pre-execute / ask / 文件门之后、
  // `tool.run` 之前：被拒的调用不留意图；于是恢复时「有意图无结果」= 执行真的开始过。
  if (onIntent !== undefined) await onIntent({ toolCallId: call.toolCallId, toolName: call.toolName, input })

  // 段3：execute waterfall（innermost = schema 校验 + tool.run；listener 可 around 拦截）
  const exec: ToolExecution = { toolCallId: call.toolCallId, toolName: call.toolName, input, meta }
  // **耗时头**（`G2-63`，spec/tool-registry.md 演进节）：模型对「这条命令跑了几秒」没有时间感，
  // 于是无法据此改策略（超时该调大、该转后台、还是这条本来就慢）。只给**真花时间**的工具加（白名单见
  // `要耗时头`）：量的是**执行**那一段，不含权限判定 / 文件门 / 后置诊断。
  const 计耗时 = 要耗时头(call.toolName, meta)
  const 起 = 计耗时 ? Date.now() : 0
  const outcome = await dispatchExecute(decision, exec, async (): Promise<ToolOutcome> => {
    const tool = tools.get(call.toolName)
    if (!tool) return { kind: 'error', message: `tool-dispatch: 未注册工具 '${call.toolName}'` }
    const parse = parametersToZod(tool.parameters).safeParse(input as Record<string, unknown>)
    if (!parse.success) {
      const issues = parse.error.issues.map((i) => i.message).join('; ')
      return { kind: 'error', message: `tool-dispatch: ${call.toolName} 参数校验失败：${issues}` }
    }
    /**
     * **命令类工具的过程通道**（`G2-44`，spec/command-stream.md）：只在这里注入（`pre.input` **之后**）——
     * 走那条路的话，任何一次 policy 改写都会把通道弄丢，而丢的表现是「命令照跑、页面什么都不动」，
     * 那是最难查的一类静默。`shell` 之外的工具不注入（今天唯一的生产者是 bash；终端的流走
     * `/terminal/events` 那条既有通道）。
     */
    // 进程内通道注入：命令过程（`shell`）与界面请求（`uiRequest`）都绑当前会话日志（无日志就没有 UI 可展示）。
    const 注入: Record<string, unknown> = {}
    if (tool.shell === true && 会话日志 !== undefined) 注入.命令通道 = 建命令通道(call.toolCallId, 会话日志)
    if (tool.uiRequest === true && 会话日志 !== undefined) 注入.界面请求通道 = 建界面请求通道(call.toolCallId, 会话日志)
    if (Object.keys(期望戳).length > 0) 注入.__expectedFileStamps = 期望戳
    const 带通道 = Object.keys(注入).length > 0
      ? { ...(parse.data as Record<string, unknown>), ...注入 }
      : parse.data
    return runToolWithDeadline(tool, 带通道 as Record<string, unknown>, signal)
  })
  const 耗时ms = 计耗时 ? Date.now() - 起 : undefined

  // 段4：record 成功 run 态（确定性，进程内运行态；多 path 逐个记）
  if (outcome.kind === 'success' && fileOp) {
    // read 命中单次输出上限时返回 TruncatedReadEnvelope（模型只看到前一段）⇒ 不建外部改动基线。
    const 截断读 = fileOp === 'read' && typeof outcome.output === 'object' && outcome.output !== null
      && (outcome.output as { truncated?: unknown }).truncated === true
    for (const p of filePathsList) {
      readSet.add(p.path)
      await recordFileState({
        op: fileOp, path: p.path, slice: fileOp === 'read' ? p.slice : undefined, state: fileState,
        ...(截断读 ? { truncated: true } : {}),
      })
    }
  }

  // 段5：post-execute waterfall（后置诊断等挂这，可 async）
  const postResult: ToolPostResult = {
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    input,
    output: outcome.kind === 'success' ? outcome.output : { error: outcome.message },
    meta,
  }
  const post = await dispatchPostExecute(decision, postResult, hookContext ?? {})
  const output: unknown = post.kind === 'block' ? { error: post.feedback } : post.output

  // 耗时头（`G2-63`）：只加在**成功**的字符串正文上 —— 被拒 / 报错 / 后置拦截都不加
  //（那些不是「执行花了多久」，加个耗时是**伪造事实**）。
  const 正文 = outcome.kind === 'success' && post.kind !== 'block' ? 加耗时头(output, 耗时ms) : output

  return finish(
    正文,
    outcome.kind === 'success' ? outcome.images : undefined,
    // 后置钩子**拦成 error** 时语义一并丢掉（spec/session-event.md 的「存在即否定」）：
    // `{error}` + exitSemantics 是自相矛盾的组合，会让判定器要读两份互相打架的事实。
    outcome.kind === 'success' && post.kind !== 'block' ? outcome.exitSemantics : undefined,
    // 假绿证据同款：拦成 error 就不该再留「零用例」这条判定事实（同自相矛盾组合）。
    outcome.kind === 'success' && post.kind !== 'block' ? outcome.falseGreen : undefined,
    // 等待自报：被后置钩子拦成 error 时同样丢掉——error 结果不可能「世界没变」，留着会让下一个
    // 同指纹调用被豁免（把一次真实的失败当成等待，正是本刀要堵的反向假绿）。
    outcome.kind === 'success' && post.kind !== 'block' ? outcome.unchanged : undefined,
    // 结构化载荷（`X-01`）：拦成 error 时丢掉——与上面三条同一条纪律（自相矛盾的组合不许留）。
    outcome.kind === 'success' && post.kind !== 'block' ? outcome.data : undefined,
  )
}

/**
 * 一次工具调用执行后的**结果**（dispatch 内部形态；区别于 `hooks` 里那个同名的 execute 载荷）。
 * `images` 与 `output` **并列**（不塞进 output）：output 会过结果预算那一步（超限换 stub/省略），
 * 而「图在哪」是事实，不该被预算改写（spec/mcp-client.md 演进节）。
 */
/**
 * 工具结果是不是「失败」（`G8-30` 的批边界要用同一个判据 —— 单一来源，别在两处各写一遍）。
 * 口径 = 「输出是个对象且带 `error` 键」（既有进度外发的 `ok` 就是它）。
 */
/**
 * 这条调用要写哪些路径（**同一批重复写检测**用；`G2-37`）：只有声明了写类 `fileAccess` 的工具算，
 * 路径按 `resolve` 归一（策略层已经把单路径工具的相对路径改写成绝对；软链别名那种极角落交给
 * `G2-39` 的串行队列兜 —— 这里的目的是把**同一批的明显冲突**摆到模型面前，不是做完备的路径同一性判定）。
 */
function 本批写目标s(call: { toolName: string; input: unknown }, tools: ToolRegistry): string[] {
  const meta = tools.get(call.toolName)?.fileAccess
  if (meta?.op !== 'write' && meta?.op !== 'edit') return []
  const input = (call.input ?? {}) as Record<string, unknown>
  const 目标s: string[] = []
  if (typeof input.path === 'string' && input.path !== '') 目标s.push(resolve(input.path))
  if (Array.isArray(input.edits)) {
    for (const e of input.edits as { path?: unknown }[]) {
      if (typeof e?.path === 'string' && e.path !== '') 目标s.push(resolve(e.path))
    }
  }
  return 目标s
}

/**
 * **模型可见的耗时头**要不要加（`G2-63`，spec/tool-registry.md 演进节）。
 *
 * 白名单口径 = 「**真花时间、且时间会改变策略**的那几类」：shell（命令要跑多久决定要不要转后台/调 timeout）、
 * 交互式终端、网络类（`external`：抓取/外部 API）、MCP 工具（外部进程）、以及编排三件
 * （subagent / workflow / team —— 派活是分钟级，模型该知道等了多久）。
 * **廉价本地读不加**（read/grep/glob/edit：耗时不构成策略输入，加了只是刷屏）。
 *
 * 为什么放 dispatch 而不是让每个工具自己报：耗时是**调度侧的事实**，一处量、一处加，才不会出现
 * 「这个工具报了、那个没报」的漂移；工具自己报还容易把「用户等待」与「执行」两段时间混起来。
 */
export function 要耗时头(toolName: string, meta: ToolMetadata | undefined): boolean {
  if (meta?.shell === true || meta?.interactiveShell === true) return true
  if (meta?.external === true) return true
  if (toolName.startsWith('mcp__')) return true
  return meta?.capability === 'subagent' || meta?.capability === 'workflow' || meta?.capability === 'team'
}

/** 把耗时头加在正文最前面（只对**字符串**正文加；对象结果是结构化载荷，硬塞一行反而破坏它的形状）。 */
export function 加耗时头(output: unknown, ms: number | undefined): unknown {
  if (ms === undefined || typeof output !== 'string') return output
  return `[耗时 ${(ms / 1000).toFixed(1)}s]\n${output}`
}

export function toolResultFailed(output: unknown): boolean {
  return output !== null && typeof output === 'object' && 'error' in (output as Record<string, unknown>)
}

interface ToolCallResult {
  toolCallId: string
  toolName: string
  maxResultSizeChars?: number
  output: unknown
  images?: readonly ToolResultImage[]
  /** 否定退出码语义（命令类工具；见 `ToolOutcome`）。不过结果预算。 */
  exitSemantics?: ExitSemantics
  /** 假绿证据（命令类工具；见 `ToolOutcome`）。不过结果预算。 */
  falseGreen?: FalseGreenEvidence
  /** 等待自报（`ToolOutcome.success.unchanged`）：本批执行后回喂重复追踪器。不过结果预算。 */
  unchanged?: true
  /** 结构化载荷（`ToolOutcome.success.data`，`X-01`）：只给渲染层，不过结果预算、不喂 LLM。 */
  data?: unknown
}

export function createToolDispatchStep(config: {
  next?: string
  maxConcurrency?: number
  /**
   * **主会话的单一事件串行器**（`P0-1`；装配方注入 `makeAnnotator`）。执行意图 `tool/intent` 必须走它——
   * 工具自身也会经同一个 annotator append 事件（`goal`/`todo`/`subagent`），两条独立 promise 链各自
   * `log.nextSeq()` 会撞号（实测：同批 `goal` + `todo_write` ⇒ `seq 不单调`）。
   * 不传 ⇒ 本步自己串行（只给直接构造 step 的测试/宿主用）。
   */
  annotate?: (event: EventBody) => Promise<void>
} = {}): Step {
  // 出口可配：denial-guard 要插在「每批工具结果之后、回到 request 之前」（spec/policy.md 拒绝熔断）
  const next = config.next ?? BUDGET_GUARD_STEP_ID
  // 批内并发上限（spec/parallel-tools.md 演进）：默认 10；非法值在 mapWithConcurrency 里 fail loud
  const maxConcurrency = config.maxConcurrency ?? DEFAULT_MAX_PARALLEL_TOOLS
  return {
    id: 'tool-dispatch',
    run: async (ctx: StepContext, log: EventLog) => {
      const tools = ctx.tools ?? new ToolRegistry()
      const decision = ctx.decision
      if (!decision) throw new Error('tool-dispatch: ctx 缺 decision 装配')
      if (tools.list().length === 0) throw new Error('tool-dispatch: ctx 未装配任何工具')

      const sessionId = log.state.sessionId
      if (!sessionId) throw new Error('tool-dispatch: 日志无 sessionId')

      // 单结果预算的全局上限（issue #42，`DALUO_TOOL_RESULT_MAX_CHARS`）：**任何工具执行之前**解析一次，
      // 本批共用。坏值在这里 fail loud —— 静默退回 50_000 会让「我明明设了 8000」变成查不出的悬案。
      // 只读进程环境（与 `DALUO_SNAPSHOT_DIR` 同款：这是预算参数，不该由仓库内容决定）。
      const 结果上限 = resultLimitFromEnv(process.env)

      const calls = pendingCalls(log)
      if (calls.length === 0) {
        // 无待执行 tool-call（异常状态，fail loud——tool-dispatch 不应在无 call 时被调到）
        throw new Error('tool-dispatch: 日志中无待执行的 tool-call')
      }

      // 重复工具调用提醒（advisory，对齐 dsh repeat-tool-reminder）：观测本轮将执行的 call 链，
      // 命中阈值 → push 提醒（request step 下一轮消费注入）。只提醒、不否决——工具照常执行。
      if (ctx.repeatTracker && ctx.pendingReminders) {
        for (const call of calls) {
          // shell 元数据从注册表取：class 档只对 shell 计数（spec/repeat-reminder.md 决策 9.1）
          const r = ctx.repeatTracker.observe(call.toolName, call.input, {
            shell: tools.get(call.toolName)?.shell === true,
          })
          if (r) ctx.pendingReminders.push(r)
        }
      }

      // 段1：执行**有界并行**（mapWithConcurrency 保 calls 顺序 + 上限；spec/parallel-tools.md 演进）；
      // readSet/fileState 跨轮（read-first + 文件门，ctx 装配）
      const readSet = ctx.readSet ?? new Set<string>()
      const fileState = ctx.fileState ?? new Map<string, import('./file-gate.ts').FileStamp>()
      // 会话归属：**从事件日志推导**（纯函数；跨 run 一致，不引入第二份状态），本批算一次
      const ownedPaths = sessionWrittenPaths(log.snapshot())
      // **每次调用的出处**（G4-19；自审修正）：seq = 承载这条 tool-call 的 `message/assistant` 事件的 seq。
      // 从日志直接查（不缓存、不引第二份状态）——与 `ownedPaths` 同款：dispatch 同时握着 log 与 call。
      // 位置在打点之前：**同一个 seq 两处用**（① 快照记下自己对应的会话位置，`G3-14` 的消息级回退靠它对齐；
      // ② executeCall 的工具执行回执），不重复查一遍。
      const 出处 = new Map<string, { sessionId: string; seq: number }>()
      // 顺手收集用户消息的 seq：**轮起点快照的位置**就是「发起这一轮的那条 `message/user`」
      // （与 `server/turn-changes.ts` 的 `定位回合` 同一口径；会话开头没有用户消息 = 0）。
      // 一次遍历拿两样，不为轮起点再 snapshot 一遍。
      const 用户seq们: number[] = []
      for (const event of log.state.messages.length > 0 ? log.snapshot() : []) {
        if (event.type === 'message/user') {
          用户seq们.push(event.seq)
          continue
        }
        if (event.type !== 'message/assistant') continue
        for (const part of event.content) {
          if (part.type === 'tool-call') 出处.set(part.toolCallId, { sessionId: event.sessionId, seq: event.seq })
        }
      }
      // 这批调用的会话位置 = 其中**最早**的那条（同一批通常来自同一条 assistant 消息）
      const 本批seq = calls
        .map((c) => 出处.get(c.toolCallId)?.seq)
        .filter((s): s is number => s !== undefined)
        .reduce<number | undefined>((min, s) => (min === undefined || s < min ? s : min), undefined)
      /**
       * **轮起点打点**（`spec/web-turn-changes.md` 演进节）：这一轮**第一次**跑工具之前，打一次**全树**点。
       *
       * 为什么与下面的「变更前」打点并存而不合并：那个只为文件类工具打（`paths` = 工具入参），
       * 用处是消息级回退；而回合改动卡要的是「这一轮的时间窗」——bash 与子代理写的文件根本不在任何
       * 工具入参里，只打 `paths` 等于没打（实测：一次审计会话 74 次工具调用、零次写工具 ⇒ 卡为空）。
       * 两套点用不同后缀（`#turn=` / `#seq=`），回退链路按 `seq` 过滤，互不干扰。
       *
       * 位置在**所有工具之前**（含 bash）：`本轮key` = 本批之前最近的那条用户消息，与 `定位回合` 同口径。
       * 同一轮只打一次（`checkpointTurnStart` 内部按 `会话#轮` 去重）；永不抛、可关、无 cwd 不猜。
       */
      await checkpointTurnStart({
        cwd: ctx.workspace?.cwd,
        env: process.env,
        ...(出处.get(calls[0]!.toolCallId) !== undefined
          ? { sessionId: 出处.get(calls[0]!.toolCallId)!.sessionId }
          : {}),
        turn: 本轮key(用户seq们, 本批seq),
      })
      // 变更**前**打点（spec/workspace-rewind.md；P0-8 第二片）：这批要跑文件类工具就先把当前状态快照下来。
      // 位置在 executeCall **之前**是对的——打在之后就撤销不了这一次改动了（那时快照已含改后内容）。
      // 永不抛（引擎保证 + helper 再兜一层）；无 cwd / 关了 / 非文件类工具 → 静默 no-op，不打扰工具循环。
      await checkpointBeforeMutation({
        cwd: ctx.workspace?.cwd,
        env: process.env,
        pending: calls.map((c) => ({ toolName: c.toolName, input: c.input })),
        ...(本批seq !== undefined ? { seq: 本批seq } : {}),
      })
      // 批的**开始时刻**（`G8-30`）：批边界事件要记「这批是什么时候开跑的」（与 tool/result 的 ts 一起
      // 就能看出「并发还是串行」——串行的批，其结果的 ts 会明显晚于 startedAt）。
      const 批开始 = new Date().toISOString()
      /**
       * **同一批里重复写同一路径**（`G2-37`，spec/file-write.md）：同一批的调用是**并发**跑的，
       * 两个写同一个文件的调用会各自「读 → 算 → 写」于对方落盘之前 —— 后写的把先写的成果整段丢掉，
       * 而**两边都报成功**。串行队列（`G2-39`）只保证不互相截断，结果仍是「一方覆盖另一方且两边都成功」；
       * 那种状态模型没法自查，所以这里**直接拒**后出现的那个（并点名是同一批的冲突）。
       */
      /**
       * **执行意图的写入口**（`P0-1`，spec/session-event.md）。
       *
       * **必须走装配方给的那条串行器**（`config.annotate`，与工具自身的 annotate 同一条链）：工具也会
       * 在 `run` 里 append 事件（`goal/set`、`todo/update`、`subagent/start`），而 executeCall 的并行
       * 工具与这里的意图是**同一批并发**——两条各自 `log.nextSeq()` 的链必然撞号（实测症状：
       * `EventLog: seq 不单调`）。没装配 annotate 才退回本步自己的尾巴（只给直接构造 step 的测试）。
       */
      let 意图尾巴: Promise<void> = Promise.resolve()
      const 记执行意图 = (意图: { toolCallId: string; toolName: string; input: unknown }): Promise<void> => {
        const 摘要 = 意图摘要(意图.input)
        const 事件: EventBody = {
          type: 'tool/intent',
          toolCallId: 意图.toolCallId,
          toolName: 意图.toolName,
          inputDigest: 摘要.inputDigest,
          inputChars: 摘要.inputChars,
        }
        if (config.annotate !== undefined) return config.annotate(事件)
        意图尾巴 = 意图尾巴.then(async () => {
          await log.append({ sessionId, seq: log.nextSeq(), ts: new Date().toISOString(), ...事件 } as never)
        })
        return 意图尾巴
      }
      const 本批写过的 = new Set<string>()
      // 工具组激活态（与 request 过滤同一份 fold）：组门本身在 `executeCall` 入口（单一实现，
      // REPL 内层同样受它约束）；这里只把状态传下去。
      const 激活组 = new Set(log.state.activatedToolGroups)
      /** 一条调用的执行体（含批内重复写拒）；只读并行 / 副作用串行两条调度路径共用。 */
      const 执行一条 = (call: { toolCallId: string; toolName: string; input: unknown }): Promise<ToolCallResult> => {
        const 目标s = 本批写目标s(call, tools)
        const 重复 = 目标s.find((p) => 本批写过的.has(p))
        if (重复 !== undefined) {
          return Promise.resolve({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: {
              error: `同一批里有另一个调用也要写 ${重复}：这条被拒（两个调用并发跑，后写的会整段盖掉先写的，而两边都会报成功）。先按那条的结果读回文件，再改这一处。`,
              code: 'duplicate-write-in-batch',
            },
          })
        }
        for (const p of 目标s) 本批写过的.add(p)
        return executeCall(decision, tools, call, readSet, fileState, ctx.askUser, log.state.planMode, ctx.signal, ownedPaths, 出处.get(call.toolCallId), {
          ...(ctx.onToolCall ? { onToolCall: ctx.onToolCall } : {}),
          ...(ctx.onToolResult ? { onToolResult: ctx.onToolResult } : {}),
        }, ctx.askPermission, ctx.sessionGrants, ctx.permissionOrigin,
        // 会话工作目录现取自**日志 fold**（单一来源）：`ctx.workspace.cwd` 是本次 run 的**起点根**，
        // 切过目录之后它就过期了 —— 这里传的是「执行基点」，两者不是一回事（`G3-43`）。
        当前工作目录(log.state, ctx.workspace?.cwd),
        // 会话日志文件（`G2-44`）：命令过程帧按它分会话（与 `/live`、`/events` 同一个键）。
        log.file,
        // 执行意图（`P0-1`）：所有闸放行后、tool.run 之前落 `tool/intent`。
        记执行意图,
        // 外部 hook 幂等回执（`P1-j`）：本批共享一份（同一 tool-call 的重检/重放认得出副作用已发生）
        { sessionId, receipts: hookReceiptsFor(log, config.annotate) },
        // `R-01`：REPL 的会话级 vm 以它为键
        sessionId,
        // 工具组激活态（V-07）：组门在 executeCall 入口统一判
        激活组)
      }
      /**
       * **副作用串行 + exec 失败屏障**（`P1-a`，spec/parallel-tools.md 演进「副作用串行」）。
       *
       * 三条规则：①**只读调用照旧有界并行**（性能与判据都不动）；②**副作用**（`readOnly !== true`：
       * 写/编辑/命令）**按 calls 顺序一条条跑**——并发写不同文件时各自的「读-算-写」中间态互相不可见，
       * 两条命令同时改工作区时「谁基于谁的状态」也说不清；③本批**任一 shell 工具失败** ⇒ 后续副作用
       * **不执行**（回一条 `skipped-prior-failure`）：命令失败 = 工作区状态未知（可能改了一半），
       * 继续盲跑后面的写/命令只会把失败埋得更深。
       *
       * 屏障只由 **shell** 失败设立：写/编辑失败通常是「参数或目标不对」，不该连坐后面的独立写入。
       */
      const executions: ToolCallResult[] = new Array(calls.length)
      const 下标 = new Map(calls.map((c, i) => [c.toolCallId, i]))
      const 只读 = calls.filter((c) => tools.get(c.toolName)?.readOnly === true)
      const 副作用 = calls.filter((c) => tools.get(c.toolName)?.readOnly !== true)
      await mapWithConcurrency(只读, maxConcurrency, async (call) => {
        executions[下标.get(call.toolCallId)!] = await 执行一条(call)
      })
      let 失败屏障: { toolCallId: string; toolName: string } | undefined
      const 跳过的 = new Set<string>()
      for (const call of 副作用) {
        const i = 下标.get(call.toolCallId)!
        if (失败屏障 !== undefined) {
          跳过的.add(call.toolCallId)
          executions[i] = {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: {
              error: `未执行：同一批里前一个命令失败（${失败屏障.toolCallId} ${失败屏障.toolName}）——批内副作用按序串行，命令失败后工作区状态未知（可能改了一半），后续写/命令不再盲跑。先看那条失败原因，修好后单独重试这一步。`,
              code: 'skipped-prior-failure',
            },
          }
          continue
        }
        const r = await 执行一条(call)
        executions[i] = r
        if (tools.get(call.toolName)?.shell === true && toolResultFailed(r.output)) {
          失败屏障 = { toolCallId: call.toolCallId, toolName: call.toolName }
        }
      }

      // **批边界落日志**（`G8-30`，`spec/parallel-tools.md` 演进）：`mapWithConcurrency` 的分组**只活在内存里**
      // （tool/result 是执行完**串行** append 的）⇒ 事后问「哪些调用是一起跑的」谁也答不上来。
      // 一条事件就够（低基数、可回放），且**能力无关**：它记的是「调度事实」，不是进度流。
      // `ignorable: true`（纯结构信息，不进投影）——旧版读到它跳过即可。
      await log.append({
        sessionId,
        seq: log.nextSeq(),
        ts: new Date().toISOString(),
        type: 'tool/batch',
        ignorable: true,
        toolCallIds: calls.map((c) => c.toolCallId),
        startedAt: 批开始,
        ok: executions.filter((e) => !toolResultFailed(e.output)).length,
        failed: executions.filter((e) => toolResultFailed(e.output)).length,
        ...(跳过的.size > 0 ? { skipped: 跳过的.size } : {}),
      })

      // **等待自报回喂**（spec/repeat-reminder.md 决策 10）：`observe` 在执行**前**判「算不算重复」，
      // 而「这次是不是在等」只有跑完才知道 —— 故按 calls 顺序一对一回喂（`mapWithConcurrency` 保序）。
      // 早退分支（没走 `executeCall` 的那条，如批内重复写）没有 `unchanged` ⇒ 记 false（不豁免）。
      // 这一行是**本刀的因果链**：删掉它，等待语义就退化成「只认第一次」，`doom-loop` 的豁免
      // 与 tracker 的 exact 链会各自为政（变异验证点）。
      if (ctx.repeatTracker) {
        for (const e of executions) ctx.repeatTracker.记结果(e.unchanged === true)
      }


      // 产物根按 sessionId 嵌套（ctx.toolResultsDir/<sessionId>）：防跨会话同名 toolCallId 覆盖溢出文件。
      // 无根 → 内联省略 fallback（每项自限；批聚合需产物根，spec §7 诚实语义）。
      const budgetDir = ctx.toolResultsDir
        ? join(ctx.toolResultsDir, sessionId.replace(/[^a-zA-Z0-9._-]/g, '_'))
        : undefined
      const outputs = await budgetTurn(executions, budgetDir, { maxResultChars: 结果上限 })

      /**
       * **`cat` 看过也算读过**（`G2-10`，spec/tools.md 演进节）：上面那一步之后才知道每条结果的**最终**形态，
       * 于是这里补一次记账 —— **三个条件都成立**才算：①这条 bash 是「整份查看一个文件」；②它成功了；
       * ③结果**完整到达模型**（没被换 stub / 中段省略）。第③条不能省：截断的查看不算「看过整份」，
       * 把它算上等于给 read-first 门开后门（模型凭预览就整份覆盖）。
       */
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!
        if (call.toolName !== BASH) continue
        if (toolResultFailed(outputs[i])) continue
        const 参数 = 整份查看的文件(String((call.input as { command?: unknown })?.command ?? ''))
        if (参数 === undefined) continue
        if (!输出完整(outputs[i])) continue
        const 绝对 = resolve(当前工作目录(log.state, ctx.workspace?.cwd) ?? process.cwd(), 参数)
        if (!(await stat(绝对).then((st) => st.isFile(), () => false))) continue
        readSet.add(绝对)
        await recordFileState({ op: 'read', path: 绝对, state: fileState, viaShell: true })
      }

      // 段2：append 串行（tool/result 按 seq 顺序写——事件日志真相有序，EventLog.append 校验 seq 单调）
      let seq = log.nextSeq()
      for (let i = 0; i < executions.length; i++) {
        const { toolCallId } = executions[i]!
        const 图像 = executions[i]?.images
        const 语义 = executions[i]?.exitSemantics
        const 假绿 = executions[i]?.falseGreen
        const 在等 = executions[i]?.unchanged
        const 载荷 = executions[i]?.data
        const 工具 = tools.get(calls[i]!.toolName)
        const 呈现 = 工具?.present === undefined ? undefined : 工具.present((calls[i]!.input ?? {}) as Record<string, unknown>)
        await log.append({
          sessionId,
          seq,
          ts: new Date().toISOString(),
          type: 'tool/result',
          toolCallId,
          output: outputs[i], // executeCall 已产原始产物 → budgetTurn 预算后的事件形态（full ≤ 限额 / stub / 省略）
          ...(呈现 === undefined ? {} : { present: 呈现 }), // 工具自带的人话标题（呈现层优先用它）
          ...(图像 === undefined || 图像.length === 0 ? {} : { images: [...图像] }), // 图像引用**不过结果预算**（见 ToolCallResult 注释）
          ...(语义 === undefined ? {} : { exitSemantics: 语义 }), // 同上：退出码语义不过预算
          ...(假绿 === undefined ? {} : { falseGreen: 假绿 }), // 同上：假绿证据不过预算
          ...(在等 === undefined ? {} : { unchanged: 在等 }), // 同上：等待自报不过预算（重复门读它）
          ...(载荷 === undefined ? {} : { data: 载荷 }), // 同上：结构化载荷不过预算、不喂 LLM（X-01）
        })
        seq += 1
      }
      // 回合结束（spec/tool-registry.md 演进节）：批内**任一** call 命中 `concludesTurn` 工具 →
      // 执行与落盘照常（上面已完成），但出口走 end；产出交给 runner 作 reply。
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i]!
        // 只有「只要计划」的 run 才把交计划当收尾（spec/plan-mode.md 演进节）；
        // 否则只退出计划模式、回合继续 → 模型带着计划进入实现（对齐 claudecode 批准后 start coding）
        if (tools.get(call.toolName)?.concludesTurn === true && ctx.planOnly === true) {
          const raw = executions[i]?.output
          ctx.turnConclusion = { toolName: call.toolName, output: typeof raw === 'string' ? raw : JSON.stringify(raw) }
          return { next: 'end', reason: 'turn-concluded' }
        }
      }
      // 游标回归：LLM 看 result 继续。先过**预算守门**（spec/budget.md）——分支是 step 不是 if
      return { next }
    },
  }
}

/**
 * 这一轮的位置键（`web-turn-changes` 演进节）：**本批之前最近的一条用户消息**的 seq。
 *
 * 一条用户消息都没有 ⇒ `0`（会话开头、用户还没说话就先跑工具的那一轮）——与
 * `server/turn-changes.ts` 的 `定位回合` 完全同一口径，服务端靠它把「轮起点快照」对到某一轮上。
 * 用「严格早于本批」而不是「≤」：本批的 tool-call 一定在它自己的 assistant 消息之后，
 * 而用户消息永远在 assistant 之前，两种写法结果相同——但 `<` 不会因为 seq 相等而把下一轮的
 * 用户消息错认成这一轮的（seq 相等在现有事件序列里不会发生，这里是防御性的写法）。
 */
function 本轮key(用户seq们: readonly number[], 本批seq: number | undefined): number {
  let 最大: number | undefined
  for (const seq of 用户seq们) {
    if (本批seq !== undefined && seq >= 本批seq) continue
    if (最大 === undefined || seq > 最大) 最大 = seq
  }
  return 最大 ?? 0
}
