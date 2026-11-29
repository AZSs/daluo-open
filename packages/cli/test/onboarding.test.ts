import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ensureCredentials, runConfigCommand } from '../src/onboarding.ts'
import { configFilePath, loadUserConfig, saveUserConfig } from '../src/user-config.ts'

/**
 * 首次运行引导（spec：首次体验批次2）。
 * 关键：**三键已配齐时绝不打扰**（对齐 sirius 的 env 自动点亮）；非 TTY 不挂起（对齐 claudecode）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-ob-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 按序回答的假 ask。 */
function fakeAsk(answers: string[]): (q: string) => Promise<string> {
  let i = 0
  return async () => answers[i++] ?? ''
}

const FULL = {
  DALUO_LLM_BASE_URL: 'https://x/v1',
  DALUO_LLM_API_KEY: 'k',
  DALUO_LLM_MODEL: 'm',
}

describe('ensureCredentials（首次引导）', () => {
  it('三键已配（env）→ 完全不打扰，不读输入', async () => {
    const cwd = await tempDir()
    const ask = vi.fn()
    const r = await ensureCredentials({ cwd, processEnv: FULL, isTTY: true, ask: ask as never })
    expect(r.onboarded).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('三键已配（用户配置）→ 不打扰', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), {
      providers: [{ id: 'p1', name: 'b', baseUrl: 'b', apiKey: 'k', model: 'm' }], activeProviderId: 'p1',
    })
    const ask = vi.fn()
    const r = await ensureCredentials({ cwd, processEnv: {}, isTTY: true, ask: ask as never, configHome })
    expect(r.onboarded).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('[P2] 本机 loopback + 空 key ⇒ 接受并保存（不因缺 key 跳过）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const r = await ensureCredentials({
      cwd, processEnv: {}, isTTY: true, configHome, write: () => undefined,
      ask: fakeAsk(['http://127.0.0.1:11434/v1', '', 'llama3.1']),
    })
    expect(r.onboarded, '本机端点可不填 key').toBe(true)
    const cfg = await loadUserConfig(configFilePath(configHome))
    expect(cfg.providers?.[0]).toMatchObject({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1' })
    // 空 key 按「空字段不落盘」语义不写（读回来缺省即空），不是被当成未配置
    expect(cfg.providers?.[0]?.apiKey ?? '').toBe('')
  })

  it('[P2] 远端 + 空 key ⇒ 重问三次后取消（不保存半套配置）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const r = await ensureCredentials({
      cwd, processEnv: {}, isTTY: true, configHome, write: () => undefined,
      ask: fakeAsk(['https://api.example.com/v1', '', '', '', 'm']),
    })
    expect(r.onboarded).toBe(false)
    const cfg = await loadUserConfig(configFilePath(configHome))
    expect(cfg.providers ?? []).toEqual([])
  })

  it('TTY + 未配 → 引导并把结果写入用户配置', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const out: string[] = []
    const r = await ensureCredentials({
      cwd,
      processEnv: {},
      isTTY: true,
      configHome,
      write: (s) => out.push(s),
      ask: fakeAsk(['https://api.example.com/v1', 'sk-abc', 'my-model']),
    })

    expect(r.onboarded).toBe(true)
    const cfg = await loadUserConfig(configFilePath(configHome))
    expect(cfg.providers?.[0]).toMatchObject({ baseUrl: 'https://api.example.com/v1', apiKey: 'sk-abc', model: 'my-model' })
    expect(cfg.activeProviderId, '引导写入的那条即为当前').toBe(cfg.providers?.[0]?.id)
    expect(out.join('')).toContain('已保存')
  })

  it('直接回车 → 用默认 base_url 与 model（降低门槛）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await ensureCredentials({
      cwd,
      processEnv: {},
      isTTY: true,
      configHome,
      write: () => undefined,
      ask: fakeAsk(['', 'sk-abc', '']),
    })
    const saved = await loadUserConfig(configFilePath(configHome))
    const pv = saved.providers?.[0]
    expect(pv?.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(pv?.model).toBe('deepseek-chat')
    expect(pv?.apiKey).toBe('sk-abc')
    expect(saved.activeProviderId, '引导写入的那条要设为当前').toBe(pv?.id)
  })

  it('没填 API Key → 不保存、不报错（可稍后再配）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const out: string[] = []
    const r = await ensureCredentials({
      cwd,
      processEnv: {},
      isTTY: true,
      configHome,
      write: (s) => out.push(s),
      ask: fakeAsk(['', '', '']),
    })
    expect(r.onboarded).toBe(false)
    expect(await loadUserConfig(configFilePath(configHome))).toEqual({})
    expect(out.join('')).toContain('daluo config')
  })

  it('非 TTY（管道/CI）→ 不引导、不挂起（交给后续 fail-loud）', async () => {
    const cwd = await tempDir()
    const ask = vi.fn()
    const r = await ensureCredentials({ cwd, processEnv: {}, isTTY: false, ask: ask as never })
    expect(r.onboarded).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('引导抛错（EOF）→ 不炸，提示可稍后配', async () => {
    const cwd = await tempDir()
    const out: string[] = []
    const r = await ensureCredentials({
      cwd,
      processEnv: {},
      isTTY: true,
      configHome: await tempDir(),
      write: (s) => out.push(s),
      ask: async () => {
        throw new Error('EOF')
      },
    })
    expect(r.onboarded).toBe(false)
    expect(out.join('')).toContain('daluo config')
  })

  it('部分配置（env 给 key、其余缺）→ 仍引导（走完补齐）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const r = await ensureCredentials({
      cwd,
      processEnv: { DALUO_LLM_API_KEY: 'k-env' },
      isTTY: true,
      configHome,
      write: () => undefined,
      ask: fakeAsk(['https://x/v1', 'k2', 'm']),
    })
    expect(r.onboarded).toBe(true)
  })

  // ★ 读-合并-写（spec/onboarding.md 批次2）：`--trust` 先记的信任不能被引导保存抹掉——
  // 否则同一目录下次又要重新弹信任确认（用户状态损坏）。
  it('★ 引导保存凭证时保留既有 trustedDirs（--trust 先写入的不被抹掉）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, { trustedDirs: ['D:/proj/trusted'] })

    const r = await ensureCredentials({
      cwd,
      processEnv: {},
      isTTY: true,
      configHome,
      write: () => undefined,
      ask: fakeAsk(['https://x/v1', 'k', 'm']),
    })
    expect(r.onboarded).toBe(true)
    const cfgAfter = await loadUserConfig(file)
    expect(cfgAfter.providers?.[0]).toMatchObject({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' })
    expect(cfgAfter.trustedDirs, '先写入的信任目录不许被抹掉').toEqual(['D:/proj/trusted'])
  })
})

describe('[AC-1] 引导输入当场校验并重问（D-20）', () => {
  /**
   * 真实现场：用户把 **API Key 粘进了「API 地址」那一栏**，引导照单全收并保存，
   * 直到 `daluo serve` 才炸「非法值 DALUO_LLM_BASE_URL」。
   * 这条钉的是**交互层**：粘错栏要当场说、**然后重问**，最后保存的是改对的值。
   */
  it('★ 地址栏先粘了 API Key ⇒ 当场提示并重问，最终存的是改对的地址', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, {
      providers: [{ id: 'p1', name: 'old', baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' }], activeProviderId: 'p1',
    })
    const out: string[] = []
    await runConfigCommand({
      processEnv: {},
      configHome,
      write: (s) => out.push(s),
      // 第一次答成 API Key（错误），第二次改对；后面两个字段回车保留
      ask: fakeAsk(['sk-test-00000000000000000000000000000000', 'https://api.deepseek.com/v1', '', '']),
    })
    const 提示 = out.join('')
    expect(提示, '★ 要指出"这看起来是 API Key"').toContain('API Key')
    expect(提示).toContain('下一行')
    const 存 = await loadUserConfig(file)
    expect(存?.providers?.[0]?.baseUrl, '★ 存下来的必须是改对的地址').toBe('https://api.deepseek.com/v1')
  })
})

describe('runConfigCommand（显式重配）', () => {
  it('已有值 → 回车保留', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, {
      providers: [{ id: 'p1', name: 'old', baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' }], activeProviderId: 'p1',
    })

    const out: string[] = []
    await runConfigCommand({
      processEnv: {},
      configHome,
      write: (s) => out.push(s),
      ask: fakeAsk(['', '', '']),
    })
    expect(await loadUserConfig(file)).toEqual({
      providers: [{ id: 'p1', name: 'old', baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' }],
      activeProviderId: 'p1',
    })
  })

  it('输入新值 → 覆盖', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, {
      providers: [{ id: 'p1', name: 'old', baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' }], activeProviderId: 'p1',
    })

    await runConfigCommand({
      processEnv: {},
      configHome,
      write: () => undefined,
      ask: fakeAsk(['https://new/v1', 'k-new', 'm-new']),
    })
    const cfg2 = await loadUserConfig(file)
    expect(cfg2.providers).toHaveLength(1)
    expect(cfg2.providers?.[0]).toMatchObject({ baseUrl: 'https://new/v1', apiKey: 'k-new', model: 'm-new' })
  })
  it('★ 模型上下文窗口随 provider 一起配（第 4 问）；留空则不写该键', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    // 声明了 1M → 入库
    await runConfigCommand({
      processEnv: {}, configHome, write: () => undefined,
      ask: fakeAsk(['https://new/v1', 'k-new', 'm-new', '1000000']),
    })
    const afterNew = await loadUserConfig(file)
    expect(afterNew.providers?.[0]).toMatchObject({
      baseUrl: 'https://new/v1', apiKey: 'k-new', model: 'm-new', contextWindowTokens: '1000000',
    })
    // 回车保留现值（与三键同语义）
    await runConfigCommand({
      processEnv: {}, configHome, write: () => undefined,
      ask: fakeAsk(['', '', '', '']),
    })
    expect((await loadUserConfig(file)).providers?.[0]?.contextWindowTokens).toBe('1000000')
    // 全新配置 + 留空 → **不写该键**（交回保守兜底，而不是写个猜的值）
    const fresh = await tempDir()
    await runConfigCommand({
      processEnv: {}, configHome: fresh, write: () => undefined,
      ask: fakeAsk(['https://n/v1', 'kn', 'mn', '']),
    })
    expect('contextWindowTokens' in ((await loadUserConfig(configFilePath(fresh))).providers?.[0] ?? {})).toBe(false)
  })

  // ★ 同 ensureCredentials：重配只动凭证字段，不抹既有 trustedDirs（读-合并-写，spec/onboarding.md 批次2）
  it('★ 重配改的是**当前那条**（不新增孤儿条目，2026-09-17 收口）', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, {
      providers: [
        { id: 'p1', name: '甲', baseUrl: 'https://a/v1', apiKey: 'k1', model: 'm1' },
        { id: 'p2', name: '乙', baseUrl: 'https://b/v1', apiKey: 'k2' },
      ],
      activeProviderId: 'p2',
    })
    await runConfigCommand({
      processEnv: {}, configHome, write: () => undefined,
      ask: fakeAsk(['https://b-new/v1', 'k2-new', 'm2-new']),
    })
    const cfg = await loadUserConfig(file)
    expect(cfg.providers, '还是两条——改的是当前那条，不是新增').toHaveLength(2)
    expect(cfg.activeProviderId, '当前仍是 p2').toBe('p2')
    expect(cfg.providers?.find((p) => p.id === 'p2')).toMatchObject({ baseUrl: 'https://b-new/v1', apiKey: 'k2-new', model: 'm2-new' })
    expect(cfg.providers?.find((p) => p.id === 'p1'), '另一条一根毫毛都不动').toMatchObject({ baseUrl: 'https://a/v1', apiKey: 'k1' })
  })

  it('★ 重配保存时保留既有 trustedDirs', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, { trustedDirs: ['D:/proj/trusted'] })

    await runConfigCommand({
      processEnv: {},
      configHome,
      write: () => undefined,
      ask: fakeAsk(['https://new/v1', 'k-new', 'm-new', '']),
    })
    const cfgT = await loadUserConfig(file)
    expect(cfgT.providers?.[0]).toMatchObject({ baseUrl: 'https://new/v1', apiKey: 'k-new', model: 'm-new' })
    expect(cfgT.trustedDirs).toEqual(['D:/proj/trusted'])
  })
})

/**
 * `V-03` P2：`daluo config` 对**本机 loopback + 空 key** 也必须走得通
 * （此前 apiKey 的 zod `.min(1)` 会在这里直接拒，README/hint 却让人「运行 daluo config」）。
 */
describe('[P2] daluo config：本机端点可留空 key', () => {
  it('★ loopback + 空 key ⇒ 保存成功（不重问、不取消）', async () => {
    const configHome = await tempDir()
    const 提问: string[] = []
    const ask = async (q: string): Promise<string> => {
      提问.push(q)
      const 答案 = ['http://127.0.0.1:11434/v1', '', 'llama3.1', '']
      return 答案[提问.length - 1] ?? ''
    }
    await runConfigCommand({ processEnv: {}, configHome, write: () => undefined, ask })
    const cfg = await loadUserConfig(configFilePath(configHome))
    expect(cfg.providers?.[0]).toMatchObject({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1' })
    expect(cfg.providers?.[0]?.apiKey ?? '').toBe('')
    expect(提问.some((q) => q.includes('API Key')), 'API Key 只问一次（没因空值重问）').toBe(true)
    expect(提问.filter((q) => q.includes('API Key'))).toHaveLength(1)
  })
})
