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

import { AgentRunner, EventLog, LlmClient, sessionBudgetFromEnv, sessionsDirOf } from '@daluo/core'
import type { Tool } from '@daluo/core'
import type { Context } from '@daluo/cordis'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

import { 改写技能行 } from '@daluo/core/internal'
import { BASH, makeNewSessionLogFile, resolvePermissionAnswer, toolResultsDirOf, type PermissionAnswer, type PermissionOption, type PermissionRequest, type UserImage } from '@daluo/core/internal'

import { setupSession } from './cli-shared.ts'
import { 技能事实Of } from '@daluo/core'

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
  /** 技能面（`spec/builtin-skills.md`）：没给 = 本入口没有技能（与改动前一致）。 */
  readonly skills?: import('@daluo/core').SkillRegistry
  /** 技能运行时（授权/插值执行器/钩子事实）。 */
  readonly skillRuntime?: import('@daluo/core').SkillRuntime
  /** 每次 prompt 前写入会话事实（sessionId / plan 档），执行器判定用。 */
  readonly skillRunContext?: { sessionId?: string; mode?: 'plan' | 'normal' }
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
  /** 出站请求（agent → client，如 `session/request_permission`）：id → 等答者。 */
  private readonly 待答 = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private 出站序号 = 0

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

  /** agent → client 的请求（带 id，等客户端应答；用于 `session/request_permission`）。 */
  private 请求客户端(method: string, params: unknown): Promise<unknown> {
    this.出站序号 += 1
    const id = 1000 + this.出站序号
    return new Promise((resolve, reject) => {
      this.待答.set(id, { resolve, reject })
      this.写({ id, method, params })
    })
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
    // 客户端对我们**出站请求**的应答：`{id, result|error}` 且没有 method。
    if (method === '' && typeof id === 'number' && ('result' in 消息 || 'error' in 消息)) {
      const 等 = this.待答.get(id)
      if (等 !== undefined) {
        this.待答.delete(id)
        if ('error' in 消息) {
          const err = 消息.error as { message?: unknown } | undefined
          等.reject(new Error(typeof err?.message === 'string' ? err.message : 'ACP 客户端返回错误'))
        } else {
          等.resolve(消息.result)
        }
      }
      return
    }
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
          agentCapabilities: { promptCapabilities: { image: true, embeddedContext: false }, loadSession: true },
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
        const logFile = makeNewSessionLogFile(cwd, Date.now())
        // **会话 id = 日志文件名**：这样 ACP 客户端下次能 `session/load` 回来（进程重启后可恢复）
        const 会话Id = basename(logFile)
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
        const parsed = await 解析prompt(params.prompt, toolResultsDirOf(this.deps.cwd))
        if (parsed.text.trim() === '' && parsed.images.length === 0) {
          this.错误(id ?? null, -32602, 'prompt 里没有可用内容（text/image）')
          return
        }
        this.处理prompt(会话, parsed.text.trim() === '' ? '（ACP 图片）' : parsed.text, id, parsed.images)
        return
      }
      case 'session/load': {
        const name = typeof params.sessionId === 'string' ? params.sessionId : ''
        if (!/^[A-Za-z0-9._-]+\.jsonl$/.test(name)) {
          this.错误(id ?? null, -32602, `sessionId 非法（要会话文件名）：${name}`)
          return
        }
        const logFile = join(sessionsDirOf(this.deps.cwd), name)
        if (!existsSync(logFile)) {
          this.错误(id ?? null, -32602, `会话不存在：${name}`)
          return
        }
        this.会话表.set(name, { sessionId: name, logFile })
        // 回放历史（ACP 的 loadSession 语义）：只回放**文本**（user/assistant），工具卡与推理不重放
        // （编辑器没有对应分块类型；本版如实记在 spec）。上限 400 条，超长的旧历史不回放。
        try {
          const log = await EventLog.restore(logFile)
          const 事件 = log.snapshot().slice(-400)
          for (const e of 事件) {
            if (e.type === 'message/user') {
              this.通知('session/update', { sessionId: name, update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: e.content } } })
            } else if (e.type === 'message/assistant') {
              const text = e.content.filter((p) => p.type === 'text').map((p) => (p.type === 'text' ? p.text : '')).join('')
              if (text !== '') this.通知('session/update', { sessionId: name, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
            }
          }
        } catch (error) {
          this.错误(id ?? null, -32603, `回放历史失败：${error instanceof Error ? error.message : String(error)}`)
          return
        }
        this.结果(id, {})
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

  private 处理prompt(会话: 会话状态, prompt: string, id: unknown, images: readonly UserImage[] = []): void {
    const abort = new AbortController()
    会话.abort = abort
    void (async () => {
      try {
        const 权限 = acpPermissionBridge({
          请求: (method, params) => this.请求客户端(method, params),
          sessionId: 会话.sessionId,
          新工具调用id: () => `acp-call-${String(Date.now())}`,
        })
        // 技能斜杠（`spec/builtin-skills.md` §2）：编辑器里发的 `/code-review --fix` 与其余入口同语义
        let 本轮提示 = prompt
        if (本轮提示.startsWith('/') && this.deps.skills !== undefined) {
          const 候选 = await this.deps.skills.list({ cwd: this.deps.cwd })
          本轮提示 = 改写技能行(本轮提示, 候选)
        }
        if (this.deps.skillRunContext !== undefined) {
          this.deps.skillRunContext.sessionId = 会话.sessionId
          this.deps.skillRunContext.mode = 'normal'
        }
        const result = await new AgentRunner().run({
          prompt: 本轮提示,
          ...(images.length === 0 ? {} : { images: [...images] }),
          askPermission: 权限.askPermission,
          askUser: 权限.askUser,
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
          ...(this.deps.skills === undefined ? {} : { skills: this.deps.skills }),
          ...(this.deps.skillRuntime === undefined ? {} : { skillRuntime: this.deps.skillRuntime }),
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

/** 取 ACP prompt 数组里的文本块（只认 text；图片由 `解析prompt` 处理）。 */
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

/**
 * 解析 ACP prompt：text 块拼正文；**image 块**（`{type:'image', data: base64, mimeType}`）解码落盘成
 * `UserImage`（字节在 `.daluo/tool-results/user-images/`，与 web 上传/CLI 贴图同一条纪律：日志只记位置）。
 * 不认识的块忽略（不猜）。
 */
export async function 解析prompt(prompt: unknown, 图片目录: string): Promise<{ text: string; images: UserImage[] }> {
  const text = 取文本(prompt)
  const images: UserImage[] = []
  if (!Array.isArray(prompt)) return { text, images }
  for (const 块 of prompt) {
    if (typeof 块 !== 'object' || 块 === null) continue
    const 记 = 块 as { type?: unknown; data?: unknown; mimeType?: unknown }
    if (记.type !== 'image' || typeof 记.data !== 'string' || typeof 记.mimeType !== 'string') continue
    if (!记.mimeType.startsWith('image/')) continue
    let 字节: Buffer
    try {
      字节 = Buffer.from(记.data, 'base64')
    } catch {
      continue
    }
    if (字节.length === 0) continue
    const 扩展 = 记.mimeType === 'image/jpeg' ? '.jpg' : 记.mimeType === 'image/png' ? '.png' : 记.mimeType === 'image/gif' ? '.gif' : 记.mimeType === 'image/webp' ? '.webp' : extname(`x.${记.mimeType.slice('image/'.length)}`) || '.img'
    await mkdir(图片目录, { recursive: true })
    const 路径 = join(图片目录, `acp-${createHash('sha256').update(字节).digest('hex').slice(0, 16)}${扩展}`)
    await writeFile(路径, 字节)
    images.push({ path: 路径, mediaType: 记.mimeType, bytes: 字节.length })
  }
  return { text, images }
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
    // 技能面与运行时（`spec/builtin-skills.md`）：ACP 与 CLI 共用同一份会话装配
    skills: setup.skills,
    skillRuntime: {
      grants: setup.skillGrants,
      facts: 技能事实Of(input.cwd, true),
      exec: setup.skillExec,
    },
    skillRunContext: setup.skillRunContext,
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


/** ACP 的权选项 kind 闭集（客户端据此画按钮样式；语义以我们给的 optionId 为准）。 */
export type AcpPermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'

/**
 * 我们的 `PermissionOption` → ACP 选项表。**`modify`（改后批准）不映射**——ACP 的权限应答只有
 * 「选一个 optionId」，没有"带回改写后的输入"这条通道；硬塞会得到一个没有输入的 modify。
 * ACP 的持久档也不存在：`allow-persist` 按 `allow_always` 呈现（**会话内**记住，不写设置——见 spec 的限制）。
 */
export function ACP权限选项(request: PermissionRequest): readonly { optionId: string; name: string; kind: AcpPermissionOptionKind }[] {
  const 出: { optionId: string; name: string; kind: AcpPermissionOptionKind }[] = []
  for (const option of request.options) {
    const kind: AcpPermissionOptionKind =
      option.effect.kind === 'allow' ? 'allow_once'
        : option.effect.kind === 'allow-session' || option.effect.kind === 'allow-persist' ? 'allow_always'
          : 'reject_once'
    if (option.effect.kind === 'modify') continue
    出.push({ optionId: option.optionId, name: option.label, kind })
  }
  return 出
}

/** ACP 应答 → 我们的 `PermissionAnswer`（取消/认不出的 optionId 一律 deny，不猜）。 */
export function ACP权限应答(request: PermissionRequest, result: unknown): PermissionAnswer {
  const outcome = (typeof result === 'object' && result !== null ? (result as { outcome?: unknown }).outcome : undefined) as
    | { outcome?: unknown; optionId?: unknown }
    | undefined
  if (outcome?.outcome !== 'selected' || typeof outcome.optionId !== 'string') {
    return { kind: 'deny', reason: 'ACP 客户端取消了这次确认' }
  }
  return resolvePermissionAnswer(request.options, { optionId: outcome.optionId }) ?? { kind: 'deny', reason: 'ACP 客户端回了不认识的选项' }
}

/**
 * 权限往返桥：把大罗的 `askPermission`/`askUser` 两个通道映射成 ACP 的
 * `session/request_permission` 请求。判据可直接注入假 `请求` 函数（不走 stdio）。
 */
export function acpPermissionBridge(opts: {
  readonly 请求: (method: string, params: unknown) => Promise<unknown>
  readonly sessionId: string
  readonly 新工具调用id: () => string
}): {
  askPermission: (request: PermissionRequest) => Promise<PermissionAnswer>
  askUser: (question: string) => Promise<boolean>
} {
  return {
    askPermission: async (request) => {
      const result = await opts.请求('session/request_permission', {
        sessionId: opts.sessionId,
        toolCall: {
          toolCallId: opts.新工具调用id(),
          title: request.question,
          kind: request.toolName === BASH ? 'execute' : 'edit',
          status: 'pending',
        },
        options: ACP权限选项(request),
      })
      return ACP权限应答(request, result)
    },
    askUser: async (question) => {
      const 假选项: PermissionOption[] = [
        { optionId: 'allow-once', label: '允许', effect: { kind: 'allow' } },
        { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
      ]
      const 请求: PermissionRequest = { question, toolName: 'ask', input: {}, options: 假选项 }
      const result = await opts.请求('session/request_permission', {
        sessionId: opts.sessionId,
        toolCall: { toolCallId: opts.新工具调用id(), title: question, kind: 'other', status: 'pending' },
        options: ACP权限选项(请求),
      })
      const answer = ACP权限应答(请求, result)
      return answer.kind !== 'deny'
    },
  }
}
