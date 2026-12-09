/**
 * 外部子智能体插件：把 **Codex / Claude Code 当作一次性子智能体派发**。
 *
 * **形态判定（照用户 2026-11-05 拍板的细化判据 `packages/lsp/src/index.ts:9-12`）**：
 * 「plugin 只适合『纯工具形态、无宿主面消费』的能力」。外部子智能体三条全不命中——
 * ①没有 probe 要透出给宿主面；②没有跨会话的 manager 要 close（一次调用一个子进程，即用即弃）；
 * ③不需要 doctor 直连探测（探测只决定「注册不注册」与「报什么原因」）。⇒ 本包是**纯插件**，
 * core 一行不改（除 `Tool.cwdScoped` 那处通用注入缺口）。
 *
 * **与 DSH 两个 provider 包的对应关系**：那边是 `dsh-tool-subagent`（通用派发工具）+
 * `dsh-subagent-codex` / `dsh-subagent-claude-code`（两个 provider 包）。大罗这边不需要三层：
 * 一个插件实例就是一个装配期固定好的 provider，不需要 `ctx.subagents` 那张注册表 ——
 * 模型仍然**不能自己选 provider**（两个工具各自具名），纪律一致而部件更少。
 *
 * **与内置 `subagent` 工具的关系**：二者**不同命**。内置 `subagent` 派的是同一套 agent 循环
 * （同一个 LLM 客户端、同一张工具表、`subagent/start` · `subagent/report` 事件、停顿看门狗、
 * 隔离工作树）；本插件派的是**别的产品**，它有自己的模型、自己的工具、自己的权限模型，
 * 大罗只拿得到最终答案。两条路并存，模型按名字选。
 *
 * **已知边界（必须明说，不假装覆盖）**：外部 agent 一旦跑起来，它内部做什么大罗管不了。
 * 大罗能管的只有两下——**要不要派它**（插件工具 `readOnly: false` + `external: true`，
 * 走 policy 的档位 gate，低档会问用户）与**跑多久**（`signal` 取消 + 墙钟上限）。
 */
import { claudeArgv, runClaudeCode } from './claude.ts'
import { codexArgv, runCodexCode } from './codex.ts'
import { detectAgent, type ExternalProduct } from './detect.ts'
import { externalAgentEnv } from './env.ts'

/**
 * 宿主上下文——**自定最小结构类型，不 import `@daluo/cordis`**。
 *
 * 理由与本仓另一个产品插件 `plugin-boot-animation` 一致：插件的发布形态是**零 `@daluo/*` 依赖**，
 * 连类型也不引。引了就是幽灵依赖（`check:hygiene` 直接红；而且消费者机器上能不能解析全看侥幸）。
 * 这里只声明本插件真正用到的那三样——多写就是把宿主的实现细节抄进来，将来宿主改内部形状时
 * 这份抄件会静默过期。
 */
export interface ExternalSubagentHostContext {
  /** 工具注册表（`inject` 保证它在才激活）。 */
  pluginTools: { register(tool: ExternalSubagentTool): () => void }
  /** cordis 的 effect：装配期起副作用，卸载时按返回的 disposer 收口。 */
  effect(setup: () => Promise<() => void>): unknown
  logger?: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
}

/**
 * 注册进宿主的工具形状——`packages/core/src/agent/tool.ts` 与
 * `packages/core/src/plugin/tools.ts` 要求的**结构子集**（同样不 import 那些包）。
 * 字段语义以那两处为准：`readOnly` / `external` 是必填，`cwdScoped` 见 `Tool.cwdScoped`。
 */
export interface ExternalSubagentTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  readOnly: false
  external: true
  cwdScoped: true
  run(
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ kind: 'success'; output: string } | { kind: 'error'; message: string }>
}

/** 插件名（装配审计里显示的就是它）。 */
export const PLUGIN_NAME = '@daluo/plugin-external-subagent'

/** 服务依赖：注册表缺席 ⇒ 本插件不装（审计会报 pending 并点名缺哪个服务）。 */
export const inject = ['pluginTools']

/** 缺省墙钟上限：一次委派可能跑几十分钟。 */
const DEFAULT_TIMEOUT_MS = 30 * 60_000

/** 单个产品的工具配置。 */
export interface AgentToolConfig {
  /** 工具名（缺省见 `DEFAULT_TOOL_NAMES`）。自定义名必须避让内置工具，否则装配期撞名会抛。 */
  toolName?: string
  /** 产品**原生**模型名，原样传给产品；省略 = 用用户自己的产品设置。 */
  model?: string
  /** 追加在产品固定参数之后的原始参数（逃生口，例如 `["--strict-mcp-config"]`）。 */
  args?: string[]
  /** 显式叠加在子进程环境上的变量（白名单之外要用的东西放这儿）。 */
  env?: Record<string, string>
  /** 本次产品自己的墙钟上限（毫秒）。 */
  timeoutMs?: number
}

/** 插件配置。**给出某个产品即注册它的工具**，省略 = 这一个不装。 */
export interface ExternalSubagentConfig {
  claudeCode?: AgentToolConfig | false
  codex?: AgentToolConfig | false
  timeoutMs?: number
}

/** 缺省工具名。与内置 `subagent` 不撞是硬要求（`mergeTools` 撞名即抛）。 */
export const DEFAULT_TOOL_NAMES: Record<ExternalProduct, string> = {
  'claude-code': 'subagent_claude_code',
  codex: 'subagent_codex',
}

/** 产品在人话里的名字（工具描述与错误文案共用）。 */
const PRODUCT_LABEL: Record<ExternalProduct, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

interface ResolvedTool {
  readonly product: ExternalProduct
  readonly toolName: string
  readonly bin: string
  readonly version: string
  readonly config: AgentToolConfig
}

/**
 * 校验插件配置。**坏配置一律抛**（装配期就报，不留到第一次委派）。
 */
/**
 * 归一化配置。
 *
 * **没有配置（`undefined` / `null`）= 两个产品都启用**：插件的装载方式有两种，
 * `daluo.plugins.ts` 能带 `config`、`DALUO_PLUGINS` 这条 env 不能（loader 给的条目只有
 * `{id, name}`）。如果"没配置"等于"什么都不装"，那么用 env 装插件的人会看到「已装载」
 * 而工具面空着——**最坏的一种**：审计说装上了，实际一个工具都没有。所以缺省按「装了哪个
 * 产品就用哪个」来（探测不到的那个仍然不注册，见 `detectAgent`）。
 *
 * **给了对象就逐键认**：写了的才算启用，没写的**不装**（想只装 codex 就写
 * `{ codex: {}, claudeCode: false }` 或干脆只写 `codex`）；`false` 显式关掉。
 * 空对象 `{}` = 一个都不要（warn 会说清）。
 */
export function resolveConfig(raw: unknown): ExternalSubagentConfig {
  if (raw === undefined || raw === null) return { claudeCode: {}, codex: {} }
  if (typeof raw !== 'object') throw new Error(`${PLUGIN_NAME}：配置必须是对象`)
  const config = raw as Record<string, unknown>
  const out: ExternalSubagentConfig = {}
  for (const key of ['claudeCode', 'codex'] as const) {
    const value = config[key]
    if (value === undefined || value === false) continue
    if (typeof value !== 'object' || value === null) throw new Error(`${PLUGIN_NAME}：${key} 必须是对象或 false`)
    const item = value as Record<string, unknown>
    for (const field of ['toolName', 'model'] as const) {
      if (item[field] !== undefined && (typeof item[field] !== 'string' || (item[field] as string).trim() === '')) {
        throw new Error(`${PLUGIN_NAME}：${key}.${field} 必须是非空字符串`)
      }
    }
    if (item.args !== undefined && (!Array.isArray(item.args) || item.args.some((a) => typeof a !== 'string'))) {
      throw new Error(`${PLUGIN_NAME}：${key}.args 必须是字符串数组`)
    }
    if (item.env !== undefined && (typeof item.env !== 'object' || item.env === null)) {
      throw new Error(`${PLUGIN_NAME}：${key}.env 必须是对象`)
    }
    if (item.timeoutMs !== undefined && (typeof item.timeoutMs !== 'number' || item.timeoutMs <= 0)) {
      throw new Error(`${PLUGIN_NAME}：${key}.timeoutMs 必须是正数`)
    }
    out[key] = item as AgentToolConfig
  }
  if (config.timeoutMs !== undefined) {
    if (typeof config.timeoutMs !== 'number' || config.timeoutMs <= 0) throw new Error(`${PLUGIN_NAME}：timeoutMs 必须是正数`)
    out.timeoutMs = config.timeoutMs
  }
  return out
}

/**
 * 工具描述。**只写事实与边界，不写"什么时候该派我"的触发引导。**
 *
 * 描述是**每轮常驻的请求前缀**：一句「想要独立视角的计划就派它」会摊在每一次请求上，长期把模型往
 * 「派外部」轻推——那是产品替用户做的决定，不是能力本身。什么时候想要第二意见由模型判断、由用户
 * 决定（装不装这个插件才是那个开关）。这里只留它**做不到**的事（计划模式下派不了），因为那是模型
 * 猜不出来的事实，不知道就会反复撞同一次拒绝。
 */
function descriptionOf(product: ExternalProduct, toolName: string): string {
  const label = PRODUCT_LABEL[product]
  return [
    `把一段自包含的任务交给 ${label} 在**父会话的工作目录**里一次性跑完，返回它的最终答案。`,
    '',
    '什么时候用：这件事需要**该产品自己的模型、工具与权限模型**（例如它已登录的订阅、它自己的 MCP 与规则），',
    '或者你想拿一份独立视角的产物。要同一套大罗能力、需要中途改方向或续接对话，用内置 `subagent` 工具。',
    '',
    '边界（都是设计如此，不是缺陷）：',
    `- **一次性**：每次调用一个全新进程、一个轮次，不能去它那里续接、追加输入或恢复对话；要接着做就再派一次并交代上下文。`,
    `- **只回最终答案**：它的推理、工具活动、终端输出都不进本会话——你看不到它中间做了什么。`,
    `- **原生设置是权威**：它用用户自己的 ${label} 配置与登录态，本会话的权限规则不约束它内部（本会话只决定"要不要派它"）。`,
    `- **计划模式下派不了**：plan 期间只做只读探索，而本工具会把内容发到外部（数据出网），调用会被直接拒绝。`,
    `  顺序错了不用绕：要么先派完再进计划模式，要么先提交计划（退出计划模式）、恢复正常后再派。`,
    `- 失败会给出固定类别（${'limit/access-policy/service/transport/product-error/invalid-result/process/timeout/aborted'}），不暴露产品内部细节。`,
    `- 工具名：${toolName}。`,
  ].join('\n')
}

/** 工具的 JSON schema：只有一个必填的 `task`。**不给模型选模型/权限/环境的口子**。 */
const PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {
    task: {
      type: 'string',
      description:
        '要它完成的**自包含**任务：它看不到本会话的任何上下文，所以目标、约束、相关文件路径、' +
        '验收标准都要写进来。它会在父会话的工作目录里执行。',
    },
  },
  required: ['task'],
}

/**
 * 工具的**声明面**（与运行无关的那几个字段）。
 *
 * **为什么单独提出来**：`external: true` 不是装饰——plan 模式下「external 工具一律拒」这条护栏
 * （`packages/core/src/agent/policy.ts:402-404`）**只认这个字段**。有人为了「计划模式里也能派」
 * 把它改成 `false`，护栏会**静默消失**（没有任何报错，模型照常派、数据照常出网）。
 * 提成纯函数才能用判据钉住它，而不必真去 spawn 一个产品来探测。
 */
export function toolDefinition(product: ExternalProduct, toolName: string): {
  name: string
  description: string
  parameters: Record<string, unknown>
  readOnly: false
  external: true
  cwdScoped: true
} {
  return {
    name: toolName,
    description: descriptionOf(product, toolName),
    parameters: PARAMETERS,
    /** 它会写文件、跑命令 —— 绝不可能是只读。 */
    readOnly: false,
    /**
     * 它必然出网（要走产品自己的模型服务）。插件工具这个字段必填，理由见 `toolProblem`。
     * **不许为了绕过 plan 模式改成 false**：那是在删护栏，不是在加能力。
     */
    external: true,
    /** 工作目录由 dispatch 注入（`Tool.cwdScoped`）——模型不能指定在哪儿跑。 */
    cwdScoped: true,
  }
}

/** 造一个插件工具的完整 `Tool` 对象（`packages/core/src/plugin/tools.ts:49-56` 的必填面全给齐）。 */
function createTool(
  resolved: ResolvedTool,
  defaultTimeoutMs: number,
  log: (line: string) => void,
): ExternalSubagentTool {
  const { product, toolName, bin, version, config } = resolved
  const label = PRODUCT_LABEL[product]
  return {
    ...toolDefinition(product, toolName),
    async run(input: Record<string, unknown>, signal?: AbortSignal) {
      const task = typeof input.task === 'string' ? input.task.trim() : ''
      if (task === '') return { kind: 'error' as const, message: `${toolName}：缺少 task（要它做的事要完整写进 task，它看不到本会话上下文）` }
      const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd()
      const timeoutMs = config.timeoutMs ?? defaultTimeoutMs

      const started = Date.now()
      log(`${toolName}: 派给 ${label} ${version}（cwd=${cwd}，上限 ${Math.round(timeoutMs / 1000)}s）`)
      try {
        // 两个驱动同形（`ClaudeRunSpec` / `CodexRunSpec`），差别全在各自的 argv 构造与终态解析里。
        const run = product === 'claude-code' ? runClaudeCode : runCodexCode
        const result = await run({
          bin,
          prompt: task,
          cwd,
          model: config.model,
          extraArgs: config.args,
          env: externalAgentEnv({ extra: config.env }),
          signal,
          timeoutMs,
        })
        const elapsed = Math.round((Date.now() - started) / 1000)
        if (result.ok) return { kind: 'success' as const, output: `${label}（${elapsed}s）：\n${result.reply}` }
        return { kind: 'error' as const, message: `${label} 委派失败 [${result.category}]（${elapsed}s）：${result.detail}` }
      } catch (error) {
        // runExternal 自己不抛；走到这里说明是插件侧 bug。如实报，不吞。
        const message = error instanceof Error ? error.message : String(error)
        return { kind: 'error' as const, message: `${label} 委派失败（插件内部错误）：${message}` }
      }
    },
  }
}

/**
 * 插件入口。
 *
 * **探测失败不抛**：某个产品没装不该让整个插件装配失败（另一个产品可能装了）。
 * 未装的那个**不注册工具**，并把原因交给装配审计之外的一条自白 —— 工具面保持干净
 * （不注册一个"一调就报未安装"的假工具），原因也不吞。
 */
const plugin = {
  name: PLUGIN_NAME,
  inject,

  async apply(ctx: ExternalSubagentHostContext, rawConfig?: unknown): Promise<void> {
    const config = resolveConfig(rawConfig)
    const log = (line: string): void => {
      if (ctx.logger !== undefined) ctx.logger.info(line)
      else process.stderr.write(`${line}\n`)
    }
    const warn = (line: string): void => {
      if (ctx.logger !== undefined) ctx.logger.warn(line)
      else process.stderr.write(`${line}\n`)
    }

    const wanted: ExternalProduct[] = []
    if (config.claudeCode !== undefined) wanted.push('claude-code')
    if (config.codex !== undefined) wanted.push('codex')
    if (wanted.length === 0) {
      warn(`${PLUGIN_NAME}：配置里没有启用任何产品（写 claudeCode: {} 或 codex: {}）——本插件不注册工具`)
      return
    }

    await ctx.effect(async () => {
      const disposers: (() => void)[] = []
      try {
        for (const product of wanted) {
          const detected = await detectAgent(product)
          if (!detected.ok) {
            warn(`${PLUGIN_NAME}：${product} 不注册 —— ${detected.detail}`)
            continue
          }
          const toolConfig = (product === 'claude-code' ? config.claudeCode : config.codex) as AgentToolConfig
          const toolName = toolConfig.toolName ?? DEFAULT_TOOL_NAMES[product]
          disposers.push(
            ctx.pluginTools.register(
              createTool(
                { product, toolName, bin: detected.agent.bin, version: detected.agent.version, config: toolConfig },
                config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
                log,
              ),
            ),
          )
        }
        if (disposers.length === 0) warn(`${PLUGIN_NAME}：没有可用的产品，本插件没有注册任何工具`)
        return () => {
          for (const dispose of disposers) dispose()
        }
      } catch (error) {
        for (const dispose of disposers) dispose()
        throw error
      }
    })
  },
}

export { claudeArgv, parseClaudeLine, runClaudeCode, type ClaudeRunSpec } from './claude.ts'
export { classifyCodexFailure, codexArgv, createCodexTerminalParser, runCodexCode, type CodexRunSpec } from './codex.ts'
export { detectAgent, parseVersion, usableCandidates, versionAtLeast, MINIMUM_VERSIONS } from './detect.ts'
export { externalAgentEnv } from './env.ts'
export { failureText, MAX_STDOUT_LINE_BYTES, runExternal, type ExternalFailure, type TerminalOutcome } from './run.ts'
export type { DetectedAgent, DetectResult } from './detect.ts'

export default plugin
