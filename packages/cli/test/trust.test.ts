import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ensureTrust, trustRootOf } from '../src/trust.ts'
import { configFilePath, loadUserConfig, saveUserConfig } from '../src/user-config.ts'

/**
 * 目录信任（spec/onboarding.md 批次3）。
 *
 * 防的真实攻击面：项目级 `.daluo/skills/` 会**自动列进模型视野**、项目 `.daluo/memory.jsonl`
 * 会自动注入上下文——clone 一个陌生仓库并运行，等于让它的内容进入 agent 决策链。
 * 对齐 claudecode「trust 是安全边界」的定位（不是工具权限，permissionMode 不能绕过它）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-trust-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const yes = async () => 'y'
const no = async () => 'n'

describe('trustRootOf（信任粒度）', () => {
  it('git 仓库 → 用仓库根（子目录共享信任，对齐上游）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'), { recursive: true })
    const sub = join(dir, 'packages', 'a')
    await mkdir(sub, { recursive: true })
    expect(await trustRootOf(sub)).toBe(dir)
  })

  it('非 git 目录 → 用自身', async () => {
    const dir = await tempDir()
    expect(await trustRootOf(dir)).toBe(dir)
  })
})

describe('ensureTrust', () => {
  it('已信任 → 放行且不弹窗', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), { trustedDirs: [cwd] })

    const ask = vi.fn()
    const r = await ensureTrust({ cwd, processEnv: {}, isTTY: true, configHome, ask: ask as never })
    expect(r.ok).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('未信任 + TTY + 用户同意 → 放行并记入用户配置', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const out: string[] = []

    const r = await ensureTrust({
      cwd, processEnv: {}, isTTY: true, configHome,
      write: (s) => out.push(s), ask: yes as never,
    })
    expect(r.ok).toBe(true)
    expect(r.newlyTrusted).toBe(true)
    expect((await loadUserConfig(configFilePath(configHome))).trustedDirs).toContain(cwd)
    expect(out.join('')).toContain(cwd) // 提示里含目录（用户明确知道在信任哪个）
  })

  it('未信任 + TTY + 用户拒绝 → 不放行（调用方据此退出）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const r = await ensureTrust({
      cwd, processEnv: {}, isTTY: true, configHome,
      write: () => undefined, ask: no as never,
    })
    expect(r.ok).toBe(false)
    expect((await loadUserConfig(configFilePath(configHome))).trustedDirs ?? []).not.toContain(cwd)
  })

  it('父目录已信任 → 子目录放行（继承，不重复问）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, '.git'), { recursive: true })
    const sub = join(dir, 'packages', 'a')
    await mkdir(sub, { recursive: true })
    const configHome = await tempDir()
    await saveUserConfig(configFilePath(configHome), { trustedDirs: [dir] })

    const ask = vi.fn()
    const r = await ensureTrust({ cwd: sub, processEnv: {}, isTTY: true, configHome, ask: ask as never })
    expect(r.ok).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('非 TTY（管道/CI）→ 放行且不弹（对齐上游：非交互不挂起）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const ask = vi.fn()
    const r = await ensureTrust({ cwd, processEnv: {}, isTTY: false, configHome, ask: ask as never })
    expect(r.ok).toBe(true)
    expect(r.newlyTrusted).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('--trust flag → 放行并记录（CI 显式声明）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const ask = vi.fn()
    const r = await ensureTrust({
      cwd, processEnv: {}, isTTY: true, configHome, assumeTrust: true, ask: ask as never,
    })
    expect(r.ok).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect((await loadUserConfig(configFilePath(configHome))).trustedDirs).toContain(cwd)
  })

  it('问答抛错（EOF）→ 视为拒绝（fail-safe）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    const r = await ensureTrust({
      cwd, processEnv: {}, isTTY: true, configHome,
      write: () => undefined,
      ask: async () => { throw new Error('EOF') },
    })
    expect(r.ok).toBe(false)
  })

  it('信任状态存**用户级**配置（不在项目内——否则恶意仓库可自签信任状）', async () => {
    const cwd = await tempDir()
    const configHome = await tempDir()
    await ensureTrust({ cwd, processEnv: {}, isTTY: true, configHome, write: () => undefined, ask: yes as never })

    // 项目目录里不应出现任何信任记录
    const { readdir } = await import('node:fs/promises')
    expect(await readdir(cwd)).toEqual([])
    // 用户配置里才有
    expect((await loadUserConfig(configFilePath(configHome))).trustedDirs).toContain(cwd)
  })
})
