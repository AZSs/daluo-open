import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { editTool, readFileTool } from '../../src/agent/tools/index.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'

/**
 * 外部文件改动提醒的**接线**（GitHub issue #90）：真 `AgentRunner` + 真 `read_file`/`edit`。
 *
 * 场景（一轮对话内构造出「读后被外部改」）：
 * ① 读 `a.txt`（基线建立）；
 * ② 下一次请求前（fetch mock 里）把 `a.txt` 改成新内容，顺便读 `b.txt` 让工具循环继续；
 * ③ 再下一次请求前 ⇒ 应注入一条 `context/injected` 提醒；
 * ④ 模型据此 `edit a.txt` ⇒ **必须放行**（提醒已刷新基线；否则会拿到「文件已变化，请先重新 read_file」）。
 */
const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-fcr-run-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

describe('外部文件改动提醒的接线（issue #90）', () => {
  it('★ 读后被外部改 ⇒ 下一轮一条提醒；随后 edit 不被陈旧门拒', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'a.txt')
    const 其它 = join(dir, 'b.txt')
    await writeFile(文件, 'v1\n第二行\n', 'utf8')
    await writeFile(其它, 'b\n', 'utf8')
    const logFile = join(dir, 's.jsonl')

    let 次 = 0
    const fetchMock = (async (_url: unknown, init?: { body?: unknown }) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content?: unknown }[] }
      const msgs = req.messages ?? []
      // 旁路消费者（记忆提取等）首条不是 system：回合法空结果、不动脚本
      if (msgs[0]?.role !== 'system') {
        return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }] }), { status: 200 })
      }
      次 += 1
      const 响应 = (toolCalls: LlmToolCall[] | null, content: string | null = null): Response =>
        new Response(JSON.stringify({
          choices: [{
            index: 0, finish_reason: toolCalls === null ? 'stop' : 'tool_calls',
            message: {
              role: 'assistant',
              content,
              ...(toolCalls === null
                ? {}
                : { tool_calls: toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }),
            },
          }],
        }), { status: 200 })
      if (次 === 1) return 响应([call('r1', 'read_file', { path: 文件 })])
      if (次 === 2) {
        // **外部改动**发生在第 2 次请求的发送过程中（request-step 已经扫过）⇒ 下一次请求前才可见。
        await writeFile(文件, 'v2 外部改的\n第二行\n', 'utf8')
        return 响应([call('r2', 'read_file', { path: 其它 })])
      }
      if (次 === 3) return 响应([call('e1', 'edit', { path: 文件, old_string: 'v2 外部改的', new_string: 'v2 已编辑' })])
      return 响应(null, '完成')
    }) as unknown as typeof fetch

    const decision = new Context()
    await new AgentRunner().run({
      prompt: '读一下再改',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock),
      decision,
      tools: [readFileTool, editTool],
      env: { cwd: dir },
      requireGoalCompletion: false,
    })
    await decision.fiber.dispose()

    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected')
      .map((e) => (e as { content?: string }).content ?? '')
      .filter((t) => t.includes('外部文件变动'))
    expect(注入, '一条提醒').toHaveLength(1)
    expect(注入[0]).toContain('a.txt')
    expect(注入[0]).toContain('2 外部改的')
    expect(注入[0], '带当前行号').toMatch(/\b1\|/)

    const 日志文本 = JSON.stringify(log.snapshot())
    expect(日志文本, 'edit 不该被陈旧门拒').not.toContain('文件已变化（读后 mtime 更新）')
    expect(await readFile(文件, 'utf8'), 'edit 真的落在新内容上').toBe('v2 已编辑\n第二行\n')
  }, 120_000)
})
