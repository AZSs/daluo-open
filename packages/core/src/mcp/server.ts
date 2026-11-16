/**
 * MCP server 侧（能力差距审计 B2）：把 daluo **实际装配的工具面**按 MCP 暴露出去，
 * 让别的 agent（编辑器 / 其它 harness）能直接消费 daluo 的工具。
 *
 * **三条设计约束**（都不是随便定的）：
 *
 * 1. **暴露面从「实际装配面」派生，不另列清单**。`tools` 由调用方注入（CLI 传
 *    `assembleTools()` 的产物）——否则会出现「MCP 声称有 X，agent 实际拿不到 X」的谎报，
 *    而且工具清单两处维护必然漂移。
 * 2. **`tools/call` 走同一条 dispatch**（装配方注入的 `callTool` 内部用 agent 循环同一个
 *    `executeCall`）——policy / 文件门 / 结果预算都在那条链上，**绕不过**。
 * 3. **默认只读收窄**（`readOnlyOnly: true`）：外部 agent 不该一上来就能在用户机器上跑 bash
 *    或改文件。放开要显式关掉这个开关（CLI 上是 `--all-tools`）。
 *
 * **协议**：NDJSON（每行一条 JSON-RPC 2.0），与本仓 `mcp/client.ts`（客户端）严格镜像——
 * 对手方就是它，测试直接拿它打本模块。`initialize` → `notifications/initialized` →
 * `tools/list` → `tools/call`；**stdout 只写 JSON**（噪音一律 stderr，这是 claudecode
 * `structuredIO` 的教训：非 JSON 噪音会污染流）。
 *
 * **版本如实**：`serverInfo.version` 必须是真实包版本。参照 dsh 的反面教训——它的
 * `serverInfo.version` 硬编码 `'0.0.1'` 且客户端不校验，等于写了个假版本号。
 */
import type { Tool } from '../agent/tool.ts'

/** 与本仓 MCP client 发来的 `protocolVersion` 一致（client.ts 的 initialize 参数）。 */
export const MCP_PROTOCOL_VERSION = '2024-11-05'

/**
 * 调用上下文（**长任务的两条命脉**）：
 * - `signal`：客户端发 `notifications/cancelled` 时中止（run_agent 这类长任务必须能停）；
 * - `notify`：服务端 → 客户端的进度/日志通知（MCP notification，无 id 不回包）；
 *   尽力而为——客户端不支持通知也无害，不影响请求响应。
 */
export interface McpCallContext {
  signal: AbortSignal
  notify: (method: string, params: unknown) => void
}

/** `tools/call` 的执行器（装配方注入——内部必须是**同一条** dispatch，不能直接 tool.run）。 */
export type McpToolCaller = (
  name: string,
  args: Record<string, unknown>,
  ctx: McpCallContext,
) => Promise<{ content: string; isError: boolean }>

export interface McpToolServerOptions {
  /** 实际装配面（调用方注入；本模块**不认识**任何工具清单）。 */
  tools: readonly Tool[]
  /** 工具执行器（同一条 dispatch）。 */
  callTool: McpToolCaller
  /** serverInfo（version 必须如实——不要写假的协议版本号）。 */
  serverInfo: { name: string; version: string }
  /** 只读收窄（缺省 true）：只暴露 `readOnly` 工具。 */
  readOnlyOnly?: boolean
  /** 回给客户端的协议版本（缺省 `MCP_PROTOCOL_VERSION`）。 */
  protocolVersion?: string
}

interface JsonRpcRequest {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

function errorOf(id: unknown, code: number, message: string): unknown {
  return { jsonrpc: '2.0', ...(id === undefined ? { id: null } : { id }), error: { code, message } }
}

function resultOf(id: unknown, result: unknown): unknown {
  return { jsonrpc: '2.0', id, result }
}

/**
 * 暴露面（唯一真源）：装配面 ∩ 收窄规则。`tools/call` 也用它做白名单——
 * **不在暴露面里的工具一律拒**（边界是这份清单，不是「模型会不会去调」）。
 */
export function exposedTools(tools: readonly Tool[], readOnlyOnly = true): Tool[] {
  return tools.filter((t) => (readOnlyOnly ? t.readOnly : true))
}

/**
 * 处理一条 JSON-RPC 消息；通知（无需回包）返回 `undefined`。
 *
 * `runtime.ctx`：本次调用的上下文（取消信号 + 通知通道）；缺省自建（单测/无长任务场景）。
 * `runtime.onCancelled`：收到 `notifications/cancelled` 时的钩子（装配方据此 abort 在飞的调用）。
 */
export async function handleMcpMessage(
  opts: McpToolServerOptions,
  raw: unknown,
  runtime: { ctx?: McpCallContext; onCancelled?: (requestId: unknown, reason: unknown) => void } = {},
): Promise<unknown | undefined> {
  if (typeof raw !== 'object' || raw === null) return errorOf(undefined, -32600, '非法请求（非对象）')
  const msg = raw as JsonRpcRequest
  const method = typeof msg.method === 'string' ? msg.method : undefined
  if (msg.jsonrpc !== '2.0' || method === undefined) {
    return errorOf(msg.id, -32600, '非法请求（缺 jsonrpc/method）')
  }
  // 通知：没有 id，不需要响应
  if (method.startsWith('notifications/')) {
    // 客户端取消在飞请求（MCP 规范）：把 requestId 交给装配方去 abort
    if (method === 'notifications/cancelled') {
      const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as {
        requestId?: unknown
        reason?: unknown
      }
      runtime.onCancelled?.(params.requestId, params.reason)
    }
    return undefined
  }

  switch (method) {
    case 'initialize':
      return resultOf(msg.id, {
        protocolVersion: opts.protocolVersion ?? MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: opts.serverInfo,
      })
    case 'tools/list':
      return resultOf(msg.id, {
        tools: exposedTools(opts.tools, opts.readOnlyOnly).map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.parameters,
        })),
      })
    case 'tools/call': {
      const params = (typeof msg.params === 'object' && msg.params !== null ? msg.params : {}) as {
        name?: unknown
        arguments?: unknown
      }
      const name = typeof params.name === 'string' ? params.name : ''
      if (name === '') return errorOf(msg.id, -32602, 'tools/call 缺 name')
      // ★ 白名单：不在暴露面里的一律拒（含装配面里存在但被收窄掉的工具）
      if (!exposedTools(opts.tools, opts.readOnlyOnly).some((t) => t.name === name)) {
        return errorOf(msg.id, -32602, `工具未暴露：${name}`)
      }
      const args = (typeof params.arguments === 'object' && params.arguments !== null
        ? params.arguments
        : {}) as Record<string, unknown>
      const ctx = runtime.ctx ?? { signal: new AbortController().signal, notify: () => undefined }
      try {
        const out = await opts.callTool(name, args, ctx)
        return resultOf(msg.id, {
          content: [{ type: 'text', text: out.content }],
          ...(out.isError ? { isError: true } : {}),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return errorOf(msg.id, -32603, `${name} 执行失败：${message}`)
      }
    }
    default:
      return errorOf(msg.id, -32601, `不支持的方法：${method}`)
  }
}

/**
 * stdio 主循环：逐行读 NDJSON、逐条回包。
 *
 * **stdout 只允许 JSON**——任何日志/进度必须走 stderr（调用方负责）。输入流结束
 * （客户端关闭 stdin）即返回，进程可干净退出。
 *
 * **为什么不是「读到一条就 await 一条」**（第一版就是这么写的，是错的）：那样读循环
 * 会**卡在在飞的长任务上**（run_agent 可能跑几分钟），期间 `notifications/cancelled`
 * 根本读不进来——取消永远送不到。所以：
 * - **请求**进串行队列（逐条执行，保住工具调用之间不并发交错共享的 readSet/fileState，
 *   也保住响应顺序）；
 * - **通知不排队**（尤其 `cancelled`），当前任务在飞时也要立刻处理 → abort 其 signal；
 * - 输入结束后 `await chain` 收尾（在飞请求的响应不静默丢）。
 *
 * 响应按 id 对应，JSON-RPC 不要求与请求同序（队列化后实际仍同序）。
 */
export async function serveMcpStdio(
  opts: McpToolServerOptions,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): Promise<void> {
  let buffer = ''
  const write = (payload: unknown): void => {
    output.write(`${JSON.stringify(payload)}\n`)
  }
  /** 服务端 → 客户的进度/日志通知（无 id；尽力而为——客户端忽略也不影响请求响应） */
  const notify = (method: string, params: unknown): void => write({ jsonrpc: '2.0', method, params })
  /** 在飞请求 → AbortController：`notifications/cancelled` 据此止损长任务（run_agent 等） */
  const inflight = new Map<unknown, AbortController>()
  /** 请求串行队列（通知不入队——见函数头注释） */
  let chain: Promise<void> = Promise.resolve()
  const enqueue = (fn: () => Promise<void>): void => {
    // 逐个串起来（前一个无论成败都要接着跑下一个，故 catch 后仍保持 resolved）
    chain = chain.then(fn).catch(() => undefined)
  }
  /**
   * 处理**一行**（行内循环与 EOF 后的最后一行走这一条路径）。
   *
   * 抽成函数的第二个理由（issue #34/#35）：两条边界洞都出在「循环体只此一份、EOF 后没有对应的一份」——
   * 末行没有换行时此前直接随进程退出被丢弃；而 `null` 行在 `parsed.method` 上解引用抛 TypeError。
   */
  const 处理行 = async (raw: string): Promise<void> => {
    const line = raw.trim()
    if (line === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // 坏行也入队：保住输出顺序（与合法请求的相对次序可预期），响应不丢
      enqueue(async () => write(errorOf(undefined, -32700, 'JSON 解析失败')))
      return
    }
    // **合法 JSON 但不是对象**（`null` / `123` / `"str"`）：这里只做「安全取值」，不另开分支——
    // 交给 `handleMcpMessage` 统一判非对象/缺字段（它已回 -32600），于是 `null` 不再因
    // `parsed.method` 解引用而抛 TypeError 把整个 stdio 服务挂死（issue #34）。
    const 是对象 = typeof parsed === 'object' && parsed !== null
    const method = 是对象 ? (parsed as { method?: unknown }).method : undefined
    // 通知：不排队（排在一个跑几分钟的任务后面 = 取消形同虚设）
    if (typeof method === 'string' && method.startsWith('notifications/')) {
      await handleMcpMessage(opts, parsed, {
        onCancelled: (requestId, reason) => {
          const target = inflight.get(requestId)
          if (target === undefined) return
          notify('notifications/message', {
            level: 'info',
            data: `收到取消请求（${String(reason ?? '未给原因')}），正在中止`,
          })
          target.abort(reason)
        },
      })
      return
    }
    const id = 是对象 ? (parsed as { id?: unknown }).id : undefined
    const controller = new AbortController()
    if (id !== undefined) inflight.set(id, controller)
    enqueue(async () => {
      try {
        const response = await handleMcpMessage(opts, parsed, {
          ctx: { signal: controller.signal, notify },
        })
        if (response !== undefined) write(response)
      } finally {
        if (id !== undefined) inflight.delete(id)
      }
    })
  }
  for await (const chunk of input) {
    buffer += String(chunk)
    let idx: number
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      await 处理行(line)
    }
  }
  // **EOF 时缓冲区里可能还剩最后一行（没有结尾换行）**：`printf '%s' "$REQ" | daluo mcp`、
  // 按 EOF 关闭的客户端都会走这一档。它与带换行的行**走同一条处理路径**，不再被静默丢弃（issue #35）。
  await 处理行(buffer)
  await chain // 输入结束 → 等在飞请求收尾
}
