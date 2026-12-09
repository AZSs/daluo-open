/**
 * 工具桥（拆 `server.ts` 第 23 刀）：**工具装配 / 模型选择 / 决策点装配 / 技能 / 静态响应**。
 *
 * **搬运动机**：这五件事都是「按活动根建一次、进程级复用」的装配，与端点表、会话生命周期是两件事。
 * 载体只留那一句 `createToolAssembly({...})` 与**切根时的作废**，装配的缓存与失效全在这里。
 *
 * **六条纪律**：
 * 1. **缓存 promise 而不是结果**：`??= await …` 跨 await 非原子——并发的前两个请求各建一份装配，
 *    先建那份的 sqlite 句柄/MCP 连接就泄漏（只有后写进变量的会被 close）。
 * 2. **决策点装配按活动根缓存**：`/plugin-ui` 与 `/chat` 必须是**同一份**注册表；两份的话
 *    「页面改的开关」与「agent 实际吃的策略」就是两个东西（白改）。
 * 3. **`getProfile` / `guardianEnabled` 是闭包，用时才读**：会话内切档在下一轮生效，在跑的那轮不打断。
 * 4. **`review` 这一态必须有人可问**（`spec/permission-response.md` 刀58）：没有人工通道就等于一条 error。
 * 5. **技能根自动进只读白名单**（R16）：策略根与技能根是同一份事实，分两处写必然漂。
 * 6. **three-invalidate**：切根要弃工具/CUA/决策点三份（policy 白名单、会话索引、结构图都按旧根建过）；
 *    插件启停只弃决策点那份（工具装配不随插件变）。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  assembleDecisionContext,
  assembleTools,
  EventLog,
  FileSystemSkillProvider,
  loadSettingsSync,
  BundledSkillProvider,
  会话技能授权,
  PluginSkillProvider,
  pluginMcpServers,
  parseMcpServersEnv,
  插件Mcp开着,
  内置技能开着,
  插件技能开着,
  外部Hook配置,
  SETTING_PLUGINS_DISABLED,
  SkillRegistry,
  技能用户级根开着,
  type DecisionAssembly,
  type LlmClient,
  type PolicyProfile,
  type Tool,
  type ToolAssembly,
} from '@daluo/core'
import { MODS_SERVICE, type ModsService } from '@daluo/core/internal'
import {
  activeProvider,
  globalSettingsFile,
  loadSettings,
  loadUserConfig,
  providerNameOf,
  SETTING_MODEL_DEFAULT,
  stringListSetting,
  stringSetting,
  记忆面开着,
  type AskChannel,
  type DiagnosticsProbeFn,
  type SessionIndex,
  无审批通道错误,
} from '@daluo/core/internal'
import { createComputerUseForWorkspace, type ComputerUseAssembly } from '@daluo/computer-use'
import { createLspAssemblyForEnv } from '@daluo/lsp'
import { forgetTool, recallTool, rememberTool, restoreMemoryStores, type MemoryStores } from '@daluo/memory'
import { createTerminalTool } from '@daluo/terminal'
import { json } from './http-primitives.ts'
import type { DaluoServerOptions } from './server.ts'
import {
  DEFAULT_STATIC_CACHE_CONTROL,
  DEFAULT_STATIC_CSP,
  MAX_STATIC_BYTES,
  mimeOf,
  readStaticFile,
  resolveStaticTarget,
  type StaticMount,
} from './static.ts'

export interface ToolBridgeDeps {
  readonly opts: DaluoServerOptions
  /** 当前活动根（切根会变，只收 getter）。 */
  readonly root: () => string
  readonly configDir: () => string
  /** 当前连接（`applyActive` 会整条换掉它，按值传等于给模块一个旧连接的快照）。 */
  readonly llm: () => LlmClient
  /** 会话生效档（`effectiveProfile ?? opts.profile ?? 'danger-full'`）——**用时才读**。 */
  readonly profile: () => PolicyProfile
  /** 本 run 的审批通道（Guardian 的 review 态必须有地方问人）。 */
  /**
   * **唯一活动会话的通道**（issue #70）：本装配**按根缓存**、不认会话，而通道是每会话的。
   * 只在「恰好一个会话在跑」时给出那个通道；并发会话 ⇒ `undefined`（fail-safe 偏拒，不串台）。
   * 用它的是 Guardian 的 review 确认这类装配级回调；/chat 的 ask 路径按会话 logFile 从 `channels` 取。
   */
  readonly singleActiveChannel: () => AskChannel | undefined
  /** 插件 mods（`X-03`）：装配进 decision ctx，tool-dispatch 才能派发 `tool.call`。 */
  readonly mods?: () => ModsService
}

export interface ToolBridge {
  /** 技能授权（`spec/builtin-skills.md` §3）：按 sessionId 分桶，policy 每次判定现取。 */
  skillGrants: 会话技能授权
  buildTools(): Promise<{ tools: readonly Tool[]; memory?: MemoryStores; probe?: DiagnosticsProbeFn; sessionIndex?: SessionIndex; mcpServerNames?: readonly string[] }>
  modelFor(sessionFile: string | undefined): Promise<{ model: string; source: 'session' | 'settings' | 'client' }>
  modelCatalog(
    user: Awaited<ReturnType<typeof loadUserConfig>>,
    known: readonly string[],
  ): Promise<{ groups: { id: string; name: string; baseUrl: string; active: boolean; models: { name: string; contextWindowTokens: string }[]; declaredCount: number; probedCount: number; failure?: string }[] }>
  decisionFor(probe: DiagnosticsProbeFn | undefined, builtinTools: readonly Tool[]): Promise<DecisionAssembly>
  /** 页面侧贡献的装配来源（与 `/chat`、`/plugin-ui` **同一份**按根缓存）。 */
  pageAssembly(): Promise<DecisionAssembly>
  buildSkills(): SkillRegistry | undefined
  /** 静态挂载的读取器（`spec/web-static.md`）：解析 → 读 → 带头回。 */
  serveStatic(mount: StaticMount, subPath: string, method: string, pathname: string): Promise<Response>
  /** 切根时作废旧装配：工具 / CUA / 决策点三份都按旧根建过。 */
  invalidate(): Promise<void>
  /** 只弃决策点装配（插件启停用）：工具装配不随插件变。 */
  invalidateDecision(): Promise<void>
  /** 关闭时释放三份进程级资源（吞掉装配失败的 promise：close 不该再抛）。 */
  close(): Promise<void>
}

export function createToolAssembly(deps: ToolBridgeDeps): ToolBridge {
  /**
   * 技能授权（`spec/builtin-skills.md` §3）：**按 session 分桶**。
   * 放在本函数作用域（不是 decision 装配里）——decision 会因切根/插件启停重建，分桶表不该跟着丢。
   */
  const skillGrants = new 会话技能授权()
  const enableIndex = deps.opts.enableSessionIndex ?? true
  const guardian = deps.opts.guardian ?? true
  const guardianLlm = guardian === false ? undefined : guardian === true ? deps.opts.llm : guardian

  /**
   * 工具装配（**懒建一次、进程级复用**）：走 core 的 `assembleTools`——与 CLI/MCP server
   * **同一份装配面**（此前这里手写一份，真实漂移过：缺 LSP/MCP 工具、记忆漏 global）。
   *
   * 缓存 **promise** 而不是结果：`??= await assembleTools(...)` 跨 await 非原子——
   * 进程最初的两个并发请求各建一份 assembly，先建的那份资源（sqlite 句柄/MCP 连接）泄漏
   * （只有后写进变量的那个会被 close 释放）。赋 promise 是同步完成的，并发下天然只装配一次。
   */
  let toolsAssembly: Promise<ToolAssembly> | undefined
  /** CUA 装配（同款 promise 缓存 + 按根失效；缺省 off ⇒ undefined promise 也缓存，防重复探测）。 */
  let cuaAssembly: Promise<ComputerUseAssembly | undefined> | undefined
  /**
   * 决策点装配（含页面侧插件行注册表）**按活动根缓存**，而不是每条 `/chat` 建一份：
   * ①`GET/POST /plugin-ui` 必须与 `/chat` 用的是**同一份**注册表——两份的话，页面改的开关
   *   与 agent 实际吃的策略就是两个东西（白改）；②插件模块导入与审计汇报也只该发生一次。
   */
  let decisionAssembly: Promise<DecisionAssembly> | undefined
  let decisionRoot: string | undefined
  /**
   * **配置面 env 的唯一来源**（`opts.env ?? process.env`）：宿主合成的那份（`daluo serve` 交的是
   * `.env < process.env < 用户配置 < 显式` 的 merged）。此前这里硬读 `process.env` ⇒ 只会落在
   * `.env`/用户配置里的 `DALUO_MCP_SERVERS` / `DALUO_PLUGINS_FILE` 在 HTTP 面静默无效
   * （`DALUO_PLAN_MODE` / `DALUO_SKILL_ROOTS` 之后同形状第三次）。
   *
   * 集中在函数顶上一个常量而不是每处 `?? process.env`：四处各写一份迟早漂（一处改了另一处忘）。
   */
  const 配置env = deps.opts.env ?? process.env
  // 开关坏值在**构造时** fail loud（不是第一条 /chat 才 500）
  const 插件技能 = 插件技能开着(配置env)
  // 坏值在构造时 fail loud（与 skills/记忆同一口径），不拖到第一条 /chat
  const 插件Mcp开 = 插件Mcp开着(配置env)
  /** 内置技能（`spec/builtin-skills.md` §1）：默认开；坏值在这里就抛（启动即响）。 */
  const 内置技能 = 内置技能开着(配置env)
  /**
   * **记忆面总闸**（`spec/a4-memory.md` 演进「env 门」，2026-11-13）：显式 `opts.enableMemory` 优先，
   * `DALUO_MEMORY` 作进程级兜底（与 `requireGoalCompletion: goalModeFromEnv(...) || 设置` 同一口径）。
   *
   * 为什么要有 env 门：`daluo serve` 的产品侧走 HTTP，够不到 `DaluoServerOptions`——没有这个门，
   * 「不碰记忆」这件事只能改代码。坏值当场抛：写成 `DALUO_MEMORY=abc` 却当开，产品会以为关掉了、
   * 实际每轮还在为 `remember`/`recall`/`forget` 三个工具的 schema 付钱。
   */
  const enableMemory = deps.opts.enableMemory ?? 记忆面开着(配置env)
  let 插件McpCache: ReturnType<typeof pluginMcpServers> | undefined
  const 取插件Mcp = (): ReturnType<typeof pluginMcpServers> => {
    if (!插件Mcp开) return { servers: [], issues: [] }
    return 插件McpCache ??= pluginMcpServers(deps.configDir(), { env: 配置env, warn: (m) => console.warn(m) })
  }
  async function buildTools(): Promise<{ tools: readonly Tool[]; memory?: MemoryStores; probe?: DiagnosticsProbeFn; sessionIndex?: SessionIndex; mcpServerNames?: readonly string[] }> {
    if (deps.opts.tools) return { tools: deps.opts.tools } // 宿主显式注入 → 不覆盖
    const 插件Mcp = 取插件Mcp()
    toolsAssembly ??= assembleTools({
      cwd: deps.root(),
      env: 配置env, // DALUO_LSP_SERVERS / DALUO_MCP_SERVERS / DALUO_SEARCH_INDEX 与 CLI 同约定
      enableSessionIndex: enableIndex,
      ...(插件Mcp.servers.length === 0 ? {} : { mcpServers: 插件Mcp.servers }),
      // LSP（第 6 刀拆出 core）：env 解析 + 探测 + 单 manager 在 @daluo/lsp；装配产出注入
      // 内核（管理合并与 close 收口）。注意与 toolsAssembly 同缓存同失效——切根时随 close 一起走。
      lsp: createLspAssemblyForEnv(deps.root(), 配置env),
    })
    cuaAssembly ??= createComputerUseForWorkspace({ cwd: deps.root(), env: 配置env })
    // memory（第 5 刀拆出 core）：store 在这里恢复（projects + global 两个 scope——HTTP 入口
    // 曾漏 global 导致 recall 少一半，这条教训跟着搬）。enableMemory=false ⇒ 不挂不透出。
    const memoryPromise = enableMemory ? restoreMemoryStores(deps.root()) : undefined
    const [assembly, cua, memory] = await Promise.all([toolsAssembly, cuaAssembly, memoryPromise])
    // terminal 工具已拆出 core（第 3 刀）：agent 面常驻，这里同 cli 的 setupSession 一样补上。
    const mcpServerNames = [
      ...(parseMcpServersEnv(配置env)?.servers ?? []).map((x) => x.serverName).filter((x): x is string => typeof x === 'string' && x !== ''),
      ...插件Mcp.servers.map((x) => x.serverName).filter((x): x is string => typeof x === 'string' && x !== ''),
    ]
    return {
      tools: [
        ...assembly.tools,
        ...(memory ? [rememberTool(memory), recallTool(memory), forgetTool(memory)] : []),
        createTerminalTool({ cwd: deps.root() }),
        ...(cua?.tools ?? []),
      ],
      ...(mcpServerNames.length === 0 ? {} : { mcpServerNames }),
      ...(memory ? { memory } : {}),
      ...(assembly.probe ? { probe: assembly.probe } : {}),
      ...(assembly.sessionIndex ? { sessionIndex: assembly.sessionIndex } : {}),
    }
  }
  /**
   * 会话生效模型（spec/session-model.md 决策 4）：
   * **会话日志里的 model-changed 最新值 ?? 设置 models.default ?? 客户端自带**。
   * 会话日志是真相（切换落事件），设置只是「新会话的起点」。
   */
  async function modelFor(sessionFile: string | undefined): Promise<{ model: string; source: 'session' | 'settings' | 'client' }> {
    if (sessionFile !== undefined && existsSync(sessionFile)) {
      try {
        // 容忍末行撕裂（会话可能正在写）——与 /trajectory 同口径
        const log = await EventLog.restore(sessionFile, { onTruncated: () => undefined })
        const model = log.state.model
        if (model !== undefined && model.trim() !== '') return { model, source: 'session' }
      } catch {
        /* 读不回来就当没有：退回设置/客户端，不因为一条坏日志开不了会话 */
      }
    }
    const settings = await loadSettings(globalSettingsFile(deps.configDir()))
    const configured = stringSetting(settings, SETTING_MODEL_DEFAULT)
    if (configured !== undefined) return { model: configured, source: 'settings' }
    return { model: deps.llm().model, source: 'client' }
  }

  /**
   * 逐提供方探目录，回**分组的**模型目录（spec/session-model.md 演进节，对齐 dsh 的 `buildModelCatalog`）。
   *
   * **为什么要分组、为什么要隔离失败**（2026-09-19 用户实测驱动）：
   * 改前 `/models` 只探**当前那一条**连接、把结果摊成一张平表；某条探不通时整张表就只剩「当前模型」一项
   * ——用户看到的是一个**只有一项的下拉**，完全分不清是「坏了」还是「只有这一个」。
   * dsh 的做法是逐 provider 建、**单个 provider 的失败被隔离**（原话：*successful non-empty provider
   * groups and isolated provider failures*）。这里照做：每组带自己的 `failure`，
   * **一条探不通不影响别家的清单**；当前在用的那组标 `active` 并排最前。
   */
  async function modelCatalog(
    user: Awaited<ReturnType<typeof loadUserConfig>>,
    known: readonly string[],
  ): Promise<{ groups: { id: string; name: string; baseUrl: string; active: boolean; models: { name: string; contextWindowTokens: string }[]; declaredCount: number; probedCount: number; failure?: string }[] }> {
    const 用的 = activeProvider(user)
    // 候选 = 用户配置里**启用**的提供方；一条都没有就退化成「当前连接」单组（与改前行为一致）
    const 候选 = (user.providers ?? []).filter((p) => p.enabled !== false)
    const 条目 = 候选.length > 0
      ? 候选.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey, models: p.models ?? [], active: p.id === 用的?.id }))
      : [{ id: 'running', name: providerNameOf(deps.llm().baseUrl), baseUrl: deps.llm().baseUrl, apiKey: undefined, models: [] as { name: string; enabled?: boolean; contextWindowTokens?: string }[], active: true }]
    const groups = await Promise.all(条目.map(async (g) => {
      let 探到的: string[] = []
      let failure: string | undefined
      try {
        // 用**那一条自己的**连接参数探（withConfig 只换连接，复用 fetch/超时/重试）
        探到的 = await deps.llm().withConfig({ baseUrl: g.baseUrl, ...(g.apiKey !== undefined ? { apiKey: g.apiKey } : {}) }).listModels()
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      }
      const 声明 = g.models.filter((m) => m.enabled !== false).map((m) => m.name)
      // 声明序在前（用户自己排的），探到的其余按字典序——**不打乱用户的顺序**（决策 64）
      const rest = [...new Set([...探到的, ...known])].filter((m) => !声明.includes(m)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      return {
        id: g.id,
        name: g.name,
        baseUrl: g.baseUrl,
        active: g.active,
        // 声明的带窗口（UI 画徽章），探到的没有窗口信息 ⇒ 空串
        models: [
          ...g.models.filter((m) => m.enabled !== false).map((m) => ({ name: m.name, contextWindowTokens: m.contextWindowTokens ?? '' })),
          ...rest.map((name) => ({ name, contextWindowTokens: '' })),
        ],
        declaredCount: 声明.length,
        probedCount: 探到的.length,
        ...(failure === undefined ? {} : { failure }),
      }
    }))
    // 当前在用的那组排最前（用户看的就是它）
    groups.sort((a, b) => Number(b.active) - Number(a.active))
    return { groups }
  }

  /**
   * 取（或建）当前活动根的决策点装配。`probe` 是后置诊断的接缝——只有第一次建的时候才用得上；
   * 根不变时后续请求拿到的是同一份（含同一个插件行注册表）。
   */
  async function decisionFor(probe: DiagnosticsProbeFn | undefined, builtinTools: readonly Tool[]): Promise<DecisionAssembly> {
    if (decisionAssembly !== undefined && decisionRoot === deps.root()) return decisionAssembly
    decisionRoot = deps.root()
    decisionAssembly = assembleDecisionContext({
      cwd: deps.root(),
      // R24：内置工具表交进来——合并（内置 + 插件）在 core 里做一次，载体不再自己 mergeTools。
      // 与"按根缓存"不冲突：内置工具是装配级常量，换根时这份缓存一起换。
      builtinTools,
      env: 配置env, // 与工具面同约定（DALUO_PLUGINS / DALUO_PLUGINS_FILE 走宿主合成的那份 env）
      disabledPlugins: stringListSetting(loadSettingsSync(globalSettingsFile(deps.configDir())), SETTING_PLUGINS_DISABLED) ?? [],
      externalHooks: 外部Hook配置(loadSettingsSync(globalSettingsFile(deps.configDir())).values).configs, // P1-70：用户级 hooks.commands（脏项逐条丢）
      policy: {
        ...(deps.opts.policyAsk ? { ask: deps.opts.policyAsk } : {}),
        // 档位：低档（workspace/read-only）下副作用动作会走 ask ⇒ 审批通道真的有触发源
        ...(deps.opts.profile ? { profile: deps.opts.profile } : {}),
        // **用时才读**（`getProfile` 是闭包，policy 每次判权限都调它）：会话内切的档立刻在这一轮之后生效
        //（在跑的那一轮不打断——它的档在 /chat 开头已经定下）。没有会话档就落到启动环境那一档。
        getProfile: deps.profile,
        ...(deps.opts.getProfile ? { getProfile: deps.opts.getProfile } : {}),
        // **技能目录自动进只读白名单**（R16）：技能根与策略根是同一份事实——分两处写必然漂，
        // 所以在这里并入，产品只写一次 `skillRoots`。显式给的 `readOnlyRoots` 与技能根合并（去重）。
        ...(只读可及根().length > 0 ? { readOnlyRoots: 只读可及根() } : {}),
        // 技能声明的 `allowed-tools`：按**本次 pre-execution 的 sessionId** 现取（服务端多会话并发，
        // 共用一份就会串权限）。CLI 单会话，取值函数忽略参数。
        rules: (sessionId?: string) => skillGrants.snapshot(sessionId),
      },
      ...(guardianLlm
        ? {
            guardianLlm,
            // 「完全放开」= 全部放行（2026-11-04 用户定稿，`spec/permission-response.md` 演进节）：
            // 会话档是 danger-full 时**不跑** Guardian 审查。与 TUI 危险模式同义（刀57/62：绕过 Guardian +
            // 档位钉 danger-full），区别只在开关位置——Web 没有 `/danger`，权限档就是它唯一的总开关，
            // 所以最宽那档必须真的「全放行」，否则用户会看到「完全放开却仍被拦下」。
            // 用时才读（与 `getProfile` 同款）：会话内切档在下一轮生效，在跑的那轮不打断。
            guardianEnabled: () => deps.profile() !== 'danger-full',
            // `review` 这一态**必须有人可问**（`spec/permission-response.md` 刀58 的教训：
            // 「需人工 review」若没有人工通道，就等于一条 error）。低档（workspace/read-only）下
            // Guardian 照审，拿不准时走页面已有的审批通道问人：允许 → 执行，拒绝/超时 → error（fail-safe 不破）。
            guardianConfirm: (question: string) => {
              // IM 渠道（`noApprovalChannel`）没有审批 UI：立即按拒绝收尾，不挂 5 分钟
              const 通道 = deps.singleActiveChannel()
              // IM 渠道：抛带类型的错误，让 Guardian 用「没有审批通道」收尾（而不是假称"用户拒绝"），
              // 服务端据此计数、渠道据计数回投「需在本机批准」
              if (通道?.noApproval === true) throw new 无审批通道错误()
              return (deps.opts.askUser ?? ((q: string) => 通道?.askUser(q) ?? Promise.resolve(false)))(question)
            },
          }
        : {}),
      ...((deps.opts.afterEditDiag ?? probe) ? { afterEditDiag: deps.opts.afterEditDiag ?? probe } : {}),
    })
    const 取mods = deps.mods
    if (取mods !== undefined) {
      // 装配完成后把 manager 挂到 ctx：tool-dispatch 才能在每次工具执行前派发 `tool.call`
      decisionAssembly = decisionAssembly.then((a) => {
        a.ctx.provide(MODS_SERVICE, 取mods())
        return a
      })
    }
    return decisionAssembly
  }

  /**
   * 页面侧贡献的装配来源（`spec/plugin-page.md`）：`GET /`、`/plugin-assets/...`、`/plugin-data/...` 共用。
   *
   * 与 `/chat`、`/plugin-ui` 是**同一份按根缓存**（`decisionFor`）——页面拿到的脚本清单、素材挂载
   * 与 agent 实际吃的策略来自同一次装配；分两份的话「页面注入了脚本、底下却是另一套插件」就是静默漂移。
   * 代价如实写：**首屏会等一次装配**（插件模块导入 + 可能的 MCP/LSP 连接，只发生一次）；
   * 装了慢 MCP 的部署首屏会变慢——这是「页面侧插件」的固有成本，不藏。
   */
  async function pageAssembly(): Promise<DecisionAssembly> {
    const { probe, tools: builtinTools } = await buildTools()
    return decisionFor(probe, builtinTools)
  }
  /**
   * **只读可及根（R16）**：显式 `readOnlyRoots` + `skillRoots` 的目录，去重。
   * 技能根自动并进来是需求原话「技能目录自动进入可读/可执行白名单」——产品配一次就够。
   */
  const 只读可及根 = (): string[] => [
    ...new Set([...(deps.opts.readOnlyRoots ?? []), ...(deps.opts.skillRoots ?? []).map((r) => r.dir)]),
  ]

  /**
   * **技能注册表（R15）**：`skills` 整条接管优先；否则由 `skillRoots` 建一个文件系统 provider。
   * 缺省（都不给）⇒ `undefined`，run 里不传 `skills` ⇒ 与改动前逐字相同。
   *
   * **"两个都给了"在装配期就 warn**（不放在 buildSkills 里）：那是**配置错误**，要在一启动就看得见，
   * 而不是等第一次会话才在日志里冒出来。
   */
  if (deps.opts.skills !== undefined && (deps.opts.skillRoots?.length ?? 0) > 0) {
    console.warn('[daluo] skills 与 skillRoots 同时给了：用 skills（整条接管优先于加根）')
  }
  const buildSkills = (): SkillRegistry | undefined => {
    if (deps.opts.skills !== undefined) return deps.opts.skills
    /**
     * **插件包内 skills**（`spec/mods-cc.md`）：默认关；开了以后**即使没有 skillRoots** 也要建注册表
     *（否则 HTTP 会话永远拿不到插件技能）。关闭时先前的 `undefined` 口径逐字不变。
     */
    const 根数 = deps.opts.skillRoots?.length ?? 0
    // 内置来源默认开 ⇒ **即使没有 skillRoots** 也要建注册表（否则 HTTP 会话拿不到内置技能）。
    if (根数 === 0 && !插件技能 && !内置技能) return undefined
    const 注册表 = new SkillRegistry()
    // 每 run 新建：根要跟着**当前工作区**走（见 /chat 那处的注释）。configHome 注入进 provider，
    // 否则测试会去扫**用户真实**的 `<home>/.config/daluo/skills`（同 configDir 那条先例）。
    if (根数 > 0) {
      注册表.registerProvider(
        new FileSystemSkillProvider({
          cwd: deps.root(),
          ...(deps.opts.configHome !== undefined ? { configHome: deps.opts.configHome } : {}),
          extraRoots: deps.opts.skillRoots,
          // 用户级那两个根可整块摘掉（`DALUO_SKILL_USER=0`）：`skillRoots` 只**加**根，挡不住家目录。
          // 读 `配置env` 而不是 `process.env`——托管平台的 `.env` 是唯一能声明的落点（同上一条纪律）。
          includeUserRoots: 技能用户级根开着(配置env),
        }),
      )
    }
    if (插件技能) {
      // 与 settings / mods / 凭证用**同一个** configDir（不要拿配置 env 重算一次 XDG）
      注册表.registerProvider(new PluginSkillProvider({ pluginsDir: join(deps.configDir(), 'plugins') }))
    }
    // **最后**注册：项目/用户/插件的同名技能先胜，产品自带的盖不掉用户自己写的那份。
    if (内置技能) {
      注册表.registerProvider(new BundledSkillProvider())
    }
    return 注册表
  }

  /**
   * **静态响应**（spec/web-static.md）：解析 → 读 → 带头回。四种结果各自的码是**分档**的：
   * `400` = 客户端给的路径形状不对（畸形编码 / `..` / 反斜杠 / 冒号，可自查）；
   * `404` = 门过了但没这个文件（**含"软链指向外面"**——不告诉探测者这里有个指向外面的软链）；
   * `413` = 文件超过静态上限；`500` = 挂载本身配坏了（相对路径 / 目录不存在）——那是运维要看的，
   * 不该伪装成用户的 404。
   *
   * 两个头是**必须**的：`nosniff`（不给浏览器"按内容猜类型"的余地）与 `content-security-policy`
   * （缺省与内建 UI 逐字相同，装配方按挂载覆盖）。404 的正文**不含磁盘路径**（只回 URL），
   * 与文件读面同一条纪律：别把服务器目录结构告诉调用方。
   */
  const serveStatic = async (mount: StaticMount, subPath: string, method: string, pathname: string): Promise<Response> => {
    const 解 = await resolveStaticTarget(mount, subPath)
    if (!解.ok) {
      if (解.status === 500) return json(500, { error: 解.原因, code: 'internal' })
      if (解.status === 400) return json(400, { error: `静态路径不合法：${解.原因}`, code: 'bad-request' })
      return json(404, { error: `not found: ${method} ${pathname}`, code: 'not-found' })
    }
    const 读 = await readStaticFile(解.hit.file, mount.dir, mount.maxBytes)
    if (!读.ok) {
      if (读.原因 === 'too-large') {
        const 上限 = mount.maxBytes ?? MAX_STATIC_BYTES
        return json(413, { error: `文件超过静态上限 ${上限} 字节`, code: 'payload-too-large' })
      }
      return json(404, { error: `not found: ${method} ${pathname}`, code: 'not-found' })
    }
    return new Response(method === 'HEAD' ? null : 读.bytes, {
      status: 200,
      headers: {
        'content-type': mimeOf(解.hit.file),
        'content-security-policy': mount.csp ?? DEFAULT_STATIC_CSP,
        'cache-control': mount.cacheControl ?? DEFAULT_STATIC_CACHE_CONTROL,
        'x-content-type-options': 'nosniff',
        'content-length': String(读.bytes.byteLength),
      },
    })
  }
  /** 只弃决策点装配（插件启停用；`spec/web-ui.md` 模块 11 的「下一条消息重新装配」）。 */
  async function invalidateDecision(): Promise<void> {
    const staleDecision = decisionAssembly
    decisionAssembly = undefined
    decisionRoot = undefined
    if (staleDecision !== undefined) {
      try {
        await (await staleDecision).dispose()
      } catch {
        /* 同上：关不掉不该拦住切换 */
      }
    }
  }

  /** 切根（`spec/settings.md` 决策 3）：**三份按根缓存一起弃**，下一次请求按新根懒重建。 */
  async function invalidate(): Promise<void> {
    const stale = toolsAssembly
    const staleCua = cuaAssembly
    toolsAssembly = undefined
    cuaAssembly = undefined
    if (stale !== undefined) {
      try {
        await (await stale).close()
      } catch {
        /* 关不掉不该拦住切换：新装配照样能建 */
      }
    }
    if (staleCua !== undefined) {
      try {
        await (await staleCua)?.close()
      } catch {
        /* 同上：CUA 关不掉不拦切换 */
      }
    }
    await invalidateDecision()
  }

  /**
   * 关闭时释放三份进程级资源。装配失败的 promise 直接吞掉：半路抛错时资源未建成
   * （或已由调用方善后），close 不该再抛。
   */
  async function close(): Promise<void> {
    // 派生索引的 sqlite 句柄是**进程级复用**的长连接，不释放会在 Windows 上锁住
    // `.daluo/index/*.sqlite`（删目录/重建报 EBUSY；POSIX 因允许 unlink 打开中的文件而掩盖）。
    const assembly = await toolsAssembly?.catch(() => undefined)
    await assembly?.close()
    const cua = await cuaAssembly?.catch(() => undefined)
    await cua?.close()
    // **插件装配也是进程级资源**（`ctx.effect` 里可能 spawn 子进程、开监听、挂 watcher）：
    // 服务关了不 dispose 就是孤儿进程/泄漏句柄（2026-11-02 由网关插件真跑暴露：
    // 服务关掉后代理子进程还在 18999 上监听）。
    const decision = await decisionAssembly?.catch(() => undefined)
    decisionAssembly = undefined
    await decision?.dispose()
  }

  return {
    skillGrants,
    buildTools,
    modelFor,
    modelCatalog,
    decisionFor,
    pageAssembly,
    buildSkills,
    serveStatic,
    invalidate,
    invalidateDecision,
    close,
  }
}
