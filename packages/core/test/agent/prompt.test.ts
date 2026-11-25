import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { AGENT_SYSTEM_PROMPT, assembleSystemPrompt, MEMORY_PROMPT, TODO_PROMPT, GOAL_PROMPT, PLAN_PROMPT, SUBAGENT_PROMPT, WORKFLOW_PROMPT, SESSION_SEARCH_PROMPT } from '../../src/agent/request-step.ts'
import { buildContextBlock, contextNotePart, shouldInjectContext } from '../../src/agent/context-block.ts'
import { ASK_PROMPT, HOOKS_PROMPT } from '../../src/agent/system-prompt.ts'
import { readFileTool, writeFileTool, editTool, grepTool, globTool, bashTool } from '../../src/agent/tools/index.ts'
import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { MemoryLog, USER_ORIGIN } from '@daluo/memory'

/** 提示词审计（演进块）：系统指引/工具 description 是否包含引导模型的关键约束——防 shell 裸干、预算续读、文件门、绝对路径。 */

describe('AGENT_SYSTEM_PROMPT（工具偏好 + 新机制行为引导）', () => {
  it('工具选择偏好：明确 read/edit/write/glob/grep 专用，禁 sed/cat 裸干', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('定位文件用 glob')
    expect(AGENT_SYSTEM_PROMPT).toContain('搜代码内容用 grep')
    expect(AGENT_SYSTEM_PROMPT).toContain('读文件用 read_file')
    expect(AGENT_SYSTEM_PROMPT).toContain('不要用 cat/head/tail/sed 代替')
    expect(AGENT_SYSTEM_PROMPT).toContain('不要用 sed -i/awk 代替')
    expect(AGENT_SYSTEM_PROMPT).toContain('bash 用于执行命令/运行测试/验证')
    expect(AGENT_SYSTEM_PROMPT).toContain('run_in_background') // 长任务后台引导
  })

  // spec：补齐上游普遍有、daluo 缺失的硬约束（实读 claudecode/codex/opencode/Tianshu 得出）
  it('如实报告：绝不谎报测试通过 / 不粉饰失败 / 未验证就说明', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('如实报告')
    expect(AGENT_SYSTEM_PROMPT).toContain('绝不')
    expect(AGENT_SYSTEM_PROMPT).toContain('未验证')
  })

  it('执行风险：破坏性操作需确认 + 一次授权≠所有上下文授权', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('可逆性')
    expect(AGENT_SYSTEM_PROMPT).toContain('rm -rf')
    expect(AGENT_SYSTEM_PROMPT).toContain('git reset --hard')
    expect(AGENT_SYSTEM_PROMPT).toContain('一次授权不等于所有上下文的授权')
  })

  it('代码纪律：改前先读 / 不加超范围改动 / 注释克制', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('改前先读')
    expect(AGENT_SYSTEM_PROMPT).toContain('不加超范围的改动')
    expect(AGENT_SYSTEM_PROMPT).toContain('注释保持克制')
  })

  it('环境信息节：按传入渲染（未传则不出现）', () => {
    // 缺省（AGENT_SYSTEM_PROMPT）不带 env
    expect(AGENT_SYSTEM_PROMPT).not.toContain('运行环境：')
    const withEnv = assembleSystemPrompt({
      // 不含 `model`（2026-10-23 移除）：模型名是**配置事实**、且会随 fallback 与实际不一致
      // ⇒ 不进静态前缀。判据见 `system-prompt-record.test.ts` 的「换模型 ⇒ system 逐字不变」。
      env: { cwd: '/x/y', isGit: true, platform: 'darwin' },
    })
    expect(withEnv).toContain('运行环境：')
    expect(withEnv).toContain('/x/y')
    expect(withEnv).toContain('darwin')
  })

  it('工具偏好按**在场工具**渲染：不在场的不提', () => {
    // 只给 read_file 与 bash → 不该出现 grep/glob/edit 的引导
    const only = assembleSystemPrompt({ hasTool: (n) => n === 'read_file' || n === 'bash' })
    expect(only).toContain('读文件用 read_file')
    expect(only).not.toContain('搜代码内容用 grep')
    expect(only).not.toContain('定位文件用 glob')
    expect(only).not.toContain('改既有文件用 edit')
  })

  it('工具偏好：一个工具都没有 → 整节不出现（不注入空块）', () => {
    const none = assembleSystemPrompt({ hasTool: () => false })
    expect(none).not.toContain('工具选择（优先专用工具')
  })

  // 跨调用习惯（对齐 dsh 的「description 放逐调用语义、section 放跨调用习惯」所有权规则）：
  // 这些规则只存在于 edit-core 实现里，模型看不到——必须在提示词里有出口。
  it('edit 跨调用规则：ambiguous / not found / old==new 三种失败的处理', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('ambiguous')
    expect(AGENT_SYSTEM_PROMPT).toContain('replace_all')
    expect(AGENT_SYSTEM_PROMPT).toContain('not found')
    expect(AGENT_SYSTEM_PROMPT).toContain('old_string 与 new_string 相同')
  })

  it('multiedit 语义：顺序依次应用 + 任一失败全不写盘', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('按顺序依次应用')
    expect(AGENT_SYSTEM_PROMPT).toContain('全部不写盘')
  })

  it('结果预算与文件门引导：stub 续读、内容未变、文件已变化重读、绝对路径', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('<persisted-output>')
    expect(AGENT_SYSTEM_PROMPT).toContain('用 read_file 读该路径获取完整输出')
    expect(AGENT_SYSTEM_PROMPT).toContain('「内容未变」')
    expect(AGENT_SYSTEM_PROMPT).toContain('先重新 read_file 再操作')
    expect(AGENT_SYSTEM_PROMPT).toContain('path 一律用绝对路径')
    expect(AGENT_SYSTEM_PROMPT).toContain('offset/limit 分段读')
    expect(AGENT_SYSTEM_PROMPT).toContain('小改动优先 edit')
  })

  it('保留验证纪律（真实测试验证）', () => {
    expect(AGENT_SYSTEM_PROMPT).toContain('真实测试')
    expect(AGENT_SYSTEM_PROMPT).toContain('不反复盲目重试')
  })
})

describe('MEMORY_PROMPT', () => {
  it('引导 recall 先查 / remember 持久化', () => {
    expect(MEMORY_PROMPT).toContain('recall')
    expect(MEMORY_PROMPT).toContain('remember')
  })
})

describe('assembleSystemPrompt（分层组装）', () => {
  it('默认 = core + 三个行为模块；memory/task 可开关追加', () => {
    const base = assembleSystemPrompt()
    expect(base).toContain('做事纪律')
    expect(base).toContain('工具选择（优先专用工具')
    expect(base).toContain('persisted-output')
    expect(base).toContain('绝对路径')
    expect(base).not.toContain('remember')
    expect(assembleSystemPrompt({}).replace(/\s+/g, ' ')).toBe(AGENT_SYSTEM_PROMPT.replace(/\s+/g, ' '))
  })

  it('memory=true 追加记忆模块；system 不含会话级指令（task 走动态块）', () => {
    const withMemory = assembleSystemPrompt({ memory: true })
    expect(withMemory).toContain('remember')
    expect(AGENT_SYSTEM_PROMPT).not.toContain('[context:')
    expect(assembleSystemPrompt({ memory: true })).not.toContain('[context:session-instruction]')
  })

  it('行为模块可单独关（分层可组合）', () => {
    const noPref = assembleSystemPrompt({ toolPreference: false })
    expect(noPref).not.toContain('不要 cat/head/tail/sed 代替')
    const onlyCore = assembleSystemPrompt({ toolPreference: false, resultBudget: false, fileGate: false })
    expect(onlyCore).not.toContain('绝对路径')
    expect(onlyCore).not.toContain('persisted-output')
  })

  it('team=true 追加团队模块（含任务板认领 + CAS + wait_agent + writeScopes 引导）', () => {
    const withTeam = assembleSystemPrompt({ team: true })
    expect(withTeam).toContain('spawn_teammate')
    expect(withTeam).toContain('team_task_list')
    expect(withTeam).toContain('expectedRevision')
    expect(withTeam).toContain('wait_agent') // 后台成员等待（决策 17）
    expect(withTeam).toContain('writeScopes') // 写作用域重叠告警（决策 16）
    expect(withTeam).toContain('convene_council') // 议会（council.md）
    expect(withTeam).toContain('council_compile_plan') // 裁决→任务板（决策 12）
    expect(withTeam).toContain('task_report') // 执行回执（决策 13）
    expect(withTeam).toContain('council_reconvene') // 失败复议（决策 14）
    // 未装配时不出现（免误导模型调用不存在的工具）
    expect(AGENT_SYSTEM_PROMPT).not.toContain('spawn_teammate')
  })

  it('team 与 subagent 模块并存（两者分工不同，不能混用）', () => {
    const both = assembleSystemPrompt({ subagent: true, team: true })
    expect(both).toContain('subagent')
    expect(both).toContain('spawn_teammate')
  })
})

describe('动态 context 块（context-block）', () => {
  it('buildContextBlock：parts 拼块 + 预算截断；空 → undefined', () => {
    const block = buildContextBlock([contextNotePart('只改文件，不要运行命令')])
    expect(block).toContain('[context:session-instruction]')
    expect(block).toContain('只改文件')
    const huge = 'x'.repeat(5000)
    const capped = buildContextBlock([{ kind: 'note', text: huge }])!
    expect(capped.length).toBeLessThan(5000)
    expect(capped).toContain('已截断')
    expect(buildContextBlock([{ kind: 'a', text: '  ' }])).toBeUndefined()
  })

  // `injectUserContext` 的判据已随该函数一起删除（spec/system-prompt.md 决策 7：块改为落日志，
  // 不再往 messages 里临时插）——块的**位置**现在由 `context/injected` 在日志里的位置决定。
})

describe('extraSystem → 动态 context 块（不进 system，**进日志**）', () => {
  const dirs: string[] = []
  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-ctx-'))
    dirs.push(dir)
    return dir
  }
  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
    dirs.length = 0
  })

  it('run 带 extraSystem → context 块在 system 外、位于**消息尾部**，且**落在事件日志里**', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    let captured: { role: string; content: unknown }[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
      captured = body.messages
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    await runner.run({
      prompt: '改这个文件',
      sessionId: 's1', logFile, llm, decision,
      extraSystem: '只改文件，不要运行命令',
      tools: [editTool, readFileTool],
    })

    const system = captured.find((m) => m.role === 'system')!.content as string
    expect(system).not.toContain('只改文件') // 静态 system 不含会话指令（前缀稳定）
    const ctxUser = captured.find((m) => m.role === 'user' && String(m.content).includes('[context:session-instruction]'))
    expect(ctxUser).toBeTruthy()
    expect(String(ctxUser!.content)).toContain('只改文件')
    // **判据翻面**（2026-09-21，`spec/system-prompt.md` 决策 7）：
    // 旧：块插在「当前 user 之前」，且**不进日志**（进程内动态）。实测发现那个位置是**跨用户轮的前缀杀手**
    // （块随最后一个 user 消息跳位 ⇒ 上一轮整段历史被重算）。现在块**落日志、位置固定在追加处**，
    // 请求重新是「日志的纯函数 + 只在尾部追加」。故断言反过来说：
    const idx = captured.findIndex((m) => m === ctxUser)
    expect(captured[idx - 1], '用户那句话在块**之前**（块是追加在尾部的历史）').toMatchObject({ role: 'user', content: '改这个文件' })
    expect(ctxUser, '块就是最后一条（尾部追加）').toBe(captured.at(-1))
    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected')
    expect(注入.length, '块进日志（决策 7：模型可见 ⟺ 已持久引用）').toBe(1)
    expect(JSON.stringify(注入)).toContain('只改文件')
    await decision.fiber.dispose()
  })

  it('env 快照 + 自动相关记忆：首轮注入、跨轮去重（第二轮不再注入该记忆）、块进日志', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    // 项目记忆：存一条与提问相关的约定
    const memFile = join(dir, 'memory.jsonl')
    const memory = await MemoryLog.restore(memFile)
    await memory.remember({ key: 'test-cmd', content: '如何运行测试：使用 npm test', origin: USER_ORIGIN })
    const memorySession = { injected: new Set<string>(), used: 0 } // chat 装配的共享会话状态
    const decision = new Context()
    let captured: { role: string; content: unknown }[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
      captured = body.messages
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '用 npm test' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()

    await runner.run({
      prompt: '如何运行测试',
      sessionId: 's1', logFile, llm, decision,
      env: { date: '2026-09-09', cwd: dir, gitStatus: 'branch: master' },
      autoRecall: { store: memory, limit: 3, session: memorySession },
      tools: [bashTool],
    })

    const blockUsers = captured.filter((m) => m.role === 'user' && String(m.content).includes('[context:'))
    const joined = blockUsers.map((m) => String(m.content)).join('\n')
    expect(joined).toContain('[context:date]')
    expect(joined).toContain('2026-09-09')
    expect(joined).toContain('[context:workspace]')
    expect(joined).toContain(dir)
    expect(joined).toContain('branch: master')
    expect(joined).toContain('[context:memory]')
    expect(joined).toContain('test-cmd')
    expect(memorySession.injected.has('test-cmd')).toBe(true)
    expect(memorySession.used).toBe(1)

    // 第二轮（同一 session，同一提问）→ 去重：不再注入该记忆
    await runner.run({
      prompt: '如何运行测试',
      sessionId: 's1', logFile, llm, decision,
      env: { date: '2026-09-09', cwd: dir, gitStatus: 'branch: master' },
      autoRecall: { store: memory, limit: 3, session: memorySession },
      tools: [bashTool],
    })
    // **判据翻面**（决策 7）：历史里那条首轮块（含 memory）**会留在日志里**（所以不能再"把所有上下文消息拼起来"判），
    // 要判的是**这一轮新注入的块**——它不该再带 memory（去重语义不变）。
    const ctxMsgs = captured.filter((m) => m.role === 'user' && String(m.content).includes('[context:'))
    // **判据再翻面**（2026-09-22，去重窗口）：第二轮**没有任何新信息**（日期/工作区都没变、记忆已被会话去重）
    // ⇒ 新块是首轮块的**前缀** ⇒ 按 `shouldInjectContext` 不追加。故这里不该再期待「一条不带 memory 的新块」，
    // 而要期待「**没有新块**」：历史里那条首轮块仍在（它带着被召回的记忆——那正是模型已经看到过的东西）。
    expect(ctxMsgs.length, '第二轮不再追加新块（没有新信息）').toBe(1)
    expect(String(ctxMsgs[0]?.content ?? ''), '留在历史里的那条首轮块带记忆').toContain('[context:memory]')
    expect(memorySession.used, '记忆去重记账不变').toBe(1)

    // 块（含被召回的记忆事实）**现在也落在会话日志里**——「模型可见 ⟺ 已持久引用」的必然结果。
    // 如实记：这条从前是"不进日志"，翻面的代价是**日志里会含被召回的记忆事实**（也在 spec 决策 7 记了）。
    const log = await EventLog.restore(logFile)
    const 注入 = log.snapshot().filter((e) => e.type === 'context/injected')
    expect(注入.length).toBeGreaterThanOrEqual(1)
    expect(JSON.stringify(注入[0])).toContain('test-cmd')
    await decision.fiber.dispose()
  })

  it('自动记忆去重后回填：top-N 已注入时下一轮仍注入未注入 fact（先 filter 后 slice）', async () => {
    const dir = await tempDir()
    const logFile = join(dir, 's.jsonl')
    const memFile = join(dir, 'memory.jsonl')
    const memory = await MemoryLog.restore(memFile)
    await memory.remember({ key: 'k1', content: '约定1', origin: USER_ORIGIN })
    await memory.remember({ key: 'k2', content: '约定2', origin: USER_ORIGIN })
    await memory.remember({ key: 'k3', content: '约定3', origin: USER_ORIGIN })
    const memorySession = { injected: new Set<string>(), used: 0 }
    const decision = new Context()
    let captured: { role: string; content: unknown }[] = []
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { messages: { role: string; content: unknown }[] }
      captured = body.messages
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const runner = new AgentRunner()
    // 同一条 user 消息里并排两个块（`memory-index` 在前、`memory` 在后），要按标记取段：
    // 直接 `includes('[context:memory]')` 会把**整条**消息算进来，索引里的 k3 于是伪装成「正文注入了」。
    const 段 = (c: string, kind: string): string => {
      const 片 = c.split(/\[context:([a-z-]+)\]\n/)
      const out: string[] = []
      for (let i = 1; i + 1 < 片.length; i += 2) if (片[i] === kind) out.push(片[i + 1]!)
      return out.join('\n')
    }
    const memBlock = (): string => captured.filter((m) => m.role === 'user').map((m) => 段(String(m.content), 'memory')).join('\n')

    // 第一轮：query 命中 3 条，limit=2 → 注入 top-2（k1,k2）
    await runner.run({ prompt: '约定', sessionId: 's1', logFile, llm, decision, autoRecall: { store: memory, limit: 2, session: memorySession }, tools: [bashTool] })
    expect(memBlock()).toContain('k1')
    expect(memBlock()).toContain('k2')
    expect(memBlock()).not.toContain('k3')
    expect(memorySession.used).toBe(2)

    // 第二轮：k1,k2 已注入 → filter 后剩 k3 → 回填（先 filter 后 slice，不是先 slice 后 filter 漏回填）
    await runner.run({ prompt: '约定', sessionId: 's1', logFile, llm, decision, autoRecall: { store: memory, limit: 2, session: memorySession }, tools: [bashTool] })
    expect(memBlock()).toContain('k3')
    expect(memorySession.used).toBe(3)
    await decision.fiber.dispose()
  })
})

describe('工具 description 引导', () => {
  it('文件工具带绝对路径/先读/offset 分段语义', () => {
    expect(readFileTool.description).toContain('绝对路径')
    expect(readFileTool.description).toContain('offset/limit')
    expect(readFileTool.description).toContain('内容未变')
    expect(editTool.description).toContain('绝对路径')
    expect(editTool.description).toContain('先 read_file')
    expect(writeFileTool.description).toContain('绝对路径')
    expect(writeFileTool.description).toContain('须先用 read_file')
  })

  it('搜索/执行工具带截断/上限引导', () => {
    expect(grepTool.description).toContain('head_limit')
    expect(globTool.description).toContain('截断')
    expect(bashTool.description).toContain('在本地 shell 执行命令')
  })
})

describe('token 自校准接线（usage 反馈）', () => {
  it('run 后 LLM 返回 usage → 共享估算器比值被抬升（实测 > 4字符/token 初值）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-tsc-'))
    try {
      const logFile = join(dir, 's.jsonl')
      const decision = new Context()
      const estimator = new (await import('../../src/session/token-estimator.ts')).TokenEstimator()
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify({
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
          usage: { prompt_tokens: 500, completion_tokens: 5 }, // 模拟高 token 中文/长上下文
        }), { status: 200 }),
      ) as unknown as typeof fetch
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
      const runner = new AgentRunner()

      const before = estimator.tokensPerChar
      await runner.run({
        prompt: 'x'.repeat(100), sessionId: 's1', logFile, llm, decision,
        tokenEstimator: estimator,
      })

      // 断言「EMA 向实测值靠拢」——不假设上升方向，也不写死绝对值。
      // 两者都依赖 system prompt 长度（prompt 变长 → chars 分母变大 → 实测比值变小），
      // 本测试曾因写死 `> 0.25` 在提示词增补后脆断。
      const after = estimator.tokensPerChar
      expect(after).not.toBe(before) // 确实被观测更新了
      expect(after).toBeGreaterThan(0.15) // 仍在合理量级（未跑飞到 0/极大）；2026-11-25 提示变长后实测 ~0.199，阈值从 0.2 放宽
      expect(after).toBeLessThan(0.3)
      await decision.fiber.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('TODO_PROMPT（装配 todo_write 时追加，静态 system 稳定性）', () => {
  it('assembleSystemPrompt({todo:true}) 含进度清单模块，缺省不含', () => {
    expect(assembleSystemPrompt({ todo: true })).toContain('进度清单')
    expect(assembleSystemPrompt({ todo: true })).toContain('todo_write')
    // 缺省（不装配 todo）不含——静态前缀字节稳定
    expect(assembleSystemPrompt({})).not.toContain('进度清单')
    expect(TODO_PROMPT).toContain('todo_write')
  })
})

describe('GOAL_PROMPT / PLAN_PROMPT（装配 goal/plan 工具时追加，静态 system 稳定性）', () => {
  it('assembleSystemPrompt({goal:true,plan:true}) 含目标与计划模块，缺省不含', () => {
    expect(assembleSystemPrompt({ goal: true })).toContain('goal create')
    expect(assembleSystemPrompt({ goal: true })).toContain('为什么做')
    expect(assembleSystemPrompt({ plan: true })).toContain('enter_plan_mode')
    expect(assembleSystemPrompt({ plan: true })).toContain('exit_plan_mode')
    // 缺省（不装配 goal/plan）不含——静态前缀字节稳定
    expect(assembleSystemPrompt({})).not.toContain('goal create')
    expect(assembleSystemPrompt({})).not.toContain('enter_plan_mode')
    expect(GOAL_PROMPT).toContain('goal')
    expect(PLAN_PROMPT).toContain('enter_plan_mode')
  })
})

describe('SUBAGENT_PROMPT（装配 subagent 工具时追加，静态 system 稳定性）', () => {
  it('assembleSystemPrompt({subagent:true}) 含子代理模块，缺省不含', () => {
    expect(assembleSystemPrompt({ subagent: true })).toContain('run_in_background')
    expect(assembleSystemPrompt({ subagent: true })).toContain('task=subagent:') // 归一后：子代理查询也走 task_list
    expect(assembleSystemPrompt({ subagent: true })).toContain('subagent_stop')
    // 缺省（不装配 subagent）不含——静态前缀字节稳定
    expect(assembleSystemPrompt({})).not.toContain('task=subagent:')
    expect(SUBAGENT_PROMPT).toContain('run_in_background')
  })
})

describe('WORKFLOW_PROMPT（装配 workflow 工具时追加，静态 system 稳定性）', () => {
  it('assembleSystemPrompt({workflow:true}) 含工作流编排模块，缺省不含', () => {
    expect(assembleSystemPrompt({ workflow: true })).toContain('nodes')
    expect(assembleSystemPrompt({ workflow: true })).toContain('dependsOn')
    // 缺省（不装配 workflow）不含——静态前缀字节稳定
    expect(assembleSystemPrompt({})).not.toContain('dependsOn')
    expect(WORKFLOW_PROMPT).toContain('workflow')
    expect(WORKFLOW_PROMPT).toContain('dependsOn')
  })
})

describe('SESSION_SEARCH_PROMPT（装配 session_search 工具时追加，静态 system 稳定性）', () => {
  it('assembleSystemPrompt({sessionSearch:true}) 含检索模块，缺省不含', () => {
    expect(assembleSystemPrompt({ sessionSearch: true })).toContain('session_search')
    expect(assembleSystemPrompt({ sessionSearch: true })).toContain('检索面')
    // 缺省（不装配 session_search）不含——静态前缀字节稳定
    expect(assembleSystemPrompt({})).not.toContain('session_search')
    expect(SESSION_SEARCH_PROMPT).toContain('session_search')
  })

  it('★ 指引点名「本会话被压缩掉的历史也在检索面内」（P1-30：压缩后别凭摘要猜）', () => {
    // 此前只说「跨会话」⇒ 模型压缩后不会想到搜本会话被折叠的部分（这正是「尾巴不可寻址」的后果）。
    expect(SESSION_SEARCH_PROMPT).toContain('本会话被压缩掉的旧历史同样在检索面内')
    expect(SESSION_SEARCH_PROMPT, '还得告诉模型它会在哪看到这个信号').toContain('折叠了')
    expect(SESSION_SEARCH_PROMPT, '反面也说清：不许凭摘要猜/重问用户').toContain('别凭摘要猜')
  })
})

describe('多工件产出的并行指引（2026-09-15 补；2026-11-25 限缩为「用户明确要的」）', () => {
  it('★ subagent 指引：**用户明确要求的**多个工件可 fan-out，并明确「单工件内部别拆」', () => {
    // 2026-11-25 改口径：原来写的是无条件的「多工件产出」，模型读成「分析类任务也该产出多个文件」，
    // 于是自造了 7 份报告（见下面「交付物范围」那组判据）。现在限定为「用户明确要求的」。
    expect(SUBAGENT_PROMPT).toContain('用户明确要求的多个工件')
    expect(SUBAGENT_PROMPT).toContain('别拆') // 反面也说清：单工件内部步骤天然串行，拆了只多信任跳转
  })

  it('★ workflow 指引：多工件同样用 DAG（限用户明确要的那批）；有依赖的加 dependsOn', () => {
    expect(WORKFLOW_PROMPT).toContain('多工件产出同理')
    expect(WORKFLOW_PROMPT).toContain('不要自己发明')
    expect(WORKFLOW_PROMPT).toContain('dependsOn')
  })
})

/**
 * 上下文块的**去重窗口**（2026-09-22 自审轻项）：原先只跟**最后一条** `context` 块逐字比 ——
 * 于是「本轮有提醒（块 = A+提醒）→ 下轮提醒消费掉（块 = A）」会**来回各追加一次**，
 * 多两条 `context/injected`、且前缀从该点起重算（缓存白炸一次）。改成跟**最近 K 条**比即可。
 */
describe('shouldInjectContext（去重窗口）', () => {
  it('完全相同的块（历史里出现过）⇒ 不注入', () => {
    expect(shouldInjectContext(['A', 'B'], 'B')).toBe(false)
    expect(shouldInjectContext(['A', 'B'], 'A'), '不是最后一条也算出现过').toBe(false)
  })

  it('★ 提醒进出不再来回重写：历史里有 `A+提醒`，现在要注入 `A` ⇒ 跳过（A 是它的前缀，没有新信息）', () => {
    expect(shouldInjectContext(['A+提醒'], 'A')).toBe(false)
  })

  it('反向要**注入**：历史上只有 `A`，这一轮多了提醒（`A+提醒`）⇒ 那是新信息', () => {
    expect(shouldInjectContext(['A'], 'A+提醒')).toBe(true)
  })

  it('真·新块 ⇒ 注入', () => {
    expect(shouldInjectContext(['A', 'B'], 'C')).toBe(true)
    expect(shouldInjectContext([], 'A')).toBe(true)
  })

  it('窗口有界：超出窗口的老块不算（防「很久以前注入过」把新块吃掉）', () => {
    const 历史 = ['老块', ...Array.from({ length: 5 }, (_, i) => `新${i}`)]
    expect(shouldInjectContext(历史, '老块', 5), '窗口 5 ⇒ 老块在窗外').toBe(true)
    expect(shouldInjectContext(历史, '老块', 6)).toBe(false)
  })
})


/**
 * 提问口径（`spec/ask-user-question.md` 演进，2026-11-25）。
 *
 * 现场：用户在 TUI 里敲了两个字 `你很`，模型弹出一个四选一菜单问「你想让我做什么」——
 * 工具 description 只说「向用户提问以澄清需求/偏好/选择」，**没有一条说什么时候不该用**。
 * 三家参考（dsh / codex / claudecode）都有「先探索、只问用户拥有的选择或实质歧义」这条；
 * 本仓把它落成**按工具在场装配**的行为模块，而不是恒在的噪音。
 */
describe('ASK_PROMPT（装配 ask_user_question 时追加）', () => {
  it('★ 缺省不追加（没有提问通道的入口不该被教怎么提问）', () => {
    expect(assembleSystemPrompt({}), '没有 ask 开关 ⇒ 不提').not.toContain('对话澄清不要用它')
  })

  it('★ 追加后四条硬口径都在：先探索 / 两类才问 / 选项真实+推荐 / 对话澄清用文本', () => {
    const p = assembleSystemPrompt({ ask: true })
    expect(p).toContain(ASK_PROMPT)
    expect(p).toContain('先用只读探索查清能查到的事实')
    expect(p).toContain('用户拥有的选择')
    expect(p).toContain('实质性歧义')
    expect(p).toContain('（推荐）')
    expect(p).toContain('对话澄清不要用它')
    expect(p, '计划模式那条：问方案，不问「计划行不行」').toContain('exit_plan_mode')
  })
})

/**
 * 交付物范围（2026-11-25 现场）：用户只问「具体分析下这些项目」，助手自己写了 7 份
 * `.daluo/analysis/*.md`（148K），并因此触发「改过文件必须验证」的完成门（9 分钟 verify.sh +
 * 独立复核）。根因是提示词里「多工件产出」被写成了一条**主动**引导，而「别自作主张造文件」没有。
 *
 * 判据钉两半：① 核心纪律里有「回复即交付」（且点名「用户明确要文件/报告」这个前提）；
 * ② 子代理/工作流那两条引导被**限缩**成「用户明确要求的」，不再是无条件鼓励产出工件。
 */
describe('交付物范围（回复即交付，不自作主张写文件）', () => {
  it('★ 核心纪律：没被要文件就不要落盘，答案写在回复里', () => {
    const p = assembleSystemPrompt({})
    expect(p).toContain('回复即交付')
    expect(p).toContain('除非他明确要「文件 / 报告 / 文档 / 落盘」')
    expect(p, '要说清代价：写文件 = 改工作区 + 触发验证门').toContain('写文件是**改工作区**')
  })

  it('★ 多工件引导被限缩（不再是「可以 fan-out 一批自己定的交付物」）', () => {
    const 子 = assembleSystemPrompt({ subagent: true })
    expect(子).toContain('用户明确要求的多个工件')
    expect(子, '旧的无限定说法不复存在').not.toContain('**多工件产出**（多页面')
    const 流 = assembleSystemPrompt({ workflow: true })
    expect(流).toContain('限「用户明确要的那批交付物」，不要自己发明')
  })
})

/**
 * 与 claudecode / codex 的提示词对齐（2026-11-25，用户「对齐 claudecode，codex 的提示词，可以直接复制改改；
 * 提示词不算抄」）。取源是**逐条读过原文后改写**，不是凭印象：
 * - claudecode `src/constants/prompts.ts` 的 `getSimpleDoingTasksSection` / `getActionsSection` /
 *   `getUsingYourToolsSection` / `getSimpleToneAndStyleSection` / `getOutputEfficiencySection` /
 *   `getSessionSpecificGuidanceSection`；
 * - codex `codex-rs/protocol/src/prompts/base_instructions/default.md`（AGENTS.md 作用域、preamble、
 *   planning、validating、ambition vs precision、final answer 格式）与 `core/gpt_5_codex_prompt.md`
 *   （dirty worktree / 不 amend / 意外改动停下问 / review mindset / 破坏性 git）。
 *
 * 判据只钉**本仓要有**的那几条（不复述全文——复述过的清单必然漂；清单以 `CORE_SYSTEM` 为准）。
 */
describe('与 claudecode / codex 对齐的提示词口径', () => {
  const core = assembleSystemPrompt({})

  it('★ 沟通：工具调用前先说要做什么 / 长任务给进展 / 用户看不到命令输出', () => {
    expect(core).toContain('调用工具前先说要做什么')
    expect(core).toContain('长任务给阶段性进展')
    expect(core).toContain('用户看不到命令输出')
  })

  it('★ 引用格式与输出风格：路径:行号 / 不用 emoji / 工具调用前不用冒号 / 不猜 URL', () => {
    expect(core).toContain('路径:行号')
    expect(core).toContain('不用 emoji')
    expect(core).toContain('不要在工具调用前用冒号引出')
    expect(core).toContain('不猜 URL')
    expect(core).toContain('默认简洁')
  })

  it('★ 做事：不为不可能场景加防御 / 安全（OWASP）/ 不给时间估计 / 野心与精准分场合 / review 先行发现', () => {
    expect(core).toContain('不为不可能的场景加防御')
    expect(core).toContain('OWASP')
    expect(core).toContain('不给时间估计')
    expect(core).toContain('野心与精准要分场合')
    expect(core).toContain('review 请求按代码评审走')
  })

  it('★ 工作区纪律（codex 的脏工作树四条）', () => {
    expect(core).toContain('绝不还原你没做的改动')
    expect(core).toContain('不 amend 已提交的东西')
    expect(core).toContain('发现意外改动立刻停下问')
    expect(core).toContain('破坏性 git 一律先确认')
  })

  it('★ 本仓特色不许被对齐冲掉：完成门 / 豁免 / 如实报告 / 可逆性', () => {
    expect(core).toContain('这是硬性核验，不是建议')
    expect(core).toContain('declare_unverifiable')
    expect(core).toContain('如实报告')
    expect(core).toContain('一次授权不等于所有上下文的授权')
    expect(core).toContain('回复即交付')
  })
})

/**
 * 第二轮对齐（2026-11-25 续，用户「还有没抄完的吗，全面看看」）。
 *
 * 这一轮补的是**跨调用的行为口径**（不是单条工具描述）：被拒后怎么办、并行调用、提交纪律、
 * 系统注入块与压缩、安全边界、TODO 纪律、子代理派活写法与「别偷看」。取源同上一条（claudecode
 * `getSystemRemindersSection` / `BashTool/prompt.ts` 的 git safety / `CYBER_RISK_INSTRUCTION` /
 * `TodoWriteTool/prompt.ts` / `AgentTool/prompt.ts`；codex 的 escalation 与 preamble）。
 */
describe('第二轮对齐：跨调用行为口径', () => {
  const core = assembleSystemPrompt({})

  it('★ 被拒绝不要原样重试（按结构化理由换做法，或问人）', () => {
    expect(core).toContain('被拒绝不要原样重试')
    expect(core).toContain('policy / Guardian / 用户拒绝')
  })

  it('★ 无依赖的调用同一轮并行发出（有依赖的串行）', () => {
    expect(core).toContain('无依赖的多个调用同一轮并行发出')
    expect(core).toContain('有依赖的必须串行')
  })

  it('★ 提交纪律：只在明确要求时提交 / 显式点名文件 / 不 amend / 不跳钩子 / 不 push', () => {
    expect(core).toContain('只在用户明确要求时提交')
    expect(core).toContain('不用 git add -A')
    expect(core).toContain('不 amend、不跳过钩子')
    expect(core).toContain('**不 push**')
  })

  it('★ 系统注入块与压缩：分得清事实来源，别因摘要重问用户', () => {
    expect(core).toContain('带 context 标记的注入块')
    expect(core).toContain('不要因为摘要就重问用户')
  })

  it('★ 安全边界（授权测试可帮；DoS/供应链/恶意规避要拒）', () => {
    expect(core).toContain('安全边界')
    expect(core).toContain('DoS')
    expect(core).toContain('供应链投毒')
  })

  it('★ 交互式命令不进 bash（否则挂到超时）', () => {
    expect(core).toContain('交互式命令')
    expect(core).toContain('vim/top/less')
  })

  it('★ TODO 纪律：3 步以上才用 / 做完立刻标 / 同时只一个 in_progress / 没真完成不许标 completed', () => {
    expect(TODO_PROMPT).toContain('3 步以上')
    expect(TODO_PROMPT).toContain('做完立刻置 completed')
    expect(TODO_PROMPT).toContain('只允许一个 in_progress')
    expect(TODO_PROMPT).toContain('没真完成不许标 completed')
  })

  it('★ 子代理派活：写清目标与已排除的、不外包理解、别偷看、别编结果', () => {
    expect(SUBAGENT_PROMPT).toContain('像交代刚进门的同事')
    expect(SUBAGENT_PROMPT).toContain('别写「根据你的发现去修」')
    expect(SUBAGENT_PROMPT).toContain('别偷看')
    expect(SUBAGENT_PROMPT).toContain('不要替它编结果')
  })
})

/**
 * 外部 hook 的口径（2026-11-25，对齐 claudecode 的 `getHooksSection`）。
 *
 * 为什么要：本仓有 `hooks.commands`（pre 的 deny + post 的 additionalContext），被拦时模型只看到
 * 一句「外部 hook 的说明：…」——没有上下文，很容易当成系统故障去绕（换工具重试同一条命令）。
 * 对照件：claudecode 明确「把 hook 反馈**当作用户给的**；被拦就调整，调整不了让用户查 hook 配置」。
 */
describe('HOOKS_PROMPT（配置了外部 hook 时追加）', () => {
  it('★ 缺省不追加；开了才追加（静态前缀不因没配 hook 而变）', () => {
    expect(assembleSystemPrompt({})).not.toContain('外部检查（hooks）')
    expect(assembleSystemPrompt({ hooks: true })).toContain(HOOKS_PROMPT)
  })

  it('★ 三条口径：当作用户的要求 / 被拦先调整不重试 / hook 失败不是同意也不是反对', () => {
    expect(HOOKS_PROMPT).toContain('当作用户的要求对待')
    expect(HOOKS_PROMPT).toContain('不是重试同一条')
    expect(HOOKS_PROMPT).toContain('那是**检查没跑成**')
  })

  it('★ 接线：request-step 从 decision 读 hook 服务并传 `hooks`（不是只加了个开关没人传）', async () => {
    // 真装配要起一整套（LLM/decision/hook 子进程），这一条只钉**接线形态**：
    // 读的是装配层 provide 的那个服务（`EXTERNAL_HOOKS_SERVICE`），且结果真的传进 assembleSystemPrompt。
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const src = await fs.readFile(path.join(process.cwd(), 'packages/core/src/agent/request-step.ts'), 'utf8')
    expect(src).toContain('ctx.decision?.get(EXTERNAL_HOOKS_SERVICE)')
    expect(src).toContain('hooks: hasHooks')
  })
})
