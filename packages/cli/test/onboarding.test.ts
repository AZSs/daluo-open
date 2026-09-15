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
    await saveUserConfig(configFilePath(configHome), { baseUrl: 'b', apiKey: 'k', model: 'm' })
    const ask = vi.fn()
    const r = await ensureCredentials({ cwd, processEnv: {}, isTTY: true, ask: ask as never, configHome })
    expect(r.onboarded).toBe(false)
    expect(ask).not.toHaveBeenCalled()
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
    expect(await loadUserConfig(configFilePath(configHome))).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-abc',
      model: 'my-model',
    })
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
    expect(saved.baseUrl).toBe('https://api.deepseek.com/v1')
    expect(saved.model).toBe('deepseek-chat')
    expect(saved.apiKey).toBe('sk-abc')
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
    expect(await loadUserConfig(file)).toEqual({
      baseUrl: 'https://x/v1',
      apiKey: 'k',
      model: 'm',
      trustedDirs: ['D:/proj/trusted'],
    })
  })
})

describe('runConfigCommand（显式重配）', () => {
  it('已有值 → 回车保留', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, { baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' })

    const out: string[] = []
    await runConfigCommand({
      processEnv: {},
      configHome,
      write: (s) => out.push(s),
      ask: fakeAsk(['', '', '']),
    })
    expect(await loadUserConfig(file)).toEqual({ baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' })
  })

  it('输入新值 → 覆盖', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    await saveUserConfig(file, { baseUrl: 'https://old/v1', apiKey: 'k-old', model: 'm-old' })

    await runConfigCommand({
      processEnv: {},
      configHome,
      write: () => undefined,
      ask: fakeAsk(['https://new/v1', 'k-new', 'm-new']),
    })
    expect(await loadUserConfig(file)).toEqual({ baseUrl: 'https://new/v1', apiKey: 'k-new', model: 'm-new' })
  })
  it('★ 模型上下文窗口随 provider 一起配（第 4 问）；留空则不写该键', async () => {
    const configHome = await tempDir()
    const file = configFilePath(configHome)
    // 声明了 1M → 入库
    await runConfigCommand({
      processEnv: {}, configHome, write: () => undefined,
      ask: fakeAsk(['https://new/v1', 'k-new', 'm-new', '1000000']),
    })
    expect(await loadUserConfig(file)).toEqual({
      baseUrl: 'https://new/v1', apiKey: 'k-new', model: 'm-new', contextWindowTokens: '1000000',
    })
    // 回车保留现值（与三键同语义）
    await runConfigCommand({
      processEnv: {}, configHome, write: () => undefined,
      ask: fakeAsk(['', '', '', '']),
    })
    expect((await loadUserConfig(file)).contextWindowTokens).toBe('1000000')
    // 全新配置 + 留空 → **不写该键**（交回保守兜底，而不是写个猜的值）
    const fresh = await tempDir()
    await runConfigCommand({
      processEnv: {}, configHome: fresh, write: () => undefined,
      ask: fakeAsk(['https://n/v1', 'kn', 'mn', '']),
    })
    expect('contextWindowTokens' in (await loadUserConfig(configFilePath(fresh)))).toBe(false)
  })

  // ★ 同 ensureCredentials：重配只动凭证字段，不抹既有 trustedDirs（读-合并-写，spec/onboarding.md 批次2）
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
    expect(await loadUserConfig(file)).toEqual({
      baseUrl: 'https://new/v1',
      apiKey: 'k-new',
      model: 'm-new',
      trustedDirs: ['D:/proj/trusted'],
    })
  })
})
