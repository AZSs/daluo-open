/**
 * 内置插件条目（`spec/plugin-system.md` 决策 6）：把**三入口各写一份**的决策点装配收成一份。
 *
 * 为什么值得单独成文件：装配漂移在本仓**真实发生过**——`assemblies.ts`（工具面）的头注记着
 * server 的手写版缺 LSP/MCP 工具、不认 `DALUO_SEARCH_INDEX`、记忆漏 restore `global`。
 * 决策点面当时没有等价物，于是同一件事写了三遍：
 *
 * | 入口 | 证据（收编前） |
 * |---|---|
 * | CLI/chat | `packages/cli/src/cli-shared.ts:55,203,243` |
 * | HTTP server | `packages/server/src/server.ts:532,540,541,576` |
 * | MCP | `packages/cli/src/mcp.ts:48` |
 *
 * 收编方式不是"再抽一个函数"，而是**让它们成为普通插件**——于是它们和用户插件走**同一条装载路径**、
 * 同一份审计（谁没装起来看得见）、同一套 config 传参（`entry.config` 就是 `createPolicy` 的入参，
 * 所以 server 多给 `ask`、CLI 多给 `getProfile` 这种事变成**配置差异**而不是**代码分叉**）。
 */
import type { Context } from '@daluo/cordis'
import { createDoomLoopListener } from '../agent/doom-loop.ts'
import { createGuardianListener } from '../agent/guardian.ts'
import { createPolicy, type PolicyConfig } from '../agent/policy.ts'
import { applyPostExecuteDiag } from '../lsp/diagnostics.ts'
import type { DiagnosticsProbeFn } from '../lsp/diagnostics.ts'
import type { LlmClient } from '../llm/client.ts'
import type { PluginEntry } from './loader.ts'

/** 策略插件：`config` 即 `PolicyConfig`（挂在 `tools/pre-execute`）。 */
export function policyEntry(config: PolicyConfig): PluginEntry {
  return {
    id: 'policy',
    kind: 'builtin',
    title: '策略门',
    description: '路径门 / 权限档 / ask（挂在 tools/pre-execute，放行必须 next()）',
    plugin: {
      name: 'policy',
      apply(ctx: Context, cfg: unknown) {
        ctx.on('tools/pre-execute', createPolicy(cfg as PolicyConfig))
      },
    },
    config,
  }
}

/**
 * Guardian 兜底审批插件（挂在 `tools/execute`），只在给了 llm 时才有意义。
 *
 * `confirm` 是 `review` 那一态的**人工确认通道**（`spec/permission-response.md` 演进的补口）：
 * 不给就保持「review → error」的老行为（`run`/headless 那条路），给了就当场问人。
 */
export function guardianEntry(
  llm: LlmClient,
  confirm?: (question: string) => Promise<boolean>,
  /** 本会话是否还在审查（刀62：危险模式可以在运行中开关，见 `createGuardianListener` 的 `enabled`）。 */
  enabled?: () => boolean,
): PluginEntry {
  return {
    id: 'guardian',
    kind: 'builtin',
    title: 'Guardian 审查',
    description: '执行前一次 LLM 审查；review 时可问人（挂在 tools/execute）',
    plugin: {
      name: 'guardian',
      apply(ctx: Context, cfg: unknown) {
        ctx.on('tools/execute', createGuardianListener(cfg as LlmClient, {
          ...(confirm === undefined ? {} : { confirm }),
          ...(enabled === undefined ? {} : { enabled }),
        }))
      },
    },
    config: llm,
  }
}

/**
 * 重复调用检测插件（挂在 `tools/execute`，刀63）：同一个工具同一份入参连续第 3 次执行前问人一句。
 *
 * 和 guardian 的差别：它**不需要 LLM**（机械判等），也**不看风险等级**——重复的只读调用同样该拦，
 * 因为死循环的代价是账单与时间，不是文件被改。缺 `confirm`（headless）时 fail-closed 回 error。
 */
export function doomLoopEntry(confirm?: (question: string) => Promise<boolean>): PluginEntry {
  return {
    id: 'doom-loop',
    kind: 'builtin',
    title: '重复调用检测',
    description: '同工具同入参连续第 3 次执行前问人（挂在 tools/execute）',
    plugin: {
      name: 'doom-loop',
      apply(ctx: Context) {
        ctx.on('tools/execute', createDoomLoopListener(confirm === undefined ? {} : { confirm }))
      },
    },
  }
}

/** 后置诊断插件（挂在 `tools/post-execute`），只在 probe 可用（LSP 装配成功）时挂。 */export function afterEditDiagEntry(probe: DiagnosticsProbeFn): PluginEntry {
  return {
    id: 'after-edit-diag',
    kind: 'builtin',
    title: '后置诊断',
    description: '写 / 改文件后跑 LSP 诊断，把问题贴回工具结果（挂在 tools/post-execute）',
    plugin: {
      name: 'after-edit-diag',
      apply(ctx: Context, cfg: unknown) {
        applyPostExecuteDiag(ctx, cfg as DiagnosticsProbeFn)
      },
    },
    config: probe,
  }
}

export interface DecisionEntriesInput {
  cwd: string
  /** 传给自己 `createPolicy`（`enableBashSandbox` 缺省 true——真实会话默认带 OS 沙箱）。 */
  policy?: Omit<PolicyConfig, 'cwd'>
  /** 给了就挂 guardian（缺省不挂：没有 LLM 就没有兜底审批，硬挂等于空转）。 */
  guardianLlm?: LlmClient
  /**
   * Guardian `review` 的人工确认通道（缺省不给 = 保持「review → error」）。
   * 与 `guardianLlm` 分开两个字段：**审查要 LLM、确认要人**，只有 TUI/chat 这类交互入口两者都有。
   */
  guardianConfirm?: (question: string) => Promise<boolean>
  /** 本会话是否还在审查（刀62，缺省一直审查）：危险模式在 TUI 里开关时由壳给这个回调。 */
  guardianEnabled?: () => boolean
  /**
   * 重复调用检测的人工确认通道（刀63）：不给 = 无通道入口，第 3 次相同调用直接回 error。
   * 与 guardian 的两个字段一样是**壳给的**，不是这里猜的。
   */
  doomLoopConfirm?: (question: string) => Promise<boolean>
  /** 给了就挂后置诊断（缺省不挂：LSP 未装配时没有 probe）。 */
  afterEditDiag?: DiagnosticsProbeFn
}

/**
 * 内置条目的相对顺序：policy → doom-loop → guardian → after-edit-diag（同事件内才有意义，见下）。
 *
 * **注意它排在哪不等于它先跑**（2026-09-16 真跑+实验纠正）：cordis 的 waterfall 是**短路**语义——
 * listener 不调 `next()` 而直接 `return`，链就停在那里（`packages/cordis/src/events.ts:238-246`）。
 * `createPolicy` 正是直接 return 的，所以**任何注册在它之后的 `tools/pre-execute` 监听器都收不到事件**。
 * 因此装配顺序必须把**用户插件放在 policy 之前**（见 `assembly.ts` 的头注记），
 * 这里只保证内置几条之间、以及同事件内的相对次序（doom-loop 与 guardian 都挂 `tools/execute`，
 * 先注册的是**外层**：`events.ts:239-247` 的 `cbs.shift()` 从队首开始，所以 doom-loop 先跑；
 * diag 挂 `tools/post-execute`，与它们不同事件，位置无关）。
 */
export function decisionEntries(input: DecisionEntriesInput): PluginEntry[] {
  const entries: PluginEntry[] = [policyEntry({ enableBashSandbox: true, ...input.policy, cwd: input.cwd })]
  /**
   * doom-loop **排在 guardian 前面**（同事件，先注册 = 外层先跑）：循环与风险无关，重复的只读调用
   * 走不到 guardian，排里层就永远拦不住它；反过来 guardian 先问的话，用户会先挨一次 LLM 审查再被问
   * "你在重复"。顺序是行为，不是口味。
   */
  entries.push(doomLoopEntry(input.doomLoopConfirm))
  if (input.guardianLlm !== undefined) {
    entries.push(guardianEntry(input.guardianLlm, input.guardianConfirm, input.guardianEnabled))
  }
  if (input.afterEditDiag !== undefined) entries.push(afterEditDiagEntry(input.afterEditDiag))
  return entries
}
