import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createOtlpTelemetry, LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * **[AC-4] 服务端一条 run 的端到端遥测（`D-26`）**：真起 server + 真跑一轮（假 LLM 要求一条 bash），
 * 本地 OTLP stub 收 JSON；断言 trace/generation/tool 三件套真的到了，且父子关系/usage/工具名对得上。
 * 不碰真实 Langfuse（判据只认协议形状）。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 }).catch(() => undefined)))
  dirs.length = 0
})

interface 封 { readonly body: Record<string, unknown> }
async function 起stub(): Promise<{ url: string; 封s: 封[]; close: () => Promise<void> }> {
  const 封s: 封[] = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => { body += c })
    req.on('end', () => {
      封s.push({ body: JSON.parse(body) as Record<string, unknown> })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1/traces`,
    封s,
    close: async () => { await new Promise<void>((r) => { server.close(() => { r() }) }) },
  }
}

const spansOf = (封s: 封[]): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = []
  for (const 封 of 封s) {
    const rs = (封.body as { resourceSpans?: { scopeSpans?: { spans?: Record<string, unknown>[] }[] }[] }).resourceSpans ?? []
    for (const r of rs) for (const s of r.scopeSpans ?? []) out.push(...(s.spans ?? []))
  }
  return out
}

const attr = (span: Record<string, unknown>, key: string): unknown => {
  const attrs = (span.attributes as { key: string; value: Record<string, unknown> }[] | undefined) ?? []
  const hit = attrs.find((a) => a.key === key)?.value
  return hit === undefined ? undefined : (hit.stringValue ?? hit.intValue ?? hit.boolValue ?? hit.doubleValue)
}

/** 只回一句话（文件配置那条判据不跑工具，链路更短）。 */
function 纯文本llm(): LlmClient {
  const fetchMock = (async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
    usage: { prompt_tokens: 4, completion_tokens: 2 },
  }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

/** 第一次要 bash(true)，第二次给收尾文本；都带 usage。 */
function 假llm(): LlmClient {
  let i = 0
  const fetchMock = (async () => {
    i += 1
    const body = i === 1
      ? {
          choices: [{
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant', content: null,
              tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'true' }) } }],
            },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }
      : {
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }],
          usage: { prompt_tokens: 20, completion_tokens: 3 },
        }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
}

describe('[AC-4] 服务端 run → OTLP（trace/generation/tool）', () => {
  it('★ 真跑一轮工具：本地 stub 收到 root + 两次 generation + tool，父子关系正确', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-telemetry-'))
    dirs.push(dir)
    const cfg = await mkdtemp(join(tmpdir(), 'daluo-telemetry-cfg-'))
    dirs.push(cfg)
    const stub = await 起stub()
    const telemetry = createOtlpTelemetry({
      endpoint: stub.url,
      headers: { 'x-test': '1' },
      sampleRatio: 1,
      captureContent: false,
      serviceName: 'daluo-test',
      flushIntervalMs: 60_000,
    })
    const server = createDaluoServer({ llm: 假llm(), cwd: dir, configHome: cfg, guardian: false, telemetry })
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    try {
      const auth = await fetch(`${base}/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
      })
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const res = await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ prompt: '跑一下', stream: false }),
      })
      expect(res.status).toBe(200)
      await telemetry.flush()
      const spans = spansOf(stub.封s)
      const root = spans.find((s) => s.parentSpanId === undefined)
      expect(root, 'root span 必须存在').toBeDefined()
      expect(root!.name).toBe('daluo run')
      expect(String(attr(root!, 'langfuse.session.id'))).toMatch(/^s-/u)
      const gens = spans.filter((s) => attr(s, 'langfuse.observation.type') === 'generation')
      expect(gens.length, '两次 LLM 请求 = 两个 generation').toBe(2)
      for (const g of gens) {
        expect(g.parentSpanId).toBe(root!.spanId)
        expect(attr(g, 'gen_ai.request.model')).toBe('m')
        expect(attr(g, 'gen_ai.usage.input_tokens')).toBeDefined()
        expect(attr(g, 'gen_ai.usage.output_tokens')).toBeDefined()
      }
      const tool = spans.find((s) => attr(s, 'langfuse.observation.type') === 'tool')!
      expect(tool, 'tool span 必须存在').toBeDefined()
      expect(attr(tool, 'gen_ai.tool.name')).toBe('bash')
      expect(tool.parentSpanId).toBe(root!.spanId)
      expect(tool.status).toMatchObject({ code: 1 })
    } finally {
      await telemetry.shutdown()
      await stub.close()
      server.closeAllConnections()
      await new Promise<void>((r) => { server.close(() => { r() }) })
    }
  }, 30_000)

  it('★ 不注入遥测：`<configHome>/telemetry.json` 也能启用（桌面端双击启动的唯一入口）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-telemetry-file-'))
    dirs.push(dir)
    const cfg = await mkdtemp(join(tmpdir(), 'daluo-telemetry-file-cfg-'))
    dirs.push(cfg)
    const stub = await 起stub()
    await writeFile(join(cfg, 'telemetry.json'), JSON.stringify({
      endpoint: stub.url,
      sampleRatio: 1,
      serviceName: 'daluo-file',
    }))
    const server = createDaluoServer({ llm: 纯文本llm(), cwd: dir, configHome: cfg, guardian: false })
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', () => { r() }) })
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
    try {
      const auth = await fetch(`${base}/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
      })
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const res = await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ prompt: '说一句', stream: false }),
      })
      expect(res.status).toBe(200)
      // 自建遥测由 server.close 负责 flush；`dispose()` 会 await 到它收完。
      await server.dispose()
      const spans = spansOf(stub.封s)
      expect(spans.length, 'root + generation').toBeGreaterThanOrEqual(2)
      expect(spans.some((s) => s.parentSpanId === undefined && s.name === 'daluo run')).toBe(true)
      expect(spans.some((s) => attr(s, 'langfuse.observation.type') === 'generation')).toBe(true)
    } finally {
      await stub.close()
      server.closeAllConnections()
      await new Promise<void>((r) => { server.close(() => { r() }) })
    }
  }, 30_000)
})
