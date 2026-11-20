import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { configFilePath, defaultConfigDir, loadConfig } from '../src/config.ts'
import { PHASE_NOTE } from '../src/status.ts'
import { apply, plugin, PLUGIN_NAME, type PluginPageSeam, type PopoChannelHostContext, type PopoUiRow } from '../src/index.ts'

/**
 * 插件对**假 ctx** 的注册面（真注册表在 `seam.integration.test.ts` 里用真装配验）。
 *
 * 钉住四件：① 恰好 1 个状态 JSON + 6 行设置（含 `text`/`secret` 两种新行）；
 * ② 行 get/set 真落盘（0600），状态 JSON 现算；③ 注册中途抛 ⇒ 已注册项整体回滚；
 * ④ 返回的 disposer 幂等、logger 坏了也不拖垮插件。
 */

const dirs: string[] = []
const savedXdg = process.env.XDG_CONFIG_HOME
let xdg: string

beforeEach(async () => {
  xdg = await mkdtemp(join(tmpdir(), 'daluo-popo-plugin-'))
  dirs.push(xdg)
  process.env.XDG_CONFIG_HOME = xdg
})
afterEach(async () => {
  if (savedXdg === undefined) delete process.env.XDG_CONFIG_HOME
  else process.env.XDG_CONFIG_HOME = savedXdg
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

interface FakeHarness {
  ctx: PopoChannelHostContext
  warnings: string[]
  jsons: { id: string; name: string; get: () => unknown }[]
  rows: PopoUiRow[]
}

/** 只记录/校验形状的假 ctx；`failOnRegister` 让第 N 次 register 抛（测回滚）。 */
function harness(options: { failOnRegister?: number; loggerThrows?: boolean } = {}): FakeHarness {
  const jsons: FakeHarness['jsons'] = []
  const rows: PopoUiRow[] = []
  const warnings: string[] = []
  const page: PluginPageSeam = {
    json(entry) {
      jsons.push(entry)
      let done = false
      return () => {
        if (done) return
        done = true
        const index = jsons.findIndex((item) => item === entry)
        if (index >= 0) jsons.splice(index, 1)
      }
    },
  }
  const ui = {
    register(row: PopoUiRow) {
      if (options.failOnRegister !== undefined && rows.length + 1 === options.failOnRegister) {
        throw new Error('注册表拒绝了第 N 行（判据用）')
      }
      rows.push(row)
      let done = false
      return () => {
        if (done) return
        done = true
        const index = rows.findIndex((item) => item === row)
        if (index >= 0) rows.splice(index, 1)
      }
    },
  }
  const ctx: PopoChannelHostContext = {
    pluginPage: page,
    pluginUi: ui,
    logger: {
      warn(...args: unknown[]) {
        if (options.loggerThrows === true) throw new Error('logger 坏了')
        warnings.push(args.map(String).join(' '))
      },
    },
  }
  return { ctx, warnings, jsons, rows }
}

const 行 = (h: FakeHarness, suffix: string): PopoUiRow => {
  const row = h.rows.find((item) => item.id === `${PLUGIN_NAME}:${suffix}`)
  if (row === undefined) throw new Error(`找不到设置行 ${suffix}`)
  return row
}

describe('注册面', () => {
  it('恰好 1 个状态 JSON + 6 行设置；text/secret 两种新行都在', () => {
    const h = harness()
    const dispose = apply(h.ctx)
    expect(h.jsons).toHaveLength(1)
    expect(h.jsons[0]).toMatchObject({ id: PLUGIN_NAME, name: 'status.json' })
    expect(h.rows.map((row) => row.kind)).toEqual(['toggle', 'select', 'text', 'secret', 'secret', 'text'])
    expect(h.rows.map((row) => row.id)).toEqual([
      'popo-channel:enabled',
      'popo-channel:transport',
      'popo-channel:app-key',
      'popo-channel:app-secret',
      'popo-channel:aes-key',
      'popo-channel:api-base-url',
    ])
    dispose()
    dispose() // 幂等
    expect(h.jsons).toHaveLength(0)
    expect(h.rows).toHaveLength(0)
  })

  it('行 get/set 真落盘（0600）；secret 行 get 返回明文给宿主算 configured，状态面不回显', async () => {
    const h = harness()
    apply(h.ctx)
    await 行(h, 'app-key').set('ak-123456')
    await 行(h, 'app-secret').set('as-secret-9')
    expect(行(h, 'app-key').get()).toBe('ak-123456')
    expect(行(h, 'app-secret').get()).toBe('as-secret-9') // 宿主侧（pluginUi 视图层会恒置空）

    const file = configFilePath(defaultConfigDir())
    const 落盘 = loadConfig(file).config
    expect(落盘.appKey).toBe('ak-123456')
    expect(落盘.appSecret).toBe('as-secret-9')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect(await readFile(file, 'utf8')).not.toContain('undefined')

    const status = h.jsons[0]!.get() as { configured: boolean; config: { appSecretSet: boolean }; note: string }
    expect(status.configured).toBe(true)
    expect(status.config.appSecretSet).toBe(true)
    expect(status.note).toBe(PHASE_NOTE)
  })

  it('总开关与 transport 也走同一份文件；切 webhook 后状态带回调路径', async () => {
    const h = harness()
    apply(h.ctx)
    await 行(h, 'enabled').set(false)
    await 行(h, 'transport').set('webhook')
    const status = h.jsons[0]!.get() as { enabled: boolean; transport: string; webhookPath: string }
    expect(status.enabled).toBe(false)
    expect(status.transport).toBe('webhook')
    expect(status.webhookPath).toBe('/popo/robot/event')
  })
})

describe('失败语义', () => {
  it('注册中途抛 ⇒ 已注册项整体回滚（JSON 与前面几行都不留）', () => {
    const h = harness({ failOnRegister: 3 })
    expect(() => apply(h.ctx)).toThrow(/第 N 行/)
    expect(h.jsons).toHaveLength(0)
    expect(h.rows).toHaveLength(0)
  })

  it('logger 抛错不拖垮插件（日志是旁路）', () => {
    const h = harness({ loggerThrows: true })
    const 坏config = { transport: 'bad-transport' } as unknown as Parameters<typeof apply>[1]
    expect(() => apply(h.ctx, 坏config)).not.toThrow()
    expect(h.rows).toHaveLength(6)
  })
})

describe('插件对象', () => {
  it('name/inject 固定（注册表缺席时停 PENDING 而不是静默什么都不做）', () => {
    expect(plugin.name).toBe(PLUGIN_NAME)
    expect(plugin.inject).toEqual(['pluginUi', 'pluginPage'])
    expect(typeof plugin.apply).toBe('function')
  })
})
