/**
 * @daluo/server（spec/b3-server.md）：最小 HTTP 壳——外部可调 daluo agent 会话。
 * 原生 node:http（不引框架）；纯路由壳消费 core（AgentRunner/EventLog/会话目录同 CLI 约定）——
 * 不碰进程全局（llm/cwd/tools 注入可测）；decision 每请求自建并释放。
 *
 *   GET  /health     → { ok: true }
 *   POST /chat       body { prompt, sessionId?, logFile? } → { reply, logFile }（跑一次 AgentRunner；带 logFile 续跑）
 *   GET  /sessions   → 会话文件列表（cwd/.daluo/sessions）
 *
 * 装配对齐 CLI（spec/agent-complete.md G7/G8）：此前只挂 policy，是**降级 agent**——
 * 现补齐 toolResultsDir（大输出落盘可续读）、guardian、记忆工具、session_search、
 * compact 预算、askUser 接缝。宿主仍可经 opts 覆盖/注入。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  AgentRunner, createPolicy,
  assembleTools, daluoDirOf, toolResultsDirOf, DEFAULT_SESSION_BUDGET, SESSION_COMPACT_BUDGET,
} from '@daluo/core'
// 内部实现面（诊断探针/守卫）——不是 SDK 契约（spec/sdk-surface.md）
import { applyPostExecuteDiag, createGuardianListener, type DiagnosticsProbeFn } from '@daluo/core/internal'
import { Context } from '@daluo/cordis'
import type { LlmClient, Tool, MemoryStores, ToolAssembly } from '@daluo/core'

export interface DaluoServerOptions {
  llm: LlmClient
  /** 会话落盘目录基准（缺省 process.cwd()——同 CLI 的 .daluo/sessions 约定）。 */
  cwd?: string
  /** 工具集（缺省 daluoTools + 记忆 + session_search，对齐 CLI assembleTools）。 */
  tools?: readonly Tool[]
  /**
   * write/edit 后置诊断 probe（spec/c3-lsp.md 演进）：注入接缝——库不读 env，宿主用
   * createLspAssembly(configs).probe 生成后传入（或直接用 assembleTools 自组 tools+probe）。生命周期归调用方（建议 server 'close' 时关）。
   */
  afterEditDiag?: (path: string) => Promise<string>
  /**
   * 权限确认通道（spec/c1-permission-ask.md）：ask 命中 → 问用户 allow/deny。
   * 缺省不传 = fail-safe deny（HTTP 场景无交互通道，拒绝优于静默放行）。
   */
  askUser?: (question: string) => Promise<boolean>
  /**
   * ask 规则（spec/c1-permission-ask.md）：命中 → 走 askUser 确认。缺省无 ask 规则（allow/deny 两态）。
   * HTTP 场景常配 .env/.git 等敏感路径。
   */
  policyAsk?: { paths?: string[]; commands?: string[] }
  /**
   * Guardian LLM 审查（spec/guardian，对齐 codex guardian）：高风险工具执行前只读 LLM 审查。
   * 缺省 **开启**（对齐 CLI）；传 false 关闭；也可传自定义审查 llm（缺省复用 opts.llm）。
   */
  guardian?: boolean | LlmClient
  /** 记忆存储根（缺省 cwd/.daluo；与 CLI 同约定，故 HTTP 与 CLI 共享同一份项目记忆）。 */
  memoryDir?: string
  /** 关闭记忆 + session_search 装配（缺省开启）。 */
  enableMemory?: boolean
  /** 关闭会话检索索引（缺省开启，spec/derived-index.md 第一实例）。 */
  enableSessionIndex?: boolean
  /** 长会话上下文预算（spec/compaction.md 演进）；缺省同 chat（64k / keep 8）。 */
  compact?: { contextWindowTokens: number; keepMessages: number }
  /**
   * 每次 /chat 的 LLM 轮次上限（spec/budget.md「产品入口缺省」）。缺省
   * `DEFAULT_SESSION_BUDGET.maxTurns`（200）——**不设就会崩**：打转的会话只能撞
   * Scheduler 步数护栏，抛异常 → HTTP 500，调用方看不到终止原因。
   */
  maxTurns?: number
  /**
   * 计划模式档（spec/plan-mode.md 演进节）：缺省 `'auto'`（改动意图 + 大工作区 → 启动即进计划模式）。
   * HTTP 场景无交互通道，`'always'` 会每次都先出计划——宿主可显式覆盖。
   */
  planMode?: 'off' | 'auto' | 'always'
}

export interface ChatRequest {
  prompt: string
  sessionId?: string
  /** 会话日志绝对路径；给则续跑（restore 历史），缺省新建 s-<ts>.jsonl。 */
  logFile?: string
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk) => {
      data += String(chunk)
      if (data.length > 1_000_000) {
        reject(new Error('request body too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function respond(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(text)
}

function respondError(res: ServerResponse, status: number, message: string): void {
  respond(res, status, { error: message })
}

/** 新会话 logFile（同 CLI 约定：cwd/.daluo/sessions/s-<ts>.jsonl），确保目录存在。 */
function newLogFile(cwd: string, ts: number): string {
  const dir = join(cwd, '.daluo', 'sessions')
  mkdirSync(dir, { recursive: true })
  return join(dir, `s-${ts}.jsonl`)
}

function sessionFiles(cwd: string): string[] {
  try {
    return readdirSync(join(cwd, '.daluo', 'sessions'))
      .filter((f) => f.endsWith('.jsonl'))
      .sort()
  } catch {
    return []
  }
}

export function createDaluoServer(opts: DaluoServerOptions): Server {
  const cwd = opts.cwd ?? process.cwd()
  const runner = new AgentRunner()
  const enableMemory = opts.enableMemory ?? true
  const enableIndex = opts.enableSessionIndex ?? true
  const guardian = opts.guardian ?? true
  const guardianLlm = guardian === false ? undefined : guardian === true ? opts.llm : guardian
  const compact = opts.compact ?? { ...SESSION_COMPACT_BUDGET } // 共享常量（spec/compaction.md 演进节）：不再各写一份
  /**
   * 工具装配（**懒建一次、进程级复用**）：走 core 的 `assembleTools`——与 CLI/MCP server
   * **同一份装配面**。此前这里手写了一份（注释还写着「对齐 CLI assembleTools」），真实漂移：
   * 缺 LSP/MCP 工具、不认 `DALUO_SEARCH_INDEX` 开关、记忆只 restore `projects` 漏了 `global`
   * （HTTP 下 recall 少一半）。现在装配面同源，`close()` 一次关齐 LSP/MCP/索引。
   * （懒建而非构造时建：createDaluoServer 是同步工厂。）
   */
  let toolsAssembly: ToolAssembly | undefined
  async function buildTools(): Promise<{ tools: readonly Tool[]; memory?: MemoryStores; probe?: DiagnosticsProbeFn }> {
    if (opts.tools) return { tools: opts.tools } // 宿主显式注入 → 不覆盖
    toolsAssembly ??= await assembleTools({
      cwd,
      env: process.env, // DALUO_LSP_SERVERS / DALUO_MCP_SERVERS / DALUO_SEARCH_INDEX 与 CLI 同约定
      enableMemory,
      enableSessionIndex: enableIndex,
    })
    return {
      tools: toolsAssembly.tools,
      ...(toolsAssembly.memory ? { memory: toolsAssembly.memory } : {}),
      ...(toolsAssembly.probe ? { probe: toolsAssembly.probe } : {}),
    }
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET'
    const { pathname } = new URL(req.url ?? '/', 'http://daluo')
    try {
      // 存活探针
      if (method === 'GET' && pathname === '/health') {
        respond(res, 200, { ok: true })
        return
      }
      // 跑一次 agent 会话
      if (method === 'POST' && pathname === '/chat') {
        const decision = new Context()
        // 默认安全装配（同 CLI）：cwd 白名单 + bash 禁命令 + OS 沙箱注入
        decision.on('tools/pre-execute', createPolicy({
          cwd,
          enableBashSandbox: true,
          ...(opts.policyAsk ? { ask: opts.policyAsk } : {}),
        }))
        // 后置诊断：宿主显式注入优先；否则用装配面自带的 probe（配了 LSP 就有——此前 HTTP 侧拿不到）
        if (opts.afterEditDiag) applyPostExecuteDiag(decision, opts.afterEditDiag)
        // Guardian LLM 审查（G8，缺省开启——对齐 CLI）
        if (guardianLlm) decision.on('tools/execute', createGuardianListener(guardianLlm))
        try {
          const raw = await readBody(req)
          let body: unknown
          try {
            body = JSON.parse(raw)
          } catch {
            respondError(res, 400, 'body 非 JSON')
            return
          }
          const chat = (typeof body === 'object' && body !== null ? body : {}) as Partial<ChatRequest>
          if (typeof chat.prompt !== 'string' || chat.prompt.trim() === '') {
            respondError(res, 400, '缺 prompt（非空字符串）')
            return
          }
          const ts = Date.now()
          const sessionId = chat.sessionId ?? `s-${ts}`
          const logFile = chat.logFile ?? newLogFile(cwd, ts)
          const { tools, memory, probe } = await buildTools()
          if (!opts.afterEditDiag && probe) applyPostExecuteDiag(decision, probe)
          // 主会话可派子代理（同 daluo run：enableSubagent）；llm 注入；tools 装配方给
          const result = await runner.run({
            prompt: chat.prompt,
            sessionId,
            logFile,
            llm: opts.llm,
            decision,
            tools,
            budget: { maxTurns: opts.maxTurns ?? DEFAULT_SESSION_BUDGET.maxTurns }, // 运行预算（spec/budget.md）
            planMode: opts.planMode ?? 'auto', // 计划模式档（spec/plan-mode.md 演进节）
            enableSubagent: true,
            enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md）
            enableTeam: true, // Agent Teams 对等协作（spec/agent-team.md）——外部请求会话是隐式 Lead
            // G7：工具结果溢出产物根——无根则大输出只能内联省略且不落盘，agent 无法 read 续读
            toolResultsDir: toolResultsDirOf(cwd),
            // G8：长会话自愈（同 chat）
            compact,
            ...(opts.askUser ? { askUser: opts.askUser } : {}), // 权限确认接缝（缺省 fail-safe deny）
            ...(memory
              ? {
                  autoRecall: { store: memory.projects, limit: 5 }, // 自动相关记忆注入
                  autoExtract: { store: memory.projects }, // 自动记忆提取（run 后 LLM 提取四类）
                }
              : {}),
          })
          respond(res, 200, { reply: result.reply, logFile: result.logFile })
        } finally {
          await decision.fiber.dispose()
        }
        return
      }
      // 会话文件列表
      if (method === 'GET' && pathname === '/sessions') {
        respond(res, 200, { sessions: sessionFiles(cwd) })
        return
      }
      respondError(res, 404, `not found: ${method} ${pathname}`)
    } catch (error) {
      respondError(res, 500, error instanceof Error ? error.message : String(error))
    }
  }

  return createServer(handler).on('close', () => {
    // 关闭时释放派生索引的 sqlite 句柄：索引是**进程级复用**的长连接（见上），
    // 不释放会在 Windows 上锁住 .daluo/index/*.sqlite（删目录/重建报 EBUSY；
    // POSIX 因允许 unlink 打开中的文件而掩盖了这点）。
    void toolsAssembly?.close()
  })
}
