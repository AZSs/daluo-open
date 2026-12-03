import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AgentRunner, EventLog, LlmClient, SESSION_COMPACT_BUDGET } from '@daluo/core'
import { loadSettingsSync, saveSettings, setSetting, SETTING_PERMISSION_RULES, SETTING_PERMISSION_READ_ONLY_PROGRAMS, SETTING_PRICING_MODELS, 解析权限规则, 自证概览, type PermissionRule } from '@daluo/core/internal'
import { createConfirmChannel, dangerModeFromEnv, pluginLoadDeadlineMsFromEnv, setupSession } from '../src/cli-shared.ts'
import { loadCliAgentProfile } from '../src/agent-profile.ts'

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
  // 装配会跑一次孤儿收尸（往 `<cwd>/.daluo/` 写账本，原子写会短暂出现 tmp 文件）⇒
  // `rm -r` 可能在列完目录后撞上新条目（ENOTEMPTY）。`maxRetries` 正是为这种竞态准备的。
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })))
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

describe('--agent 装配（spec/cli-agent.md）', () => {
  it('setSession 应用档模型/工具/技能/正文/子代理（给三入口同一份）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'work.md'), '---\nmodel: pmodel\ntools: [read]\nskills: []\nmcp: []\nsubagents: []\n---\nAGENT_MARK\n')
    const agent = loadCliAgentProfile('work', { cwd, env: ENV, configHome })
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome, agent })
    try {
      expect(s.llm.model).toBe('pmodel')
      expect(s.tools.map((t) => t.name)).toEqual(['read'])
      expect(s.agentPrompt).toContain('AGENT_MARK')
      expect(s.agentSkillAllowlist).toEqual([])
      expect(s.agentSubagentRoles).toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('[AC-7] ★ CLI 能按命名空间选中插件 agent', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const 包 = join(configHome, 'plugins', 'p')
    await mkdir(join(包, '.claude-plugin'), { recursive: true })
    await mkdir(join(包, 'agents'), { recursive: true })
    await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
    await writeFile(join(包, 'agents', 'helper.md'), '---\ntools: [read]\n---\nPLUGIN_CLI_MARK\n', 'utf8')
    const agent = loadCliAgentProfile('p:helper', { cwd, env: ENV, configHome })
    expect(agent.name).toBe('p:helper')
    expect(agent.scope).toBe('plugin')
    expect(agent.prompt).toContain('PLUGIN_CLI_MARK')
  })

  it('未知档名 → CliUsageError 且带可用清单', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await mkdir(join(cwd, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(cwd, '.daluo', 'agents', 'work.md'), '---\n---\nX\n')
    expect(() => loadCliAgentProfile('ghost', { cwd, env: ENV, configHome })).toThrow(/--agent ghost 加载失败.*可用：work/s)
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
    for (const expected of ['read', 'write', 'bash', 'edit', 'remember', 'recall', 'session_search']) {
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
    // `enableLlmSummary` 不在常量里（它是 env/设置旋钮，**缺省 LLM 摘要**，P0-3）：一并钉住，
    // 免得「产品缺省是什么」只活在实现里、判据看不见它。
    expect(s.compact).toEqual({ ...SESSION_COMPACT_BUDGET, enableLlmSummary: true })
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
    // 期望值写全返回面（`P1-29`：`reserveOutputTokens` / `bufferTokens` 曾经没被交出去，
    // 于是「阈值可配」只对库调用方成立、产品入口一律写死）
    expect(s.compact).toEqual({
      contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
      keepMessages: 12, keepTokens: 20_000, enableLlmSummary: true,
    })
    await s.assembly.close()
  })

  it('★ 自动压缩缺省走 LLM 摘要（P0-3）；DALUO_SESSION_LLM_SUMMARY=0 才退回规则摘要', async () => {
    // 这条钉的是**入口真的接通了**：`enableLlmSummary` 原先 core 里就有、`request-step` 也认它，
    // 但没有任何产品入口设置它（spec/compaction.md 的 G1-15 缺口）⇒ 五个入口的自动压缩全走规则摘要。
    const 缺省 = await setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome: await tempDir() })
    expect(缺省.compact.enableLlmSummary, '缺省开（P0-3）').toBe(true)
    const 关 = await setupSession({
      cwd: await tempDir(),
      sessionId: 's0',
      configHome: await tempDir(),
      env: { ...ENV, DALUO_SESSION_LLM_SUMMARY: '0' },
    })
    expect(关.compact.enableLlmSummary, '=0 退回规则摘要').toBe(false)
    await 关.assembly.close()
    await 缺省.assembly.close()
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

  /**
   * 设置面（`P1-29` 第二批）：五个旋钮此前只有 env，而 env 是**进程级**的——压缩该是项目级的。
   * 这几条钉的是**装配层真的把设置递进去了**（core 的判据只证明函数认这个参数；
   * 「读了却没用上」正是这一类改造最常见的假绿）。
   */
  it('★ 设置里的 `compaction.*` 穿过装配生效，且**压过** env（设置 > env）', async () => {
    const configHome = await tempDir()
    const f = join(configHome, 'settings.json')
    let 设置 = loadSettingsSync(f)
    for (const [键, 值] of [
      ['compaction.keepMessages', 12],
      ['compaction.keepTokens', 5_000],
      ['compaction.reserveOutputTokens', 8_000],
      ['compaction.bufferTokens', 0],
      ['compaction.llmSummary', 'on'],
    ] as const) 设置 = setSetting(设置, 键, 值)
    await saveSettings(f, 设置)

    const s = await setupSession({
      cwd: await tempDir(),
      sessionId: 's1',
      configHome,
      // env 同时给两个**不同的**值：设置赢，否则「我在设置里设了」不成立
      env: { ...ENV, DALUO_SESSION_KEEP_MESSAGES: '8', DALUO_SESSION_LLM_SUMMARY: '0' },
    })
    expect(s.compact.keepMessages, '设置 12 压过 env 8').toBe(12)
    expect(s.compact.keepTokens).toBe(5_000)
    expect(s.compact.reserveOutputTokens).toBe(8_000)
    expect(s.compact.bufferTokens).toBe(0)
    expect(s.compact.enableLlmSummary, '设置 on 压过 env 0').toBe(true)
    await s.assembly.close()
  })

  it('★ 设置里的坏值在装配期 fail loud 并点名设置键（不静默回缺省）', async () => {
    const configHome = await tempDir()
    const f = join(configHome, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), 'compaction.keepMessages', 2))
    await expect(setupSession({ cwd: await tempDir(), sessionId: 's1', env: ENV, configHome }))
      .rejects.toThrow(/compaction\.keepMessages/)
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

/**
 * **显式加只读根**（刀64，`/allow-dir`）：`readRoots()` 列出当下可读的那几份，`allowReadRoot` 加一个。
 *
 * 上游两家都有这件事（claudecode 的 `/add-dir`、opencode 的 `external_directory`），而本仓此前
 * 只有一条出路：重启并改 `DALUO_SKILL_ROOTS`。真实现场是那句「仍被拒（路径在允许工作目录之外）」。
 *
 * 判据钉两件**真值**（不是「函数被调用了」）：
 * ① 加之前跨根读**不静默放行**（policy 问一句；没人可问就拒）；
 * ② 加之后**同一个读真放行**、而**写仍旧拒**——「只加读」这句话得能验，否则它就是一句文案。
 */
describe('显式加只读根（刀64 /allow-dir）', () => {
  /** 假 LLM：只发一次指定的工具调用，然后收尾。 */
  function 发一次(toolName: string, args: Record<string, unknown>): LlmClient {
    let n = 0
    const fetchMock = (async () => {
      n += 1
      const message = n === 1
        ? {
            role: 'assistant', content: '动手',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }],
          }
        : { role: 'assistant', content: '完了' }
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
  }

  /** 跑一轮，返回工具结果的 output（error 或文件内容都在里面）。 */
  async function 跑一轮(
    s: Awaited<ReturnType<typeof setupSession>>,
    cwd: string,
    path: string,
    askUser?: (q: string) => Promise<boolean>,
    toolName = 'read',
  ): Promise<{ output: unknown; 问题: string[] }> {
    const 问题: string[] = []
    const logFile = join(await tempDir(), 's.jsonl')
    const args = toolName === 'read' ? { path } : { path, content: 'x\n' }
    await new AgentRunner().run({
      prompt: '动手', sessionId: 's1', logFile, llm: 发一次(toolName, args),
      decision: s.decision, tools: [...s.tools],
      ...(askUser === undefined ? {} : { askUser: async (q: string) => { 问题.push(q); return askUser(q) } }),
      requireGoalCompletion: false,
      requireVerifiedCompletion: false,
    })
    const log = await EventLog.restore(logFile)
    const e = log.snapshot().find((ev) => ev.type === 'tool/result')
    return { output: e?.type === 'tool/result' ? e.output : undefined, 问题 }
  }

  it('★ 加之前跨根读要问（问句说明它在工作目录之外）；加之后**真放行**，且写仍旧拒', async () => {
    const cwd = await tempDir()
    const 外部 = await tempDir()
    const 目标 = join(外部, 'note.txt')
    await writeFile(目标, 'OUTSIDE\n', 'utf8')
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'workspace' }, sessionId: 's1', configHome: await tempDir() })
    try {
      // ① 加之前：有人可问 ⇒ 问一句；问句必须点明「工作目录之外」与那条绝对路径
      const 前 = await 跑一轮(s, cwd, 目标, async () => false)
      expect(前.问题, '跨根读此前是硬拒，刀60 起改成问一句').toHaveLength(1)
      expect(前.问题[0]).toContain('工作目录之外')
      expect(前.问题[0]).toContain(目标)
      expect(JSON.stringify(前.output), '拒绝 ⇒ 没读到内容').not.toContain('OUTSIDE')

      // ② 加进去（只本会话）：列表里看得见，且**下一个 dispatch 就生效**（不重装配、不重启）
      const r = await s.allowReadRoot(外部)
      expect(r.文件, '没要 --save 就不该写设置').toBeUndefined()
      expect(s.readRoots(), '新加的在列表里').toContain(外部)
      const 后 = await 跑一轮(s, cwd, 目标, async () => { throw new Error('不该问了') })
      expect(后.问题, '★ 加进来之后不该再问（它现在在可及根里）').toEqual([])
      expect(JSON.stringify(后.output), '★ 真读到了内容').toContain('OUTSIDE')

      // ③ 「只加读」得能验：同一个目录**写**仍是硬墙（真跑一次写，不是读 policy 的返回值）
      const 写目标 = join(外部, 'x.txt')
      const 写 = await 跑一轮(s, cwd, 写目标, async () => { throw new Error('写跨根不该问，直接拒') }, 'write')
      expect(JSON.stringify(写.output), '★ 写跨出去仍是硬墙：只加了读').toContain('工作目录之外')
      expect(写.问题, '写跨根是硬墙，不问').toEqual([])
      await expect(readFile(写目标, 'utf8'), '★ 一个字节都没写').rejects.toThrow()
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('路径校验如实报错（相对路径 / 不存在 / 不是目录），且**列表不动**', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: await tempDir() })
    try {
      const 前 = s.readRoots()
      await expect(s.allowReadRoot('relative/dir')).rejects.toThrow(/绝对路径/)
      await expect(s.allowReadRoot(join(cwd, '不存在'))).rejects.toThrow(/不存在/)
      const 文件 = join(cwd, 'f.txt')
      await writeFile(文件, 'x', 'utf8')
      await expect(s.allowReadRoot(文件)).rejects.toThrow(/不是目录/)
      expect(s.readRoots(), '失败不该留下半个条目').toEqual(前)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ `--save` 写进设置 `permission.readRoots`，且**下一个会话**起手就带着它', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      const r = await s.allowReadRoot(外部, { 保存: true })
      expect(r.保存).toBe(true)
      expect(r.文件, '回执要说清写到哪个文件').toBe(join(home, 'settings.json'))
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(盘.values['permission.readRoots'], '设置里只放用户加的那份').toEqual([外部])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
    // 新会话：起手那份可读根里就有它（这才是「持久」的意思）
    const s2 = await setupSession({ cwd, env: ENV, sessionId: 's2', configHome: home })
    try {
      expect(s2.readRoots(), '★ 跨会话有效').toContain(外部)
    } finally {
      await s2.assembly.close()
      await s2.decision.fiber.dispose()
    }
  })

  it('技能根（DALUO_SKILL_ROOTS）与设置里那份合并在同一份列表里（来源不同，可及范围同一条）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 技能 = await tempDir()
    const 加的 = await tempDir()
    await saveSettings(join(home, 'settings.json'), setSetting(loadSettingsSync(join(home, 'settings.json')), 'permission.readRoots', [加的]))
    const s = await setupSession({
      cwd, env: { ...ENV, DALUO_SKILL_ROOTS: 技能 }, sessionId: 's1', configHome: home,
    })
    try {
      expect(s.readRoots()).toEqual(expect.arrayContaining([技能, 加的]))
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  /**
   * **撤掉一个可读根**（刀71，`/allow-dir rm <序号>`）：刀64 只能加，加错了没有出路。
   *
   * 判据钉的是**真值**而不是「函数被调用了」：
   * ① 删之前真读得到，删之后**同一个读重新问人**（内存那份就是 policy 读的那份，不是壳里一个影子副本）；
   * ② 来自设置的那条**盘上也少了**，且**新会话**起手不再带它（这才是「真删了」）；
   * ③ 技能根那份删得掉，但**新会话又回来**——回执里那句「改 env 才彻底」得能验。
   */
  it('★ 删掉一个可读根 ⇒ 同一个会话里读那里**重新问人**，设置里也删了、新会话不再带它', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const 目标 = join(外部, 'note.txt')
    await writeFile(目标, 'OUTSIDE\n', 'utf8')
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'workspace' }, sessionId: 's1', configHome: home })
    try {
      await s.allowReadRoot(外部, { 保存: true })
      const 读得到 = await 跑一轮(s, cwd, 目标, async () => { throw new Error('加进来之后不该问') })
      expect(JSON.stringify(读得到.output), '★ 前提：删之前真读得到').toContain('OUTSIDE')

      // 序号来自 `readRoots()` 那张表（1-based）⇒ `rm 1` 就是下标 0
      expect(s.readRoots()[0]).toBe(外部)
      const r = await s.removeReadRoot(0)
      expect(r.dir).toBe(外部)
      expect(r.from).toEqual(expect.arrayContaining(['setting', 'session']))
      expect(r.设置已删, '★ 来自设置的那条要连盘一起删').toBe(true)
      expect(s.readRoots(), '★ 内存那份立刻少了它（policy 读的就是这个数组）').not.toContain(外部)
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(盘.values['permission.readRoots'], '★ 盘上也没了').toEqual([])

      const 后 = await 跑一轮(s, cwd, 目标, async () => false)
      expect(后.问题, '★ 删掉之后读那里重新问人（不是解个缓存，是收回授权）').toHaveLength(1)
      expect(JSON.stringify(后.output), '没读到内容').not.toContain('OUTSIDE')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
    // 新会话：设置里已经没有它了
    const s2 = await setupSession({ cwd, env: ENV, sessionId: 's2', configHome: home })
    try {
      expect(s2.readRoots(), '★ 跨会话也不再带它').not.toContain(外部)
    } finally {
      await s2.assembly.close()
      await s2.decision.fiber.dispose()
    }
  })

  it('★ 来源分得清（env / 设置 / 本会话）；删技能根那份**新会话又回来**——「改 env 才彻底」得能验', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 技能 = await tempDir()
    const 设置里 = await tempDir()
    await saveSettings(join(home, 'settings.json'), setSetting(loadSettingsSync(join(home, 'settings.json')), 'permission.readRoots', [设置里]))
    const 本会话 = await tempDir()
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_SKILL_ROOTS: 技能 }, sessionId: 's1', configHome: home })
    try {
      await s.allowReadRoot(本会话)
      const 明细 = s.readRootsWithSource()
      expect(明细.map((e) => e.from), '★ 顺序与 `readRoots()` 一致，来源各自标出').toEqual([['env'], ['setting'], ['session']])
      expect(明细.map((e) => e.dir), '顺序与 readRoots 完全一致').toEqual(s.readRoots())

      const 删设置 = await s.removeReadRoot(1)
      expect(删设置.设置已删).toBe(true)
      expect(删设置.from, '这条只来自设置').toEqual(['setting'])
      // 本会话那条：删了不该动设置文件
      const 删会话 = await s.removeReadRoot(s.readRoots().indexOf(本会话))
      expect(删会话.设置已删, '★ 不在设置里的那条，别去写盘').toBe(false)
      expect(loadSettingsSync(join(home, 'settings.json')).values['permission.readRoots'], '盘上只有原来那条被删').toEqual([])
      // 技能根：内存删得掉
      const 删技能 = await s.removeReadRoot(0)
      expect(删技能.from).toEqual(['env'])
      expect(删技能.设置已删, '技能根不该被写进用户设置，也就没有「删盘」这回事').toBe(false)
      expect(s.readRoots(), '★ 本会话里真的空了').toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
    // 但下一次启动：技能根**又回来**了（所以回执必须说「改 DALUO_SKILL_ROOTS 才彻底」）
    const s2 = await setupSession({ cwd, env: { ...ENV, DALUO_SKILL_ROOTS: 技能 }, sessionId: 's2', configHome: home })
    try {
      expect(s2.readRoots(), '★ env 那份删不掉：新会话照旧带着').toContain(技能)
      expect(s2.readRootsWithSource()[0]?.from).toEqual(['env'])
    } finally {
      await s2.assembly.close()
      await s2.decision.fiber.dispose()
    }
  })

  it('删可读根越界 ⇒ 抛错（带现有条数）且**列表一个都不动**', async () => {
    const cwd = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: await tempDir() })
    try {
      const 前 = s.readRoots()
      await expect(s.removeReadRoot(0)).rejects.toThrow(/没有第 1 个可读根/)
      await expect(s.removeReadRoot(-1)).rejects.toThrow(/没有第 0 个可读根/)
      expect(s.readRoots(), '★ 失败不该删掉任何一条').toEqual(前)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 手改过设置文件时**按内容删**（盘上的顺序与内存不同也对得上）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 甲 = await tempDir()
    const 乙 = await tempDir()
    const 设置路径 = join(home, 'settings.json')
    await saveSettings(设置路径, setSetting(loadSettingsSync(设置路径), 'permission.readRoots', [甲, 乙]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      // 用户手改：把顺序倒过来，并另加一条（装配时那份快照已经过期）
      const 丙 = await tempDir()
      await saveSettings(设置路径, setSetting(loadSettingsSync(设置路径), 'permission.readRoots', [丙, 乙, 甲]))
      const 号 = s.readRoots().indexOf(乙)
      const r = await s.removeReadRoot(号)
      expect(r.设置已删).toBe(true)
      expect(loadSettingsSync(设置路径).values['permission.readRoots'], '★ 删的是内容，不是下标：丙与甲都还在').toEqual([丙, 甲])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/** 假 LLM（两个「规则表」判据共用：刀66 读侧 / 刀67b 写侧）：只发一次指定的工具调用，然后收尾。 */
function 发一次(toolName: string, args: Record<string, unknown>): LlmClient {
  let n = 0
  const fetchMock = (async () => {
    n += 1
    const message = n === 1
      ? {
          role: 'assistant', content: '动手',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }],
        }
      : { role: 'assistant', content: '完了' }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: n === 1 ? 'tool_calls' : 'stop', message }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 跑一轮，返回工具结果与「问过什么」。`ask` 缺省 = 走到确认就当场红（证明没问）。 */
async function 跑一轮(
  s: Awaited<ReturnType<typeof setupSession>>,
  toolName: string,
  args: Record<string, unknown>,
  ask?: (q: string) => Promise<boolean>,
): Promise<{ output: unknown; 问题: string[] }> {
  const 问题: string[] = []
  const logFile = join(await tempDir(), 's.jsonl')
  await new AgentRunner().run({
    prompt: '动手', sessionId: 's1', logFile, llm: 发一次(toolName, args),
    decision: s.decision, tools: [...s.tools],
    ...(ask === undefined ? {} : { askUser: async (q: string) => { 问题.push(q); return ask(q) } }),
    requireGoalCompletion: false,
    requireVerifiedCompletion: false,
  })
  const log = await EventLog.restore(logFile)
  const e = log.snapshot().find((ev) => ev.type === 'tool/result')
  return { output: e?.type === 'tool/result' ? e.output : undefined, 问题 }
}

/**
 * **用户权限规则表**（刀66，`spec/permission-response.md` 演进）：设置里的 `permission.rules`
 * 一路走到 policy（装配 → 每次 dispatch），手写就有用、不必等某个按钮。
 *
 * 判据钉**真值三层**：① 设置里的规则真的被读出并接进 policy；② 它真改变了执行结果
 * （文件真写了 / 真拒了）；③ 坏值丢掉之后**好项照常生效**（手改坏的设置不该让产品变哑）。
 */
describe('用户权限规则表（刀66 permission.rules）', () => {
  /** 把规则写进 `configHome/settings.json`（与 `--save` 落的是同一个键）。 */
  async function 写规则(home: string, rules: unknown): Promise<void> {
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, rules))
  }

  it('★ 写一条 allow 规则 ⇒ 跨根读**不再问、真读到内容**；同一条路没有规则时照问', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const 目标 = join(外部, 'note.txt')
    await writeFile(目标, 'OUTSIDE\n', 'utf8')
    /**
     * 判据挑**跨根读**而不是「文件写」，是因为后者放行之后还会过 Guardian（一次 LLM 审查）：
     * 本测试的假 LLM 只喂给 runner，Guardian 会走真网络并 fail-closed —— 那时红的是网络，
     * 不是规则。读到内容已经把「设置 → 装配 → policy → 真执行」这条链走完了。
     */
    // ① 对照组：没写规则 ⇒ 问一句、拒绝后没读到
    const s0 = await setupSession({ cwd, env: ENV, sessionId: 's0', configHome: home })
    try {
      const r = await 跑一轮(s0, 'read', { path: 目标 }, async () => false)
      expect(r.问题, '跨根读本来要问').toHaveLength(1)
      expect(JSON.stringify(r.output), '拒绝 ⇒ 没读到内容').not.toContain('OUTSIDE')
    } finally {
      await s0.assembly.close()
      await s0.decision.fiber.dispose()
    }
    // ② 写规则 ⇒ 同一个动作不再问，且内容真的读到
    await 写规则(home, [{ action: 'allow', tool: 'read', prefix: 外部 }])
    const s1 = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      const r = await 跑一轮(s1, 'read', { path: 目标 }, async () => { throw new Error('命中规则就不该问') })
      expect(r.问题, '★ 规则接了没').toEqual([])
      expect(JSON.stringify(r.output), '★ 真读到了（不是「回了个 allow」）').toContain('OUTSIDE')
    } finally {
      await s1.assembly.close()
      await s1.decision.fiber.dispose()
    }
  })

  it('★ 写一条 deny 规则 ⇒ 真拒（理由说是哪条规则），且**一次都不问**、文件不存在', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 目标 = join(cwd, 'b.txt')
    await 写规则(home, [{ action: 'deny', tool: 'write' }])
    const s = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'danger-full' }, sessionId: 's1', configHome: home })
    try {
      // danger-full 平时全自动 ⇒ 这条判据顺带证明 deny 规则比「自动放行」更早
      const r = await 跑一轮(s, 'write', { path: 目标, content: 'x\n' }, async () => { throw new Error('不该问') })
      expect(r.问题).toEqual([])
      expect(JSON.stringify(r.output)).toContain('命中你的权限规则')
      await expect(readFile(目标, 'utf8')).rejects.toThrow()
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('手改坏的设置不炸：坏项丢掉、好项照常生效', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const 目标 = join(外部, 'd.txt')
    await writeFile(目标, 'STILL\n', 'utf8')
    await 写规则(home, ['oops', { action: 'permit', tool: 'read' }, { action: 'allow', tool: 'read', prefix: 外部 }])
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      const r = await 跑一轮(s, 'read', { path: 目标 }, async () => { throw new Error('不该问') })
      expect(r.问题).toEqual([])
      expect(JSON.stringify(r.output)).toContain('STILL')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * **「总是允许（写进设置）」的落盘口**（刀67b，`spec/permission-response.md` 演进）：
 * 确认条上那一档点了之后，装配方要**两件事一起做完**——内存那份立刻生效、盘上也真有。
 *
 * 这一层判的是装配方的责任，不是 UI：按钮有没有摆上屏、按键映射对不对由 `tui-prompt.test.ts`
 * 与真 pty e2e 管（`tui-interactive-e2e.test.ts` 的刀67b）。
 */
describe('persistPermissionRule（刀67b 写侧）', () => {
  const 规则 = (外部: string): PermissionRule => ({ action: 'allow', tool: 'read', prefix: 外部 })

  it('★ 写一条规则 ⇒ 盘上有它，且**同一个会话的下一轮不再问**（内存那份与 policy 是同一个数组）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 外部 = await tempDir()
    const 目标 = join(外部, 'n.txt')
    await writeFile(目标, 'WIRE\n', 'utf8')
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      // ① 动手之前：跨根读照问（对照组，证明后面的「不问」是这条规则带来的）
      const r0 = await 跑一轮(s, 'read', { path: 目标 }, async () => false)
      expect(r0.问题, '没有规则时本来要问').toHaveLength(1)

      // ② 落盘（= 用户点了「总是允许（写进设置）」）
      const 写 = await s.persistPermissionRule(规则(外部))
      expect(写.文件, '★ 要交回写到哪个文件（持久化必须可追溯）').toContain('settings.json')
      expect(写.已在).toBe(false)

      // ③ ★ 同一个会话里，下一次就不再问 —— 不需要重启、不需要重装配
      const r1 = await 跑一轮(s, 'read', { path: 目标 }, async () => { throw new Error('已写进规则，不该问') })
      expect(r1.问题, '★ 内存那份即时生效').toEqual([])
      expect(JSON.stringify(r1.output), '★ 真读到了').toContain('WIRE')

      // ④ 盘上也真有（跨会话的那一半）
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES])).toEqual([规则(外部)])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 同一条规则写两次：第二次 `已在` 为真、盘上不重复（幂等）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      expect((await s.persistPermissionRule(规则('/a/b'))).已在).toBe(false)
      expect((await s.persistPermissionRule(规则('/a/b'))).已在, '★ 幂等').toBe(true)
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES])).toHaveLength(1)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 写盘前**重新读**设置：用户手改的那些条目不会被装配时的旧快照覆盖', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    // 装配**之前**盘上就有一条（装配时读进 policy 的那份）
    const 手写: PermissionRule = { action: 'deny', tool: 'bash', prefix: 'rm' }
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [手写]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      // 装配**之后**用户又手改了一次（另一个终端里编辑）
      const 后加的: PermissionRule = { action: 'allow', tool: 'web_fetch' }
      await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [手写, 后加的]))
      await s.persistPermissionRule(规则('/x/y'))
      const 盘 = loadSettingsSync(f)
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES]), '★ 三条都在（没有把用户后加的那条冲掉）')
        .toEqual([手写, 后加的, 规则('/x/y')])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * **删一条权限规则**（刀69 `/permissions rm <序号>`，`spec/permission-response.md` 演进「刀69」）：
 * 与 `persistPermissionRule` 正好一对（那边加、这边减），判据也只盯两件必须同时成立的事。
 *
 * ① **内存那份**：policy 读的是同一个数组 ⇒ 删完**同一个会话的下一次调用**就照旧走确认
 *    （不删内存 ⇒ 用户以为删掉了，实际还在免问）；
 * ② **盘上那份**：按**内容**删（下标可能与内存不同——用户手改过设置文件时顺序/条数都对不上），
 *    且不碰别的条目（只删内存 ⇒ 重启之后它又回来了）。
 */
describe('removePermissionRule（刀69 /permissions rm）', () => {
  const 规则 = (外部: string): PermissionRule => ({ action: 'allow', tool: 'read', prefix: 外部 })

  it('★ 删一条 ⇒ 盘上没了，且**同一个会话的下一次调用重新问**（另一条仍在生效）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 甲 = await tempDir()
    const 乙 = await tempDir()
    await writeFile(join(甲, 'a.txt'), 'A\n', 'utf8')
    await writeFile(join(乙, 'b.txt'), 'B\n', 'utf8')
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      await s.persistPermissionRule(规则(甲))
      await s.persistPermissionRule(规则(乙))
      expect(s.permissionRules(), '两条都在（`/permissions` 列的就是这份）').toEqual([规则(甲), 规则(乙)])

      const 删 = await s.removePermissionRule(0)
      expect(删.移除, '回执要说清删了哪条').toEqual(规则(甲))
      expect(删.文件, '★ 落点要可追溯').toContain('settings.json')
      expect(s.permissionRules(), '★ 内存那份同步（policy 读同一个数组）').toEqual([规则(乙)])
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES]), '★ 盘上也只剩另一条').toEqual([规则(乙)])

      // ★ 删掉的那条：下一次调用重新问（改前这里是 0 条问题——规则还在免问）
      const 甲轮 = await 跑一轮(s, 'read', { path: join(甲, 'a.txt') }, async () => false)
      expect(甲轮.问题, '★ 删掉之后重新问').toHaveLength(1)
      // 对照：没删的那条照旧不问（证明「重新问」是删对了，不是把整张表清了）
      const 乙轮 = await 跑一轮(s, 'read', { path: join(乙, 'b.txt') }, async () => { throw new Error('另一条仍在生效，不该问') })
      expect(乙轮.问题).toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 盘上被手改过（顺序不同 + 多出一条）⇒ 按**内容**删对的那条，其余一条不丢', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const 手写: PermissionRule = { action: 'deny', tool: 'bash', prefix: 'rm' }
    const 后加的: PermissionRule = { action: 'allow', tool: 'web_fetch' }
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [规则('/in/memory')]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      // 用户在另一个终端里把顺序改了、又加了一条 ⇒ 盘上下标与内存（0 = `/in/memory`）已经对不上
      await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [后加的, 手写, 规则('/in/memory')]))
      await s.removePermissionRule(0)
      const 盘 = loadSettingsSync(f)
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES]), '★ 按内容删：手改的那两条都还在')
        .toEqual([后加的, 手写])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('序号越界 ⇒ 抛错，且内存与盘**一个都没动**（不许「回执说删了、实际没删」）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      await s.persistPermissionRule(规则('/only'))
      await expect(s.removePermissionRule(1)).rejects.toThrow(/没有第 2 条/)
      expect(s.permissionRules()).toEqual([规则('/only')])
      const 盘 = loadSettingsSync(join(home, 'settings.json'))
      expect(解析权限规则(盘.values[SETTING_PERMISSION_RULES])).toEqual([规则('/only')])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * **规则自证**（`P1-04`，2026-10-21）：设置里的规则可以自带 `examples`，装配层真跑一遍匹配器。
 *
 * 判据钉的是**接线**（core 那份判定在 `permission-rules.test.ts` 里已经钉过正负）：
 * ① `examples` 从设置活到 `permissionProofs()`（解析这一环没吃掉它）；
 * ② 判定用的**工具声明来自本次装配**——`bash` 认 shell 维度（拿 `{path}` 造事实会让正例红）、
 *    不在装配里的工具如实 skip（拿一张空表去查会让这一条变成「跳过」）；
 * ③ 删一条规则 ⇒ 自证表跟着短一条（不缓存旧结论）。
 */
describe('permissionProofs（P1-04 规则自证）', () => {
  it('★ 设置里的 examples 真跑到匹配器上：命中/不命中各按真实维度判', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const f = join(home, 'settings.json')
    const 规则: PermissionRule = {
      action: 'allow',
      tool: 'bash',
      prefix: 'npm test',
      examples: { match: ['npm test --watch'], notMatch: ['npm publish'] },
    }
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [规则]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      const 证 = s.permissionProofs()
      expect(证, '一条规则一份自证，顺序与 permissionRules() 一致').toHaveLength(1)
      expect(证[0]!.rule, '★ 解析没把 examples 吃掉').toEqual(规则)
      expect(自证概览(证[0]!), '★ 真维度：bash 走 shell 维度，正例才可能中').toBe('自证 2/2')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 不在本次装配里的工具 ⇒ 如实「判不了」，不假装通过', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const f = join(home, 'settings.json')
    const 幽灵: PermissionRule = {
      action: 'allow', tool: 'ghost_tool', prefix: 'x', examples: { match: ['x'] },
    }
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [幽灵]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      expect(自证概览(s.permissionProofs()[0]!)).toContain('不在本次装配里')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('删一条规则 ⇒ 自证表跟着短一条（算的是当下那份，不是装配时的快照）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      await s.persistPermissionRule({ action: 'allow', tool: 'bash' })
      await s.persistPermissionRule({ action: 'deny', tool: 'web_fetch' })
      expect(s.permissionProofs()).toHaveLength(2)
      await s.removePermissionRule(0)
      expect(s.permissionProofs(), '★ 删完立刻反映（缓存旧结论就会对不上号）').toHaveLength(1)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * **规则遮蔽报告**（`P1-08` 前半）：设置里同时有 `deny bash ← rm` 与 `allow bash ← rm -rf` 时，
 * 后者**永远不会生效** —— 此前屏上任何地方都不说（本地判定在 `permission-shadow.test.ts`）。
 *
 * 这里钉的是**接线**：设置文件 → 解析 → 装配（工具声明 + 基点）→ `遮蔽检测` → 面板/起手提示拿到的话。
 */
describe('permissionShadows（P1-08 遮蔽检测）', () => {
  it('★ 设置里那条死掉的 allow 被报出来，且序号与 `/permissions rm <序号>` 同一套', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [
      { action: 'deny', tool: 'bash', prefix: 'rm' },
      { action: 'allow', tool: 'bash', prefix: 'rm -rf' },
    ]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      const 遮蔽 = s.permissionShadows()
      expect(遮蔽, 'deny 写在前面 ⇒ 后面那条 allow 是死的').toHaveLength(1)
      expect(遮蔽[0]).toMatchObject({ 序号: 2, by序号: 1, 完全: true })
      // 序号必须能直接喂给 rm（面板与回执都按 1-based 说）
      await s.removePermissionRule(遮蔽[0]!.序号 - 1)
      expect(s.permissionRules(), '删掉的正是那条死的 allow').toEqual([{ action: 'deny', tool: 'bash', prefix: 'rm' }])
      expect(s.permissionShadows(), '删完立刻不再报（不缓存旧结论）').toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 干净的表 ⇒ 空表（不误报：这是会让人去删一条还在生效的规则的那种错）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_RULES, [
      { action: 'deny', tool: 'bash', prefix: 'rm' },
      { action: 'allow', tool: 'bash', prefix: 'npm test' },
    ]))
    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome: home })
    try {
      expect(s.permissionShadows()).toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * **只读安全程序可配**（`P1-11`，2026-10-21）：设置里的 `permission.readOnlyPrograms`。
 *
 * 与 `permission.rules` 同一条链路（设置 → 装配 → policy），判据也照那条的做法：
 * **真跑一轮 bash**，看「问不问」，而不是只看 `PolicyConfig` 里有没有那个字段
 * ——「设置写了但没接进 policy」正是这条目原来的形态（白名单在源码里）。
 */
describe('只读安全程序可配（P1-11 permission.readOnlyPrograms）', () => {
  /** 把清单写进 `configHome/settings.json`（**走正规写盘路径**，与 `--save` / 刀66 的 `写规则` 同一手法；
   *  直接 `writeFile` 一份裸 JSON 会被设置加载器按 schema 过滤掉，判据会假红）。 */
  async function 写清单(home: string, 值: unknown): Promise<void> {
    const f = join(home, 'settings.json')
    await saveSettings(f, setSetting(loadSettingsSync(f), SETTING_PERMISSION_READ_ONLY_PROGRAMS, 值))
  }

  it('★ read-only 档：不配 ⇒ jq 要问；配了 ⇒ 不问（且内置的 cat 一直不问）', async () => {
    const cwd = await tempDir()

    // ① 对照（不配）：jq 不在内置白名单 ⇒ 走到确认
    const 前 = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 's1', configHome: await tempDir() })
    try {
      let 问过 = 0
      await 跑一轮(前, 'bash', { command: 'jq --version' }, async () => { 问过 += 1; return false })
      expect(问过, '不配时 jq 不在白名单 ⇒ 要问').toBeGreaterThan(0)
    } finally {
      await 前.assembly.close()
      await 前.decision.fiber.dispose()
    }

    // ② 配了 ⇒ 一次都不问。
    //    **必须给 ask 回调并数调用次数**（不是传 undefined 再看「问题数组空」）：
    //    没有 ask 通道时 policy 会直接 deny，`问题` 本来就是空的 —— 那样量不到「问不问」，
    //    接线断了也照样绿（本判据第一版就是这么假绿的，变异 M4 当场抓到）。
    const home = await tempDir()
    await 写清单(home, ['jq'])
    const 后 = await setupSession({ cwd, env: { ...ENV, DALUO_PROFILE: 'read-only' }, sessionId: 's1', configHome: home })
    try {
      let 问过 = 0
      await 跑一轮(后, 'bash', { command: 'jq --version' }, async () => { 问过 += 1; return false })
      expect(问过, '★ 设置里的清单生效：read-only 档下 jq 不再问').toBe(0)
      // 内置的那些照旧（追加不覆盖）
      await 跑一轮(后, 'bash', { command: 'cat --version' }, async () => { 问过 += 1; return false })
      expect(问过, '内置白名单不受影响（两次都不该问）').toBe(0)
    } finally {
      await 后.assembly.close()
      await 后.decision.fiber.dispose()
    }
  })
})

/**
 * **项目级设置的作用域**（`spec/settings.md` 的「作用域缺口」段，2026-10-21）。
 *
 * 与 core 那组判据分工明确：core 判「合并规则对不对」，这里判**装配层真把它接上了**
 * ——「core 认参数 ≠ 入口递了进去」正是这类改造最常见的假绿（`P1-29` 第二批就撞过一次）。
 * 而且这里用**真文件**：`<cwd>/.daluo/settings.json`，走正规写盘路径。
 */
describe('项目级设置：白名单内穿透、白名单外被忽略（P1-29 作用域缺口）', () => {
  it('★ 项目级 `compaction.keepMessages` 真穿透到 `s.compact`（压过用户级）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    // 用户级写 40（缺省也是 40），项目级写 9 —— 只有真合并才会看到 9
    const 用户 = join(configHome, 'settings.json')
    await saveSettings(用户, setSetting(loadSettingsSync(用户), 'compaction.keepMessages', 40))
    const 项目 = join(cwd, '.daluo', 'settings.json')
    await saveSettings(项目, setSetting(loadSettingsSync(项目), 'compaction.keepMessages', 9))

    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome })
    try {
      expect(s.compact.keepMessages, '项目级（仓库里那份）压过用户级').toBe(9)
      expect(s.projectSettings.被忽略).toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 项目级写 `permission.rules` **不生效**，且进「被忽略」——仓库改不了你的权限', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const 项目 = join(cwd, '.daluo', 'settings.json')
    await saveSettings(
      项目,
      setSetting(loadSettingsSync(项目), SETTING_PERMISSION_RULES, [{ action: 'allow', tool: 'bash', prefix: 'rm' }]),
    )

    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome })
    try {
      expect(s.permissionRules(), '项目级写不进权限规则表').toEqual([])
      expect(s.projectSettings.被忽略, '不静默：要点名说出来').toEqual([SETTING_PERMISSION_RULES])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('★ 没有项目级文件 ⇒ 零回归（被忽略为空，用户级照常）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const 用户 = join(configHome, 'settings.json')
    await saveSettings(用户, setSetting(loadSettingsSync(用户), 'compaction.keepMessages', 12))

    const s = await setupSession({ cwd, env: ENV, sessionId: 's1', configHome })
    try {
      expect(s.compact.keepMessages).toBe(12)
      expect(s.projectSettings.被忽略).toEqual([])
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})

/**
 * issue #54：项目 `.env` 能设 `DALUO_PROFILE` 是**有意**的，但 `DALUO_DANGER`（不挂 Guardian +
 * 档位钉死 danger-full）是提权开关，不能由仓库自带的 `.env` 决定——否则非 TTY 克隆即静默提权。
 */
describe('项目 .env 不许开危险模式（issue #54）', () => {
  it('★ 仓库 .env 写 DALUO_DANGER=1：不以危险模式启动、Guardian 照挂、且启动出声', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_DANGER=1\n', 'utf8')
    const 行: string[] = []
    const s = await setupSession({
      cwd,
      sessionId: 's1',
      env: { ...ENV, DALUO_PROFILE: 'read-only' },
      configHome: await tempDir(),
      pluginReport: (l) => 行.push(l),
    })
    try {
      expect(s.danger, '项目 .env 不能开危险模式').toBe(false)
      expect(s.profile, '档位照用户/缺省设置').toBe('read-only')
      expect(行.join('\n'), 'Guardian 照常挂着').toContain('guardian 已装载')
      expect(行.join('\n'), '忽略要出声（不能悄悄改用户配置意图）').toMatch(/项目 \.env/)
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })

  it('对照：项目 .env 里的其它配置（DALUO_PROFILE）仍生效（有意保留的行为）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_PROFILE=workspace\n', 'utf8')
    const s = await setupSession({ cwd, sessionId: 's1', env: { ...ENV }, configHome: await tempDir() })
    try {
      expect(s.profile).toBe('workspace')
    } finally {
      await s.assembly.close()
      await s.decision.fiber.dispose()
    }
  })
})
