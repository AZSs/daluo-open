import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Context } from '@daluo/cordis'
import { LlmClient, createPolicy } from '@daluo/core'
import type { Tool } from '@daluo/core'
import { backgroundRegistry, readFileTool, resetBackgroundRegistry, writeFileTool } from '@daluo/core/internal'
import { EventLog } from '@daluo/core'
import { chatLoop, createChatCommandRegistry } from '../src/chat.ts'
import { InterruptController } from '../src/interrupt.ts'
import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/** daluo chat（spec/chat-continue.md）：chatLoop 纯逻辑（ask 注入，不碰 readline 时序）。 */

const dirs: string[] = []
async function tempLogFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cli-'))
  dirs.push(dir)
  return join(dir, 's.jsonl')
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

function mockLlmResponses(responses: string[]): LlmClient {
  let i = 0
  const fetchMock = vi.fn(async () => {
    const content = responses[Math.min(i, responses.length - 1)]
    i += 1
    return new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'stop',
        message: { role: 'assistant', content },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('chatLoop 多轮交互', () => {
  it('★ `--debug`（G8-09）：诊断行写**调试出口**（缺省 stderr），不进正常输出 `write`', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答一'])
    const inputs = ['问一句', null]
    let i = 0
    const 正常: string[] = []
    const 调试: string[] = []

    await chatLoop({
      logFile,
      llm,
      decision,
      debug: true,
      write: (s) => 正常.push(s),
      writeDebug: (s) => 调试.push(s),
      ask: async () => inputs[i++] ?? null,
    })

    expect(调试.join(''), '调试出口要有 [debug] 行').toContain('[debug]')
    expect(调试.join(''), '这一轮的模型名要出现在调试行里').toContain('model m')
    expect(正常.join(''), '诊断不许混进正常输出').not.toContain('[debug]')
    await decision.fiber.dispose()
  })

  it('★ `/debug-config`（G8-09）：宿主注入的配置渲染器被真的调到，且**不发起 LLM 调用**', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    // 空会话不能执行命令（registry 的既有语义）⇒ 先跑一轮再执行；顺带用计数器证明命令没进模型。
    let 调用 = 0
    const fetchMock = vi.fn(async () => {
      调用 += 1
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '答' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const inputs = ['问一句', '/debug-config', null]
    let i = 0
    const out: string[] = []

    await chatLoop({
      logFile,
      llm,
      decision,
      tools: [],
      commands: createChatCommandRegistry({
        describeConfig: () => '生效配置：\n  模型        m-1\n',
      }),
      ask: async () => inputs[i++] ?? null,
      write: (s) => out.push(s),
    })

    const text = out.join('')
    expect(text).toContain('生效配置')
    expect(text).toContain('m-1')
    expect(调用, '斜杠命令是宿主动作：只该为「问一句」发一次请求').toBe(1)
    await decision.fiber.dispose()
  })

  it('喂两行 → 同 log 续跑两轮，回复输出；null 后退出', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答一', '答二'])
    const inputs = ['第一问', '第二问', null]
    let i = 0
    const out: string[] = []

    await chatLoop({
      logFile,
      llm,
      decision,
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v ?? null
      },
      write: (s) => out.push(s),
    })

    // 两次回复都输出了
    expect(out.join('')).toContain('答一')
    expect(out.join('')).toContain('答二')
    // 同 log 续跑：created 一条、user 两轮
    const log = await EventLog.restore(logFile)
    const types = log.snapshot().map((e) => e.type)
    expect(types.filter((t) => t === 'session/created')).toHaveLength(1)
    expect(types.filter((t) => t === 'message/user')).toHaveLength(2)
    await decision.fiber.dispose()
  })

  it('空行跳过、exit 退出', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['唯一答'])
    const inputs = ['', '问一句', 'exit']
    let i = 0

    await chatLoop({
      logFile,
      llm,
      decision,
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v === 'exit' ? null : v ?? null
      },
      write: () => {},
    })

    const log = await EventLog.restore(logFile)
    // 空行没 append、exit 退出前只有一问一轮
    expect(log.snapshot().filter((e) => e.type === 'message/user')).toHaveLength(1)
    await decision.fiber.dispose()
  })

  it('权限确认通道：policy ask 命中 → confirm 被调 → y 放行真执行', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cli-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    const envPath = join(dir, '.env')
    const decision = new Context()
    // chat 默认安全装配：policy + ask .env 规则（test 挂，同 applyDefaultPolicy 扩展）
    decision.on('tools/pre-execute', createPolicy({ cwd: dir, forbiddenCommands: [], enableBashSandbox: false, ask: { paths: ['.env'] } }))

    // mock llm：首轮回 write_file 工具调用（写 .env），次轮回文本
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: envPath, content: 'S=1' }) } }] },
        }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '改好了' } }],
      }), { status: 200 }))
      // 兜底（非 Once）：完成契约会因「改了 .env 但没跑验证」追加提醒轮次——兜底响应让 run 能收敛。
      // 每次新建 Response（Body 只能读一次，复用同一个会报 "Body has already been read"）。
      .mockImplementation(async () => new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '改好了' } }],
      }), { status: 200 }))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const confirm = vi.fn(async (_q: string) => true) // 用户 y 放行
    const out: string[] = []
    let asked = false
    await chatLoop({
      logFile,
      sessionId: 'cli_ask',
      llm,
      decision,
      tools: [writeFileTool],
      confirm,
      ask: async () => {
        if (!asked) { asked = true; return '写 .env' }
        return null // 一轮后退出
      },
      write: (s) => out.push(s),
    })

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0]![0]).toContain('.env') // 提问含目标
    expect(out.join('')).toContain('改好了')
    // .env 真被写 = askUser allow 后工具真执行
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(envPath, 'utf8')).toBe('S=1')
    await decision.fiber.dispose()
  })
})

describe('chatLoop 问答通道（spec/ask-user-question.md）', () => {
  it('注入 askQuestion → runner 注册工具，LLM 调 ask_user_question → 回答回 tool/result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cli-askq-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls: [{ id: 'cq', type: 'function', function: { name: 'ask_user_question', arguments: JSON.stringify({ question: '用哪个包管理器？' }) } }] },
        }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '用 pnpm' } }],
      }), { status: 200 }))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const askQuestion = vi.fn(async (q: { question: string }) => ({ answer: 'pnpm', selected: undefined }))
    const out: string[] = []
    let asked = false
    await chatLoop({
      logFile, sessionId: 'cli_askq', llm, decision, tools: [],
      askQuestion,
      ask: async () => { if (!asked) { asked = true; return '问一下' } return null },
      write: (s) => out.push(s),
    })
    expect(askQuestion).toHaveBeenCalledTimes(1)
    expect(askQuestion.mock.calls[0]![0].question).toContain('包管理器')
    expect(out.join('')).toContain('用 pnpm')
    await decision.fiber.dispose()
  })
})

describe('chatLoop 中断（spec/agent-complete.md G1）', () => {
  it('turn 进行中收到 SIGINT → signal 真传给 runner（fetch 收到 abort），不退出', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const exit = vi.fn()
    const interrupt = new InterruptController({ exit })

    // fetch 挂起直到 signal abort —— 保证中断发生在「turn 进行中」
    let sawAbort = false
    let fetchCalled = false
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      fetchCalled = true
      const signal = init?.signal
      await new Promise<void>((resolve) => {
        if (signal?.aborted) { sawAbort = true; resolve(); return }
        signal?.addEventListener('abort', () => { sawAbort = true; resolve() }, { once: true })
      })
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '不应出现' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    let asked = 0
    const loop = chatLoop({
      logFile, llm, decision, tools: [],
      interrupt,
      ask: async () => { asked += 1; return asked === 1 ? '第一问' : null },
      write: () => undefined,
    })
    // 等 fetch 真被调用（挂起在 signal 上）再中断——固定 sleep 会 flaky
    // 放宽 waitFor 默认 1s：负载下 runner 启动 + append 可能超（本会话第 4 次负载抖动，单跑恒绿）
    await vi.waitFor(() => { if (!fetchCalled) throw new Error('wait') }, { timeout: 10_000 })
    interrupt.handleSigint()
    await loop

    expect(sawAbort).toBe(true) // abort 真贯穿到 fetch
    expect(exit).not.toHaveBeenCalled() // 一次中断不退出
    await decision.fiber.dispose()
  })

  it('空闲态 SIGINT → 退出（不进 turn 分支）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const exit = vi.fn()
    const interrupt = new InterruptController({ exit })

    await chatLoop({
      logFile, llm: mockLlmResponses(['答']), decision, tools: [],
      interrupt,
      ask: async () => null, // 立即 EOF，无 turn
      write: () => undefined,
    })
    interrupt.handleSigint()
    expect(exit).toHaveBeenCalledTimes(1)
    await decision.fiber.dispose()
  })

  it('中断后新 turn 用新 signal（不复用已 aborted 的）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const interrupt = new InterruptController({ exit: vi.fn() })

    const signals: AbortSignal[] = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '答' } }] }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    let asked = 0
    await chatLoop({
      logFile, llm, decision, tools: [],
      interrupt,
      ask: async () => { asked += 1; return asked <= 2 ? `问${asked}` : null },
      write: () => undefined,
    })

    expect(signals.length).toBeGreaterThanOrEqual(2)
    expect(signals[0]).not.toBe(signals[1]) // 每 turn 新 signal
    expect(signals[1]!.aborted).toBe(false) // 第二个 turn 未受第一次影响
    await decision.fiber.dispose()
  })
})

describe('chatLoop 工具进度可见（spec/agent-complete.md G2）', () => {
  it('工具执行 → 输出含工具名与参数摘要（不再静止无反馈）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-tp-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    const target = join(dir, 'x.txt')
    await writeFile(target, '内容', 'utf8')
    const decision = new Context()

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{
          index: 0, finish_reason: 'tool_calls',
          message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: target }) } }] },
        }],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '读完了' } }],
      }), { status: 200 }))
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)

    const out: string[] = []
    let asked = false
    await chatLoop({
      logFile, llm, decision, tools: [readFileTool],
      ask: async () => { if (!asked) { asked = true; return '读一下' } return null },
      write: (s) => out.push(s),
    })
    const text = out.join('')
    expect(text).toContain('read_file') // 工具名可见
    expect(text).toContain('x.txt')     // 参数摘要可见（知道它在读哪个文件）
    expect(text).toContain('读完了')
    await decision.fiber.dispose()
  })
})

describe('chat 缺省带运行预算（spec/budget.md：产品入口缺省 maxTurns 200，DALUO_SESSION_MAX_TURNS 可调）', () => {
  it('★ 打转的 LLM 被缺省预算优雅截断（此前 chat 不传 budget，只能撞 Scheduler 1000 步护栏抛异常）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cb-'))
    dirs.push(dir)
    const logFile = join(dir, 's.jsonl')
    const decision = new Context()
    const stub: Tool = {
      name: 'stub_action',
      readOnly: false,
      description: 'stub',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() { return { kind: 'success', output: 'ok' } },
    }
    // 每轮都回同一个 tool_call（同工具同参数）——不是靠 repeat 熔断，而是预算先到（阈值设 4）
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'tool_calls',
        message: { role: 'assistant', content: '继续', tool_calls: [{ id: `c-${Date.now()}`, type: 'function', function: { name: 'stub_action', arguments: '{}' } }] },
      }],
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)

    const out: string[] = []
    let asked = false
    process.env.DALUO_SESSION_MAX_TURNS = '4'
    try {
      await chatLoop({
        logFile, llm, decision, tools: [stub],
        ask: async () => { if (!asked) { asked = true; return '一直干' } return null },
        write: (s) => out.push(s),
      })
    } finally {
      delete process.env.DALUO_SESSION_MAX_TURNS
    }
    const text = out.join('')
    expect(text).toContain('已达运行预算') // 终止原因写进返回文本
    expect(text).toContain('maxTurns=4')
    const log = await EventLog.restore(logFile)
    expect(log.snapshot().filter((e) => e.type === 'message/assistant').length).toBe(4) // 真停在第 4 轮
    await decision.fiber.dispose()
  }, 60_000)
})

describe('chatLoop 斜杠命令分流（spec/commands.md：宿主动作不进 runner.run、不发给模型）', () => {
  it('★ /title 新名 真改会话标题（restore 后 title 在），command 两事件落日志，命令行不进模型', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答'])
    const inputs = ['你好', '/title 新名字', null]
    let i = 0
    const out: string[] = []

    await chatLoop({
      logFile,
      sessionId: 'cli_cmd',
      llm,
      decision,
      tools: [],
      commands: createChatCommandRegistry(), // chatMain 同款装配（内置 /help /title /archive /unarchive）
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v ?? null
      },
      write: (s) => out.push(s),
    })

    const text = out.join('')
    expect(text).toContain('答') // 普通行照旧进模型、回复照常输出
    expect(text).toContain('已改名：新名字') // execute 的结果文本写给用户
    // 真持久化：全新实例 restore 后 title 在、command 两事件在
    const log = await EventLog.restore(logFile)
    expect(log.state.title).toBe('新名字')
    const types = log.snapshot().map((e) => e.type)
    expect(types).toContain('command/run')
    expect(types).toContain('command/done')
    // 命令行不进模型：只有一次 message/user（第一问），/title 那行没走 runner
    expect(types.filter((t) => t === 'message/user')).toHaveLength(1)
    await decision.fiber.dispose()
  })

  it('/help 输出含命令名（经 registry 自省，不发起 LLM 请求）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答'])
    const inputs = ['问', '/help', null]
    let i = 0
    const out: string[] = []

    await chatLoop({
      logFile,
      sessionId: 'cli_help',
      llm,
      decision,
      tools: [],
      commands: createChatCommandRegistry(),
      ask: async () => {
        const v = inputs[i]
        i += 1
        return v ?? null
      },
      write: (s) => out.push(s),
    })

    const text = out.join('')
    expect(text).toContain('/help') // 命令名可见
    expect(text).toContain('/title')
    expect(text).toContain('/archive')
    await decision.fiber.dispose()
  })

  it('/未知 提示未找到且会话事件数不变（admission miss 不落事件）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const llm = mockLlmResponses(['答'])
    const out: string[] = []
    let countBefore = -1
    let step = 0

    await chatLoop({
      logFile,
      sessionId: 'cli_miss',
      llm,
      decision,
      tools: [],
      commands: createChatCommandRegistry(),
      ask: async () => {
        step += 1
        if (step === 1) return '问一句'
        if (step === 2) {
          // 敲 /未知 前的事件数——用 restore 读真文件（不共享 runner 的内存态）
          countBefore = (await EventLog.restore(logFile)).snapshot().length
          return '/未知'
        }
        return null
      },
      write: (s) => out.push(s),
    })

    expect(out.join('')).toContain('未知命令')
    const after = await EventLog.restore(logFile)
    expect(after.snapshot().length).toBe(countBefore) // 事件数不变
    expect(after.snapshot().filter((e) => e.type.startsWith('command/'))).toHaveLength(0)
    await decision.fiber.dispose()
  })
})

/**
 * **退出时收掉进程内的后台任务**（GitHub issue #48）。
 *
 * 与 `run` 同一条纪律：后台任务是进程内运行态（进程死即灭、不跨进程续跑），会话一结束就没有
 * 理由再等它——否则 `daluo chat` 的退出会被任意一条后台命令的 timeout 拖住（与 run 同一个
 * 「detached 子进程是活句柄」的机制，见 `spec/bash-background.md` 决策 8）。
 *
 * 这里只钉**接线**：`chatLoop` 退出（EOF ⇒ ask 返回 null）后 registry 里不再有运行中的任务；
 * 「进程不被吊住」那一半是事件循环的性质，在 CLI 端到端量墙钟（`background-exit-e2e.test.ts`）。
 */
describe('退出时收掉后台任务（issue #48）', () => {
  afterEach(() => resetBackgroundRegistry())

  it.skipIf(!有可用POSIX壳())('★ chatLoop 退出后，运行中的后台任务已被终止（不是留在 registry 里没人管）', async () => {
    const logFile = await tempLogFile()
    const decision = new Context()
    const { taskId } = backgroundRegistry().spawn('sleep 30')
    expect(backgroundRegistry().get(taskId)!.status).toBe('running')

    await chatLoop({
      logFile,
      llm: mockLlmResponses(['不会用到']),
      decision,
      ask: async () => null, // EOF：直接退出
      write: () => {},
      writeDebug: () => {},
    })

    // issue #57：shutdown 只**请求**停止，状态等进程退出（宽限后 KILL）才落定——等它，不要求同步改字。
    for (let i = 0; i < 300 && backgroundRegistry().get(taskId)!.status === 'running'; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(backgroundRegistry().get(taskId)!.status, '退出后不该还有 running').not.toBe('running')
    await decision.fiber.dispose()
  })
})
