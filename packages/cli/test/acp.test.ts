import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient } from '@daluo/core'

import { ACP_PROTOCOL_VERSION, ACP权限应答, ACP权限选项, AcpServer, acpPermissionBridge, 解析prompt } from '../src/acp.ts'
import type { PermissionOption, PermissionRequest } from '@daluo/core/internal'

/**
 * `daluo acp`（P1-74 第一刀，`spec/acp.md`）：ACP agent 的最小可用子集。
 * 判据：initialize / session/new / session/prompt（流式 session/update + stopReason）/ 未知名错误码。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map(async (d) => {
    try {
      await rm(d, { recursive: true, force: true })
    } catch {
      /* 尽力而为 */
    }
  }))
  dirs.length = 0
})

function sseBody(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const lines: string[] = []
  for (const c of chunks) lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: c } }] })}\n\n`)
  lines.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
  lines.push('data: [DONE]\n\n')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) controller.enqueue(enc.encode(l))
      controller.close()
    },
  })
}

async function 起服务(复用cwd?: string): Promise<{
  发: (message: unknown) => Promise<void>
  输出: () => Record<string, unknown>[]
  服务: AcpServer
  cwd: string
  关闭: () => Promise<void>
}> {
  const dir = 复用cwd ?? (await mkdtemp(join(tmpdir(), 'daluo-acp-')))
  if (复用cwd === undefined) dirs.push(dir)
  const fetchMock = vi.fn(async () => new Response(sseBody(['你', '好']), { status: 200 })) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  const decision = new Context()
  const 行: Record<string, unknown>[] = []
  const server = new AcpServer({
    cwd: dir,
    env: { HOME: dir },
    llm,
    decision,
    tools: [],
    write: (line) => { 行.push(JSON.parse(line) as Record<string, unknown>) },
  })
  return {
    发: async (message: unknown) => { await server.handleLine(JSON.stringify(message)) },
    输出: () => 行,
    服务: server,
    cwd: dir,
    关闭: async () => { await decision.fiber.dispose() },
  }
}

async function 等到(条件: () => boolean, 超时ms = 5_000): Promise<void> {
  const 截止 = Date.now() + 超时ms
  while (Date.now() < 截止) {
    if (条件()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('等待超时')
}

describe('ACP server（stdio JSON-RPC 的最小可用子集）', () => {
  it('★ initialize → session/new → session/prompt：流式 session/update + stopReason end', async () => {
    const s = await 起服务()
    try {
      await s.发({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientCapabilities: {} } })
      await 等到(() => s.输出().some((m) => m.id === 1))
      const 初始化 = s.输出().find((m) => m.id === 1) as { result: { protocolVersion: number; agentCapabilities: unknown } }
      expect(初始化.result.protocolVersion).toBe(ACP_PROTOCOL_VERSION)
      expect(初始化.result.agentCapabilities).toBeTruthy()

      // cwd 缺省 = 服务进程根（本版不接会话级 cwd 覆盖）
      await s.发({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { mcpServers: [] } })
      await 等到(() => s.输出().some((m) => m.id === 2))
      const 新会话 = s.输出().find((m) => m.id === 2) as { result: { sessionId: string } }
      expect(新会话.result.sessionId).toMatch(/^s-.*\.jsonl$/)

      await s.发({
        jsonrpc: '2.0', id: 3, method: 'session/prompt',
        params: { sessionId: 新会话.result.sessionId, prompt: [{ type: 'text', text: '你好' }] },
      })
      await 等到(() => s.输出().some((m) => m.id === 3 && 'result' in m))
      const 结果 = s.输出().find((m) => m.id === 3) as { result: { stopReason: string } }
      expect(结果.result.stopReason).toBe('end')
      const 增量 = s.输出().filter((m) => m.method === 'session/update')
      expect(增量.length).toBeGreaterThan(0)
      expect(JSON.stringify(增量)).toContain('agent_message_chunk')
      // mock 按「你」「好」两块流式回 ⇒ 增量拼接就是正文
      expect(增量.map((m) => (m.params as { update: { content: { text: string } } }).update.content.text).join('')).toBe('你好')
    } finally {
      await s.关闭()
    }
  })

  it('边界：未知方法 -32601；坏 JSON -32700；未知 sessionId -32602', async () => {
    const s = await 起服务()
    try {
      await s.发({ jsonrpc: '2.0', id: 3, method: 'fs/read_text_file', params: {} })
      await 等到(() => s.输出().some((m) => m.id === 3))
      expect((s.输出().find((m) => m.id === 3) as { error: { code: number } }).error.code).toBe(-32601)

      await s.发({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'nope', prompt: [{ type: 'text', text: 'x' }] } })
      await 等到(() => s.输出().some((m) => m.id === 4))
      expect((s.输出().find((m) => m.id === 4) as { error: { code: number } }).error.code).toBe(-32602)

      // 坏 JSON 没有 id，回 null id 的 -32700
      await (s.发 as unknown as (raw: string) => Promise<void>)('{not json')
      await new Promise((r) => setTimeout(r, 50))
      const 坏 = s.输出().find((m) => (m.error as { code?: number } | undefined)?.code === -32700)
      expect(坏).toBeTruthy()
    } finally {
      await s.关闭()
    }
  })
})


// ── ACP 权限往返（P1-74：session/request_permission） ─────────────────────────────────
const 选项: PermissionOption[] = [
  { optionId: 'allow-once', label: '允许', effect: { kind: 'allow' } },
  { optionId: 'allow-session', label: '本会话总是允许', effect: { kind: 'allow-session' } },
  { optionId: 'allow-persist', label: '总是允许（写设置）', effect: { kind: 'allow-persist', rule: { tool: 'bash', pattern: 'echo *' } as never } },
  { optionId: 'modify', label: '改后批准', effect: { kind: 'modify' } },
  { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
]
const 请求: PermissionRequest = { question: '要执行：echo hi', toolName: 'bash', input: { command: 'echo hi' }, options: 选项 }

describe('ACP 权限选项/应答映射', () => {
  it('★ effect → ACP kind：allow_once/allow_always/reject_once；modify 不映射（无改写通道）', () => {
    expect(ACP权限选项(请求)).toEqual([
      { optionId: 'allow-once', name: '允许', kind: 'allow_once' },
      { optionId: 'allow-session', name: '本会话总是允许', kind: 'allow_always' },
      { optionId: 'allow-persist', name: '总是允许（写设置）', kind: 'allow_always' },
      { optionId: 'deny', name: '拒绝', kind: 'reject_once' },
    ])
  })

  it('★ 应答：selected 按 optionId 解析；取消/认不出的 id 一律 deny（不猜成授权）', () => {
    expect(ACP权限应答(请求, { outcome: { outcome: 'selected', optionId: 'allow-once' } })).toEqual({ kind: 'allow' })
    expect(ACP权限应答(请求, { outcome: { outcome: 'selected', optionId: 'allow-session' } })).toEqual({ kind: 'allow-session' })
    expect(ACP权限应答(请求, { outcome: { outcome: 'cancelled' } })).toMatchObject({ kind: 'deny' })
    expect(ACP权限应答(请求, { outcome: { outcome: 'selected', optionId: 'bogus' } })).toMatchObject({ kind: 'deny' })
    expect(ACP权限应答(请求, null)).toMatchObject({ kind: 'deny' })
  })

  it('bridge：askPermission 发 session/request_permission（带 options/toolCall）；askUser 回布尔', async () => {
    const 调用: { method: string; params: unknown }[] = []
    const 桥 = acpPermissionBridge({
      请求: async (method, params) => {
        调用.push({ method, params })
        return method === 'x' ? null : { outcome: { outcome: 'selected', optionId: 'allow-once' } }
      },
      sessionId: 'acp-1',
      新工具调用id: () => 'call-1',
    })
    expect(await 桥.askPermission(请求)).toEqual({ kind: 'allow' })
    const 参数 = 调用[0]!.params as { sessionId: string; toolCall: { toolCallId: string; title: string }; options: { kind: string }[] }
    expect(调用[0]!.method).toBe('session/request_permission')
    expect(参数.sessionId).toBe('acp-1')
    expect(参数.toolCall.toolCallId).toBe('call-1')
    expect(参数.toolCall.title).toContain('echo hi')
    expect(参数.options.length).toBe(4)

    const 拒桥 = acpPermissionBridge({ 请求: async () => ({ outcome: { outcome: 'cancelled' } }), sessionId: 's', 新工具调用id: () => 'c' })
    expect(await 拒桥.askPermission(请求)).toMatchObject({ kind: 'deny' })
    expect(await 桥.askUser('确认吗')).toBe(true)
    expect(await 拒桥.askUser('确认吗')).toBe(false)
  })
})

describe('ACP 出站请求应答回路（客户端回 {id,result} 能解开等待）', () => {
  it('★ 服务端发请求 → 客户端回 result ⇒ promise 解开；回 error ⇒ reject', async () => {
    const s = await 起服务()
    try {
      // 出站 id 从 1001 起（服务端 请求客户端 的内部约定）
      const 请求 = (s.服务 as unknown as { 请求客户端: (method: string, params: unknown) => Promise<unknown> })
        .请求客户端('session/request_permission', { probe: 1 })
      await s.发({ jsonrpc: '2.0', id: 1001, result: { outcome: { outcome: 'cancelled' } } })
      await expect(请求).resolves.toEqual({ outcome: { outcome: 'cancelled' } })

      const 坏 = (s.服务 as unknown as { 请求客户端: (method: string, params: unknown) => Promise<unknown> })
        .请求客户端('session/request_permission', { probe: 2 })
      await s.发({ jsonrpc: '2.0', id: 1002, error: { code: -1, message: 'client says no' } })
      await expect(坏).rejects.toThrow('client says no')
    } finally {
      await s.关闭()
    }
  })
})


describe('ACP 图片块（image prompt → 落盘成 UserImage）', () => {
  it('★ base64 图片解码落盘（日志只记位置）；不认识的块忽略；无图时不产生文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-acp-img-'))
    dirs.push(dir)
    const png = Buffer.from('89504e470d0a1a0a', 'hex') // 只要字节头，不解析像素
    const 解析 = await 解析prompt([
      { type: 'text', text: '看这张图' },
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
      { type: 'resource', uri: 'file:///x' }, // 不认识 ⇒ 忽略
      { type: 'image', mimeType: 'text/plain', data: 'AAAA' }, // 非图片 ⇒ 忽略
    ], join(dir, 'user-images'))
    expect(解析.text).toBe('看这张图')
    expect(解析.images).toHaveLength(1)
    expect(解析.images[0]!.mediaType).toBe('image/png')
    expect(解析.images[0]!.bytes).toBe(png.length)
    expect(解析.images[0]!.path.startsWith(join(dir, 'user-images'))).toBe(true)
    expect((await readFile(解析.images[0]!.path)).length).toBe(png.length)

    const 无图 = await 解析prompt([{ type: 'text', text: '只说话' }], join(dir, 'user-images'))
    expect(无图.images).toHaveLength(0)
  })
})


describe('ACP session/load（进程重启后按会话文件名恢复 + 回放文本历史）', () => {
  it('★ 第一个服务建会话并跑一轮 → 第二个服务 session/load 同名 ⇒ 回放 user/assistant 文本；可继续 prompt', async () => {
    const 一 = await 起服务()
    let 会话Id = ''
    try {
      await 一.发({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} })
      await 等到(() => 一.输出().some((m) => m.id === 1))
      会话Id = (一.输出().find((m) => m.id === 1) as { result: { sessionId: string } }).result.sessionId
      await 一.发({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 会话Id, prompt: [{ type: 'text', text: '第一句' }] } })
      await 等到(() => 一.输出().some((m) => m.id === 2 && 'result' in m))
    } finally {
      await 一.关闭()
    }

    const 二 = await 起服务(一.cwd)
    try {
      await 二.发({ jsonrpc: '2.0', id: 3, method: 'session/load', params: { sessionId: 会话Id, mcpServers: [] } })
      await 等到(() => 二.输出().some((m) => m.id === 3))
      const 载入 = 二.输出().find((m) => m.id === 3) as { result?: unknown; error?: { message: string } }
      expect(载入.error).toBeUndefined()
      const 更新 = 二.输出().filter((m) => m.method === 'session/update')
      expect(JSON.stringify(更新)).toContain('user_message_chunk')
      expect(JSON.stringify(更新)).toContain('第一句')
      expect(JSON.stringify(更新)).toContain('agent_message_chunk')

      // 载入后还能继续跑（同一份日志续写）
      await 二.发({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 会话Id, prompt: [{ type: 'text', text: '第二句' }] } })
      await 等到(() => 二.输出().some((m) => m.id === 4 && 'result' in m))
      expect((二.输出().find((m) => m.id === 4) as { result: { stopReason: string } }).result.stopReason).toBe('end')
    } finally {
      await 二.关闭()
    }
  })
})
