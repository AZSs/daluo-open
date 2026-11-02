import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { PluginPageAsset, PluginPageJson, PluginPageScript, PluginUiRow } from '@daluo/core/internal'

import {
  CLIENT_DIR,
  SCRIPT_SRC,
  apply,
  plugin,
  resolveClipsDir,
  type BootAnimationConfig,
  type BootAnimationHostContext,
  type BootJsonPayload,
} from '../src/index.ts'
import { DEFAULT_SETTINGS, settingsFilePath, writeSettings } from '../src/settings.ts'

/**
 * 插件对假 ctx 的注册面（真宿主注册表在 `seam.integration.test.ts` 里用真装配验）。
 *
 * 这里钉住的是**契约形状**与**失败语义**：
 * - 有素材 + 开 ⇒ 恰好一条 script、两个 assets 挂载、一个 boot.json、6 + N 行设置；
 * - 缺/空/坏素材目录 ⇒ **不注入脚本**（不是注入后让脚本自己 bail），warning 与设置行 note 都写路径；
 * - 注册中途抛 ⇒ 已注册项**整体回滚**（不留半套）；
 * - 返回的 disposer 幂等；日志坏了也不能把插件拖垮。
 */

const dirs: string[] = []
const savedXdg = process.env.XDG_CONFIG_HOME
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'daluo-boot-plugin-'))
  dirs.push(root)
  // 隔离 XDG：插件读写的是 `<userConfigDir>/boot-animation.json`，绝不能让用例碰真机配置。
  process.env.XDG_CONFIG_HOME = join(root, 'xdg')
})
afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

/** 一个只做记录/校验形状的假 ctx（真注册表的行为由 core 的用例负责）。 */
interface FakeHarness {
  ctx: BootAnimationHostContext
  warnings: string[]
  scripts: PluginPageScript[]
  assets: PluginPageAsset[]
  jsons: PluginPageJson[]
  rows: PluginUiRow[]
}

function track<T extends object>(list: T[], entry: T): () => void {
  let done = false
  return () => {
    if (done) return
    done = true
    const at = list.indexOf(entry)
    if (at >= 0) list.splice(at, 1)
  }
}

function harness(options: { loggerThrows?: boolean; failRegisterAt?: number } = {}): FakeHarness {
  const warnings: string[] = []
  const scripts: PluginPageScript[] = []
  const assets: PluginPageAsset[] = []
  const jsons: PluginPageJson[] = []
  const rows: PluginUiRow[] = []
  const ctx = {
    logger: {
      warn: (...args: unknown[]): void => {
        if (options.loggerThrows === true) throw new Error('logger 坏了')
        warnings.push(args.map((arg) => String(arg)).join(' '))
      },
    },
    pluginPage: {
      script(entry: PluginPageScript) {
        scripts.push(entry)
        return track(scripts, entry)
      },
      assets(entry: PluginPageAsset) {
        assets.push(entry)
        return track(assets, entry)
      },
      json(entry: PluginPageJson) {
        jsons.push(entry)
        return track(jsons, entry)
      },
    },
    pluginUi: {
      register(row: PluginUiRow) {
        if (options.failRegisterAt !== undefined && rows.length === options.failRegisterAt) {
          throw new Error('注册故意失败')
        }
        rows.push(row)
        return track(rows, row)
      },
    },
  }
  return { ctx: ctx as unknown as BootAnimationHostContext, warnings, scripts, assets, jsons, rows }
}

async function makeClips(...names: string[]): Promise<string> {
  const dir = join(root, 'clips')
  await mkdir(dir, { recursive: true })
  for (const name of names) await writeFile(join(dir, name), 'not a real video')
  return dir
}

function bootSettingsFile(): string {
  return settingsFilePath(join(root, 'xdg', 'daluo'))
}

function row(harnessed: FakeHarness, id: string): PluginUiRow {
  const found = harnessed.rows.find((item) => item.id === id)
  expect(found, `没有这一行：${id}`).toBeDefined()
  return found!
}

function bootPayload(harnessed: FakeHarness): BootJsonPayload {
  const entry = harnessed.jsons.find((item) => item.name === 'boot.json')
  expect(entry, '没有注册 boot.json').toBeDefined()
  return entry!.get() as BootJsonPayload
}

/** 固定设置行的 id 后缀（每加一行都要在这里出现，防「行悄悄没注册」）。 */
const FIXED_ROWS = ['enabled', 'fade-ms', 'enter-mode', 'sound', 'click-to-enter', 'show-hint'] as const

describe('注册面：形状与数量（有可用素材 + 总开关开）', () => {
  it('★ 一条 script（同源绝对路径）+ 两个 assets 挂载 + 一个 boot.json + 6+N 行', async () => {
    const clipsDir = await makeClips('2.mp4', '1.mp4')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })

    expect(h.scripts).toEqual([{ id: 'boot-animation', src: SCRIPT_SRC }])
    expect(SCRIPT_SRC).toBe('/plugin-assets/boot-animation/plugin/boot-screen.js')

    expect(h.assets.map((asset) => asset.mount)).toEqual(['plugin', 'clips'])
    expect(h.assets[0]).toEqual({ id: 'boot-animation', mount: 'plugin', dir: CLIENT_DIR })
    expect(h.assets[1]).toEqual({ id: 'boot-animation', mount: 'clips', dir: resolve(clipsDir) })

    expect(h.jsons).toHaveLength(1)
    expect(h.jsons[0]).toMatchObject({ id: 'boot-animation', name: 'boot.json' })
    expect(typeof h.jsons[0]!.get).toBe('function')

    // 6 个固定行 + 每个片段一行
    expect(h.rows).toHaveLength(6 + 2)
    for (const suffix of FIXED_ROWS) expect(h.rows.map((item) => item.id)).toContain(`boot-animation:${suffix}`)
    expect(h.rows.map((item) => item.id)).toContain('boot-animation:clip:1.mp4')
    expect(h.rows.map((item) => item.id)).toContain('boot-animation:clip:2.mp4')
    // 行 id 不得重复（页面按 id 定位）
    expect(new Set(h.rows.map((item) => item.id)).size).toBe(h.rows.length)

    // 两行 select 的取值与语义一一对应
    const fade = row(h, 'boot-animation:fade-ms')
    expect(fade.kind).toBe('select')
    expect(fade.options?.map((option) => option.value)).toEqual(['1000', '1500', '2000', '3000', '4000'])
    expect(fade.get()).toBe('2000')
    const enter = row(h, 'boot-animation:enter-mode')
    expect(enter.options?.map((option) => option.value)).toEqual(['tail', 'end', 'click'])
    expect(enter.get()).toBe('tail')

    // 素材目录路径写进设置行 note（用户要能自己看出动画从哪读片）
    expect(String(row(h, 'boot-animation:enabled').note)).toContain(resolve(clipsDir))

    // 其余开关的默认值
    expect(row(h, 'boot-animation:enabled').get()).toBe(true)
    expect(row(h, 'boot-animation:sound').get()).toBe(true)
    expect(row(h, 'boot-animation:click-to-enter').get()).toBe(false)
    expect(row(h, 'boot-animation:show-hint').get()).toBe(true)
    expect(row(h, 'boot-animation:clip:1.mp4').get()).toBe(true)
    expect(row(h, 'boot-animation:clip:2.mp4').label).toBe('2.mp4')
  })

  it('boot.json = 按文件名排序的 clips + 当前 settings（同步 plain object）', async () => {
    const clipsDir = await makeClips('b.mp4', 'a.mp4', 'notes.txt')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(bootPayload(h)).toEqual({
      clips: [
        { name: 'a.mp4', src: '/plugin-assets/boot-animation/clips/a.mp4' },
        { name: 'b.mp4', src: '/plugin-assets/boot-animation/clips/b.mp4' },
      ],
      settings: DEFAULT_SETTINGS,
    })
  })
})

describe('config 是「缺省值」，设置文件逐字段覆盖它', () => {
  it('config 里的合法字段成为初始值（设置行与 boot.json 都反映）', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness()
    plugin.apply(h.ctx, {
      clipsDir,
      fadeMs: 4000,
      enterMode: 'click',
      sound: false,
      clickToEnter: true,
      showHint: false,
    })
    expect(row(h, 'boot-animation:fade-ms').get()).toBe('4000')
    expect(row(h, 'boot-animation:enter-mode').get()).toBe('click')
    expect(row(h, 'boot-animation:sound').get()).toBe(false)
    expect(row(h, 'boot-animation:click-to-enter').get()).toBe(true)
    expect(row(h, 'boot-animation:show-hint').get()).toBe(false)
    expect(bootPayload(h).settings).toEqual({
      ...DEFAULT_SETTINGS,
      fadeMs: 4000,
      enterMode: 'click',
      sound: false,
      clickToEnter: true,
      showHint: false,
    })
  })

  it('设置文件里的字段优先于 config（迁移后用户改过的值不被 config 覆盖）', async () => {
    const clipsDir = await makeClips('1.mp4')
    await writeSettings(bootSettingsFile(), { ...DEFAULT_SETTINGS, fadeMs: 1000, enterMode: 'end' })
    const h = harness()
    plugin.apply(h.ctx, { clipsDir, fadeMs: 4000, enterMode: 'click' })
    expect(row(h, 'boot-animation:fade-ms').get()).toBe('1000')
    expect(row(h, 'boot-animation:enter-mode').get()).toBe('end')
  })

  it('config 里的非法字段：如实告警 + 回退默认，**不阻止插件装载**', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir, fadeMs: 999, sound: 'yes' } as unknown as BootAnimationConfig)
    expect(h.warnings.some((w) => w.includes('fadeMs'))).toBe(true)
    expect(h.warnings.some((w) => w.includes('sound'))).toBe(true)
    expect(row(h, 'boot-animation:fade-ms').get()).toBe('2000')
    expect(row(h, 'boot-animation:sound').get()).toBe(true)
    expect(h.scripts).toHaveLength(1) // 配置写坏一项不等于整块能力没了
  })
})

describe('素材目录不可用：不注入脚本，但如实告警 + note 写路径', () => {
  it('★ 目录不存在：0 script、只挂 plugin 素材、boot.json 仍是空清单、note/warning 带路径', async () => {
    const missing = join(root, 'nope')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir: missing })

    expect(h.scripts).toEqual([])
    expect(h.assets.map((asset) => asset.mount)).toEqual(['plugin'])
    expect(h.jsons).toHaveLength(1)
    expect(bootPayload(h).clips).toEqual([])
    // 6 个固定行仍在（用户能在设置页看到并配置它），没有 clip 行
    expect(h.rows).toHaveLength(6)
    const note = String(row(h, 'boot-animation:enabled').note)
    expect(note).toContain(resolve(missing))
    expect(note).toContain('不存在')
    expect(h.warnings.some((w) => w.includes(resolve(missing)) && w.includes('不会注入'))).toBe(true)
  })

  it('路径存在但不是目录（ENOTDIR）：告警「不可读」，同样不注入', async () => {
    const notDir = join(root, 'plain.txt')
    await writeFile(notDir, 'x')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir: notDir })
    expect(h.scripts).toEqual([])
    expect(h.assets.map((asset) => asset.mount)).toEqual(['plugin'])
    expect(h.warnings.some((w) => w.includes('不可读'))).toBe(true)
    expect(String(row(h, 'boot-animation:enabled').note)).toContain('不可用')
  })

  it('空目录（存在但 0 个视频）：不注入，但 clips 挂载照常（目录本身可服务）', async () => {
    const clipsDir = await makeClips()
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(h.scripts).toEqual([])
    expect(h.assets.map((asset) => asset.mount)).toEqual(['plugin', 'clips'])
    expect(h.warnings.some((w) => w.includes('没有可用片段'))).toBe(true)
    expect(String(row(h, 'boot-animation:enabled').note)).toContain('没有可用片段')
    expect(bootPayload(h).clips).toEqual([])
  })

  it('缺省 clipsDir = `<userConfigDir>/boot-animation/clips`（XDG 规则；不静默）', () => {
    expect(resolveClipsDir({}, { XDG_CONFIG_HOME: '/tmp/xdg' })).toBe('/tmp/xdg/daluo/boot-animation/clips')
    expect(resolveClipsDir({ clipsDir: 'rel/clips' })).toBe(resolve('rel/clips'))
    // 不给 clipsDir 时插件真的去那个路径找：这里 XDG 是临时目录，目录不存在 ⇒ 告警 + 不注入
    const h = harness()
    plugin.apply(h.ctx)
    expect(h.scripts).toEqual([])
    expect(h.warnings.some((w) => w.includes(join(process.env.XDG_CONFIG_HOME!, 'daluo', 'boot-animation', 'clips')))).toBe(true)
  })
})

describe('设置行接线：真改真落盘，boot.json 下次 GET 就变', () => {
  it('总开关：关掉后落盘，下一次装配不再注入脚本（阳性对照：打开时注入）', async () => {
    const clipsDir = await makeClips('1.mp4')
    const first = harness()
    plugin.apply(first.ctx, { clipsDir })
    expect(first.scripts).toHaveLength(1) // 阳性对照

    await row(first, 'boot-animation:enabled').set(false)
    expect(row(first, 'boot-animation:enabled').get()).toBe(false)
    expect(JSON.parse(await readFile(bootSettingsFile(), 'utf8')).enabled).toBe(false)

    // 注册在 apply 时确定：同一个 ctx 里脚本不会自己消失（如实记在 README 的已知限制里）
    const second = harness()
    plugin.apply(second.ctx, { clipsDir })
    expect(second.scripts).toEqual([])
  })

  it('★ 片段开关：关掉后 boot.json 的 clips 立即少一条、文件里记 disabledClips；再打开恢复', async () => {
    const clipsDir = await makeClips('1.mp4', '2.mp4')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(bootPayload(h).clips.map((clip) => clip.name)).toEqual(['1.mp4', '2.mp4'])

    await row(h, 'boot-animation:clip:2.mp4').set(false)
    expect(row(h, 'boot-animation:clip:2.mp4').get()).toBe(false)
    expect(bootPayload(h).clips.map((clip) => clip.name)).toEqual(['1.mp4'])
    expect(JSON.parse(await readFile(bootSettingsFile(), 'utf8')).disabledClips).toEqual(['2.mp4'])

    await row(h, 'boot-animation:clip:2.mp4').set(true)
    expect(bootPayload(h).clips.map((clip) => clip.name)).toEqual(['1.mp4', '2.mp4'])
    expect(JSON.parse(await readFile(bootSettingsFile(), 'utf8')).disabledClips).toEqual([])
  })

  it('select 行：fade-ms 写毫秒数字、enter-mode 写枚举；非法值让 set 抛错（端点会回 400）', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    await row(h, 'boot-animation:fade-ms').set('4000')
    await row(h, 'boot-animation:enter-mode').set('end')
    expect(bootPayload(h).settings).toMatchObject({ fadeMs: 4000, enterMode: 'end' })
    expect(JSON.parse(await readFile(bootSettingsFile(), 'utf8'))).toMatchObject({ fadeMs: 4000, enterMode: 'end' })
    await expect(row(h, 'boot-animation:fade-ms').set('1234')).rejects.toThrow(/fadeMs/)
    await expect(row(h, 'boot-animation:enter-mode').set('glitch')).rejects.toThrow(/enterMode/)
  })

  it('预先关掉全部片段：manifest 空 ⇒ 不注入（与「总开关关」等价的「全关」语义）', async () => {
    const clipsDir = await makeClips('1.mp4', '2.mp4')
    await writeSettings(bootSettingsFile(), { ...DEFAULT_SETTINGS, disabledClips: ['1.mp4', '2.mp4'] })
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(h.scripts).toEqual([])
    expect(bootPayload(h).clips).toEqual([])
    // 行仍列出两条（用户要把它们打开回来）
    expect(h.rows.map((item) => item.id)).toContain('boot-animation:clip:1.mp4')
    expect(row(h, 'boot-animation:clip:1.mp4').get()).toBe(false)
  })
})

describe('坏设置文件：默认值 + 告警 + 不覆盖', () => {
  it('★ 坏 JSON：插件照常装载（不拖垮页面），warning 点名文件，文件内容原样保留', async () => {
    const clipsDir = await makeClips('1.mp4')
    await mkdir(join(root, 'xdg', 'daluo'), { recursive: true })
    await writeFile(bootSettingsFile(), '{ broken json')
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(h.warnings.some((w) => w.includes('JSON') && w.includes(bootSettingsFile()))).toBe(true)
    expect(row(h, 'boot-animation:enabled').get()).toBe(DEFAULT_SETTINGS.enabled)
    expect(h.scripts).toHaveLength(1)
    expect(await readFile(bootSettingsFile(), 'utf8')).toBe('{ broken json')
  })

  it('字段非法：逐字段回退 + 告警，其余字段照常生效', async () => {
    const clipsDir = await makeClips('1.mp4')
    await mkdir(join(root, 'xdg', 'daluo'), { recursive: true })
    await writeFile(bootSettingsFile(), JSON.stringify({ fadeMs: 777, sound: false }))
    const h = harness()
    plugin.apply(h.ctx, { clipsDir })
    expect(h.warnings.some((w) => w.includes('fadeMs'))).toBe(true)
    expect(row(h, 'boot-animation:fade-ms').get()).toBe('2000')
    expect(row(h, 'boot-animation:sound').get()).toBe(false)
  })
})

describe('生命周期：disposer 幂等、失败回滚、日志坏了也不拖垮', () => {
  it('★ 返回的 disposer 撤掉全部注册项（script/assets/json/rows 清空），重复调用无副作用', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness()
    const dispose = plugin.apply(h.ctx, { clipsDir })
    expect(h.scripts).toHaveLength(1)
    expect(h.assets).toHaveLength(2)
    expect(h.jsons).toHaveLength(1)
    expect(h.rows).toHaveLength(7)

    dispose()
    expect(h.scripts).toEqual([])
    expect(h.assets).toEqual([])
    expect(h.jsons).toEqual([])
    expect(h.rows).toEqual([])
    expect(() => dispose()).not.toThrow() // 幂等
    expect(h.scripts).toEqual([])
  })

  it('注册中途抛错：已注册项整体回滚（不留半套注册表）', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness({ failRegisterAt: 2 })
    expect(() => plugin.apply(h.ctx, { clipsDir })).toThrow(/注册故意失败/)
    expect(h.scripts).toEqual([])
    expect(h.assets).toEqual([])
    expect(h.jsons).toEqual([])
    expect(h.rows).toEqual([])
  })

  it('logger 抛错不影响注册（日志是旁路，不是启动条件）', async () => {
    const clipsDir = await makeClips('1.mp4')
    const h = harness({ loggerThrows: true })
    expect(() => plugin.apply(h.ctx, { clipsDir })).not.toThrow()
    expect(h.scripts).toHaveLength(1)
    // 缺目录时走的是告警路径：logger 坏了也不能影响「不注入」的判断
    const missing = harness({ loggerThrows: true })
    expect(() => plugin.apply(missing.ctx, { clipsDir: join(root, 'nope') })).not.toThrow()
    expect(missing.scripts).toEqual([])
  })

  it('插件对象形状：name / inject / apply（注入两个注册表，缺一个就 PENDING 而不是假装装上）', () => {
    expect(plugin.name).toBe('boot-animation')
    expect(plugin.inject).toEqual(['pluginUi', 'pluginPage'])
    expect(typeof plugin.apply).toBe('function')
    expect(typeof apply).toBe('function')
  })
})
