import { describe, expect, it, vi } from 'vitest'

import { LlmClient } from '../../src/llm/client.ts'
import { VISION_PROBE_GROUND_TRUTH, VISION_PROBE_IMAGE_DATA_URI, probeProvider } from '../../src/llm/probe.ts'

/**
 * 接入前探测（spec/provider-probe.md，`G7-10`）。
 *
 * 断言一律看**真 client 实际发出的请求**（URL + `JSON.parse(init.body)`）：
 * 「探测的价值就在线上那几个字节」——多带一张图、少写一个 `max_tokens`，
 * 都在请求体里，不在「内部设了」这句话里。
 */

interface 抓到 {
  url: string
  method: string
  body?: Record<string, unknown>
}

/** 按 URL 分派的桩：`/models` 走 GET，其余（chat completions）走 POST。 */
function 桩(路由: (url: string, method: string) => Response): { llm: LlmClient; reqs: 抓到[] } {
  const reqs: 抓到[] = []
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const method = (init.method ?? 'GET').toUpperCase()
    reqs.push({
      url,
      method,
      ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}),
    })
    return 路由(url, method)
  }) as unknown as typeof fetch
  return { llm: new LlmClient({ baseUrl: 'https://probe/v1', apiKey: 'k', model: 'base-model' }, fetchMock), reqs }
}

const 清单 = (ids: string[]): Response =>
  new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })

const 补全 = (文本 = 'hi there'): Response =>
  new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 文本 } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } })

const 报错 = (status: number, 文本: string): Response => new Response(文本, { status })

/** 上一次 POST（补全探测）的体。 */
const post = (reqs: 抓到[]): Record<string, unknown> => reqs.filter((r) => r.method === 'POST').at(-1)!.body!

describe('最小补全探测：证明「这把 key 真能出话」', () => {
  it('★ 请求体带 max_tokens:8 + stream:true + "hi"，型号取清单第一个', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 清单(['m-a', 'm-b']) : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1' })
    expect(r.modelsOk).toBe(true)
    expect(r.models).toEqual(['m-a', 'm-b'])
    expect(r.completionOk).toBe(true)
    expect(r.probedModel, '没指定型号 ⇒ 清单第一个').toBe('m-a')
    expect(typeof r.latencyMs).toBe('number')
    const body = post(reqs)
    expect(body['model']).toBe('m-a')
    expect(body['max_tokens'], '参考语义：8 个 token 就够证明能出话').toBe(8)
    expect(body['stream']).toBe(true)
    expect((body['messages'] as { content: unknown }[])[0]!.content).toBe('hi')
    expect(r.errors, '全成功 ⇒ 没有一条错').toEqual([])
  })

  it('★ 指定型号时优先用它（不被清单顺序覆盖）', async () => {
    const { llm } = 桩((url) => (url.includes('/models') ? 清单(['m-a']) : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', model: '我要的型号' })
    expect(r.probedModel).toBe('我要的型号')
  })

  it('★ 首字延迟是量出来的数（不是 0、不是常量）', async () => {
    const { llm } = 桩((url) => (url.includes('/models') ? 清单(['m-a']) : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1' })
    expect(r.latencyMs).toBeGreaterThanOrEqual(0)
    expect(Number.isFinite(r.latencyMs)).toBe(true)
  })
})

describe('视觉真测：内置 16×16 纯红图，人眼核对而不自动判分', () => {
  it('★ 内置图真的是 16×16 纯红（解码核验常量本身，防换图）', () => {
    const b64 = VISION_PROBE_IMAGE_DATA_URI.replace(/^data:image\/png;base64,/, '')
    const bytes = Buffer.from(b64, 'base64')
    expect(bytes.subarray(0, 8), 'PNG 魔数').toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(bytes.length).toBe(79)
    // IHDR：宽 16 高 16 位深 8 色彩类型 2（真彩 RGB）
    expect([...bytes.subarray(16, 20)], '宽').toEqual([0, 0, 0, 16])
    expect([...bytes.subarray(20, 24)], '高').toEqual([0, 0, 0, 16])
    expect(bytes[24]).toBe(8)
    expect(bytes[25]).toBe(2)
    expect(VISION_PROBE_GROUND_TRUTH).toContain('16×16')
    expect(VISION_PROBE_GROUND_TRUTH).toContain('红')
  })

  it('★ vision:true ⇒ 体里带**那张图**（逐字同一 data URI）+ 描述指令，max_tokens 放宽到 100', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 清单(['v-a']) : 补全('一张纯红色方块')))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', model: 'v-a', vision: true })
    const content = (post(reqs)['messages'] as { content: unknown }[])[0]!.content as { type: string; image_url?: { url: string }; text?: string }[]
    expect(Array.isArray(content), '视觉档走多模态 content 数组').toBe(true)
    expect(content[0]!.image_url!.url, '内置图逐字一致（不是随手找一张）').toBe(VISION_PROBE_IMAGE_DATA_URI)
    expect(content[1]!.text, '指令要真的问「描述这张图」').toContain('描述')
    expect(post(reqs)['max_tokens'], '描述比 "hi" 长 ⇒ 给到 100').toBe(100)
    expect(r.visionTested).toBe(true)
    expect(r.visionAnswer).toBe('一张纯红色方块')
    expect(r.visionGroundTruth, '真值要一起回报给人眼核对').toBe(VISION_PROBE_GROUND_TRUTH)
  })

  it('★ 没说要视觉真测 ⇒ 一个图字节都不许带（阴性对照：不许替调用方猜型号是不是视觉档）', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 清单(['v-a-looks-like-vision']) : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1' })
    expect((post(reqs)['messages'] as { content: unknown }[])[0]!.content, '纯文本 "hi"').toBe('hi')
    expect(JSON.stringify(post(reqs))).not.toContain('base64')
    expect(r.visionTested, '没测就不许说测了').toBeUndefined()
    expect(r.visionAnswer).toBeUndefined()
  })

  it('★ 补全失败时不带 visionAnswer（不给「没成功也算看到了」留口子）', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 清单(['v-a']) : 报错(401, '{"error":{"message":"invalid api key"}}')))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', vision: true })
    expect(JSON.stringify(post(reqs)), '图确实发出去了').toContain('base64')
    expect(r.visionTested, '图真上了线 ⇒ 如实说测了').toBe(true)
    expect(r.visionAnswer, '失败 ⇒ 不展示模型输出').toBeUndefined()
    expect(r.completionOk).toBe(false)
  })
})

describe('失败与降级：类别走既有分类表，只有 404 补一句人话', () => {
  it('★ 非 SSE 200 算**成功**（钉住本仓口径：网关不认 stream 是既有容错路径，不是「缺 /v1」）', async () => {
    // 桩回 200 + 普通 JSON（不是 SSE）——client.ts 明写这种上游要按非流式解析、让用户照样拿到回复
    const { llm } = 桩((url) => (url.includes('/models') ? 清单(['m-a']) : 补全('好')))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1' })
    expect(r.completionOk, '这与参考实现相反，见 spec/provider-probe.md §边界').toBe(true)
    expect(r.errors.join(' ')).not.toContain('/v1?')
    expect(r.errors).toEqual([])
  })

  it('★ 404 ⇒ 报告里给路径人话（baseUrl 少 /v1 是接入期最常见的错）', async () => {
    const { llm } = 桩(() => 报错(404, '{"error":{"message":"Not Found"}}'))
    const r = await probeProvider(llm, { baseUrl: 'https://probe', model: 'm' })
    expect(r.modelsOk).toBe(false)
    expect(r.completionOk).toBe(false)
    const 全文 = r.errors.join(' | ')
    expect(全文).toContain('404')
    expect(全文, '要指向路径而不是只说状态码').toContain('/v1')
  })

  it('★ 401 ⇒ 转出 provider 的原话（不吞、不美化）', async () => {
    const { llm } = 桩((url) => (url.includes('/models') ? 报错(401, '{"error":{"message":"invalid api key"}}') : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', model: 'm' })
    const 全文 = r.errors.join(' | ')
    expect(全文).toContain('invalid api key')
    expect(全文).toContain('401')
  })

  it('★ 清单失败 ⇒ 降级不致命：补全照样探，两个结论各自独立', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 报错(503, 'maintenance') : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', model: 'm' })
    expect(r.modelsOk).toBe(false)
    expect(r.completionOk, '「取不到清单」不等于「出不了话」').toBe(true)
    expect(r.errors, '只该有清单那一条错').toHaveLength(1)
    expect(reqs.filter((x) => x.method === 'POST'), '补全真发了').toHaveLength(1)
  })

  it('★ 没型号可探 ⇒ 跳过补全并如实报原因（不静默、不拿 base-model 顶）', async () => {
    const { llm, reqs } = 桩((url) => (url.includes('/models') ? 清单([]) : 补全()))
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1' })
    expect(r.completionOk).toBe(false)
    expect(r.probedModel).toBeUndefined()
    expect(reqs.filter((x) => x.method === 'POST'), '跳过 = 一个补全请求都不发').toHaveLength(0)
    expect(r.errors.join(' | '), '要说清「为什么没测补全」').toContain('型号')
  })

  it('★ 探测超时与「用户取消」可区分（自己的截止时间要说超时，不说打断）', async () => {
    const 挂着 = ((_url: string, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://probe/v1', apiKey: 'k', model: 'm' }, 挂着)
    const r = await probeProvider(llm, { baseUrl: 'https://probe/v1', model: 'm', timeoutMs: 30 })
    expect(r.modelsOk).toBe(false)
    expect(r.completionOk).toBe(false)
    expect(r.errors.join(' | ')).toContain('超时')
  })
})
