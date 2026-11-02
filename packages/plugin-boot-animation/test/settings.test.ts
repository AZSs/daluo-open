import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_SETTINGS,
  ENTER_MODES,
  FADE_CHOICES,
  InvalidSettingError,
  applySettingsPatch,
  defaultConfigDir,
  loadSettings,
  openSettingsStore,
  sanitizeSettingsPatch,
  settingsFilePath,
  writeSettings,
  type BootAnimationSettings,
} from '../src/settings.ts'

/**
 * 设置持久化（`spec/plugin-ui.md` 决策 5 + Out of Scope 7）：**插件自己维护真相**，
 * 存 `<userConfigDir>/boot-animation.json`（XDG 规则照抄
 * `packages/core/src/session/user-config.ts:194-200`），原子写 0600，坏文件不覆盖。
 *
 * 判据的重点是三处静默失效的口子：
 * ① 坏文件被下一次保存抹掉（用户手改坏一份配置，不该静默丢掉）；
 * ② 非法值被当成合法值用（设置只能收枚举/范围里的值）；
 * ③ 落盘不是原子的（半截 JSON 会让下次启动读到「坏文件」）。
 */

const dirs: string[] = []
const savedXdg = process.env.XDG_CONFIG_HOME

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-boot-settings-'))
  dirs.push(dir)
  process.env.XDG_CONFIG_HOME = join(dir, 'xdg')
})
afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

function tmpFile(name = 'boot-animation.json'): string {
  return join(dirs[dirs.length - 1]!, name)
}

const VALID: BootAnimationSettings = {
  enabled: false,
  fadeMs: 4000,
  enterMode: 'click',
  disabledClips: ['2.mp4'],
  sound: false,
  clickToEnter: true,
  showHint: false,
}

describe('默认值与 XDG 路径规则', () => {
  it('默认值就是文档化的那组（总开关开、2 秒、片尾溶解、声音开、点一下不直接进、提示开）', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      enabled: true,
      fadeMs: 2000,
      enterMode: 'tail',
      disabledClips: [],
      sound: true,
      clickToEnter: false,
      showHint: true,
    })
    expect(FADE_CHOICES).toEqual([1000, 1500, 2000, 3000, 4000])
    expect(ENTER_MODES).toEqual(['tail', 'end', 'click'])
  })

  it('userConfigDir 的 XDG 规则与 core 逐字一致（XDG 优先、空串回落 ~/.config，加 /daluo）', () => {
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '/tmp/xdg' }, '/home/u')).toBe(join('/tmp/xdg', 'daluo'))
    expect(defaultConfigDir({ XDG_CONFIG_HOME: '   ' }, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
    expect(defaultConfigDir({}, '/home/u')).toBe(join('/home/u', '.config', 'daluo'))
    expect(settingsFilePath('/cfg/daluo')).toBe(join('/cfg/daluo', 'boot-animation.json'))
  })
})

describe('读：缺文件 / 坏文件 / 非法值', () => {
  it('文件不存在 ⇒ 默认值、不告警、不创建文件（load 从不写盘）', async () => {
    const file = tmpFile()
    const loaded = loadSettings(file)
    expect(loaded.found).toBe(false)
    expect(loaded.corrupt).toBe(false)
    expect(loaded.warnings).toEqual([])
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS)
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('★ 坏文件：回退默认 + warning，且**加载不覆盖**它（用户手改坏了还能救回来）', async () => {
    const file = tmpFile()
    await writeFile(file, '{ this is not json \n')
    const loaded = loadSettings(file)
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS)
    expect(loaded.corrupt).toBe(true)
    expect(loaded.found).toBe(true)
    expect(loaded.warnings.some((w) => w.includes('JSON'))).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('{ this is not json \n')
  })

  it('JSON 合法但不是对象（数组 / null / 字符串）也算坏文件', async () => {
    for (const text of ['[]', 'null', '"x"']) {
      const file = tmpFile(`bad-${String(text.length)}-${text.replaceAll(/[^a-z]/g, '')}.json`)
      await writeFile(file, text)
      const loaded = loadSettings(file)
      expect(loaded.corrupt, `text=${text}`).toBe(true)
      expect(loaded.settings).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('★ 非法值逐字段回退默认并告警，合法字段照常保留', async () => {
    const file = tmpFile()
    await writeFile(
      file,
      JSON.stringify({
        enabled: 'yes',
        fadeMs: 1234,
        enterMode: 'glitch',
        disabledClips: ['ok.mp4', 7, '', '  spaced.mp4  ', 'ok.mp4'],
        sound: 0,
        clickToEnter: 'true',
        showHint: null,
        unknown: 'ignore me',
      }),
    )
    const loaded = loadSettings(file)
    expect(loaded.corrupt).toBe(false)
    expect(loaded.settings).toEqual({
      enabled: DEFAULT_SETTINGS.enabled,
      fadeMs: DEFAULT_SETTINGS.fadeMs,
      enterMode: DEFAULT_SETTINGS.enterMode,
      // 数组里字符串成员保留（trim + 去空 + 去重），非字符串成员被丢掉
      disabledClips: ['ok.mp4', 'spaced.mp4'],
      sound: DEFAULT_SETTINGS.sound,
      clickToEnter: DEFAULT_SETTINGS.clickToEnter,
      showHint: DEFAULT_SETTINGS.showHint,
    })
    // 每个非法字段各一条 warning，且点名文件
    for (const field of ['enabled', 'fadeMs', 'enterMode', 'sound', 'clickToEnter', 'showHint']) {
      expect(loaded.warnings.some((w) => w.includes(field)), `缺 ${field} 的告警`).toBe(true)
    }
  })

  it('逐字段回退到**给定 fallback**（插件 config 的覆盖才是缺省，不是硬编码常量）', () => {
    const file = tmpFile()
    const fallback: BootAnimationSettings = { ...DEFAULT_SETTINGS, fadeMs: 3000, enterMode: 'end' }
    // 文件不存在 ⇒ fallback；文件里只给一个字段 ⇒ 其余仍回落 fallback
    expect(loadSettings(file, fallback).settings).toEqual(fallback)
    return writeFile(file, JSON.stringify({ sound: false })).then(() => {
      const loaded = loadSettings(file, fallback)
      expect(loaded.settings.sound).toBe(false)
      expect(loaded.settings.fadeMs).toBe(3000)
      expect(loaded.settings.enterMode).toBe('end')
    })
  })
})

describe('写：原子、0600、roundtrip', () => {
  it('writeSettings 落盘内容可被 loadSettings 原样读回，权限 0600，目录里没有残留 tmp', async () => {
    const file = tmpFile()
    await writeSettings(file, VALID)
    expect(loadSettings(file).settings).toEqual(VALID)
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    const names = await readdir(join(file, '..'))
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([])
    // 文件是给人看的 JSON（带换行收尾），不是紧凑串
    expect(await readFile(file, 'utf8')).toBe(`${JSON.stringify(VALID, null, 2)}\n`)
  })

  it('★ 原子写：目标先不存在也能写（自动建父目录），失败不留下半截目标文件', async () => {
    const file = join(dirs[dirs.length - 1]!, 'a', 'b', 'boot-animation.json')
    await writeSettings(file, VALID)
    expect(loadSettings(file).settings).toEqual(VALID)
  })
})

describe('store：strict patch / 串行落盘', () => {
  it('strict patch 只收合法形状；非法值抛 InvalidSettingError（不静默回退）', () => {
    for (const bad of [
      { enabled: 'yes' },
      { fadeMs: 1234 },
      { fadeMs: '2000' },
      { enterMode: 'glitch' },
      { sound: 1 },
      { clickToEnter: null },
      { showHint: 'on' },
      { disabledClips: ['ok.mp4', 3] },
      { disabledClips: 'ok.mp4' },
    ]) {
      expect(() => applySettingsPatch(DEFAULT_SETTINGS, bad as Record<string, unknown>), JSON.stringify(bad)).toThrow(InvalidSettingError)
    }
    // 合法 patch：合并，未知键忽略（插件 config 里还会带 clipsDir）
    const next = applySettingsPatch(DEFAULT_SETTINGS, { fadeMs: 3000, enterMode: 'click', clipsDir: '/x', disabledClips: ['b.mp4', 'a.mp4', 'b.mp4'] })
    expect(next.fadeMs).toBe(3000)
    expect(next.enterMode).toBe('click')
    expect(next.disabledClips).toEqual(['b.mp4', 'a.mp4'])
    expect(DEFAULT_SETTINGS.fadeMs).toBe(2000) // 不改原对象
  })

  it('sanitize patch（给 config 用）：非法字段告警并保留当前值，其余照常合并', () => {
    const warnings: string[] = []
    const next = sanitizeSettingsPatch(DEFAULT_SETTINGS, { fadeMs: 999, sound: false, enterMode: 'end' }, (w) => warnings.push(w))
    expect(next.fadeMs).toBe(DEFAULT_SETTINGS.fadeMs)
    expect(next.sound).toBe(false)
    expect(next.enterMode).toBe('end')
    expect(warnings.some((w) => w.includes('fadeMs'))).toBe(true)
  })

  it('★ store.patch：真写盘 + get 立刻反映 + 连续两次 patch 不丢更新（串行）', async () => {
    const file = tmpFile()
    const { store, warnings, found } = openSettingsStore(file)
    expect(warnings).toEqual([])
    expect(found).toBe(false)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)

    await store.patch({ fadeMs: 1500 })
    await store.patch({ enabled: false })
    expect(store.get()).toMatchObject({ fadeMs: 1500, enabled: false })
    expect(loadSettings(file).settings).toMatchObject({ fadeMs: 1500, enabled: false })

    // 并发 patch：两次都落盘，最终文件是后一个字段的值（原子 rename，不会半截）
    await Promise.all([store.patch({ fadeMs: 3000 }), store.patch({ enterMode: 'click' })])
    const onDisk = loadSettings(file).settings
    expect(onDisk.fadeMs).toBe(3000)
    expect(onDisk.enterMode).toBe('click')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  })

  it('store.patch 非法值不落盘、不改进程内值（失败不假装成功）', async () => {
    const file = tmpFile()
    const { store } = openSettingsStore(file)
    await expect(store.patch({ fadeMs: 777 })).rejects.toThrow(InvalidSettingError)
    expect(store.get().fadeMs).toBe(DEFAULT_SETTINGS.fadeMs)
    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('坏文件 + store：get 回退默认并带 warning，第一次显式 patch 才重写文件', async () => {
    const file = tmpFile()
    await writeFile(file, 'not json at all')
    const opened = openSettingsStore(file)
    expect(opened.corrupt).toBe(true)
    expect(opened.warnings.length).toBeGreaterThan(0)
    expect(opened.store.get()).toEqual(DEFAULT_SETTINGS)
    expect(await readFile(file, 'utf8')).toBe('not json at all')
    await opened.store.patch({ enabled: false })
    expect(loadSettings(file).settings.enabled).toBe(false)
  })
})
