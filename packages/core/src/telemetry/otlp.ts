/**
 * **OTLP/HTTP JSON 导出器**（`D-26`，`spec/observability.md`）——无第三方依赖的最小实现。
 *
 * 协议面（Langfuse 官方 OTel 接入）：
 * - `POST <host>/api/public/otel/v1/traces`，`Content-Type: application/json`；
 * - Basic Auth `base64(publicKey:secretKey)`，并带 `x-langfuse-ingestion-version: 4`（实时入账）；
 * - 一次 run = 一条 trace；generation/tool 用 `langfuse.observation.type` + `gen_ai.*` 属性映射。
 *
 * 三条纪律：
 * 1. **默认关闭**：没有 endpoint/keys 就返回 `null`（零开销、零网络）；
 * 2. **失败静默**：导出失败/队列溢出只丢这一批，绝不冒泡到 run（遥测是旁路）；
 * 3. **默认不采集正文**：prompt/回复/工具输入输出不上云，除非显式 `DALUO_OTEL_CAPTURE_CONTENT=1`。
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'

import type { GenerationTelemetry, RunTraceInfo, ToolSpanInfo, 遥测, 遥测Span, 遥测值 } from './types.ts'

export interface OtlpTelemetryConfig {
  /** **完整的 traces 端点**（`…/v1/traces`）。 */
  readonly endpoint: string
  readonly headers: Readonly<Record<string, string>>
  /** 0..1；0 = 全部丢弃（仍可装配，便于临时关采样）。 */
  readonly sampleRatio: number
  /** 是否上传正文（默认 false）。 */
  readonly captureContent: boolean
  readonly serviceName: string
  readonly release?: string
  /** 批量发送阈值/间隔（缺省 20 span / 2s）。 */
  readonly maxBatch?: number
  readonly flushIntervalMs?: number
  /** 单次 POST 超时（缺省 5s）。 */
  readonly timeoutMs?: number
}

const 默认服务名 = 'daluo'
const 正文上限 = 16_000

export function telemetryConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): OtlpTelemetryConfig | null {
  if (env.DALUO_OTEL_DISABLED === '1' || env.DALUO_OTEL_DISABLED === 'true') return null
  const sampleRatio = 解析采样(env.DALUO_OTEL_SAMPLE_RATIO)
  const captureContent = env.DALUO_OTEL_CAPTURE_CONTENT === '1' || env.DALUO_OTEL_CAPTURE_CONTENT === 'true'
  const serviceName = env.DALUO_OTEL_SERVICE_NAME?.trim() || 默认服务名
  const release = env.DALUO_RELEASE?.trim() || undefined

  // ① Langfuse Cloud / 自托管：pk + sk 是显式意图（host 缺省 cloud.langfuse.com）。
  const pk = env.LANGFUSE_PUBLIC_KEY?.trim()
  const sk = env.LANGFUSE_SECRET_KEY?.trim()
  if (pk !== undefined && pk !== '' && sk !== undefined && sk !== '') {
    // 官方 SDK 用 `LANGFUSE_BASE_URL`，本仓先写的是 `LANGFUSE_HOST`——两个都认（前者优先按官方名）。
    const host = (env.LANGFUSE_HOST?.trim() || env.LANGFUSE_BASE_URL?.trim() || 'https://cloud.langfuse.com').replace(/\/+$/u, '')
    return {
      endpoint: `${host}/api/public/otel/v1/traces`,
      headers: {
        Authorization: `Basic ${Buffer.from(`${pk}:${sk}`, 'utf8').toString('base64')}`,
        'x-langfuse-ingestion-version': '4',
      },
      sampleRatio,
      captureContent,
      serviceName,
      ...(release === undefined ? {} : { release }),
    }
  }

  // ② 标准 OTLP：显式 traces 端点优先，否则 base 端点补 `/v1/traces`。
  const tracesEndpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim()
  const baseEndpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()
  const endpoint = tracesEndpoint !== undefined && tracesEndpoint !== ''
    ? tracesEndpoint
    : baseEndpoint !== undefined && baseEndpoint !== ''
      ? `${baseEndpoint.replace(/\/+$/u, '')}/v1/traces`
      : undefined
  if (endpoint === undefined) return null
  return {
    endpoint,
    headers: 解析headers(env.OTEL_EXPORTER_OTLP_HEADERS),
    sampleRatio,
    captureContent,
    serviceName,
    ...(release === undefined ? {} : { release }),
  }
}

function 解析采样(原始: string | undefined): number {
  if (原始 === undefined || 原始.trim() === '') return 1
  const n = Number(原始)
  if (!Number.isFinite(n)) return 1
  return Math.min(1, Math.max(0, n))
}

function 解析headers(原始: string | undefined): Record<string, string> {
  const 出: Record<string, string> = {}
  if (原始 === undefined) return 出
  for (const 段 of 原始.split(',')) {
    const i = 段.indexOf('=')
    if (i <= 0) continue
    const k = 段.slice(0, i).trim()
    const v = 段.slice(i + 1).trim()
    if (k !== '' && v !== '') 出[k] = v
  }
  return 出
}

interface SpanRecord {
  readonly traceId: string
  readonly spanId: string
  readonly parentSpanId?: string
  readonly name: string
  readonly kind: number
  readonly startMs: number
  endMs?: number
  readonly attrs: Record<string, 遥测值>
  status?: { readonly code: number; readonly message?: string }
  firstTokenMs?: number
  retries?: number
  input?: string
  output?: string
}

const 空span: 遥测Span = {
  setAttribute: () => undefined,
  setAttributes: () => undefined,
  setInput: () => undefined,
  setOutput: () => undefined,
  markFirstToken: () => undefined,
  markRetry: () => undefined,
  startAttempt: () => 空span,
  end: () => undefined,
}

class Span implements 遥测Span {
  private readonly 记录: SpanRecord
  private readonly 遥测: OtlpTelemetry
  /** trace 级属性（v4：每个 span 都要带，才能按会话/名字过滤）。 */
  private readonly traceAttrs: Readonly<Record<string, 遥测值>>
  private ended = false

  constructor(遥测: OtlpTelemetry, 记录: SpanRecord, traceAttrs: Readonly<Record<string, 遥测值>> = {}) {
    this.遥测 = 遥测
    this.记录 = 记录
    this.traceAttrs = traceAttrs
  }

  setAttribute(key: string, value: 遥测值 | undefined): void {
    if (this.ended || value === undefined) return
    if (typeof value === 'number' && !Number.isFinite(value)) return
    this.记录.attrs[key] = value
  }

  setAttributes(values: Readonly<Record<string, 遥测值 | undefined>>): void {
    for (const [k, v] of Object.entries(values)) this.setAttribute(k, v)
  }

  setInput(text: string): void {
    if (this.遥测.采集正文) this.记录.input = text.slice(0, 正文上限)
  }

  setOutput(text: string): void {
    if (this.遥测.采集正文) this.记录.output = text.slice(0, 正文上限)
  }

  markFirstToken(): void {
    if (this.ended || this.记录.firstTokenMs !== undefined) return
    this.记录.firstTokenMs = Date.now()
  }

  markRetry(): void {
    if (this.ended) return
    this.记录.retries = (this.记录.retries ?? 0) + 1
  }

  startAttempt(attemptNo: number): 遥测Span {
    if (this.ended) return 空span
    return new Span(this.遥测, {
      traceId: this.记录.traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId: this.记录.spanId,
      name: `llm.attempt #${String(attemptNo)}`,
      kind: 1,
      startMs: Date.now(),
      attrs: {
        ...this.traceAttrs,
        'langfuse.observation.type': 'span',
        'langfuse.observation.metadata.attempt': attemptNo,
      },
    }, this.traceAttrs)
  }

  end(info: { status?: 'ok' | 'error'; message?: string; attributes?: Readonly<Record<string, 遥测值 | undefined>> } = {}): void {
    if (this.ended) return
    if (info.attributes !== undefined) this.setAttributes(info.attributes)
    this.ended = true
    this.记录.endMs = Date.now()
    this.记录.status = info.status === 'error'
      ? { code: 2, ...(info.message === undefined ? {} : { message: info.message }) }
      : { code: 1 }
    this.遥测.收(this.记录)
  }
}

export class OtlpTelemetry implements 遥测, GenerationTelemetry {
  readonly 采集正文: boolean
  get capturesContent(): boolean { return this.采集正文 }
  private readonly 配置: OtlpTelemetryConfig
  private readonly fetchImpl: typeof fetch
  private readonly 队列: SpanRecord[] = []
  private readonly 工具们 = new Map<string, 遥测Span>()
  private readonly 上下文 = new AsyncLocalStorage<{
    readonly traceId: string
    readonly spanId: string
    readonly traceAttrs: Readonly<Record<string, 遥测值>>
  }>()
  private 定时器: ReturnType<typeof setInterval> | null = null
  private 已关 = false

  constructor(config: OtlpTelemetryConfig, options: { readonly fetchImpl?: typeof fetch } = {}) {
    this.配置 = config
    this.fetchImpl = options.fetchImpl ?? fetch
    this.采集正文 = config.captureContent
  }

  run<T>(info: RunTraceInfo, fn: () => Promise<T>): Promise<T> {
    if (this.已关 || this.配置.sampleRatio <= 0 || Math.random() >= this.配置.sampleRatio) {
      return fn()
    }
    const traceId = randomBytes(16).toString('hex')
    const 根spanId = randomBytes(8).toString('hex')
    /**
     * **v4 的 trace 级属性传播**：`langfuse.session.id` / `langfuse.trace.name` / trace metadata
     * 必须出现在**每个** span 上（v4 是 observation 为中心的，过滤/聚合在 observation 上做）。
     * 只放 root 上，按会话过滤时子 observation 会查不到。
     */
    const traceAttrs: Record<string, 遥测值> = {
      'langfuse.trace.name': info.name ?? 'daluo run',
      'langfuse.session.id': info.sessionId,
      'gen_ai.conversation.id': info.sessionId,
      ...(info.logFile === undefined ? {} : { 'langfuse.trace.metadata.log_file': info.logFile }),
      ...(info.model === undefined ? {} : { 'gen_ai.request.model': info.model }),
      ...(this.配置.release === undefined ? {} : { 'langfuse.release': this.配置.release }),
    }
    const root = new Span(this, {
      traceId,
      spanId: 根spanId,
      name: info.name ?? 'daluo run',
      kind: 1,
      startMs: Date.now(),
      attrs: {
        ...traceAttrs,
        // v4 的智能过滤看 `gen_ai.*`：root 也带上，确保 root observation 不被当作噪音
        'gen_ai.operation.name': 'invoke_agent',
      },
    }, traceAttrs)
    const 根 = root
    return this.上下文.run({ traceId, spanId: 根spanId, traceAttrs }, async () => {
      let 错误: unknown
      let 结果: T | undefined
      try {
        结果 = await fn()
      } catch (error) {
        错误 = error
        throw error
      } finally {
        // 悬挂工具（run 结束时没有 tool/result）：先收，再收根，保证父子顺序。
        for (const [id, span] of this.工具们) {
          span.end({ status: 'error', message: `没有 tool/result（${id} 在 run 结束时仍悬挂）` })
        }
        this.工具们.clear()
        根.end(错误 === undefined ? { status: 'ok' } : { status: 'error', message: 错误文本(错误) })
      }
      return 结果 as T
    })
  }

  startGeneration(info: { model: string; provider?: string }): 遥测Span {
    const ctx = this.上下文.getStore()
    if (ctx === undefined || this.已关) return 空span
    return new Span(this, {
      traceId: ctx.traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId: ctx.spanId,
      name: `llm.generate ${info.model}`,
      kind: 1,
      startMs: Date.now(),
      attrs: {
        ...ctx.traceAttrs,
        'langfuse.observation.type': 'generation',
        'gen_ai.operation.name': 'chat',
        'gen_ai.request.model': info.model,
        'langfuse.observation.model.name': info.model,
        ...(info.provider === undefined ? {} : { 'gen_ai.system': info.provider }),
      },
    }, ctx.traceAttrs)
  }

  startTool(info: ToolSpanInfo): 遥测Span {
    const ctx = this.上下文.getStore()
    if (ctx === undefined || this.已关) return 空span
    const span = new Span(this, {
      traceId: ctx.traceId,
      spanId: randomBytes(8).toString('hex'),
      parentSpanId: ctx.spanId,
      name: `tool ${info.toolName}`,
      kind: 1,
      startMs: Date.now(),
      attrs: {
        ...ctx.traceAttrs,
        'langfuse.observation.type': 'tool',
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': info.toolName,
        'gen_ai.tool.call.id': info.toolCallId,
      },
    }, ctx.traceAttrs)
    this.工具们.set(info.toolCallId, span)
    return span
  }

  endTool(toolCallId: string, info: { status?: 'ok' | 'error'; message?: string } = {}): void {
    const span = this.工具们.get(toolCallId)
    if (span === undefined) return
    this.工具们.delete(toolCallId)
    span.end(info.status === 'error' ? { status: 'error', ...(info.message === undefined ? {} : { message: info.message }) } : { status: 'ok' })
  }

  /** 导出器内部：span 结束时入队 + 触发发送。 */
  收(记录: SpanRecord): void {
    if (this.已关) return
    this.队列.push(记录)
    if (this.队列.length >= (this.配置.maxBatch ?? 20)) void this.flush()
    else this.确保定时器()
  }

  private 确保定时器(): void {
    if (this.定时器 !== null) return
    this.定时器 = setInterval(() => { void this.flush() }, this.配置.flushIntervalMs ?? 2_000)
    this.定时器.unref?.()
  }

  async flush(): Promise<void> {
    if (this.队列.length === 0) return
    const 批 = this.队列.splice(0, this.队列.length)
    try {
      const res = await this.fetchImpl(this.配置.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.配置.headers },
        body: JSON.stringify(序列化(this.配置, 批)),
        signal: AbortSignal.timeout(this.配置.timeoutMs ?? 5_000),
      })
      // 非 2xx 只丢这一批：遥测不该让产品替它重试/告警（可观测性自身不该成为故障源）。
      void res.arrayBuffer().catch(() => undefined)
    } catch {
      // 静默丢弃
    }
    if (this.队列.length > 0) this.确保定时器()
  }

  async shutdown(): Promise<void> {
    if (this.已关) return
    this.已关 = true
    if (this.定时器 !== null) {
      clearInterval(this.定时器)
      this.定时器 = null
    }
    await this.flush()
  }
}

function 错误文本(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function 属性值(value: 遥测值): Record<string, unknown> {
  if (typeof value === 'boolean') return { boolValue: value }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value }
  }
  return { stringValue: value }
}

function 序列化(config: OtlpTelemetryConfig, 批: readonly SpanRecord[]): unknown {
  const resourceAttrs = [
    { key: 'service.name', value: { stringValue: config.serviceName } },
    ...(config.release === undefined ? [] : [{ key: 'service.version', value: { stringValue: config.release } }]),
  ]
  return {
    resourceSpans: [{
      resource: { attributes: resourceAttrs },
      scopeSpans: [{
        scope: { name: 'daluo.telemetry', version: '1' },
        spans: 批.map((r) => {
          const attrs: Record<string, 遥测值> = { ...r.attrs }
          if (r.firstTokenMs !== undefined) attrs['langfuse.observation.completion_start_time'] = new Date(r.firstTokenMs).toISOString()
          if (r.status?.code === 2) attrs['langfuse.observation.level'] = 'ERROR'
          if (r.retries !== undefined && r.retries > 0) attrs['langfuse.observation.metadata.retries'] = r.retries
          if (r.status?.message !== undefined) attrs['langfuse.observation.status_message'] = r.status.message
          if (r.input !== undefined) attrs['langfuse.observation.input'] = JSON.stringify(r.input)
          if (r.output !== undefined) attrs['langfuse.observation.output'] = JSON.stringify(r.output)
          return {
            traceId: r.traceId,
            spanId: r.spanId,
            ...(r.parentSpanId === undefined ? {} : { parentSpanId: r.parentSpanId }),
            name: r.name,
            kind: r.kind,
            startTimeUnixNano: String(r.startMs * 1_000_000),
            endTimeUnixNano: String((r.endMs ?? Date.now()) * 1_000_000),
            attributes: Object.entries(attrs)
              .filter(([, v]) => v !== undefined)
              .map(([k, v]) => ({ key: k, value: 属性值(v) })),
            status: { code: r.status?.code ?? 1, ...(r.status?.message === undefined ? {} : { message: r.status.message }) },
          }
        }),
      }],
    }],
  }
}

/** 从环境变量建遥测（未配置 = `null`，调用方零改动）。 */
export function createTelemetryFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  options: { readonly fetchImpl?: typeof fetch } = {},
): 遥测 | null {
  const config = telemetryConfigFromEnv(env)
  return config === null ? null : new OtlpTelemetry(config, options)
}

/** 直接按配置建（判据/嵌入方用）。 */
export function createOtlpTelemetry(
  config: OtlpTelemetryConfig,
  options: { readonly fetchImpl?: typeof fetch } = {},
): 遥测 {
  return new OtlpTelemetry(config, options)
}
