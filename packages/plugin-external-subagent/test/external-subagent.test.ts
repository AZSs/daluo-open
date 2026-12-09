/**
 * 外部子智能体插件判据。
 *
 * 分层（**每层都只钉它自己那件事**，坏了能直接看出是哪一层）：
 * 1. 纯函数：版本比较、终态解析、环境白名单、配置校验、argv 形状；
 * 2. 真子进程：`runExternal` 对付一个**真的** Node 脚本 —— 终态取到、空白答案判无效、取消、
 *    墙钟超时、没有终态就退出。这一层是本文件的主菜：上面那些纯函数再绿，也不证明进程边界对。
 *
 * **没有一条用例碰真的 `claude`**：判据要在任何机器上可重放（CI 上没有登录态、也会花钱）。
 * 真产品的一次实测记在 README「验证边界」里，不进闸。
 */
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  MINIMUM_VERSIONS,
  claudeArgv,
  classifyCodexFailure,
  codexArgv,
  createCodexTerminalParser,
  detectAgent,
  externalAgentEnv,
  failureText,
  parseClaudeLine,
  parseVersion,
  resolveConfig,
  MAX_STDOUT_LINE_BYTES,
  runExternal,
  toolDefinition,
  usableCandidates,
  versionAtLeast,
} from '../src/index.ts'

describe('版本解析与比较', () => {
  it('从产品输出里取第一个 x.y.z', () => {
    expect(parseVersion('2.1.220 (Claude Code)')).toBe('2.1.220')
    expect(parseVersion('codex-cli 0.160.1')).toBe('0.160.1')
    expect(parseVersion('没版本号'), '认不出就 undefined，别瞎猜').toBeUndefined()
  })

  it('语义化比较，认不出的一律当太旧', () => {
    expect(versionAtLeast('2.1.220', '2.0.0')).toBe(true)
    expect(versionAtLeast('2.0.0', '2.0.0'), '等于下界要放行').toBe(true)
    expect(versionAtLeast('1.9.9', '2.0.0')).toBe(false)
    expect(versionAtLeast('0.143.9', MINIMUM_VERSIONS.codex)).toBe(false)
    expect(versionAtLeast('坏版本', '2.0.0'), '认不出=0.0.0 ⇒ 太旧（保守方向）').toBe(false)
  })
})

describe('Claude 终态解析（照 DSH 的严口径）', () => {
  const ok = (o: unknown): string => JSON.stringify(o)

  it('success + is_error:false + 非空白 result 才算成功', () => {
    const line = ok({ type: 'result', subtype: 'success', is_error: false, result: '收到' })
    expect(parseClaudeLine(line)).toEqual({ ok: true, reply: '收到' })
  })

  it('★ 产品说 success 但答案是空白 ⇒ invalid-result（不是成功，也不是"原因未知"）', () => {
    const line = ok({ type: 'result', subtype: 'success', is_error: false, result: '   ' })
    expect(parseClaudeLine(line)).toEqual({ ok: false, failure: { category: 'invalid-result', detail: 'subtype=success' } })
  })

  it('★ is_error:false 但 subtype 不是 success ⇒ 不算成功（少一条都不算）', () => {
    const line = ok({ type: 'result', subtype: 'error_during_execution', is_error: false, result: '看着像答案' })
    const parsed = parseClaudeLine(line)
    expect(parsed?.ok, '只要有一条不满足就不许当成功').toBe(false)
  })

  it('非 result 的行一律不是终态（推理与工具活动不进父会话）', () => {
    expect(parseClaudeLine(ok({ type: 'assistant', message: { content: '中间话' } }))).toBeUndefined()
    expect(parseClaudeLine(ok({ type: 'system', subtype: 'init' }))).toBeUndefined()
    expect(parseClaudeLine('这不是 JSON'), '产品有时往 stdout 打日志').toBeUndefined()
  })

  it('HTTP 状态映射到固定类别', () => {
    const cat = (status: number): string | undefined => {
      const parsed = parseClaudeLine(ok({ type: 'result', subtype: 'error', is_error: true, api_error_status: status }))
      return parsed !== undefined && !parsed.ok ? parsed.failure?.category : undefined
    }
    expect(cat(401)).toBe('access-policy')
    expect(cat(403)).toBe('access-policy')
    expect(cat(429)).toBe('limit')
    expect(cat(503)).toBe('service')
  })

  it('每个类别都有人话，且不含路径/命令这类细节位', () => {
    for (const category of ['limit', 'access-policy', 'service', 'transport', 'product-error', 'invalid-result', 'process', 'timeout', 'aborted', 'unknown', 'not-installed', 'too-old'] as const) {
      const text = failureText(category)
      expect(text.length).toBeGreaterThan(0)
      expect(text, `${category} 的说明里不该出现路径分隔符`).not.toMatch(/[/\\]/)
    }
  })
})

describe('子进程环境白名单', () => {
  const parent = {
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    ANTHROPIC_API_KEY: 'ak-1',
    CODEX_HOME: '/Users/someone/.codex',
    TMPDIR: '/tmp',
    LC_ALL: 'zh_CN.UTF-8',
    // 下面这些**必须**被挡掉
    DALUO_LLM_API_KEY: 'dl-1',
    DALUO_HOME: '/Users/someone/.daluo',
    GH_TOKEN: 'gh-1',
    AWS_SECRET_ACCESS_KEY: 'aws-1',
  }

  it('★ 大罗自己的密钥与环境过不去（白名单，不是黑名单）', () => {
    const env = externalAgentEnv({ parent })
    expect(env.DALUO_LLM_API_KEY).toBeUndefined()
    expect(env.DALUO_HOME, '连 DALUO_HOME 也不给——它不在白名单里').toBeUndefined()
    expect(env.GH_TOKEN).toBeUndefined()
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined()
  })

  it('产品自己的认证面留下来（摘掉就违背「原生认证是权威」）', () => {
    const env = externalAgentEnv({ parent })
    expect(env.ANTHROPIC_API_KEY).toBe('ak-1')
    expect(env.CODEX_HOME).toBe('/Users/someone/.codex')
    expect(env.PATH).toBe('/usr/bin')
  })

  it('显式 extra 最后叠加，能覆盖白名单值', () => {
    const env = externalAgentEnv({ parent, extra: { PATH: '/custom/bin', MY_FLAG: '1' } })
    expect(env.PATH).toBe('/custom/bin')
    expect(env.MY_FLAG, '显式给的不过白名单——它是配置作者写的').toBe('1')
  })

  it('大小写不敏感（Windows 的 Path / PathExt）', () => {
    const env = externalAgentEnv({ parent: { Path: 'C:\\Windows' } })
    expect(env.Path).toBe('C:\\Windows')
  })
})

describe('配置与 argv', () => {
  it('★ 没有配置 ⇒ **两个产品都启用**（`DALUO_PLUGINS` 装不了 config，静默不装是最坏形态）', () => {
    // 真装载方式有两种：`daluo.plugins.ts` 能带 config，env 那条不能（条目只有 {id, name}）。
    // 若"没配置"= 什么都不装，用 env 装的人会看到「已装载」而工具面是空的。
    expect(resolveConfig(undefined)).toEqual({ claudeCode: {}, codex: {} })
    expect(resolveConfig(null)).toEqual({ claudeCode: {}, codex: {} })
  })

  it('给了对象就逐键认：写了的才算启用，`false` 显式关掉', () => {
    expect(resolveConfig({ claudeCode: false })).toEqual({})
    expect(resolveConfig({ codex: {} })).toEqual({ codex: {} }) // 只装 codex，claudeCode 不装
    expect(resolveConfig({})).toEqual({}) // 显式空对象 = 一个都不要（warn 会说清）
  })

  it('坏配置装配期就抛，不留到第一次委派', () => {
    expect(() => resolveConfig({ claudeCode: { model: '' } })).toThrow(/model/)
    expect(() => resolveConfig({ codex: { args: 'x' } })).toThrow(/args/)
    expect(() => resolveConfig({ codex: { timeoutMs: 0 } })).toThrow(/timeoutMs/)
    expect(() => resolveConfig('字符串')).toThrow(/对象/)
  })

  it('★ argv 钉死三件：stream-json、verbose、dontAsk', () => {
    const argv = claudeArgv({ prompt: '做事', model: 'sonnet' })
    expect(argv).toContain('--output-format')
    expect(argv[argv.indexOf('--output-format') + 1]).toBe('stream-json')
    expect(argv, '缺 --verbose 时产品直接报错退出').toContain('--verbose')
    expect(argv[argv.indexOf('--permission-mode') + 1], '非交互：未授权一律拒绝，不弹提示').toBe('dontAsk')
    expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet')
    expect(argv, '绝不替用户跳过权限').not.toContain('--dangerously-skip-permissions')
  })

  it('不给 model 就不带这个参数（用用户自己的设置）', () => {
    expect(claudeArgv({ prompt: 'x' })).not.toContain('--model')
  })
})

/**
 * Codex 的终态与 Claude 完全不同：答案和终态**拆在两个事件里**
 * （`item.completed{agent_message}` 带文本、`turn.completed{usage}` 只带用量），所以解析器是有状态的。
 * 事件契约取自 codex-rs/exec/src/exec_events.rs（`ThreadEvent` / `ThreadItemDetails`）。
 */
describe('Codex 终态解析', () => {
  /** 按顺序喂若干行，返回解析器给出的最后一个终态。 */
  function feed(lines: string[]): ReturnType<ReturnType<typeof createCodexTerminalParser>> {
    const parse = createCodexTerminalParser()
    let out: ReturnType<typeof parse>
    for (const line of lines) {
      const r = parse(line)
      if (r !== undefined) out = r
    }
    return out
  }
  const 消息 = (text: string) => JSON.stringify({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text } })
  const 完成 = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } })

  it('★ agent_message + turn.completed ⇒ 成功，答案是那条消息', () => {
    expect(feed([JSON.stringify({ type: 'thread.started', thread_id: 't' }), 消息('收到'), 完成])).toEqual({
      ok: true,
      reply: '收到',
    })
  })

  it('★ 多条 agent_message ⇒ 取**最后一条**（取第一条也"像"对，所以这条必须有）', () => {
    // 实测 Codex 在多步任务里会分次发 agent_message；只有最后一条是这一轮的成品。
    expect(feed([消息('先看看目录'), 消息('改好了，测试也过了'), 完成])).toEqual({ ok: true, reply: '改好了，测试也过了' })
  })

  it('★ `item.completed{type:"error"}` **不是失败**：产品把配置警告也发成 error item', () => {
    // 实测 0.168.0：用户 config.toml 里一个废弃键就够产生这条。照它判失败会把能跑的运行判成失败。
    const 警告 = JSON.stringify({
      type: 'item.completed',
      item: { id: 'item_0', type: 'error', message: 'Codex is ignoring 1 unrecognized configuration setting.' },
    })
    expect(feed([JSON.stringify({ type: 'thread.started', thread_id: 't' }), 警告, 警告, 消息('收到'), 完成])).toEqual({
      ok: true,
      reply: '收到',
    })
  })

  it('★ 轮次完成但没有任何回答正文 ⇒ invalid-result（不是"原因不明"，也不是成功）', () => {
    expect(feed([JSON.stringify({ type: 'turn.started' }), 完成])).toEqual({
      ok: false,
      failure: { category: 'invalid-result', detail: expect.stringContaining('没有任何回答正文') },
    })
  })

  it('turn.failed ⇒ 按 error.message 分类，且 detail 里不带产品原文', () => {
    const 失败行 = JSON.stringify({
      type: 'turn.failed',
      error: { message: 'unexpected status 404 Not Found: not found, url: https://example.com/hub/responses, request id: req_abc' },
    })
    const out = feed([失败行])
    expect(out?.ok).toBe(false)
    const detail = out?.ok === false ? out.failure?.detail : undefined
    // 原文里有 URL 与请求 id —— 一个都不许出现在模型可见文本里
    expect(detail).not.toMatch(/https?:|example\.com|req_/)
  })

  it('非 JSON 行、未知事件类型一律不是终态', () => {
    expect(feed(['不是 JSON'])).toBeUndefined()
    expect(feed([JSON.stringify({ type: 'item.updated', item: { type: 'reasoning', text: '想' } })])).toBeUndefined()
  })

  it('HTTP 状态映射到固定类别', () => {
    expect(classifyCodexFailure('401 Unauthorized').category).toBe('access-policy')
    expect(classifyCodexFailure('invalid api key').category).toBe('access-policy')
    expect(classifyCodexFailure('429 Too Many Requests').category).toBe('limit')
    expect(classifyCodexFailure('502 Bad Gateway').category).toBe('service')
    expect(classifyCodexFailure('connect ECONNREFUSED 127.0.0.1:11434').category).toBe('transport')
    expect(classifyCodexFailure('莫名其妙').category).toBe('product-error')
    expect(classifyCodexFailure(undefined).category).toBe('product-error')
  })
})

describe('Codex argv', () => {
  it('★ 钉死：exec 子命令、任务在位置参数、json、跳过 git 检查、颜色 off、ephemeral、-C', () => {
    const argv = codexArgv({ prompt: '做事', cwd: '/工作/目录' })
    expect(argv[0]).toBe('exec')
    expect(argv[1], '任务走位置参数，不走 stdin（流式读入会挂住）').toBe('做事')
    expect(argv).toEqual(expect.arrayContaining(['--json', '--skip-git-repo-check', '--ephemeral']))
    expect(argv[argv.indexOf('--color') + 1]).toBe('never')
    expect(argv[argv.indexOf('-C') + 1], '-C 与 spawn 的 cwd 同值').toBe('/工作/目录')
    expect(argv, '不替用户选沙箱策略（原生设置是权威）').not.toContain('--dangerously-bypass-approvals-and-sandbox')
    expect(argv).not.toContain('-s')
  })

  it('model 与逃生参数按顺序追加', () => {
    const argv = codexArgv({ prompt: 'x', cwd: '/d', model: 'gpt-5-codex', extraArgs: ['-s', 'read-only'] })
    expect(argv[argv.indexOf('-m') + 1]).toBe('gpt-5-codex')
    expect(argv.slice(-2)).toEqual(['-s', 'read-only'])
  })
})

describe('探测（找不到必须是 not-found，不能抛）', () => {
  it('PATH 上没有的产品报 not-found 并说清试过什么', async () => {
    const result = await detectAgent('codex', 2_000)
    if (result.ok) {
      // 装了 codex 的机器上也能跑：只要有版本就算过（这条不假设环境）。
      expect(result.agent.version).toMatch(/^\d+\.\d+\.\d+$/)
    } else {
      expect(result.reason).toBe('not-found')
      expect(result.detail).toContain('codex')
    }
  })
})

/** 用 node 自己当"假产品"：真 spawn、真管道、真退出码。 */
async function runFake(
  argvScript: string,
  options: { timeoutMs?: number; signal?: AbortSignal; parseTerminal?: (line: string) => ReturnType<typeof parseClaudeLine> } = {},
) {
  return await runExternal({
    bin: process.execPath,
    argv: ['-e', argvScript],
    cwd: process.cwd(),
    env: externalAgentEnv(),
    timeoutMs: options.timeoutMs ?? 10_000,
    signal: options.signal,
    parseTerminal: options.parseTerminal ?? parseClaudeLine,
  })
}

describe('真子进程边界', () => {
  it('★ 逐行读、取最后一条终态', async () => {
    const script = `
      process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init' }) + '\\n')
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '前一条' }) + '\\n')
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '后一条' }) + '\\n')
    `
    const result = await runFake(script)
    expect(result).toEqual({ ok: true, reply: '后一条' })
  })

  it('★ 一行被切成多块也能拼回来（流不保证按行边界切）', async () => {
    const line = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '拼回来的' })
    const script = `
      const line = ${JSON.stringify(line)}
      let i = 0
      const timer = setInterval(() => {
        process.stdout.write(line.slice(i, i + 3))
        i += 3
        if (i >= line.length) { clearInterval(timer); process.stdout.write('\\n') }
      }, 1)
    `
    const result = await runFake(script)
    expect(result).toEqual({ ok: true, reply: '拼回来的' })
  })

  it('★ #140 无换行且进程常驻：超过上限必须早停 invalid-result（不是等 timeout/退出）', async () => {
    const script = `
      process.stdout.write('X'.repeat(${String(1_500_000)}))
      setInterval(() => {}, 1_000)
    `
    const started = Date.now()
    const result = await runFake(script, { timeoutMs: 7_000 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('invalid-result')
    expect(Date.now() - started, '超限应早于墙钟').toBeLessThan(5_000)
  })

  it('★ #140 多字节行按 UTF-8 字节计：30 万 emoji（1.2MB）也必须早停', async () => {
    const script = `
      process.stdout.write('😀'.repeat(300_000))
      setInterval(() => {}, 1_000)
    `
    const result = await runFake(script, { timeoutMs: 7_000 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('invalid-result')
  })

  it('★ #140 已收到成功终态后出现超大尾行 ⇒ 仍报成功（终态优先于 stdout-limit）', async () => {
    const script = `
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '已到手' }) + '\\n')
      setTimeout(() => {
        process.stdout.write('X'.repeat(1_500_000))
        setInterval(() => {}, 1_000)
      }, 50)
    `
    const result = await runFake(script, { timeoutMs: 7_000 })
    expect(result).toEqual({ ok: true, reply: '已到手' })
  })

  it('★ #140 abort 先发生、随后才超限 ⇒ 仍报 aborted（取消最高优先）', async () => {
    const controller = new AbortController()
    const script = `
      process.on('SIGTERM', () => {})
      setTimeout(() => {
        process.stdout.write('X'.repeat(1_500_000))
        setInterval(() => {}, 1_000)
      }, 150)
      setInterval(() => {}, 1_000)
    `
    setTimeout(() => controller.abort(), 50)
    const result = await runFake(script, { signal: controller.signal, timeoutMs: 7_000 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('aborted')
  }, 12_000)

  it('★ #140 超限必须杀掉整棵进程树（孙进程心跳停止）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-ext-limit-'))
    const beatFile = join(dir, 'beat.txt')
    const script = `
      const { spawn } = require('node:child_process')
      spawn(process.execPath, [
        '-e',
        'const fs = require("node:fs"); fs.appendFileSync(process.argv[1], "x"); setInterval(() => fs.appendFileSync(process.argv[1], "x"), 50)',
        ${JSON.stringify(beatFile)},
      ], { stdio: 'ignore' })
      process.on('SIGTERM', () => {})
      setTimeout(() => {
        process.stdout.write('X'.repeat(1_500_000))
        setInterval(() => {}, 1_000)
      }, 150)
      setInterval(() => {}, 1_000)
    `
    try {
      const result = await runFake(script, { timeoutMs: 7_000 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.category).toBe('invalid-result')
      const before = statSync(beatFile).size
      expect(before, '孙进程得先写一次心跳，否则这条什么都没考').toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(statSync(beatFile).size, '超限后孙进程还在写 ⇒ 没杀整棵树').toBe(before)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  }, 12_000)

  it('★ #140 timeout 先发生、随后才超限 ⇒ 仍报 timeout', async () => {
    const script = `
      process.on('SIGTERM', () => {})
      setTimeout(() => process.stdout.write('X'.repeat(1_500_000)), 200)
      setInterval(() => {}, 1_000)
    `
    const result = await runFake(script, { timeoutMs: 100 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('timeout')
  }, 12_000)

  it('★ #140 无换行分支边界：恰好 1MB 先到、换行稍后才到 ⇒ 合法行放行', async () => {
    const script = `
      process.stdout.write('X'.repeat(${String(MAX_STDOUT_LINE_BYTES)}))
      setTimeout(() => process.stdout.write('\\nEND\\n'), 50)
    `
    const result = await runFake(script, {
      timeoutMs: 7_000,
      parseTerminal: (line) => line === 'END' ? { ok: true, reply: '边界通过' } : undefined,
    })
    expect(result).toEqual({ ok: true, reply: '边界通过' })
  })

  it('★ #140 边界：恰好等于上限的合法行必须放行（条件是 > 不是 >=）', async () => {
    const script = `process.stdout.write('X'.repeat(${String(MAX_STDOUT_LINE_BYTES)}) + '\\nEND\\n')`
    const result = await runFake(script, {
      timeoutMs: 7_000,
      parseTerminal: (line) => line === 'END' ? { ok: true, reply: '边界通过' } : undefined,
    })
    expect(result).toEqual({ ok: true, reply: '边界通过' })
  })

  it('★ #140 未结束的 stdout 单行超过字节上限 ⇒ invalid-result 并终止，不无界积累', async () => {
    const 超长 = MAX_STDOUT_LINE_BYTES + 1
    const script = `process.stdout.write('X'.repeat(${String(超长)}) + '\\nEND\\n')`
    const started = Date.now()
    const result = await runFake(script, {
      timeoutMs: 7_000,
      parseTerminal: (line) => line === 'END' ? { ok: true, reply: 'done' } : undefined,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.category).toBe('invalid-result')
      expect(result.detail).toContain('单行超过')
    }
    expect(Date.now() - started, '超限必须早杀，不能等 32 MiB 写完或墙钟').toBeLessThan(5_000)
  })

  it('★ 没有终态就退出 ⇒ process，不是"空答案成功"', async () => {
    const result = await runFake(`process.stdout.write('只有日志\\n'); process.exitCode = 3`)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.category).toBe('process')
      expect(result.detail).toContain('3')
    }
  })

  it('★ 产品说成功但答案空白 ⇒ invalid-result（不谎报完成）', async () => {
    const script = `process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '  ' }) + '\\n')`
    const result = await runFake(script)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('invalid-result')
  })

  it('★ 取消 ⇒ aborted（不留 running 的孤儿）', async () => {
    const controller = new AbortController()
    const script = `setInterval(() => process.stdout.write('活着\\n'), 20)`
    setTimeout(() => controller.abort(), 150)
    const result = await runFake(script, { signal: controller.signal })
    expect(result).toEqual({ ok: false, category: 'aborted', detail: '调用已取消' })
  })

  it('★ 墙钟超时 ⇒ timeout（并真的把进程杀掉）', async () => {
    const script = `setInterval(() => process.stdout.write('还在跑\\n'), 20)`
    const started = Date.now()
    const result = await runFake(script, { timeoutMs: 200 })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.category).toBe('timeout')
    // 没被杀掉的进程会让这条挂到 vitest 默认超时，那本身就是失败信号。
    expect(Date.now() - started).toBeLessThan(8_000)
  })

  it('已在启动前取消 ⇒ 立刻 aborted，不 spawn', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await runFake(`process.stdout.write('不该跑到这里\\n')`, { signal: controller.signal })
    expect(result).toEqual({ ok: false, category: 'aborted', detail: '调用在启动前已被取消' })
  })

  it('★ Codex：退出码 0 但 `turn.failed` ⇒ 仍判失败（成败只看终态事件，不看退出码）', async () => {
    // 实测 0.168.0 里 turn.failed 的退出码是 1，但那是产品的实现细节；本包的判据不许依赖它。
    // 这条用真进程钉住：即便产品哪天改成 0 退出，失败也不会被读成成功。
    const script = `
      const 写 = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      写({ type: 'thread.started', thread_id: 't' })
      写({ type: 'turn.started' })
      写({ type: 'turn.failed', error: { message: '429 Too Many Requests' } })
      process.exitCode = 0
    `
    const result = await runFake(script, { parseTerminal: createCodexTerminalParser() })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.category).toBe('limit')
      // detail 会原文进模型可见文本 ⇒ 只许是人话，不许带产品原话（URL / 请求 id / 路径）
      expect(result.detail).not.toMatch(/https?:|req_|429/)
    }
  })
})

/**
 * 缺陷回归：这四条对应 Claude Code 审出来的四个真缺陷（2026-11-13，见 spec「演进」）。
 * **每条在修之前都真的红**，修完才绿 —— 不是补个绿灯装样子。
 */
describe('进程边界的四个缺陷回归', () => {
  it('★ 已收到终态但进程卡在收尾 ⇒ 报成功，不报 timeout（把到手的答案丢掉是误判失败）', async () => {
    const script = `
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '答案已给出' }) + '\\n')
      // 收尾卡住，永不自己退出 ⇒ 墙钟到点会杀它。答案在杀之前就已经到手了。
      setInterval(() => {}, 1000)
    `
    const result = await runFake(script, { timeoutMs: 300 })
    expect(result).toEqual({ ok: true, reply: '答案已给出' })
  })

  it('★ 孙进程占着 stdout ⇒ 有界结算，不永久挂住（挂死比报错严重得多）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-ext-'))
    const pidFile = join(dir, 'grandchild.pid')
    /**
     * 直接子进程给了终态、然后把一个**继承 stdout** 的孙进程留下、自己退出。
     * 写端还在孙进程手里 ⇒ `'close'`（要求两条 stdio 都关）永不来。
     * 修之前：Promise 永不 settle，工具调用永久挂住（vitest 直接超时红）。
     */
    const script = `
      const { spawn } = require('node:child_process')
      const fs = require('node:fs')
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '先给了答案' }) + '\\n')
      const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: ['ignore', 'inherit', 'inherit'] })
      fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid))
      setTimeout(() => process.exit(0), 50)
    `
    try {
      const started = Date.now()
      const result = await runFake(script, { timeoutMs: 30_000 })
      expect(result).toEqual({ ok: true, reply: '先给了答案' })
      // 关键读数：既没等孙进程死（60 秒），也没等到墙钟上限（30 秒），而是有界的 drain 窗口。
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally {
      try {
        process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
      } catch {
        // 已经不在了（或文件没写成）——收尾本身不许让用例变红。
      }
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ 超时杀掉整棵进程树（孙进程不留下继续跑命令）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-ext-'))
    const beatFile = join(dir, 'beat.txt')
    /**
     * 直接子进程派生一个**心跳型**孙进程（每 50ms 往文件追加一个 x），自己只吐日志不退出。
     * 修之前 `child.kill()` 只杀直接子进程 ⇒ 孙进程变孤儿，继续写文件（真实场景里是继续跑命令）。
     * 用 `stdio: 'ignore'` 让孙进程不占管道，好让这条只考「有没有杀整棵树」这一件事。
     */
    const script = `
      const { spawn } = require('node:child_process')
      spawn(process.execPath, [
        '-e',
        'const fs = require("node:fs"); setInterval(() => fs.appendFileSync(process.argv[1], "x"), 50)',
        ${JSON.stringify(beatFile)},
      ], { stdio: 'ignore' })
      setInterval(() => process.stdout.write('还在跑\\n'), 50)
    `
    try {
      const result = await runFake(script, { timeoutMs: 400 })
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.category).toBe('timeout')

      const before = statSync(beatFile).size
      expect(before, '孙进程得先真跑起来写过心跳，否则这条什么都没考').toBeGreaterThan(0)
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(statSync(beatFile).size, '孙进程还在写 ⇒ 只杀了直接子进程，孤儿漏了').toBe(before)
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  })

  it('★ `.cmd` 形态在 spawn 前就明确拒（不"尽力而为"地去 shell 启动）', async () => {
    const result = await runExternal({
      bin: 'claude.cmd',
      argv: ['-p', '任务'],
      cwd: process.cwd(),
      env: externalAgentEnv(),
      timeoutMs: 5_000,
      parseTerminal: parseClaudeLine,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.category).toBe('not-installed')
      expect(result.detail).toContain('.cmd')
    }
  })
})

describe('Windows 候选名', () => {
  it('win32 上不列 .cmd/.bat（探测能过、真跑每次失败是最坏的形态）', () => {
    for (const product of ['claude-code', 'codex'] as const) {
      const win = usableCandidates(product, 'win32')
      expect(win.some((bin) => /\.(cmd|bat)$/i.test(bin)), `${product} 的 win32 候选里还有 .cmd`).toBe(false)
      expect(win.length).toBeGreaterThan(0)
    }
  })

  it('非 win32 不动候选表（过滤是按平台分档，不是全局删项）', () => {
    expect(usableCandidates('codex', 'darwin')).toContain('codex.cmd')
    expect(usableCandidates('claude-code', 'linux')).toEqual(['claude', 'claude.exe', 'claude.cmd'])
  })

  it('`.exe` 排在 `.cmd` 之前（原生安装优先于 npm shim）', () => {
    for (const product of ['claude-code', 'codex'] as const) {
      const list = usableCandidates(product, 'darwin')
      expect(list.indexOf(`${product === 'codex' ? 'codex' : 'claude'}.exe`)).toBeLessThan(
        list.indexOf(`${product === 'codex' ? 'codex' : 'claude'}.cmd`),
      )
    }
  })
})

/**
 * 声明面。**这两条不是形式主义**：
 * `external: true` 是 plan 模式那条「外部工具一律拒」（`core/src/agent/policy.ts:402-404`）的**唯一依据**，
 * 改成 `false` 会让护栏静默消失——没有报错，模型照常派，数据照常出网。
 */
describe('工具声明面', () => {
  it('★ 两个产品的工具都声明 readOnly:false + external:true + cwdScoped:true', () => {
    for (const product of ['claude-code', 'codex'] as const) {
      const def = toolDefinition(product, 'subagent_x')
      expect(def.readOnly, `${product}: 它会写文件、跑命令`).toBe(false)
      expect(def.external, `${product}: 它必然出网（走产品自己的模型服务）`).toBe(true)
      expect(def.cwdScoped, `${product}: 工作目录必须由 dispatch 注入`).toBe(true)
      expect(def.name).toBe('subagent_x')
    }
  })

  it('描述只写边界事实，**不写触发引导**（描述是每轮常驻前缀，引导等于长期替用户做决定）', () => {
    const text = toolDefinition('claude-code', 'subagent_claude_code').description
    // 边界事实必须留着：这是模型猜不出来、不知道就会反复撞的东西
    expect(text, 'plan 期间会被拒——模型必须知道').toContain('计划模式下派不了')
    // **不写工具名字面量**：工具名单一来源（`core` 的 `names.ts`），插件零依赖引不到常量，
    // 所以描述里说「退出计划模式」这件**事**，不复制那个**名字**（`tool-names.test.ts` 会红）。
    expect(text, '拒绝理由里要给出下一步，否则模型只会重试').toContain('退出计划模式')
    expect(text).not.toContain('exit_plan_mode')
    // 触发引导必须没有：它只在装了插件时出现，却摊在每一次请求的前缀上
    expect(text, '不写「什么时候该派我」的引导——那是用户的开关，不是提示词的活').not.toContain('独立视角的计划')
  })
})
