/**
 * provider 引导（`src/provider.ts`）的判据。
 *
 * daluo 的用户配置是**用户手改也会碰**的文件，所以这里钉的是「怎么改」而不是「改成了什么」：
 * ① 保留未知字段 / 其它 provider / `activeProviderId` / `trustedDirs`（不能把别人的配置洗掉）；
 * ② 已有同 id provider ⇒ **原样不动**（用户改过的值不能被每次启动覆盖）；
 * ③ 坏 JSON **不覆盖**，抛可行动错误；
 * ④ 原子写（tmp + rename），0600，父目录自动建。
 */
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_MODELS } from '../src/proxy.ts'
import {
  configFileFor,
  ensureCodewaveProvider,
  providerSpecFor,
  withCodewaveProvider,
  type CodewaveProviderSpec,
} from '../src/provider.ts'
import { removeDir, tempDir } from './helpers.ts'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeDir(dir)
})

async function tmpDir(): Promise<string> {
  const dir = await tempDir('daluo-provider-')
  dirs.push(dir)
  return dir
}

function spec(over: Partial<CodewaveProviderSpec> = {}): CodewaveProviderSpec {
  return { ...providerSpecFor({ port: 8787 }), ...over }
}

interface LooseConfig {
  providers?: Record<string, unknown>[]
  activeProviderId?: string
  trustedDirs?: string[]
  [key: string]: unknown
}

describe('providerSpecFor', () => {
  it('缺省形状：id / 中文名 / 127.0.0.1 baseUrl / 占位 key / 默认模型清单', () => {
    const built = providerSpecFor({ port: 8787 })
    expect(built).toEqual({
      id: 'codewave',
      name: 'CodeWave 测试环境',
      baseUrl: 'http://127.0.0.1:8787/v1',
      apiKey: 'codewave-local',
      models: [...DEFAULT_MODELS],
    })
  })

  it('config 可覆盖 id / name / models；地址始终是 127.0.0.1', () => {
    const built = providerSpecFor({ port: 9000, providerId: 'wave', providerName: '我的 CodeWave', models: ['m1', 'm2'] })
    expect(built.id).toBe('wave')
    expect(built.name).toBe('我的 CodeWave')
    expect(built.baseUrl).toBe('http://127.0.0.1:9000/v1')
    expect(built.models).toEqual(['m1', 'm2'])
  })
})

describe('withCodewaveProvider（纯函数）', () => {
  it('不存在 ⇒ 追加；保留未知字段 / 其它 provider / activeProviderId / trustedDirs；不改原对象', () => {
    const raw: LooseConfig = {
      providers: [{ id: 'other', name: 'Other', baseUrl: 'https://api.example/v1' }],
      activeProviderId: 'other',
      trustedDirs: ['/workspace/a'],
      customField: { nested: true },
      another: [1, 2, 3],
    }
    const next = withCodewaveProvider(raw, spec()) as LooseConfig
    expect(next.customField).toEqual({ nested: true })
    expect(next.another).toEqual([1, 2, 3])
    expect(next.activeProviderId).toBe('other')
    expect(next.trustedDirs).toEqual(['/workspace/a'])
    expect(next.providers?.map((p) => p.id)).toEqual(['other', 'codewave'])
    expect(next.providers?.[1]).toEqual({
      id: 'codewave',
      name: 'CodeWave 测试环境',
      baseUrl: 'http://127.0.0.1:8787/v1',
      apiKey: 'codewave-local',
      models: DEFAULT_MODELS.map((name) => ({ name })),
    })
    // 纯函数：原对象与它的 providers 数组都没被改
    expect(raw.providers).toHaveLength(1)
  })

  it('已有同 id ⇒ 一个字段都不动（幂等，用户改过的值不被覆盖）', () => {
    const raw: LooseConfig = {
      providers: [{ id: 'codewave', name: '我自己起的名字', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: 'user-key', models: [{ name: 'custom' }] }],
      activeProviderId: 'codewave',
    }
    const next = withCodewaveProvider(raw, spec())
    expect(next).toEqual(raw)
  })

  it('providers 缺失 ⇒ 新建数组；providers 不是数组 ⇒ 抛错（不猜）', () => {
    const created = withCodewaveProvider({ activeProviderId: 'x' }, spec()) as LooseConfig
    expect(created.activeProviderId).toBe('x')
    expect(created.providers?.map((p) => p.id)).toEqual(['codewave'])
    expect(() => withCodewaveProvider({ providers: {} }, spec())).toThrow(/providers/)
    expect(() => withCodewaveProvider({ providers: ['oops'] }, spec())).toThrow(/providers/)
  })
})

describe('ensureCodewaveProvider（落盘）', () => {
  it('不存在 ⇒ 建父目录、写入、0600、provider 形状正确、末尾换行、无 tmp', async () => {
    const root = await tmpDir()
    const configFile = join(root, 'nested', 'daluo', 'config.json')
    const result = await ensureCodewaveProvider({ configFile, spec: spec() })
    expect(result).toEqual({ created: true, configFile })

    const text = await readFile(configFile, 'utf8')
    expect(text.endsWith('\n')).toBe(true)
    const saved = JSON.parse(text) as LooseConfig
    expect(saved.providers).toHaveLength(1)
    expect(saved.providers?.[0]).toMatchObject({
      id: 'codewave',
      name: 'CodeWave 测试环境',
      baseUrl: 'http://127.0.0.1:8787/v1',
      apiKey: 'codewave-local',
    })
    expect((await stat(configFile)).mode & 0o777).toBe(0o600)
    expect((await readdir(join(root, 'nested', 'daluo'))).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('已有同 id ⇒ created=false 且文件一个字节都不动', async () => {
    const root = await tmpDir()
    const configFile = join(root, 'config.json')
    const original = JSON.stringify(
      { providers: [{ id: 'codewave', name: '用户改过', baseUrl: 'http://127.0.0.1:9999/v1', apiKey: 'k' }], activeProviderId: 'codewave' },
      null,
      4,
    )
    await writeFile(configFile, original, { mode: 0o600 })
    const result = await ensureCodewaveProvider({ configFile, spec: spec() })
    expect(result.created).toBe(false)
    expect(await readFile(configFile, 'utf8')).toBe(original)
  })

  it('已有配置（其它 provider + 未知字段）⇒ 只追加，不洗掉别人的配置', async () => {
    const root = await tmpDir()
    const configFile = join(root, 'config.json')
    const raw: LooseConfig = {
      providers: [{ id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x' }],
      activeProviderId: 'deepseek',
      trustedDirs: ['/ws'],
      schemaVersion: 3,
    }
    await mkdir(root, { recursive: true })
    await writeFile(configFile, JSON.stringify(raw), { mode: 0o600 })

    const result = await ensureCodewaveProvider({ configFile, spec: spec({ models: ['only-model'] }) })
    expect(result.created).toBe(true)
    const saved = JSON.parse(await readFile(configFile, 'utf8')) as LooseConfig
    expect(saved.schemaVersion).toBe(3)
    expect(saved.activeProviderId).toBe('deepseek')
    expect(saved.trustedDirs).toEqual(['/ws'])
    expect(saved.providers?.map((p) => p.id)).toEqual(['deepseek', 'codewave'])
    expect(saved.providers?.[1]?.models).toEqual([{ name: 'only-model' }])
  })

  it('坏 JSON ⇒ 抛可行动错误且**不覆盖**原文件', async () => {
    const root = await tmpDir()
    const configFile = join(root, 'config.json')
    const broken = '{ this is not json'
    await writeFile(configFile, broken)
    await expect(ensureCodewaveProvider({ configFile, spec: spec() })).rejects.toThrow(/不覆盖|合法 JSON/)
    expect(await readFile(configFile, 'utf8')).toBe(broken)
  })

  it('顶层不是对象 / providers 不是数组 ⇒ 抛错且不覆盖', async () => {
    const root = await tmpDir()
    const arrayFile = join(root, 'array.json')
    await writeFile(arrayFile, '[]')
    await expect(ensureCodewaveProvider({ configFile: arrayFile, spec: spec() })).rejects.toThrow(/顶层/)
    expect(await readFile(arrayFile, 'utf8')).toBe('[]')

    const providersFile = join(root, 'providers.json')
    const bad = JSON.stringify({ providers: 'oops' })
    await writeFile(providersFile, bad)
    await expect(ensureCodewaveProvider({ configFile: providersFile, spec: spec() })).rejects.toThrow(/providers/)
    expect(await readFile(providersFile, 'utf8')).toBe(bad)
  })
})

describe('configFileFor（XDG 路径规则）', () => {
  it('XDG_CONFIG_HOME 优先；未设/空串回落 ~/.config；都拼 /daluo/config.json', () => {
    expect(configFileFor({ XDG_CONFIG_HOME: '/tmp/xdg' }, '/home/u')).toBe('/tmp/xdg/daluo/config.json')
    expect(configFileFor({}, '/home/u')).toBe('/home/u/.config/daluo/config.json')
    expect(configFileFor({ XDG_CONFIG_HOME: '  ' }, '/home/u')).toBe('/home/u/.config/daluo/config.json')
  })
})
