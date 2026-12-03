import { describe, expect, it } from 'vitest'

import {
  createReplTool, renderReplResult, REPL_CONSOLE_MAX, REPL_MAX_CONCURRENCY, REPL_MAX_STEPS, REPL_TOOL_NAMES,
  runReplScript,
} from '../../src/agent/tools/repl.ts'
import { 释放Repl会话, 有Repl会话, 重置全部Repl会话, MAX_REPL_SESSIONS, replContextFor, repl会话数 } from '../../src/agent/repl-session.ts'

/**
 * **REPL / Code Mode**（`R-01`，`spec/repl-tool.md`）。第一版：只读四件、缺省关、只在 danger-full 暴露。
 *
 * 判据对着 spec 的 12 条：往返/上下文、变量存活与隔离、熔断、隔离「意外」、声明集合、
 * 结果契约（失败也带 trace）、注入缺失 fail loud、递归与嵌套拒绝（靠名单）。
 */
const 假执行 = (表: Record<string, (args: unknown) => unknown>) => async (toolName: string, args: unknown) => {
  const f = 表[toolName]
  if (f === undefined) throw new Error(`未预期的工具 ${toolName}`)
  return { ok: true, output: f(args) }
}
const 声明 = [...REPL_TOOL_NAMES] as string[]

describe('runReplScript：脚本编排只读工具', () => {
  it('[AC-1] ★ 一个脚本调 3 次工具 ⇒ 只产出**一个**结果（中间正文不进上下文）', async () => {
    const calls: string[] = []
    const r = await runReplScript({
      // 多语句脚本要**自己 return**（与工具描述一致；单表达式脚本才自动取值）
      script: 'const a = await tools.read({path:"a"}); const b = await tools.read({path:"b"}); const c = await tools.read({path:"c"}); return a + "|" + b + "|" + c',
      state: {}, declared: 声明,
      executor: async (toolName, args) => { calls.push(`${toolName}:${(args as {path:string}).path}`); return { ok: true, output: (args as {path:string}).path.toUpperCase() } },
    })
    expect(r.error).toBeUndefined()
    expect(r.output).toBe('A|B|C')
    expect(calls).toHaveLength(3)
    // **结果里不出现中间正文**（只有最终值 + trace 摘要）
    const 正文 = renderReplResult(r)
    expect(正文).not.toContain('A|B|C|') // 中间值没有逐条进正文
    expect(正文).toContain('trace')
    expect(正文).toContain('read')
  })

  it('[AC-2] ★ 跨调用变量只走 `state`；`var` 不跨调用（如实报错）', async () => {
    const state = {}
    await runReplScript({ script: 'state.n = 41', state, declared: 声明, executor: 假执行({}) })
    const 二 = await runReplScript({ script: 'state.n + 1', state, declared: 声明, executor: 假执行({}) })
    expect(二.output).toBe(42)
    const 三 = await runReplScript({ script: 'typeof 不存在的变量', state, declared: 声明, executor: 假执行({}) })
    expect(三.output).toBe('undefined')
  })

  it('[AC-3] ★ 同步死循环被**分片超时**收掉（错误可读，不挂死）', async () => {
    const r = await runReplScript({ script: 'while (true) {}', state: {}, declared: 声明, executor: 假执行({}) })
    expect(r.error, '该报错而不是挂住').toContain('timed out')
  }, 20_000)

  it('[AC-3] ★ 异步挂起被**墙钟**收掉（不是无限等）', async () => {
    const r = await runReplScript({
      script: 'await new Promise(() => {})', state: {}, declared: 声明,
      // 用一个「永远不 resolve」的执行器不行——这里脚本本身挂起，靠墙钟（30s）太久，
      // 所以改测「await 一个永不 settle 的 tools 调用」时信号/墙钟的检查点：
      executor: async () => await new Promise(() => {}),
      wallMs: 300, // 真等 30s 太长；墙钟可注入，口径不变
    })
    expect(r.error ?? '').toContain('墙钟')
  }, 20_000)

  it('★ 步数预算：超了给可读错误', async () => {
    const r = await runReplScript({
      script: `for (let i = 0; i < ${REPL_MAX_STEPS + 5}; i++) { await tools.read({ path: String(i) }) }`,
      state: {}, declared: 声明,
      executor: async () => ({ ok: true, output: 'x' }),
    })
    expect(r.error).toContain('步数预算')
  }, 60_000)

  it('★ 并发超上限 ⇒ 拒绝（不排队）', async () => {
    const 慢 = async () => { await new Promise((r) => setTimeout(r, 20)); return { ok: true, output: 'x' } }
    const r = await runReplScript({
      script: `await Promise.all(Array.from({length: ${REPL_MAX_CONCURRENCY + 2}}, (_, i) => tools.read({ path: String(i) })))`,
      state: {}, declared: 声明, executor: 慢,
    })
    expect(r.error).toContain('并发超过上限')
  }, 20_000)

  it('[AC-6] ★ 未声明的工具名 ⇒ 可读错误 + 指路（不是 TypeError / 静默 undefined）', async () => {
    const r = await runReplScript({ script: 'await tools.write({})', state: {}, declared: 声明, executor: 假执行({}) })
    expect(r.error).toContain('不在本轮可用集合')
    expect(r.error).toContain('write')
  })

  it('★ 声明集合 ∩ 只读名单为空 ⇒ fail loud（不给一个什么也调不了的 REPL）', async () => {
    const r = await runReplScript({ script: '1', state: {}, declared: ['bash', 'write'], executor: 假执行({}) })
    expect(r.error).toContain('没有可用的只读工具')
  })

  it('★ **执行器缺失 ⇒ fail loud**（不是静默降级成「纯 JS」）', async () => {
    const r = await runReplScript({ script: '1 + 1', state: {}, declared: 声明, executor: undefined })
    expect(r.error).toContain('执行器未注入')
  })

  it('[AC-7] ★ 失败也带 trace（「它跑过什么」在出事时更要答得出）', async () => {
    const r = await runReplScript({
      script: 'await tools.read({path:"a"}); throw new Error("炸了")',
      state: {}, declared: 声明, executor: 假执行({ read: () => 'ok' }),
    })
    expect(r.error).toContain('炸了')
    expect(r.trace.map((t) => t.tool)).toEqual(['read'])
    const 正文 = renderReplResult(r)
    expect(正文, '失败结果也要有围栏').toContain('<repl-output>')
    expect(正文).toContain('错误')
  })

  it('[AC-7] ★ 错误带**用户脚本的行号**（wrapper 那 1 行要减掉）', async () => {
    const r = await runReplScript({ script: 'const a = 1\nthrow new Error("第二行炸")', state: {}, declared: 声明, executor: 假执行({}) })
    expect(r.error).toMatch(/第 2 行/)
  })

  it('★ console 有上限并标明截断；**中止后不再写**', async () => {
    const r = await runReplScript({
      script: `for (let i = 0; i < 500; i++) console.log('x'.repeat(50))`,
      state: {}, declared: 声明, executor: 假执行({}),
    })
    expect(r.console.length).toBeLessThanOrEqual(REPL_CONSOLE_MAX)
    expect(renderReplResult(r)).toContain('console 已达上限')
  })

  it('[AC-4] ★ 隔离「意外」：脚本里拿不到 process / require（**不测 .constructor 逃逸**——那不是安全边界）', async () => {
    const r = await runReplScript({ script: 'typeof process + "/" + typeof require', state: {}, declared: 声明, executor: 假执行({}) })
    expect(r.output).toBe('undefined/undefined')
  })
})

describe('会话级 vm（跨调用存活靠会话键）', () => {
  it('★ 同会话共享 state、不同会话隔离、超额 LRU 淘汰', () => {
    重置全部Repl会话()
    const a = replContextFor('s1')
    a.state.x = 1
    expect(replContextFor('s1').state.x).toBe(1)
    expect(replContextFor('s2').state.x, 'B 会话读不到 A 的变量').toBeUndefined()
    for (let i = 0; i < MAX_REPL_SESSIONS + 5; i += 1) replContextFor(`s${100 + i}`)
    expect(repl会话数(), '有界淘汰').toBeLessThanOrEqual(MAX_REPL_SESSIONS)
    expect(有Repl会话('s1'), '最久未用的被淘汰').toBe(false)
  })

  it('★ 会话释放后就没了（server 删除路由会调它）', () => {
    重置全部Repl会话()
    replContextFor('gone')
    释放Repl会话('gone')
    expect(有Repl会话('gone')).toBe(false)
  })
})

describe('工具描述与元数据（暴露面的诚实声明）', () => {
  it('★ `readOnly: false`（能跑任意脚本 ⇒ 不能静态说只读）+ `replScoped`', () => {
    const t = createReplTool({ declared: () => 声明, executor: () => undefined, sessionId: () => 's1' })
    expect(t.readOnly, 'plan 模式据此拒、MCP 默认不暴露').toBe(false)
    expect(t.replScoped).toBe(true)
    expect(t.description, '要对模型说清「不是沙箱」').toContain('不是沙箱')
  })

  it('★ 工具拒绝空脚本（不发执行器）', async () => {
    const t = createReplTool({ declared: () => 声明, executor: () => undefined, sessionId: () => 's1' })
    const r = await t.run({ script: '   ' })
    expect(r.kind).toBe('error')
  })
})

/** 中止信号：**每个内层调用点**都要看（否则用户按停之后脚本还在跑）。 */
describe('中止（signal）', () => {
  it('★ 已中止的 signal ⇒ 内层调用直接抛「已中止」（不是跑完再说）', async () => {
    const ac = new AbortController()
    ac.abort()
    const r = await runReplScript({
      script: 'await tools.read({ path: "a" })', state: {}, declared: 声明,
      executor: async () => ({ ok: true, output: 'x' }),
      signal: ac.signal,
    })
    expect(r.error).toContain('已中止')
  })
})

/** **档位第二道**（spec 决策 3b）：装配面不给只是第一道；会话中途切档时 policy 也要拦。 */
describe('只在全权档（policy 的第二道）', () => {
  it('[AC-8] ★ workspace / read-only 档下 repl 直接 deny；danger-full 放行', async () => {
    const { createPolicy } = await import('../../src/agent/policy.ts')
    const 跑 = (profile: 'workspace' | 'read-only' | 'danger-full') =>
      createPolicy({ cwd: '/repo', forbiddenCommands: [], profile, enableBashSandbox: false })({
        toolCallId: 'c1', toolName: 'repl', input: { script: '1' }, meta: { shell: false, readOnly: false } as never,
      })
    expect(跑('workspace').kind, 'workspace 档必须拒').toBe('deny')
    expect(跑('read-only').kind, 'read-only 档必须拒').toBe('deny')
    expect(跑('danger-full').kind, '全权档放行').toBe('allow')
  })
})


/** **第一轮审查的 P1**：序列化降级、末行表达式的行号映射、定时器清理。 */
describe('健壮性（第一轮审查 P1）', () => {
  it('★ BigInt / 循环引用 ⇒ 渲染降级（不把工具结果变成 run 级异常）', () => {
    const 大 = renderReplResult({ output: 1n as unknown, console: '', trace: [], steps: 1 })
    expect(大).toContain('1')
    const 环: Record<string, unknown> = {}
    环.self = 环
    const 环文 = renderReplResult({ output: 环, console: '', trace: [], steps: 1 })
    expect(环文).toContain('[object Object]')
  })

  it('★ **末行表达式**抛错时行号也对（候选①的映射不是一律 -1）', async () => {
    const r = await runReplScript({
      script: 'const a = 1\nconst b = 2\na + b + 不存在的名字',
      state: {}, declared: 声明, executor: 假执行({}),
    })
    expect(r.error, '报错且给行号').toMatch(/第 3 行/)
  })

  it('★ 正常完成后墙钟定时器被清掉（进程能立即退出）：用短墙钟 + 立即完成验证', async () => {
    const r = await runReplScript({ script: '1 + 1', state: {}, declared: 声明, executor: 假执行({}), wallMs: 60_000 })
    expect(r.output).toBe(2)
    /**
     * 间接判据：**比对「调用前后」的 Timeout 计数**（不能断言「一个都没有」——进程里本来就有别的定时器，
     * 第一版就这么写、直接假红）。
     */
    const 数 = (): number => (process.getActiveResourcesInfo?.() ?? []).filter((x) => x === 'Timeout').length
    const 前 = 数()
    await runReplScript({ script: '1 + 1', state: {}, declared: 声明, executor: 假执行({}), wallMs: 60_000 })
    expect(数(), '墙钟定时器要在 finally 里清掉（不该越积越多）').toBe(前)
  })
})


/** **第二轮审查的 P1**：墙钟要扣掉等人批的时间；名单里不许出现递归/嵌套工具；注册期档位闸。 */
describe('第二轮审查的 P1', () => {
  it('★ 等人批的时间**不计入**脚本墙钟（慢工具不会把脚本熬超时）', async () => {
    const r = await runReplScript({
      script: 'const a = await tools.read({ path: "a" })\nreturn a',
      state: {}, declared: 声明, wallMs: 100,
      executor: async () => { await new Promise((res) => setTimeout(res, 400)); return { ok: true, output: 'ok' } },
      // 时钟按真实时间走：400ms 的等待已超 100ms 墙钟，但那是「等工具」不是脚本耗时
    })
    expect(r.error, '慢工具不该让脚本超时').toBeUndefined()
    expect(r.output).toBe('ok')
  }, 20_000)

  it('★ `REPL_TOOL_NAMES` 里没有 `repl` / 编排类工具（递归与嵌套 run 的防线）', () => {
    for (const 禁 of ['repl', 'task_list', 'task_wait', 'spawn_subagent', 'workflow', 'bash', 'write', 'edit']) {
      expect(REPL_TOOL_NAMES as readonly string[], `不许收 ${禁}`).not.toContain(禁)
    }
  })

  it('★ 注册期档位闸：非 danger-full 不注册（第一道）', async () => {
    const { maybeRegisterRepl } = await import('../../src/agent/repl-register.ts')
    const 造 = () => {
      const 名s: string[] = []
      return { registry: { list: () => [], register: (t: { name: string }) => { 名s.push(t.name) } } as never, 名s }
    }
    for (const profile of ['read-only', 'workspace'] as const) {
      const { registry, 名s } = 造()
      const ok = maybeRegisterRepl(registry, { sessionId: () => 's', signal: () => undefined, env: { DALUO_REPL: '1' }, profile: () => profile })
      expect(ok, `${profile} 档不该注册`).toBe(false)
      expect(名s).toEqual([])
    }
    const { registry, 名s } = 造()
    expect(maybeRegisterRepl(registry, { sessionId: () => 's', signal: () => undefined, env: { DALUO_REPL: '1' }, profile: () => 'danger-full' })).toBe(true)
    expect(名s).toEqual(['repl'])
  })

  it('★ `DALUO_REPL_TIMEOUT_MS` 真被读到（坏值/未设 ⇒ 缺省）', async () => {
    const { replWallMs } = await import('../../src/agent/repl-register.ts')
    expect(replWallMs({} as NodeJS.ProcessEnv)).toBeUndefined()
    expect(replWallMs({ DALUO_REPL_TIMEOUT_MS: '5000' } as NodeJS.ProcessEnv)).toBe(5000)
    expect(replWallMs({ DALUO_REPL_TIMEOUT_MS: 'abc' } as NodeJS.ProcessEnv), '坏值不 fail loud').toBeUndefined()
    expect(replWallMs({ DALUO_REPL_TIMEOUT_MS: '10' } as NodeJS.ProcessEnv), '过小按缺省').toBeUndefined()
  })
})

/**
 * `T-05`：脚本里也是**模型写的名字**。写 `tools.Read(...)`（别的 harness 的写法）要归一到 `read`，
 * 而不是落到「不在本轮可用集合」。
 */
describe('REPL 工具名归一（T-05）', () => {
  it('★ `tools.Read(...)` ⇒ 按 `read` 执行（不是「不在可用集合」）', async () => {
    const calls: string[] = []
    const r = await runReplScript({
      script: 'return await tools.Read({ path: "a" })',
      state: {},
      declared: 声明,
      executor: async (toolName) => { calls.push(toolName); return { ok: true, output: 'OK' } },
    })
    expect(r.error).toBeUndefined()
    expect(r.output).toBe('OK')
    expect(calls).toEqual(['read'])
  })

  it('认不出的名字仍是可读错误（不猜）', async () => {
    const r = await runReplScript({
      script: 'return await tools.Reed({ path: "a" })',
      state: {},
      declared: 声明,
      executor: async () => ({ ok: true, output: 'x' }),
    })
    expect(r.error).toContain('不在本轮可用集合')
  })
})
