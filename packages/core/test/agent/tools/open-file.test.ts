import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { openFileTool } from '../../../src/agent/tools/open-file.ts'
import { 界面请求流 } from '../../../src/agent/interface-requests.ts'

/** `open_file` 工具（issue #89：模型主动请求界面打开文件/行号；不读内容）。 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-open-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  界面请求流().reset()
})

describe('open_file 工具（issue #89）', () => {
  it('★ 结构化请求：绝对路径 + 行号原样发出；返回值说明「不读内容」', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.ts')
    await writeFile(p, 'x\n', 'utf8')
    const 请求s: unknown[] = []
    const out = await openFileTool.run({
      path: p, line: 3, cwd: dir,
      界面请求通道: { 打开文件: (req: unknown) => { 请求s.push(req); return true } },
    })
    expect(out.kind).toBe('success')
    expect(请求s[0]).toMatchObject({ path: p, line: 3, 相对路径: 'a.ts' })
    expect(String(out.kind === 'success' ? out.output : '')).toContain('不读取内容')
  })

  it('★ 相对路径按注入的会话工作目录解析；越界/目录/不存在都明确拒', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.ts'), 'x\n', 'utf8')
    await mkdir(join(dir, 'sub'))
    const 通道 = { 打开文件: () => true }
    const 发出 = await openFileTool.run({ path: 'a.ts', cwd: dir, 界面请求通道: 通道 })
    expect(发出.kind).toBe('success')
    expect((发出 as { kind: 'success'; output: string }).output).toContain(join(dir, 'a.ts'))

    const 越界 = await openFileTool.run({ path: '/etc/hosts', cwd: dir, 界面请求通道: 通道 })
    expect(越界.kind).toBe('error')
    expect((越界 as { kind: 'error'; message: string }).message).toContain('不在会话工作目录内')

    const 目录 = await openFileTool.run({ path: 'sub', cwd: dir, 界面请求通道: 通道 })
    expect(目录.kind).toBe('error')

    const 不存在 = await openFileTool.run({ path: 'nope.ts', cwd: dir, 界面请求通道: 通道 })
    expect(不存在.kind).toBe('error')
  })

  it('★ 没有界面通道（SDK/headless）与没有订阅者都返回可读错误', async () => {
    const dir = await tempDir()
    const p = join(dir, 'a.ts')
    await writeFile(p, 'x', 'utf8')
    const 无通道 = await openFileTool.run({ path: p, cwd: dir })
    expect(无通道.kind).toBe('error')
    expect((无通道 as { kind: 'error'; message: string }).message).toContain('没有可展示文件的界面')

    const 无订阅 = await openFileTool.run({ path: p, cwd: dir, 界面请求通道: { 打开文件: () => false } })
    expect(无订阅.kind).toBe('error')
    expect((无订阅 as { kind: 'error'; message: string }).message).toContain('没有界面在听')
  })
})

describe('界面请求流（进程内广播）', () => {
  it('发布无订阅者返回 false；有订阅者收到、退订后不再收', () => {
    const 流 = 界面请求流()
    expect(流.发布({ requestId: 'c1', 会话: '/s/a.jsonl', path: '/p/a.ts', at: 't' })).toBe(false)
    const 收到: unknown[] = []
    const 退订 = 流.订阅((r: unknown) => 收到.push(r))
    expect(流.发布({ requestId: 'c2', 会话: '/s/a.jsonl', path: '/p/a.ts', at: 't' })).toBe(true)
    expect(收到).toHaveLength(1)
    退订()
    expect(流.发布({ requestId: 'c3', 会话: '/s/a.jsonl', path: '/p/a.ts', at: 't' })).toBe(false)
  })
})

describe('open_file 的 dispatch 接线（issue #89）', () => {
  it('★ 真 runner：工具调用 → 界面请求流收到「带会话路径 + toolCallId」的请求', async () => {
    const { Context } = await import('@daluo/cordis')
    const { AgentRunner } = await import('../../../src/agent/runner.ts')
    const { LlmClient } = await import('../../../src/llm/client.ts')
    const { openFileTool: 工具 } = await import('../../../src/agent/tools/open-file.ts')
    const { writeFile } = await import('node:fs/promises')
    const dir = await tempDir()
    const 文件 = join(dir, 'a.ts')
    await writeFile(文件, 'x\n', 'utf8')
    const logFile = join(dir, 's.jsonl')
    界面请求流().reset()
    const 收到: { 会话?: string; requestId?: string; path?: string; line?: number }[] = []
    const 退订 = 界面请求流().订阅((r) => 收到.push(r as unknown as typeof 收到[number]))
    try {
      let 次 = 0
      const fetchMock = (async (_url: unknown, init?: { body?: unknown }) => {
        const req = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string }[] }
        const msgs = req.messages ?? []
        if (msgs[0]?.role !== 'system') return fake({ content: '[]' })
        次 += 1
        if (次 === 1) {
          return fake({ toolCalls: [{ id: 'call_open_1', name: 'open_file', arguments: JSON.stringify({ path: 文件, line: 2 }) }] })
        }
        return fake({ content: '好了' })
      }) as unknown as typeof fetch
      const 响应 = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 })
      function fake(r: { content?: string; toolCalls?: { id: string; name: string; arguments: string }[] }): Response {
        return 响应({
          choices: [{
            index: 0, finish_reason: r.toolCalls === undefined ? 'stop' : 'tool_calls',
            message: {
              role: 'assistant', content: r.content ?? null,
              ...(r.toolCalls === undefined ? {} : { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }),
            },
          }],
        })
      }
      const decision = new Context()
      await new AgentRunner().run({
        prompt: '打开文件', sessionId: 's1', logFile,
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
        decision, tools: [工具], env: { cwd: dir }, requireGoalCompletion: false,
      })
      await decision.fiber.dispose()
      expect(收到).toHaveLength(1)
      expect(收到[0]?.path).toBe(文件)
      expect(收到[0]?.line).toBe(2)
      expect(收到[0]?.requestId).toBe('call_open_1')
      expect(String(收到[0]?.会话)).toContain('s.jsonl')
    } finally {
      退订()
      界面请求流().reset()
    }
  }, 120_000)
})
