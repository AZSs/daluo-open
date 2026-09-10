/**
 * @daluo/server（spec/b3-server.md）：最小 HTTP 壳——外部可调 daluo agent 会话。
 * 原生 node:http（不引框架）；纯路由壳消费 core（AgentRunner/EventLog/会话目录同 CLI 约定）——
 * 不碰进程全局（llm/cwd/tools 注入可测）；decision 每请求自建并释放。
 *
 *   GET  /health     → { ok: true }
 *   POST /chat       body { prompt, sessionId?, logFile? } → { reply, logFile }（跑一次 AgentRunner；带 logFile 续跑）
 *   GET  /sessions   → 会话文件列表（cwd/.daluo/sessions）
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { AgentRunner, createPolicy, daluoTools, applyPostExecuteDiag } from '@daluo/core'
import { Context } from '@daluo/cordis'
import type { LlmClient, Tool } from '@daluo/core'

export interface DaluoServerOptions {
  llm: LlmClient
  /** 会话落盘目录基准（缺省 process.cwd()——同 CLI 的 .daluo/sessions 约定）。 */
  cwd?: string
  /** 工具集（缺省 daluoTools）。 */
  tools?: readonly Tool[]
  /**
   * write/edit 后置诊断 probe（spec/c3-lsp.md 演进）：注入接缝——库不读 env，宿主用
   * createLspAssembly(configs).probe 生成后传入（或直接用 assembleTools 自组 tools+probe）。生命周期归调用方（建议 server 'close' 时关）。
   */
  afterEditDiag?: (path: string) => Promise<string>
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
  const tools = opts.tools ?? daluoTools
  const runner = new AgentRunner()

  return createServer(async (req, res) => {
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
        decision.on('tools/pre-execute', createPolicy({ cwd, enableBashSandbox: true }))
        if (opts.afterEditDiag) applyPostExecuteDiag(decision, opts.afterEditDiag)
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
          // 主会话可派子代理（同 daluo run：enableSubagent）；llm 注入；tools 装配方给
          const result = await runner.run({
            prompt: chat.prompt,
            sessionId,
            logFile,
            llm: opts.llm,
            decision,
            tools,
            enableSubagent: true,
            enableWorkflow: true, // 声明式 DAG 编排（spec/workflow.md）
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
  })
}
