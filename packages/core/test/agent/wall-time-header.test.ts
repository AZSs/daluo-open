import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool, readFileTool } from '../../src/agent/tools/index.ts'
import { 加耗时头, 要耗时头 } from '../../src/agent/tool-dispatch.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'

/**
 * 模型可见的**耗时头**（`G2-63`，spec/tool-registry.md 演进节）。
 *
 * 判据钉三句：①真花时间的工具**带**上一行的耗时（真跑 `sleep`，数值与真等的时间对得上）；
 * ②廉价本地读**不带**（不为刷屏而加）；③被拒/报错/后置拦截**不带**（那些不是「执行花了多久」）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-wall-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

function 脚本Llm(responses: { content?: string; toolCalls?: LlmToolCall[] }[]): LlmClient {
  let i = 0
  const fetchMock = (async () => {
    const r = responses[Math.min(i, responses.length - 1)]!
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: r.toolCalls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant', content: r.content ?? null,
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

async function 跑一轮(工具: Parameters<typeof 脚本Llm>[0], tools: Parameters<AgentRunner['run']>[0]['tools'], cwd: string): Promise<Map<string, unknown>> {
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({ cwd, forbiddenCommands: ['rm -rf /'], enableBashSandbox: false }))
  const logFile = join(cwd, 's.jsonl')
  await new AgentRunner().run({
    prompt: '跑一遍', sessionId: 's1', logFile, llm: 脚本Llm(工具), decision, tools, env: { cwd }, requireGoalCompletion: false,
  })
  const log = await EventLog.restore(logFile)
  const m = new Map<string, unknown>()
  for (const e of log.snapshot()) if (e.type === 'tool/result') m.set(e.toolCallId, e.output)
  await decision.fiber.dispose()
  return m
}

describe('耗时头（G2-63）', () => {
  it('★ 白名单口径（纯函数）：shell / 终端 / 外部 / MCP / 编排三件 ⇒ 加；廉价本地读 ⇒ 不加', () => {
    const m = (over: Partial<ToolMetadata>): ToolMetadata => over as ToolMetadata
    expect(要耗时头('bash', m({ shell: true }))).toBe(true)
    expect(要耗时头('terminal', m({ interactiveShell: true }))).toBe(true)
    expect(要耗时头('web_fetch', m({ external: true }))).toBe(true)
    expect(要耗时头('mcp__x__y', m({}))).toBe(true)
    expect(要耗时头('subagent', m({ capability: 'subagent' }))).toBe(true)
    expect(要耗时头('workflow', m({ capability: 'workflow' }))).toBe(true)
    expect(要耗时头('task_report', m({ capability: 'team' }))).toBe(true)
    expect(要耗时头('read_file', m({ readOnly: true })), '廉价本地读不该刷屏').toBe(false)
    expect(要耗时头('grep', m({ readOnly: true, shell: false }))).toBe(false)
    expect(要耗时头('write_file', m({ readOnly: false }))).toBe(false)
  })

  it('★ 对象结果不加（结构化载荷不该被塞一行）；毫秒缺省不加', () => {
    expect(加耗时头({ a: 1 }, 120)).toEqual({ a: 1 })
    expect(加耗时头('正文', undefined)).toBe('正文')
    expect(加耗时头('正文', 120)).toBe('[耗时 0.1s]\n正文')
  })

  it.skipIf(!有可用POSIX壳()) ('★ 真跑：bash 的正文带上一行耗时，数值与真等的时间对得上', async () => {
    const dir = await tempDir()
    const 结果 = await 跑一轮(
      [{ toolCalls: [call('b1', 'bash', { command: 'sleep 0.4; echo 完事' })] }, { content: '好' }],
      [bashTool],
      dir,
    )
    const 正文 = String(结果.get('b1'))
    const m = /^\[耗时 (\d+(?:\.\d+)?)s\]\n/.exec(正文)
    expect(m, `正文该以耗时头开头：${正文.slice(0, 40)}`).not.toBeNull()
    expect(Number(m![1]), '真等了 0.4s，头里的数不该明显偏小').toBeGreaterThanOrEqual(0.3)
    expect(正文).toContain('完事')
  })

  it('★ 廉价本地读不带；被拒的调用也不带（拒绝不是「执行花了多久」）', async () => {
    const dir = await tempDir()
    const 文件 = join(dir, 'a.txt')
    await writeFile(文件, 'AAA\n', 'utf8')
    const 结果 = await 跑一轮(
      [
        { toolCalls: [call('r1', 'read_file', { path: 文件 })] },
        { toolCalls: [call('b1', 'bash', { command: 'rm -rf /' })] },
        { content: '好' },
      ],
      [readFileTool, bashTool],
      dir,
    )
    expect(String(结果.get('r1')), 'read_file 是廉价本地读').not.toContain('[耗时')
    const 拒 = JSON.stringify(结果.get('b1'))
    expect(拒, '被禁命令拒了 —— 里头不该有耗时头').toContain('被策略禁止')
    expect(拒).not.toContain('[耗时')
  })
})
