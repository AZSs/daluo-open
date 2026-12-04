import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { AgentRunner } from '../../src/agent/runner.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { LOAD_TOOLS } from '../../src/agent/tools/names.ts'
import { 无会话暴露面, 解析工具组 } from '../../src/agent/tool-groups.ts'
import { 波间命令运行器 } from '../../src/agent/workflow/command-runner.ts'
import { LlmClient } from '../../src/llm/client.ts'
import { EventLog } from '../../src/session/event-log.ts'
import { foldSession } from '../../src/session/fold.ts'
import { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * `V-07`：工具组按需激活（spec/tool-groups.md AC-1..5）。
 *
 * 关键面：配置未设置时**零变化**；激活只经 `load_tools` 显式发生、落 `tools/activated` 事件；
 * request 过滤与 dispatch 拒绝读**同一份 fold 激活态**（新进程续跑仍激活）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
  delete process.env.DALUO_TOOL_GROUPS
})

async function 临时日志(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-groups-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}

function 文器(name: string): Tool & { run: ReturnType<typeof vi.fn> } {
  return {
    name,
    description: `测试工具 ${name}`,
    readOnly: true,
    parameters: { type: 'object', properties: {} },
    run: vi.fn(async () => ({ kind: 'success' as const, output: `${name}-ran` })),
  }
}

function 响应(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

const 文本 = (content = '好的'): Response =>
  响应({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] })

const 调工具 = (id: string, name: string, args: Record<string, unknown>): Response =>
  响应({
    choices: [{
      index: 0,
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
    }],
  })

interface 一次跑 {
  logFile: string
  bodies: { tools?: { function: { name: string } }[] }[]
  fetchMock: ReturnType<typeof vi.fn>
}

async function 跑(options: {
  tools: Tool[]
  responses: Response[]
  prompt?: string
  logFile?: string
}): Promise<一次跑> {
  const logFile = options.logFile ?? await 临时日志()
  const bodies: { tools?: { function: { name: string } }[] }[] = []
  let i = 0
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string) as { tools?: { function: { name: string } }[] })
    const r = options.responses[Math.min(i, options.responses.length - 1)]!
    i += 1
    return r
  })
  const decision = new Context()
  try {
    await new AgentRunner().run({
      prompt: options.prompt ?? '开始',
      sessionId: 's1',
      logFile,
      llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch),
      decision,
      tools: options.tools,
      // 只测工具面，不需要项目文档/检索等外部面
      projectDocsDisabled: true,
    })
  } finally {
    await decision.fiber.dispose()
  }
  return { logFile, bodies, fetchMock }
}

const 工具名 = (b: { tools?: { function: { name: string } }[] }): string[] =>
  (b.tools ?? []).map((t) => t.function.name)

/** 一条事件（按 type + 谓词）。 */
function 事件s(logFile: string, type: string) {
  return EventLog.restore(logFile).then((log) => log.snapshot().filter((e) => e.type === type))
}

describe('[AC-1] 未配置工具组 ⇒ 零变化（无 load_tools、无过滤）', () => {
  it('★ 无 env 与 env={} 的工具面逐字节相同；没有 load_tools / tools/activated', async () => {
    const x = 文器('x_tool')
    const y = 文器('y_tool')
    delete process.env.DALUO_TOOL_GROUPS
    const 无配置 = await 跑({ tools: [x, y], responses: [文本()] })

    process.env.DALUO_TOOL_GROUPS = '{}'
    const 空对象 = await 跑({ tools: [x, y], responses: [文本()] })

    expect(工具名(无配置.bodies[0]!), '两个工具都可见').toEqual(expect.arrayContaining(['x_tool', 'y_tool']))
    expect(工具名(无配置.bodies[0]!)).not.toContain(LOAD_TOOLS)
    expect(JSON.stringify(无配置.bodies[0]!.tools), '空对象 = 未配置 ⇒ 工具面逐字节相同')
      .toBe(JSON.stringify(空对象.bodies[0]!.tools))

    const log = await EventLog.restore(无配置.logFile)
    expect(log.state.activatedToolGroups, '零配置没有激活态').toEqual([])
    expect(log.snapshot().filter((e) => e.type === 'tools/activated')).toHaveLength(0)
  })
})

describe('[AC-2] load_tools 激活后，下一请求出现该组工具且 prompt/system 记录新工具面', () => {
  it('★ 第一请求没有 x_tool、有 load_tools；激活 k 后第二请求出现 x_tool', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ k: ['x_tool'] })
    const x = 文器('x_tool')
    const y = 文器('y_tool')
    const { logFile, bodies } = await 跑({
      tools: [x, y],
      responses: [调工具('c1', LOAD_TOOLS, { groups: ['k'] }), 文本('激活完了')],
    })

    expect(工具名(bodies[0]!), '未激活时 x_tool 不可见').not.toContain('x_tool')
    expect(工具名(bodies[0]!), '未分组工具 y_tool 始终可见').toContain('y_tool')
    expect(工具名(bodies[0]!), 'load_tools 本身可见').toContain(LOAD_TOOLS)
    expect(工具名(bodies[1]!), '下一请求才出现 x_tool').toContain('x_tool')

    const log = await EventLog.restore(logFile)
    expect(log.state.activatedToolGroups).toEqual(['k'])
    const 激活事件s = log.snapshot().filter((e) => e.type === 'tools/activated')
    expect(激活事件s).toHaveLength(1)
    expect(激活事件s[0]!.type === 'tools/activated' ? 激活事件s[0]!.groups : []).toEqual(['k'])
    const 系统s = log.snapshot().filter((e) => e.type === 'prompt/system')
    const 最后 = 系统s.at(-1)
    expect(最后?.type === 'prompt/system' ? 最后.tools : []).toContain('x_tool')
  })
})

describe('[AC-3] 未激活工具直接被 dispatch 拒（不执行、无副作用）', () => {
  it('★ 直接调 x_tool ⇒ 错误结果点名组与 load_tools；工具 run 零调用', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ k: ['x_tool'] })
    const x = 文器('x_tool')
    const { logFile } = await 跑({
      tools: [x],
      responses: [调工具('c1', 'x_tool', {}), 文本('被拒了')],
    })
    expect(x.run, '未激活不得执行').not.toHaveBeenCalled()
    const 结果s = await 事件s(logFile, 'tool/result')
    expect(结果s).toHaveLength(1)
    const 输出 = 结果s[0]!.type === 'tool/result' ? 结果s[0]!.output : undefined
    expect(输出).toMatchObject({ code: 'tool-group-inactive' })
    expect(String((输出 as { error?: string }).error)).toContain('k')
    expect(String((输出 as { error?: string }).error)).toContain(LOAD_TOOLS)
    // 没有激活事件（被拒的调用不是激活）
    expect((await EventLog.restore(logFile)).state.activatedToolGroups).toEqual([])
  })
})

describe('[AC-4] 激活态来自 fold：新进程续跑仍激活', () => {
  it('★ 第一次 run 激活 k；同一 logFile 第二次 run（新 AgentRunner）第一请求就带 x_tool', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ k: ['x_tool'] })
    const x = 文器('x_tool')
    const 第一次 = await 跑({
      tools: [x],
      responses: [调工具('c1', LOAD_TOOLS, { groups: ['k'] }), 文本('ok')],
    })
    // 模拟新进程：只从磁盘日志恢复（EventLog.restore 已在 跑 里按 logFile 重放）
    const 第二次 = await 跑({
      tools: [文器('x_tool')],
      responses: [文本('继续')],
      prompt: '继续',
      logFile: 第一次.logFile,
    })
    expect(工具名(第二次.bodies[0]!), '重放后激活态仍在').toContain('x_tool')
    const log = await EventLog.restore(第一次.logFile)
    expect(log.state.activatedToolGroups).toEqual(['k'])
  })
})

describe('[AC-5] DALUO_TOOL_GROUPS 坏值 fail loud 并点名', () => {
  it('★ 坏 JSON / 不存在的工具 / 非法组名 / 重复组名 都抛', () => {
    expect(() => 解析工具组('{bad', ['x'])).toThrow(/DALUO_TOOL_GROUPS/)
    expect(() => 解析工具组(JSON.stringify({ k: ['nope'] }), ['x'])).toThrow(/不存在的工具名/)
    expect(() => 解析工具组(JSON.stringify({ Bad: ['x'] }), ['x'])).toThrow(/组名非法/)
    expect(() => 解析工具组('{"k":["x"],"k":["x"]}', ['x'])).toThrow(/重复组名/)
    expect(() => 解析工具组(JSON.stringify({ k: 'x' }), ['x'])).toThrow(/非空工具名数组/)
  })

  it('旧名归一（T-04）：组里写 write_file 也认，不因改名把旧配置判成「不存在的工具名」', () => {
    const config = 解析工具组(JSON.stringify({ k: ['write_file'] }), ['write'])
    expect(config?.组们('write')).toEqual(['k'])
  })

  it('别名/大小写也认（T-05）：Task 与 Write 按装配目录归一', () => {
    expect(解析工具组(JSON.stringify({ k: ['Write'] }), ['write'])?.组们('write')).toEqual(['k'])
    expect(解析工具组(JSON.stringify({ k: ['Task'] }), ['subagent'])?.组们('subagent')).toEqual(['k'])
  })

  it('★ 启动即抛：坏配置的 run reject，工具不执行', async () => {
    process.env.DALUO_TOOL_GROUPS = '{bad'
    const x = 文器('x_tool')
    const decision = new Context()
    try {
      await expect(new AgentRunner().run({
        prompt: '开始', sessionId: 's1', logFile: await 临时日志(),
        llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => 文本()) as unknown as typeof fetch),
        decision, tools: [x], projectDocsDisabled: true,
      })).rejects.toThrow(/DALUO_TOOL_GROUPS/)
    } finally {
      await decision.fiber.dispose()
    }
    expect(x.run).not.toHaveBeenCalled()
  })
})

describe('[P0] 工具名校验只在全量装配目录做一次（收窄子 run 不抛）', () => {
  it('★ 组含 write：assembleTools 全量校验通过；收窄后的子 run 启动不抛、被收窄工具仍不可见', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ files: ['write'] })
    const { assembleTools } = await import('../../src/agent/assembly.ts')
    // 全量装配目录（任何 restrict 之前）：write 存在 ⇒ 校验通过
    const asm = await assembleTools({ cwd: process.cwd(), env: { ...process.env }, enableMcp: false, enableSessionIndex: false })
    expect(asm.tools.some((t) => t.name === 'write')).toBe(true)

    // 收窄子 run（模拟 verifier/subagent 的 tool 子集）：启动**不抛**，且 write 不在可见面
    const x = 文器('x_tool')
    const 子 = await 跑({ tools: [x], responses: [文本('子会话跑完')] })
    const 名 = 工具名(子.bodies[0]!)
    expect(名, '被收窄的工具不可见').not.toContain('write')
    // 旧名也不能漏（数组 toContain 是严格相等，`write_file` 不会被 `write` 抓到）
    expect(名, '被收窄的工具不可见').not.toContain('write')
    expect(名, '旧名泄漏').not.toContain('write_file')
    expect(名).toContain('x_tool')
    // 子会话不继承母会话激活（从空激活集开始）
    expect((await EventLog.restore(子.logFile)).state.activatedToolGroups).toEqual([])
  })

  it('★ 全量装配目录里写了不存在的工具 ⇒ assembleTools 启动即 fail loud', async () => {
    const { assembleTools } = await import('../../src/agent/assembly.ts')
    await expect(assembleTools({
      cwd: process.cwd(),
      env: { ...process.env, DALUO_TOOL_GROUPS: JSON.stringify({ g: ['nope_tool'] }) },
      enableMcp: false,
      enableSessionIndex: false,
    })).rejects.toThrow(/不存在的工具名/)
  })
})

describe('★ 校验抛错时已起的资源必须收口（2026-12-04 外部审计 `session-runtime.md`）', () => {
  it('工具组目录校验失败 ⇒ 已注入的 LSP 被 close，句柄不泄漏', async () => {
    const { assembleTools } = await import('../../src/agent/assembly.ts')
    let 关闭 = 0
    const lsp = {
      tool: 文器('lsp_tool'),
      probe: async () => '',
      close: async () => {
        关闭 += 1
      },
    }
    // 前置：组值里写一个不存在的工具名 ⇒ 装配尾部 fail loud（改前：抛在这里，close() 永不可达）
    await expect(
      assembleTools({
        cwd: process.cwd(),
        env: { ...process.env, DALUO_TOOL_GROUPS: JSON.stringify({ g: ['nope_tool'] }) },
        lsp,
        enableMcp: false,
        enableSessionIndex: false,
        enableDocIndex: false,
      }),
    ).rejects.toThrow(/不存在的工具名/)
    expect(关闭, '装配失败不该把已起的资源留在外面').toBe(1)
  })
})

describe('★ 收口逐个试、原始错误不被盖掉（2026-12-04 第三轮对抗）', () => {
  it('lsp.close() 抛错 ⇒ 仍照原样抛「工具组配错」，且不把 close 的错误当结果', async () => {
    const { assembleTools } = await import('../../src/agent/assembly.ts')
    let 关了 = 0
    const lsp = {
      tool: 文器('lsp_tool'),
      probe: async () => '',
      close: async () => {
        关了 += 1
        throw new Error('lsp close 炸了')
      },
    }
    // 改前：`await lsp?.close()` 一抛就跳出收口，后面的 MCP/索引全不关，且抛出去的是 close 的错误——
    // 调用方看到「lsp close 炸了」，根本不知道真正的原因是工具组配错。
    await expect(
      assembleTools({
        cwd: process.cwd(),
        env: { ...process.env, DALUO_TOOL_GROUPS: JSON.stringify({ g: ['nope_tool'] }) },
        lsp,
        enableMcp: false,
        enableSessionIndex: false,
        enableDocIndex: false,
      }),
    ).rejects.toThrow(/不存在的工具名/)
    expect(关了, '收口仍然执行了').toBe(1)
  })
})

describe('[P1-1] REPL 内层也受工具组门约束（executeCall 单一实现）', () => {
  it('★ 脚本里调未激活的 hidden_tool ⇒ 被拒，工具 run 零调用', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ k: ['hidden_tool'] })
    const hidden = 文器('hidden_tool')
    let 内层: { ok: boolean; output: unknown } | undefined
    const outer: Tool = {
      name: 'repl_outer',
      description: '测试用 REPL 外壳（replScoped）',
      readOnly: true,
      parameters: { type: 'object', properties: {} },
      replScoped: true,
      run: async (input) => {
        const exec = (input as { replExec: (n: string, i: unknown) => Promise<{ ok: boolean; output: unknown }> }).replExec
        内层 = await exec('hidden_tool', {})
        return { kind: 'success' as const, output: 'outer-done' }
      },
    }
    await 跑({ tools: [outer, hidden], responses: [调工具('c1', 'repl_outer', {}), 文本('ok')] })
    expect(hidden.run, 'REPL 内层也不得执行未激活工具').not.toHaveBeenCalled()
    expect(内层).toBeDefined()
    expect(内层!.ok).toBe(false)
    expect(String(内层!.output)).toContain('k')
    expect(String(内层!.output)).toContain(LOAD_TOOLS)
  })
})

describe('[P2] 激活事件的契约与 fold 边界', () => {
  it('★ schema 禁止空 groups；fold 对事件内部重复组也只算一次', () => {
    expect(SessionEvent.safeParse({
      sessionId: 's1', seq: 1, ts: '2026-11-29T00:00:00.000Z', type: 'tools/activated', groups: [],
    }).success, '空事件在契约层被拒').toBe(false)
    const state = foldSession([{
      sessionId: 's1', seq: 1, ts: '2026-11-29T00:00:00.000Z', type: 'tools/activated', groups: ['k', 'k'],
    } as SessionEvent])
    expect(state.activatedToolGroups, '事件内部重复只算一次').toEqual(['k'])
  })

  it('★ 串行重复激活同一组 ⇒ 不落第二次事件（空增量不写）', async () => {
    process.env.DALUO_TOOL_GROUPS = JSON.stringify({ k: ['x_tool'] })
    const x = 文器('x_tool')
    const { logFile } = await 跑({
      tools: [x],
      responses: [调工具('c1', LOAD_TOOLS, { groups: ['k'] }), 调工具('c2', LOAD_TOOLS, { groups: ['k'] }), 文本('ok')],
    })
    const 事件s = await EventLog.restore(logFile).then((log) => log.snapshot().filter((e) => e.type === 'tools/activated'))
    expect(事件s, '第二次是空增量 ⇒ 不写事件').toHaveLength(1)
    expect((await EventLog.restore(logFile)).state.activatedToolGroups).toEqual(['k'])
  })
})

describe('[P1-3] 旁路载体的决定（MCP 无会话 / workflow 波间门）', () => {
  it('★ daluo mcp：配置分组时不暴露分组内工具（没有激活通道）', () => {
    const config = 解析工具组(JSON.stringify({ k: ['x_tool'] }))
    const tools = [{ name: 'x_tool' }, { name: 'y_tool' }]
    expect(无会话暴露面(tools, config).map((t) => t.name), '只暴露未分组工具').toEqual(['y_tool'])
    expect(无会话暴露面(tools, undefined).map((t) => t.name), '未配置 ⇒ 原样').toEqual(['x_tool', 'y_tool'])
  })

  it('★ workflow 波间门：bash 被分组且未激活 ⇒ 拒绝执行、不调 bash.run；激活后放行', async () => {
    const bash = 文器('bash')
    const config = 解析工具组(JSON.stringify({ k: ['bash'] }))
    const 拒绝 = 波间命令运行器({ bash, 工具组: config, activated: () => [] })
    const out = await 拒绝('echo hi')
    expect(out.kind).toBe('error')
    expect(String((out as { message: string }).message)).toContain(LOAD_TOOLS)
    expect(bash.run, '门不能绕过组门执行命令').not.toHaveBeenCalled()

    const 放行 = 波间命令运行器({ bash, 工具组: config, activated: () => ['k'] })
    expect((await 放行('echo hi')).kind).toBe('success')
    expect(bash.run).toHaveBeenCalledTimes(1)
  })
})
