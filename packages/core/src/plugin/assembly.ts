/**
 * 决策点装配的**唯一入口**（`spec/plugin-system.md` 决策 6）：三个载体（CLI / HTTP server / MCP）
 * 都用它，于是「本进程的决策点面是什么」只有一个答案。
 *
 * 装配内容（按装载顺序）：**三个注册表**（`plugin-ui` / `plugin-tools` / `plugin-page`，
 * 见 `ui.ts` / `tools.ts` / `page.ts`）
 * → **用户插件**（`daluo.plugins.ts` / `DALUO_PLUGINS`，见 `config.ts`）→ **内置条目**
 * （policy / guardian / after-edit-diag，见 `builtins.ts`），然后一次性装载并审计。
 *
 * **注册表必须第一个装**：插件用 `inject: ['pluginUi']` 拿它，而 cordis 的注入是「服务缺席就停在
 * PENDING」——顺序反了，插件不会报错，只会**什么都不做**（审计会把 pending 与缺失的服务名报出来，
 * 这正是不静默的兑现，见 `spec/plugin-system.md` 决策 5）。
 *
 * **为什么用户插件在前**（2026-09-16 真跑 + 最小实验定下来的，不是偏好）：
 * cordis 的 waterfall 是**短路**语义——listener 直接 `return` 就停链，`next()` 才继续
 * （`packages/cordis/src/events.ts:238-246`）。而 `createPolicy` 是直接 return 的，于是
 * **注册在 policy 之后的 `tools/pre-execute` 监听器收不到事件**（实测：真跑里插件"已装载"、
 * bash 却照常执行；最小实验的 `被调用的 listener` 只有 `["policy"]`）。
 * 反过来排则两条都成立：用户插件不处理时 `next()` 下去，policy 照样收紧（逃逸仍被拒）。
 *
 * **契约（插件作者要照做）**：在 `tools/pre-execute` 上**想放行就用 `next()`，不要自己 return allow**
 * ——直接 return 会让 policy 收不到这次调用（等于替用户关掉了策略）。
 *
 * **与工具面同款的分工**：`assembly.ts`（工具）管「模型能调什么」，本文件管「决策点被谁拦」——
 * 两者都从各自的 env/配置来源取，都在 core 里，都不允许各入口手写一份（漂移在本仓真实发生过）。
 */
import { Context } from '@daluo/cordis'
import type { DiagnosticsProbeFn } from './post-edit-diag.ts'
import type { LlmClient } from '../llm/client.ts'
import { createPolicy, type PolicyConfig, type ToolPolicy } from '../agent/policy.ts'
import { resolvePluginConfig, type ResolvePluginConfigInput } from './config.ts'
import { decisionEntries } from './builtins.ts'
import { EXTERNAL_HOOKS_SERVICE, type ExternalHookConfig } from '../hooks/external.ts'
import { computePolicyFacts, POLICY_FACTS_SERVICE } from '../agent/policy-facts.ts'
import { pluginUiProvider, type PluginUiRegistry } from './ui.ts'
import { pluginPageProvider, type PluginPageRegistry } from './page.ts'
import { mergeTools, pluginToolsProvider } from './tools.ts'
import type { Tool } from '../agent/tool.ts'
import { loadPlugins, type PluginAuditRow, type PluginEntry } from './loader.ts'

export interface DecisionAssemblyInput {
  cwd: string
  env: Record<string, string | undefined>
  /**
   * **内置工具表**（R24；spec/plugin-tools.md 决策 4'）：由 `assembleTools` 产出，**必填**。
   *
   * 为什么必填：合并（内置 + 插件、撞名抛错）以前是**三个载体各做一次**的事——「再加一个 carrier
   * 就再漏一次」正是 `spec/plugin-system.md` 要消除的 drift（而"自我拼表就会漏掉撞名判定"= 插件
   * 工具悄悄覆盖内置工具，那是绕过安全面的正门）。现在合并在本函数内做，载体拿到的
   * `plugins.tools` **已经是合并结果**；把它做成必填 ⇒ **编译器**替我们挡住"忘了传内置"，
   * 不靠自觉，也不靠谁再审一遍文档。
   */
  builtinTools: readonly Tool[]
  /** 传给 policy 插件的配置（cwd 由本函数补；`enableBashSandbox` 缺省 true，见 builtins）。 */
  policy?: Omit<PolicyConfig, 'cwd'>
  /** 给了就挂 guardian（CLI/server 有 LLM 时给；MCP 不给）。 */
  guardianLlm?: LlmClient
  /** Guardian `review` 的人工确认通道（不给 = 保持「review → error」；见 `builtins.ts` 的 `guardianConfirm`）。 */
  guardianConfirm?: (question: string) => Promise<boolean>
  /** 本会话是否还在审查（刀62，缺省一直审查；危险模式运行中开关时由壳给）。 */
  guardianEnabled?: () => boolean
  /** 重复调用检测的确认通道（刀63；不给 = 第 3 次相同调用直接回 error）。 */
  doomLoopConfirm?: (question: string) => Promise<boolean>
  /**
   * 外部命令 hook（`spec/external-hooks.md`，`P1-70`）：载体从设置 `hooks.commands` 读、归一化后交进来。
   *
   * **由载体读而不在 core 读**：core 不知道设置文件在哪（与 `policy.rules` / `readOnlyRoots` 同一条理由）。
   * 不传就是「没有这个 service」⇒ `dispatchPreExecute` 一次 spawn 都不发生，行为与加这个功能之前逐字相同。
   */
  externalHooks?: readonly ExternalHookConfig[]
  /** 给了就挂后置诊断（LSP 装配成功时给）。 */
  afterEditDiag?: DiagnosticsProbeFn
  /** 覆盖 HOME（测试隔离用）。 */
  home?: string
  /** 每条状态一行（缺省写 stderr）。 */
  report?: (line: string) => void
  /**
   * 单条目**加载超时** ms（`G9-07`）：缺省/`0` = 关闭。产品入口从 `DALUO_PLUGIN_LOAD_TIMEOUT_MS` 取。
   * 为什么在装配面而不是写死：这是**回合启动的竞态开关**（插件卡住 ⇒ 会话起不来），
   * 压力大的环境可以收紧，调试插件时可以关掉（照旧无限等）。
   */
  pluginLoadDeadlineMs?: number
  /** 关汇报。**按请求重复装配的载体**（HTTP server 每条 /chat）应当只在第一次开。 */
  quiet?: boolean
  /**
   * **用户插件**里要停用的 id（`plugins.disabled` 设置项，页面「插件」页写）。
   *
   * 只作用于用户条目：内置 / 注册表即使名字出现在这里也**不**停（用户定稿「内置插件不允许停止」）。
   * 载体从设置文件读到就传；不传 = 一个都不停，行为与改动前逐字相同。
   */
  disabledPlugins?: readonly string[]
}

export interface DecisionAssembly {
  /** 决策点宿主：交给 `runner.run({ decision })`。 */
  ctx: Context
  /** 页面侧插件行注册表（`GET/POST /plugin-ui` 读它；见 `spec/plugin-ui.md`）。 */
  ui: PluginUiRegistry
  /**
   * 页面侧贡献注册表（同源脚本 / 素材挂载 / 动态 JSON；见 `spec/plugin-page.md`）。
   * 载体在内建页面 `/`、`/plugin-assets/...`、`/plugin-data/...` 三处消费它。
   */
  page: PluginPageRegistry
  /**
   * **工具面（内置 + 插件，已合并）**——载体直接用它，**不必也不许**自己再拼一遍
   * （R24；`spec/plugin-tools.md` 决策 4'）。合并只在本函数里做一次，撞名照旧抛错。
   */
  tools: readonly Tool[]
  /**
   * **这一份装配的策略实例**（与插件那条 `tools/pre-execute` 用同一份配置建出来）。
   * 给需要「只判一次某个动作」的载体用（技能插值执行器要问「这条命令允许吗」），
   * 载**不要**再自己 `createPolicy` 第二套（那正是结构门 `wiring.test.ts` 在拦的漂移）。
   */
  policy: ToolPolicy
  /** 实际装载的条目（内置在前 + 用户在后，按序）。 */
  entries: PluginEntry[]
  /** 用户插件配置来源（人话，空数组 = 没有配置文件）。 */
  sources: string[]
  audit: PluginAuditRow[]
  dispose(): Promise<void>
}

/** 组装条目表（不建 ctx、不装载）——给需要在建 context 之前就知道"会装什么"的调用方。 */
export async function resolveDecisionEntries(
  input: Pick<DecisionAssemblyInput, 'cwd' | 'env' | 'policy' | 'guardianLlm' | 'guardianConfirm' | 'guardianEnabled' | 'doomLoopConfirm' | 'afterEditDiag' | 'home' | 'disabledPlugins'>,
): Promise<{ entries: PluginEntry[]; baseUrl: string; sources: string[] }> {
  const builtin = decisionEntries({
    cwd: input.cwd,
    ...(input.policy ? { policy: input.policy } : {}),
    ...(input.guardianLlm ? { guardianLlm: input.guardianLlm } : {}),
    ...(input.guardianConfirm ? { guardianConfirm: input.guardianConfirm } : {}),
    ...(input.guardianEnabled ? { guardianEnabled: input.guardianEnabled } : {}),
    ...(input.doomLoopConfirm ? { doomLoopConfirm: input.doomLoopConfirm } : {}),
    ...(input.afterEditDiag ? { afterEditDiag: input.afterEditDiag } : {}),
  })
  const config: ResolvePluginConfigInput = { cwd: input.cwd, env: input.env, ...(input.home ? { home: input.home } : {}) }
  const user = await resolvePluginConfig(config)
  // 顺序：**三个注册表** → 用户插件 → 内置。两段理由都在文件头：
  // ①注册表必须最早（inject 缺席 = 插件静默不做事）；②用户插件必须在 policy 之前（waterfall 短路）。
  const uiRow: PluginEntry = {
    id: 'plugin-ui', plugin: pluginUiProvider(), kind: 'registry',
    title: '设置行注册表', description: '插件向设置页贡献可渲染的一行（label + 值 + 宿主侧读写，/plugin-ui）',
  }
  const toolsRow: PluginEntry = {
    id: 'plugin-tools', plugin: pluginToolsProvider(), kind: 'registry',
    title: '插件工具注册表', description: '插件贡献模型可调用的工具；与内置工具撞名即抛错（不允许静默覆盖）',
  }
  const pageRow: PluginEntry = {
    id: 'plugin-page', plugin: pluginPageProvider(), kind: 'registry',
    title: '页面贡献注册表', description: '同源脚本 / 素材挂载 / 动态 JSON 三条路由（/plugin-assets、/plugin-data）',
  }
  // 用户插件：**默认 kind=user**；被页面停用的（`disabledPlugins`）标 disabled，loader 会跳过装载
  //（内置 / 注册表一律不受影响——「内置插件不允许停止」是用户 2026-11-04 的定稿）。
  const 停用 = new Set(input.disabledPlugins ?? [])
  const 用户条目 = user.entries.map((entry) => ({
    ...entry,
    kind: entry.kind ?? ('user' as const),
    ...(停用.has(entry.id) ? { disabled: true } : {}),
  }))
  return { entries: [uiRow, toolsRow, pageRow, ...用户条目, ...builtin], baseUrl: user.baseUrl, sources: user.sources }
}

/** 装好一个可直接交给 runner 的决策点 context（装配失败即抛，消息列出所有坏行）。 */
export async function assembleDecisionContext(input: DecisionAssemblyInput): Promise<DecisionAssembly> {
  const { entries, baseUrl, sources } = await resolveDecisionEntries(input)
  const ctx = new Context()
  const options = {
    baseUrl,
    ...(input.quiet === true ? { quiet: true } : {}),
    ...(input.report ? { report: input.report } : {}),
    ...(input.pluginLoadDeadlineMs !== undefined ? { deadlineMs: input.pluginLoadDeadlineMs } : {}),
  }
  // 外部 hook 先 provide：`dispatchPreExecute` 用它，与插件装载无关（没配就不 provide，行为零变化）
  if (input.externalHooks !== undefined && input.externalHooks.length > 0) {
    ctx.provide(EXTERNAL_HOOKS_SERVICE, input.externalHooks)
  }
  /**
   * 权限档 / 沙箱事实（2026-11-25）：**装配层的同一份配置**算一份，`request-step` 每轮读它拼
   * `[context:policy]` 块——模型因此知道自己在哪个档、bash 有没有被沙箱包住，而不是靠撞墙倒推。
   * 用的是 `getProfile` 闭包（会话内切档立刻反映），不是装配期快照。
   */
  {
    const cfg = { enableBashSandbox: true, ...input.policy } as {
      profile?: import('../agent/policy.ts').PolicyProfile
      getProfile?: () => import('../agent/policy.ts').PolicyProfile
      enableBashSandbox?: boolean
      autoApproveAsks?: boolean
      autoApproveEdits?: boolean
      autoDenyAsks?: boolean
    }
    ctx.provide(POLICY_FACTS_SERVICE, () => computePolicyFacts(cfg))
  }
  const audit = await loadPlugins(ctx, entries, options)
  // 注册表由 `plugin-ui` / `plugin-tools` / `plugin-page` 三条 entry 在装载时提供
  //（装完必在；不在就是装配坏了，让它炸而不是给个空表）
  const ui = ctx.pluginUi
  const page = ctx.pluginPage
  // **合并只有这一处**（R24；决策 4'）：内置 + 插件，撞名抛错。载体直接拿 `tools` 用。
  const tools: readonly Tool[] = mergeTools(input.builtinTools, ctx.pluginTools.list())
  // 与插件那条 `tools/pre-execute` 同一份配置（`enableBashSandbox` 缺省 true，见 builtins）：
  // 两个实例都是纯函数、读同一份 readOnlyRoots/rules 引用，判定结果一致。
  const policy = createPolicy({ enableBashSandbox: true, ...input.policy, cwd: input.cwd })
  return { ctx, entries, sources, audit, ui, page, tools, policy, dispose: () => ctx.fiber.dispose() }
}
