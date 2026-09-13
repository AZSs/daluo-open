import { Readable, Writable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

import {
  handleMcpMessage,
  exposedTools,
  serveMcpStdio,
  MCP_PROTOCOL_VERSION,
  type McpToolServerOptions,
} from '../../src/mcp/server.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * MCP server 侧（能力差距审计 B2）。要锁死的性质：
 * ①**暴露面 = 装配面 ∩ 收窄规则**，且它是**白名单边界**——不在里面的一律拒（不是「模型不会去调」）；
 * ②默认只读收窄（外部 agent 不该一上来就能跑 bash / 改文件），`--all-tools` 才放开；
 * ③协议与本仓 client 严格镜像（result 形状、通知不回包、错误码）；
 * ④**stdout 只写 JSON**（坏行回 -32700，不夹带任何噪音）。
 */

const mkTool = (name: string, readOnly: boolean): Tool => ({
  name,
  description: `${name} 的描述`,
  parameters: { type: 'object', properties: {} },
  readOnly,
  run: async () => ({ kind: 'success', output: 'ok' }),
})

const TOOLS = [mkTool('read_file', true), mkTool('grep', true), mkTool('write_file', false), mkTool('bash', false)]

const OPTS: McpToolServerOptions = {
  tools: TOOLS,
  callTool: async (name) => ({ content: `ran:${name}`, isError: false }),
  serverInfo: { name: 'daluo', version: '9.9.9' },
}

const call = (method: string, params?: unknown, id: number | undefined = 1): unknown =>
  ({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, ...(params === undefined ? {} : { params }) })

describe('exposedTools（暴露面的唯一真源）', () => {
  it('缺省只读收窄；readOnly=false 的一律不在暴露面', () => {
    expect(exposedTools(TOOLS).map((t) => t.name)).toEqual(['read_file', 'grep'])
    expect(exposedTools(TOOLS, false).map((t) => t.name)).toEqual(['read_file', 'grep', 'write_file', 'bash'])
  })
})

describe('handleMcpMessage（协议镜像本仓 client）', () => {
  it('initialize → protocolVersion + capabilities.tools + 真实 serverInfo', async () => {
    const res = await handleMcpMessage(OPTS, call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'x', version: '0' } }))
    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'daluo', version: '9.9.9' }, // 版本如实（不写假版本号）
      },
    })
  })

  it('通知不回包（notifications/initialized → undefined）', async () => {
    expect(await handleMcpMessage(OPTS, call('notifications/initialized', {}, undefined))).toBeUndefined()
  })

  it('tools/list → [{name, description, inputSchema}]，只列暴露面', async () => {
    const res = (await handleMcpMessage(OPTS, call('tools/list'))) as { result: { tools: { name: string; inputSchema?: unknown }[] } }
    expect(res.result.tools.map((t) => t.name)).toEqual(['read_file', 'grep'])
    expect(res.result.tools[0]?.inputSchema).toEqual({ type: 'object', properties: {} })
  })

  it('tools/call → content 文本 + 无 isError（成功时）', async () => {
    const res = (await handleMcpMessage(OPTS, call('tools/call', { name: 'read_file', arguments: { path: '/x' } }))) as {
      result: { content: { type: string; text: string }[]; isError?: boolean }
    }
    expect(res.result).toEqual({ content: [{ type: 'text', text: 'ran:read_file' }] })
  })

  it('callTool 报错 → isError: true（内容仍是文本，不抛）', async () => {
    const opts = { ...OPTS, callTool: async () => ({ content: '读不到', isError: true }) }
    const res = (await handleMcpMessage(opts, call('tools/call', { name: 'read_file', arguments: {} }))) as { result: { isError?: boolean } }
    expect(res.result.isError).toBe(true)
  })

  it('★ 未暴露的工具一律拒（白名单是边界，不是「模型不会去调」）', async () => {
    const caller = vi.fn(async () => ({ content: 'x', isError: false }))
    const res = (await handleMcpMessage({ ...OPTS, callTool: caller }, call('tools/call', { name: 'bash', arguments: { command: 'rm -rf /' } }))) as {
      error: { code: number; message: string }
    }
    expect(res.error.code).toBe(-32602)
    expect(res.error.message).toContain('未暴露')
    expect(caller).not.toHaveBeenCalled() // 连执行器都不该被碰
  })

  it('放开收窄后同一工具可调（--all-tools 语义）', async () => {
    const res = (await handleMcpMessage({ ...OPTS, readOnlyOnly: false }, call('tools/call', { name: 'bash', arguments: { command: 'echo hi' } }))) as {
      result?: { content: { text: string }[] }
    }
    expect(res.result?.content[0]?.text).toBe('ran:bash')
  })

  it('未知方法 → -32601；缺 name → -32602；执行器抛错 → -32603', async () => {
    const unknown = (await handleMcpMessage(OPTS, call('no/such'))) as { error: { code: number } }
    expect(unknown.error.code).toBe(-32601)
    const noName = (await handleMcpMessage(OPTS, call('tools/call', {}))) as { error: { code: number } }
    expect(noName.error.code).toBe(-32602)
    const boom = (await handleMcpMessage({ ...OPTS, callTool: async () => { throw new Error('炸了') } }, call('tools/call', { name: 'grep', arguments: {} }))) as {
      error: { code: number; message: string }
    }
    expect(boom.error.code).toBe(-32603)
    expect(boom.error.message).toContain('炸了')
  })

  it('非法请求 → -32600（缺 jsonrpc / 缺 method / 不是对象）', async () => {
    const codeOf = async (raw: unknown): Promise<number> =>
      ((await handleMcpMessage(OPTS, raw)) as { error: { code: number } }).error.code
    expect(await codeOf({ id: 1, method: 'tools/list' })).toBe(-32600) // 缺 jsonrpc
    expect(await codeOf({ jsonrpc: '2.0', id: 1 })).toBe(-32600) // 缺 method
    expect(await codeOf(null)).toBe(-32600) // 不是对象
  })
})

describe('serveMcpStdio（NDJSON；stdout 只写 JSON）', () => {
  it('★ 逐行处理、每行都是合法 JSON；坏行回 -32700 且不影响后续', async () => {
    const input = Readable.from([
      `${JSON.stringify(call('initialize'))}\n`,
      `{坏行\n`, // 解析失败
      `${JSON.stringify(call('tools/list', undefined, 2))}\n`,
    ])
    const chunks: string[] = []
    const output = new Writable({ write(chunk, _enc, cb) { chunks.push(String(chunk)); cb() } })
    await serveMcpStdio(OPTS, input, output)

    const lines = chunks.join('').trim().split('\n')
    const parsed = lines.map((l) => JSON.parse(l) as { id?: unknown; error?: { code: number }; result?: unknown })
    expect(parsed).toHaveLength(3) // 三条输入行 → 三条响应（坏行也给响应）
    expect(parsed[0]?.result).toBeDefined()
    expect(parsed[1]?.error?.code).toBe(-32700)
    expect(parsed[2]?.id).toBe(2)
  })
})

/**
 * 长任务的两条命脉（run_agent 这类调用可能跑几分钟）。
 *
 * **这一版修掉了一个真实设计错误**：第一版 stdio 循环是「读到一条就 `await` 一条」，
 * 于是读循环卡在在飞任务上，`notifications/cancelled` 根本读不进来 → 取消形同虚设。
 * 现在请求走串行队列、通知不排队，下面的用例就是钉这一点。
 */
describe('serveMcpStdio：取消 + 进度通知（请求排队，通知不排队）', () => {
  /** 起一个受控的 server：`slow` 工具一直挂着，直到被 abort。 */
  const slowServer = (onStart: () => void) => {
    let reason: string | undefined
    const opts: McpToolServerOptions = {
      tools: [mkTool('slow', false)],
      readOnlyOnly: false,
      serverInfo: { name: 'daluo', version: '9.9.9' },
      callTool: (_name, _args, ctx) =>
        new Promise((resolve) => {
          ctx.notify('notifications/message', { level: 'info', data: '⚙ slow 开跑' })
          ctx.signal.addEventListener('abort', () => {
            reason = String(ctx.signal.reason)
            resolve({ content: '已被取消', isError: true })
          })
          onStart()
        }),
    }
    return { opts, reasonOf: () => reason }
  }

  it('★ 在飞长任务能被 notifications/cancelled 中止（通知不被长任务挡住）', async () => {
    let started!: () => void
    const startedP = new Promise<void>((r) => { started = r })
    const { opts, reasonOf } = slowServer(started)
    const input = new Readable({ read() {} })
    const chunks: string[] = []
    const output = new Writable({ write(c, _e, cb) { chunks.push(String(c)); cb() } })

    const done = serveMcpStdio(opts, input, output)
    input.push(`${JSON.stringify(call('tools/call', { name: 'slow', arguments: {} }, 7))}\n`)
    await startedP // 确保任务已在飞（取消必须在飞行中送达才有意义）
    input.push(`${JSON.stringify(call('notifications/cancelled', { requestId: 7, reason: '用户按了停止' }, undefined))}\n`)
    input.push(null)
    await done

    expect(reasonOf()).toBe('用户按了停止')
    const parsed = chunks.join('').trim().split('\n').map((l) => JSON.parse(l) as {
      id?: unknown
      method?: string
      params?: { level?: string; data?: unknown }
      result?: { content?: { text?: string }[]; isError?: boolean }
    })
    // 进度通知：无 id 的 notifications/message（客户端忽略也无害）
    expect(parsed.some((m) => m.method === 'notifications/message' && m.id === undefined)).toBe(true)
    // 取消中继：也外发一条通知（不留空白等待）
    expect(parsed.some((m) => m.method === 'notifications/message' && String(m.params?.data).includes('取消'))).toBe(true)
    // 请求本身仍有一条 id=7 的响应（内容为取消后的结果）
    const response = parsed.filter((m) => m.id === 7)
    expect(response).toHaveLength(1)
    expect(response[0]?.result?.isError).toBe(true)
    expect(response[0]?.result?.content?.[0]?.text).toBe('已被取消')
  })

  it('单条请求抛错不阻断后续（队列不因异常中断）', async () => {
    const opts: McpToolServerOptions = {
      ...OPTS,
      callTool: async (name) => {
        if (name === 'grep') throw new Error('炸了')
        return { content: `ran:${name}`, isError: false }
      },
    }
    const input = Readable.from([
      `${JSON.stringify(call('tools/call', { name: 'grep', arguments: {} }, 1))}\n`,
      `${JSON.stringify(call('tools/call', { name: 'read_file', arguments: {} }, 2))}\n`,
    ])
    const chunks: string[] = []
    const output = new Writable({ write(c, _e, cb) { chunks.push(String(c)); cb() } })
    await serveMcpStdio(opts, input, output)

    const parsed = chunks.join('').trim().split('\n').map((l) => JSON.parse(l) as {
      id?: unknown
      error?: { code: number }
      result?: { content?: { text?: string }[] }
    })
    expect(parsed).toHaveLength(2)
    expect(parsed[0]?.error?.code).toBe(-32603)
    expect(parsed[1]?.result?.content?.[0]?.text).toBe('ran:read_file')
  })
})
