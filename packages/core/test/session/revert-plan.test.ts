import { execFile } from 'node:child_process'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { editTool } from '../../src/agent/tools/edit.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { planRevert, planRevertAnchors } from '../../src/session/revert.ts'

/**
 * **回退计划的事先可查**（`G3-44`，`spec/workspace-rewind.md` 演进「事先可查」）。
 *
 * 此前用户**只能按下去才知道**能不能回 —— 越界 / 落在回合中间 / 快照缺失都是**抛错**。
 * 这一片给一份**只读**的计划（本仓的三态：`boundary` / `mid-turn` / `out-of-range`；
 * 上游的 `covered_by_compact` 在本仓**不可达**：真相 append-only、压缩只改投影，见 spec）。
 */
const run = promisify(execFile)
const dirs: string[] = []
async function tempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-rplan-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let n = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(n, responses.length - 1)]!
    n += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) } : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

async function 跑一轮改文件(cwd: string, logFile: string, from: string, to: string, prompt: string): Promise<void> {
  const target = join(cwd, 'a.txt')
  const llm = sequencedLlm([
    { toolCalls: [call(`r-${from}`, 'read_file', { path: target })] },
    { toolCalls: [call(`e-${from}`, 'edit', { path: target, old_string: from, new_string: to })] },
    { content: '改好了' },
  ])
  await new AgentRunner().run({ prompt, sessionId: 's1', logFile, llm, decision: new Context(), tools: [readFileTool, editTool], env: { cwd } })
}

describe('planRevert：只读地答「能不能回、文件侧会怎样」', () => {
  it('★ 合法锚点 + 有后继快照 ⇒ boundary / restore-to-checkpoint（带快照与它的会话位置）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')

    const anchors = await planRevertAnchors({ sourceFile: logFile, cwd })
    const 可回 = anchors.filter((a) => a.status === 'boundary')
    expect(可回.length, '至少有一个合法锚点').toBeGreaterThan(0)
    // 取一个「之后有快照」的锚点：它必须给出 restore-to-checkpoint 与快照信息
    const 有计划 = 可回.find((a) => a.strategy === 'restore-to-checkpoint')
    expect(有计划, '改过文件的会话必有 restore-to-checkpoint 锚点').toBeDefined()
    expect(有计划!.checkpoint?.hash).toMatch(/^[0-9a-f]{8,}$/)
    expect(有计划!.detail).toContain('恢复到快照')
  })

  it('★ 中间态：越界 / 落在回合中间都给**闭集状态**而不是抛错（mid-turn 附最近合法锚点）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')

    expect((await planRevert({ sourceFile: logFile, toSeq: 9999, cwd })).status).toBe('out-of-range')
    expect((await planRevert({ sourceFile: logFile, toSeq: 0, cwd })).status).toBe('out-of-range')

    const anchors = await planRevertAnchors({ sourceFile: logFile, cwd })
    const 中段 = anchors.find((a) => a.status === 'mid-turn')
    expect(中段, '工具调用那一轮中间必有非锚点 seq').toBeDefined()
    expect(中段!.detail).toContain('回合中间')
    expect(中段!.nearestAnchor, '给最近的合法锚点，直接改 --to 就能用').toBeDefined()
  })

  it('★ 影子快照不可用 ⇒ boundary / shadow-unavailable（能回对话，但**文件不动**要说清）', async () => {
    const cwd = await tempRepo()
    const logFile = join(cwd, 's.jsonl')
    // 一轮**没有工具调用**的会话 ⇒ 从没打过点 ⇒ 影子仓库根本不存在（`listCheckpoints` 会 `ok:false`）
    await new AgentRunner().run({
      prompt: '只是聊一句', sessionId: 's1', logFile, llm: sequencedLlm([{ content: '好' }]),
      decision: new Context(), tools: [], env: { cwd },
    })
    const 可回 = (await planRevertAnchors({ sourceFile: logFile, cwd })).filter((a) => a.status === 'boundary')
    expect(可回.length).toBeGreaterThan(0)
    expect(可回.every((a) => a.strategy === 'shadow-unavailable'), '一律如实报「影子快照不可用」').toBe(true)
    expect(可回[0]!.detail).toContain('文件不动')
  })

  it('★ 只读：查计划**不造任何文件**（同目录下的文件清单前后逐字相同）', async () => {
    const cwd = await tempRepo()
    await run('git', ['init', '-q'], { cwd })
    const logFile = join(cwd, 's.jsonl')
    await writeFile(join(cwd, 'a.txt'), 'v1', 'utf8')
    await 跑一轮改文件(cwd, logFile, 'v1', 'v2', '把 v1 改成 v2')
    const 前 = (await readdir(cwd)).sort()
    await planRevert({ sourceFile: logFile, toSeq: 1, cwd })
    await planRevertAnchors({ sourceFile: logFile, cwd })
    expect((await readdir(cwd)).sort(), '查计划不该造会话文件 / 不该动工作区').toEqual(前)
  })
})
