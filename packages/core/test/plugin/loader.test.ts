import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { dispatchPreExecute, dispatchRequestPoint } from '../../src/hooks/decision-points.ts'
import { resolvePluginConfig } from '../../src/plugin/config.ts'
import { entryProblem, loadPlugins, pluginFromExports, PluginLoadError, resolveEntrySpecifier } from '../../src/plugin/loader.ts'
import type { LoadPluginsOptions, PluginEntry } from '../../src/plugin/loader.ts'

/**
 * 宿主侧插件装载（`spec/plugin-system.md`）：条目表 → 活着的 fiber，且**谁没装起来要看得见**。
 *
 * 判据的重点不在"能装"，在两件**不说就静默失效**的事：
 * 1. 插件形状（`export default` / 命名 `apply` / CJS）解错 ⇒ 导入成功但注册了个 undefined；
 * 2. **PENDING 不报** ⇒ 服务名拼错的插件让进程照常启动、什么都不做（cordis 的 `Fiber.await()`
 *    对停在 PENDING 的 fiber 不抛也不等）。
 */

/** 仓库外插件样例目录（**在 `packages/` 之外**——这是判据的一部分，不是放置习惯）。 */
const FIXTURES = join(import.meta.dirname, '../../../../fixtures/plugins')
const FIXTURES_BASE = pathToFileURL(join(FIXTURES, '/')).href

const tmpDirs: string[] = []
async function tmp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plugins-'))
  tmpDirs.push(dir)
  return dir
}
afterEach(async () => {
  while (tmpDirs.length > 0) await rm(tmpDirs.pop()!, { recursive: true, force: true })
})

async function load(ctx: Context, entries: PluginEntry[], opts: Partial<LoadPluginsOptions> = {}) {
  return loadPlugins(ctx, entries, { baseUrl: FIXTURES_BASE, quiet: true, ...opts })
}

describe('插件形状与条目校验', () => {
  it('★ 解模块形状：有 default 用 default，没有 default 用命名空间本身', () => {
    const fn = () => {}
    expect(pluginFromExports({ default: fn })).toBe(fn)
    const obj = { apply: fn }
    expect(pluginFromExports({ default: obj })).toBe(obj)
    // **无 default 的情况**（`export function apply(){}`）：取 `.default` 会得到 undefined ⇒ 静默失效
    const named = { apply: fn, name: 'x' }
    expect(pluginFromExports(named)).toBe(named)
    expect(pluginFromExports(fn)).toBe(fn)
  })

  it('条目形状：id 必填、name 与 plugin 恰有其一', () => {
    expect(entryProblem({ id: 'a', name: './a.ts' })).toBeUndefined()
    expect(entryProblem({ id: 'a', plugin: () => {} })).toBeUndefined()
    expect(entryProblem({ id: '' , name: './a.ts' })).toContain('缺 `id`')
    expect(entryProblem({ id: 'a', name: './a.ts', plugin: () => {} })).toContain('只能给一个')
    expect(entryProblem({ id: 'a' })).toContain('必须给一个')
  })

  it('name 解析：`.` 开头相对 baseUrl；绝对路径转 file URL；否则按包名原样', () => {
    expect(resolveEntrySpecifier('./p.ts', FIXTURES_BASE)).toBe(pathToFileURL(join(FIXTURES, 'p.ts')).href)
    // 绝对路径：`import('/abs/x.ts')` 在 Node 里会被当**裸包名**（真跑踩到过）⇒ 必须先转 file URL
    expect(resolveEntrySpecifier(join(FIXTURES, 'p.ts'), FIXTURES_BASE)).toBe(pathToFileURL(join(FIXTURES, 'p.ts')).href)
    expect(resolveEntrySpecifier('@daluo/core', FIXTURES_BASE)).toBe('@daluo/core')
  })
})

describe('装载与落定审计', () => {
  it('★ 仓库外插件真装上：基准是**配置文件目录**（cwd 故意给成别的目录），config 真传进去了', async () => {
    const cwd = await tmp() // 与 fixtures 无任何关系的 cwd
    const cfg = await resolvePluginConfig({ cwd, env: { DALUO_PLUGINS_FILE: join(FIXTURES, 'daluo.plugins.ts') } })
    expect(cfg.sources).toEqual([join(FIXTURES, 'daluo.plugins.ts')])

    const ctx = new Context()
    const rows = await loadPlugins(ctx, cfg.entries, { baseUrl: cfg.baseUrl, quiet: true })
    expect(rows.map((r) => `${r.id}:${r.state}`)).toEqual(['req-hook:active', 'tool-guard:active'])

    // 插件 1：请求前把模型钉住（决策点真被改写）
    expect(dispatchRequestPoint(ctx, { messages: [], model: '原模型' }).model).toBe('plugin-pinned-model')
    // 插件 2：config.deny 到了插件里，且**只拒那一个**（阳性对照：别的工具照常放行）
    expect(await dispatchPreExecute(ctx, { toolCallId: '1', toolName: 'bash', input: {} })).toMatchObject({ kind: 'deny' })
    expect(await dispatchPreExecute(ctx, { toolCallId: '2', toolName: 'read_file', input: {} })).toMatchObject({
      kind: 'allow',
    })
  })

  it('disabled 的条目不装（阳性对照：同一行打开就装）', async () => {
    const off = new Context()
    const rowsOff = await load(off, [{ id: 'req-hook', name: './request-hook.ts', disabled: true }])
    expect(rowsOff).toEqual([])
    expect(dispatchRequestPoint(off, { messages: [], model: '原模型' }).model).toBe('原模型')

    const on = new Context()
    await load(on, [{ id: 'req-hook', name: './request-hook.ts' }])
    expect(dispatchRequestPoint(on, { messages: [], model: '原模型' }).model).toBe('plugin-pinned-model')
  })

  /**
   * `G9-07`：**回合启动不许被一个卡住的插件无限吊住**（`fiber.await()` 会一直等下去）。
   * 判据用**内联插件**（`apply` 里 await 一个永不落定的 promise）+ 很小的 deadline ⇒ 必须**按时**
   * 落成 `failed` 且写明「加载超时」，其余条目照常装载；`0` = 关闭（照旧无限等，正常插件不受影响）。
   */
  it('★ 加载超时：卡住的插件按时标 failed + 写明超时；其余条目照常', async () => {
    const 卡住: PluginEntry = {
      id: 'stuck',
      plugin: {
        name: 'stuck',
        apply: () => new Promise(() => {}) as never,
      },
    }
    const 正常: PluginEntry = { id: 'req-hook', name: './request-hook.ts' }
    const ctx = new Context()
    const t0 = Date.now()
    // 既有纪律是「装完若有不 active 的行 ⇒ 一次性抛」（这里沿用）：抛出来的行里要有超时那条
    let rows: readonly { id: string; state: string; detail?: string }[] = []
    try {
      rows = await load(ctx, [卡住, 正常], { deadlineMs: 60 })
    } catch (error) {
      expect(error, '抛的必须是 PluginLoadError（一次说清所有坏行）').toBeInstanceOf(PluginLoadError)
      rows = (error as PluginLoadError).rows
    }
    const 用时 = Date.now() - t0
    expect(用时, `按时收口（实测 ${用时}ms）`).toBeLessThan(2_000)
    const 卡住行 = rows.find((r) => r.id === 'stuck')!
    expect(卡住行.state, '不许留在 pending，也不许崩整次装配').toBe('failed')
    expect(卡住行.detail, '要点名是超时（而不是 apply 抛错）').toContain('加载超时')
    expect(卡住行.detail).toContain('60ms')
    expect(rows.find((r) => r.id === 'req-hook')?.state, '其余条目照常装载').toBe('active')

    // `0` = 关闭：正常插件照样装（判据不去构造一个「永远挂着」的用例——那会真的挂住测试）
    const ctx2 = new Context()
    const rows2 = await load(ctx2, [正常], { deadlineMs: 0 })
    expect(rows2.map((r) => `${r.id}:${r.state}`)).toEqual(['req-hook:active'])
  })

  it('汇报通道拿到每条状态与汇总（缺省写 stderr，这里注入收集器）', async () => {
    const lines: string[] = []
    const ctx = new Context()
    await loadPlugins(ctx, [{ id: 'req-hook', name: './request-hook.ts' }], {
      baseUrl: FIXTURES_BASE,
      report: (line) => lines.push(line),
    })
    expect(lines).toEqual(['插件：req-hook 已装载', '插件：1 已装载 / 0 未就绪'])
  })
})

describe('失败与未就绪（这一半才是重点）', () => {
  it('import 失败：报错带 entry id 与 name', async () => {
    const ctx = new Context()
    await expect(load(ctx, [{ id: 'broken', name: './不存在的插件.ts' }])).rejects.toThrow(PluginLoadError)
    await expect(load(ctx, [{ id: 'broken', name: './不存在的插件.ts' }])).rejects.toThrow(/broken.*不存在的插件\.ts.*import 失败/s)
  })

  it('apply 抛：报错说清是 apply 阶段，且带身份', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'boom.ts'), 'export default function () { throw new Error("炸了") }\n')
    const ctx = new Context()
    await expect(
      load(ctx, [{ id: 'boom', name: './boom.ts' }], { baseUrl: pathToFileURL(`${dir}/`).href }),
    ).rejects.toThrow(/boom \(\.\/boom\.ts\)：apply 失败：炸了/)
  })

  it('★ 注入的服务缺席 = PENDING：必须报出来，并点名缺哪个服务', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'needs.ts'), "export default { inject: ['never-provided'], apply() {} }\n")
    const ctx = new Context()
    const err = await load(ctx, [{ id: 'needs', name: './needs.ts' }], {
      baseUrl: pathToFileURL(`${dir}/`).href,
    }).catch((e: unknown) => e as PluginLoadError)
    expect(err).toBeInstanceOf(PluginLoadError)
    expect((err as PluginLoadError).message).toContain('pending')
    expect((err as PluginLoadError).message).toContain('never-provided')
    expect((err as PluginLoadError).rows).toEqual([
      { id: 'needs', source: './needs.ts', state: 'pending', detail: 'pending（等 never-provided）' },
    ])
  })

  it('一次把**所有**坏行说清（不是修一条、重启一次）', async () => {
    const dir = await tmp()
    await writeFile(join(dir, 'boom.ts'), 'export default function () { throw new Error("炸了") }\n')
    await writeFile(join(dir, 'needs.ts'), "export default { inject: ['never-provided'], apply() {} }\n")
    const ctx = new Context()
    const err = (await load(
      ctx,
      [
        { id: 'ok', plugin: () => {} }, // 进程内条目：同一份清单里好行照常装上
        { id: 'missing', name: './没有这个.ts' },
        { id: 'boom', name: './boom.ts' },
        { id: 'needs', name: './needs.ts' },
      ],
      { baseUrl: pathToFileURL(`${dir}/`).href },
    ).catch((e: unknown) => e as PluginLoadError)) as PluginLoadError
    expect(err.message.split('\n').length).toBe(4) // 标题 + 3 行
    for (const id of ['missing', 'boom', 'needs']) expect(err.message).toContain(id)
    // 好行的状态仍然被记下来（可观测，别因为别人坏就整份丢掉）
    expect(err.rows.find((r) => r.id === 'ok')?.state).toBe('active')
  })

  it('id 重复当场报错（不静默后写覆盖先写）', async () => {
    const ctx = new Context()
    await expect(
      load(ctx, [
        { id: 'dup', name: './request-hook.ts' },
        { id: 'dup', name: './tool-guard.ts' },
      ]),
    ).rejects.toThrow(/id 重复/)
  })
})
