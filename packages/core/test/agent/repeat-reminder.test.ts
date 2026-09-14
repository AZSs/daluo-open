import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  DEFAULT_CLASS_WARN,
  RepeatCallTracker,
  canonicalize,
  classOf,
  validateThresholds,
} from '../../src/agent/repeat-reminder.ts'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'
import { readFileTool } from '../../src/agent/tools/index.ts'

/** 重复工具调用提醒（spec/repeat-reminder，对齐 dsh）：连续相同调用 → 逐级提醒，不否决。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-repeat-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('canonicalize（规范化：深层 key-sort）', () => {
  it('仅属性顺序不同的参数规范化后一致；嵌套同样生效', () => {
    expect(canonicalize({ a: 1, b: 2 })).toBe(canonicalize({ b: 2, a: 1 }))
    expect(canonicalize({ x: { p: 1, q: 2 } })).toBe(canonicalize({ x: { q: 2, p: 1 } }))
    expect(canonicalize({ a: 1 })).not.toBe(canonicalize({ a: 2 })) // 值不同 → 不同
  })
})

describe('validateThresholds（fail loud）', () => {
  it('空/非整数/<2/重复 → throw；合法 → 升序归一', () => {
    expect(() => validateThresholds([])).toThrow()
    expect(() => validateThresholds([3.5])).toThrow()
    expect(() => validateThresholds([1])).toThrow()
    expect(() => validateThresholds([3, 3])).toThrow()
    expect(validateThresholds([8, 3, 5])).toEqual([3, 5, 8])
  })
})

describe('RepeatCallTracker', () => {
  it('连续相同调用达阈值 → gentle（thresholds[0]）再 detailed', () => {
    const t = new RepeatCallTracker({ thresholds: [3, 5] })
    expect(t.observe('read_file', { path: '/a' })).toBeUndefined() // 1
    expect(t.observe('read_file', { path: '/a' })).toBeUndefined() // 2
    const gentle = t.observe('read_file', { path: '/a' }) // 3 → gentle
    expect(gentle).toContain('重复调用同一个工具')
    expect(t.observe('read_file', { path: '/a' })).toBeUndefined() // 4
    const detailed = t.observe('read_file', { path: '/a' }) // 5 → detailed
    expect(detailed).toContain('consecutive_calls: 5')
    expect(detailed).toContain('read_file')
  })

  it('参数不同 / 工具不同 → 链重置（不误报）', () => {
    const t = new RepeatCallTracker({ thresholds: [3] })
    t.observe('read_file', { path: '/a' })
    t.observe('read_file', { path: '/a' })
    expect(t.observe('read_file', { path: '/b' })).toBeUndefined() // 参数不同 → count 重置为 1
    expect(t.observe('read_file', { path: '/b' })).toBeUndefined() // 2
    expect(t.observe('read_file', { path: '/b' })).toContain('重复') // 3 → 命中
  })

  it('参数属性顺序不同 → 仍算同一链（规范化）', () => {
    const t = new RepeatCallTracker({ thresholds: [2] })
    t.observe('bash', { command: 'ls', cwd: '/w' })
    expect(t.observe('bash', { cwd: '/w', command: 'ls' })).toContain('重复') // 顺序不同仍算同一链
  })

  it('exclude → 透明（既不计数也不重置）；reset → 清链', () => {
    const t = new RepeatCallTracker({ thresholds: [2], exclude: ['todo_write'] })
    expect(t.observe('todo_write', {})).toBeUndefined() // 透明
    t.observe('read_file', { path: '/a' })
    expect(t.observe('todo_write', {})).toBeUndefined() // 透明：不重置链
    expect(t.observe('read_file', { path: '/a' })).toContain('重复') // 链仍延续 → 命中

    const t2 = new RepeatCallTracker({ thresholds: [2] })
    t2.observe('read_file', { path: '/a' })
    t2.reset() // 用户介入
    expect(t2.observe('read_file', { path: '/a' })).toBeUndefined() // 重置后 count=1
  })

  it('include 限定：不匹配的工具透明', () => {
    const t = new RepeatCallTracker({ thresholds: [2], include: ['read_*'] })
    expect(t.observe('bash', { c: 1 })).toBeUndefined()
    expect(t.observe('bash', { c: 1 })).toBeUndefined() // 不在 include → 透明
    t.observe('read_file', { p: 1 })
    expect(t.observe('read_file', { p: 1 })).toContain('重复')
  })

  it('detailed 参数预览截断 + 省略量标注', () => {
    const t = new RepeatCallTracker({ thresholds: [2, 3], argumentsPreviewChars: 10 })
    t.observe('write_file', { content: 'x'.repeat(100) }) // 1
    t.observe('write_file', { content: 'x'.repeat(100) }) // 2 → gentle（thresholds[0]）
    const detailed = t.observe('write_file', { content: 'x'.repeat(100) }) // 3 → detailed
    expect(detailed).toContain('more chars')
  })
})

describe('run 集成（命中提醒注入下一轮 request，不否决执行）', () => {
  it('连续 3 次相同 read_file → 第 4 轮 request 含 repeat-reminder，工具仍正常执行', async () => {
    const dir = await tempDir()
    const target = join(dir, 'data.txt')
    await writeFile(target, 'DATA', 'utf8')

    // 4 轮工具调用（相同参数）+ 最终文本；第 3 次调用执行后（第 4 轮 request）应带提醒
    const call: LlmToolCall = { id: 'c', type: 'function' as const, name: 'read_file', arguments: JSON.stringify({ path: target }) }
    let callCount = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      callCount += 1
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: string | null }[] }
      const n = callCount
      if (n <= 3) {
        // 前 3 轮：反复要求同一调用（第 3 次执行时链达阈值 → 提醒入 pending）
        return new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `c${n}`, type: 'function', function: { name: call.name, arguments: call.arguments } }] } }],
        }), { status: 200 })
      }
      // 第 4 轮 request（第 3 次相同调用执行后）：应已注入提醒
      const hasReminder = body.messages.some((m) => typeof m.content === 'string' && m.content.includes('[context:repeat-reminder]'))
      expect(hasReminder).toBe(true)
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '已停止重复' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const decision = new Context()

    const runner = new AgentRunner()
    const result = await runner.run({ prompt: '反复读同一文件', sessionId: 's1', logFile: join(dir, 's.jsonl'), llm, decision, tools: [readFileTool] })

    expect(result.reply).toBe('已停止重复')
    // 工具仍正常执行（不否决）
    expect(callCount).toBe(4)
    await decision.fiber.dispose()
  })
})

describe('classOf（类指纹，spec/repeat-reminder.md 决策 9）', () => {
  it('shell 工具取命令首个 token：不同参数的同类命令 → 同一 class', () => {
    expect(classOf('bash', { command: 'rm -rf /tmp/a' })).toBe('bash:rm')
    expect(classOf('bash', { command: 'rm -rf /tmp/b' })).toBe('bash:rm')
    expect(classOf('bash', { command: 'grep -rn foo src' })).toBe('bash:grep')
    expect(classOf('bash', { command: 'rm -rf /tmp/a' })).not.toBe(classOf('bash', { command: 'grep x' }))
  })

  it('带目录前缀归一（取 basename）', () => {
    expect(classOf('bash', { command: '/usr/bin/grep -n x' })).toBe('bash:grep')
    expect(classOf('bash', { command: '  node   test.mjs  ' })).toBe('bash:node')
  })

  it('非 shell 工具 / 无 command → 工具名本身', () => {
    expect(classOf('read_file', { path: '/a/b.ts' })).toBe('read_file')
    expect(classOf('read_file', { path: '/c/d.ts' })).toBe('read_file')
    expect(classOf('bash', {})).toBe('bash')
    expect(classOf('bash', { command: '   ' })).toBe('bash')
  })
})

describe('lastClassChain（类链与 exact 链独立）', () => {
  it('同工具变参连调 → class 递增；换工具 → 重置', () => {
    const t = new RepeatCallTracker()
    expect(t.lastClassChain()).toBeUndefined()
    t.observe('bash', { command: 'rm -rf /tmp/a' })
    t.observe('bash', { command: 'rm -rf /tmp/b' })
    t.observe('bash', { command: 'rm -rf /tmp/c' })
    expect(t.lastClassChain()).toEqual({ className: 'bash:rm', toolName: 'bash', count: 3 })
    expect(t.lastChain()).toEqual({ toolName: 'bash', count: 1 }) // exact 链被变参打断 → 仍独立正确
    t.observe('read_file', { path: '/x.ts' })
    expect(t.lastClassChain()).toEqual({ className: 'read_file', toolName: 'read_file', count: 1 })
  })

  it('class 档达阈值 → 产出 class 提醒（点名工具 + 类 + 次数）', () => {
    const t = new RepeatCallTracker()
    let reminder: string | undefined
    for (let i = 0; i < DEFAULT_CLASS_WARN; i++) {
      reminder = t.observe('bash', { command: `rm -rf /tmp/d${i}` })
    }
    expect(reminder).toBeDefined()
    expect(reminder).toContain('bash:rm')
    expect(reminder).toContain(String(DEFAULT_CLASS_WARN))
  })

  it('classWarn 非法值 → 构造时 fail loud', () => {
    expect(() => new RepeatCallTracker({ classWarnThreshold: 1 })).toThrow(/classWarn/)
    expect(() => new RepeatCallTracker({ classWarnThreshold: 2.5 })).toThrow(/classWarn/)
  })
})
