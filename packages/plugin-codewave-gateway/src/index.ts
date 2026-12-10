/**
 * codewave-gateway 的大罗插件（cordis 插件对象）。
 *
 * 两半能力（与 dsh 版对应，但接线方式换了）：
 * 1. **本地代理**：`apply` 时 spawn 一个子进程跑 `src/proxy.ts`（`process.execPath` + 绝对路径），
 *    生命周期挂在 `ctx.effect` 上——插件卸载时 SIGTERM 收口。日志经 stdio 转发到 `ctx.logger`。
 * 2. **provider**：dsh 版靠 `cordis.patch.yml` 改 `llm-pi-ai.config.providers`；大罗没有那层 patch，
 *    等价物是**幂等写**用户配置 `~/.config/daluo/config.json`（`src/provider.ts`）。写失败只 warn，
 *    不拖垮会话（用户仍可在设置里手工加 provider）。
 *
 * 页面侧只贡献**一行开关**（`ctx.pluginUi.register`，`spec/plugin-ui.md`）：页面只画，
 * 起停行为在宿主侧（这里的 `runtime`）。
 *
 * 端口被占不是错误：先探测 `/healthz`，已健康 ⇒ 复用并标「由已运行的实例提供」；
 * 不健康 ⇒ warn 一条可行动的日志（换端口 / 停掉占用进程）。
 *
 * 运行时**零依赖**：只 import `node:` 内置模块与同包相对模块。插件要能被任意已安装的大罗
 * 以绝对路径 import，不能依赖 `@daluo/*` 的包解析。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

import {
  configFileFor,
  ensureCodewaveProvider,
  providerSpecFor,
  type CodewaveProviderSpec,
} from './provider.ts'

/** 本包在 `cordis.patch.yml` 时代的名字（也是 cordis 插件名 / 设置行 id 的来源）。 */
const PLUGIN_NAME = 'codewave-gateway'
/** 设置行 id：全局唯一（重复注册会抛）。 */
const ROW_ID = 'codewave-gateway'
/** 子进程入口（绝对路径：不依赖 cwd）。 */
const PROXY_PATH = fileURLToPath(new URL('./proxy.ts', import.meta.url))

/** 本地代理的 `/healthz` 探测超时（端口复用判定用；不要拖慢会话启动）。 */
const HEALTH_PROBE_TIMEOUT_MS = 800
/** 子进程拉起后等它真正 listen 的上限。 */
const START_READY_TIMEOUT_MS = 5000

/** 插件 config 的已解析形态（字段与 README 一致）。 */
interface ResolvedGatewayConfig {
  port: number
  host: string
  autoProvider: boolean
  providerId: string
  providerName: string
  models: readonly string[] | undefined
}

/**
 * 插件运行期需要的最小 ctx 面（结构性声明，不 import `@daluo/cordis`）。
 * 真跑时 cordis 传进来的是完整 `Context`，结构上满足这些成员。
 */
interface LoggerLike {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
}

interface PluginUiRowLike {
  id: string
  label: string
  kind: 'toggle'
  get(): unknown
  set(value: boolean | string): void | Promise<void>
  note?: string
}

interface PluginUiRegistryLike {
  register(row: PluginUiRowLike): () => void
}

type EffectDisposer = () => void | Promise<void>

interface PluginContextLike {
  pluginUi: PluginUiRegistryLike
  logger?: LoggerLike
  effect(execute: () => EffectDisposer | Promise<EffectDisposer>): unknown
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** `/healthz` 可达且 `ok === true`。任何异常（连不上/超时/非 JSON）都算不健康。 */
async function probeHealthz(baseUrl: string): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HEALTH_PROBE_TIMEOUT_MS)
  try {
    const response = await fetch(`${baseUrl}/healthz`, { signal: controller.signal })
    if (!response.ok) return false
    const body = (await response.json()) as { ok?: unknown }
    return body.ok === true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function parsePort(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 65535) {
    throw new Error(`${PLUGIN_NAME}：${label} 必须是 1..65535 的整数（收到 ${JSON.stringify(value)}）`)
  }
  return value
}

function optionalName(value: unknown, fallback: string, label: string): string {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${PLUGIN_NAME}：${label} 必须是非空字符串（收到 ${JSON.stringify(value)}）`)
  }
  return value.trim()
}

/**
 * 解析插件 config（形状见 README）。**坏值 fail loud**：静默回落缺省会让「我设了端口」变成
 * 「其实一直是 8787」，那种事只会在下一次调试端口占用时暴露。
 */
export function resolveGatewayConfig(raw: unknown): ResolvedGatewayConfig {
  if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) {
    throw new Error(`${PLUGIN_NAME}：config 必须是对象（收到 ${JSON.stringify(raw)}）`)
  }
  const config = (raw ?? {}) as Record<string, unknown>
  const port =
    config.port === undefined
      ? parsePort(process.env.WAVE_PROXY_PORT === undefined ? 8787 : Number(process.env.WAVE_PROXY_PORT), 'WAVE_PROXY_PORT')
      : parsePort(config.port, 'config.port')
  const host =
    config.host === undefined
      ? (process.env.WAVE_PROXY_HOST ?? '').trim() || '127.0.0.1'
      : optionalName(config.host, '127.0.0.1', 'config.host')
  const autoProvider = config.autoProvider !== false
  const providerId = optionalName(config.providerId, 'codewave', 'config.providerId')
  const providerName = optionalName(config.providerName, 'CodeWave 测试环境', 'config.providerName')
  let models: readonly string[] | undefined
  if (config.models !== undefined) {
    if (!Array.isArray(config.models)) {
      throw new Error(`${PLUGIN_NAME}：config.models 必须是字符串数组（收到 ${JSON.stringify(config.models)}）`)
    }
    const names = config.models.map((item: unknown) => {
      if (typeof item !== 'string' || item.trim() === '') {
        throw new Error(`${PLUGIN_NAME}：config.models 里只能是非空字符串（收到 ${JSON.stringify(item)}）`)
      }
      return item.trim()
    })
    models = names.length > 0 ? names : undefined
  }
  return { port, host, autoProvider, providerId, providerName, models }
}

interface GatewayRuntime {
  start(): Promise<void>
  stop(): Promise<void>
  isUp(): boolean
  note(): string
}

/** 运行态：子进程 / 外部已有实例 / 空。**进程内状态，进程死即灭**（不是会话真相）。 */
type RuntimeState = 'idle' | 'running' | 'external'

function createRuntime(ctx: PluginContextLike, config: ResolvedGatewayConfig): GatewayRuntime {
  const baseUrl = `http://127.0.0.1:${config.port}`
  const info = (line: string): void => {
    if (ctx.logger !== undefined) ctx.logger.info(line)
    else process.stderr.write(`${line}\n`)
  }
  const warn = (line: string): void => {
    if (ctx.logger !== undefined) ctx.logger.warn(line)
    else process.stderr.write(`${line}\n`)
  }
  const relay = (chunk: string, stderr: boolean): void => {
    for (const raw of chunk.split('\n')) {
      const line = raw.trimEnd()
      if (line === '') continue
      if (stderr && /(?:WARN|ERROR)/i.test(line)) warn(line)
      else info(line)
    }
  }

  let child: ChildProcess | undefined
  let state: RuntimeState = 'idle'
  let enabled = false
  let stopping = false
  /** start/stop 共用一条队列：调用顺序即执行顺序，enabled 记录最后一次意图。 */
  let queue: Promise<void> = Promise.resolve()
  const enqueue = (op: () => Promise<void>): Promise<void> => {
    const run = queue.then(op, op)
    queue = run.then(() => undefined, () => undefined)
    return run
  }
  /** 收掉一个子进程（先 TERM 再 KILL）；调用方负责先清 child 并置 stopping。 */
  async function killChild(target: ChildProcess): Promise<void> {
    target.kill('SIGTERM')
    if (!(await waitExit(target, 2000))) {
      target.kill('SIGKILL')
      await waitExit(target, 1000)
    }
  }

  /** 等子进程退出（`exitCode/signalCode` 已有值时立即返回）。 */
  function waitExit(process: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (process.exitCode !== null || process.signalCode !== null) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      const listener = (): void => {
        clearTimeout(timer)
        resolve(true)
      }
      const timer = setTimeout(() => {
        process.off('exit', listener)
        resolve(false)
      }, timeoutMs)
      process.once('exit', listener)
    })
  }

  async function waitReady(target: ChildProcess | undefined, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await probeHealthz(baseUrl)) return true
      if (child !== target) return false // 子进程已经退了（exit 处理器会说明原因）
      await delay(50)
    }
    return false
  }

  async function handleExit(code: number | null, signal: NodeJS.Signals | null): Promise<void> {
    if (child !== undefined) child = undefined
    if (state === 'running') state = 'idle'
    if (stopping) return
    if (await probeHealthz(baseUrl)) {
      state = 'external'
      info(`本地代理进程已退出，但 ${baseUrl} 上有健康实例（由已运行的实例提供）`)
      return
    }
    if (code === 0 && signal === null) {
      warn(
        `本地代理退出（code=0）但 ${baseUrl}/healthz 不健康：端口 ${config.port} 可能被其它程序占用。` +
          `换一个 config.port 或停掉占用进程后重试。`,
      )
    } else {
      warn(`本地代理异常退出（code=${String(code)} signal=${String(signal)}）：请看上面的代理日志与 ${baseUrl}/healthz。`)
    }
  }

  async function start(): Promise<void> {
    enabled = true
    return enqueue(async () => {
      // 排队期间最后一次意图可能已经变成 stop：直接收敛，不 spawn。
      if (!enabled) return
      if (state === 'running' || state === 'external') return
      if (await probeHealthz(baseUrl)) {
        if (!enabled) return
        state = 'external'
        info(`端口 ${config.port} 上已有健康实例，复用（由已运行的实例提供）`)
        return
      }
      if (!enabled) return
      const env: Record<string, string | undefined> = {
        ...process.env,
        WAVE_PROXY_PORT: String(config.port),
        WAVE_PROXY_HOST: config.host,
      }
      if (config.models !== undefined) env.WAVE_MODELS = config.models.join(',')
      if (process.versions.electron !== undefined) env.ELECTRON_RUN_AS_NODE = '1'
      const spawned = spawn(process.execPath, [PROXY_PATH], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      child = spawned
      spawned.stdout?.setEncoding('utf8')
      spawned.stderr?.setEncoding('utf8')
      spawned.stdout?.on('data', (chunk: string) => relay(chunk, false))
      spawned.stderr?.on('data', (chunk: string) => relay(chunk, true))
      spawned.on('error', (error: Error) => {
        if (child === spawned) child = undefined // spawn 失败不会再有 exit：让 waitReady 立刻收口
        warn(`本地代理子进程错误：${messageOf(error)} —— 检查 node 可执行文件与源码路径 ${PROXY_PATH}`)
      })
      spawned.on('exit', (code, signal) => {
        void handleExit(code, signal)
      })
      const ready = await waitReady(spawned, START_READY_TIMEOUT_MS)
      if (!enabled) {
        // 等健康期间 stop 已把意图改成 false：自行收干净，队列里的 stop 再兜底。
        if (child === spawned) {
          child = undefined
          stopping = true
          try {
            await killChild(spawned)
          } finally {
            stopping = false
          }
          state = 'idle'
        }
        return
      }
      if (ready) {
        state = 'running'
        info(`本地代理已就绪：${baseUrl}/v1（模型与令牌状态见 ${baseUrl}/healthz）`)
        return
      }
      if (child === spawned) {
        child = undefined
        stopping = true
        try {
          await killChild(spawned)
        } finally {
          stopping = false
        }
        state = 'idle'
        warn(
          `本地代理未在 ${START_READY_TIMEOUT_MS}ms 内就绪（端口 ${config.port}）：可能端口被其它程序占用。` +
            `换一个 config.port 或停掉占用进程后重试。`,
        )
      }
    })
  }

  async function stop(): Promise<void> {
    enabled = false
    return enqueue(async () => {
      stopping = true
      try {
        const target = child
        child = undefined
        if (target !== undefined) await killChild(target)
        if (state === 'external') info('端口仍由已运行的实例提供（那个实例不归本插件管理）')
        state = 'idle'
      } finally {
        stopping = false
      }
    })
  }

  function isUp(): boolean {
    return enabled && (state === 'running' || state === 'external')
  }

  function note(): string {
    const base = `端口 ${config.port}；令牌只在本机 /healthz（不回显令牌）`
    return state === 'external' ? `${base}；由已运行的实例提供` : base
  }

  return { start, stop, isUp, note }
}

/** 插件 config 的公开形状（README 里逐字段说明）。 */
export interface GatewayPluginConfig {
  /** 本地代理监听端口，缺省 8787（也可用 `WAVE_PROXY_PORT`）。 */
  port?: number
  /** 监听地址，缺省 127.0.0.1（也可用 `WAVE_PROXY_HOST`）。 */
  host?: string
  /** 缺省 true：启动时把 codewave provider 幂等写入用户配置。 */
  autoProvider?: boolean
  /** provider id，缺省 `codewave`。 */
  providerId?: string
  /** provider 显示名，缺省 `CodeWave 测试环境`。 */
  providerName?: string
  /** 模型清单，缺省用代理的缺省清单。 */
  models?: string[]
}

/**
 * cordis 插件对象。
 *
 * `inject: ['pluginUi']`：注册表缺席时本插件不装（审计会报 pending + 缺哪个服务），
 * 与 `spec/plugin-ui.md` 决策 2 同口径。
 */
const plugin = {
  name: PLUGIN_NAME,
  inject: ['pluginUi'],

  async apply(ctx: PluginContextLike, rawConfig?: unknown): Promise<void> {
    const config = resolveGatewayConfig(rawConfig)
    const runtime = createRuntime(ctx, config)
    const info = (line: string): void => {
      if (ctx.logger !== undefined) ctx.logger.info(line)
      else process.stderr.write(`${line}\n`)
    }
    const warn = (line: string): void => {
      if (ctx.logger !== undefined) ctx.logger.warn(line)
      else process.stderr.write(`${line}\n`)
    }

    await ctx.effect(async (): Promise<EffectDisposer> => {
      const registered: (() => void)[] = []
      try {
        await runtime.start()

        registered.push(
          ctx.pluginUi.register({
            id: ROW_ID,
            label: 'CodeWave 本地网关',
            kind: 'toggle',
            get: () => runtime.isUp(),
            set: async (value: boolean | string) => {
              if (value === true) await runtime.start()
              else await runtime.stop()
            },
            get note() {
              return runtime.note()
            },
          }),
        )

        if (config.autoProvider) {
          const spec: CodewaveProviderSpec = providerSpecFor({
            port: config.port,
            providerId: config.providerId,
            providerName: config.providerName,
            ...(config.models === undefined ? {} : { models: config.models }),
          })
          const configFile = configFileFor(process.env, homedir())
          try {
            const result = await ensureCodewaveProvider({ configFile, spec })
            if (result.created) {
              info(
                `已把提供方「${spec.name}」写入 ${configFile}；重启后在设置里选它（baseUrl=${spec.baseUrl}）。`,
              )
            } else {
              info(`提供方「${spec.name}」已存在，未改动：${configFile}`)
            }
          } catch (error) {
            warn(
              `未能把提供方写入大罗用户配置：${messageOf(error)} —— ` +
                `可在设置里手工添加：baseUrl=${spec.baseUrl}、apiKey=${spec.apiKey}。本地代理本身不受影响。`,
            )
          }
        }

        return async (): Promise<void> => {
          for (const dispose of registered.reverse()) dispose()
          await runtime.stop()
        }
      } catch (error) {
        for (const dispose of registered) dispose()
        await runtime.stop()
        throw error
      }
    })
  },
}

export default plugin
