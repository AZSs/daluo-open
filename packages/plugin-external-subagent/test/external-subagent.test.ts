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
import { describe, expect, it } from 'vitest'

import {
  MINIMUM_VERSIONS,
  claudeArgv,
  detectAgent,
  externalAgentEnv,
  failureText,
  parseClaudeLine,
  parseVersion,
  resolveConfig,
  runExternal,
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
async function runFake(argvScript: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}) {
  return await runExternal({
    bin: process.execPath,
    argv: ['-e', argvScript],
    cwd: process.cwd(),
    env: externalAgentEnv(),
    timeoutMs: options.timeoutMs ?? 10_000,
    signal: options.signal,
    parseTerminal: parseClaudeLine,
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
})
