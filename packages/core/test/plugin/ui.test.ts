import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import type { DecisionAssembly } from '../../src/plugin/assembly.ts'
import { loadPlugins } from '../../src/plugin/loader.ts'
import {
  normalizeValue,
  PluginUiNotFoundError,
  PluginUiRegistry,
  PluginUiValueError,
  PLUGIN_UI_SECRET_MAX,
  PLUGIN_UI_TEXT_MAX,
  pluginUiProvider,
  rowProblem,
  type PluginUiRow,
} from '../../src/plugin/ui.ts'

/**
 * 页面侧插件行注册表（`spec/plugin-ui.md`）：插件交数据 + 宿主侧行为，页面只画。
 *
 * 判据的重点在两处**静默失效**的口子：
 * ① **值校验**——不严格的话，插件拿到的是页面随手送来的任意 JSON（宿主替插件猜值 = 两份"什么算合法"）；
 * ② **服务顺序**——`inject: ['pluginUi']` 的插件在注册表缺席时不会报错，只会停在 PENDING **什么都不做**。
 */

const contexts: Context[] = []
const assemblies: DecisionAssembly[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(assemblies.splice(0).map((a) => a.dispose()))
  await Promise.all(contexts.splice(0).map((c) => c.fiber.dispose()))
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

/** 起一个带注册表的 ctx：`ctx.plugin` 的**装载是异步的**（fiber 要 await 才落地），所以这里必须 await。 */
async function registry(): Promise<PluginUiRegistry> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(pluginUiProvider())
  return ctx.pluginUi
}

function row(over: Partial<PluginUiRow> = {}): PluginUiRow {
  return {
    id: 'demo',
    label: '演示开关',
    kind: 'toggle',
    get: () => false,
    set: () => {},
    ...over,
  }
}

describe('注册与注销', () => {
  it('注册后 list 里有它（含 get 的现值）；disposer 之后消失（阳性对照）', async () => {
    const reg = await registry()
    let value = false
    const off = reg.register(row({ get: () => value, set: (v) => { value = v === true } }))
    expect(reg.list()).toEqual([{ id: 'demo', label: '演示开关', kind: 'toggle', value: false }])

    value = true
    expect(reg.list()[0]!.value).toBe(true) // 现问 get：不缓存

    off()
    expect(reg.list()).toEqual([])
    off() // 幂等
    expect(reg.list()).toEqual([])
  })

  it('重复 id 报错（不静默覆盖），形状问题在注册时就报', async () => {
    const reg = await registry()
    reg.register(row())
    expect(() => reg.register(row({ label: '第二个' }))).toThrow(/id 重复/)
    expect(() => reg.register(row({ id: 'x', label: '' }))).toThrow(/缺 `label`/)
    expect(() => reg.register(row({ id: 'y', kind: 'select' }))).toThrow(/非空 options/)
    expect(() => reg.register(row({ id: 'z', get: undefined as never }))).toThrow(/缺 `get`/)
    expect(rowProblem(row({ id: 'w', set: undefined as never }))).toContain('缺 `set`')
  })
})

describe('值校验（宿主不替插件猜）', () => {
  it('toggle 只收 boolean；select 只收 options 里的值；超长拒绝', () => {
    const toggle = row()
    expect(normalizeValue(toggle, true)).toBe(true)
    for (const bad of ['true', 1, null, undefined, 'on']) {
      expect(() => normalizeValue(toggle, bad), `toggle 不该接受 ${JSON.stringify(bad)}`).toThrow(PluginUiValueError)
    }

    const select = row({ id: 's', kind: 'select', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] })
    expect(normalizeValue(select, 'a')).toBe('a')
    expect(() => normalizeValue(select, 'c')).toThrow(/只接受：a \/ b/)
    expect(() => normalizeValue(select, 1)).toThrow(/只接受字符串/)
    expect(() => normalizeValue(toggle, 'x'.repeat(PLUGIN_UI_TEXT_MAX + 1))).toThrow()
  })

  it('set：合法值交给插件并**以插件为准**返回新值；未注册 id → NotFound；插件抛错不吞', async () => {
    const reg = await registry()
    let value = 'a'
    reg.register(
      row({
        id: 'mode',
        kind: 'select',
        options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
        get: () => value,
        set: (v) => { value = v as string },
      }),
    )
    expect(await reg.set('mode', 'b')).toBe('b')
    expect(reg.list()[0]!.value).toBe('b')

    await expect(reg.set('nope', true)).rejects.toThrow(PluginUiNotFoundError)
    await expect(reg.set('mode', 'c')).rejects.toThrow(PluginUiValueError)

    reg.register(row({ id: 'boom', set: () => { throw new Error('插件内部炸了') } }))
    await expect(reg.set('boom', true)).rejects.toThrow(/插件内部炸了/)
  })

  it('get 抛错在 list 里如实上抛（不吞：页面要能知道哪一行坏了）', async () => {
    const reg = await registry()
    reg.register(row({ id: 'bad', get: () => { throw new Error('读不出来') } }))
    expect(() => reg.list()).toThrow(/读不出来/)
  })
})

describe('text / secret 行（2026-11-20 扩：插件要输入非枚举配置）', () => {
  it('形状：text/secret 可注册；不合法 kind 与「text 带 options」在注册时就报', async () => {
    const reg = await registry()
    const off = reg.register(row({ id: 't', label: '目录', kind: 'text', get: () => '', set: () => {} }))
    reg.register(row({ id: 's', label: '密钥', kind: 'secret', get: () => '', set: () => {} }))
    expect(reg.list().map((v) => v.kind)).toEqual(['text', 'secret'])
    off()

    expect(rowProblem(row({ id: 'x', kind: 'text', options: [{ value: 'a', label: 'A' }] }))).toContain('不接受 options')
    expect(rowProblem(row({ id: 'y', kind: 'number' as never }))).toContain('kind 只能是')
  })

  it('值校验：text 上限 200、secret 上限 4096、都只收字符串；secret 允许空串（= 清除）', () => {
    const text = row({ id: 't', kind: 'text' })
    expect(normalizeValue(text, 'D:\\clips')).toBe('D:\\clips')
    expect(() => normalizeValue(text, 1)).toThrow(/只接受字符串/)
    expect(() => normalizeValue(text, 'x'.repeat(PLUGIN_UI_TEXT_MAX + 1))).toThrow(/超过 200 字符/)

    const secret = row({ id: 's', kind: 'secret' })
    expect(normalizeValue(secret, 'app-secret')).toBe('app-secret')
    expect(normalizeValue(secret, '')).toBe('') // 清空是合法操作
    expect(() => normalizeValue(secret, 'x'.repeat(PLUGIN_UI_SECRET_MAX + 1))).toThrow(/超过 4096 字符/)
  })

  it('secret 回复**不回显明文**：list 的 value 恒空、只给 configured；响应与视图里都搜不到明文', async () => {
    const reg = await registry()
    let stored = 'POPO-SECRET-0d3f'
    reg.register(row({ id: 's', label: 'appSecret', kind: 'secret', get: () => stored, set: (v) => { stored = v as string } }))

    const view = reg.list()[0]!
    expect(view).toEqual({ id: 's', label: 'appSecret', kind: 'secret', value: '', configured: true })
    expect(JSON.stringify(view)).not.toContain('POPO-SECRET')

    // 改值：插件拿到明文，回执不退明文；视图仍是 configured:true
    expect(await reg.set('s', 'NEW-SECRET-91ab')).toBe('')
    expect(stored).toBe('NEW-SECRET-91ab')
    expect(JSON.stringify(reg.list())).not.toContain('NEW-SECRET')

    // 清空（空串）：configured 变 false，页面据此显示「未设置」
    await reg.set('s', '')
    expect(reg.list()[0]!.configured).toBe(false)
  })
})

describe('装配顺序：注册表必须早于用户插件', () => {
  it('★ inject [pluginUi] 的插件是 active，且它注册的行出现在装配的注册表里', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-ui-'))
    dirs.push(dir)
    const plugin = join(dir, 'row.ts')
    await writeFile(
      plugin,
      `export default {
        name: 'row-plugin',
        inject: ['pluginUi'],
        apply(ctx) {
          ctx.pluginUi.register({
            id: 'row-plugin-switch', label: '插件行', kind: 'toggle',
            get: () => true, set: () => {},
          })
        },
      }
`,
    )
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'row-plugin', name: ${JSON.stringify(plugin)} }]\n`)

    const asm = await assembleDecisionContext({ builtinTools: [], cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfg }, home: dir, quiet: true })
    assemblies.push(asm)
    expect(asm.audit.map((r) => `${r.id}:${r.state}`)).toEqual(['plugin-ui:active', 'plugin-tools:active', 'plugin-page:active', 'row-plugin:active', 'policy:active', 'doom-loop:active'])
    expect(asm.ui.list()).toEqual([{ id: 'row-plugin-switch', label: '插件行', kind: 'toggle', value: true }])
  })

  it('★ 阳性对照：没有注册表那条时，同一个插件在审计里是 pending（并点名缺 pluginUi）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-ui-'))
    dirs.push(dir)
    const plugin = join(dir, 'row.ts')
    await writeFile(plugin, "export default { name: 'needs-ui', inject: ['pluginUi'], apply() {} }\n")
    const ctx = new Context()
    contexts.push(ctx)
    const err = await loadPlugins(ctx, [{ id: 'needs-ui', name: plugin }], { baseUrl: `file://${dir}/`, quiet: true })
      .catch((e: unknown) => e as Error)
    expect(String(err)).toContain('pending')
    expect(String(err)).toContain('pluginUi')
  })

  it('注册表由 provider 提供：直接用它也能注册（不经装配）', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(pluginUiProvider())
    expect(ctx.pluginUi).toBeInstanceOf(PluginUiRegistry)
  })
})
