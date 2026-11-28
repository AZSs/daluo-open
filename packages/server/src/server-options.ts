/**
 * 载体装配选项（拆 `server.ts` 第 24 刀）：`DaluoServerOptions` 从载体里搬出来。
 *
 * **搬运动机**：这是一份**契约**（嵌入方按它装配），190 行里九成是「为什么是这个缺省」的判据注释；
 * 它和「载体怎么实现」是两件事，混在一个 3800 行的文件里没人会读。载体侧只留 re-export 一行，
 * 包面导出的符号与形状**逐字不变**（`api-surface.json` 零变化是这个搬法的判据）。
 *
 * **两条纪律**（都在字段注释里，搬过来不删）：
 * 1. 凡「不注入就会碰到用户真实资源」的项（`configHome` / `openExternal` / `appRoots` / `maxExportBytes`）
 *    都写明「判据必须注入」——它们是判据隔离的前提，不是可选项。
 * 2. 凡放宽安全面的项（`trust`）都写明「必须显式写下来的一行，不能由别的配置间接推出来」。
 */
import type { LlmClient, PolicyProfile, RunBudget, SkillRegistry, SkillRoot, SubagentRole, Tool, 遥测 } from '@daluo/core'
import type { AskQuestion, PermissionRequest } from '@daluo/core/internal'
import type { RequestVerifier } from './auth.ts'
import type { RouteDef } from './routes.ts'
import type { StaticMount } from './static.ts'
import type { PublicTrustPolicy } from './trust.ts'
import type { WebServerOptions } from './web.ts'

export interface DaluoServerOptions extends WebServerOptions {
  llm: LlmClient
  /**
   * **遥测**（`D-26`，`spec/observability.md`）：缺省从环境变量建（`createTelemetryFromEnv`，
   * 没有 `LANGFUSE_*`/`OTEL_*` 就 `null` = 零开销）；显式传入 = 嵌入方自持（server 不 shutdown 它）。
   * **判据注入本地 OTLP stub**，不碰真实 Langfuse。
   */
  telemetry?: 遥测
  /** 会话落盘目录基准（缺省 process.cwd()——同 CLI 的 .daluo/sessions 约定）。 */
  cwd?: string
  /**
   * 页面页脚展示的版本（缺省空串 ⇒ 页脚不显示）。由宿主注入 `cliVersion()`——server 包自己
   * 的 package.json 版本与用户装的 `daluo` 命令版本不是同一个数（monorepo 里两包各自升），
   * 页脚要报的是**用户真正在跑的那个**。
   */
  version?: string
  /**
   * 用户级配置目录（`<configHome>/config.json` 放着凭证；缺省按 XDG 规则推）。
   * **测试必须注入这个**：不注入时会落到 `$HOME/.config/daluo` = **用户真实的凭证文件**
   * （判据会把它覆盖掉，而且全程全绿——同 `ResolveLlmEnvInput.configHome` 的先例）。
   */
  configHome?: string
  /** 工具集（缺省 daluoTools + 记忆 + session_search，对齐 CLI assembleTools）。 */
  tools?: readonly Tool[]
  /**
   * write/edit 后置诊断 probe（spec/c3-lsp.md 演进）：注入接缝——库不读 env，宿主用
   * `createLspAssemblyForEnv(cwd, env).probe`（@daluo/lsp，第 6 刀拆出后）生成后传入。
   * 生命周期归调用方（建议 server 'close' 时关）。
   */
  afterEditDiag?: (path: string) => Promise<string>
  /**
   * 宿主动作「打开工作区 / 用别的应用打开」的**执行口**（spec/web-ui.md 决策 50）。
   * 缺省 = `launchDetached`（真的 detached 起子进程）。**判据必须注入**这个——
   * 否则跑测试会真的弹出 Finder / 打开应用（同 `configHome` 那条先例）。
   */
  openExternal?: (spec: { command: string; args: string[] }) => Promise<void>
  /** 应用清单的根（macOS 三处；判据注入临时目录，避免依赖这台机器装了什么）。 */
  appRoots?: readonly string[]
  /**
   * 会话导出（`/sessions/export`）的**体积上限**（字节；缺省 64 MiB）。
   * 超过 ⇒ **413 + 什么都不读**（`G2-41`：先预扫体积，别把一次导出变成一次内存事故）。
   * **判据必须注入**（写一个真 64 MiB 的夹具是浪费）：同 `configHome` / `openExternal` 先例。
   */
  maxExportBytes?: number
  /**
   * 宿主平台（缺省 `process.platform`）。**上游也是可注入的事实**
   * （dsh `OpenInAppInternals.platform`：*Injectable platform facts for deterministic tests*）——
   * 判据要能在一个平台上验到另外两条分支（linux 的 xdg-open、不支持的平台 501）。
   */
  platform?: NodeJS.Platform
  /**
   * **宿主合成的环境**（缺省 `process.env`，与本次改动前逐字相同）。
   *
   * 为什么要这个缝：本包有一批「配置面」读取——`DALUO_MCP_SERVERS` / `DALUO_PLUGINS_FILE` /
   * `DALUO_LSP_SERVERS` / `DALUO_SEARCH_INDEX`（工具与插件装配）、`DALUO_GOAL` / `DALUO_INVARIANTS` /
   * `DALUO_AUTO_RECALL`（每轮 RunInput）。它们此前**硬读 `process.env`**，而 `daluo serve` 的
   * 取值链是 `.env < process.env < 用户配置 < 显式`（`spec/web-transport.md` §8）⇒ 只会落到
   * `.env` 或用户配置的那些值在 HTTP 面**静默无效**，同一个变量 `run`/`chat`/`tui` 生效、
   * `serve` 不生效（`DALUO_PLAN_MODE` / `DALUO_SKILL_ROOTS` 之后同形状第三次）。
   *
   * **不做成「本包自己读 .env」**：库仍然不主动找配置文件——宿主算出这一份、显式交进来，
   * 与 `trust` 同一条纪律（影响行为的入口必须是写下来的一行）。`daluo serve` 交的是那份 merged。
   */
  env?: Record<string, string | undefined>
  /**
   * 权限确认通道（spec/c1-permission-ask.md）：ask 命中 → 问用户 allow/deny。
   * **缺省接管**（spec/ask-channel.md 决策 3）：内建通道把问题落成 `ask/requested` 事件
   * （UI 经 `/events` 即可见）并等 `/answer`；显式传入则覆盖。
   * **fail-safe 不破**：没有应答就是超时 → 按拒绝收尾（`reason:'timeout'`），绝不静默放行。
   */
  askUser?: (question: string) => Promise<boolean>
  /**
   * **结构化**权限确认通道（`spec/permission-response.md`）：与 `askUser` 同款约定（缺省走内建通道，
   * 显式传入则覆盖），但带**请求方给的选项**与「**改后批准**」。
   * 内建通道这一侧由 `/answer` 收 `optionId` / `modifiedInput`（页面按 `ask/requested.permissionOptions` 渲染按钮）。
   */
  askPermission?: (
    request: import('@daluo/core/internal').PermissionRequest,
  ) => Promise<import('@daluo/core/internal').PermissionAnswer>
  /**
   * 结构化提问通道（`ask_user_question` 工具；spec/ask-user-question.md）。
   * **本里程碑补上**——此前服务端完全不接它 ⇒ 模型在 HTTP 会话里问不了问题（工具不注册）。
   * 缺省同 askUser（走内建通道）；显式传入覆盖。
   */
  askQuestion?: AskQuestion
  /** ask 规则（spec/c1-permission-ask.md）：命中 → 走 askUser 确认。 */
  policyAsk?: { paths?: string[]; commands?: string[] }
  /**
   * 权限档位（spec/policy.md）：**不传 = danger-full（全放行）**——那样连 ask 都不会发生，
   * 审批通道等于没有触发源。CLI 的 chat/run 读 `DALUO_PROFILE`；`daluo serve` 同源传进来
   * （补这道接线之前，serve 侧只有 danger-full，M2-12 的通路在产品入口上不可达）。
   *
   * **2026-09-18 起它是"缺省档"**：会话内可以切（`POST /session-profile` 落 `policy/profile` 事件，
   * 用户双向、agent 的 escalate 只升）——会话有那个事件时以事件为准，没有才落到这一档。
   */
  profile?: PolicyProfile
  /** 可变档位读取（会话级 escalation，spec/agent-complete.md G4）：与 CLI 同款。 */
  getProfile?: () => PolicyProfile
  /** 等应答的上限（spec/ask-channel.md 决策 2；缺省 5 分钟）。到点即按拒绝收尾——测试用它收紧。 */
  askTimeoutMs?: number
  /** Guardian LLM 审查：缺省**开启**（对齐 CLI）；传 false 关闭；也可传自定义审查 llm。 */
  guardian?: boolean | LlmClient
  /** 记忆存储根（缺省 cwd/.daluo；与 CLI 同约定，故 HTTP 与 CLI 共享同一份项目记忆）。 */
  memoryDir?: string
  /** 关闭记忆 + session_search 装配（缺省开启）。 */
  enableMemory?: boolean
  /** 关闭会话检索索引（缺省开启，spec/derived-index.md 第一实例）。 */
  enableSessionIndex?: boolean
  /** 长会话上下文预算（spec/compaction.md 演进）；缺省共享 `SESSION_COMPACT_BUDGET`。 */
  compact?: { contextWindowTokens: number; keepMessages: number }
  /** 每次 /chat 的 LLM 轮次上限（spec/budget.md）：缺省 200——**不设就会崩**（打转只能撞步数护栏→500）。 */
  maxTurns?: number
  /**
   * **整份运行预算**（`spec/budget.md` 演进「墙钟」，issue #46）：给了就盖过 `maxTurns`，
   * 三个维度（轮次 / 成本 / 墙钟）一起生效。
   *
   * 为什么载体要多这个入口：`maxTurns` 只能表达「跑几轮」，而工具密集的会话里一轮就能调上百次工具
   * ⇒ 轮数根本不 bind。缺省现在由 `sessionBudgetFromEnv(opts.env ?? process.env)` 解析（与 CLI 同一
   * 函数、同一份 env）；显式传 `budget` 则**整份覆盖**（嵌入方要自己算，比如从请求头拿配额）。
   */
  budget?: RunBudget
  /** 计划模式档（spec/plan-mode.md 演进节）：缺省 `'auto'`。 */
  planMode?: 'off' | 'auto' | 'always'
  /** launch token（缺省随机生成；bin 打印它、测试据此走 `/auth`——**不是**「关掉认证」的开关）。 */
  launchToken?: string
  /** 会话 cookie 有效期（缺省 12h）。 */
  sessionTtlMs?: number
  /**
   * **静态资源挂载**（spec/web-static.md；R2）。装配方声明「哪个 URL 前缀对应磁盘上哪个目录」，
   * 基座负责按 URL 取文件、管 MIME 与 CSP、跑 SPA fallback。缺省空数组 = 一个静态面都不开。
   *
   * 谁占 `/` 由这份数组决定（产品 SPA 想要 `/` 就挂 `/`）——基座不替装配方做路径归属的优先级魔法；
   * 内建 UI 那条 `/` 是**路由表里的端点**，要让位得由装配方自己从表里去掉（本片不动那条默认行为）。
   */
  staticMounts?: readonly StaticMount[]
  /**
   * 是否注册**内建 UI** 的端点（`GET /`，P6 起是 React 外壳）；缺省 `true`。
   *
   * **这是「谁占 `/` 由装配方定」的开关**（R2 的附带要求）：产品的 SPA 要占根，就传 `false`——
   * 那两条从路由表里摘掉，`/` 归静态挂载。做成显式开关而不是"看见挂了 `/` 就自动让位"，
   * 是因为静默让位会让「内建 UI 突然不见了」变成一件要靠猜的事。
   */
  ui?: boolean
  /**
   * **装配方注入的路由**（R1 的核心承诺；spec/web-routing.md 破坏性变更第 3 条）。
   *
   * 没有这个口子的话，R1 只把**基座内部**那 58 条分支改成了声明式——**产品仍然加不了一个端点**，
   * 还得自己写 fetch wrapper 包在基座前面（那正是 R1 存在的理由）。
   *
   * **与内建同形时注入的赢**（同名同方法、或同具体度）：装配方是"最后说话的人"，
   * 而"把内建那条换掉"是合法需求（产品的 `/settings` 不该被基座的接住）。顺序写死在建表前，
   * 且 `handle.routes` 能看到真实匹配顺序——覆盖是**可见的**，不是静默的。
   */
  routes?: readonly RouteDef[]
  /**
   * **请求体上限的全局缺省**（R4；`spec/web-transport.md` §7）。缺省 = `DEFAULT_MAX_BODY_BYTES`
   * （1 MiB，与改动前逐字相同 ⇒ 不配它行为**逐字不变**）。
   *
   * 优先级：**路由 `RouteDef.maxBodyBytes` > 这个 > 内建缺省**。
   * 两类用途分清楚：①"整个部署都该更宽/更严"（内网归档服务）用这个；②"**某一条上传**要 5MB"用路由级
   * ——`spec/attachments.md` 决策 1 说过「给上传开一个更大的口子等于在传输硬化上开洞」，
   * 所以单条上传的放大必须落在那条路由的声明上，不是把全局撑大。
   * 不是正整数 ⇒ **装配期抛**（fail loud）。
   */
  maxBodyBytes?: number
  /**
   * **具名角色子代理**（R9；`spec/subagent-roles.md`）：产品声明它的角色（persona + 工具白名单 +
   * 可选 model），HTTP 会话里模型**只能按名选**，改不了角色的内容。
   *
   * - **缺省不声明 = 现状逐字不变**（模型仍可用 `subagent` 的 `tools` 参数自己限定子代理工具面）。
   * - 白名单里的名字必须在这个装配方的工具集里存在，否则**该轮装配就抛**（fail loud，
   *   不是"悄悄少给一个工具"）——所以这条选项写错会在第一次请求就报出来。
   */
  subagentRoles?: readonly import('@daluo/core').SubagentRole[]
  /**
   * **技能接缝（R15）**：`runner.run` 早就收 `input.skills`，但**服务端此前一个技能都不传**
   * （这条路全文没有 `skills` 这个词）⇒ HTTP 会话里 `skillCandidates = []`、**技能工具压根不注册**。
   * 两个口子，语义如下（spec/skills-portability.md）：
   * - `skillRoots`：便利缝——额外发现根，**排在四个默认根之前**（产品仓里的技能同名时优先）。
   * - `skills`：整条接管（来源不止文件系统时：远程/打包/MCP）。
   * 两个都给 ⇒ **`skills` 赢**，并且装配期 warn 一句（不静默）。
   * **缺省什么都不传 = 现状**（HTTP 会话依然没有技能）——不去偷偷扫用户的 home：
   * 那会让"会话里突然冒出一堆技能"变成没人能解释的事。
   */
  skills?: SkillRegistry
  skillRoots?: readonly SkillRoot[]
  /**
   * **额外只读可及根（R16）**：这些目录里的文件**读得到**（含 bash 把其中的脚本当程序跑），
   * **但写仍然拒**。装配时会自动并入 `skillRoots` 的目录——技能根与策略根是同一份事实，
   * 分两处写必然漂（spec/skills-portability.md）。
   */
  readOnlyRoots?: readonly string[]
  /**
   * **认证通道（R6 后半；spec/auth-principal.md）**：给定请求回「你是谁 + 走哪条通道」，
   * 认不出回 `undefined`（抛异常也按认不出处理 ⇒ 401，不是 500）。
   *
   * 缺省 = 本机 launch token 那个验证器（cookie 走签名+有效期、bearer 走常量时间比较），
   * 身份是 `{ id: 'local', roles: ['owner'] }`——**与 R1/R6 落的现状逐字等价**。
   * 产品接自己的 OIDC/JWT 会话就传这个：路由上声明的四档与 `roles` 会照常作用在它认出来的身份上。
   */
  verifier?: RequestVerifier
  /**
   * **信任围栏策略**（spec/web-transport.md §8 对外模式）：不传 = 本机 loopback
   * （围栏行为与本次改动前**逐字相同**）；传了则把 Host 的允许集从「只有 loopback」
   * 换成「loopback + 声明的那一个公开主机」，且带 Origin 的请求必须严格等于声明的公开源。
   *
   * 为什么做成装配方的声明而不是「看绑定地址自动放宽」：围栏放宽的后果是 RCE 外流，
   * 那件事必须是**显式写下来的一行**，不能由另一个配置间接推出来（推出来就没人对它负责）。
   * 绑定地址那一侧同一口径——`resolveServeHost` 只在拿到这个策略时才放行非 loopback。
   */
  trust?: PublicTrustPolicy
  /**
   * 内建 UI 页面的 CSP（缺省 = `DEFAULT_STATIC_CSP`，与本次改动前的字面量**逐字相同**）。
   * R2 要的「可配 CSP」对基座自己的页面同样成立——否则产品想放宽 `img-src https:` 还得改基座源码。
   * 注意它只作用于 HTML 响应；`/assets/*` 的静态资源响应不带 CSP（对 JS/CSS 本来就基本无效）。
   */
  uiCsp?: string
}
