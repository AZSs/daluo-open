import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import {
  DEFAULT_CLASS_WARN,
  RepeatCallTracker,
  WAIT_NOTICE,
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

  it('★ 决策 9.2：跳过 `cd <路径> &&` 包装前缀（真跑 16/17 条 bash 都是这个写法）', () => {
    // 下面这些命令**逐字取自真跑 trace**（.scratch/plan-probe2），首 token 全是 cd
    const real = [
      'cd /x/src && git log --oneline -5 2>&1 | head -20; git status --short',
      'cd /x/src && grep -rn --include=*.ts "code.?mode" packages',
      'cd /x/src && ls -a | head; echo "--- registry tests"',
      'cd /x/src && sed -n \'330,380p\' packages/codemode/codemode.md',
      'cd /x/src && cat bunfig.toml',
      'cd /x/src && bun test packages/opencode/test/tool/registry.test.ts',
    ]
    const classes = real.map((c) => classOf('bash', { command: c }))
    expect(classes).toEqual([
      'bash:git', 'bash:grep', 'bash:ls', 'bash:sed', 'bash:cat', 'bash:bun',
    ])
    // 关键性质：不该全归成 bash:cd（否则 16 连就误熔断）
    expect(new Set(classes).size).toBe(classes.length)
  })

  it('包装前缀连发 16 次**不该**同链（真跑误报的回归）；同 program 才同链', () => {
    const shell = { shell: true } as const
    const t = new RepeatCallTracker()
    for (let i = 0; i < 16; i++) t.observe('bash', { command: `cd /work${i} && ls -a` }, shell)
    expect(t.lastClassChain()).toEqual({ className: 'bash:ls', toolName: 'bash', count: 16 }) // 真同类 → 仍会熔断（这是想要的）
    const t2 = new RepeatCallTracker()
    for (let i = 0; i < 16; i++) t2.observe('bash', { command: `cd /work && node test${i}.mjs` }, shell)
    expect(t2.lastClassChain()?.className).toBe('bash:node')
  })

  it('取不到可信 program → undefined（透明，宁可漏判不可误停）', () => {
    expect(classOf('bash', { command: 'cd /x &&' })).toBeUndefined()
    expect(classOf('bash', { command: 'FOO=1 BAR=2' })).toBeUndefined()
    expect(classOf('bash', { command: '"/quoted thing" arg' })).toBeUndefined()
  })

  it('带目录前缀归一（取 basename）', () => {
    expect(classOf('bash', { command: '/usr/bin/grep -n x' })).toBe('bash:grep')
    expect(classOf('bash', { command: '  node   test.mjs  ' })).toBe('bash:node')
  })

  it('非 shell 工具 / 无 command → undefined（决策 9.1：class 档只对 shell 计数）', () => {
    expect(classOf('read_file', { path: '/a/b.ts' })).toBeUndefined()
    expect(classOf('grep', { pattern: 'x' })).toBeUndefined()
    expect(classOf('bash', {})).toBeUndefined()
    expect(classOf('bash', { command: '   ' })).toBeUndefined()
  })

  it('★ 决策 9.1：非 shell 调用对 class 链**透明**（既不计数也不重置）', () => {
    const t = new RepeatCallTracker()
    const shell = { shell: true } as const
    for (let i = 0; i < 5; i++) t.observe('bash', { command: `node test${i}.mjs` }, shell)
    expect(t.lastClassChain()).toEqual({ className: 'bash:node', toolName: 'bash', count: 5 })
    t.observe('read_file', { path: '/x.ts' }) // 非 shell：透明
    t.observe('grep', { pattern: 'y' })
    expect(t.lastClassChain()).toEqual({ className: 'bash:node', toolName: 'bash', count: 5 })
    t.observe('bash', { command: 'node other.mjs' }, shell)
    expect(t.lastClassChain()).toEqual({ className: 'bash:node', toolName: 'bash', count: 6 })
    // 只读探索永远不进 class 链（真跑证据：13 连 grep 是正常探索，见 spec/repeat-reminder.md 决策 9.1）
    const t2 = new RepeatCallTracker()
    for (let i = 0; i < 30; i++) t2.observe('grep', { pattern: `p${i}` })
    expect(t2.lastClassChain()).toBeUndefined()
  })
})

describe('lastClassChain（类链与 exact 链独立）', () => {
  it('shell 同 program 变参连调 → class 递增；换 program → 重置', () => {
    const shell = { shell: true } as const
    const t = new RepeatCallTracker()
    expect(t.lastClassChain()).toBeUndefined()
    t.observe('bash', { command: 'rm -rf /tmp/a' }, shell)
    t.observe('bash', { command: 'rm -rf /tmp/b' }, shell)
    t.observe('bash', { command: 'rm -rf /tmp/c' }, shell)
    expect(t.lastClassChain()).toEqual({ className: 'bash:rm', toolName: 'bash', count: 3 })
    expect(t.lastChain()).toEqual({ toolName: 'bash', count: 1 }) // exact 链被变参打断 → 仍独立正确
    t.observe('bash', { command: 'grep -n x src' }, shell)
    expect(t.lastClassChain()).toEqual({ className: 'bash:grep', toolName: 'bash', count: 1 })
  })

  it('class 档达阈值 → 产出 class 提醒（点名工具 + 类 + 次数）', () => {
    const t = new RepeatCallTracker()
    let reminder: string | undefined
    for (let i = 0; i < DEFAULT_CLASS_WARN; i++) {
      reminder = t.observe('bash', { command: `rm -rf /tmp/d${i}` }, { shell: true })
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

/**
 * 等待语义（2026-10-22，GitHub issue #1；`spec/repeat-reminder.md` 决策 10）的 tracker 侧。
 *
 * 这一层管的是「自报在等的调用不进 exact 链」，也就是**提醒**与**熔断**都别把等待当打转。
 * 判据按 `记结果` 回喂：`observe` 在执行前判、`记结果` 在执行后说是/不是在等（两拍的边界
 * 与 `doom-loop` 同一条，见那边的文件头）。
 */
describe('等待语义：自报 unchanged 的调用不进重复链', () => {
  it('★ 回喂「在等」后，同参连打 20 次都不出提醒、也不留重复链', () => {
    const tracker = new RepeatCallTracker()
    const 提醒: string[] = []
    for (let i = 1; i <= 20; i += 1) {
      const r = tracker.observe('bash', { command: 'poll-deploy' }, { shell: true })
      if (r !== undefined) 提醒.push(r)
      tracker.记结果(true)
    }
    expect(提醒, '等待不该被当成打转提醒').toEqual([])
    expect(tracker.lastChain(), '等待中不留链（一个 count=0 的链就是假事实）').toBeUndefined()
  })

  it('★ 不回喂 / 回喂 false ⇒ 旧判据一字不变（exact 第 3 次提醒）', () => {
    const tracker = new RepeatCallTracker()
    const 提醒: string[] = []
    for (let i = 1; i <= 3; i += 1) {
      const r = tracker.observe('bash', { command: 'ls' }, { shell: true })
      if (r !== undefined) 提醒.push(r)
      tracker.记结果(false)
    }
    expect(提醒).toHaveLength(1)
    expect(提醒[0], 'gentle 档是泛化措辞（既有行为，本刀不动）').toContain('完全相同的参数')
  })

  it('等待中断（世界动了）⇒ 链从 1 重新数，不接着等待前的账', () => {
    const tracker = new RepeatCallTracker()
    for (let i = 1; i <= 6; i += 1) {
      tracker.observe('bash', { command: 'poll' }, { shell: true })
      tracker.记结果(true)
    }
    // 世界动了一次：这一次仍按上一次的「在等」豁免（两拍边界的真实语义）
    tracker.observe('bash', { command: 'poll' }, { shell: true })
    tracker.记结果(false)
    expect(tracker.lastChain(), '刚动过的那一次不计数').toBeUndefined()
    expect(tracker.observe('bash', { command: 'poll' }, { shell: true }), '新链第 1 次不出提醒').toBeUndefined()
    expect(tracker.lastChain()?.count, '新链从 1 起，不接着等 6 次的账').toBe(1)
  })

  it('等得够久出声一次（WAIT_NOTICE），文案给的是**出路**不是「你在打转」', () => {
    const tracker = new RepeatCallTracker()
    const 提醒: { 第几次: number; 次数: number; 文案: string }[] = []
    for (let i = 1; i <= WAIT_NOTICE[1] + 2; i += 1) {
      const r = tracker.observe('bash', { command: 'poll' }, { shell: true })
      // 只收**等待**提醒（不含 class/exact 档的文案）——两者共用同一个 observe，靠文案区分
      if (r !== undefined && r.includes('unchanged')) 提醒.push({ 第几次: i, 次数: Number(/连续 (\d+) 次/.exec(r)?.[1]), 文案: r })
      tracker.记结果(true)
    }
    expect(提醒.map((x) => x.次数), '只在两档说，别把等待本身变成刷屏源').toEqual([...WAIT_NOTICE])
    for (const { 文案 } of 提醒) {
      expect(文案).toContain('unchanged')
      expect(文案, '要给出路（继续等 / 告诉用户卡在哪）').toContain('告诉用户')
      expect(文案, '不许说成死循环/无进展').not.toContain('死循环')
    }
  })

  it('reset 清掉等待态：新回合的同参调用不再继承上一回合的「在等」', () => {
    const tracker = new RepeatCallTracker()
    tracker.observe('bash', { command: 'poll' }, { shell: true })
    tracker.记结果(true)
    tracker.reset()
    expect(tracker.observe('bash', { command: 'poll' }, { shell: true }), 'reset 后从 1 数，不出提醒').toBeUndefined()
    expect(tracker.lastChain()?.count).toBe(1)
  })
})
