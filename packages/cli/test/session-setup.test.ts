import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SESSION_COMPACT_BUDGET } from '@daluo/core'
import { loadSettingsSync, saveSettings, setSetting, SETTING_PRICING_MODELS } from '@daluo/core/internal'
import { createConfirmChannel, dangerModeFromEnv, pluginLoadDeadlineMsFromEnv, setupSession } from '../src/cli-shared.ts'

/**
 * run/tui 会话装配（spec/agent-complete.md G4）：三入口装配曾各自内联而漂移——
 * escalate 工具只在 chat 注册，run/tui 在低档 profile 下 ask 类动作永远无法升级。
 * 本测试锁死「低档 profile + 有确认通道 → escalate 可见」这条不变量。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-setup-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const ENV = { DALUO_LLM_API_KEY: 'k', DALUO_LLM_BASE_URL: 'https://x/v1', DALUO_LLM_MODEL: 'm' }

describe('定价表随会话带出（spec/pricing.md，G7-31）', () => {
  it('★ `configHome` 里的 `pricing.models` → `s.pricing`（成本预算的装配面）；没配 ⇒ undefined', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const f = join(configHome, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PRICING_MODELS, { m: { promptPerMillion: 1, completionPerMillion: 2 } }))

    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome })
    expect(s.pricing, 'runner 拿到的定价表就是这份（不是各入口另读一份）').toEqual({
      currency: 'USD',
      models: { m: { promptPerMillion: 1, completionPerMillion: 2 } },
    })
    await s.assembly.close()
    await s.decision.fiber.dispose()

    const s2 = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: await tempDir() })
    expect(s2.pricing).toBeUndefined()
    await s2.assembly.close()
    await s2.decision.fiber.dispose()
  })
})

describe('插件加载超时旋钮（G9-07）', () => {
  it('★ 缺省 10s、`0` = 关闭、超上限/坏值 **fail loud**（不悄悄落回缺省）', () => {
    expect(pluginLoadDeadlineMsFromEnv({}), '缺省 10s').toBe(10_000)
    expect(pluginLoadDeadlineMsFromEnv({ DALUO_PLUGIN_LOAD_TIMEOUT_MS: '' }), '空串视作没设').toBe(10_000)
    expect(pluginLoadDeadlineMsFromEnv({ DALUO_PLUGIN_LOAD_TIMEOUT_MS: '0' }), '0 = 关闭').toBe(0)
    expect(pluginLoadDeadlineMsFromEnv({ DALUO_PLUGIN_LOAD_TIMEOUT_MS: '250' })).toBe(250)
    expect(pluginLoadDeadlineMsFromEnv({ DALUO_PLUGIN_LOAD_TIMEOUT_MS: '300000' }), '正好上限 ⇒ 放行').toBe(300_000)
    for (const bad of ['-1', '1.5', 'abc', '300001']) {
      expect(() => pluginLoadDeadlineMsFromEnv({ DALUO_PLUGIN_LOAD_TIMEOUT_MS: bad }), bad).toThrow(/DALUO_PLUGIN_LOAD_TIMEOUT_MS/)
    }
  })
})

describe('createConfirmChannel（确认通道）', () => {
  it('非 tty → undefined（fail-safe：无通道则 ask 动作拒）', () => {
    expect(createConfirmChannel({ isTTY: false })).toBeUndefined()
  })

  it('tty → 返回通道；y/yes 放行', async () => {
    const answers = ['y']
    const c = createConfirmChannel({ isTTY: true, question: async () => answers.shift() ?? '' })
    expect(c).toBeDefined()
    expect(await c!('是否执行？')).toBe(true)
  })

  it('空/其他输入 → 拒绝（fail-safe 偏拒）', async () => {
    const answers = ['', 'maybe', 'n']
    const c = createConfirmChannel({ isTTY: true, question: async () => answers.shift() ?? '' })
    expect(await c!('q')).toBe(false) // 空 → 拒
    expect(await c!('q')).toBe(false) // 无法识别 → 拒
  })

  it('重新提问直到有效输入（同 chat 语义）', async () => {
    const answers = ['maybe', 'Y']
    const q = vi.fn(async () => answers.shift() ?? '')
    const c = createConfirmChannel({ isTTY: true, question: q })
    expect(await c!('q')).toBe(true)
    expect(q).toHaveBeenCalledTimes(2) // 第一次无法识别 → 再问
  })

  it('问答抛错（EOF）→ 拒（不炸）', async () => {
    const c = createConfirmChannel({ isTTY: true, question: async () => { throw new Error('EOF') } })
    expect(await c!('q')).toBe(false)
  })
})

describe('setupSession 装配（G4 防再犯）', () => {
  it('低档 profile（workspace）+ 确认通道 → escalate 工具可见', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'workspace' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.escalation).toBeDefined() // 低档才需要升级能力
        // **钉真正交给 runner 的那份**（chat.ts/run.ts 用的是 `s.tools`）：此前这里断言的是
    // `s.assembly.tools`，而那个工具被 push 在合并**之后** ⇒ 只有 assembly 那份有它、交出去的没有，
    // 判据因此一直绿着（R24 顺带修的那处既有缺陷）。
    expect(s.tools.map((t) => t.name)).toContain('escalate')
    expect(s.assembly.tools.map((t) => t.name), '两份都要有（R24 后 assembly 那份也是合并结果）').toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('低档 profile 但无确认通道 → 不注册 escalate（无通道=模型不可见，免空转）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 's1' })
    expect(s.escalation).toBeDefined()
    expect(s.tools.map((t) => t.name)).not.toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('danger-full → 无 escalation、无 escalate 工具（已是最高档，无需升级）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'danger-full' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.escalation).toBeUndefined()
    expect(s.tools.map((t) => t.name)).not.toContain('escalate')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('装配基础工具与记忆工具（回归：抽取后不丢工具）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1' })
    const names = s.assembly.tools.map((t) => t.name)
    for (const expected of ['read_file', 'write_file', 'bash', 'edit', 'remember', 'recall', 'session_search']) {
      expect(names).toContain(expected)
    }
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('profile 经 getProfile 生效（escalation 提升后 policy 读到新档）', async () => {
    const cwd = await tempDir()
    const s = await setupSession({
      cwd,
      env: { ...ENV, DALUO_PROFILE: 'read-only' },
      sessionId: 's1',
      confirm: async () => true,
    })
    expect(s.profile).toBe('read-only')
    s.escalation!.escalate('workspace') // 运行时升级
    expect(s.getProfile()).toBe('workspace') // policy 消费的 getProfile 反映新档
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })
})

/**
 * **运行时环境 != LLM 环境**（2026-09-13 真跑发现）。
 *
 * 此前 `setupSession` 把 `resolveLlmEnv()` 的产物（**只有 5 个 LLM 键**）当成整个 `env`，
 * 于是 `DALUO_PROFILE` 等非 LLM 配置被静默丢弃：`DALUO_PROFILE=workspace daluo run ...`
 * 实际仍跑在缺省的 `danger-full` 上——**安全档位形同虚设**（真跑时我据此以为拒绝熔断坏了：
 * 三次探针都没触发拒绝，查了半天才发现是档位没生效）。项目 `.env` 里的非 LLM 配置同样失效，
 * 而 `trust.ts` 明写「项目 `.env` 可设 `DALUO_PROFILE` 等配置」。
 */
describe('运行时环境：process.env 与项目 .env 的非 LLM 配置必须生效', () => {
  const original = process.env.DALUO_PROFILE
  afterEach(() => {
    if (original === undefined) delete process.env.DALUO_PROFILE
    else process.env.DALUO_PROFILE = original
  })

  it('★ process.env.DALUO_PROFILE 生效（此前被忽略 → 仍是最宽的 danger-full）', async () => {
    process.env.DALUO_PROFILE = 'workspace'
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: cwd })
    expect(s.profile).toBe('workspace')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('★ 项目 .env 里的非 LLM 配置生效', async () => {
    delete process.env.DALUO_PROFILE
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_PROFILE=read-only\n', 'utf8')
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: cwd })
    expect(s.profile).toBe('read-only')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })

  it('优先级：input.env > process.env > 项目 .env', async () => {
    process.env.DALUO_PROFILE = 'workspace'
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_PROFILE=read-only\n', 'utf8')
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'danger-full' }, sessionId: 's1', configHome: cwd })
    expect(s.profile).toBe('danger-full')
    await s.assembly.close()
    await s.decision.fiber.dispose()
  })
})

/**
 * 长会话压缩预算**五入口统一**（spec/compaction.md 演进节）。
 *
 * 缺口（实读）：`chat.ts` 与 `server.ts` 各写一份字面量，而 `run.ts`/`tui.ts`/`mcp-agent.ts`
 * **三处一个都没有**——`daluo run`（跑大项目最自然的入口）没有主动压缩，只能撞溢出恢复，
 * 而那条路的熔断是 fail-loud throw。
 */
// 每条都显式 `configHome: await tempDir()`：凭证链是「process.env > 用户配置 > 项目 .env」，
// 不隔离就会读到**跑测试那台机器上**的 `~/.config/daluo/config.json`（本机声明了 1M 窗口 ⇒
// 「未声明窗口兜底 128k」那条实测 1_000_000 红）。判据不该依赖谁的开发机配了什么。
describe('压缩预算：CLI 三入口经 setupSession 同源装配', () => {
  it('★ setupSession 返回产品缺省压缩预算（run/tui/chat 共用；此前一个都没有）', async () => {
    const s = await setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome: await tempDir() })
    // 具体数值由常量自身的测试负责（单源）；这里钉的是「三入口同源取它」这条契约。
    // （原先还硬写了一份 64_000/8 字面量——2026-09-15 活锁改判后它成了陈旧断言，删。）
    // `enableLlmSummary` 不在常量里（它是 env 旋钮，缺省规则摘要）：一并钉住，
    // 免得「产品缺省是什么」只活在实现里、判据看不见它。
    expect(s.compact).toEqual({ ...SESSION_COMPACT_BUDGET, enableLlmSummary: false })
    await s.assembly.close()
  })

  it('★ 客户声明的窗口经 setupSession 生效（provider 属性 → 压缩预算）', async () => {
    // 事故暴露的是「没有任何手段按模型调整预算」；窗口是 provider 属性，声明了就必须真的接到装配上
    const s = await setupSession({
      cwd: await tempDir(),
      sessionId: 's1',
      configHome: await tempDir(),
      env: { ...ENV, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000', DALUO_SESSION_KEEP_MESSAGES: '12' },
    })
    expect(s.compact).toEqual({ contextWindowTokens: 1_000_000, keepMessages: 12, keepTokens: 20_000, enableLlmSummary: false })
    await s.assembly.close()
  })

  it('★ DALUO_SESSION_LLM_SUMMARY=1 ⇒ 自动压缩改走 LLM 摘要（刀28 的产品入口；缺省规则摘要）', async () => {
    // 这条钉的是**入口真的接通了**：`enableLlmSummary` 原先 core 里就有、`request-step` 也认它，
    // 但没有任何产品入口设置它（spec/compaction.md 的 G1-15 缺口）⇒ 五个入口的自动压缩全走规则摘要。
    const 关 = await setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome: await tempDir() })
    expect(关.compact.enableLlmSummary, '缺省关：多一次不进成本账的 LLM 调用').toBe(false)
    await 关.assembly.close()
    const 开 = await setupSession({
      cwd: await tempDir(),
      sessionId: 's2',
      configHome: await tempDir(),
      env: { ...ENV, DALUO_SESSION_LLM_SUMMARY: '1' },
    })
    expect(开.compact.enableLlmSummary).toBe(true)
    await 开.assembly.close()
    // 非法值 fail loud（与 KEEP_* 同口径）：写错了不许静默按「关」跑
    await expect(setupSession({
      cwd: await tempDir(),
      sessionId: 's3',
      configHome: await tempDir(),
      env: { ...ENV, DALUO_SESSION_LLM_SUMMARY: 'yes' },
    })).rejects.toThrow(/DALUO_SESSION_LLM_SUMMARY/)
  })

  it('★ 自动标题开关同源（`G3-41`）：缺省关；`DALUO_SESSION_AUTO_TITLE=1` 才开', async () => {
    const 关 = await setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome: await tempDir() })
    expect(关.autoTitle, '缺省关：它多一次 LLM 调用').toBe(false)
    await 关.assembly.close()
    const 开 = await setupSession({ cwd: await tempDir(), sessionId: 's2', env: { ...ENV, DALUO_SESSION_AUTO_TITLE: '1' }, configHome: await tempDir() })
    expect(开.autoTitle).toBe(true)
    await 开.assembly.close()
  })

  it('对照：未声明窗口 → 按保守兜底（128k），不是替客户猜一个值', async () => {
    const s = await setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome: await tempDir() })
    expect(s.compact.contextWindowTokens).toBe(128_000)
    await s.assembly.close()
  })
})

/**
 * 危险模式（`DALUO_DANGER=1`，刀57）：**不挂 Guardian + 权限档固定 danger-full**。
 *
 * 为什么这一刀值得钉：它动的是**安全面**，而且动法是「少一道门」。判据必须同时说清三件事——
 * ① 缺省那道门**还在**（Guardian 是默认挂的，不是被我悄悄关掉了）；
 * ② 开关打开时**两道一起放开**（只关审查、档位停在工作区档的话，副作用动作照样 ask，等于没开）；
 * ③ 打开时**出言**（改安全面不能静悄悄生效，同 `spec/plugin-system.md` 决策 7）。
 */
describe('危险模式（DALUO_DANGER，刀57）', () => {
  it('解析：`1/true/on/yes` 开，其余（含未设/空串/别的字）关', () => {
    for (const 开 of ['1', 'true', 'on', 'yes', ' TRUE ']) expect(dangerModeFromEnv({ DALUO_DANGER: 开 }), 开).toBe(true)
    for (const 关 of [undefined, '', '0', 'false', 'off', 'no', 'y', '随便']) {
      expect(dangerModeFromEnv({ DALUO_DANGER: 关 }), String(关)).toBe(false)
    }
  })

  it('★ 缺省：Guardian **挂着**，权限档照 DALUO_PROFILE 走（这道门没被偷偷关掉）', async () => {
    const 行: string[] = []
    const s = await setupSession({
      cwd: await tempDir(),
      sessionId: 's1',
      env: { ...ENV, DALUO_PROFILE: 'workspace' },
      configHome: await tempDir(),
      pluginReport: (l) => 行.push(l),
    })
    try {
      expect(行.join('\n'), 'Guardian 是缺省挂的').toContain('guardian 已装载')
      expect(s.danger).toBe(false)
      expect(s.profile, '低档照配置生效').toBe('workspace')
      expect(行.join('\n'), '没开危险模式就不该出现那行提醒').not.toMatch(/危险模式/)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 运行中开关（刀62）：setDanger 之后 getProfile 立刻跟着变，Guardian 由「挂着的」变成「绕过」', async () => {
    const 行: string[] = []
    const s = await setupSession({
      cwd: await tempDir(),
      sessionId: 's1',
      env: { ...ENV, DALUO_PROFILE: 'read-only' }, // 启动时**不是**危险模式
      configHome: await tempDir(),
      pluginReport: (l) => 行.push(l),
    })
    try {
      expect(s.isDanger(), '初值来自 env（没设 ⇒ 关）').toBe(false)
      expect(s.getProfile(), '档位照 DALUO_PROFILE').toBe('read-only')
      s.setDanger(true)
      expect(s.isDanger(), '开关真的拨了（不是只改了个显示值）').toBe(true)
      expect(s.getProfile(), '★ 档位立刻拉平到 danger-full——只关审查、档位不动就是半开').toBe('danger-full')
      s.setDanger(false)
      expect(s.getProfile(), '★ 关回来要落回环境里那份档位（不是停在 danger-full）').toBe('read-only')
      // 启动时关 ⇒ guardian 是**挂着的**（刀62 起不再「摘掉」，而是被 enabled 回调绕过——
      // 摘不掉的 listener 不该假装被摘掉了；`/status` 与插件汇报据此还能说清「它在，只是不跑」）
      expect(行.join('\n'), '启动时不是危险模式 ⇒ guardian 照常装载').toContain('guardian 已装载')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ DALUO_DANGER=1：不挂 Guardian、低档也被拉平到 danger-full、且**出声**', async () => {
    const 行: string[] = []
    const s = await setupSession({
      cwd: await tempDir(),
      sessionId: 's1',
      env: { ...ENV, DALUO_PROFILE: 'read-only', DALUO_DANGER: '1' },
      configHome: await tempDir(),
      pluginReport: (l) => 行.push(l),
    })
    try {
      expect(行.join('\n'), '★ 一道门少掉了：不装 Guardian').not.toContain('guardian 已装载')
      expect(s.danger).toBe(true)
      expect(s.profile, '★ 另一道也放开：档位被强制拉到最宽（只关审查、档位不动 = 半开）').toBe('danger-full')
      expect(s.escalation, 'danger-full 无档可升，不需要升级器').toBeUndefined()
      expect(行.join('\n'), '★ 改安全面必须出声').toMatch(/危险模式（DALUO_DANGER=1）/)
      expect(行.join('\n'), '说清还留着什么，别让人以为「什么都不设防」').toMatch(/policy 硬墙/)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})
