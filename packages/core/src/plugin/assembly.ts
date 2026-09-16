/**
 * 决策点装配的**唯一入口**（`spec/plugin-system.md` 决策 6）：三个载体（CLI / HTTP server / MCP）
 * 都用它，于是「本进程的决策点面是什么」只有一个答案。
 *
 * 装配内容 = **用户插件**（`daluo.plugins.ts` / `DALUO_PLUGINS`，见 `config.ts`）**在前**，
 * **内置条目**（policy / guardian / after-edit-diag，见 `builtins.ts`）在后，然后一次性装载并审计。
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
import type { DiagnosticsProbeFn } from '../lsp/diagnostics.ts'
import type { LlmClient } from '../llm/client.ts'
import type { PolicyConfig } from '../agent/policy.ts'
import { resolvePluginConfig, type ResolvePluginConfigInput } from './config.ts'
import { decisionEntries } from './builtins.ts'
import { loadPlugins, type PluginAuditRow, type PluginEntry } from './loader.ts'

export interface DecisionAssemblyInput {
  cwd: string
  env: Record<string, string | undefined>
  /** 传给 policy 插件的配置（cwd 由本函数补；`enableBashSandbox` 缺省 true，见 builtins）。 */
  policy?: Omit<PolicyConfig, 'cwd'>
  /** 给了就挂 guardian（CLI/server 有 LLM 时给；MCP 不给）。 */
  guardianLlm?: LlmClient
  /** 给了就挂后置诊断（LSP 装配成功时给）。 */
  afterEditDiag?: DiagnosticsProbeFn
  /** 覆盖 HOME（测试隔离用）。 */
  home?: string
  /** 每条状态一行（缺省写 stderr）。 */
  report?: (line: string) => void
  /** 关汇报。**按请求重复装配的载体**（HTTP server 每条 /chat）应当只在第一次开。 */
  quiet?: boolean
}

export interface DecisionAssembly {
  /** 决策点宿主：交给 `runner.run({ decision })`。 */
  ctx: Context
  /** 实际装载的条目（内置在前 + 用户在后，按序）。 */
  entries: PluginEntry[]
  /** 用户插件配置来源（人话，空数组 = 没有配置文件）。 */
  sources: string[]
  audit: PluginAuditRow[]
  dispose(): Promise<void>
}

/** 组装条目表（不建 ctx、不装载）——给需要在建 context 之前就知道"会装什么"的调用方。 */
export async function resolveDecisionEntries(
  input: Pick<DecisionAssemblyInput, 'cwd' | 'env' | 'policy' | 'guardianLlm' | 'afterEditDiag' | 'home'>,
): Promise<{ entries: PluginEntry[]; baseUrl: string; sources: string[] }> {
  const builtin = decisionEntries({
    cwd: input.cwd,
    ...(input.policy ? { policy: input.policy } : {}),
    ...(input.guardianLlm ? { guardianLlm: input.guardianLlm } : {}),
    ...(input.afterEditDiag ? { afterEditDiag: input.afterEditDiag } : {}),
  })
  const config: ResolvePluginConfigInput = { cwd: input.cwd, env: input.env, ...(input.home ? { home: input.home } : {}) }
  const user = await resolvePluginConfig(config)
  // 用户插件在前、内置在后：见文件头（waterfall 短路 ⇒ policy 之后的一切都收不到事件）
  return { entries: [...user.entries, ...builtin], baseUrl: user.baseUrl, sources: user.sources }
}

/** 装好一个可直接交给 runner 的决策点 context（装配失败即抛，消息列出所有坏行）。 */
export async function assembleDecisionContext(input: DecisionAssemblyInput): Promise<DecisionAssembly> {
  const { entries, baseUrl, sources } = await resolveDecisionEntries(input)
  const ctx = new Context()
  const options = {
    baseUrl,
    ...(input.quiet === true ? { quiet: true } : {}),
    ...(input.report ? { report: input.report } : {}),
  }
  const audit = await loadPlugins(ctx, entries, options)
  return { ctx, entries, sources, audit, dispose: () => ctx.fiber.dispose() }
}
