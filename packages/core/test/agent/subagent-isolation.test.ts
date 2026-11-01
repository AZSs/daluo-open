import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createSubagentTool } from '../../src/agent/tools/subagent.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { BASH } from '../../src/agent/tools/names.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { worktreesDirOf } from '../../src/session/project-paths.ts'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'

/**
 * 子代理的 worktree 隔离（`spec/workspace-worktree.md`「子代理级」；`G5-07` / `P0-13` 的另一半）。
 *
 * **为什么要**：并行委派的两个子代理会互相覆盖文件——父仓里两笔改写都「成功」，没人拦得住。
 * 上游口径：claudecode 把 `isolation: "worktree"` 做成子代理的一等参数，**结束回传 worktree 路径**
 * （`.scratch/agent-gap-research/G-cc-codex-opencode.md` §3#30）。
 *
 * **隔离怎么真生效**（本笔先查清的约束）：`read/write/edit` 收的是**绝对路径**、不消费 `cwd`，
 * 真正的 `cwd` 消费者是 **bash / terminal / git-commit**（policy 在 pre-execute 里注入**父仓** cwd）
 * ⇒ 只把 `env.cwd` 传下去**不够**，必须在工具层把 cwd 覆盖成 worktree 的（否则子代理 `pwd` 还是父仓）。
 * 判据里有一条**真跑**：隔离子代理里的一条 bash 写出来的文件**落在 worktree**、父仓没有。
 */

const run = promisify(execFile)
const dirs: string[] = []

async function tempGitRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sub-iso-'))
  dirs.push(dir)
  await run('git', ['init', '-q', '.'], { cwd: dir })
  await writeFile(join(dir, 'a.txt'), 'v1\n', 'utf8')
  await run('git', ['add', '-A'], { cwd: dir })
  await run('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

async function tempPlainDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-sub-iso-plain-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
  dirs.length = 0
})

const exists = async (p: string): Promise<boolean> => access(p).then(() => true, () => false)

/** 一个只在 `tool/result` 里回传「我收到的 cwd」的 bash 替身（用来**确定性地**看工具层注了什么 cwd）。 */
const bashCwdEcho: Tool = {
  name: BASH,
  readOnly: false,
  description: '测试用：回显收到的 cwd',
  parameters: { type: 'object', properties: { command: { type: 'string' } } },
  run: async (input) => ({ kind: 'success', output: `cwd=${String(input.cwd ?? '')}` }),
}

describe('★ 子代理 worktree 隔离（G5-07）', () => {
  it('★ isolation=worktree：真建出 worktree，runSubagent 收到它的 cwd，收尾干净则自动删', async () => {
    const cwd = await tempGitRepo()
    const seen: { cwd?: string; sessionId?: string } = {}
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [bashCwdEcho],
      runSubagent: async ({ cwd: subCwd, sessionId, tools }) => {
        seen.cwd = subCwd
        seen.sessionId = sessionId
        // 用子代理**实际拿到**的工具问一句「你在哪个目录」——这条链路就是隔离生效的那条
        const out = await tools!.find((t) => t.name === BASH)!.run({ command: 'pwd' })
        return { reply: `REPLY(${out.kind === 'success' ? String(out.output) : 'x'})`, logFile: 'x', sessionId: 'x' }
      },
    })

    const r = await tool.run({ task: '干活', isolation: 'worktree' })
    expect(r.kind).toBe('success')
    const text = String(r.kind === 'success' ? r.output : '')
    // 子代理侧：cwd 是 worktree（不是父仓）
    expect(seen.cwd).toBe(join(worktreesDirOf(cwd), seen.sessionId!))
    expect(seen.cwd).not.toBe(cwd)
    expect(text, '工具层真把 cwd 覆盖成 worktree').toContain(`cwd=${seen.cwd}`)
    // 收尾：一路没改东西 ⇒ 不留空壳（且如实说「已删」）
    expect(await exists(seen.cwd!)).toBe(false)
    expect(text).toContain('已删')
  })

  it('★ 真跑：隔离子代理里的一条 bash 写出的文件**落在 worktree**，父仓没有', async () => {
    const cwd = await tempGitRepo()
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [bashTool],
      runSubagent: async ({ tools }) => {
        const out = await tools!.find((t) => t.name === BASH)!.run({ command: 'echo hi > probe.txt && pwd' })
        return { reply: out.kind === 'success' ? String(out.output) : 'err', logFile: 'x', sessionId: 'x' }
      },
    })

    const r = await tool.run({ task: '写文件', isolation: 'worktree' })
    expect(r.kind).toBe('success')
    const text = String(r.kind === 'success' ? r.output : '')
    // 真跑出来的是 worktree 路径，文件也真在那里（父仓根目录**没有**）
    const 路径 = text.match(/\[隔离工作树[:：]([^\]]+)\]/)?.[1]
    expect(路径, `回传里要有 worktree 路径：${text}`).toBeDefined()
    expect(await exists(join(路径!, 'probe.txt')), '子代理的 bash 真在 worktree 里跑').toBe(true)
    expect(await exists(join(cwd, 'probe.txt')), '父仓根目录不该出现它').toBe(false)
    // 有改动 ⇒ **保留**（不静默丢工作），并给出清理办法
    expect(await exists(路径!)).toBe(true)
    expect(text).toContain('daluo worktree remove')
  })

  it('★ 不是 git 仓库 → error 结果（fail loud，**不静默退回不隔离**）', async () => {
    const cwd = await tempPlainDir()
    let 跑过 = false
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [],
      runSubagent: async () => {
        跑过 = true
        return { reply: 'x', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '干活', isolation: 'worktree' })
    expect(r.kind, '要隔离却隔离不了 ⇒ 不许悄悄干').toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('不是 git 仓库')
    expect(跑过, '拒绝时不该把子代理跑起来').toBe(false)
  })

  it('不带 isolation ⇒ 行为不变（不传 cwd、不建 worktree）', async () => {
    const cwd = await tempGitRepo()
    const seen: { cwd?: string } = {}
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [bashCwdEcho],
      runSubagent: async ({ cwd: subCwd }) => {
        seen.cwd = subCwd
        return { reply: 'ok', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '干活' })
    expect(r.kind).toBe('success')
    expect(seen.cwd, '默认不带 cwd（既有行为不变）').toBeUndefined()
    expect(await exists(join(worktreesDirOf(cwd), 'anything'))).toBe(false)
  })
})

/**
 * 端到端：**子代理看到的工作区**必须是它的 worktree。
 *
 * 为什么单独钉这条（自审教训①）：只把工具层的 `cwd` 覆盖掉、却把父仓的 `env.cwd` 传下去，
 * 子代理的**系统提示词**里 workspace 还是父仓——它会按父仓的路径去写文件，而 bash 落在 worktree，
 * 「它以为自己在哪」与「它实际在哪」分裂。判据走**真 AgentRunner + 真 LLM 请求体**
 * （不是断言内部变量）：捕获子代理那一次请求的 `system`，里面得有 worktree 路径。
 */
describe('★ 端到端：子代理的 workspace 提示词按 worktree 算（G5-07）', () => {
  it('子代理那次请求的 system 里带 worktree 路径，且**不带**父仓路径', async () => {
    const cwd = await tempGitRepo()
    const dir = await mkdtemp(join(tmpdir(), 'daluo-sub-iso-e2e-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const bodies: Record<string, unknown>[] = []
    let i = 0
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string) as Record<string, unknown>)
      i += 1
      // 1) 主代理：派一个隔离子代理  2) 子代理：直接收尾  3) 主代理：收尾
      const 响应 = i === 1
        ? {
          choices: [{
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'subagent', arguments: JSON.stringify({ task: '探查', isolation: 'worktree' }) } }],
            },
          }],
        }
        : i === 2
          ? { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '子代理干完了' } }] }
          : { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '收到' } }] }
      return new Response(JSON.stringify(响应), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const runner = new AgentRunner()
    await runner.run({
      prompt: '派个子代理',
      sessionId: 's1',
      logFile,
      llm,
      decision,
      env: { cwd },
      enableSubagent: true,
      tools: [],
    })
    await decision.fiber.dispose()

    expect(bodies.length, '主 + 子两轮请求都要发生').toBeGreaterThanOrEqual(2)
    // 工作区是**动态 context 块**（`request-step.ts` 的 `工作目录：<cwd>`）——不是静态 system
    const 子代理体 = JSON.stringify(bodies[1])
    // 断言的是 JSON 里的形状：Windows 反斜杠在 JSON 里是 `\\`（POSIX 路径没有反斜杠，恒等）
    const 在JSON里 = (s: string): string => JSON.stringify(s).slice(1, -1)
    expect(子代理体, '子代理的工作目录应是它的 worktree').toContain(在JSON里(`工作目录：${join(worktreesDirOf(cwd), 'sub-')}`))
    expect(子代理体, '不能把父仓当工作目录').not.toContain(在JSON里(`工作目录：${cwd}\n`))
  })
})

describe('★ 后台子代理的 worktree 隔离（G5-07 异步那半）', () => {
  it('★ run_in_background + isolation：立刻回传 worktree 路径；完成后干净则自动删', async () => {
    const cwd = await tempGitRepo()
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [bashCwdEcho],
      runSubagent: async () => ({ reply: 'done', logFile: 'x', sessionId: 'x' }),
    })
    const r = await tool.run({ task: '后台干活', isolation: 'worktree', run_in_background: true })
    expect(r.kind).toBe('success')
    const text = String(r.kind === 'success' ? r.output : '')
    const 路径 = text.match(/\[隔离工作树[:：]([^\]]+)\]/)?.[1]
    expect(路径, `启动文案就要带上它：${text}`).toBeDefined()
    // 等后台跑完 → 干净的隔离工作树被清掉（不留垃圾）
    for (let i = 0; i < 60 && await exists(路径!); i += 1) await new Promise((res) => setTimeout(res, 20))
    expect(await exists(路径!), '跑完且干净 ⇒ 不留空壳').toBe(false)
  })

  it('★ 后台 + 有改动 ⇒ 保留（不静默丢后台产出）', async () => {
    const cwd = await tempGitRepo()
    const tool = createSubagentTool({
      cwd,
      annotate: async () => {},
      subagentTools: [bashTool],
      runSubagent: async ({ tools }) => {
        await tools!.find((t) => t.name === BASH)!.run({ command: 'echo bg > bg.txt' })
        return { reply: 'done', logFile: 'x', sessionId: 'x' }
      },
    })
    const r = await tool.run({ task: '后台写文件', isolation: 'worktree', run_in_background: true })
    const 路径 = String(r.kind === 'success' ? r.output : '').match(/\[隔离工作树[:：]([^\]]+)\]/)?.[1]
    expect(路径).toBeDefined()
    // 等它跑完：**轮询**而不是固定 sleep —— 全量满载时 200ms 不够，这条假红过一次（判据本身没变）
    for (let i = 0; i < 250 && !(await exists(join(路径!, 'bg.txt'))); i += 1) await new Promise((res) => setTimeout(res, 20))
    expect(await exists(join(路径!, 'bg.txt')), '后台产出还在').toBe(true)
    expect(await readFile(join(路径!, 'bg.txt'), 'utf8')).toContain('bg')
  })
})
