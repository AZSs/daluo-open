/**
 * 接缝集成判据：用 **真 `assembleDecisionContext`** 装载本插件（真 `pluginUi` / `pluginPage` 注册表 +
 * 真装载/审计），不是假 ctx。
 *
 * 这条用例把「包」与「宿主接缝」接在一起：`pluginPage.json` 的 id/name 形状、`pluginUi` 行的
 * kind（`text` / `secret` 是 2026-11-20 扩的）任何一处对不上，装配阶段就会抛，这里立刻红。
 * 插件条目通过 `DALUO_PLUGINS_FILE` 指向临时配置注入（仓库外路径 + 绝对文件路径，与真跑一致）。
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { assembleDecisionContext, type DecisionAssembly } from '@daluo/core/internal'

import { PLUGIN_NAME } from '../src/index.ts'
import { configFilePath, defaultConfigDir } from '../src/config.ts'
import type { PopoChannelStatus } from '../src/status.ts'

const PLUGIN_ENTRY = fileURLToPath(new URL('../src/index.ts', import.meta.url))

const assemblies: DecisionAssembly[] = []
const dirs: string[] = []
const savedXdg = process.env.XDG_CONFIG_HOME

afterEach(async () => {
  await Promise.all(assemblies.splice(0).map((assembly) => assembly.dispose()))
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
})

interface Fixture {
  root: string
  configFile: string
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'daluo-seam-popo-'))
  dirs.push(root)
  process.env.XDG_CONFIG_HOME = join(root, 'xdg')
  return { root, configFile: join(root, 'daluo.plugins.ts') }
}

async function assemble(fx: Fixture, config: Record<string, unknown> = {}): Promise<DecisionAssembly> {
  await writeFile(
    fx.configFile,
    `export default [\n  { id: 'popo-channel', name: ${JSON.stringify(PLUGIN_ENTRY)}, config: ${JSON.stringify(config)} },\n]\n`,
  )
  const assembly = await assembleDecisionContext({
    builtinTools: [],
    cwd: fx.root,
    env: { DALUO_PLUGINS_FILE: fx.configFile },
    home: fx.root,
    quiet: true,
  })
  assemblies.push(assembly)
  return assembly
}

describe('真装配：状态 JSON 与设置行都进真注册表', () => {
  it('★ 插件 active；status.json 可读；6 行设置（secret 行只给 configured）', async () => {
    const fx = await fixture()
    const asm = await assemble(fx)
    expect(asm.audit.map((row) => `${row.id}:${row.state}`)).toContain('popo-channel:active')

    const status = (await asm.page.readJson(PLUGIN_NAME, 'status.json')) as PopoChannelStatus
    expect(status.phase).toBe('unconfigured')
    expect(status.configured).toBe(false)
    expect(status.connection).toBeNull()
    expect(status.note).toContain('appKey')

    const ids = asm.ui.list().map((row) => row.id)
    for (const suffix of ['enabled', 'transport', 'app-key', 'app-secret', 'aes-key', 'api-base-url', 'daluo-base-url', 'daluo-token']) {
      expect(ids).toContain(`popo-channel:${suffix}`)
    }
    const secret = asm.ui.list().find((row) => row.id === 'popo-channel:app-secret')
    expect(secret).toMatchObject({ kind: 'secret', value: '', configured: false })
  })

  it('★ 经真注册表写凭据 ⇒ 落盘 0600、状态变 configured、状态 JSON 里搜不到明文', async () => {
    const fx = await fixture()
    const asm = await assemble(fx)
    // 先关总开关：否则填上凭据会立刻建真连接（本用例只验注册表与落盘，判据不连外网）。
    await asm.ui.set('popo-channel:enabled', false)
    await asm.ui.set('popo-channel:app-key', 'PLAINTEXT-KEY-123')
    await asm.ui.set('popo-channel:app-secret', 'PLAINTEXT-SECRET-456')

    const status = (await asm.page.readJson(PLUGIN_NAME, 'status.json')) as PopoChannelStatus
    expect(status.phase).toBe('disabled')
    expect(status.configured).toBe(true)
    expect(status.config.appKeyMasked).toBe('PL••••23')
    const json = JSON.stringify(status)
    expect(json).not.toContain('PLAINTEXT-KEY-123')
    expect(json).not.toContain('PLAINTEXT-SECRET-456')

    // 真文件在 XDG 目录下（apply 用的是 defaultConfigDir()）
    const text = await readFile(configFilePath(defaultConfigDir()), 'utf8')
    expect(text).toContain('PLAINTEXT-KEY-123')
  })
})

describe('阳性对照：配置文件里已有凭据', () => {
  it('预写配置文件 ⇒ 状态 configured=true、secret 行 configured=true（值仍不回显）', async () => {
    const fx = await fixture()
    const file = configFilePath(defaultConfigDir())
    await mkdir(join(defaultConfigDir()), { recursive: true })
    await writeFile(file, JSON.stringify({ appKey: 'ak-pre', appSecret: 'as-pre', enabled: false }), 'utf8')
    const asm = await assemble(fx)

    const status = (await asm.page.readJson(PLUGIN_NAME, 'status.json')) as PopoChannelStatus
    expect(status.configured).toBe(true)
    expect(status.enabled).toBe(false)
    const secret = asm.ui.list().find((row) => row.id === 'popo-channel:app-secret')
    expect(secret).toMatchObject({ value: '', configured: true })
  })
})
