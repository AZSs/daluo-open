import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../packages/core/src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../packages/core/src/llm/client.ts'
import { EventLog } from '../../packages/core/src/session/event-log.ts'
import { setPeersDir } from '../../packages/core/src/agent/team/peer.ts'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  setPeersDir(undefined)
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]) {
  let n = 0
  const fetchMock = async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content: r.content ?? null, ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}) },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm }
}
const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall => ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('r2 探针 14：落盘 stub 是否含全文', () => {
  it('V1 读回 persisted 文件', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'r2-v1-'))
    dirs.push(dir)
    setPeersDir(join(dir, 'peers'))
    const logFile = join(dir, 'lead.jsonl')
    const big = 'X'.repeat(60_000)
    const { llm } = sequencedLlm([
      { toolCalls: [call('c1', 'spawn_teammate', { name: 'big', prompt: 'p' })] },
      { content: big },
      { content: '汇总' },
    ])
    const d = new Context()
    await new AgentRunner().run({
      prompt: 'p', sessionId: 'l', logFile, llm, decision: d, enableTeam: true,
      toolResultsDir: join(dir, 'results'),
    })
    const log = await EventLog.restore(logFile)
    const out = String((log.snapshot().find((e) => e.type === 'tool/result') as { output: unknown }).output)
    const m = out.match(/saved to: (\S+)/)
    console.log('V1 stub 文件', m?.[1])
    const c = await readFile(m![1]!, 'utf8')
    console.log('V1 落盘文件大小', (await stat(m![1]!)).size, '含 X*30000 =', c.includes('X'.repeat(30_000)))
    console.log('V1 文件是否含成员全程（"已创建成员 big"）', c.includes('已创建成员 big'))
    await d.fiber.dispose()
  })
})
