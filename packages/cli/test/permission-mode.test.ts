import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { AgentRunner, LlmClient } from '@daluo/core'
import type { Tool } from '@daluo/core'
import type { ToolOutcome } from '@daluo/core'
import { dispatchExecute, dispatchPreExecute, EventLog } from '@daluo/core/internal'
import { setupSession } from '../src/cli-shared.ts'
import { confirmChannelsOf, PERMISSION_MODES, permissionModeOf, policyKnobsOf } from '../src/permission-mode.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'daluo-pmode-'))
  dirs.push(d)
  return d
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

/**
 * `--permission-mode`（2026-11-25，对齐 claudecode 的同名 flag）。
 *
 * 现场：用户问「CC 有 `--permission-mode bypassPermissions`，我们有没有」——当时只有 env
 * （`DALUO_PROFILE` / `DALUO_DANGER`）与 TUI `/danger`，脚本里没有命令行入口。
 *
 * 判据钉三件：① 三个能真映射的值原样收下；② **缺值 / 非法值 / CC 那两个本仓没有的档位**全部
 * fail loud（exit 42），不静默回落到某个档——退回缺省会让「我明明写了 bypass 怎么还问我」查不出；
 * ③ 错误文案要说清**替代走法**（plan → `--plan`）。
 */
describe('--permission-mode 取值', () => {
  it('★ 五个值原样收下（2026-11-25 补齐 plan / dontAsk，与 CC 五档对齐）', () => {
    for (const m of PERMISSION_MODES) expect(permissionModeOf(m)).toBe(m)
    expect(PERMISSION_MODES).toEqual(['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk'])
    expect(permissionModeOf(undefined), '不传 = 按 env').toBeUndefined()
    expect(permissionModeOf(' bypassPermissions '), '两侧空白容忍').toBe('bypassPermissions')
  })

  it('★ plan / dontAsk 不再被拒（此前如实拒过，现在真实现了）', () => {
    expect(permissionModeOf('plan')).toBe('plan')
    expect(permissionModeOf('dontAsk')).toBe('dontAsk')
  })

  it('★ 非法值 / 空值 ⇒ 抛（顶层 catch 统一 exit 42），文案列出合法取值', () => {
    expect(() => permissionModeOf('bypass')).toThrow(/acceptEdits \| bypassPermissions/)
    expect(() => permissionModeOf('')).toThrow(/需要取值/)
  })
})

/**
 * 接线（不是取值范围）：`bypassPermissions` 的两半都要真接上——`autoApproveAsks`（policy 不再问）
 * 与「重复调用确认不挂」（否则打转提醒仍会弹一下）。判据扫源码：`setupSession` 是唯一的装配入口，
 * 这两处只有它知道「用户选了 bypass」。
 */
/**
 * **接线判据走真装配**（2026-11-25 第二轮修）：第一版这里断言的是 `cli-shared.ts` 里的**源码子串**
 * （`toContain("模式 === 'dontAsk' ? …")`）——Claude Code 独立审查当场指出它的病：**能验「代码还在」，
 * 验不了「语义配对了」**；把守卫改成运行时空转（`input.confirm && (true || …)`）照样绿。
 * 现在改成喂**真 `setupSession`**（真装配、真 policy 插件注册），再用 `dispatchPreExecute` 打一发真实判定。
 */
describe('dontAsk / plan 的接线（真装配，不是源码子串）', () => {
  const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_MODEL: 'm' }

  it('★ dontAsk：工作区外读被**拒绝**（不是问、也不是放行），且确认通道一次都没被调', async () => {
    const cwd = await tempDir()
    const 问过: string[] = []
    const s = await setupSession({
      cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 'dm1', permissionMode: 'dontAsk', configHome: await tempDir(),
      confirm: async (q) => { 问过.push(q); return true },
    })
    const out = await dispatchPreExecute(s.decision, {
      toolCallId: 'c1', toolName: 'read_file', input: { path: '/etc/passwd' },
      meta: { pathScoped: true, readOnly: true } as never,
    })
    expect(out.kind, 'dontAsk = 不弹、直接拒').toBe('deny')
    expect(out.kind === 'deny' ? out.reason : '').toContain('dontAsk')
    expect(问过, '确认通道一次都不该被调').toEqual([])
    expect(s.profile, '不许停在 danger-full（那一档没有 ask ⇒ 本档会变空话）').not.toBe('danger-full')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('★ 阴性对照：同一发判定在 default 档下是 `ask`（否则上一条证明不了「是这一档在起作用」）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 'dm2', configHome: await tempDir(),
      confirm: async () => true, permissionMode: 'default',
    })
    const out = await dispatchPreExecute(s.decision, {
      toolCallId: 'c2', toolName: 'read_file', input: { path: '/etc/passwd' },
      meta: { pathScoped: true, readOnly: true } as never,
    })
    expect(out.kind).toBe('ask')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('★ dontAsk：`setupSession` 返回的 confirm 为 undefined（入口天然不递；插件返回的 ask 也走 fail-closed）', async () => {
    const cwd = await tempDir()
    const 给过 = async () => true
    const 严 = await setupSession({ cwd, env: ENV, sessionId: 'cf1', permissionMode: 'dontAsk', configHome: await tempDir(), confirm: 给过 })
    expect(严.confirm, 'dontAsk ⇒ 对外不给确认通道').toBeUndefined()
    await 严.assembly.close()
    await 严.decision.fiber.dispose()
    // 阴性对照：别的档原样透传（否则上面那条可能是「谁都不给」）
    const 常 = await setupSession({ cwd, env: ENV, sessionId: 'cf2', permissionMode: 'default', configHome: await tempDir(), confirm: 给过 })
    expect(常.confirm).toBe(给过)
    await 常.assembly.close()
    await 常.decision.fiber.dispose()
  })

  it('★ dontAsk 下不暴露 escalate（它自己弹 askUser，留着就是一条会弹的路）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 'dm3', permissionMode: 'dontAsk',
      configHome: await tempDir(), confirm: async () => true,
    })
    expect(s.tools.map((t) => t.name), '交出去的那份里没有 escalate').not.toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  /**
   * **`default` 的行为变化（2026-11-25，如实记）**：旧实现把 `default` 钉成 `workspace`，
   * 现在改成**完全按 env**（`DALUO_PROFILE` 缺省 `danger-full`）。这对显式写了 `--permission-mode default`
   * 的脚本是**实打实的放宽**（以前 workspace、现在 danger-full）——但旧 spec 本来写的就是「走 DALUO_PROFILE」，
   * 所以这是「实现回归 spec」，且 `default` 这个名字的本意就是「按缺省」。两条都钉住，免得下次又漂。
   */
  it('★ default：无 env ⇒ danger-full（本档 = 按 env，不改任何东西）；有 read-only ⇒ 尊重', async () => {
    const cwd = await tempDir()
    const 无env = await setupSession({ cwd, env: ENV, sessionId: 'df0', permissionMode: 'default', configHome: await tempDir() })
    expect(无env.profile, 'env 缺省是 danger-full ⇒ default 就是 danger-full').toBe('danger-full')
    await 无env.assembly.close()
    await 无env.decision.fiber.dispose()
  })

  it('★ default = 完全按 env（不静默放宽用户的 read-only）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 'df1', permissionMode: 'default', configHome: await tempDir() })
    expect(s.profile, 'DALUO_PROFILE=read-only 必须被尊重').toBe('read-only')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('★ plan：真的进计划模式（`planMode: always`），且与 `--plan` 的「只要计划」区分开', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 'pl1', permissionMode: 'plan', configHome: await tempDir() })
    expect(s.planMode).toBe('always')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('★ dontAsk + read-only 是 CI 的推荐组合：写被拒（真装配行为）', async () => {
    const cwd = await tempDir()
    let 问过 = 0
    const s = await setupSession({
      cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 'ci1', permissionMode: 'dontAsk',
      configHome: await tempDir(), confirm: async () => { 问过 += 1; return true },
    })
    const 写 = await dispatchPreExecute(s.decision, {
      toolCallId: 'w1', toolName: 'write_file', input: { path: join(cwd, 'a.txt'), content: 'x' },
      // `readOnly: false` 必须显式给：policy 的路径门就是按它分流（缺省 undefined 会落到「非路径工具放行」）
      meta: { pathScoped: true, readOnly: false } as never,
    })
    // 归因要说准：read-only 档下**文件写本来是要问的**（`pathToolAutoApprove` 对 `readOnly:false` 返回 false），
    // 是 `dontAsk` 把它转成了拒——所以这条正是「这一档在起作用」的证据，不是「档位本来就拒」。
    expect(写.kind, 'read-only 档下写要问 ⇒ dontAsk 转成直接拒').toBe('deny')
    expect(写.kind === 'deny' ? 写.reason : '', '理由要说明是 dontAsk 档').toContain('dontAsk')
    expect(问过, '一次都没弹').toBe(0)
    expect(s.profile).toBe('read-only')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

})

describe('policyKnobsOf：每档的档位与开关（行为，不是源码子串）', () => {
  const env缺省 = { profile: 'danger-full' as const, danger: false }

  /**
   * **`dontAsk` 不改档位**（2026-11-25 定案；两轮审查各批了半个方向，见 `permission-mode.ts` 的注释）：
   * 它只承诺「不弹」——本来要问的直接拒，本来不问的照常放行。改档是用户的事（env / 别的档）。
   */
  it('★ dontAsk：档位按 env 不动，只置「只拒不问」', () => {
    for (const env of [env缺省, { profile: 'read-only' as const, danger: false }, { profile: 'workspace' as const, danger: false }]) {
      const k = policyKnobsOf('dontAsk', env)
      expect(k.profile, `env=${env.profile} 不该被这一档改写`).toBe(env.profile)
      expect(k.autoDenyAsks).toBe(true)
      expect(k.autoApproveAsks).toBe(false)
    }
  })

  it('★ dontAsk 尊重**显式更严**的 env 档（read-only 不因它放宽）', () => {
    expect(policyKnobsOf('dontAsk', { profile: 'read-only', danger: false }).profile).toBe('read-only')
    expect(policyKnobsOf('dontAsk', { profile: 'workspace', danger: false }).profile).toBe('workspace')
  })

  it('★ dontAsk 不改危险模式（它只改「问」的行为，不替用户拆 Guardian）', () => {
    const k = policyKnobsOf('dontAsk', { profile: 'danger-full', danger: true })
    expect(k.dangerOn).toBe(true)
    expect(k.profile).toBe('danger-full')
    expect(k.autoDenyAsks).toBe(true)
  })

  it('★ bypassPermissions：危险模式 + 自动放行；acceptEdits：workspace + 文件写自动', () => {
    expect(policyKnobsOf('bypassPermissions', env缺省)).toMatchObject({ profile: 'danger-full', dangerOn: true, autoApproveAsks: true })
    expect(policyKnobsOf('acceptEdits', env缺省)).toMatchObject({ profile: 'workspace', dangerOn: false, autoApproveEdits: true })
  })

  it('★ plan：只置「无条件进计划模式」，不改档位（只读由计划护栏负责）', () => {
    expect(policyKnobsOf('plan', env缺省)).toMatchObject({ profile: 'danger-full', planModeAlways: true })
  })

  it('★ 不传模式 = 完全按 env（零回归）', () => {
    expect(policyKnobsOf(undefined, env缺省)).toMatchObject({ profile: 'danger-full', dangerOn: false })
    expect(policyKnobsOf(undefined, { profile: 'read-only', danger: false }).profile).toBe('read-only')
    expect(policyKnobsOf(undefined, { profile: 'workspace', danger: true })).toMatchObject({ profile: 'danger-full', dangerOn: true })
  })
})

/**
 * **三条侧路**（2026-11-25，Claude Code 独立审查点出的第二处洞）：policy 的 `问()` 之外，
 * `doomLoop` / `guardian` / `escalate` 都**自己会弹**且都不经 policy。只关 policy 那一处，
 * 用户会看到「说好不弹还是弹了」。
 */
describe('confirmChannelsOf：`--permission-mode` 要覆盖的侧路', () => {
  const 开 = (m: Parameters<typeof policyKnobsOf>[0]) => confirmChannelsOf(policyKnobsOf(m, { profile: 'read-only', danger: false }), true)

  it('★ dontAsk：三条侧路全不挂（问不出去，挂了就是「说好不弹还是弹」）', () => {
    expect(开('dontAsk')).toEqual({ doomLoop: false, guardian: false, escalate: false, cua: false })
  })

  it('★ bypassPermissions：全不挂（本来就不问）', () => {
    expect(开('bypassPermissions')).toEqual({ doomLoop: false, guardian: false, escalate: false, cua: false })
  })

  it('★ 正常档：有通道就全挂（阴性对照，证明上面两条不是恒假）', () => {
    expect(开(undefined)).toEqual({ doomLoop: true, guardian: true, escalate: true, cua: true })
  })

  it('★ 没通道（headless）时一律不挂：guardian 不挂 ≠ dontAsk（前者走 review→error）', () => {
    const 无通道 = confirmChannelsOf(policyKnobsOf(undefined, { profile: 'workspace', danger: false }), false)
    expect(无通道).toEqual({ doomLoop: false, guardian: false, escalate: false, cua: false })
  })
})

/**
 * **CUA 同意通道的档位判定**（2026-11-25 第二轮独立审查抓到 TUI 那一处漏）：CUA 的首次同意
 * 同样**不经 policy**，`dontAsk` / `bypassPermissions` 下必须不接——不接就回落成「只认配置允许列表」，仍是 fail-closed。
 * 开着 CUA（`DALUO_COMPUTER_USE=cua-driver`）才有 `cuaConsent` 可观察，所以这组用例显式打开它。
 */
describe('CUA 同意通道：按档位接（不是「谁想起来谁接」）', () => {
  const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_MODEL: 'm', DALUO_COMPUTER_USE: 'cua-driver' }

  it('★ 正常档接了、`dontAsk` / `bypassPermissions` 没接（同一份环境，只换档）', async () => {
    const cwd = await tempDir()
    const 通道 = async (): Promise<unknown> => async () => ({ kind: 'answer' as const, text: '允许' }) as never
    const 结果: Record<string, boolean> = {}
    for (const 档 of [undefined, 'dontAsk', 'bypassPermissions'] as const) {
      const s = await setupSession({
        cwd, env: ENV, sessionId: `cua-${档 ?? 'none'}`, configHome: await tempDir(),
        cuaAsk: (await 通道()) as never,
        // **必须有确认通道**：没有通道时 CUA 本来就不接（headless），那样就分不出「是档位在起作用」还是「本来就没通道」
        confirm: async () => true,
        ...(档 !== undefined ? { permissionMode: 档 } : {}),
      })
      if (s.assembly.cuaConsent === undefined) { await s.assembly.close(); await s.decision.fiber.dispose(); continue }
      结果[档 ?? 'none'] = s.assembly.cuaConsent.getAsk() !== undefined
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
    if (Object.keys(结果).length === 0) return // 本机没装 cua-driver ⇒ 无从观察（如实跳过，不假装验过）
    expect(结果, '正常档有通道，两档「不弹」没有').toMatchObject({ none: true, dontAsk: false, bypassPermissions: false })
  })
})

/**
 * **doom-loop 确认条在 `dontAsk` 下真的不弹**（2026-11-25 第三轮独立审查要求：接线要有行为判据）。
 *
 * 用真 `setupSession` 装配 + 真 `AgentRunner` + 假 LLM（同一个调用连打 5 次）：如果接线把
 * `doomLoopConfirm` 交给了 runner，第 3 次执行前会调我们的探针；`dontAsk` 下必须**一次都不调**。
 *
 * **没通道就 fail-closed**（实测语义，如实钉住）：第 3 次起**不执行**并回 error「世界没有变，结果不会变」。
 * 这与「dontAsk = 不弹、直接拒」同向——重复调用本就是「白跑」，没人能批就止损，不静默照跑。
 */
describe('doom-loop 确认条：dontAsk 下不弹（真 runner 行为）', () => {
  const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_MODEL: 'm' }

  /** 同一个 `stub_peek` 调用连打 5 次，第 6 次收尾。 */
  function sameCallLlm(): LlmClient {
    let n = 0
    const fetchMock = (async () => {
      n += 1
      const 还有 = n <= 5
      const message = 还有
        ? { role: 'assistant', content: `第 ${n} 轮`, tool_calls: [{ id: `c-${n}`, type: 'function', function: { name: 'stub_peek', arguments: '{"key":"same"}' } }] }
        : { role: 'assistant', content: '干完了' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 还有 ? 'tool_calls' : 'stop', message }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  }

  it('★ dontAsk：连打 5 次，确认探针一次没被调，且执行没被吞', async () => {
    const cwd = await tempDir()
    const 被问: string[] = []
    const s = await setupSession({
      cwd, env: ENV, sessionId: 'dl1', permissionMode: 'dontAsk', configHome: await tempDir(),
      confirm: async (q) => { 被问.push(q); return true },
    })
    let 执行 = 0
    const 探针: Tool = {
      name: 'stub_peek', description: '读同一个 key（只为触发重复调用检测）', parameters: { type: 'object', properties: { key: { type: 'string' } } },
      readOnly: true, async run() { 执行 += 1; return { kind: 'success', output: 'ok' } },
    }
    const logFile = join(cwd, 's.jsonl')
    try {
      await new AgentRunner().run({
        prompt: '把这件事办完', sessionId: 's1', logFile, llm: sameCallLlm(),
        decision: s.decision, tools: [探针], env: { cwd },
      })
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
    expect(被问, 'dontAsk 下不该弹「又在原地打转」这一句').toEqual([])
    expect(执行, '没有确认通道 ⇒ 第 3 次起 fail-closed（前两次照跑）').toBe(2)
    const log = await EventLog.restore(logFile)
    const 错 = log.snapshot().flatMap((e) => (e.type === 'tool/result' && typeof (e.output as { error?: string })?.error === 'string' ? [(e.output as { error: string }).error] : []))
    expect(错.join('\n'), '理由要说清「世界没变」，而不是「等人批超时」').toContain('世界没有变')
  })
})

/**
 * **Guardian 的确认通道在 `dontAsk` 下真的不弹**（2026-11-25 第四轮独立审查要求：这条接线一直没判据）。
 *
 * 做法：起一个**本地假 LLM 服务**（`setupSession` 从 env 造 `LlmClient`，所以改 `DALUO_LLM_BASE_URL` 就能接管），
 * 让它对本轮的工具调用回 `{"outcome":"review"}`（Guardian 的「拿不准，问人」态）。
 * 然后直接派发一次 `tools/execute`：
 * - `dontAsk`：Guardian 没有确认通道 ⇒ 回 error（即拒），我们的探针**一次都不该被调**；
 * - `workspace`（阴性对照）：有通道 ⇒ 探针被调一次。
 */
describe('Guardian 确认通道：dontAsk 下不弹（真装配 + 假 LLM）', () => {
  it('★ dontAsk ⇒ review 走 error，探针没被调；对照档 ⇒ 探针被调', async () => {
    const cwd = await tempDir()
    const 被问: string[] = []
    const 服务 = createServer((_q, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"outcome":"review","reason":"拿不准"}' } }] }))
    })
    await new Promise<void>((r) => 服务.listen(0, '127.0.0.1', () => r()))
    const 端口 = (服务.address() as { port: number }).port
    const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: `http://127.0.0.1:${端口}/v1`, DALUO_LLM_MODEL: 'm' }
    const 跑一发 = async (档: 'dontAsk' | 'workspace'): Promise<ToolOutcome> => {
      const s = await setupSession({
        cwd, env: { ...ENV, DALUO_PROFILE: 'workspace' }, sessionId: `g-${档}`,
        ...(档 === 'dontAsk' ? { permissionMode: 'dontAsk' as const } : {}),
        configHome: await tempDir(), confirm: async (q) => { 被问.push(q); return true },
      })
      try {
        return await dispatchExecute(s.decision, { toolCallId: `g-${档}`, toolName: 'bash', input: { command: 'echo hi' }, meta: { shell: true, readOnly: false } as never }, async () => ({ kind: 'success', output: 'ran' }))
      } finally {
        await s.assembly.close()
        await s.decision.fiber.dispose()
      }
    }
    try {
      const 严 = await 跑一发('dontAsk')
      expect(严.kind, 'dontAsk：Guardian 拿不准 ⇒ 没有通道 ⇒ 即拒（fail-closed）').toBe('error')
      expect(被问, 'dontAsk 下 Guardian 一次都不该问').toEqual([])

      被问.length = 0
      const 对照 = await 跑一发('workspace')
      expect(被问, '对照档：Guardian 的 review 真的会问一句').toHaveLength(1)
      expect(对照.kind, '问了并允许 ⇒ 真执行').toBe('success')
    } finally {
      服务.close()
    }
  })
})
