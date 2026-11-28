import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { createOtlpTelemetry, createTelemetryFromEnv, telemetryConfigFromEnv } from '../../src/telemetry/otlp.ts'
import type { OtlpTelemetryConfig } from '../../src/telemetry/otlp.ts'

/**
 * **[AC-2] OTLP/HTTP 导出器（`D-26`）**：默认关闭、默认不采集正文、一次 run 一条 trace、
 * generation/tool 是它的子 span；失败静默（遥测不该成为 run 的故障源）。
 * 判据用**真 HTTP stub** 收 JSON，不碰真实 Langfuse。
 */
interface 收件 { readonly body: unknown }

async function 起stub(): Promise<{ url: string; 收件: 收件[]; close: () => Promise<void> }> {
  const 收件: 收件[] = []
  const server: Server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => { body += c })
    req.on('end', () => {
      收件.push({ body: JSON.parse(body) as unknown })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${String(port)}/v1/traces`,
    收件,
    close: async () => { await new Promise<void>((r) => { server.close(() => { r() }) }) },
  }
}

const 配置 = (endpoint: string, over: Partial<OtlpTelemetryConfig> = {}): OtlpTelemetryConfig => ({
  endpoint,
  headers: { 'x-test': '1' },
  sampleRatio: 1,
  captureContent: false,
  serviceName: 'daluo',
  flushIntervalMs: 60_000,
  ...over,
})

const 取spans = (收件: 收件[]): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = []
  for (const 封 of 收件) {
    const rs = (封.body as { resourceSpans?: { scopeSpans?: { spans?: Record<string, unknown>[] }[] }[] }).resourceSpans ?? []
    for (const r of rs) for (const s of r.scopeSpans ?? []) out.push(...(s.spans ?? []))
  }
  return out
}

const 属性 = (span: Record<string, unknown>, key: string): unknown => {
  const attrs = (span.attributes as { key: string; value: Record<string, unknown> }[] | undefined) ?? []
  const hit = attrs.find((a) => a.key === key)?.value
  if (hit === undefined) return undefined
  return hit.stringValue ?? hit.intValue ?? hit.boolValue ?? hit.doubleValue
}

const 遥测们: { shutdown: () => Promise<void> }[] = []
afterEach(async () => {
  for (const t of 遥测们.splice(0)) await t.shutdown()
})

const stubs: { close: () => Promise<void> }[] = []
afterEach(async () => {
  for (const s of stubs.splice(0)) await s.close()
})

describe('[AC-1] 遥测配置（默认关闭）', () => {
  it('★ 没有任何配置 ⇒ null（零开销、零网络）', () => {
    expect(telemetryConfigFromEnv({})).toBeNull()
    expect(createTelemetryFromEnv({})).toBeNull()
    expect(telemetryConfigFromEnv({ DALUO_OTEL_DISABLED: '1', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://x' })).toBeNull()
  })

  it('★ Langfuse keys ⇒ cloud.langfuse.com 的 OTLP 端点 + Basic 头 + v4 实时头', () => {
    const c = telemetryConfigFromEnv({ LANGFUSE_PUBLIC_KEY: 'pk-lf-1', LANGFUSE_SECRET_KEY: 'sk-lf-2' })!
    expect(c.endpoint).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces')
    expect(c.headers['x-langfuse-ingestion-version']).toBe('4')
    expect(c.headers.Authorization).toBe(`Basic ${Buffer.from('pk-lf-1:sk-lf-2').toString('base64')}`)
    expect(c.captureContent).toBe(false)
    const 自建 = telemetryConfigFromEnv({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_HOST: 'https://lf.example.com/' })!
    expect(自建.endpoint).toBe('https://lf.example.com/api/public/otel/v1/traces')
    // 官方 SDK 的变量名 `LANGFUSE_BASE_URL` 也认
    const 官方名 = telemetryConfigFromEnv({ LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk', LANGFUSE_BASE_URL: 'https://us.cloud.langfuse.com' })!
    expect(官方名.endpoint).toBe('https://us.cloud.langfuse.com/api/public/otel/v1/traces')
  })

  it('★ 标准 OTLP：base 端点补 /v1/traces；headers 解析；采样/正文开关', () => {
    const c = telemetryConfigFromEnv({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318',
      OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=abc, tenant = t1',
      DALUO_OTEL_SAMPLE_RATIO: '0.25',
      DALUO_OTEL_CAPTURE_CONTENT: '1',
    })!
    expect(c.endpoint).toBe('http://collector:4318/v1/traces')
    expect(c.headers).toEqual({ 'x-api-key': 'abc', tenant: 't1' })
    expect(c.sampleRatio).toBe(0.25)
    expect(c.captureContent).toBe(true)
    const full = telemetryConfigFromEnv({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://c/v1/traces' })!
    expect(full.endpoint).toBe('http://c/v1/traces')
  })
})

describe('[AC-2] OTLP 导出：父子关系 / TTFT / usage / 默认脱敏', () => {
  it('★ 一次 run = 一条 trace；generation/tool 挂 root；TTFT/usage 在属性里', async () => {
    const stub = await 起stub()
    stubs.push(stub)
    const tele = createOtlpTelemetry(配置(stub.url))
    遥测们.push(tele)
    await tele.run({ sessionId: 's-1', logFile: 's-1.jsonl', model: 'm' }, async () => {
      const g = tele.startGeneration({ model: 'm', provider: 'openai' })
      g.markFirstToken()
      g.end({ status: 'ok', attributes: { 'gen_ai.usage.input_tokens': 11, 'gen_ai.usage.output_tokens': 7 } })
      const t = tele.startTool({ toolCallId: 'c1', toolName: 'bash' })
      t.end({ status: 'ok' })
    })
    await tele.flush()
    const spans = 取spans(stub.收件)
    expect(spans.length, 'root + generation + tool').toBe(3)
    const root = spans.find((s) => s.parentSpanId === undefined)!
    expect(root.name).toBe('daluo run')
    expect(属性(root, 'langfuse.session.id')).toBe('s-1')
    expect(属性(root, 'langfuse.trace.name')).toBe('daluo run')
    const gen = spans.find((s) => 属性(s, 'langfuse.observation.type') === 'generation')!
    expect(gen.parentSpanId).toBe(root.spanId)
    expect(属性(gen, 'gen_ai.request.model')).toBe('m')
    expect(属性(gen, 'gen_ai.usage.input_tokens')).toBe('11')
    expect(属性(gen, 'gen_ai.usage.output_tokens')).toBe('7')
    expect(属性(gen, 'langfuse.observation.completion_start_time')).toMatch(/^\d{4}-\d\d-\d\dT/u)
    expect(gen.traceId).toBe(root.traceId)
    const tool = spans.find((s) => 属性(s, 'langfuse.observation.type') === 'tool')!
    expect(属性(tool, 'gen_ai.tool.name')).toBe('bash')
    expect(tool.parentSpanId).toBe(root.spanId)
    expect(tool.status).toMatchObject({ code: 1 })
    // 默认不采集正文
    for (const s of spans) expect(属性(s, 'langfuse.observation.input')).toBeUndefined()
  })

  it('★ 重试计数落到 `langfuse.observation.metadata.retries`', async () => {
    const stub = await 起stub()
    stubs.push(stub)
    const tele = createOtlpTelemetry(配置(stub.url))
    遥测们.push(tele)
    await tele.run({ sessionId: 's' }, async () => {
      const g = tele.startGeneration({ model: 'm' })
      g.markRetry()
      g.markRetry()
      g.end({ status: 'ok' })
    })
    await tele.flush()
    const gen = 取spans(stub.收件).find((s) => 属性(s, 'langfuse.observation.type') === 'generation')!
    expect(属性(gen, 'langfuse.observation.metadata.retries')).toBe('2')
  })

  it('★ 采样率 0 ⇒ 一个 span 都不发（仍正常跑 fn）', async () => {
    const stub = await 起stub()
    stubs.push(stub)
    const tele = createOtlpTelemetry(配置(stub.url, { sampleRatio: 0 }))
    遥测们.push(tele)
    const 结果 = await tele.run({ sessionId: 's' }, async () => {
      const g = tele.startGeneration({ model: 'm' })
      g.end({ status: 'ok' })
      return 42
    })
    await tele.flush()
    expect(结果).toBe(42)
    expect(stub.收件).toHaveLength(0)
  })

  it('★ 显式打开正文采集才带 input/output（截断在实现里）', async () => {
    const stub = await 起stub()
    stubs.push(stub)
    const tele = createOtlpTelemetry(配置(stub.url, { captureContent: true }))
    遥测们.push(tele)
    await tele.run({ sessionId: 's' }, async () => {
      const g = tele.startGeneration({ model: 'm' })
      g.setInput('提示词')
      g.setOutput('回复')
      g.end({ status: 'ok' })
    })
    await tele.flush()
    const gen = 取spans(stub.收件).find((s) => 属性(s, 'langfuse.observation.type') === 'generation')!
    expect(属性(gen, 'langfuse.observation.input')).toBe(JSON.stringify('提示词'))
    expect(属性(gen, 'langfuse.observation.output')).toBe(JSON.stringify('回复'))
  })

  it('★ 导出失败静默：endpoint 不可达，flush 不抛、run 照常返回', async () => {
    const tele = createOtlpTelemetry(配置('http://127.0.0.1:9/v1/traces', { timeoutMs: 300 }))
    遥测们.push(tele)
    const 值 = await tele.run({ sessionId: 's' }, async () => {
      const g = tele.startGeneration({ model: 'm' })
      g.end({ status: 'ok' })
      return 'ok'
    })
    await expect(tele.flush()).resolves.toBeUndefined()
    expect(值).toBe('ok')
  })
})
