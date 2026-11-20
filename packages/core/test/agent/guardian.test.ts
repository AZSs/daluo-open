import { describe, expect, it, vi } from 'vitest'

import { guardianReview, CircuitBreaker, isHighRiskTool, createGuardianListener } from '../../src/agent/guardian.ts'
import { LlmClient } from '../../src/llm/client.ts'

/** Guardian LLM 审查（spec/guardian，对齐 codex guardian）：三态 + 断路器 + fail-closed。 */

function mockLlm(content: string): LlmClient {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 }),
  ) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('guardianReview（三态）', () => {
  it('approve / deny / review', async () => {
    expect(await guardianReview(mockLlm('{"outcome":"approve","reason":"安全"}'), 'edit', { path: '/a.ts' }))
      .toEqual({ outcome: 'approve', reasoning: '安全' })
    expect(await guardianReview(mockLlm('{"outcome":"deny","reason":"破坏性"}'), 'bash', { command: 'rm -rf /' }))
      .toEqual({ outcome: 'deny', reason: '破坏性' })
    expect(await guardianReview(mockLlm('{"outcome":"review","reason":"不确定"}'), 'bash', { command: 'x' }))
      .toEqual({ outcome: 'review', reasoning: '不确定' })
  })

  it('markdown 代码块包裹仍解析（合法结论照收）', async () => {
    expect(await guardianReview(mockLlm('```json\n{"outcome":"deny","reason":"危险"}\n```'), 'bash', {}))
      .toEqual({ outcome: 'deny', reason: '危险' })
  })

  /**
   * **这条判据改了，而且是往严的方向改**（R12；spec/llm-structured.md 决策 6）。
   *
   * 原断言是「缺 outcome → 默认 `approve`」——它**正好钉着一个安全闸上的 fail-open**：
   * 改前的实现是"不是 deny、不是 review 就 approve"，于是 `{}`、`{"outcome":"DENY"}`（大小写不同）、
   * `{"result":"deny"}`（错字段名）**全部静默放行**，与本仓「绝不静默放行」那条纪律冲突。
   *
   * 现在：模型**没答上来**（调用抛错）⇒ 调用方 fail-closed deny（不变）；答了但**形状不对** ⇒
   * **review**（"看不懂"交给人——不报成"明显危险"（那会让审计记录说谎），也绝不放行）。
   */
  it('★ 形状不对的结论一律 `review`（**不再 default approve**）：缺字段 / 枚举外 / 错字段名', async () => {
    for (const 坏 of ['{}', '{"outcome":"DENY"}', '{"result":"deny"}', '{"outcome":"approve-ish"}', '{"foo":1}']) {
      const r = await guardianReview(mockLlm(坏), 'bash', {})
      expect(r.outcome, `${坏} 不许 approve`).not.toBe('approve')
      expect(r.outcome, `${坏} 应走 review（交给人）`).toBe('review')
    }
    // 合法三态照旧
    expect(await guardianReview(mockLlm('{"outcome":"approve"}'), 'bash', {})).toEqual({ outcome: 'approve', reasoning: '安全' })
  })
})

describe('isHighRiskTool', () => {
  it('edit/write_file/multiedit/bash 高风险；read/grep 低风险', () => {
    expect(isHighRiskTool('edit')).toBe(true)
    expect(isHighRiskTool('write_file')).toBe(true)
    expect(isHighRiskTool('multiedit')).toBe(true)
    expect(isHighRiskTool('bash')).toBe(true)
    expect(isHighRiskTool('read_file')).toBe(false)
    expect(isHighRiskTool('grep')).toBe(false)
  })
})

describe('CircuitBreaker', () => {
  it('连续失败 N 次开路；recordSuccess 重置', () => {
    const b = new CircuitBreaker(2, 60_000)
    expect(b.isOpen).toBe(false)
    b.recordFailure()
    expect(b.isOpen).toBe(false)
    b.recordFailure()
    expect(b.isOpen).toBe(true) // 2 次 >= 2 开路
    b.recordSuccess()
    expect(b.isOpen).toBe(false)
  })
})

/**
 * **运行中的开关**（刀62，TUI 的 `/danger`）：`enabled` 返回 false 时这不叫「把 guardian 摘掉」，
 * 而是「审查被绕过」——listener 还在，插件汇报与 `/status` 里因此仍看得见它（摘不掉的别假装摘掉了）。
 */
describe('createGuardianListener 的 enabled 开关（刀62）', () => {
  it('★ enabled 返回 false ⇒ **一次 LLM 都不调**，高风险工具直接执行', async () => {
    // 「没调 LLM」的证据只能是**请求次数**（不是「结果是对的」——放行的结果与「审了但 approve」一样）
    let 请求数 = 0
    const fetchMock = (async () => {
      请求数 += 1
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"deny","reason":"该拒的"}' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    const listener = createGuardianListener(llm, { enabled: () => false })
    const r = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'rm -rf build' } }, async () => ({ kind: 'success' as const, output: 'ran' }))
    expect(请求数, '关掉审查 ⇒ 一个审查请求都不该发').toBe(0)
    expect(r, '那条 deny 没机会发生').toEqual({ kind: 'success', output: 'ran' })
  })

  it('★ 开关是**每次现问**的：同一份 listener，先开后关，第二次就恢复审查', async () => {
    let on = false
    const listener = createGuardianListener(mockLlm('{"outcome":"deny","reason":"危险"}'), { enabled: () => on })
    const 跑 = async (): Promise<string> => {
      const r = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'x' } }, async () => ({ kind: 'success' as const, output: 'ran' }))
      return r.kind
    }
    expect(await 跑(), '关着 ⇒ 放行').toBe('success')
    on = true
    expect(await 跑(), '开着 ⇒ 审查拦下').toBe('error')
  })
})

describe('createGuardianListener（tools/execute listener）', () => {
  it('低风险工具 → 直通 next（不调 LLM）', async () => {
    const llm = mockLlm('{}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'read_file', input: {} }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(true)
    expect(result).toEqual({ kind: 'success', output: 'ok' })
  })

  it('高风险工具 approve → next 执行', async () => {
    const llm = mockLlm('{"outcome":"approve","reason":"安全"}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'echo hi' } }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(true)
    expect(result).toEqual({ kind: 'success', output: 'ok' })
  })

  it('高风险工具 deny → error（不执行 next）', async () => {
    const llm = mockLlm('{"outcome":"deny","reason":"破坏性"}')
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: { command: 'rm -rf /' } }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(false)
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toContain('Guardian 拒绝')
  })

  it('审查 LLM 失败 → fail-closed 拒绝（不执行 next）', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('network down') }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock, 120_000, { maxRetries: 0 })
    const listener = createGuardianListener(llm)
    let called = false
    const result = await listener({ toolCallId: 'c', toolName: 'bash', input: {} }, async () => {
      called = true
      return { kind: 'success' as const, output: 'ok' }
    })
    expect(called).toBe(false)
    expect(result.kind).toBe('error')
    if (result.kind === 'error') expect(result.message).toContain('fail-closed')
  })
})

/**
 * 审查载荷上限（2026-10-31，上游复盘 codex `2f452e74b2` 的边界纪律）。
 *
 * 为什么必须钉住：bash 的 heredoc / 大 patch 入参可达几百 KB，整段塞进审查 prompt ⇒ 请求超限或
 * 超时 ⇒ 审查调用失败 ⇒ 断路器 **fail-closed 误拒**（安全动作被拒，用户只看到「审查失败」）。
 * 截断后仍可审前 32k，但必须**如实披露**「你看到的不是全部」，否则审查模型可能凭前半段 approve。
 */
describe('guardianReview 载荷上限（有界 + 如实披露）', () => {
  function captureLlm(): { llm: LlmClient; prompt: () => string } {
    let captured = ''
    const fetchMock = (async (_url: unknown, init?: RequestInit) => {
      captured = (JSON.parse(String(init?.body)) as { messages: { content: string }[] }).messages[0]!.content
      return new Response(JSON.stringify({
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"review","reason":"需人工"}' } }],
      }), { status: 200 })
    }) as unknown as typeof fetch
    return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), prompt: () => captured }
  }

  it('小入参：prompt 与改前同形（不带截断披露——不让常规审查多出无谓文字）', async () => {
    const { llm, prompt } = captureLlm()
    await guardianReview(llm, 'bash', { command: 'echo hi' })
    expect(prompt()).toContain('"command":"echo hi"')
    expect(prompt()).not.toContain('入参已截断')
  })

  it('★ 大入参（40k 字符）：只发前 32k + 披露原文长度；整段 40k 不许原样进 prompt', async () => {
    const { llm, prompt } = captureLlm()
    const 大 = 'x'.repeat(40_000)
    const input = { command: 大 }
    const 原长 = JSON.stringify(input).length

    const 结果 = await guardianReview(llm, 'bash', input)

    const p = prompt()
    expect(p).toContain('入参已截断')
    expect(p, '原文长度如实给出').toContain(String(原长))
    expect(p, '只审前 32000').toContain('32000')
    expect(p.length, '40k 不许整段进 prompt（32k 上限 + 少量说明）').toBeLessThan(36_000)
    // 载荷上限是硬截断：payload 里的 x 最多 32000 个（旧实现会带 40000 个）
    expect((p.match(/x/g) ?? []).length).toBeLessThanOrEqual(32_000)
    // 截断不影响裁决解析路径
    expect(结果.outcome).toBe('review')
  })
})


// ── P1-09 两半：声明驱动高风险集合 + 判定指纹复用（2026-11-20） ────────────────────────────
import { 判定指纹, 稳定序列化 } from '../../src/agent/guardian.ts'

/** 计数版 mock：`calls` 就是"审查 LLM 被调了几次"。 */
function 计数Llm(content: string): { llm: LlmClient; calls: () => number } {
  let 次数 = 0
  const fetchMock = vi.fn(async () => {
    次数 += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200 })
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock), calls: () => 次数 }
}

async function 跑一次(
  listener: (exec: import('../../src/hooks/decision-points.ts').ToolExecution, next: () => Promise<unknown>) => Promise<unknown>,
  toolName: string,
  input: unknown,
  meta?: { readonly guardianReview?: boolean },
): Promise<{ 执行: boolean; 结果: unknown }> {
  let 执行 = false
  const 结果 = await listener(
    { toolCallId: 'c1', toolName, input, ...(meta === undefined ? {} : { meta: { readOnly: false, ...meta } }) },
    async () => { 执行 = true; return { kind: 'text', text: 'ok' } },
  )
  return { 执行, 结果 }
}

describe('P1-09：声明驱动高风险集合', () => {
  it('★ 工具声明 `guardianReview`（经 meta 传进来）⇒ 低风险名也过审；不声明 ⇒ 一次 LLM 都不调', async () => {
    const 声明 = 计数Llm('{"outcome":"approve"}')
    const 监听 = createGuardianListener(声明.llm)
    const 过审 = await 跑一次(监听 as never, 'custom_tool', { x: 1 }, { guardianReview: true })
    expect(声明.calls()).toBe(1)
    expect(过审.执行).toBe(true)

    const 未声明 = 计数Llm('{"outcome":"approve"}')
    const 监听2 = createGuardianListener(未声明.llm)
    const 直通 = await 跑一次(监听2 as never, 'custom_tool', { x: 1 })
    expect(未声明.calls()).toBe(0)
    expect(直通.执行).toBe(true)
  })

  it('内置四个不受声明影响（声明只能加不能摘）：bash 无声明照样审', async () => {
    expect(isHighRiskTool('bash')).toBe(true)
    expect(isHighRiskTool('edit', { guardianReview: false })).toBe(true)
    const 计数 = 计数Llm('{"outcome":"approve"}')
    const 监听 = createGuardianListener(计数.llm)
    await 跑一次(监听 as never, 'bash', { command: 'echo hi' })
    expect(计数.calls()).toBe(1)
    expect(isHighRiskTool('read_file', { guardianReview: false })).toBe(false)
    expect(isHighRiskTool('read_file', { guardianReview: true })).toBe(true)
  })
})

describe('P1-09：判定指纹复用（省重复 LLM 往返）', () => {
  it('★ 同一工具 + 同一入参（键序无关）只审一次；换入参再审', async () => {
    const 计数 = 计数Llm('{"outcome":"approve"}')
    const 复用次数: string[] = []
    const 监听 = createGuardianListener(计数.llm, { onVerdictReused: (name) => { 复用次数.push(name) } })
    const 第一次 = await 跑一次(监听 as never, 'bash', { command: 'npm test', cwd: '/a' })
    const 第二次 = await 跑一次(监听 as never, 'bash', { cwd: '/a', command: 'npm test' }) // 键序不同 = 同一调用
    const 第三次 = await 跑一次(监听 as never, 'bash', { command: 'npm run build', cwd: '/a' })
    expect(第一次.执行).toBe(true)
    expect(第二次.执行).toBe(true)
    expect(第三次.执行).toBe(true)
    expect(计数.calls()).toBe(2) // 1 次真审 + 不同入参 1 次；第二次命中缓存
    expect(复用次数).toEqual(['bash'])
  })

  it('deny 也复用（同调用同结论）；review **不**缓存（要问人）', async () => {
    const 拒 = 计数Llm('{"outcome":"deny","reason":"危险"}')
    const 监听 = createGuardianListener(拒.llm)
    const a = await 跑一次(监听 as never, 'bash', { command: 'rm -rf /tmp/x' })
    const b = await 跑一次(监听 as never, 'bash', { command: 'rm -rf /tmp/x' })
    expect(a.执行).toBe(false)
    expect(b.执行).toBe(false)
    expect(拒.calls()).toBe(1)

    const 审 = 计数Llm('{"outcome":"review","reason":"不确定"}')
    const confirm = vi.fn(async () => true)
    const 监听2 = createGuardianListener(审.llm, { confirm })
    await 跑一次(监听2 as never, 'bash', { command: 'echo x' })
    await 跑一次(监听2 as never, 'bash', { command: 'echo x' })
    expect(审.calls()).toBe(2) // review 每次都要问人
    expect(confirm).toHaveBeenCalledTimes(2)
  })

  it('reuseVerdicts:false ⇒ 每次都真审；指纹纯函数键序无关、数组顺序有义', async () => {
    const 计数 = 计数Llm('{"outcome":"approve"}')
    const 监听 = createGuardianListener(计数.llm, { reuseVerdicts: false })
    await 跑一次(监听 as never, 'bash', { command: 'echo hi' })
    await 跑一次(监听 as never, 'bash', { command: 'echo hi' })
    expect(计数.calls()).toBe(2)
    expect(判定指纹('bash', { a: 1, b: 2 })).toBe(判定指纹('bash', { b: 2, a: 1 }))
    expect(判定指纹('bash', { list: [1, 2] })).not.toBe(判定指纹('bash', { list: [2, 1] }))
    expect(稳定序列化({ b: 2, a: 1 })).toBe('{"a":1,"b":2}')
    expect(判定指纹('bash', { x: 1 })).not.toBe(判定指纹('edit', { x: 1 }))
  })
})
