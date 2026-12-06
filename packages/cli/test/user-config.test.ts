import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  configFilePath,
  hasCredentials,
  loadUserConfig,
  resolveLlmEnv,
  saveUserConfig,
  userConfigDir,
} from '../src/user-config.ts'

/**
 * 用户级配置（spec：首次体验批次2）：`<configHome>/config.json` 存 LLM 凭证。
 *
 * 优先级链（对齐 sirius 的 env 自动点亮 / dsh 的 credentials 分层）：
 *   process.env  >  用户配置  >  项目 .env
 * 环境变量最高 = 已用 env 配好的用户不被用户配置覆盖（CI/临时覆盖场景同理）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-uc-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('路径', () => {
  it('configHome 缺省是 ~/.config/daluo，文件是 config.json', () => {
    // 期望用 join 构造：产物是平台原生路径（Windows 反斜杠），断言的是结构而非分隔符
    expect(configFilePath('/home/u/.config/daluo')).toBe(join('/home/u/.config/daluo', 'config.json'))
  })

  it('userConfigDir 可用 XDG_CONFIG_HOME 覆盖（对齐其它 CLI 惯例）', () => {
    expect(userConfigDir({ XDG_CONFIG_HOME: '/xdg' }, '/home/u')).toBe(join('/xdg', 'daluo'))
    expect(userConfigDir({}, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
  })
})

describe('loadUserConfig / saveUserConfig', () => {
  it('不存在 → 空对象（不抛）', async () => {
    expect(await loadUserConfig(join(await tempDir(), 'nope.json'))).toEqual({})
  })

  it('save → load 往返一致', async () => {
    const file = join(await tempDir(), 'config.json')
    await saveUserConfig(file, { providers: [{ id: 'p1', name: 'x', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }], activeProviderId: 'p1' })
    expect(await loadUserConfig(file)).toEqual({ providers: [{ id: 'p1', name: 'x', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }], activeProviderId: 'p1' })
  })

  it('save 自动建父目录', async () => {
    const file = join(await tempDir(), 'deep', 'nested', 'config.json')
    await saveUserConfig(file, { providers: [{ id: 'p1', name: 'x', baseUrl: 'https://x/v1', apiKey: 'k' }] })
    expect((await loadUserConfig(file)).providers?.[0]?.apiKey).toBe('k')
  })

  it('文件损坏（非 JSON）→ 空对象（不炸，容忍手改坏）', async () => {
    const file = join(await tempDir(), 'config.json')
    await writeFile(file, 'not json{{{', 'utf8')
    expect(await loadUserConfig(file)).toEqual({})
  })

  it('保存时不落空字段（保持文件干净）', async () => {
    const file = join(await tempDir(), 'config.json')
    await saveUserConfig(file, { providers: [{ id: 'p1', name: 'x', baseUrl: 'https://x/v1' }] })
    const raw = await readFile(file, 'utf8')
    expect(raw, '没设密钥就不写 apiKey 这个键').not.toContain('apiKey')
    expect(raw).not.toContain('activeProviderId')
  })
})

describe('hasCredentials（首次运行判定用）', () => {
  it('三键齐 → true；缺任一 → false', () => {
    const full = { DALUO_LLM_BASE_URL: 'b', DALUO_LLM_API_KEY: 'k', DALUO_LLM_MODEL: 'm' }
    expect(hasCredentials(full)).toBe(true)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'b', DALUO_LLM_API_KEY: 'k' })).toBe(false)
    expect(hasCredentials({})).toBe(false)
  })
})

describe('[P2] hasCredentials：loopback 无 key 也算有凭证', () => {
  it('★ 三个回环字面 + 空 key ⇒ true；非回环/0.0.0.0/空串 ⇒ false', () => {
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'http://127.0.0.1:11434/v1', DALUO_LLM_MODEL: 'm' })).toBe(true)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'http://localhost:11434/v1', DALUO_LLM_MODEL: 'm' })).toBe(true)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'http://[::1]:11434/v1', DALUO_LLM_MODEL: 'm' })).toBe(true)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'https://api.example.com/v1', DALUO_LLM_MODEL: 'm' })).toBe(false)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'http://0.0.0.0:11434/v1', DALUO_LLM_MODEL: 'm' })).toBe(false)
    expect(hasCredentials({ DALUO_LLM_BASE_URL: 'https://api.example.com/v1', DALUO_LLM_API_KEY: '   ', DALUO_LLM_MODEL: 'm' })).toBe(false)
  })
})

describe('resolveLlmEnv（优先级链，对齐 sirius env 自动点亮）', () => {
  it('三者皆无 → 空（调用方据此走引导）', async () => {
    const cwd = await tempDir()
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome: join(cwd, 'nope') })
    expect(hasCredentials(env)).toBe(false)
  })

  it('仅用户配置 → 采用（用户配过一次即长期有效）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), { providers: [{ id: 'p1', name: 'cfg', baseUrl: 'https://cfg/v1', apiKey: 'k-cfg', model: 'm-cfg' }], activeProviderId: 'p1' })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env).toMatchObject({ DALUO_LLM_BASE_URL: 'https://cfg/v1', DALUO_LLM_API_KEY: 'k-cfg' })
  })

  it('仅项目 .env → 采用', async () => {
    const cwd = await tempDir()
    await writeFile(
      join(cwd, '.env'),
      'DALUO_LLM_BASE_URL=https://dotenv/v1\nDALUO_LLM_API_KEY=k-dotenv\nDALUO_LLM_MODEL=m-dotenv\n',
      'utf8',
    )
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome: join(cwd, 'nope') })
    expect(env.DALUO_LLM_API_KEY).toBe('k-dotenv')
  })

  it('process.env 最高优先（覆盖用户配置与 .env）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_API_KEY=k-dotenv\n', 'utf8')
    await saveUserConfig(configFilePath(configHome), { providers: [{ id: 'p1', name: 'cfg', baseUrl: 'https://cfg/v1', apiKey: 'k-cfg' }] })
    const env = await resolveLlmEnv({
      cwd,
      processEnv: { DALUO_LLM_API_KEY: 'k-env' },
      configHome,
    })
    expect(env.DALUO_LLM_API_KEY).toBe('k-env')
  })

  it('用户配置覆盖项目 .env（用户级 > 项目级）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_API_KEY=k-dotenv\n', 'utf8')
    await saveUserConfig(configFilePath(configHome), { providers: [{ id: 'p1', name: 'cfg', baseUrl: 'https://cfg/v1', apiKey: 'k-cfg' }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env.DALUO_LLM_API_KEY).toBe('k-cfg')
  })

  it('来源混合（如 env 给 key、配置给 base_url）→ 正确合并', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), { providers: [{ id: 'p1', name: 'cfg', baseUrl: 'https://cfg/v1', model: 'm-cfg' }] })
    const env = await resolveLlmEnv({ cwd, processEnv: { DALUO_LLM_API_KEY: 'k-env' }, configHome })
    expect(env).toMatchObject({
      DALUO_LLM_BASE_URL: 'https://cfg/v1',
      DALUO_LLM_API_KEY: 'k-env',
      DALUO_LLM_MODEL: 'm-cfg',
    })
  })
})

describe('上下文窗口走凭证同链（process.env > 用户配置 > 项目 .env）', () => {
  it('★ 用户配置里声明的窗口被解析出来；process.env 可覆盖', async () => {
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), {
      providers: [{ id: 'p1', name: 'u', baseUrl: 'https://u/v1', apiKey: 'ku', model: 'mu', contextWindowTokens: '1000000' }],
      activeProviderId: 'p1',
    })
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_CONTEXT_WINDOW_TOKENS=32000\n', 'utf8')
    // 用户配置优先于项目 .env
    const fromUser = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(fromUser.DALUO_LLM_CONTEXT_WINDOW_TOKENS).toBe('1000000')
    // process.env 最高优先
    const fromEnv = await resolveLlmEnv({
      cwd, configHome, processEnv: { DALUO_LLM_CONTEXT_WINDOW_TOKENS: '2000000' },
    })
    expect(fromEnv.DALUO_LLM_CONTEXT_WINDOW_TOKENS).toBe('2000000')
  })
})

describe('视觉能力位：**每模型**声明（spec/mcp-client.md 决议节；2026-09-20 翻面：解析点挪到 LlmClient）', () => {
  const 存 = async (configHome: string, provider: Record<string, unknown>): Promise<void> =>
    saveUserConfig(configFilePath(configHome), { providers: [{ id: 'p1', name: 'cfg', baseUrl: 'https://cfg/v1', apiKey: 'k', model: 'm-cfg', ...provider }], activeProviderId: 'p1' })

  it('★ 模型条目的 vision:true ⇒ 编进**模型表**（DALUO_LLM_VISION_MODELS），兜底键不出（没声明就没兜底）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { models: [{ name: 'm-cfg', vision: true }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env.DALUO_LLM_VISION_MODELS, '面板打的勾编成表，交给 LlmClient 现算').toBe('m-cfg=1')
    expect('DALUO_LLM_VISION' in env, '模型级声明不再混进兜底键（解析点已挪到客户端）').toBe(false)
  })

  it('★ 谁都没声明 ⇒ **不出这个键**（fail-closed 的输入侧：下游据此不发图）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { models: [{ name: 'm-cfg' }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect('DALUO_LLM_VISION' in env, '没声明就不写兜底键（下游 `vision === true` 才算支持）').toBe(false)
    expect('DALUO_LLM_VISION_MODELS' in env, '没有声明过的条目就不编表').toBe(false)
  })

  it('★ 模型条目说**不能**而全局 env 写 `1`：兜底键照传、模型表如实编 false——「模型赢」在 LlmClient 判（见 core/test/llm）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { models: [{ name: 'm-cfg', vision: false }] })
    const env = await resolveLlmEnv({ cwd, processEnv: { DALUO_LLM_VISION: '1' }, configHome })
    expect(env.DALUO_LLM_VISION, 'env 声明如实当**兜底**传下去（不在这里做模型级否决）').toBe('1')
    expect(env.DALUO_LLM_VISION_MODELS, '模型自己的声明编进表——客户端按「模型 ?? 兜底」现算').toBe('m-cfg=0')
  })

  it('★ 提供方级声明兜底（模型条目没写时用它的）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { vision: true, models: [{ name: 'm-cfg' }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env.DALUO_LLM_VISION).toBe('1')
    expect('DALUO_LLM_VISION_MODELS' in env, '条目没写就不进表（缺省 = 让兜底说话）').toBe(false)
  })

  /**
   * 决策 92（2026-12-06）：面板写的是 `inputTypes` 新位（两格勾选），`vision` 只读不写。
   * 两条写法必须编成**同一张表**——否则面板勾完「图片」在 CLI 那条路上不生效，
   * 而「两处规则」正是本仓反复咬人的老毛病（`resolveLlmEnv` 是逐键枚举的，漏一处就是空壳）。
   */
  it('★ 新位 inputTypes 含 image ⇒ 与旧位 vision:true 编成同一张表', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { models: [{ name: 'see', inputTypes: ['text', 'image'] }, { name: 'blind', inputTypes: ['text'] }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env.DALUO_LLM_VISION_MODELS).toBe('see=1,blind=0')
  })

  it('★ 新位压过旧位（同一条目两个都写了 ⇒ 以 inputTypes 为准）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await 存(configHome, { models: [{ name: 'm-cfg', vision: true, inputTypes: ['text'] }] })
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome })
    expect(env.DALUO_LLM_VISION_MODELS, '面板的显式选择赢：不能因为旧位还写着 true 就发图').toBe('m-cfg=0')
  })
})

describe('生成参数走凭证同链（spec/llm-transport.md「请求体生成参数」演进节，G7-03）', () => {
  it('★ process.env 的两个旋钮被带出（本函数是逐键枚举的：漏一个 ⇒ 那个旋钮在产品入口上是空壳）', async () => {
    const cwd = await tempDir()
    const env = await resolveLlmEnv({
      cwd,
      processEnv: { DALUO_LLM_MAX_TOKENS: '256', DALUO_LLM_TEMPERATURE: '0' },
      configHome: join(cwd, 'nope'),
    })
    expect(env.DALUO_LLM_MAX_TOKENS).toBe('256')
    expect(env.DALUO_LLM_TEMPERATURE, '0 是有意义的配置（确定性），不能被真值判断吞掉').toBe('0')
  })

  it('项目 .env 也能配（同其它可选旋钮）', async () => {
    const cwd = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_MAX_TOKENS=512\n', 'utf8')
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome: join(cwd, 'nope') })
    expect(env.DALUO_LLM_MAX_TOKENS).toBe('512')
  })

  it('都没设 ⇒ 两个键都不出现（不伪造；下游据此不写请求体键）', async () => {
    const cwd = await tempDir()
    const env = await resolveLlmEnv({ cwd, processEnv: {}, configHome: join(cwd, 'nope') })
    expect('DALUO_LLM_MAX_TOKENS' in env).toBe(false)
    expect('DALUO_LLM_TEMPERATURE' in env).toBe(false)
  })
})

/**
 * **线协议** `DALUO_LLM_PROTOCOL` 走凭证同链（`X-02`）。
 *
 * 为什么单列一条：这个函数的纪律原话是「漏一个键 ⇒ 那个旋钮在产品入口上就是空壳」，
 * 而它此前就漏过（`DALUO_LLM_RESPONSE_FORMAT`）。协议的后果更隐蔽——只写在项目 `.env` 里时，
 * TUI 切模型会把选择**静默丢掉**，切完回到 openai，用户只会看到「怎么又 404 了」。
 */
describe('线协议走凭证同链（X-02）', () => {
  it('[AC-6] ★ 只在项目 `.env` 里写 ⇒ `resolveLlmEnv` 必须带出来', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_PROTOCOL=anthropic\n', 'utf8')
    const r = await resolveLlmEnv({ cwd, configHome: home, processEnv: {} })
    expect(r.DALUO_LLM_PROTOCOL).toBe('anthropic')
  })

  it('★ `process.env` 优先于 `.env`（与凭证同一条优先级链）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    await writeFile(join(cwd, '.env'), 'DALUO_LLM_PROTOCOL=anthropic\n', 'utf8')
    const r = await resolveLlmEnv({ cwd, configHome: home, processEnv: { DALUO_LLM_PROTOCOL: 'openai' } })
    expect(r.DALUO_LLM_PROTOCOL).toBe('openai')
  })

  it('★ 都没写 ⇒ 不出现这个键（缺省 openai，零回归）', async () => {
    const cwd = await tempDir()
    const home = await tempDir()
    const r = await resolveLlmEnv({ cwd, configHome: home, processEnv: {} })
    expect('DALUO_LLM_PROTOCOL' in r).toBe(false)
  })
})
