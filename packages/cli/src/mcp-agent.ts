/**
 * `run_agent` —— 把「跑一次 daluo 会话」作为 MCP 工具暴露（能力差距审计 B2 的另一半）。
 *
 * 与 `daluo mcp` 默认暴露的**只读工具**不同，这个工具会**真跑一个 agent**（能改文件、能跑命令），
 * 所以它 `readOnly: false` → 被默认的只读收窄挡在外面，只有 `daluo mcp --all-tools` 才暴露
 * （边界复用既有语义，不新增开关；外部 agent 想借 daluo 干活必须让宿主显式放开）。
 *
 * **四条命脉**（长任务缺一个都不可用）：
 * 1. **凭证惰性**：`DALUO_LLM_*` 缺了不在启动时报错（纯工具服务不需要 key），而是**调用时**给出可读错误；
 * 2. **进度通知**：工具的 call/result 经 MCP `notifications/message` 外发——否则外部客户端只能干等
 *    （同一信号源：本仓 CLI 的 `⚙/⚠` 进度行）；
 * 3. **取消**：`ctx.signal` 贯穿到 `runner.run`（客户端发 `notifications/cancelled` 即止损）；
 * 4. **会话复用**：`session_file` 指定已有会话 → 续跑（上下文保留）。**路径必须落在本项目
 *    `.daluo/sessions/` 内**——否则外部客户端能让 agent 往任意路径追加写入。
 */
import { basename, resolve } from 'node:path'

import { Context } from '@daluo/cordis'
import {
  AgentRunner, LlmClient, loadLlmConfig, makeNewSessionLogFile, sessionsDirOf, toolResultsDirOf,
  sessionBudgetFromEnv, verifyBudgetFromEnv, sessionCompactBudget, parsePlanModeEnv, smallEditLinesFromEnv } from '@daluo/core'
import type { IgnoredEventInfo, McpCallContext, Tool } from '@daluo/core'
import type { MemoryStores } from '@daluo/memory'
import { createTeamAssembly } from '@daluo/team'
// 项目规范的读取是管道件 ⇒ 走内部面（spec/sdk-surface.md）
import { globalSettingsFile, interruptedCallsReport, loadProjectDocs, projectDocsDisabled, projectDocsOptions, loadSettingsSync, loadSettingsForProject, 自动召回开着 } from '@daluo/core/internal'
import { 压缩设置读数, type 压缩设置来源 } from './compact-settings.ts'
import { pricingFromSettings } from './usage.ts'

/** 工具名（只在 CLI 与测试引用——它不是 agent 面工具，故不进 core 的 names.ts）。 */
export const RUN_AGENT = 'run_agent'

const MAX_PROMPT_CHARS = 8000

/**
 * run_agent 的压缩预算装配（spec/compaction.md「窗口改由客户声明」）：**所有入口一律经
 * `sessionCompactBudget` 接线，不得直用 `SESSION_COMPACT_BUDGET` 兜底**——窗口是客户声明的
 * provider 属性（`DALUO_LLM_CONTEXT_WINDOW_TOKENS`，经 loadLlmConfig 解析），兜底只在未声明时
 * 由 sessionCompactBudget 内部回落；保留条数 `DALUO_SESSION_KEEP_MESSAGES` 可覆盖（非法 fail loud）。
 * 单独成函数并导出：run() 内联装配对测试不可见（工具结果不回传预算），导出即接线缝——
 * 代价是 run 里 loadLlmConfig 会解析两次（纯函数，无副作用）。
 */
export function runAgentCompactBudget(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  来源?: 压缩设置来源,
): ReturnType<typeof sessionCompactBudget> {
  // **设置也要认**（`P1-29` 收官）：此前只吃 env ⇒ 用户在 `settings.json` 里设的 `compaction.*`
  // 在这个入口静默无效（`serve` 同款缺陷，见 `compact-settings.ts` 的头注）。
  return sessionCompactBudget(loadLlmConfig(env).contextWindowTokens, env, 压缩设置读数(来源).values)
}

export interface RunAgentDeps {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** 跑会话用的工具面（与 `daluo mcp` 暴露的同一份装配产物——同源）。 */
  tools: readonly Tool[]
  /** 同一条 policy 决策点（外部客户端不该绕过策略）。 */
  decision: Context
  /** 记忆 store（autoRecall 用；缺省跳过）。 */
  memory?: MemoryStores
  /**
   * 本次调用的 MCP 上下文（进度通知 + 取消信号）。
   *
   * **为什么按次构造工具、而不是把 ctx 塞进一个共享持有者**：core 的 `Tool.run(input, signal)`
   * 签名不含 MCP 上下文，不能为一个 CLI 工具去改它；而服务端请求虽串行执行，共享可变持有者
   * 仍是隐式时序耦合（多客户端/未来并发即失效）。ctx 由服务端逐请求给出 → 按次构造即可。
   */
  ctx?: McpCallContext
}

/** 会话文件白名单：只允许本项目的 `.daluo/sessions/` 之下。 */
function resolveSessionFile(cwd: string, raw: string): string | undefined {
  const dir = resolve(sessionsDirOf(cwd))
  const target = resolve(raw)
  return target === dir || target.startsWith(`${dir}\\`) || target.startsWith(`${dir}/`) ? target : undefined
}

export function createRunAgentTool(deps: RunAgentDeps): Tool {
  return {
    name: RUN_AGENT,
    // 会真跑 agent（可写文件/跑命令）→ 不是只读；默认收窄把它挡在外面，--all-tools 才放开
    readOnly: false,
    description:
      '在本项目里跑一次 daluo agent 会话（给目标，让它自己多步执行到完成），返回最终回复与会话文件。'
      + 'prompt：任务描述；session_file（可选）：已有会话文件路径（**须在本项目 .daluo/sessions/ 下**）→ 续跑保留上下文。'
      + '长任务支持 MCP 取消（notifications/cancelled）中止。需要宿主已配 DALUO_LLM_* 凭证。',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: `任务描述（≤${MAX_PROMPT_CHARS} 字符）` },
        session_file: { type: 'string', description: '已有会话文件（可选；须在本项目 .daluo/sessions/ 下）→ 续跑' },
      },
      required: ['prompt'],
    },
    async run(input, signal) {
      const abortSignal = signal ?? deps.ctx?.signal
      const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
      if (prompt === '') return { kind: 'error', message: `${RUN_AGENT}: prompt 必填` }
      if (prompt.length > MAX_PROMPT_CHARS) {
        return { kind: 'error', message: `${RUN_AGENT}: prompt 过长（${prompt.length} > ${MAX_PROMPT_CHARS}）` }
      }
      const rawSession = typeof input.session_file === 'string' ? input.session_file.trim() : ''
      let logFile: string
      if (rawSession !== '') {
        const resolved = resolveSessionFile(deps.cwd, rawSession)
        if (resolved === undefined) {
          return {
            kind: 'error',
            message: `${RUN_AGENT}: session_file 必须在本项目会话目录内（${sessionsDirOf(deps.cwd)}）——不允许指向任意路径`,
          }
        }
        logFile = resolved
      } else {
        logFile = makeNewSessionLogFile(deps.cwd, Date.now())
      }

      // 凭证**调用时**才要（纯工具服务不需要 key）
      let llm: LlmClient
      try {
        llm = new LlmClient(loadLlmConfig(deps.env))
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        return {
          kind: 'error',
          message: `${RUN_AGENT}: 缺 LLM 凭证（配置 DALUO_LLM_BASE_URL / DALUO_LLM_API_KEY / DALUO_LLM_MODEL 后重试）：${msg}`,
        }
      }

      const mcp = deps.ctx
      const result = await new AgentRunner().run({
        prompt,
        sessionId: basename(logFile, '.jsonl'),
        logFile,
        llm,
        decision: deps.decision,
        tools: deps.tools,
        budget: sessionBudgetFromEnv(deps.env), // 运行预算（spec/budget.md）：缺省 maxTurns 200（DALUO_SESSION_MAX_TURNS 可覆盖）
        // 定价表（spec/pricing.md，G7-31）：成本预算的计价依据——DALUO_SESSION_MAX_COST 设了它就必需，
        // 否则 runner 会在装配期明确报「有上限没定价」（不是成本恒 0 的静默失效）。
        ...(() => {
          try {
            const pricing = pricingFromSettings(globalSettingsFile(undefined, { create: false }))
            return pricing !== undefined ? { pricing } : {}
          } catch (error) {
            process.stderr.write(`daluo mcp: 定价表不可用（已忽略）：${error instanceof Error ? error.message : String(error)}\n`)
            return {}
          }
        })(),
        verifyBudget: verifyBudgetFromEnv(deps.env),
        smallEditLines: smallEditLinesFromEnv(deps.env), // 验证者预算（A2b-6）：缺省 60 轮/10 分（DALUO_VERIFY_MAX_* 可放宽）
        // 长会话压缩预算（spec/compaction.md）：窗口随客户声明缩放；**设置（含项目级 `compaction.*`）与 TUI/serve 同源**
        compact: runAgentCompactBudget(deps.env, { cwd: deps.cwd }),
        planMode: parsePlanModeEnv(deps.env), // 计划模式档（spec/plan-mode.md 演进节）
        ...(abortSignal ? { signal: abortSignal } : {}),
        enableSubagent: true,
        enableWorkflow: true,
        teamAssembly: createTeamAssembly(), // Agent Teams（第 7 刀：引擎在 @daluo/team）
        toolResultsDir: toolResultsDirOf(deps.cwd),
        invariants: deps.env.DALUO_INVARIANTS === '1', // 请求不变式检查（缺省关）
        // 项目规范：MCP 进来的 agent 也是在这个仓里干活，规矩同一份（读一次，进静态 system）
        ...(() => {
          const 用户文件 = globalSettingsFile(undefined, { create: false })
          const 规范选项 = projectDocsOptions({
            用户设置: loadSettingsSync(用户文件),
            合并设置: loadSettingsForProject(用户文件, deps.cwd),
          })
          const docs = loadProjectDocs({ cwd: deps.cwd, env: deps.env, ...规范选项 })
          return {
            ...(docs ? { projectDocs: docs } : {}),
            ...(规范选项.excludes.length > 0 ? { projectDocsExcludes: 规范选项.excludes } : {}),
          }
        })(),
        projectDocsDisabled: projectDocsDisabled(deps.env), // 同一份 env 算出的开关（子目录懒注入同开同关）
        ...(deps.memory && 自动召回开着(deps.env) ? { autoRecall: { store: deps.memory.projects, limit: 5, ...(deps.memory.authorization ? { authorization: deps.memory.authorization } : {}) } } : {}),
        env: { cwd: deps.cwd },
        ...(mcp
          ? {
              onToolCall: (e: { toolName: string; summary: string }) => {
                mcp.notify('notifications/message', {
                  level: 'info',
                  data: `⚙ ${e.toolName}${e.summary ? ` ${e.summary}` : ''}`,
                })
              },
              onToolResult: (e: { toolName: string; ok: boolean }) => {
                if (!e.ok) mcp.notify('notifications/message', { level: 'warning', data: `⚠ ${e.toolName} 失败` })
              },
              // 续跑一致性告知（G3-19）：本版本不认识的条目被跳过时出声——走 MCP 的 warning 通知
              // （与工具失败同一出口），宿主的日志里能看到「会话链少了一段」。
              // 上一回合没跑完的调用（G3-16）：走 MCP warning 通知（与工具失败同一出口）
              onInterruptedTurn: (info) => mcp.notify('notifications/message', { level: 'warning', data: interruptedCallsReport(info.calls) }),
              onIgnored: (info: IgnoredEventInfo) => mcp.notify('notifications/message', {
                level: 'warning',
                data: `⚠ 会话日志含本版本不认识的事件（${info.type}，第 ${info.line} 行）——已跳过（它来自更新的版本）`,
              }),
            }
          : {}),
      })
      const cancelled = abortSignal?.aborted === true
      return {
        kind: 'success',
        output: {
          reply: result.reply,
          sessionFile: logFile,
          ...(cancelled ? { cancelled: true } : {}),
          rendered: `${cancelled ? '（本轮被取消）\n' : ''}${result.reply}\n\n（会话文件：${logFile}；续跑传 session_file）`,
        },
      }
    },
  }
}
