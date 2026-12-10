/**
 * 会话生命周期（拆 `server.ts` 第 22 刀）：`POST /chat` —— **建 run 句柄 → 装工具/技能/决策点 →
 * 跑一轮 → 收尾（通道/日志/团队服务/done 帧/run 状态）**。
 *
 * **搬运动机**：这是「一次真实对话」的全部生命周期，与端点表、工具装配是两件事。
 * 载体只持有那几张**跨请求共享的表**（运行中的日志、应答通道、团队服务、run 注册表），
 * 这里收的是它们的**引用**——写在别处的实例上会让跑着的那一轮看不见（单写者，见 `runningLogs` 头注）。
 *
 * **五条纪律**（每条都有判据钉着，搬的时候逐字保留）：
 * 1. **单写者**：通道必须挂在 run 内部建的那份 `EventLog` 上（`onSessionLog` 里 `createAskChannel(sessionLog)`）。
 *    另开一份会撞 `已被外部改动` → 500。
 * 2. **signal 每 run 换新**：AbortSignal 一旦 aborted 永不复位，跨 run 复用会让下一次 run 一开始就空跑
 *    （那是"点了停止之后再也跑不动"）。
 * 3. **被取消的那条不算 failed**：catch 里先看 `signal.aborted`，再按错误收尾（`finish` 幂等，
 *    finally 里那条 `cancelled` 救不回来）。
 * 4. **finally 的三件清理**：通道/日志条目/团队服务都要按 `chatLogFile` 删，并给页面发 `done` 帧
 *    （带 `dropped` 丢帧数：页面据此提示"以最终消息为准"）。
 * 5. **决策点 ctx 不在这里 dispose**：它是装配级的（按根缓存），收了会让第二个请求遇到死掉的 ctx。
 */
import { basename } from 'node:path'
import {
  AgentRunner,
  agentProfileRoots,
  agentAllowedNames,
  applyAgentProfile,
  assertExtraHeaders,
  assertLabelsOk,
  compactBudgetForModel,
  sessionBudgetFromEnv,
  EventLog,
  labelsOf,
  loadAgentProfile,
  narrowSkills,
  normalizeGoalMode,
  parseMcpServersEnv,
  profileSubagentRoles,
  resolveAgentSubagentRoles,
  RunRegistry,
  SessionLabelError,
  SETTING_UI_GOAL_MODE,
  SkillRegistry,
  toolResultsDirOf,
  type AgentProfile,
  type DecisionAssembly,
  type LlmClient,
  type PolicyProfile,
  type RunHandle,
  type Tool,
  type 遥测,
  技能事实Of,
} from '@daluo/core'
import type { BudgetTimeWarning } from '@daluo/core'
import type { ModsService } from '@daluo/core/internal'
import { 诊断单行 } from '@daluo/core/internal'
import { redactServerPaths } from './redact-paths.ts'
import {
  createAskChannel,
  globalSettingsFile,
  goalModeFromEnv,
  interruptedCallsReport,
  loadProjectDocs,
  projectDocsDisabled,
  projectDocsOptions,
  loadSettings,
  loadSettingsForProject,
  loadSettingsSync,
  SKILL,
  type AskChannel,
  type DiagnosticsProbeFn,
  type SessionGrants,
  type UserImage,
  是无通道拒绝,
} from '@daluo/core/internal'
import { dispatchPreExecute } from '@daluo/core/internal'
import { 建技能命令执行器, 改写技能行, 自动召回开着 } from '@daluo/core/internal'
import { autoExtractBoundary, type MemoryStores } from '@daluo/memory'
import { createTeamAssembly, type TeamService } from '@daluo/team'
import { resolveChatImages } from './chat-images.ts'
import { resolveSessionFile } from './events.ts'
import { FileApiError, fileErrorStatus } from './files.ts'
import type { RunAdmission } from './concurrency.ts'
import { json } from './http-primitives.ts'
import type { LiveHub } from './live-hub.ts'
import { REFERENCE_PROMPT } from './refs.ts'
import type { RouteDef } from './routes.ts'
import { sessionsDirOf } from './session-summaries.ts'
import type { ChatRequest } from './server-types.ts'
import type { ToolActivity } from './tool-activity.ts'
import type { DaluoServerOptions } from './server.ts'

export interface ChatRoutesDeps {
  /** 当前活动根（切根会变，只收 getter）。 */
  readonly root: () => string
  readonly configDir: () => string
  /** `/chat` 用到的宿主选项子集（其余选项不归这条路由）。 */
  readonly opts: Pick<
    DaluoServerOptions,
    // `budget`（issue #46）：整份运行预算——宿主自己算（如按请求头配额）时传它，优先于 `maxTurns` 与 env。
    'maxTurns' | 'budget' | 'planMode' | 'subagentRoles' | 'askUser' | 'askQuestion' | 'askPermission' | 'askTimeoutMs' | 'env'
  >
  readonly runner: AgentRunner
  readonly runs: RunRegistry
  /** 并发闸上限（`0` = 不限；`spec/web-concurrency.md`）。装配期由 `parseMaxConcurrentRuns` 解析。 */
  readonly maxConcurrentRuns: number
  /** 原子准入（reserved + 实际 running）：读 body 前同步占位，`runs.start` 后释放。 */
  readonly runAdmission: RunAdmission
  /** **运行中的活日志**（按会话文件）：通道与队列必须写进**这条**实例（单写者）。 */
  readonly runningLogs: Map<string, EventLog>
  /**
   * **每调用**的工具运行登记（`spec/web-desktop-shell.md` 的 `D-29` 修正）：`/running` 靠它交付
   * 「此刻在跑的 toolCallId 集合」。旧实现用会话级布尔代替，历史轮悬挂 intent 会被新的一轮复活成
   * 「进行中」（对抗审查 `U-33` P1-1）。
   */
  readonly toolActivity: ToolActivity
  /** 遥测（`D-26`）：null = 未配置（零开销）。每 run 一条 trace，LLM/工具挂子 span。 */
  readonly telemetry: 遥测 | null
  /** 应答通道（每 run 一个临时件）：`/answer` 从同一张表取。 */
  readonly channels: Map<string, AskChannel>
  /** 运行中的 TeamService（按会话文件；`/team` 的「运行中」只能来自它）。 */
  readonly teamServices: Map<string, TeamService>
  readonly live: LiveHub
  /** 本会话的授予账本（读门与通道**同一个实例**：「批了就不再问」靠这条）。 */
  readonly grantsFor: (logFile: string) => SessionGrants
  /** 当前连接（`applyActive` 会整条换掉它，按值传等于给模块一个旧连接的快照）。 */
  readonly llm: () => LlmClient
  /** 把本请求的会话权限档绑定到当前异步上下文（并发会话不串台）。 */
  readonly setRequestProfile: (value: PolicyProfile | undefined) => void
  /** 当前请求生效档（会话档 ?? 启动档）：技能插值执行器只在全权档执行。 */
  readonly currentProfile: () => PolicyProfile
  /** 工具装配（懒建一次、进程级复用）：走 core 的 `assembleTools`，与 CLI/MCP 同一个入口。 */
  readonly buildTools: () => Promise<{ tools: readonly Tool[]; memory?: MemoryStores; probe?: DiagnosticsProbeFn; mcpServerNames?: readonly string[] }>
  /** 技能注册表：**每 run 建一次**，因为发现根要跟着当前工作区走。 */
  readonly buildSkills: () => SkillRegistry | undefined
  /** 技能授权（`spec/builtin-skills.md` §3）：按 sessionId 分桶，与 policy 的 `rules` 取值函数同一份。 */
  readonly skillGrants: import('@daluo/core').会话技能授权
  /** 决策点装配（spec/plugin-system.md 决策 6）：按根缓存，与页面侧同一份。 */
  readonly decisionFor: (probe: DiagnosticsProbeFn | undefined, builtinTools: readonly Tool[]) => Promise<DecisionAssembly>
  /** 会话生效模型：日志里的 model-changed ?? 设置默认 ?? 客户端自带。 */
  readonly modelFor: (logFile: string | undefined) => Promise<{ model: string; source: 'session' | 'settings' | 'client' }>
  /** 用户配置里当前那条提供方（带 `models` 清单）：每模型窗口要用它（决策 64）。 */
  readonly activeProviderCfg: () => Promise<Parameters<typeof compactBudgetForModel>[0]>
  /** 压缩预算基线（设置面板可改；每模型窗口在这之上按 `chosenModel` 重算）。 */
  readonly compact: Parameters<typeof compactBudgetForModel>[2]
  /** 新会话文件名（`s-<毫秒>.jsonl`，同毫秒不撞名）：占号在载体侧的那个模块级集合里。 */
  readonly newLogFile: (root: string, ts: number) => string
  /** 子运行的按模型预算（`G5-57`）：角色/成员/席位换了模型时窗口要跟着换。 */
  /** 插件 mods（`X-03`）：派发 `session.start` / `turn.start`。 */
  readonly mods: () => ModsService
  readonly compactForModelResolver: (
    provider: Parameters<typeof compactBudgetForModel>[0],
    compact: Parameters<typeof compactBudgetForModel>[2],
    env: Record<string, string | undefined>,
  ) => (model: string) => Parameters<typeof compactBudgetForModel>[2]
}

/** 每个会话只派发一次 `session.start`（进程内运行态；进程死即灭）。 */
const 已派发会话 = new Set<string>()

/**
 * 派发 mod 生命周期钩子：`session.start` 每会话一次、`turn.start` 每轮一次。
 * **失败不影响会话**：钩子是扩展面，不能把一次 /chat 拖死。
 */
export function 派发mod钩子(
  mods: Pick<ModsService, '钩子'>,
  logFile: string,
  cwd: string,
  已派发: Set<string> = 已派发会话,
  收当前轮?: (reason: string) => void,
): void {
  const 钩子选项 = 收当前轮 === undefined ? undefined : { 收当前轮 }
  // 去重键要带 root：不同工作区可能有同名会话文件
  const 键 = `${cwd}\u0000${logFile}`
  if (!已派发.has(键)) {
    try {
      mods.钩子('session.start', { session: logFile, cwd }, 钩子选项)
      // **成功后再记**：一次瞬时失败不该让这个会话永远收不到 session.start
      已派发.add(键)
    } catch {
      // session.start 失败不跳过这一轮的 turn.start
    }
  }
  try {
    mods.钩子('turn.start', { session: logFile, cwd }, 钩子选项)
  } catch {
    // 钩子面坏了不该影响这一轮会话
  }
}

/** 用户提交：`prompt.submit` 每轮一次（只观察，不改写 prompt）。 */
/**
 * `/live` 的**时长预算预警帧**（`spec/budget-duration-observability.md`）：`{ budget: { kind: 'warning', … } }`。
 * 纯函数——帧的形状由判据钉住，派发只负责广播。
 */
export function 预算预警帧(warning: BudgetTimeWarning): { budget: { kind: 'warning'; limitMs: number; elapsedMs: number; remainingMs: number; threshold: number } } {
  return { budget: { kind: 'warning', limitMs: warning.limitMs, elapsedMs: warning.elapsedMs, remainingMs: warning.remainingMs, threshold: warning.threshold } }
}

/** run 结束时**发生了才有**的两个事实（`/chat` 结果与 `/live` done 帧共用；没发生的字段不出现）。 */
export interface 预算收尾事实 {
  stopReason?: string
  elapsedMs?: number
}

export function 预算收尾事实(result: { stopReason?: string; elapsedMs?: number }): 预算收尾事实 {
  return {
    ...(result.stopReason !== undefined ? { stopReason: result.stopReason } : {}),
    ...(result.elapsedMs !== undefined ? { elapsedMs: result.elapsedMs } : {}),
  }
}

export function 派发prompt提交(mods: Pick<ModsService, '钩子'>, 文本: string, logFile: string, cwd: string, 收当前轮?: (reason: string) => void): void {
  try { mods.钩子('prompt.submit', { prompt: 文本, session: logFile, cwd }, 收当前轮 === undefined ? undefined : { 收当前轮 }) } catch { /* 观察面失败不影响 */ }
}

/** 一轮结束：`turn.complete` 每轮一次；失败不影响收尾。 */
export function 派发turn完成(mods: Pick<ModsService, '钩子'>, logFile: string, cwd: string, ok: boolean): void {
  try {
    mods.钩子('turn.complete', { session: logFile, cwd, ok })
  } catch {
    // 钩子面坏了不该影响收尾
  }
}

export function chatRoutes(deps: ChatRoutesDeps): RouteDef[] {
  return [
    {
      method: 'POST',
      path: '/chat',
      // R6：cookie 或 Bearer **任一**有效——浏览器走 cookie，API 调用方走 `Authorization: Bearer`；
      // 迁移前只有 cookie 一条通道（全局闸门），按路由声明时顺手把 Bearer 补上（需求清单 R6 的原话：
      // 「API 调用走 Authorization: Bearer；**同时兼容** cookie 会话」）。
      auth: 'any',
      run: async (request, ctx) => {
        const { url, method } = ctx
        let chatLogFile: string | undefined // finally 里要按它删通道（声明在 try 外）
        let streamed = false // finally 里要按它决定发不发 done 帧（同 chatLogFile：声明在 try 外）
        let 收尾事实: 预算收尾事实 | undefined // done 帧要带 stopReason / elapsedMs（spec/budget-duration-observability.md）
        const 本轮起点 = Date.now() // 异常路径也要能报耗时（对抗审查：catch 里此前只有 {done:true}）
        // R10：run 句柄也要在 try 外（`const` 若声明在 try 块里，catch/finally 看不见它——它们是平级的不同块）
        let 本run: RunHandle | undefined
        /** 并发闸预留位：所有早退/异常路径都要释放；真正 runs.start 后立即交给真实 run 计数。 */
        let 释放准入: (() => void) | undefined
        /** 本轮技能授权桶键（finally 里要按它清桶；声明在 try 外，理由同 chatLogFile）。 */
        let 本轮授权会话: string | undefined
        // 决策点 ctx 与页面侧注册表都是**装配级**的（按根缓存，见 decisionAssembly 的注释）：
        // 不再"每请求建一份、finally 收一份"——收了会把插件与服务一起收掉。
        /**
         * **并发闸**（`spec/web-concurrency.md`，2026-12-02）：在**读 body 之前**判——被拒的请求不建会话、
         * 不写日志、不占 run 记录。上限来自 `DALUO_SERVE_MAX_CONCURRENT_RUNS`（本机缺省不限、对外缺省 4）；
         * 满了快速失败 429 + `Retry-After`（不做等待队列：编排器对 429 的处理是现成的，浏览器侧走 `/queue` 插话）。
         */
        {
          const 准入 = deps.runAdmission.tryAcquire()
          if (!准入.ok) {
            return json(429, {
              error: `并发上限 ${deps.maxConcurrentRuns} 已满（已占 ${准入.active} 个运行名额）——${准入.retryAfterSeconds} 秒后重试`
                + '（要插话请用 /queue，它给正在跑的那一轮送输入）',
              code: 'too-many-requests',
              retryAfterSeconds: 准入.retryAfterSeconds,
            }, { 'retry-after': String(准入.retryAfterSeconds) })
          }
          释放准入 = 准入.release
        }
        try {
          const raw = await request.text()
          // **按字节**（`raw.length` 是字符数：40 万汉字只有 40 万字符却约 1.2MB——二次自审实测
          // seam 路径曾因此放行 ~3–4MB）。适配器侧同口径，两处 413 文案一致。
          if (Buffer.byteLength(raw, 'utf8') > ctx.maxBodyBytes) {
            return json(413, { error: `请求体超过 ${ctx.maxBodyBytes} 字节上限（R4：这条路由的上限）` })
          }
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            return json(400, { error: 'body 非 JSON' })
          }
          const chat = (typeof body === 'object' && body !== null ? body : {}) as Partial<ChatRequest>
          if (typeof chat.prompt !== 'string' || chat.prompt.trim() === '') {
            return json(400, { error: '缺 prompt（非空字符串）' })
          }
          // 厂商自定义请求头（`spec/llm-transport.md` 演进「自定义请求头」）：`/chat` 是**不可信入口**，
          // 所以用 core 的同一套规则（`assertExtraHeaders`）校验后回 400——规则只有一份，
          // 否则会出现「env 里能设、请求里不行为」这种谁也说不清的状态。
          let 自定义头: Record<string, string> | undefined
          if (chat.llmHeaders !== undefined) {
            if (typeof chat.llmHeaders !== 'object' || chat.llmHeaders === null || Array.isArray(chat.llmHeaders)) {
              return json(400, { error: 'llmHeaders 要是对象（字符串字典）', code: 'bad-request' })
            }
            try {
              自定义头 = assertExtraHeaders(chat.llmHeaders as Record<string, unknown>)
            } catch (error) {
              return json(400, { error: error instanceof Error ? error.message : String(error), code: 'bad-request' })
            }
            // 显式空对象 = 与「没给」等价（不派生一个空表，避免每轮白建一个实例）
            if (Object.keys(自定义头).length === 0) 自定义头 = undefined
          }
          // 用户附图（模块 17）：请求里只有路径，真伪由服务端读字节判定（见 `chat-images.ts`）。
          let 用户图: UserImage[] = []
          try {
            用户图 = await resolveChatImages(deps.root(), chat.images)
          } catch (error) {
            if (!(error instanceof FileApiError)) throw error
            const 映射 = fileErrorStatus(error)
            return json(映射.status, 映射.body)
          }
          // R14：`meta` 的形状与会话标签**同一套口径**（决策 5）——先给人话，再交给 `assertLabelsOk` 的
          // 上限（32 条 / 键 64 / 值 256）。**不做宽容转换**：值不是字符串就 400，不 `String(v)` 吞下去。
          if (chat.planMode !== undefined && typeof chat.planMode !== 'boolean') {
            return json(400, { error: 'planMode 要是布尔值', code: 'bad-request' })
          }
          if (chat.meta !== undefined) {
            if (typeof chat.meta !== 'object' || chat.meta === null || Array.isArray(chat.meta)) {
              return json(400, { error: 'meta 要是对象（字符串字典）', code: 'bad-request' })
            }
            for (const [k, v] of Object.entries(chat.meta)) {
              if (typeof v !== 'string') return json(400, { error: `meta 值必须是字符串：${k}`, code: 'bad-request' })
            }
            try {
              assertLabelsOk(chat.meta)
            } catch (error) {
              if (error instanceof SessionLabelError) return json(400, { error: error.message, code: 'bad-request' })
              throw error
            }
          }
          streamed = chat.stream === true
          // IM 渠道明确「没有审批通道」⇒ 三个 ask 面都不装，让 fail-safe 立即命中（而不是等 5 分钟超时）
          const 无审批通道 = chat.noApprovalChannel === true
          const ts = Date.now()
          const sessionId = chat.sessionId ?? `s-${ts}`
          // logFile 门与 /events 的 session 同构（spec/b3-server.md）：用户可控的文件名必须走
          // resolveSessionFile 三道门（basename / isWithinDir / realpath 后判包含），越界/含路径
          // 分隔符/非 .jsonl → 400——此前未校验直接落盘 = 任意路径创建/追加。
          let logFile: string
          try {
            logFile = chat.logFile !== undefined
              ? resolveSessionFile(sessionsDirOf(deps.root()), chat.logFile)
              : deps.newLogFile(deps.root(), ts)
          } catch (error) {
            return json(400, { error: error instanceof Error ? error.message : String(error) })
          }
          /**
           * **配置面 env 的唯一来源**（`opts.env ?? process.env`）：宿主合成的那份（`daluo serve` 交的是
           * `.env < process.env < 用户配置 < 显式` 的 merged）。这一轮里五处配置读取（压缩预算的窗口覆盖、
           * `DALUO_GOAL` / `DALUO_INVARIANTS` / 项目规范 / `DALUO_AUTO_RECALL`）此前都硬读 `process.env`
           * ⇒ 只落在 `.env` 或用户配置里的值在 HTTP 面**静默无效**。缺省仍是 `process.env`，行为逐字不变。
           *
           * 声明点放在装配最前：档目录的组成（`DALUO_AGENT_PROFILE_USER`）也要读它。
           */
          const 配置env = deps.opts.env ?? process.env
          /**
           * **本轮的 agent 装配档**（`spec/agent-profiles.md`）：名字 → `.daluo/agents/<name>.md`。
           *
           * 放在装配之前：写错的档名不该先付一次工具装配（MCP/LSP 连接）。目录顺序即优先级——
           * 用户级 `<configDir>/agents` 在前、项目级 `<workspace>/.daluo/agents` 在后（与人格
           * 「用户级覆盖项目级」一致；`DALUO_AGENT_PROFILE_USER=0` ⇒ 只读项目级，让「本项目独占」可声明）。
           *
           * **按名直读，不扫全目录**：每 run 只 parse 这一档（+ 它声明的子档）。全量扫会让目录里
           * **别的** agent 的一个拼错键把这一档的请求也变成 400——9 个 agent 是彼此独立的工作流。
           * 读盘只在这一步，「每 run 现读一次」⇒ 改了下一轮就生效。
           *
           * 名字不存在 / 档写坏了 ⇒ **400**（带可用清单）：静默退回缺省装配会让「档没生效」
           * 变成「行为莫名其妙」。档内容错是项目配置错，但它是**这个请求点名触发的**，所以按请求错回。
           */
          /**
           * 档相关的 400 **一律走这里**：`loadAgentProfile` 把真实文件路径作为 `source` 传给
           * `parseAgentProfile`，所以「超 64KB」「空档」那两类错误的消息里带绝对路径，
           * 另几类只带档名——漏得还不一致。脱敏放在**出口这一处**（不逐个 throw 点改）：
           * 一处管全部、将来加新错误类型自动覆盖，core 也不必知道谁是 workspace / configDir。
           * 与静态文件 404 同一条纪律：别把服务器目录结构告诉调用方；但保留相对后半段，
           * 可定位性不能一起脱掉。
           */
          const 档错误 = (error: unknown) => {
            const 文本 = redactServerPaths(error instanceof Error ? error.message : String(error), {
              root: deps.root(),
              configDir: deps.configDir(),
            })
            return json(400, {
              // 插件 agent 名/档路径可带 ESC；JSON 会被转义，但客户端渲染到终端时仍要防
              error: 诊断单行(文本),
              code: 'bad-request',
            })
          }

          let 档: AgentProfile | undefined
          let 档子代理: ReturnType<typeof profileSubagentRoles> = []
          if (chat.agentProfile !== undefined) {
            // 只有请求真的点名 agent 时才扫插件/用户/项目目录；没有 agentProfile 的 /chat 零扫描
            const 档目录们 = agentProfileRoots(deps.root(), deps.configDir(), 配置env)
            try {
              档 = loadAgentProfile(chat.agentProfile, 档目录们)
              // 共享 helper：同插件 root 过滤 + 名字前缀 + core 身份校验都在一处
              档子代理 = resolveAgentSubagentRoles(档, 档目录们)
            } catch (error) {
              return 档错误(error)

            }
          }
          // 会话内权限档（spec/policy.md 决策 9）：**按这个请求的日志**取（fold 的 profile），
          // 没有就落回启动环境那一档。放在这里是因为"谁在跑决定用哪档"，
          // 而不是进程里某个全局状态（与 llmRef 同款的用时才读）。
          // R14：顺手在这一趟里取**开跑那一刻的会话标签**（`labelsOf` 是独立投影，不碰 fold）——
          // run 的 meta 缺省快照它。多读一次日志只为取标签是不必要的 IO，两者共用这一次 restore。
          let 会话标签: Readonly<Record<string, string>> = {}
          /**
           * **日志里的会话 id**（policy 的 `exec.sessionId` 就是它，见 tool-dispatch 取 `log.state.sessionId`）。
           * 技能授权桶必须用同一个键——用请求里的 `chat.sessionId` 会错位：缺省请求 id 是服务端现造的
           * `s-${ts}`，而 policy 读的是日志 id，两边不是同一个值，结果就是「加载了不生效 + 旧规则不回收」。
           */
          let 日志会话id: string | undefined
          /** 日志里的 plan 档（执行器判定用；读不出来按 normal 处理，但档位另按 fail-closed 处理）。 */
          let 日志plan模式 = false
          /** 日志读不出来 ⇒ 档位 fail-closed 到 read-only（此时绝不能按 danger-full 执行插值）。 */
          let 日志读取失败 = false
          try {
            const 恢复 = await EventLog.restore(logFile, { onTruncated: () => undefined })
            deps.setRequestProfile(恢复.state.profile)
            日志会话id = 恢复.state.sessionId
            日志plan模式 = 恢复.state.planMode === true
            会话标签 = labelsOf(恢复.snapshot())
          } catch {
            日志读取失败 = true
            deps.setRequestProfile(undefined) // 日志读不出来 → 用缺省档（不在权限面上"猜一个更低档"）
          }
          const { tools, memory, probe, mcpServerNames } = await deps.buildTools()
          /**
           * **技能（R15）**：每 run 建一次，因为发现根要跟着**当前工作区**（`deps.root()`）走——
           * provider 的根在构造时就定死（`fs-provider.ts` 的构造函数），装配时建一次的话，
           * 用户切了工作区技能还留在旧根上（那是"技能忽然没更新"最难查的一类）。
           * 构造只是记几个字符串 + 一个空 Map，不碰 IO；真正的扫描在 `list()`（懒）。
           */
          const runSkills = deps.buildSkills()
          // 决策点装配（spec/plugin-system.md 决策 6）：与 CLI/MCP **同一份**入口——页面侧注册表
          // → 用户插件 → 内置 policy/guardian/after-edit-diag（顺序即语义）。按根缓存，见决策点装配声明。
          const plugins = await deps.decisionFor(probe, tools)
          const decision = plugins.ctx
          // 工具面：**已经是内置 + 插件的合并结果**（R24；`spec/plugin-tools.md` 决策 4'）
          const allTools = plugins.tools
          /**
           * **按档收窄工具面**（`spec/agent-profiles.md`）：MCP server 子集（`mcp`）+ 白名单（`tools`）。
           *
           * 顺序是**先 MCP 再白名单**：白名单里可以点名某个具体 `mcp__<server>__<tool>`，而 MCP 那一层
           * 管的是「这台 server 的工具在不在候选里」。两步都可能抛（名字不在装配目录/不在 env 声明里），
           * 所以都按 400 回——那是请求点名的档带来的错误，用户要能一眼看见。
           *
           * 代价如实记：没被选中的 server 仍会被连上（装配是进程级一份），这里只保证**模型看不见**
           * 它们的工具；按档不连要动装配缓存与 close 收口，等有消费方再改。
           */
          let 本轮工具面: readonly Tool[] = allTools
          /**
           * 档**可以点名**但不在装配目录里的工具：子代理那一组与 `skill` 由 runner 按开关内部注册。
           *
           * **子代理三个只在真有角色时放行**（档声明的或继承来的）：没角色的「只读档」若能看见
           * `subagent`，模型照样能派一个子代理去跑 bash —— 白名单就形同虚设。角色为空 ⇒ 这一组不给。
           *
           * **`skill` 只在档真的点了技能时放行**（`skills` 非空）：`tools` 白名单会挡掉一切不在里面的
           * 工具（`toolAllowlist`），而 skill 是 runner 内部注册的工厂工具——档写了 `skills: [a]` 却
           * 把 `tools` 收窄到 `[read]` 时，最自然的读法是「工具面就这些 + 技能面就 a」，
           * 结果会是**技能工具被挡掉、`skills` 白名单静默作废**。`skills: []` 或省略 ⇒ 不放行
           * （那正是「这个档没有技能面」与「沿用既有行为」）。
           */
          const 最终角色 = 档?.subagents !== undefined ? 档子代理 : deps.opts.subagentRoles ?? []
          const 档可提名 = 档 === undefined ? [] : agentAllowedNames(档, { hasSubagentRoles: 最终角色.length > 0 })
          if (档 !== undefined) {
            try {
              // 插件 MCP 也要进候选：否则 `mcp: []` 会把插件工具当「内置」保留，`mcp:[插件server]` 还会 400
              const 已声明server = mcpServerNames ?? (parseMcpServersEnv(配置env)?.servers ?? [])
                .map((s) => s.serverName)
                .filter((n): n is string => typeof n === 'string' && n !== '')
              本轮工具面 = applyAgentProfile(档, {
                tools: allTools,
                mcpServerNames: 已声明server,
                allowNames: 档可提名,
              })
            } catch (error) {
              return 档错误(error)

            }
            /**
             * **档的技能白名单**（`skills`）在这里校验，不留给 runner：
             *
             * runner 里 `skillCandidates` 是 run 内**异步发现**的，那时 SSE 头可能已经发出——在那边抛
             * 出来，用户只会看到一条 failed run 加断流，看不出「档里写错了一个技能名」。校验放这里，
             * 与工具白名单 / MCP 子集**同一条纪律**：400、零 LLM 调用、消息带可用清单。
             *
             * 代价：档声明了 `skills` 时多一次 `list()`（读根下目录 + 每个 SKILL.md 的 frontmatter），
             * 而 runner 开跑时还会自己 list 一次。相对一次 LLM 调用可忽略，而且这样档的错误码只有一处
             * 来源；缺省不声明 `skills` 的档一次扫描都不多。
             */
            if (档.skills !== undefined) {
              if (runSkills === undefined) {
                return 档错误(new Error(
                  `agent 档 ${档.name} 声明了 skills，但这个服务没有配置任何技能来源（skillRoots / skills）` +
                  `—— 要按档收窄技能面，先让技能可被发现`,
                ))
              }
              try {
                narrowSkills(档, await runSkills.list({ cwd: deps.root() }))
              } catch (error) {
                return 档错误(error)
              }
            }
          }
          const { model: 会话model, source: 模型来源 } = await deps.modelFor(logFile)
          /**
           * 优先级 **会话内显式切换（`source='session'`）> 档 > 设置缺省 > 客户端自带**。
           *
           * 档压不过会话：`/session-model` 是人对**这条会话**的当下意图（"这个活儿太大，换强的"），
           * 档是产品写死的 agent 属性——若档一律压回，用户刚切的模型下一轮就静默失效（他不会再切一次，
           * 只会以为坏了）。反过来，档压得过设置缺省与客户端自带：那两项不是针对这一轮的决定。
           */
          const 档模型 = 档?.model !== undefined && 档.model !== 'inherit' ? 档.model : undefined
          const chosenModel = 模型来源 === 'session' ? 会话model : 档模型 ?? 会话model
          // 当前连接（`applyActive` 会整条换掉它）：取一次，别在同一个表达式里读三遍（那是两个时刻的快照）
          const 本连接 = deps.llm()
          /**
           * **每模型窗口真的驱动压缩**（spec/web-ui.md 决策 64）：这里是「知道会话最后用哪个模型」的
           * 唯一一处（`chosenModel`），窗口又是模型属性——所以这一轮的压缩预算在这里按它算。
           *
           * 改前：`compact` 在**服务进程装配时**算一次就定死了（`serveCompactBudget`），于是两个后果——
           * ①界面里改窗口要重启才生效；②同一端点下 1M 与 128k 两个模型共用提供方那一个数
           * （按 128k 压一个 1M 窗口的模型 = 每轮白压；反过来 = 撞 400）。两条都在这行之后不成立。
           */
          const 提供方 = await deps.activeProviderCfg() // G5-57：也给子运行解预算（同一张表、同一套回落）
          const 本run预算 = compactBudgetForModel(提供方, chosenModel, deps.compact, 配置env)
          const 子run预算 = deps.compactForModelResolver(提供方, deps.compact, 配置env)
          // 厂商自定义请求头（`spec/llm-transport.md` 演进「自定义请求头」）：**每轮可能不同**
          // （网关按「哪条记录」归因的那个 id），所以派生一个只带这一轮头的连接——不改共享实例。
          const 本轮连接 = 自定义头 === undefined ? 本连接 : 本连接.withHeaders(自定义头)
          // 中断控制器（spec/web-ui.md 决策 13）：**signal 每 run 换新**（AbortSignal 一旦 aborted
          // 永不复位，跨 run 复用会让下一次 run 一开始就 aborted、直接空跑——那是"点了停止之后再也跑不动"）。
          // R10：登记进 run 注册表 —— 中断器由它持有，`/interrupt`、`/runs/:id/cancel` 都从同一处取。
          // R14：关联标签。**显式 `meta` 优先**（产品为这一次 run 命名），缺省才快照会话标签；
          // 两者都空时**不写这个字段**（与"显式 `{}`"分得开：后者是产品说了"这条 run 与实体无关"）。
          const runMeta: Readonly<Record<string, string>> | undefined =
            chat.meta !== undefined ? chat.meta : Object.keys(会话标签).length > 0 ? 会话标签 : undefined
          本run = deps.runs.start({
            sessionId,
            logFile,
            ...(ctx.principal !== undefined ? { principalId: ctx.principal.id } : {}),
            ...(runMeta !== undefined ? { meta: runMeta } : {}),
          })
          // 真实 run 已进入注册表：立即释放预留位，避免同一槽位被 reserved + running 双计。
          释放准入?.()
          释放准入 = undefined
          const abort = 本run.abort
          let 无通道拒绝数 = 0
          chatLogFile = logFile // 先占位：下面的注册与 finally 的清理都按它
          // mods 生命周期（session.start 每会话一次 / turn.start 每轮一次）——在真正开跑之前
          // `deps.mods()` 也包在 try 里：服务已关闭时 get() 会抛，观察面不该拖垮这一轮
          try {
            // `$.turn.abort`（AC-34）：桌面只有钩子内知道「当前轮」是哪个 run，就把它的 abort 递进去
            const 收本轮 = (reason: string): void => { if (!abort.signal.aborted) abort.abort(reason) }
            派发mod钩子(deps.mods(), chatLogFile, deps.root(), undefined, 收本轮)
            派发prompt提交(deps.mods(), chat.prompt, chatLogFile, deps.root(), 收本轮)
          } catch { /* 观察面失败不影响这一轮 */ }
          /**
           * **技能斜杠行**（`spec/builtin-skills.md` §2）：Web 输入框没有技能命令表，但服务端可以把
           * `/code-review --fix` 改写成提示词再交给 runner——前端一行不改也能用，且语义与 CLI/TUI 同一套
           * （`skill/slash.ts` 的正则与提示词模板是唯一来源）。
           */
          const 本轮提示 = await (async (): Promise<string> => {
            // `prompt` 在协议里可选（纯工具续跑可以不带）：空串原样交回，runner 自己跳过 message/user
            const 原文 = chat.prompt ?? ''
            if (!原文.startsWith('/') || runSkills === undefined) return 原文
            const 候选 = await runSkills.list({ cwd: deps.root() })
            return 改写技能行(原文, 候选)
          })()
          const 跑一轮 = (输入: Parameters<AgentRunner['run']>[0]): Promise<Awaited<ReturnType<AgentRunner['run']>>> =>
            deps.telemetry === null
              ? deps.runner.run(输入)
              : deps.telemetry.run({ sessionId, logFile, model: chosenModel }, () => deps.runner.run(输入))
          const result = await 跑一轮({
            prompt: 本轮提示,
            // 图与那句话**同一条事件**（core 的 user images 通道，刀72 已接）：字节在磁盘，事件只记引用
            ...(用户图.length === 0 ? {} : { images: 用户图 }),
            sessionId,
            logFile: (chatLogFile = logFile),
            // 会话内模型（spec/session-model.md 决策 4）：**下一个请求**生效——开跑时按
            // 「会话日志里的模型 ?? 设置默认 ?? 客户端自带」选客户端（withModel 复用同一 endpoint/fetch/重试）
            llm: (chosenModel === 本轮连接.model ? 本轮连接 : 本轮连接.withModel(chosenModel)).withTelemetry(deps.telemetry ?? undefined),
            signal: abort.signal, // 可中断（G1）：网页上的「停止」走这条
            decision,
            tools: 本轮工具面,
            // 档的白名单**再往下收一层**（`spec/agent-profiles.md`）：工厂工具（subagent/workflow/goal/
            // skill/team）由 runner 按开关内部注册，上面那个 `本轮工具面` 收不到它们——只做上面那层，
            // 「这个 agent 只能读文件」的档仍然拿得到派子代理与改文件的手段。
            // 子代理那一组按名放行：档 `subagents` 的非空声明要有派活入口，否则角色是摆设。
            ...(档?.tools !== undefined ? { toolAllowlist: [...档.tools, ...档可提名] } : {}),
            // R15：技能接口（此前服务端**一个都不传** ⇒ HTTP 会话里技能工具压根不注册）
            ...(runSkills === undefined ? {} : { skills: runSkills }),
            // 技能运行时（`spec/builtin-skills.md` §3）：按**日志会话 id** 分桶（policy 的 `exec.sessionId`
            // 就是它），开跑前清掉本会话上一轮的规则；**没有技能面就不建桶**（否则每个请求都留一个空桶）。
            ...(runSkills === undefined
              ? {}
              : {
                  skillRuntime: (() => {
                    本轮授权会话 = 日志会话id ?? sessionId
                    const grants = deps.skillGrants.for(本轮授权会话)
                    grants.clear()
                    // 钩子事实：只读 .git 探托管方（不联网）；服务端注册了子代理工具面。
                    // 插值执行器复用**装配层那一份 policy**（`plugins.policy`），只跑 allow + 全权档。
                    const exec = 建技能命令执行器({
                      cwd: deps.root(),
                      // 读日志失败时**不许**按全局缺省档执行插值（fail-closed 到只读）
                      profile: () => (日志读取失败 ? 'read-only' : deps.currentProfile()),
                      decide: async (command: string) => {
                        // 走完整 pre-execute 链（插件 deny / external hooks / policy），并带上会话与 plan 事实
                        const 判 = await dispatchPreExecute(plugins.ctx, {
                          toolCallId: 'skill-interp',
                          toolName: 'bash',
                          input: { command },
                          meta: { shell: true, readOnly: false },
                          工作目录: deps.root(),
                          ...(日志会话id === undefined ? {} : { sessionId: 日志会话id }),
                          mode: 日志plan模式 ? 'plan' : 'normal',
                        })
                        return 判.kind === 'allow' ? { kind: 'allow' } : { kind: 判.kind === 'deny' ? 'deny' : 'ask' }
                      },
                    })
                    return { grants, facts: 技能事实Of(deps.root(), true), exec }
                  })(),
                }),
            // 档的技能白名单（`spec/agent-profiles.md`）：上面已用 `narrowSkills` 校验过（写错 ⇒ 400），
            // 这里只把名单交给 runner 做**过滤**——listing / 工具 description / 加载面三处同源。
            ...(档?.skills !== undefined ? { skillAllowlist: 档.skills } : {}),
            // 运行预算（`spec/budget.md` 演进「墙钟」，issue #46）：**与 CLI 同一个解析函数、同一份 env**
            // （`配置env` = `opts.env ?? process.env`）。此前这里只认 `opts.maxTurns` 一个数，
            // 而 `daluo serve` 从来没传过它 ⇒ `DALUO_SESSION_MAX_TURNS` 在这个入口静默失效，
            // 墙钟更是连字段都没有（工具密集的会话里轮数根本不 bind，一轮能调上百次工具）。
            // 优先级：显式 `opts.budget`（嵌入方定）> `opts.maxTurns`（更早的对外入口，保留兼容）> env > 缺省。
            budget: deps.opts.budget ?? {
              ...sessionBudgetFromEnv(配置env),
              ...(deps.opts.maxTurns === undefined ? {} : { maxTurns: deps.opts.maxTurns }),
            },
            // 请求级三态（spec/plan-mode.md 演进·网页入口）：true=always（启动即进）/ false=off（连 auto 都不跑）/ 不给=宿主默认
            planMode: chat.planMode === true ? 'always' : chat.planMode === false ? 'off' : (deps.opts.planMode ?? 'auto'),
            // 续跑一致性告知（G3-19）：本版本不认识的条目被跳过时出声。服务端没有终端通知位，
            // 走 `console.warn`（与既有的「skills/skillRoots 冲突」同一出口），绝不静默丢一段链。
            // 上一回合没跑完的调用（G3-16）：服务端没有终端通知位，走 console.warn（与既有出口同一档）
            onInterruptedTurn: (info) => console.warn(interruptedCallsReport(info.calls)),
            onIgnored: (info) => console.warn(
              `[daluo] 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）`,
            ),
            // **每调用**的工具运行登记（`D-29` 修正）：`/running` 把这份集合交给页面，页面按
            // `toolCallId` 逐条判「进行中 / 中断」。只收**主代理**（`agent` 缺省）——子执行体的调用
            // 写在别的日志里，不属于本会话 thread 的任何一行。
            onToolCall: (event) => {
              // 遥测的 tool span：起于调用、止于结果（子 agent 的调用也挂在同一条 trace 下——它是这次 run 的一部分）
              deps.telemetry?.startTool({ toolCallId: event.toolCallId, toolName: event.toolName })
              if (event.agent === undefined) deps.toolActivity.started(logFile, event.toolCallId)
            },
            onToolResult: (event) => {
              deps.telemetry?.endTool(event.toolCallId, { status: event.ok ? 'ok' : 'error' })
              if (event.agent === undefined) deps.toolActivity.finished(logFile, event.toolCallId)
              // `L-01`：外部渠道（IM）拿不到审批通道，被 fail-safe 拒了几次要让调用方知道——
              // 否则渠道侧只能看到一条「模型说要批准」的正文，分不清是真的被拒了还是模型在说教。
              // 子代理/verify/teammate 里的拒绝也算：主代理常把活派下去，漏算会让群里少报关键事实
              if (!event.ok && 是无通道拒绝(event.preview)) 无通道拒绝数++
            },
            // 主循环结束、只剩 turn 边界段（记忆提取/上下文上报）：`/running` 的 `phase='post'`
            // 让界面在这 10–20 秒里显示「收尾中」，而不是靠"最后一条助手消息有没有正文"去猜。
            onPhase: (phase) => {
              if (phase === 'post') deps.toolActivity.markPost(logFile)
            },
            // 时长预算预警（spec/budget-duration-observability.md）：已用到预算 80% 时在回合边界报一次——
            // 流式 run 里广播成 `/live` 的一帧，让页面 / 编排器在软停到来之前先知道。非流式没有 /live 通道，不传。
            // 非流式也接（2026-12-02 对抗审查）：`/live` 是按**会话**订阅的，与这次请求是否流式无关——
            // 页面订阅着这个 session 就能收到预警帧。此前只在流式时传，等于让非流式调用方静默丢失。
            onBudgetWarning: (warning: BudgetTimeWarning) => {
              if (chatLogFile !== undefined) deps.live.broadcast(chatLogFile, 预算预警帧(warning))
            },
            // 工作区 cwd：动态上下文块 + **文件变更前自动打点**（spec/workspace-rewind.md）——
            // 与 `toolResultsDir: toolResultsDirOf(deps.root())` 同一份根（此前这里不传 ⇒ 网页侧静默不打点）。
            env: { cwd: deps.root() },
            // 目标模式（spec/a2-plan-goal.md 演进）：**用户显式开启**——设置面板那行为准，
            // env（DALUO_GOAL=1）作为进程级兜底。缺省关：普通问答/只读探查不再被套目标语义。
            requireGoalCompletion: goalModeFromEnv(配置env) || normalizeGoalMode((await loadSettings(globalSettingsFile(deps.configDir()))).values[SETTING_UI_GOAL_MODE]) === 'on',
            enableSubagent: true,
            // R9：**具名角色**（spec/subagent-roles.md）——产品声明它的角色（persona + 工具白名单 +
            // 可选 model），模型只能按名选。**三态**（对齐 `meta` 那套先例，不引入第二套语义）：
            //   档没写 `subagents` ⇒ 继承进程级 `opts.subagentRoles`；
            //   档写了 `subagents: []` ⇒ **显式清空**（这个 agent 不许派子代理角色）；
            //   档写了数组 ⇒ 用它覆盖。
            // 白名单里的名字必须在装配目录（工具集）里存在，否则**这一轮装配就抛**（fail loud）。
            ...(档?.subagents !== undefined
              ? { subagentRoles: 档子代理 }
              : deps.opts.subagentRoles !== undefined ? { subagentRoles: deps.opts.subagentRoles } : {}),
            enableWorkflow: true,
            // Agent Teams（第 7 刀：引擎在 @daluo/team，经注入面装配）。服务回调对齐旧 onTeamService：
            // Root 建服务时 set 一次（peer 复用注入实例不回调）——/team 的「运行中」只能来自它。
            teamAssembly: createTeamAssembly({ onService: (service) => { deps.teamServices.set(logFile, service) } }),
            toolResultsDir: toolResultsDirOf(deps.root()),
            // 请求不变式检查（spec/llm-transport.md 演进3）：**缺省关**——一次检查 = 一次全量 JSONL IO/每
            // 请求，属诊断开关不是产品缺省。页面/客户端要查「这轮请求能不能从日志重建」时，进程 env 开。
            invariants: 配置env.DALUO_INVARIANTS === '1',
            // 项目规范（AGENTS.md / CLAUDE.md / 用户级 ~/.claude/CLAUDE.md）进静态 system
            // （spec/system-prompt.md 决策 6）。**每个 run 现读一次**：文件改了下一轮就生效——
            // 规范是「用户正在写的东西」，比「进程启动那一刻的快照」更符合预期（代价是每次 ≤5 次文件读：用户级 + 项目四份）。
            ...(() => {
              const 用户文件 = globalSettingsFile(deps.configDir())
              const 规范选项 = projectDocsOptions({
                用户设置: loadSettingsSync(用户文件),
                合并设置: loadSettingsForProject(用户文件, deps.root()),
              })
              const docs = loadProjectDocs({ cwd: deps.root(), env: 配置env, ...规范选项 })
              return {
                ...(docs ? { projectDocs: docs } : {}),
                ...(规范选项.excludes.length > 0 ? { projectDocsExcludes: 规范选项.excludes } : {}),
              }
            })(),
            // 规范注入开关的生效值：**用同一份 配置env 算**（不读 process.env——那是另一个来源，
            // 两处各读一份会让「根规范关了、子目录还在注入」这种控制面半开关重新出现）
            projectDocsDisabled: projectDocsDisabled(配置env),
            // 按**本次会话用的那个模型**算出来的预算（决策 64；没声明就回落到装配时那份）
            compact: 本run预算,
            compactForModel: 子run预算, // G5-57：子运行换模型（角色声明的 model）时按子模型窗口重算
            // `@` 引用指引（spec/file-reference.md 决策 4）：**常驻**一段固定文本——
            // 与上游同款（它按 agent 注册一次常驻），且**每次请求完全相同** ⇒ 对提示词缓存友好。
            // 为什么不按「检测到 @ 才加」：那要在服务端再写一份提及语法，与客户端那套（光标语法）
            // 必然漂移——两条不同的活（服务端只需知道「有没有像提及的东西」）不值得合成一份四不像。
            // 档的正文（`spec/agent-profiles.md`）**在前**：它是这个 agent 的职责与纪律，
            // REFERENCE_PROMPT 是普适的 `@` 用法指引——先立身份再讲语法。
            extraSystem: 档?.prompt ? `${档.prompt}\n\n${REFERENCE_PROMPT}` : REFERENCE_PROMPT,
            // 审批/提问通道（spec/ask-channel.md 决策 3）：**缺省接管**——问题落成事件（UI 经 /events 可见）
            // + 进程内等待者，`/answer` 应答即放行。`deps.opts.askUser/askQuestion` 显式传入则覆盖（显式优先）。
            // 用「当前通道」间接引用：通道要挂在 run 内部建的 EventLog 上（单写者），而它在 run 开始后才存在。
            // **按本会话 logFile 取通道**（issue #70）：通道是每 run 一个的，不能用「当前那一个」——
            // 并发会话会互相覆盖，且任一 run 收尾清空会掐断别人的询问。
            ...(无审批通道
              ? {}
              : { askUser: deps.opts.askUser ?? ((question: string) => deps.channels.get(logFile)?.askUser(question) ?? Promise.resolve(false)) }),
            // 结构化权限确认（spec/permission-response.md）：**优先于** askUser —— 它带请求方给的选项
            // （允许一次 / 本会话总是允许 / 改后批准 / 拒绝）与「改后批准」；UI 经 `/answer` 回 `optionId`。
            // **但显式注入的 `askUser` 不许被内建通道顶掉**：那条接缝（嵌入方与既有判据在用）一旦被内建的
            // 结构化通道覆盖，`askUser` 就再不会被调用，询问退化成「等内建通道超时」（默认 5 分钟）。
            // 实测踩到：`server-assembly.test.ts` 的 askUser 接缝用例从断言失败变成 30s 超时。
            // 「显式传入则覆盖（显式优先）」这条既有约定必须逐字遵守，覆盖不了就**不装**。
            // 通道尚未就绪（理论上工具执行前一定就绪）⇒ deny：fail-safe 偏拒，不放行。
            ...(无审批通道
              ? {}
              : deps.opts.askPermission !== undefined
                ? { askPermission: deps.opts.askPermission }
                : deps.opts.askUser === undefined
                  ? {
                      askPermission: (req: import('@daluo/core/internal').PermissionRequest) =>
                        deps.channels.get(logFile)?.askPermission(req) ?? Promise.resolve({ kind: 'deny' as const }),
                    }
                  : {}),
            // 授予的**读门**：与本会话通道同一个账本（写门在通道）——「批了就不再问」靠这一行兑现
            sessionGrants: deps.grantsFor(logFile),
            ...(无审批通道
              ? {}
              : { askQuestion: deps.opts.askQuestion ?? ((question) => deps.channels.get(logFile)?.askQuestion(question) ?? Promise.resolve({ answer: '' })) }),
            // 流式（spec/streaming.md 演进节）：**由入口选择**（`stream: true`），增量经临时通道 /live 出、
            // **不落日志**（用户拍板过的既决：增量是渲染过程态）。
            // **为什么不把缺省改成流式**（我第一版那么做了，被 5 条既有装配判据当场拦下）：缺省一变，
            // 所有 API 调用方的行为跟着变（非 SSE 的 provider/桩会得到空回答）——那是替调用方做决定。
            // 页面显式发 stream:true；CLI 有自己的缺省（`--no-stream` 可关）。
            ...(streamed ? { stream: true } : {}),
            ...(chat.stream === true
              ? {
                  // 正文与思维链同一条通道进来，**按 kind 分帧**：页面据此把「它在想什么」单独画一块。
                  // 思维链仍**不落日志**（spec/llm-transport.md 决策 Q1）——它只活在这条可丢的临时通道上。
                  onModelDelta: (d: { kind: 'text' | 'reasoning'; text: string }) =>
                    deps.live.broadcast(chatLogFile ?? '', d.kind === 'reasoning' ? { reasoning: d.text } : { delta: d.text }),
                }
              : {}),
            onSessionLog: (sessionLog) => {
              const 本会话通道 = createAskChannel(sessionLog, {
                ...(deps.opts.askTimeoutMs !== undefined ? { timeoutMs: deps.opts.askTimeoutMs } : {}),
                // IM 渠道没有审批 UI：让 Guardian / doom-loop 的 confirm 看到标记就立即按拒绝收尾
                ...(无审批通道 ? { noApproval: true } : {}),
                // 与 `sessionGrants`（下面喂给 dispatch 的读门）**同一个实例**：批了就生效
                grants: deps.grantsFor(logFile),
                // issue #60：提问没有 per-request 信号 ⇒ 通道级 run signal 兜底（中断后提问一个 tick 内收尾）
                signal: abort.signal,
              })
              // 按**本会话 logFile** 入表（issue #70）：并发会话各有一条，`/answer` 与 ask 路径都按它取。
              deps.channels.set(logFile, 本会话通道)
              deps.runningLogs.set(chatLogFile!, sessionLog)
            },
            ...(memory && 自动召回开着(配置env)
              ? { autoRecall: { store: memory.projects, limit: 5, ...(memory.authorization ? { authorization: memory.authorization } : {}) }, autoExtract: autoExtractBoundary({ store: memory.projects, ...(memory.authorization ? { authorization: memory.authorization } : {}) }) }
              : {}),
          })
          收尾事实 = 预算收尾事实(result)
          try { 派发turn完成(deps.mods(), chatLogFile, deps.root(), true) } catch { /* 观察面失败不影响结果 */ }
          // wire 形态：logFile 字段返回**会话文件名**（basename）而非绝对路径——续跑原样传回即可，
          // 顺带让响应不再泄漏服务端目录布局（绝对路径本来也过不了上面的门）。
          // 被中断时**如实说**（探针可证：abort 不会抛，`runner.run` 正常返回、reply 为空——
          // 不标一下的话页面只会看到一个空回复，像"模型什么都没说"）
          return json(200, {
            reply: result.reply,
            logFile: basename(result.logFile),
            // **停止时回报事实**（spec/budget-duration-observability.md）：走 HTTP 的编排器此前连 stopReason 都拿不到，
            // 只能解析 reply 里那句「已达运行预算」。没发生的字段不出现（缺省 = 零行为变化）。
            ...预算收尾事实(result),
            ...(result.turns !== undefined ? { turns: result.turns } : {}),
            ...(result.budgetMs !== undefined ? { budgetMs: result.budgetMs } : {}),
            ...(result.budgetOverrunMs !== undefined ? { budgetOverrunMs: result.budgetOverrunMs } : {}),
            // **这一轮用的是哪一份档**（`spec/agent-profiles.md`）：同名档可能在用户级与项目级
            // 目录里都有，生效的是哪一个从请求上完全看不出来——「本机能跑、容器里是另一套装配」
            // 这类事故必须有地方说清。只回 `scope` 与档名（= 文件名），不回绝对路径（同 logFile 的理由）。
            ...(档 !== undefined
              ? { agentProfile: { name: 档.name, scope: 档.scope } }
              : {}),
            ...(abort.signal.aborted ? { interrupted: true } : {}),
            // 只有真的发生过才出现（缺省不出现 = 零行为变化）
            ...(无通道拒绝数 > 0 ? { deniedWithoutChannel: 无通道拒绝数 } : {}),
          })
        } catch (error) {
          // 异常路径也要给 done 帧事实（2026-12-02 对抗审查）：否则页面收到 `{done:true}` 却不知道跑了多久
          收尾事实 ??= { elapsedMs: Math.max(0, Date.now() - 本轮起点) }
          if (chatLogFile !== undefined) { try { 派发turn完成(deps.mods(), chatLogFile, deps.root(), false) } catch { /* 同上 */ } }
          // R10：失败的收尾。**被取消的那条不算 failed**——abort 会让在飞的 fetch 抛错，
          // 若这里一律标 failed，那个 run 的终止原因就永远显示"出错"（`finish` 幂等，finally 里
          // 那条 `cancelled` 也救不回来）。所以先看信号，再按错误收尾。
          if (本run !== undefined) {
            deps.runs.finish(
              本run.id,
              本run.abort.signal.aborted
                ? { status: 'cancelled' }
                : { status: 'failed', error: error instanceof Error ? error.message : String(error) },
            )
          }
          throw error
        } finally {
          释放准入?.()
          释放准入 = undefined
          if (chatLogFile !== undefined) {
            deps.channels.delete(chatLogFile) // 残留通道只会让 /answer 白等
            deps.runningLogs.delete(chatLogFile)
            // 每调用的运行登记随这一轮收尾：不清的话，正常结束但没回 result 的调用会一直"进行中"
            deps.toolActivity.clear(chatLogFile)
            deps.teamServices.delete(chatLogFile)
            // done 帧：页面据此收掉「进行中」气泡（丢帧数如实回报——页面可提示「以最终消息为准」）
            const dropped = deps.live.dropped.get(chatLogFile) ?? 0
            deps.live.dropped.delete(chatLogFile)
            if (streamed) deps.live.broadcast(chatLogFile, { done: true, ...(dropped > 0 ? { dropped } : {}), ...(收尾事实 ?? {}) })
          }
          /**
           * 技能授权是 run 级：收尾时**删掉本会话的桶**（不只是清规则）。不删的话长跑服务里
           * 每个新 sessionId 都会在 Map 里留下一份永不使用的空桶。
           */
          if (本轮授权会话 !== undefined) deps.skillGrants.clear(本轮授权会话)
          // R10：正常/被取消的收尾（取消不特殊，它只是另一个终止原因）
          if (本run !== undefined) deps.runs.finish(本run.id, { status: 本run.abort.signal.aborted ? 'cancelled' : 'done' })
          // 注意：**不在这里 dispose 决策点 ctx**——它是装配级的（插件与其注册表都挂在上面），
          // 按根缓存复用；收在此处会让第二个请求遇到一个已经死掉的 ctx。根切换时才弃旧的。
        }
      },
    },
  ]
}
