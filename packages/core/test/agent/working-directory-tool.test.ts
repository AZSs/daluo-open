import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { createPolicy } from '../../src/agent/policy.ts'
import { bashTool } from '../../src/agent/tools/index.ts'
import { createWorkingDirectoryTool } from '../../src/agent/tools/working-directory.ts'
import { LlmClient, type LlmToolCall } from '../../src/llm/client.ts'

/**
 * `working_directory` 工具 + 真 runner 一轮（`G3-43`，spec/session-working-directory.md）。
 *
 * 判据分两层：①工具三操作（含越界拒）；②**真跑**：模型切目录 → 下一轮请求里看到「当前工作目录」→
 * bash 真在新目录里执行（执行基点真的跟了）。第二层才是「不是空壳」的证据。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-wd-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
  dirs.length = 0
})

const call = (id: string, name: string, args: Record<string, unknown>): LlmToolCall =>
  ({ id, type: 'function', name, arguments: JSON.stringify(args) })

/**
 * 这台机器的 `bash` 能否执行 `node`（「真跑」层的必要条件）。
 *
 * 产品在 Windows 上按 PATH 找 `bash.exe`（`agent/tools/shell.ts:8-11`，要 Git for Windows/MSYS）；
 * 若 PATH 落到 WSL 的 bash，`C:\…` 路径不认、shell 里也没有 `node` ⇒ 命令 127。此时「真跑」层在这台
 * 机器上本就不可能成立，应当**如实跳过**而不是伪造成红/绿；装了 Git Bash 的 Windows 探针通过，照跑。
 */
function 有能跑node的bash(): boolean {
  const probe = spawnSync(process.platform === 'win32' ? 'bash.exe' : 'bash',
    ['-c', 'node -e "process.stdout.write(process.cwd())"'],
    { encoding: 'utf8', timeout: 20_000 })
  return probe.status === 0 && probe.stdout.trim().length > 0
}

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
          ...(r.toolCalls
            ? { tool_calls: r.toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } })) }
            : {}),
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/**
 * 子串在 **JSONL 文本**里的形态：Windows 路径的反斜杠在 JSON 字符串里是双写的（`C:\\Users`），
 * 直接拿裸路径去 `toContain` 在 POSIX 上恒真、在 Windows 上恒假。POSIX 上本函数是恒等变换。
 */
const 在JSON里 = (s: string): string => JSON.stringify(s).slice(1, -1)

describe('working_directory 工具（三操作）', () => {
  it('★ get 报当前与边界根；set 真目录后新目录生效；reset 回起点根', async () => {
    const 根 = tempDir()
    mkdirSync(join(根, 'sub'))
    const 记下的: { type: string; cwd: string }[] = []
    let 当前: string | undefined
    const tool = createWorkingDirectoryTool({
      annotate: async (e) => { 记下的.push(e); 当前 = e.cwd },
      当前: () => 当前,
      起点根: 根,
    })
    const get1 = await tool.run({ operation: 'get' }, new AbortController().signal)
    expect(JSON.stringify(get1)).toContain(在JSON里(根))
    const set = await tool.run({ operation: 'set', path: 'sub' }, new AbortController().signal)
    expect(set.kind).toBe('success')
    expect(JSON.stringify(set)).toContain(在JSON里(join(根, 'sub')))
    expect(记下的).toHaveLength(1)
    expect(记下的[0]!.type).toBe('working-directory/change')
    const reset = await tool.run({ operation: 'reset' }, new AbortController().signal)
    expect(reset.kind).toBe('success')
    expect(记下的).toHaveLength(2)
    expect(记下的[1]!.cwd).toBe(根)
  })

  it('★ 越界 set 拒（不写事件、不改当前）；非法 operation 报错', async () => {
    const 根 = tempDir()
    const 外 = tempDir()
    let 写了几次 = 0
    const tool = createWorkingDirectoryTool({
      annotate: async () => { 写了几次 += 1 },
      当前: () => 根,
      起点根: 根,
    })
    const 越界 = await tool.run({ operation: 'set', path: 外 }, new AbortController().signal)
    expect(越界.kind).toBe('error')
    expect(写了几次).toBe(0)
    const 非法 = await tool.run({ operation: 'nope' }, new AbortController().signal)
    expect(非法.kind).toBe('error')
  })
})

describe('真跑：切目录 → 模型看得到 → bash 真在那个目录跑', () => {
  it.skipIf(!有能跑node的bash())('★ 三件都发生：working-directory/change 落日志 + 下一轮上下文给「当前工作目录」+ bash 的输出在新目录', async () => {
    const 根 = tempDir()
    const 子 = join(根, 'sub')
    mkdirSync(子)
    const llm = sequencedLlm([
      { toolCalls: [call('w1', 'working_directory', { operation: 'set', path: 'sub' })] },
      // 相对路径也可以给 `pwd`：证明执行基点真的挪到了子目录（用 node 打印真 cwd，绕开 $PWD 继承）
      { toolCalls: [call('b1', 'bash', { command: 'node -e "process.stdout.write(process.cwd())"' })] },
      { content: 'done' },
    ])
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: 根, forbiddenCommands: [], enableBashSandbox: false }))
    const logFile = join(根, 's.jsonl')

    await new AgentRunner().run({
      prompt: '切到 sub 再 pwd',
      sessionId: 's-wd', logFile, llm, decision,
      tools: [bashTool],
      env: { cwd: 根 },
      requireGoalCompletion: false,
    })

    const raw = readFileSync(logFile, 'utf8')
    // 事件记的是**输入那份写法**（与根同一命名空间）；bash 侧打印的是 node 的 process.cwd() = 真身
    expect(raw, '切目录事件必须落日志').toContain('"type":"working-directory/change"')
    expect(raw, '事件里记的是归一后的输入路径').toContain(`"cwd":${JSON.stringify(子)}`)
    expect(raw, '下一轮的动态块要给出当前工作目录（模型可见面）').toContain('当前工作目录：')
    // bash 的结果带耗时头（`G2-63`）⇒ 断言「头之后就是新目录」（正文字符串以它开头）
    // 日志里那一行是 **JSON**：换行在盘上是转义过的 `\\n`（两个字符），不是真换行
    expect(raw, 'bash 真在新目录里执行了').toContain(`]\\n${在JSON里(realpathSync(子))}"`)
  })

  it('★ 切过的目录被外部删掉 ⇒ 下一轮（续跑）回起点根并**落事件**（照 dsh 的 ensure）', async () => {
    const 根 = tempDir()
    const 子 = join(根, 'sub')
    mkdirSync(子)
    const logFile = join(根, 's.jsonl')
    const 装配 = (): Context => {
      const c = new Context()
      c.on('tools/pre-execute', createPolicy({ cwd: 根, forbiddenCommands: [], enableBashSandbox: false }))
      return c
    }
    // 第 1 轮：模型切到 sub（落一条事件）
    await new AgentRunner().run({
      prompt: '切到 sub', sessionId: 's-wd2', logFile,
      llm: sequencedLlm([{ toolCalls: [call('w1', 'working_directory', { operation: 'set', path: 'sub' })] }, { content: '在 sub' }]),
      decision: 装配(), tools: [], env: { cwd: 根 }, requireGoalCompletion: false,
    })
    // 会话闲着的期间目录被外部删掉（真实场景：worktree 被清理、临时目录被回收）
    rmSync(子, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    // 第 2 轮：续跑同一份日志 ⇒ 装配时发现目录没了 → 回起点根并落事件
    await new AgentRunner().run({
      prompt: '接着来', sessionId: 's-wd2', logFile,
      llm: sequencedLlm([{ content: '好' }]),
      decision: 装配(), tools: [], env: { cwd: 根 }, requireGoalCompletion: false,
    })

    const raw = readFileSync(logFile, 'utf8')
    const 事件s = raw.split('\n').filter((l) => l.includes('"type":"working-directory/change"'))
    expect(事件s.length, '两段：切到 sub → 目录没了回根').toBe(2)
    expect(事件s[1]).toContain(`"cwd":${JSON.stringify(根)}`)
    const 块s = raw.split('\n').filter((l) => l.includes('context:workspace'))
    // ★ 回退必须**看得见**：块按内容去重（相近 5 条内相等即跳过），所以回根的块要带上本次 seq 才不会被吞
    expect(块s[块s.length - 1], '回根也要有一条新的可见块（不是被去重吞掉）').toContain(`当前工作目录：${在JSON里(根)}（自 seq`)
    expect(raw, '两段块：切到 sub → 回根').toContain(`当前工作目录：${在JSON里(子)}（自 seq`)
  })
})
