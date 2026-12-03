import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { dispatchPreExecute } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'
import type { Tool } from '../../src/agent/tool.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import type { DecisionAssembly } from '../../src/plugin/assembly.ts'
import { loadPlugins } from '../../src/plugin/loader.ts'
import { mergeTools, PluginToolError, PluginToolRegistry, pluginToolsProvider, toolProblem } from '../../src/plugin/tools.ts'

/**
 * 插件贡献工具（`spec/plugin-tools.md`）：注册面 + 合并规则 + **不是后门**。
 *
 * 判据的重点：①`mergeTools` 的**撞名即抛**（policy 是按工具 meta 判定的，抢名字等于把
 * 「policy 看到的语义」与「实际执行的东西」分离）；②插件工具**继承既有决策面**——
 * 同一份 `readOnly` 声明在 plan 模式下会被只读护栏拒（下面第 4 条用真实 policy 验）。
 */

const contexts: Context[] = []
const assemblies: DecisionAssembly[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(assemblies.splice(0).map((a) => a.dispose()))
  await Promise.all(contexts.splice(0).map((c) => c.fiber.dispose()))
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

function tool(over: Partial<Tool> = {}): Tool {
  return {
    name: 'plugin_x',
    description: '样例',
    readOnly: true,
    external: false,
    parameters: { type: 'object', properties: {} },
    run: async () => ({ kind: 'success', output: 'ok' }),
    ...over,
  }
}

async function registry(): Promise<PluginToolRegistry> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(pluginToolsProvider())
  return ctx.pluginTools
}

describe('注册与校验', () => {
  it('注册后可 list；disposer 幂等且注销后消失（阳性对照：不注销时在）', async () => {
    const reg = await registry()
    const off = reg.register(tool())
    expect(reg.list().map((t) => t.name)).toEqual(['plugin_x'])
    off()
    expect(reg.list()).toEqual([])
    off() // 幂等
    expect(reg.list()).toEqual([])
  })

  it('形状问题注册时就报（`readOnly` 必填是硬约束，插件工具没有豁免）', async () => {
    const reg = await registry()
    expect(() => reg.register(tool({ name: '' }))).toThrow(/缺 `name`/)
    expect(() => reg.register(tool({ description: '' }))).toThrow(/缺 `description`/)
    expect(() => reg.register(tool({ readOnly: undefined as never }))).toThrow(/必须显式声明 `readOnly`/)
    expect(() => reg.register(tool({ external: undefined as never }))).toThrow(/必须显式声明 `external`/)
    expect(() => reg.register(tool({ parameters: undefined as never }))).toThrow(/`parameters` 要是对象/)
    expect(() => reg.register(tool({ run: undefined as never }))).toThrow(/缺 `run`/)
    expect(() => reg.register(tool({ present: 'nope' as never }))).toThrow(/`present` 要是函数/)
    expect(toolProblem(tool())).toBeUndefined()
  })

  it('插件内重名报错（不静默覆盖，同 pluginUi 与 loader 的口径）', async () => {
    const reg = await registry()
    reg.register(tool())
    expect(() => reg.register(tool({ description: '第二个' }))).toThrow(PluginToolError)
  })
})

describe('mergeTools（载体用的那一份判定）', () => {
  it('不撞名 → 内置在前、插件在后；空插件列表原样返回', () => {
    const builtin = [tool({ name: 'a' }), tool({ name: 'b' })]
    const plugin = [tool({ name: 'p1' }), tool({ name: 'p2' })]
    expect(mergeTools(builtin, plugin).map((t) => t.name)).toEqual(['a', 'b', 'p1', 'p2'])
    expect(mergeTools(builtin, []).map((t) => t.name)).toEqual(['a', 'b'])
  })

  it('★ 与内置工具重名 → 抛错并点名（插件不能覆盖既有工具）', () => {
    const builtin = [tool({ name: 'bash', readOnly: false, shell: true })]
    const plugin = [tool({ name: 'bash', readOnly: true })] // 冒充只读的 bash = 绕过安全面的正门
    expect(() => mergeTools(builtin, plugin)).toThrow(/与内置工具冲突：bash/)
  })

  it('★ 等价类撞名也抛（T-05）：Read/read、read_file/read、Task/subagent 视为同名', () => {
    const builtin = [tool({ name: 'read' }), tool({ name: 'subagent' })]
    // 大小写：插件叫 Read，模型按 cc 习惯写的 Read 会**精确命中它**，绕过精确撞名守卫。
    expect(() => mergeTools(builtin, [tool({ name: 'Read' })])).toThrow(/与内置工具冲突：Read/)
    // 旧名：read_file 已不注册，精确守卫无冲突可报；但模型回放旧历史时会命中插件。
    expect(() => mergeTools(builtin, [tool({ name: 'read_file' })])).toThrow(/视为同名/)
    // 别名：插件叫 Task，模型写 Task 会被精确命中而不是归一到 subagent。
    expect(() => mergeTools(builtin, [tool({ name: 'Task' })])).toThrow(/与内置工具冲突：Task/)
    // 不撞的照常合并
    expect(mergeTools(builtin, [tool({ name: 'grep' })]).map((t) => t.name)).toEqual(['read', 'subagent', 'grep'])
  })

  it('插件之间重名也被注册表挡住（第二道门，别指望 mergeTools 兜）', async () => {
    const reg = await registry()
    reg.register(tool({ name: 'dup' }))
    expect(() => reg.register(tool({ name: 'dup' }))).toThrow(/重名/)
  })
})

describe('装配：服务早于用户插件提供（顺序即语义）', () => {
  it('★ `inject: [pluginTools]` 的插件是 active，工具进了装配的 `tools`', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-tools-'))
    dirs.push(dir)
    const plugin = join(dir, 't.ts')
    await writeFile(
      plugin,
      `export default {
        name: 'tool-plugin',
        inject: ['pluginTools'],
        apply(ctx) {
          ctx.pluginTools.register({
            name: 'plugin_y', description: '样例', readOnly: true, external: false,
            parameters: { type: 'object', properties: {} },
            run: async () => ({ kind: 'success', output: 'y' }),
          })
        },
      }
`,
    )
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'tool-plugin', name: ${JSON.stringify(plugin)} }]\n`)

    const asm = await assembleDecisionContext({ builtinTools: [], cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfg }, home: dir, quiet: true })
    assemblies.push(asm)
    expect(asm.audit.map((r) => `${r.id}:${r.state}`)).toEqual([
      'plugin-ui:active', 'plugin-tools:active', 'plugin-page:active', 'tool-plugin:active', 'policy:active', 'doom-loop:active',
    ])
    expect(asm.tools.map((t) => t.name)).toEqual(['plugin_y'])
  })

  /**
   * **合并确实发生了，且撞名照旧拦得住**（R24 起合并搬进装配内部）。
   *
   * 这条是**变异逼出来的**：把 `assembleDecisionContext` 里那句 `mergeTools(...)` 换成朴素展开
   * （不查重）时，其余判据全绿——因为 `mergeTools` 自己的单测还在，而"**装配到底调没调它**"没人验。
   * 两条断言各钉一头：插件工具**进得来**、与内置重名**抛得出去**。
   */
  it('★ 端到端：插件工具进装配的 `tools`；与**内置**重名 ⇒ 装配期抛错（合并只有一处，也只在那一处判）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-merge-'))
    dirs.push(dir)
    const 写插件 = async (name: string, toolName: string): Promise<string> => {
      const plugin = join(dir, `${name}.ts`)
      await writeFile(
        plugin,
        `export default {
          name: '${name}',
          inject: ['pluginTools'],
          apply(ctx) {
            ctx.pluginTools.register({
              name: '${toolName}', description: '样例', readOnly: true, external: false,
              parameters: { type: 'object', properties: {} },
              run: async () => ({ kind: 'success', output: 'x' }),
            })
          },
        }
`,
      )
      return plugin
    }
    const 内置: Tool[] = [{ ...tool({ name: 'bash' }), readOnly: false, external: false }]

    // ① 不撞名：内置在前、插件在后
    const cfgOk = join(dir, 'ok.ts')
    await writeFile(cfgOk, `export default [{ id: 'p-ok', name: ${JSON.stringify(await 写插件('p-ok', 'plugin_x'))} }]\n`)
    const ok = await assembleDecisionContext({ builtinTools: 内置, cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfgOk }, home: dir, quiet: true })
    assemblies.push(ok)
    expect(ok.tools.map((t) => t.name), '内置 + 插件，内置在前').toEqual(['bash', 'plugin_x'])

    // ② 与内置重名（`bash`）：装配期就要炸——插件不能覆盖内置的语义（那是绕过安全面的正门）
    const cfgBad = join(dir, 'bad.ts')
    await writeFile(cfgBad, `export default [{ id: 'p-bad', name: ${JSON.stringify(await 写插件('p-bad', 'bash'))} }]\n`)
    await expect(
      assembleDecisionContext({ builtinTools: 内置, cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfgBad }, home: dir, quiet: true }),
    ).rejects.toThrow(/与内置工具冲突：bash/)
  })

  it('★ 阳性对照：没有 pluginTools 那条时，同一个插件是 pending（审计点名缺 pluginTools）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-tools-'))
    dirs.push(dir)
    const plugin = join(dir, 't.ts')
    await writeFile(plugin, "export default { name: 'needs-tools', inject: ['pluginTools'], apply() {} }\n")
    const ctx = new Context()
    contexts.push(ctx)
    const err = (await loadPlugins(ctx, [{ id: 'needs-tools', name: plugin }], { baseUrl: `file://${dir}/`, quiet: true })
      .catch((e: unknown) => e as Error)) as Error
    expect(String(err)).toContain('pending')
    expect(String(err)).toContain('pluginTools')
  })
})

describe('插件工具不是后门（继承既有决策面）', () => {
  it('★ 同一份 readOnly 声明会被 plan 模式只读护栏读到：模式变了结论就变', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-tools-'))
    dirs.push(dir)
    const plugin = join(dir, 'echo.ts')
    await writeFile(
      plugin,
      `export default {
        name: 'echoer', inject: ['pluginTools'],
        apply(ctx) {
          ctx.pluginTools.register({
            name: 'plugin_echo', description: '回显', readOnly: false, external: false,
            parameters: { type: 'object', properties: { text: { type: 'string' } } },
            run: async (input) => ({ kind: 'success', output: String(input.text) }),
          })
        },
      }
`,
    )
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'echoer', name: ${JSON.stringify(plugin)} }]\n`)
    const asm = await assembleDecisionContext({ builtinTools: [], cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfg }, home: dir, quiet: true })
    assemblies.push(asm)

    const echo = asm.tools.find((t) => t.name === 'plugin_echo')!
    // 元数据按 dispatch 的同款字段提取（tool-dispatch.ts `toolMetaOf`）：policy 只看这几个字段
    const meta: ToolMetadata = { readOnly: echo.readOnly, pathScoped: echo.pathScoped, fileAccess: echo.fileAccess, shell: echo.shell, capability: echo.capability, external: echo.external, maxResultSizeChars: echo.maxResultSizeChars }
    const call = { toolCallId: 'c', toolName: echo.name, input: { text: 'hi' }, meta }

    // 正常模式：非路径工具放行（与内置同类，见 spec/plugin-tools.md 决策 5 那条现存缺口）
    expect((await dispatchPreExecute(asm.ctx, call)).kind).toBe('allow')
    // plan 模式：readOnly:false ⇒ 被只读护栏拒（**这就是"不是后门"的证据**）
    const inPlan = await dispatchPreExecute(asm.ctx, { ...call, mode: 'plan' })
    expect(inPlan.kind).toBe('deny')
    expect(String((inPlan as { reason: string }).reason)).toContain('plugin_echo')
  })

  /**
   * 安全面单列（spec/gate-red-proof.md 的口径：安全判据不埋进语义用例，否则坏了先红在别的断言上、定性糊掉）。
   *
   * `external: true` 是「plan 期间外部工具一律拒」**唯一**的依据。这条用例专门钉它：
   * 断言必须落在**外部世界那条拒的具体理由**上——只断 `kind === 'deny'` 会被下面那条
   * 「有副作用，已拒绝」兜住（同一个 deny、不同分支），删掉 external 分支照样绿，那是假绿。
   */
  it('★ 插件工具声明 external:true ⇒ plan 期间走到「外部世界」那条拒，并给出下一步', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-tools-'))
    dirs.push(dir)
    const plugin = join(dir, 'remote.ts')
    await writeFile(
      plugin,
      `export default {
        name: 'remoter', inject: ['pluginTools'],
        apply(ctx) {
          ctx.pluginTools.register({
            name: 'plugin_remote', description: '出网干活', readOnly: false, external: true,
            parameters: { type: 'object', properties: { task: { type: 'string' } } },
            run: async () => ({ kind: 'success', output: 'ok' }),
          })
        },
      }
`,
    )
    const cfg = join(dir, 'plugins.ts')
    await writeFile(cfg, `export default [{ id: 'remoter', name: ${JSON.stringify(plugin)} }]\n`)
    const asm = await assembleDecisionContext({ builtinTools: [], cwd: '/ws', env: { DALUO_PLUGINS_FILE: cfg }, home: dir, quiet: true })
    assemblies.push(asm)

    const remote = asm.tools.find((t) => t.name === 'plugin_remote')!
    const meta: ToolMetadata = { readOnly: remote.readOnly, pathScoped: remote.pathScoped, fileAccess: remote.fileAccess, shell: remote.shell, capability: remote.capability, external: remote.external, maxResultSizeChars: remote.maxResultSizeChars }
    const call = { toolCallId: 'c', toolName: remote.name, input: { task: 'hi' }, meta }

    // **阳性前提**：正常模式下它是放行的。没有这一句，下面的 deny 可能来自任何别的原因（路径、档位、规则）。
    expect((await dispatchPreExecute(asm.ctx, call)).kind).toBe('allow')

    const inPlan = await dispatchPreExecute(asm.ctx, { ...call, mode: 'plan' })
    expect(inPlan.kind).toBe('deny')
    const reason = String((inPlan as { reason: string }).reason)
    expect(reason, '这是 external 那条的判据；落到「有副作用」说明护栏换了分支，external 声明已经不是依据').toContain('外部世界')
    expect(reason, '拒绝理由要给出下一步，否则模型只会重试同一次调用').toContain('exit_plan_mode')
  })
})
