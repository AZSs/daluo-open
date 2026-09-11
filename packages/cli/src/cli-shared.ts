/** CLI 共享 helper（run/chat 共用）：极简 .env 读取 + session 目录构造 + 默认安全装配。 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'

import {
  createPolicy, createLspAssembly, parseLspServersEnv, applyPostExecuteDiag,
  parseMcpServersEnv, connectMcpServer, createGuardianListener, ProfileEscalation, createEscalationTool,
  daluoTools, rememberTool, recallTool, createSessionSearchTool, MemoryLog, SessionIndex,
  LlmClient, loadLlmConfig, SkillRegistry, FileSystemSkillProvider,
} from '@daluo/core'
import { resolveLlmEnv } from './user-config.ts'
import { Context } from '@daluo/cordis'
import type {
  DiagnosticsProbeFn, Tool, McpEnvServer, McpServerHandle, MemoryStores, PolicyProfile,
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

/** daluo 工作目录（cwd/.daluo——session 日志 + 项目记忆），确保存在。 */
export function daluoDirOf(cwd: string): string {
  const dir = join(cwd, '.daluo')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 会话日志目录（.daluo/sessions）。 */
export function sessionsDirOf(cwd: string): string {
  return join(cwd, '.daluo', 'sessions')
}

/** 派生索引目录/文件（.daluo/index/session.sqlite）。与 sessions/ 分离——独立故障边界（spec/derived-index.md C4）。 */
export function sessionIndexFileOf(cwd: string): string {
  return join(daluoDirOf(cwd), 'index', 'session.sqlite')
}

/**
 * 会话检索索引装配（spec/derived-index.md 第一实例）：`DALUO_SEARCH_INDEX=off` 关闭，缺省开启。
 *
 * fail-soft（对齐 parseLspServersEnv 档位，非 loadLlmConfig 的 fail-loud）：索引是可选能力，
 * 配错/不可用不该炸会话——识别的关闭值返回 undefined（不建索引），其余值一律视为开启。
 * 非法值如用户确实配了 → warn（照抄 DALUO_LSP_SERVERS 的「配了但无效才提示」形状）。
 */
export function resolveSessionIndex(
  cwd: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): SessionIndex | undefined {
  const raw = env.DALUO_SEARCH_INDEX?.trim().toLowerCase()
  if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'disabled') return undefined
  if (raw !== undefined && raw !== '' && raw !== 'on' && raw !== '1' && raw !== 'true') {
    console.warn(`DALUO_SEARCH_INDEX="${raw}" 无法识别，按开启处理（可用 off 关闭）`)
  }
  return new SessionIndex(sessionIndexFileOf(cwd))
}

/** 生成新 session 的 logFile 路径（cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
export function makeNewSessionLogFile(cwd: string, ts: number): string {
  const sessionsDir = sessionsDirOf(cwd)
  mkdirSync(sessionsDir, { recursive: true })
  return join(sessionsDir, `s-${ts}.jsonl`)
}

/** 项目记忆文件路径（cwd/.daluo/memory.jsonl——跨会话共享的项目知识真相日志）。 */
export function projectMemoryFile(cwd: string): string {
  return join(daluoDirOf(cwd), 'memory.jsonl')
}

/** 全局记忆文件路径（~/.config/daluo/memory.jsonl——跨项目共享的全局知识，对齐 sirius global scope）。 */
export function globalMemoryFile(): string {
  const dir = join(homedir(), '.config', 'daluo')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'memory.jsonl')
}

/** 恢复记忆存储（projects + global 两个 memory log，对齐 sirius scope）。 */
export async function restoreMemoryStores(cwd: string): Promise<MemoryStores> {
  return {
    projects: await MemoryLog.restore(projectMemoryFile(cwd)),
    global: await MemoryLog.restore(globalMemoryFile()),
  }
}

/**
 * 工具结果溢出产物根（spec/result-budget.md）：cwd/.daluo/tool-results。
 * 须在 policy cwd 内（read_file 放行 → agent 可续读超限结果的完整内容）；确保目录存在。
 */
export function toolResultsDirOf(cwd: string): string {
  const dir = join(cwd, '.daluo', 'tool-results')
  mkdirSync(dir, { recursive: true })
  return dir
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
  const env: Record<string, string | undefined> = { ...llmEnv, ...input.env }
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
 * 工具装配（spec/c3-lsp.md 演进）：daluoTools + LSP 工具（DALUO_LSP_SERVERS）+ MCP 工具（DALUO_MCP_SERVERS）+ 记忆工具 + 会话检索索引，
 * 一处收口——run/chat/tui 共用，避免四处重复拼装。LSP 的 `lsp` 工具与后置诊断 probe 共享单 manager（同 config 不双 spawn）。
 * 未配 env → 对应能力不挂（零回归）。生命周期归调用方（run 单发 finally close、chat/tui 会话级 close）。
 */
export interface ToolAssembly {
  tools: Tool[]
  /** write/edit 后置诊断 probe（未配 LSP → undefined）。 */
  probe?: DiagnosticsProbeFn
  /** 关全部外部资源（LSP server + MCP server + 检索索引；幂等）。 */
  close(): Promise<void>
}

export async function assembleTools(input: {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  memory: MemoryStores
}): Promise<ToolAssembly> {
  const { env, memory } = input
  // LSP（spec/c3-lsp.md 演进）：工具 + 后置诊断 probe 共用一个 manager
  const lspConfigs = parseLspServersEnv(env)
  if (!lspConfigs && env.DALUO_LSP_SERVERS) console.warn('DALUO_LSP_SERVERS 无效，LSP 工具与后置诊断关闭')
  const lsp = lspConfigs && lspConfigs.length > 0 ? createLspAssembly(lspConfigs) : undefined
  // MCP 多 server（spec/mcp-client.md 演进）
  const mcp = await mcpAssemblyFromEnv(env)
  // 会话检索索引（spec/derived-index.md 第一实例）：DALUO_SEARCH_INDEX=off 关闭，缺省开启
  const sessionIndex = resolveSessionIndex(input.cwd, env)
  const tools: Tool[] = [
    ...daluoTools,
    ...(lsp ? [lsp.tool] : []),
    ...(mcp?.tools ?? []),
    rememberTool(memory),
    recallTool(memory),
    // 跨会话检索（只读派生，目录注入；有索引走索引，不可用自动回落扫描）
    createSessionSearchTool(sessionsDirOf(input.cwd), sessionIndex ? { index: sessionIndex } : {}),
  ]
  return {
    tools,
    ...(lsp ? { probe: lsp.probe } : {}),
    close: async () => {
      await lsp?.close()
      mcp?.close()
      sessionIndex?.close()
    },
  }
}

export interface McpAssemblyHandle {
  /** 全部成功 server 的工具（mcp__<server>__<tool>）。 */
  tools: Tool[]
  /** 关所有连接（幂等）。 */
  close(): void
}

/**
 * MCP 多 server 装配（spec/mcp-client.md 演进）：从 DALUO_MCP_SERVERS env（JSON: [{name,transport?,command?|url?,headers?,timeoutMs?}]）
 * 并发 connect 各 server（stdio + http 混合），成功工具的扁平合并。坏 item/连接失败 → warn + 跳过该 server，
 * **不杀全**（多 server 语义）；零成功/未配置 → undefined（特性关）。生命周期归调用方（chat/tui 会话级、run 单发）。
 */
export async function mcpAssemblyFromEnv(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
): Promise<McpAssemblyHandle | undefined> {
  const parsed = parseMcpServersEnv(env)
  if (!parsed) {
    if (env.DALUO_MCP_SERVERS) console.warn('DALUO_MCP_SERVERS 无效（期望 JSON 数组 [{name,transport?,command?,url?,headers?,timeoutMs?}]），MCP 工具关闭')
    return undefined
  }
  for (const issue of parsed.issues) {
    console.warn(`DALUO_MCP_SERVERS[${issue.index}] 跳过：${issue.reason}`)
  }
  if (parsed.servers.length === 0) return undefined
  // 并发 connect（各条 try/catch 吞错 warn 跳过；按原序归并保确定性；单条超时由各自 timeoutMs 兜底）
  const results = await Promise.all(
    parsed.servers.map(async (cfg: McpEnvServer) => {
      try {
        return { cfg, handle: await connectMcpServer(cfg) }
      } catch (err) {
        console.warn(`DALUO_MCP_SERVERS server '${cfg.serverName}' 连接失败：${err instanceof Error ? err.message : String(err)}（跳过该 server）`)
        return { cfg, handle: undefined }
      }
    }),
  )
  const ok: { cfg: McpEnvServer; handle: McpServerHandle }[] = []
  for (const r of results) if (r.handle) ok.push(r as { cfg: McpEnvServer; handle: McpServerHandle })
  if (ok.length === 0) return undefined
  const tools = ok.flatMap((r) => r.handle.tools)
  const close = (): void => {
    for (const r of ok) r.handle.close()
  }
  return { tools, close }
}
