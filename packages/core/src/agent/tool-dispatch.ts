/**
 * tool-dispatch step（spec/tool-loop.md 决策 3 + spec/parallel-tools.md）：
 * 消费 fold 态 toolCalls map 中「待执行」的 call，三阶段 waterfall（pre-execute→execute→post-execute）→ append tool/result → 回 request。
 * 执行并行 + append 串行（工具 run 并发，tool/result 事件按 seq 顺序写——事件日志真相有序）。
 * 单一真相源：不反向扫描 messages（fold 已把 tool-call 提取进 toolCalls）——原则①。
 */
import type { Step, StepContext } from '../session/scheduler/scheduler.ts'
import type { EventLog } from '../session/event-log.ts'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { asPolicyDenied, POLICY_DENY_PREFIX } from './denial.ts'
import { dispatchPreExecute, dispatchExecute, dispatchPostExecute } from '../hooks/decision-points.ts'
import { 当前工作目录 } from '../session/working-directory.ts'
import { permissionOptionsFor, type PermissionOption, type RiskLevel } from './permission-options.ts'
import type { PermissionAnswer, PermissionRequest } from '../session/ask-channel.ts'
import { sessionWrittenPaths } from './session-files.ts'
import type { ToolPreExecution, ToolExecution, ToolPostResult } from '../hooks/decision-points.ts'
import { parametersToZod } from './tool-schema.ts'
import { budgetTurn, 结果展示预览 } from './tool-result-budget.ts'
import { checkpointBeforeMutation } from '../workspace/mutation-checkpoint.ts'
import { gateFileAccess, recordFileState, type FileState, type ReadSlice } from './file-gate.ts'
import { BUDGET_GUARD_STEP_ID } from './budget.ts'
import { BASH } from './tools/names.ts'
import { 整份查看的文件, 输出完整 } from './shell-views.ts'
import { ToolRegistry } from './tool-registry.ts'
import { 建命令通道 } from './command-stream.ts'
import type { Tool, ToolMetadata, ToolOutcome } from './tool.ts'
import type { ToolResultImage, AskOrigin } from '../session/event/schema.ts'
import type { ExitSemantics } from './command-semantics.ts'
import type { FalseGreenEvidence } from './false-green.ts'

/** 待执行的 call = fold toolCalls 里无 output 的 entry（刚声明未执行；历史已执行的都有 output）。 */
function pendingCalls(log: EventLog): { toolCallId: string; toolName: string; input: unknown }[] {
  return [...log.state.toolCalls.values()].filter((c) => !('output' in c))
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
  if (typeof d.path === 'string') return [{ path: d.path, slice: sliceOf(d) }]
  if (Array.isArray(d.edits)) {
    return d.edits
      .filter((e): e is Record<string, unknown> => !!e && typeof (e as Record<string, unknown>).path === 'string')
      .map((e) => ({ path: e.path as string }))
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
 * 工具 run 的 **dispatch 级截止**（spec/tool-registry.md「演进：timeoutMs 接线」）。
 *
 * **只包 run**，不包 policy 与 `askUser`——用户在权限确认上思考几分钟是正常的，不该被工具超时打断。
 * **用 race 而非只 abort**：Node 的 `fs/promises` 不认 AbortSignal，只 abort 的话那次读永远不会返回
 * （FIFO 探针见 spec/compat-guards.md §3）；race 让 dispatch 先拿到 error result，
 * 同时仍把 abort 传给工具——**响应信号的工具会被真停**，不响应的会留一个悬空 promise
 * （进程内运行态，进程死即灭；诚实标注：杀不掉它，只是不再阻塞 run）。
 * 未声明 `timeoutMs` → 原样调用（零回归）。
 */
async function runToolWithDeadline(
  tool: Tool,
  input: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<ToolOutcome> {
  const timeoutMs = tool.timeoutMs
  if (timeoutMs === undefined) return tool.run(input, signal)
  const ctrl = new AbortController()
  const forward = (): void => ctrl.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason)
    else signal.addEventListener('abort', forward, { once: true })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<ToolOutcome>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort(new Error(`工具 ${tool.name} 超时 ${timeoutMs}ms`))
        resolve({
          kind: 'error',
          message: `tool-dispatch: ${tool.name} 执行超时（${timeoutMs}ms）——已停止等待（工具可能仍在后台运行）`,
        })
      }, timeoutMs)
    })
    return await Promise.race([tool.run(input, ctrl.signal), deadline])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    signal?.removeEventListener('abort', forward)
  }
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
 * 「改后批准」的轮数上限（`spec/permission-response.md` 决策 2）。
 *
 * 参考实现**没有**上限（它的循环由人 + GUI 驱动，每一轮都要人动手）；daluo 的通道是
 * **程序可调**的（`/answer` 是 HTTP 端点）⇒ 无上限等于**一个客户端 bug 就能让会话永久挂住**。
 * 到顶即拒（fail-safe 偏拒），**不是放行**。
 */
const MAX_MODIFY_ROUNDS = 3

/** ask 的一轮（重检后可能换一份：新的 question / 新的注入 input / 新的选项）。 */
interface AskRound {
  question: string
  input?: unknown
  options?: PermissionOption[]
  allowModify?: boolean
  /** 这次确认的风险档（`spec/permission-response.md` 演进 S-03）——请求方声明，随请求上 wire。 */
  riskLevel?: RiskLevel
}

/** 一轮确认的结果（执行侧只看这三种）。 */
type AskOutcome =
  | { kind: 'allow'; input: unknown }
  | { kind: 'modify'; input: unknown }
  | { kind: 'deny'; reason: string }

/**
 * 解决一次权限询问（`spec/permission-response.md` 决策 2/3）——**唯一**的 ask 收口。
 *
 * 三件事在这里同时成立，缺一不可：
 * ①**选项由请求方给出**：policy 给了就用它；第三方 policy 插件没给就补一套**最保守**的
 *   （`once` 档：不给会话选项——没人声明过这次确认能被记住，我们不替请求方发明会话语义）。
 * ②**改后批准必须重过 policy**：改写后的输入**不许沿用改写前的放行**（参考
 *   `permission-flow.ts:240-255` 的注释原文「修改后的输入不能沿用修改前的权限结果」），
 *   且重检后仍是 ask 就**再问一轮**（不是「改了就放」），并**有界**（见 `MAX_MODIFY_ROUNDS`）。
 * ③**改写后的输入先过 schema**：否则它会一路走到段3 才以普通参数错误收尾——
 *   那是把「用户改的」与「模型写错的」混成一种失败。
 */
async function resolvePermissionAsk(args: {
  decision: import('@daluo/cordis').Context
  preExec: ToolPreExecution
  first: AskRound
  callInput: unknown
  toolName: string
  tool?: Tool
  askUser?: (question: string) => Promise<boolean>
  askPermission?: (request: PermissionRequest) => Promise<PermissionAnswer>
  /**
   * 本次判定的**来源**（`spec/permission-provenance.md`）：本次 run 是某个子运行（子代理 / workflow node /
   * 团队成员）时由装配方给出，**原样贴进每一次请求**（含「改后批准」的后续轮——是**谁**在问不随轮次变）。
   * 主 run 不传 ⇒ 请求不带来源（不替请求方发明）。
   */
  permissionOrigin?: AskOrigin
}): Promise<{ kind: 'allow'; input: unknown } | { kind: 'complete'; output: unknown } | { kind: 'deny'; error: string }> {
  // 一条通道都没有 ⇒ 现状逐字不变（fail-safe deny，且**不写事件**——这条路径本来就不经过通道）
  if (args.askPermission === undefined && args.askUser === undefined) {
    return { kind: 'deny', error: `${POLICY_DENY_PREFIX}无交互通道，已拒绝——fail-safe（${args.first.question}）` }
  }
  /** 一轮的选项：请求方给了就用它；没给补最保守的一套（见函数头注①）。 */
  const 选项 = (轮: AskRound): PermissionOption[] =>
    轮.options ?? permissionOptionsFor({ 可会话记忆: false, 允许改写: 轮.allowModify === true })
  let 轮 = args.first
  for (let 次数 = 0; ; 次数 += 1) {
    /**
     * 上限判在**问之前**：连续改写把轮数耗光时，**不再白问一次注定失败的确认**
     * （用户在这一轮只有「允许」或「拒」两种能成功的答案，而他要的正是「再改一次」）。
     */
    if (次数 >= MAX_MODIFY_ROUNDS) {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后批准次数超过上限（${MAX_MODIFY_ROUNDS}）——已拒绝` }
    }
    let 结果: AskOutcome
    if (args.askPermission !== undefined) {
      const 答 = await args.askPermission({
        question: 轮.question,
        toolName: args.toolName,
        input: 轮.input ?? args.callInput,
        options: 选项(轮),
        ...(轮.allowModify === true ? { allowModify: true } : {}),
        ...(轮.riskLevel !== undefined ? { riskLevel: 轮.riskLevel } : {}),
        // 来源（S-06）：本次 run 是谁的子运行——每一轮都带（「谁在问」不随改写轮次变）
        ...(args.permissionOrigin !== undefined ? { origin: args.permissionOrigin } : {}),
      })
      结果 = 答.kind === 'deny'
        // `reason` 可由通道给（刀67b）：例如「写不进设置」——那时**不是**用户拒绝，混为一谈会误导。
        ? { kind: 'deny', reason: 答.reason ?? `用户拒绝（${轮.question}）` }
        : 答.kind === 'modify'
          ? { kind: 'modify', input: 答.input }
          // 三种 allow 都**只放这一次**：会话账本 / 持久规则的副作用写在**通道**那一侧（下一次判定在 policy 里读到就免问），执行侧再记一份就会漂——通道没接落盘时兜底也不放宽。
          : { kind: 'allow', input: 轮.input ?? args.callInput }
    } else {
      const 放 = await args.askUser!(轮.question)
      结果 = 放
        ? { kind: 'allow', input: 轮.input ?? args.callInput }
        : { kind: 'deny', reason: `用户拒绝（${轮.question}）` }
    }
    if (结果.kind === 'deny') return { kind: 'deny', error: `${POLICY_DENY_PREFIX}${结果.reason}` }
    if (结果.kind === 'allow') return { kind: 'allow', input: 结果.input }

    // —— 改后批准（modify）——
    const 不合规 = 校验改写输入(args.tool, 结果.input)
    if (不合规 !== undefined) {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后批准的输入不合法（${不合规}）——已拒绝` }
    }
    const 重 = dispatchPreExecute(args.decision, { ...args.preExec, input: 结果.input })
    if (重.kind === 'deny') {
      return { kind: 'deny', error: `${POLICY_DENY_PREFIX}改后的输入命中策略拒绝（${重.reason}）` }
    }
    if (重.kind === 'complete') return { kind: 'complete', output: 重.output }
    if (重.kind === 'allow') return { kind: 'allow', input: 重.input }
    // 重检后**仍是 ask** ⇒ 再问一轮（换上新的一轮：新 question / 新注入 input / 新选项）
    轮 = {
      question: 重.question,
      input: 重.input ?? 结果.input,
      ...(重.options !== undefined ? { options: 重.options } : {}),
      ...(重.allowModify !== undefined ? { allowModify: 重.allowModify } : {}),
      ...(重.riskLevel !== undefined ? { riskLevel: 重.riskLevel } : {}),
    }
  }
}

/**
 * 这次 ask 能不能被**会话授予**直接免掉（`spec/permission-response.md` 决策 3）。
 *
 * 两个条件都要满足：
 * ①**请求方给了会话选项**（`options` 里有 `allow-session`）——`plan` 只读约束与交互式终端那两档不给，
 *   于是「临时约束不许被一个按钮掀翻」是**选项表**保证的，不靠这里记得；
 * ②该工具在本会话里**真的被授予过**（账本说的）。
 *
 * **为什么读门在这一层而不是 policy**：policy 按根装配一份，会话授予是每会话一份——
 * 在 policy 里查就得引入「当前会话」这种可变全局，两个会话并发时会串权；而这里的 ctx 天然是会话级。
 * **它碰不到 `deny` 硬规则**：policy 的 deny 在 ask 之前就返回了，根本走不到这一段（有判据）。
 */
function 会话已授予(
  pre: { options?: PermissionOption[] },
  grants: { has(toolName: string): boolean } | undefined,
  toolName: string,
): boolean {
  if (grants === undefined) return false
  if (!(pre.options ?? []).some((o) => o.optionId === 'allow-session')) return false
  return grants.has(toolName)
}

/**
 * schema 校验（**与段3 的 innermost 同一份实现**：`parametersToZod`——不抄第二套）。
 * 不合法 ⇒ 返回原因（可读的 issues 串）；合法 ⇒ `undefined`。
 */
function 校验改写输入(tool: Tool | undefined, input: unknown): string | undefined {
  if (tool === undefined) return '未注册的工具'
  const parse = parametersToZod(tool.parameters).safeParse(input as Record<string, unknown>)
  return parse.success ? undefined : parse.error.issues.map((i) => i.message).join('; ')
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
    onToolResult?: (e: { toolCallId: string; toolName: string; ok: boolean; summary: string; preview: string }) => void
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
): Promise<ToolCallResult> {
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
  ): ToolCallResult => {
    const ok = !toolResultFailed(output)
    const preview = 结果展示预览(output, call.toolName, (images?.length ?? 0) > 0)
    progress?.onToolResult?.({ toolCallId: call.toolCallId, toolName: call.toolName, ok, summary, preview })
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
  const preExec: ToolPreExecution = {
    toolCallId: call.toolCallId, toolName: call.toolName, input: 带调用号, meta,
    mode: planMode ? 'plan' : 'normal',
    // 会话工作目录（`G3-43`）：与 `mode` 同款——取自 fold，交给 policy 当**执行基点**。
    // 缺席（无工作区）就不带这个字段 ⇒ policy 落回边界根（行为与加它之前逐字相同）。
    ...(工作目录 !== undefined ? { 工作目录 } : {}),
  }
  const pre = dispatchPreExecute(decision, preExec)
  let input: unknown = 带调用号
  if (pre.kind === 'deny') {
    // 前缀用共享常量（denial.ts）：拒绝计数靠它识别，两处各写字面量必然漂移
    return finish(asPolicyDenied(`${POLICY_DENY_PREFIX}${pre.reason}`, pre.reason)) // 结构 + 人读文案（G10-25）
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
    const 带通道 = tool.shell === true && 会话日志 !== undefined
      ? { ...(parse.data as Record<string, unknown>), 命令通道: 建命令通道(call.toolCallId, 会话日志) }
      : parse.data
    return runToolWithDeadline(tool, 带通道 as Record<string, unknown>, signal)
  })
  const 耗时ms = 计耗时 ? Date.now() - 起 : undefined

  // 段4：record 成功 run 态（确定性，进程内运行态；多 path 逐个记）
  if (outcome.kind === 'success' && fileOp) {
    for (const p of filePathsList) {
      readSet.add(p.path)
      await recordFileState({ op: fileOp, path: p.path, slice: fileOp === 'read' ? p.slice : undefined, state: fileState })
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
  const post = await dispatchPostExecute(decision, postResult)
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
 * **廉价本地读不加**（read_file/grep/glob/edit：耗时不构成策略输入，加了只是刷屏）。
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
}

export function createToolDispatchStep(config: { next?: string; maxConcurrency?: number } = {}): Step {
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
      for (const event of log.state.messages.length > 0 ? log.snapshot() : []) {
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
      const 本批写过的 = new Set<string>()
      const executions = await mapWithConcurrency(calls, maxConcurrency, (call) => {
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
        log.file)
      })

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
      })

      // 段1.5：统一结果预算（spec/result-budget.md）——A 级单结果 + B 级每批聚合，append 前落到有界 stub/省略。
      // 产物根按 sessionId 嵌套（ctx.toolResultsDir/<sessionId>）：防跨会话同名 toolCallId 覆盖溢出文件。
      // 无根 → 内联省略 fallback（每项自限；批聚合需产物根，spec §7 诚实语义）。
      const budgetDir = ctx.toolResultsDir
        ? join(ctx.toolResultsDir, sessionId.replace(/[^a-zA-Z0-9._-]/g, '_'))
        : undefined
      const outputs = await budgetTurn(executions, budgetDir)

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
