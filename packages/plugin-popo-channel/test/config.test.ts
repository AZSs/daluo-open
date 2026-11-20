import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_CONFIG,
  InvalidConfigError,
  applyConfigPatch,
  configFilePath,
  defaultConfigDir,
  isValidAesKey,
  loadConfig,
  openConfigStore,
  sanitizeConfigPatch,
  writeConfig,
} from '../src/config.ts'

/**
 * 通道配置（`<userConfigDir>/popo-channel.json`）。
 *
 * 判据钉三件：① XDG 规则与 core 同源（不能出现第二套路径）；② 原子写 0600、坏文件**不覆盖**；
 * ③ 设置行送来的值**严格**校验（非法抛错），插件 config 送来的值**宽松**合并（告警回退）。
 */

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

async function 临时目录(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-popo-config-'))
  dirs.push(dir)
  return dir
}

describe('XDG 路径与守卫', () => {
  it('XDG_CONFIG_HOME 非空优先，否则 ~/.config，再加 daluo（与 core 的 userConfigDir 同规则）', () => {
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '/tmp/xdg' }, '/home/u')).toBe(join('/tmp/xdg', 'daluo'))
    expect(defaultConfigDir({}, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '   ' }, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
    expect(configFilePath('/cfg')).toBe(join('/cfg', 'popo-channel.json'))
  })

  it('aesKey：空（不加密）或恰好 32 字符', () => {
    expect(isValidAesKey('')).toBe(true)
    expect(isValidAesKey('x'.repeat(32))).toBe(true)
    expect(isValidAesKey('x'.repeat(31))).toBe(false)
    expect(isValidAesKey('x'.repeat(33))).toBe(false)
  })
})

describe('严格合并（设置行用）', () => {
  it('合法值照收；非法值抛 InvalidConfigError（不静默改默认）', () => {
    expect(applyConfigPatch(DEFAULT_CONFIG, { enabled: false }).enabled).toBe(false)
    expect(applyConfigPatch(DEFAULT_CONFIG, { transport: 'webhook' }).transport).toBe('webhook')
    expect(applyConfigPatch(DEFAULT_CONFIG, { appKey: '  key-1  ' }).appKey).toBe('key-1')
    expect(applyConfigPatch(DEFAULT_CONFIG, { apiBaseUrl: 'https://x.test/' }).apiBaseUrl).toBe('https://x.test')

    expect(() => applyConfigPatch(DEFAULT_CONFIG, { enabled: 'yes' })).toThrow(InvalidConfigError)
    expect(() => applyConfigPatch(DEFAULT_CONFIG, { transport: 'carrier-pigeon' })).toThrow(/transport/)
    expect(() => applyConfigPatch(DEFAULT_CONFIG, { aesKey: 'x'.repeat(31) })).toThrow(/32/)
    expect(() => applyConfigPatch(DEFAULT_CONFIG, { apiBaseUrl: 'open.popo.example.com' })).toThrow(/绝对地址/)
    expect(() => applyConfigPatch(DEFAULT_CONFIG, { appKey: 'a\nb' })).toThrow(/控制字符/)
    expect(() => applyConfigPatch(DEFAULT_CONFIG, { appKey: 'x'.repeat(300) })).toThrow(/256/)
  })

  it('宽松合并：非法字段告警并保留当前值，其余字段照常合并', () => {
    const warnings: string[] = []
    const next = sanitizeConfigPatch(
      { ...DEFAULT_CONFIG, enabled: false },
      { enabled: true, transport: 'nope', appKey: 'k' },
      (message) => warnings.push(message),
    )
    expect(next.enabled).toBe(true)
    expect(next.transport).toBe(DEFAULT_CONFIG.transport)
    expect(next.appKey).toBe('k')
    expect(warnings.join('\n')).toContain('transport')
  })
})

describe('读写文件', () => {
  it('写 → 读 roundtrip；文件权限 0600；目录自动创建', async () => {
    const dir = await 临时目录()
    const file = configFilePath(join(dir, 'xdg', 'daluo'))
    const config = { ...DEFAULT_CONFIG, appKey: 'ak', appSecret: 'as', transport: 'webhook' as const }
    await writeConfig(file, config)
    expect(loadConfig(file)).toMatchObject({ config, found: true, corrupt: false, warnings: [] })
    const mode = (await stat(file)).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('坏文件：回退默认、告警、**不覆盖原文件**；单个字段非法只回退该字段', async () => {
    const dir = await 临时目录()
    const bad = join(dir, 'bad.json')
    await writeFile(bad, '{ not json')
    const loaded = loadConfig(bad)
    expect(loaded.corrupt).toBe(true)
    expect(loaded.config).toEqual(DEFAULT_CONFIG)
    expect(loaded.warnings.join('\n')).toContain('不是合法 JSON')
    expect(await readFile(bad, 'utf8')).toBe('{ not json') // 加载阶段从不写盘

    const partial = join(dir, 'partial.json')
    await writeFile(partial, JSON.stringify({ enabled: false, transport: 'nope', appKey: 'ak' }))
    const loaded2 = loadConfig(partial)
    expect(loaded2.corrupt).toBe(false)
    expect(loaded2.config.enabled).toBe(false)
    expect(loaded2.config.appKey).toBe('ak')
    expect(loaded2.config.transport).toBe(DEFAULT_CONFIG.transport)
    expect(loaded2.warnings.join('\n')).toContain('transport')
  })

  it('store：patch 落盘且以落盘后值为准；非法 patch 不写盘、内存值不变', async () => {
    const dir = await 临时目录()
    const file = configFilePath(dir)
    const opened = openConfigStore(file, DEFAULT_CONFIG)
    const next = await opened.store.patch({ appKey: 'ak-1' })
    expect(next.appKey).toBe('ak-1')
    expect(loadConfig(file).config.appKey).toBe('ak-1')

    await expect(opened.store.patch({ transport: 'nope' })).rejects.toThrow(InvalidConfigError)
    expect(opened.store.get().transport).toBe(DEFAULT_CONFIG.transport)
    expect(loadConfig(file).config.transport).toBe(DEFAULT_CONFIG.transport)
  })
})
