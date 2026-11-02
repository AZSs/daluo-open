/**
 * 接缝集成判据：用 **真 `assembleDecisionContext`** 装载本插件，走的是
 * `assets` / `json` / `script` 三条真注册表 + 真插件装载/审计，而不是假 ctx。
 *
 * 这条用例的职责是把「包」与「宿主接缝」接在一起：任何一个注册形状对不上
 * （src 不是同源绝对路径 / mount 名不合规 / json 的 get 不是函数），装配阶段就会抛
 * `PluginPageError`，这里立刻红。
 *
 * 插件条目通过 `DALUO_PLUGINS_FILE` 指向临时配置注入（仓库外的路径 + 绝对文件路径，
 * 与 `spec/plugin-system.md` 决策 1 的真跑路径一致）。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { assembleDecisionContext, type DecisionAssembly } from '@daluo/core/internal'

import { CLIENT_DIR, SCRIPT_SRC, type BootJsonPayload } from '../src/index.ts'
import { DEFAULT_SETTINGS, settingsFilePath, writeSettings } from '../src/settings.ts'

/** 本包入口的绝对路径（`plugins.ts` 用绝对路径条目装载，与真跑一致）。 */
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
  clipsDir: string
  configFile: string
  xdg: string
}

/** 临时工作区：XDG（插件读写设置的地方）与素材目录都在 tmp 里，绝不碰真机配置。 */
async function fixture(clipNames: readonly string[]): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'daluo-seam-boot-'))
  dirs.push(root)
  const clipsDir = join(root, 'clips')
  await mkdir(clipsDir, { recursive: true })
  for (const name of clipNames) await writeFile(join(clipsDir, name), 'not a real video')
  const xdg = join(root, 'xdg')
  process.env.XDG_CONFIG_HOME = xdg
  return { root, clipsDir, configFile: join(root, 'daluo.plugins.ts'), xdg }
}

async function assemble(fx: Fixture, config: Record<string, unknown>): Promise<DecisionAssembly> {
  await writeFile(
    fx.configFile,
    `export default [\n  { id: 'boot-animation', name: ${JSON.stringify(PLUGIN_ENTRY)}, config: ${JSON.stringify(config)} },\n]\n`,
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

describe('真装配：页面侧接缝拿到本插件的三类贡献', () => {
  it('★ 插件 active；listScripts 含 boot-screen；findAsset 两个挂载都在；readJson 有 clips', async () => {
    const fx = await fixture(['2.mp4', '1.mp4'])
    const asm = await assemble(fx, { clipsDir: fx.clipsDir })

    // 审计：三个注册表 + 本插件 + 内置条目
    expect(asm.audit.map((row) => `${row.id}:${row.state}`)).toContain('boot-animation:active')

    // 脚本：同源绝对路径、id 稳定
    expect(asm.page.listScripts()).toContainEqual({ id: 'boot-animation', src: SCRIPT_SRC })
    expect(SCRIPT_SRC).toBe('/plugin-assets/boot-animation/plugin/boot-screen.js')

    // 素材：plugin（本包 src/client）与 clips（用户素材目录）
    expect(asm.page.findAsset('boot-animation', 'plugin')?.dir).toBe(CLIENT_DIR)
    expect(asm.page.findAsset('boot-animation', 'clips')?.dir).toBe(fx.clipsDir)

    // boot.json：GET 时现算（真注册表的 readJson 是 async）
    const payload = (await asm.page.readJson('boot-animation', 'boot.json')) as BootJsonPayload
    expect(payload.clips.map((clip) => clip.name)).toEqual(['1.mp4', '2.mp4'])
    expect(payload.clips[0]!.src).toBe('/plugin-assets/boot-animation/clips/1.mp4')
    expect(payload.settings).toEqual(DEFAULT_SETTINGS)

    // 设置行也真的进了同一个注册表（页面能拉到的就是它）
    const rowIds = asm.ui.list().map((row) => row.id)
    for (const suffix of ['enabled', 'fade-ms', 'enter-mode', 'sound', 'click-to-enter', 'show-hint']) {
      expect(rowIds).toContain(`boot-animation:${suffix}`)
    }
    expect(rowIds).toContain('boot-animation:clip:1.mp4')
  })

  it('总开关关掉（设置文件 enabled=false）⇒ 不注入脚本，但插件仍 active、行仍在（阳性对照在上一条）', async () => {
    const fx = await fixture(['1.mp4'])
    await writeSettings(settingsFilePath(join(fx.xdg, 'daluo')), { ...DEFAULT_SETTINGS, enabled: false })
    const asm = await assemble(fx, { clipsDir: fx.clipsDir })

    expect(asm.audit.map((row) => `${row.id}:${row.state}`)).toContain('boot-animation:active')
    expect(asm.page.listScripts()).toEqual([])
    const enabledRow = asm.ui.list().find((row) => row.id === 'boot-animation:enabled')
    expect(enabledRow?.value).toBe(false)
    const payload = (await asm.page.readJson('boot-animation', 'boot.json')) as BootJsonPayload
    expect(payload.settings.enabled).toBe(false)
  })

  it('★ clipsDir 缺失：插件照常 active（不拖垮 daluo 页面），只是不注入脚本', async () => {
    const fx = await fixture([])
    const missing = join(fx.root, 'no-such-clips')
    const asm = await assemble(fx, { clipsDir: missing })

    expect(asm.audit.map((row) => `${row.id}:${row.state}`)).toContain('boot-animation:active')
    expect(asm.page.listScripts()).toEqual([])
    expect(asm.page.findAsset('boot-animation', 'clips')).toBeUndefined()
    expect(asm.page.findAsset('boot-animation', 'plugin')?.dir).toBe(CLIENT_DIR)
    // boot.json 仍是空清单（设置页/诊断能拉到，不 404）
    const payload = (await asm.page.readJson('boot-animation', 'boot.json')) as BootJsonPayload
    expect(payload.clips).toEqual([])
    // 6 个固定行仍在，note 写明路径
    const enabledRow = asm.ui.list().find((row) => row.id === 'boot-animation:enabled')
    expect(String(enabledRow?.note)).toContain(missing)
  })
})
