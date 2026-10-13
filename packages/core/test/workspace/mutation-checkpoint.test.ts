import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { editTool } from '../../src/agent/tools/edit.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { shadowGitDirOf } from '../../src/session/project-paths.ts'
import { SIDE_CHANNEL_WARN_MARK } from '../../src/session/storage/side-channel.ts'
import { checkpointBeforeMutation, mutationPaths, snapshotEnabled } from '../../src/workspace/mutation-checkpoint.ts'

/**
 * 文件变更**前**的自动打点（`spec/workspace-rewind.md`；P0-8 第二片）。
 * 判据的核心是**语义**：快照必须含**变更前**的内容——否则「改坏了回退」无从谈起。
 */

const run = promisify(execFile)
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cp-'))
  dirs.push(dir)
  return dir
}
// 清理要**带重试**：本仓记过一次同族抖动（`TODO.md`：临时仓库清理与未退出的 git 进程竞态
// `ENOTEMPTY …/.git/ai`，`46c02f9` 修过）。本文件在临时目录里跑**真 git**，同一竞态面又回来了——
// 退避重试是既有修法（`rm` 的 `maxRetries`/`retryDelay`），不掩盖真失败（重试耗尽仍会抛）。
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

/** mock LLM（与 tool-loop.test.ts 同款）：先回 tool_calls，再回最终文本。 */
function sequencedLlm(responses: { content?: string | null; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const r = responses[Math.min(callCount, responses.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0,
        finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: r.content ?? null,
          ...(r.toolCalls ? { reasoning_content: '测试工具调用思考' } : {}),
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'deepseek-v4-flash' }, fetchMock as unknown as typeof fetch)
}

describe('自动打点：开关与路径（单元）', () => {
  it('缺省开；DALUO_SNAPSHOT=off 才关（与 DALUO_SEARCH_INDEX 同款口径）', () => {
    expect(snapshotEnabled({})).toBe(true)
    expect(snapshotEnabled({ DALUO_SNAPSHOT: 'on' })).toBe(true)
    expect(snapshotEnabled({ DALUO_SNAPSHOT: 'off' })).toBe(false)
    expect(snapshotEnabled({ DALUO_SNAPSHOT: ' OFF ' })).toBe(false)
  })

  it('路径口径：write/edit 取 path，multiedit 取 paths[]；非文件类工具为空（防把命令当路径）', () => {
    expect(mutationPaths('write_file', { path: '/a.txt' })).toEqual(['/a.txt'])
    expect(mutationPaths('edit', { path: '/a.txt', old_string: 'x' })).toEqual(['/a.txt'])
    expect(mutationPaths('multiedit', { paths: ['/a.txt', '/b.txt'] })).toEqual(['/a.txt', '/b.txt'])
    expect(mutationPaths('bash', { command: 'rm -rf x' })).toEqual([])
    expect(mutationPaths('read_file', { path: '/a.txt' })).toEqual([])
  })

  it('无 cwd / 关了 / 非文件类工具 → undefined（静默 no-op，不是错误）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'v1', 'utf8')
    const pending = [{ toolName: 'edit', input: { path: join(dir, 'a.txt') } }]

    expect(await checkpointBeforeMutation({ cwd: undefined, env: {}, pending })).toBeUndefined()
    expect(await checkpointBeforeMutation({ cwd: dir, env: { DALUO_SNAPSHOT: 'off' }, pending })).toBeUndefined()
    expect(await checkpointBeforeMutation({ cwd: dir, env: {}, pending: [{ toolName: 'bash', input: { command: 'x' } }] })).toBeUndefined()
    // 一次都没打点 ⇒ 影子仓库都没建出来（no-op 不留痕）
    await expect(readFile(join(shadowGitDirOf(dir), 'HEAD'), 'utf8')).rejects.toThrow()
  })
})

describe('自动打点：走真 dispatch 路径（端到端）', () => {
  it('★ 快照含**变更前**内容——回退到它就能撤销这次改动', async () => {
    const cwd = await tempDir()
    const target = join(cwd, 'a.txt')
    await writeFile(target, 'v1', 'utf8') // 变更前
    const logFile = join(cwd, 's.jsonl')
    const llm = sequencedLlm([
      // edit 有 read-first 门（spec/edit-tool.md）：先读一次才放行——这本身也是这条端到端判据的一部分
      { toolCalls: [{ id: 'c0', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { toolCalls: [{ id: 'c1', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: target, old_string: 'v1', new_string: 'v2-改坏了' }) }] },
      { content: '改好了' },
    ])
    const decision = new Context()

    const runner = new AgentRunner()
    await runner.run({
      prompt: '把 a.txt 里的 v1 改成 v2-改坏了',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      tools: [readFileTool, editTool],
      env: { cwd }, // ← 快照 cwd 的来源（StepContext.workspace.cwd 由它而来）
    })

    // 改写确实发生了
    expect(await readFile(target, 'utf8')).toBe('v2-改坏了')

    // ★ 影子快照里的 a.txt 是**变更前**那份
    const { stdout } = await run('git', [`--git-dir=${shadowGitDirOf(cwd)}`, 'show', 'HEAD:a.txt'], { cwd })
    expect(stdout).toBe('v1')
  })

  it('DALUO_SNAPSHOT=off → 不打点（开关真生效，且不影响工具本身）', async () => {
    const cwd = await tempDir()
    const target = join(cwd, 'a.txt')
    await writeFile(target, 'v1', 'utf8')
    const logFile = join(cwd, 's.jsonl')
    const llm = sequencedLlm([
      { toolCalls: [{ id: 'c0', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }] },
      { toolCalls: [{ id: 'c1', type: 'function' as const, name: 'edit', arguments: JSON.stringify({ path: target, old_string: 'v1', new_string: 'v2' }) }] },
      { content: '好了' },
    ])

    const prev = process.env['DALUO_SNAPSHOT']
    process.env['DALUO_SNAPSHOT'] = 'off'
    try {
      await new AgentRunner().run({
        prompt: '改 a.txt', sessionId: 's1', logFile, llm, decision: new Context(), tools: [readFileTool, editTool], env: { cwd },
      })
    } finally {
      if (prev === undefined) delete process.env['DALUO_SNAPSHOT']
      else process.env['DALUO_SNAPSHOT'] = prev
    }

    expect(await readFile(target, 'utf8')).toBe('v2') // 工具照常改了文件
    await expect(readFile(join(shadowGitDirOf(cwd), 'HEAD'), 'utf8')).rejects.toThrow() // ★ 但没打点
  })
})

describe('打点失败必须出声（硬约束④后半）', () => {
  it('★ 失败 ⇒ 恰一条 [side-channel] 出声；成功 ⇒ 不吵', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.txt'), 'v1', 'utf8')
    const pending = [{ toolName: 'edit', input: { path: 'a.txt' } }]
    const 消息: string[] = []

    // 正控：正常目录 ⇒ 打点成功，一条 warn 都不该有（不吵）
    const 成 = await checkpointBeforeMutation({ cwd: dir, env: {}, pending, warn: (m) => 消息.push(m) })
    expect(成?.ok).toBe(true)
    expect(消息).toEqual([])

    // ★ 造失败：cwd 指向一个**文件**（不是目录）⇒ 影子仓库的 mkdir 必失败 ⇒ ok:false。
    // 这种失败修前**完全无声**（dispatch step 丢弃返回值）—— 正是硬约束③那句话的另一种形态。
    const 败 = await checkpointBeforeMutation({ cwd: join(dir, 'a.txt'), env: {}, pending, warn: (m) => 消息.push(m) })
    expect(败?.ok).toBe(false)
    expect(消息).toHaveLength(1) // ★ 恰一条：不多（不重复吵）不少（不静默）
    expect(消息[0]).toContain(SIDE_CHANNEL_WARN_MARK)
    expect(消息[0]).toContain('自动打点')
  })
})
