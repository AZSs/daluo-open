/**
 * `daluo acp`：把大罗作为 **ACP（Agent Client Protocol）agent** 暴露给编辑器/IDE（`spec/acp.md`，P1-74 第一刀）。
 *
 * 传输：JSON-RPC 2.0，**一行一个 JSON**，stdin 读、stdout 写；诊断只走 stderr（stdout 被协议独占）。
 *
 * 本版实现的是**可用的最小子集**（如实记在 spec 的「本版不做」表里）：
 * - `initialize` → 协议版本 1 + agentCapabilities（promptCapabilities: text；loadSession: false）；
 * - `session/new` → 在**服务进程 cwd** 下建新会话日志，回 `sessionId`；
 * - `session/prompt` → 跑一轮 AgentRunner（流式），正文增量经 `session/update`（agent_message_chunk）
 *   实时外发；结束回 `{stopReason: 'end' | 'cancelled'}`；
 * - `session/cancel`（通知）→ 中止该会话在跑的那一轮。
 *
 * **不做**（本版）：`session/load`、`fs/*` 客户端能力、`terminal/*`、`session/request_permission`
 * （审批通道没有；需要确认的动作在 headless 下按既有 fail-closed 拒绝，或由 policy 直接放行/拒绝）。
 */
import { createHash } from 'node:crypto'

import { AgentRunner, LlmClient, sessionBudgetFromEnv } from '@daluo/core'
import type { Tool } from '@daluo/core'
import type { Context } from '@daluo/cordis'
import { makeNewSessionLogFile } from '@daluo/core/internal'

import { setupSession } from './cli-shared.ts'

/** 本版声明的 ACP 协议版本（ACP `protocolVersion`）。 */
export const ACP_PROTOCOL_VERSION = 1

export interface AcpServerDeps {
  /** 工作区根（`session/new` 的会话日志落在这里；本版不接会话级 cwd 覆盖）。 */
  readonly cwd: string
  /** 写一行（stdout）。 */
  readonly write: (line: string) => void
  /** 诊断（stderr）。 */
  readonly note?: (line: string) => void
  readonly env: Record<string, string | undefined>
  /** 已装配的会话面（命令里由 `setupSession` 给；判据注入 mock）。 */
  readonly llm: LlmClient
  readonly decision: Context
  readonly tools: readonly Tool[]
}

interface 会话状态 {
  readonly sessionId: string
  readonly logFile: string
  abort?: AbortController
}

type Json = Record<string, unknown>

/**
 * 协议服务（与 stdio 解耦：`handleLine` 可单测）。
 * `prompt` 是**并发处理**的（读循环不等它）——否则 `session/cancel` 永远排不到、中止无从谈起。
 */
export class AcpServer {
  private readonly deps: AcpServerDeps
  private readonly 会话表 = new Map<string, 会话状态>()
  private 序号 = 0

  constructor(deps: AcpServerDeps) {
    this.deps = deps
  }

  private 写(message: Json): void {
    this.deps.write(JSON.stringify({ jsonrpc: '2.0', ...message }))
  }

  private 结果(id: unknown, result: unknown): void {
    this.写({ id, result })
  }

  private 错误(id: unknown, code: number, message: string): void {
    this.写({ id, error: { code, message } })
  }

  private 通知(method: string, params: unknown): void {
    this.写({ method, params })
  }

  /** 处理一行（坏 JSON ⇒ -32700；未知名 ⇒ -32601；参数问题 ⇒ -32602）。 */
  async handleLine(raw: string): Promise<void> {
    let 消息: Json
    try {
      const 解析: unknown = JSON.parse(raw)
      if (typeof 解析 !== 'object' || 解析 === null) throw new Error('not an object')
      消息 = 解析 as Json
    } catch {
      this.错误(null, -32700, 'JSON 解析失败')
      return
    }
    const method = typeof 消息.method === 'string' ? 消息.method : ''
    const id = 消息.id
    const params = (typeof 消息.params === 'object' && 消息.params !== null ? 消息.params : {}) as Json
    if (method === '') {
      this.错误(id ?? null, -32600, '缺少 method')
      return
    }
    // 通知（无 id）不响应；`session/cancel` 只作为通知出现（ACP 的 cancel 不带 id）。
    const 是通知 = id === undefined
    switch (method) {
      case 'initialize':
        this.结果(id, {
          protocolVersion: ACP_PROTOCOL_VERSION,
          agentCapabilities: { promptCapabilities: { image: false, embeddedContext: false }, loadSession: false },
          authMethods: [],
        })
        return
      case 'session/new': {
        const cwd = typeof params.cwd === 'string' && params.cwd !== '' ? params.cwd : this.deps.cwd
        if (cwd !== this.deps.cwd) {
          // 本版不接会话级 cwd 覆盖（工具/决策点都按进程根装配）——如实拒绝而不是"看起来建了"。
          this.错误(id ?? null, -32602, `本版只支持服务进程的工作区根：${this.deps.cwd}`)
          return
        }
        this.序号 += 1
        const 会话Id = `acp-${createHash('sha1').update(`${String(Date.now())}:${String(this.序号)}`).digest('hex').slice(0, 12)}`
        const logFile = makeNewSessionLogFile(cwd, Date.now())
        this.会话表.set(会话Id, { sessionId: 会话Id, logFile })
        this.结果(id, { sessionId: 会话Id })
        return
      }
      case 'session/prompt': {
        const 会话 = this.会话表.get(typeof params.sessionId === 'string' ? params.sessionId : '')
        if (会话 === undefined) {
          this.错误(id ?? null, -32602, '未知 sessionId（先 session/new）')
          return
        }
        const prompt = 取文本(params.prompt)
        if (prompt.trim() === '') {
          this.错误(id ?? null, -32602, 'prompt 里没有文本块')
          return
        }
        this.处理prompt(会话, prompt, id)
        return
      }
      case 'session/cancel': {
        const 会话 = this.会话表.get(typeof params.sessionId === 'string' ? params.sessionId : '')
        会话?.abort?.abort()
        if (!是通知) this.结果(id, null) // 非规范客户端若带 id，也回一个空结果
        return
      }
      default:
        if (!是通知) this.错误(id ?? null, -32601, `本版不支持的方法：${method}`)
        return
    }
  }

  private 处理prompt(会话: 会话状态, prompt: string, id: unknown): void {
    const abort = new AbortController()
    会话.abort = abort
    void (async () => {
      try {
        const result = await new AgentRunner().run({
          prompt,
          sessionId: 会话.sessionId,
          logFile: 会话.logFile,
          llm: this.deps.llm,
          decision: this.deps.decision,
          tools: [...this.deps.tools],
          signal: abort.signal,
          // 流式：正文增量实时外发（ACP 的 session/update）；思维链不外发（ACP 本版没有它的分块类型）。
          stream: true,
          onModelDelta: (delta) => {
            if (delta.kind !== 'text' || delta.text === '') return
            this.通知('session/update', {
              sessionId: 会话.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: delta.text } },
            })
          },
          budget: sessionBudgetFromEnv(this.deps.env),
          planMode: 'auto',
          enableSubagent: true,
          enableWorkflow: true,
          env: { cwd: this.deps.cwd },
        })
        this.结果(id, { stopReason: abort.signal.aborted ? 'cancelled' : 'end', ...(result.reply.trim() === '' ? {} : {}) })
      } catch (error) {
        // 一轮失败按 JSON-RPC 错误回，不把进程打死（编辑器还能继续开新会话）。
        this.错误(id, -32603, error instanceof Error ? error.message : String(error))
      } finally {
        if (会话.abort === abort) delete 会话.abort
      }
    })()
  }
}

/** 取 ACP prompt 数组里的文本块（本版只认 text；其它块忽略——如实记在 spec）。 */
export function 取文本(prompt: unknown): string {
  if (!Array.isArray(prompt)) return ''
  const 段: string[] = []
  for (const 块 of prompt) {
    if (typeof 块 !== 'object' || 块 === null) continue
    const 记 = 块 as { type?: unknown; text?: unknown }
    if (记.type === 'text' && typeof 记.text === 'string') 段.push(记.text)
  }
  return 段.join('\n')
}

/** `daluo acp` 命令：装配一次会话面，然后按行处理 stdin（直到 EOF）。 */
export async function runAcpCommand(input: { cwd: string; env: Record<string, string | undefined> }): Promise<void> {
  const setup = await setupSession({ cwd: input.cwd, env: input.env, sessionId: 'acp' })
  const server = new AcpServer({
    cwd: input.cwd,
    env: input.env,
    llm: setup.llm,
    decision: setup.decision,
    tools: setup.tools,
    write: (line) => { process.stdout.write(`${line}\n`) },
    note: (line) => { process.stderr.write(`${line}\n`) },
  })
  const { createInterface } = await import('node:readline')
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of rl) {
    if (line.trim() === '') continue
    void server.handleLine(line)
  }
}
