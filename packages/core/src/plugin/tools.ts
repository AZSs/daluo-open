/**
 * 插件贡献工具（`spec/plugin-tools.md`）：注册面 + 合并规则。
 *
 * **为什么注册表做成 cordis Service**（与 `plugin-ui` 同款）：注册项的生命周期**就是**装配的生命周期——
 * 插件用 `inject: ['pluginTools']` 表达「注册表不在时我不装」，卸载时注册项随 disposer 消失。
 * 这与 `ToolRegistry` 刻意**不**做 Service 并不矛盾：那是 **per-run** 新建、与 fiber 生命周期错位
 * （`spec/tool-registry.md:12` 的原文）；这里是 **per-assembly**。同一件事在两种生命周期下答案不同。
 *
 * **合并只做一件事、但它是本片最重要的规则**：撞名**一律抛错**。理由不是洁癖——policy 是按工具的
 * `meta`（readOnly / shell / pathScoped）做判定的，一个插件把工具叫 `bash` 会让「policy 看到的语义」
 * 与「实际执行的东西」分离，那是绕过安全面的正门。
 */
import { Context, Service } from '@daluo/cordis'
import { resolveToolName } from '../agent/tool-aliases.ts'
import type { Tool } from '../agent/tool.ts'

/** 服务名（插件 `inject: ['pluginTools']` 消费）。 */
export const PLUGIN_TOOLS_SERVICE = 'pluginTools'

declare module '@daluo/cordis' {
  interface Context {
    /** 插件工具注册表（由装配在用户插件之前提供）。 */
    pluginTools: PluginToolRegistry
  }
}

/** 工具定义不合法（注册时即报，别等 dispatch 才发现）。 */
export class PluginToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PluginToolError'
  }
}

/**
 * 形状校验：**照抄 `Tool` 契约的硬约束**，不给插件留例外。
 * `readOnly` 必须显式是布尔——那是「消除按工具名猜只读与否」的支点，插件工具若可省，
 * 那条纪律立刻破功（policy 会看到 `undefined` 走进"非路径工具放行"那条兜底）。
 * `external` 同样必填，理由更硬：**第三方工具默认该被当成"会出网"**，让作者显式说"我不出网"，
 * 而不是由宿主替他假设（假设错了就是静默放行）。
 */
export function toolProblem(tool: Tool): string | undefined {
  if (typeof tool?.name !== 'string' || tool.name.trim() === '') return '插件工具缺 `name`'
  if (typeof tool.description !== 'string' || tool.description.trim() === '') return `插件工具 ${tool.name} 缺 \`description\``
  if (typeof tool.readOnly !== 'boolean') return `插件工具 ${tool.name} 必须显式声明 \`readOnly\`（true/false）`
  if (typeof tool.external !== 'boolean') return `插件工具 ${tool.name} 必须显式声明 \`external\`（是否直接触达外部世界）`
  if (typeof tool.parameters !== 'object' || tool.parameters === null) return `插件工具 ${tool.name} 的 \`parameters\` 要是对象`
  if (typeof tool.run !== 'function') return `插件工具 ${tool.name} 缺 \`run\``
  if (tool.present !== undefined && typeof tool.present !== 'function') return `插件工具 ${tool.name} 的 \`present\` 要是函数`
  return undefined
}

/** 插件工具注册表（挂在 ctx 上；生命周期归提供它的 fiber）。 */
export class PluginToolRegistry extends Service<never> {
  private readonly tools = new Map<string, Tool>()

  constructor(ctx: Context) {
    super(ctx, PLUGIN_TOOLS_SERVICE)
  }

  /** 注册一个工具。返回 disposer（幂等）。重名或形状不合法 → 抛错。 */
  register(tool: Tool): () => void {
    const problem = toolProblem(tool)
    if (problem !== undefined) throw new PluginToolError(problem)
    if (this.tools.has(tool.name)) throw new PluginToolError(`插件工具重名：${tool.name}`)
    this.tools.set(tool.name, tool)
    let done = false
    return () => {
      if (done) return
      done = true
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name)
    }
  }

  list(): Tool[] {
    return [...this.tools.values()]
  }
}

/**
 * 合并内置工具与插件工具（决策 4：判定只有这一份，三个载体各调一次）。
 *
 * **撞名抛错而不是覆盖**（决策 3）：消息点名工具名与归属，让作者改名；
 * 想改内置能力的语义应当走配置或开关，而不是抢名字。
 */
export function mergeTools(builtin: readonly Tool[], plugin: readonly Tool[]): Tool[] {
  if (plugin.length === 0) return [...builtin]
  const builtinNames = new Set(builtin.map((t) => t.name))
  const seen = new Set(builtinNames)
  const out = [...builtin]
  for (const tool of plugin) {
    // **等价类撞名也算撞名**（`T-05`）：`Read`/`read`、`read_file`/`read`、`Task`/`subagent`
    // 在模型眼里是同一把工具的不同写法。精确相等那道闸挡不住它们，于是一个叫 `Read` 的插件工具
    // 会让模型按别的 harness 习惯写的名字**精确命中它**——正是撞名守卫要防的「看起来像内置、实际是别的」。
    const 等价 = [...seen].find((n) =>
      n === tool.name
      || resolveToolName(tool.name, [n]) === n
      || resolveToolName(n, [tool.name]) === tool.name,
    )
    if (等价 !== undefined) {
      const where = builtinNames.has(等价) ? '内置' : '插件'
      const 怎么同 = 等价 === tool.name ? '' : `（与 ${等价} 按大小写/旧名/别名视为同名）`
      throw new PluginToolError(`插件工具名与${where}工具冲突：${tool.name}${怎么同}（插件工具不能覆盖既有工具，请改名）`)
    }
    seen.add(tool.name)
    out.push(tool)
  }
  return out
}

/** 把注册表挂到 ctx 上（装配在**用户插件之前**装载它，同 `pluginUi`）。 */
export function pluginToolsProvider(): { name: string; apply(ctx: Context): void } {
  return {
    name: 'plugin-tools',
    apply(ctx: Context) {
      new PluginToolRegistry(ctx)
    },
  }
}
