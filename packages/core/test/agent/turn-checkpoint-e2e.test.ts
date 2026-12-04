import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { bashTool } from '../../src/agent/tools/index.ts'
import { listCheckpoints } from '../../src/workspace/snapshot.ts'
import { 重置回合起点记录 } from '../../src/workspace/mutation-checkpoint.ts'

/**
 * **轮起点打点在真 dispatch 里的接线**（`spec/web-turn-changes.md` 演进节）。
 *
 * 这条判据钉的是「卡为什么以前为空」的那个机制：`#seq=` 点只在**文件类工具**前打，
 * 所以一轮只用 bash（含子代理内部的 bash）时，影子仓库里一条点都没有 ⇒ 服务端算不出基线 ⇒ 无卡。
 * 轮起点点**与工具种类无关**：只要这一轮跑过工具，第一个批之前就会留下 `#turn=`。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-turn-e2e-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function' as const, name, arguments: JSON.stringify(args) })

describe('轮起点打点：走真 dispatch（bash 独占的一轮也算）', () => {
  beforeEach(() => {
    重置回合起点记录()
  })

  it('★ 一轮只会 bash（零文件类工具）⇒ 仍有 `#turn=` 轮起点，且位置 = 发起该轮的用户消息 seq', async () => {
    const cwd = await tempDir()
    const logFile = join(cwd, 's.jsonl')
    const llm = sequencedLlm([
      // `cwd` 必须显式给：不给就跑在**进程** cwd（= 本仓），测试文件会掉进主仓根目录
      { toolCalls: [call('c0', 'bash', { command: 'printf "hi\\n" > made.md', cwd })] },
      { content: '跑完了' },
    ])
    await new AgentRunner().run({
      prompt: '用 bash 写个文件', sessionId: 's1', logFile, llm, decision: new Context(), tools: [bashTool], env: { cwd },
    })

    // ① bash 真的跑了（不是打了个空点）
    expect(await readFile(join(cwd, 'made.md'), 'utf8')).toBe('hi\n')

    // ② 这一轮的用户消息 seq（轮起点的 turn 必须等于它，服务端才对齐得上）
    const log = await EventLog.restore(logFile)
    const 用户seq = log.snapshot().find((e) => e.type === 'message/user')?.seq
    expect(typeof 用户seq).toBe('number')

    const 列 = await listCheckpoints({ cwd, limit: 20, 库: 'turn' })
    expect(列.ok).toBe(true)
    const 起点们 = 列.checkpoints.filter((cp) => cp.turn !== undefined)
    expect(起点们).toHaveLength(1)
    expect(起点们[0]?.turn).toBe(用户seq)

    // ③ ★ 这正是「卡以前为空」的机制证据：零文件类工具 ⇒ 一条 `#seq=` 点都没有
    expect(列.checkpoints.filter((cp) => cp.seq !== undefined)).toEqual([])
  })
})
