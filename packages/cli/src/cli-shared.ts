/** CLI 共享 helper（run/chat 共用）：极简 .env 读取 + session 目录构造 + 默认安全装配。 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'

import {
  createPolicy, createLspAssembly, parseLspServersEnv,
  daluoTools,
  LlmClient, loadLlmConfig, SkillRegistry, FileSystemSkillProvider,
  // 项目布局约定 + MCP 装配已移入 core：这里 import 供本文件内部使用，并在下方转出
  daluoDirOf, sessionsDirOf, sessionIndexFileOf, resolveSessionIndex, makeNewSessionLogFile,
  projectMemoryFile, globalMemoryFile, restoreMemoryStores, toolResultsDirOf, mcpAssemblyFromEnv,
  assembleTools, sessionBudgetFromEnv, sessionCompactBudget, verifyBudgetFromEnv, parsePlanModeEnv,
} from '@daluo/core'
// 内部实现面（管道件）——不是 SDK 契约，故走 `@daluo/core/internal`（spec/sdk-surface.md）
import {
  applyPostExecuteDiag, createGuardianListener, createEscalationTool,
  rememberTool, recallTool, createSessionSearchTool, ProfileEscalation,
  type DiagnosticsProbeFn,
} from '@daluo/core/internal'
import { resolveLlmEnv } from './user-config.ts'
import { Context } from '@daluo/cordis'
import type {
  Tool, McpEnvServer, McpServerHandle, MemoryStores, PolicyProfile, ToolAssembly, RunBudget,
} from '@daluo/core'

/** 从 .env 读配置（极简 dotenv——core 不依赖 dotenv 包）。 */
export function loadDotEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(file)) return out
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/)
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2]
  }
  return out
}

/**
 * 项目布局约定（`.daluo/` 路径、记忆/索引装配）**已移入 core**（单一来源）——这里转出以兼容
 * 既有调用方。为什么搬：HTTP/MCP 入口要按同一约定读写，否则「HTTP 与 CLI 共享同一份项目记忆」
 * 这类承诺会悄悄失效（真实漂移：server 曾漏 restore `global`、且不认 `DALUO_SEARCH_INDEX`）。
 */
export {
  daluoDirOf, sessionsDirOf, sessionIndexFileOf, resolveSessionIndex, makeNewSessionLogFile,
  projectMemoryFile, globalMemoryFile, restoreMemoryStores, toolResultsDirOf,
}

/**
 * 默认安全装配（spec/policy.md + sandbox.md）：把权限策略挂上 tools/pre-execute 决策点——
 * cwd 白名单 + bash 禁命令（DEFAULT_FORBIDDEN）+ bash OS 沙箱注入（darwin sandbox-exec）。
 * 让真实 CLI/server 会话默认受保护（agent 的 bash 不是裸执行）。run/chat/server 建 decision 后调用。
 * opts.getProfile：escalation 可变 profile（低档起步，运行时升级）。
 */
export function applyDefaultPolicy(decision: Context, cwd: string, opts?: { profile?: PolicyProfile; getProfile?: () => PolicyProfile }): void {
  decision.on('tools/pre-execute', createPolicy({
    cwd,
    enableBashSandbox: true,
    ...(opts?.profile ? { profile: opts.profile } : {}),
    ...(opts?.getProfile ? { getProfile: opts.getProfile } : {}),
  }))
}

/** 解析 DALUO_PROFILE env（缺省 danger-full；低档 = escalation 起步档）。 */
export function parseProfileEnv(env: Record<string, string | undefined>): PolicyProfile {
  const p = env.DALUO_PROFILE
  return p === 'read-only' || p === 'workspace' || p === 'danger-full' ? p : 'danger-full'
}

/**
 * escalation 装配：DALUO_PROFILE 为低档（read-only/workspace）时，创建会话级 ProfileEscalation，
 * 返回 { profile, escalation }（getProfile 喂 policy + escalation 工具）。缺省 danger-full 返回 undefined（无需升级）。
 */
export function setupEscalation(profile: PolicyProfile): { escalation: ProfileEscalation } | undefined {
  if (profile === 'danger-full') return undefined
  return { escalation: new ProfileEscalation(profile) }
}

/**
 * 终端确认通道（spec/agent-complete.md G4）：有 tty 才可用，无 tty 返回 undefined——
 * 保持 fail-safe（无通道 → policy ask 拒绝、escalate 不暴露给模型）。
 * 问答语义同 chat：y/yes 放行，空/n/no 拒，无法识别则重问；EOF/中断 → 拒（不炸）。
 * readline 惰性创建：只在真要确认时占用 stdin（run 单发场景不需要常驻）。
 */
export function createConfirmChannel(opts: {
  isTTY: boolean
  /** 注入问答（测试）；缺省用真 readline。 */
  question?: (prompt: string) => Promise<string>
}): ((question: string) => Promise<boolean>) | undefined {
  if (!opts.isTTY) return undefined
  return async (question: string): Promise<boolean> => {
    let ask = opts.question
    let close: (() => void) | undefined
    if (!ask) {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      ask = (p: string) => rl.question(p)
      close = () => rl.close()
    }
    try {
      for (;;) {
        const line = await ask(`${question} [y/N] `)
        const t = line.trim().toLowerCase()
        if (t === 'y' || t === 'yes') return true
        if (t === '' || t === 'n' || t === 'no') return false
      }
    } catch {
      return false // EOF/中断 → 拒（fail-safe 偏拒）
    } finally {
      close?.()
    }
  }
}

export interface SessionSetup {
  llm: LlmClient
  decision: Context
  profile: PolicyProfile
  /** 低档起步的运行时升级器（danger-full 时 undefined——无需升级）。 */
  escalation?: ProfileEscalation
  /** policy 消费的可变 profile 读取器（escalation 提升后反映新档）。 */
  getProfile: () => PolicyProfile
  memory: MemoryStores
  assembly: ToolAssembly
  logFile: string
  sessionId: string
  /** 确认通道（无 tty 时 undefined）。调用方传给 runner 的 askUser。 */
  confirm?: (question: string) => Promise<boolean>
  /** 技能注册表（spec/skill.md）：调用方传给 runner，由 runner 列候选 + 装配 skill 工具。 */
  skills: SkillRegistry
  /**
   * 运行预算（spec/budget.md「产品入口缺省」）：产品主会话缺省 `maxTurns: 200`
   * （`DALUO_SESSION_MAX_TURNS` 可覆盖）。**每个 runner.run 都要带上它**——
   * 不带的打转会话只能撞 Scheduler 步数护栏（抛异常，用户看不到原因）。
   */
  budget: RunBudget
  /**
   * 验证者预算（spec/a2-plan-goal.md A2b-6）：缺省 60 轮 / 10 分钟，
   * `DALUO_VERIFY_MAX_TURNS` / `DALUO_VERIFY_MAX_MINUTES` 可放宽。
   * **验证者是阻塞式调用**（父级全程等），所以它的上限直接等于用户要等的墙钟——不当成可选项。
   */
  verifyBudget: RunBudget
  /**
   * 长会话压缩预算（spec/compaction.md 演进节）：**窗口取客户声明的 provider 值**（`DALUO_LLM_CONTEXT_WINDOW_TOKENS`），未声明则按保守兜底 128k；保留条数缺省 40、`DALUO_SESSION_KEEP_MESSAGES` 可覆盖。
   * **五个产品入口共用这一份**——先前 chat/server 各写一份字面量，run/tui/mcp 三处一个都没有。
   */
  compact: { contextWindowTokens: number; keepMessages: number }
  /**
   * 计划模式档（spec/plan-mode.md 演进节「auto 档」）：由 env `DALUO_PLAN_MODE` 定，
   * 缺省 `auto`（改动意图 + 大工作区 → 启动即进计划模式）。`--plan` / `--no-plan` 可按次覆盖。
   */
  planMode: import('@daluo/core').PlanModeChoice
}

/**
 * 会话装配（run/tui 共用，spec/agent-complete.md G4）：policy + guardian + escalation + 工具一处收口。
 *
 * 此前三入口（chat/run/tui）各自内联装配而漂移——`escalate` 工具只在 chat 注册，
 * run/tui 在低档 profile 下 ask 类动作**永远无法升级、直接拒**。收口后不可能再漏。
 *
 * escalate 注册条件：低档 profile **且有确认通道**——无通道等于无人可审批，暴露给模型只会空转
 * （对齐 ask_user_question 的「无通道=模型不可见」先例）。
 */
export async function setupSession(input: {
  cwd: string
  /** 额外环境（覆盖 .env 与 process.env；测试注入用）。 */
  env?: Record<string, string | undefined>
  sessionId: string
  confirm?: (question: string) => Promise<boolean>
  /** 用户配置目录（测试注入；缺省按 XDG 规则推）。 */
  configHome?: string
}): Promise<SessionSetup> {
  const cwd = input.cwd
  // 凭证优先级链（spec：首次体验批次2）：process.env > 用户配置 > 项目 .env。
  // 用户配置让「配一次，到处能用」；env 最高保证 CI/临时覆盖不被顶掉。
  // input.env 作为最高优先的显式覆盖（测试注入 / 调用方强制值）。
  const llmEnv = await resolveLlmEnv({
    cwd,
    processEnv: { ...process.env, ...input.env },
    ...(input.configHome ? { configHome: input.configHome } : {}),
  })
  // **运行时环境 ≠ LLM 环境**（2026-09-13 真跑发现）：此前 env 只取 resolveLlmEnv 的产物
  // （它只返回 5 个 LLM 键），于是 `DALUO_PROFILE` 等**非 LLM 配置被静默丢弃**——
  // `DALUO_PROFILE=workspace daluo run …` 实际仍跑在缺省的 danger-full 上（安全档位形同虚设），
  // 项目 `.env` 里的非 LLM 配置同样失效（而 trust.ts 明写「项目 .env 可设 DALUO_PROFILE 等配置」）。
  // 优先级：项目 .env < process.env < 凭证链结果 < 调用方显式注入。
  const env: Record<string, string | undefined> = {
    ...loadDotEnv(join(cwd, '.env')),
    ...process.env,
    ...llmEnv,
    ...input.env,
  }
  const config = loadLlmConfig(env)
  const llm = new LlmClient(config)
  const decision = new Context()
  const profile = parseProfileEnv(env)
  const esc = setupEscalation(profile)
  const getProfile = (): PolicyProfile => esc?.escalation.profile ?? profile
  applyDefaultPolicy(decision, cwd, { profile, getProfile })
  applyGuardian(decision, llm)

  const memory = await restoreMemoryStores(cwd)
  const assembly = await assembleTools({ cwd, env, memory })
  if (assembly.probe) applyPostExecuteDiag(decision, assembly.probe)
  // escalate 工具（G4）：低档 + 有通道才暴露（无通道时模型看不到，免空转）
  if (esc && input.confirm) {
    assembly.tools.push(createEscalationTool(esc.escalation, input.confirm))
  }
  const ts = Date.now()
  // 技能注册表（spec/skill.md）：文件系统 provider（.daluo/skills 自有优先 + 兼容 .claude/skills）。
  // 分层：将来加 MCP/打包来源只需 registerProvider，工具与 runner 均不必改。
  const skills = new SkillRegistry()
  skills.registerProvider(new FileSystemSkillProvider({ cwd }))
  return {
    llm,
    decision,
    profile,
    ...(esc ? { escalation: esc.escalation } : {}),
    getProfile,
    memory,
    assembly,
    logFile: makeNewSessionLogFile(cwd, ts),
    sessionId: input.sessionId,
    ...(input.confirm ? { confirm: input.confirm } : {}),
    skills,
    // 运行预算（spec/budget.md「产品入口缺省」）：三个 CLI 入口（run/chat/tui）同源取它，
    // 不再各写一份「漏了就崩」的默认值。
    budget: sessionBudgetFromEnv(env),
    // 验证者预算（spec/a2-plan-goal.md A2b-6）：同源取，env 可放宽
    verifyBudget: verifyBudgetFromEnv(env),
    // 长会话压缩预算（spec/compaction.md 演进节）：三个 CLI 入口（run/chat/tui）同源取它；
    // 窗口取客户声明的 `DALUO_LLM_CONTEXT_WINDOW_TOKENS`（经 loadLlmConfig 解析，未声明保守兜底 128k），
    // 保留条数 `DALUO_SESSION_KEEP_MESSAGES` 可覆盖（换任务时调）
    compact: sessionCompactBudget(config.contextWindowTokens, env),
    planMode: parsePlanModeEnv(env),
  }
}

/**
 * Guardian LLM 审查装配（spec/guardian，对齐 codex guardian）：高风险工具（edit/write/multiedit/bash）
 * 执行前经只读 LLM 审查，三态 approve/deny/review + 断路器 fail-closed。挂在 tools/execute（async around）。
 */
export function applyGuardian(decision: Context, llm: LlmClient): void {
  decision.on('tools/execute', createGuardianListener(llm))
}

// 后置诊断装配（spec/c3-lsp.md 演进）：从 core re-export——cli 层无需自己实现 post-execute diag 逻辑。
export { applyPostExecuteDiag }

/**
 * 工具装配**已移入 core**（`@daluo/core` 的 `assembleTools`）——CLI / HTTP server / MCP server
 * 三处共用同一份装配，装配面同源（此前各写一份，server 那份缺 LSP/MCP/global 记忆/索引开关）。
 */
export { assembleTools }
export type { ToolAssembly } from '@daluo/core'




/**
 * MCP 多 server 装配**已移入 core**（单一来源——CLI 与 HTTP/MCP 入口共用同一份 env 约定）。
 */
export { mcpAssemblyFromEnv }
export type { McpAssemblyHandle } from '@daluo/core'
