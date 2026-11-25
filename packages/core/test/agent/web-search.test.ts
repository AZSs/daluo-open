import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { assembleTools } from '../../src/agent/assembly.ts'
import {
  createWebSearchTool, formatSearchHits, MAX_SEARCH_RESULTS, parseSearchHits, 重置搜索探测缓存,
} from '../../src/agent/tools/web-search.ts'
import { WEB_SEARCH } from '../../src/agent/tools/names.ts'

/**
 * `web_search`（`T-01`，`spec/web-fetch.md` 演进节「模式 2 落地」）。
 *
 * 三条要钉住的语义（都是「看起来成功、其实说谎」的高发区）：
 * ① **没配端点就不注册**（不是注册一个每次都说「未配置」的空壳）；
 * ② **只回标题/URL/片段**，并在回执里明说「不是证据」——正文一律走 `web_fetch`（SSRF 闸在那儿）；
 * ③ **404 之后本进程不再探测**（否则每轮都白打一次网络，日志里看不出为什么慢）。
 */
const 端点 = 'https://search.example.com/v1/search'

/** 假 fetch：记录调用，按预置回执应答。 */
function 假fetch(回执: () => Response | Promise<Response>) {
  const 调用s: { url: string; init?: RequestInit }[] = []
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    调用s.push({ url: String(url), ...(init === undefined ? {} : { init }) })
    return await 回执()
  }) as unknown as typeof fetch
  return { fn, 调用s }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('web_search 的注册面（配了才有）', () => {
  it('★ 没配 `DALUO_WEB_SEARCH_URL` ⇒ 工具**不存在**（不是空壳）', async () => {
    const asm = await assembleTools({ cwd: process.cwd(), env: {}, enableMcp: false, enableSessionIndex: false })
    expect(asm.tools.map((t) => t.name)).not.toContain(WEB_SEARCH)
    await asm.close()
  })

  it('★ 配了 ⇒ 注册，且标成「非只读 / 触达外部世界」（受限档要问人）', async () => {
    const asm = await assembleTools({ cwd: process.cwd(), env: { DALUO_WEB_SEARCH_URL: 端点 }, enableMcp: false, enableSessionIndex: false })
    const t = asm.tools.find((x) => x.name === WEB_SEARCH)
    expect(t, '配了端点就该有').toBeDefined()
    expect(t?.readOnly, '网络出站不是只读').toBe(false)
    expect(t?.external, '外部世界副作用：受限档要用户点头').toBe(true)
    await asm.close()
  })

  it('★ 端点配错（不是 http(s)）⇒ 装配当场抛，不静默当成「没配」', async () => {
    await expect(assembleTools({ cwd: process.cwd(), env: { DALUO_WEB_SEARCH_URL: 'search.example.com' }, enableMcp: false, enableSessionIndex: false }))
      .rejects.toThrow(/DALUO_WEB_SEARCH_URL/)
  })
})

describe('web_search 的请求与回执', () => {
  it('★ 真发一次 POST（带 query 与 Bearer），回执只有标题/URL/片段 + 「不是证据」', async () => {
    重置搜索探测缓存()
    const { fn, 调用s } = 假fetch(() => json({ results: [
      { title: '甲', url: 'https://a.example/doc', snippet: '片段一' },
      { title: '乙', url: 'https://b.example/doc' },
    ] }))
    const tool = createWebSearchTool({ url: 端点, key: 'k1', fetchImpl: fn })
    const r = await tool.run({ query: '大罗 是什么' })
    expect(r.kind).toBe('success')
    const out = r.kind === 'success' ? r.output : ''
    expect(out).toContain('https://a.example/doc')
    expect(out).toContain('片段一')
    expect(out, '要明说不是证据').toContain('不是证据')
    expect(out, '并指路 web_fetch 取原文').toContain('web_fetch')
    // 请求形状
    expect(调用s).toHaveLength(1)
    const init = 调用s[0]!.init!
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ query: '大罗 是什么' })
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k1')
  })

  it('★ 只调一次搜索端点：**不替模型抓结果页**（正文留给 web_fetch 的 SSRF 闸）', async () => {
    重置搜索探测缓存()
    const { fn, 调用s } = 假fetch(() => json({ results: [{ title: '甲', url: 'https://a.example/doc' }] }))
    await createWebSearchTool({ url: 端点, fetchImpl: fn }).run({ query: 'x' })
    expect(调用s, '搜索一次就够，别把结果 URL 也抓一遍').toHaveLength(1)
    expect(调用s[0]!.url).toBe(端点)
  })

  it('★ 兼容 `content` 数组形状；**非 http(s) 的 URL 直接丢**（别引模型去抓 file:/javascript:）', async () => {
    重置搜索探测缓存()
    const { fn } = 假fetch(() => json({ results: [
      { content: [{ title: '甲', url: 'https://a.example/doc' }] },
      { title: '坏', url: 'javascript:alert(1)' },
      { title: '文件', url: 'file:///etc/passwd' },
    ] }))
    const r = await createWebSearchTool({ url: 端点, fetchImpl: fn }).run({ query: 'x' })
    const out = r.kind === 'success' ? r.output : ''
    expect(out).toContain('https://a.example/doc')
    expect(out).not.toContain('javascript:')
    expect(out).not.toContain('file://')
    expect(out, '丢了几条要如实说').toMatch(/丢弃 2 条/)
  })

  it('★ 超过上限按条数截断（并如实说丢弃数）', () => {
    const 多 = Array.from({ length: MAX_SEARCH_RESULTS + 3 }, (_, i) => ({ title: `t${i}`, url: `https://x.example/${i}` }))
    const { hits, dropped } = parseSearchHits({ results: 多 })
    expect(hits).toHaveLength(MAX_SEARCH_RESULTS)
    expect(dropped).toBe(3)
  })

  it('★ 空结果与「没搜成」分得开：空结果是 success + 明确文案，不是错误', async () => {
    重置搜索探测缓存()
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => json({ results: [] })).fn }).run({ query: '没有这东西' })
    expect(r.kind).toBe('success')
    expect(r.kind === 'success' ? r.output : '').toContain('没有搜到结果')
  })
})

describe('web_search 的失败面（不许假装搜到）', () => {
  it('★ 404 ⇒ 报错并记住；**第二次不再发请求**（本进程不再探测）', async () => {
    重置搜索探测缓存()
    const { fn, 调用s } = 假fetch(() => new Response('nope', { status: 404 }))
    const tool = createWebSearchTool({ url: 端点, fetchImpl: fn })
    const 一 = await tool.run({ query: 'x' })
    expect(一.kind).toBe('error')
    expect(一.kind === 'error' ? 一.message : '').toMatch(/404/)
    const 二 = await tool.run({ query: 'y' })
    expect(二.kind).toBe('error')
    expect(二.kind === 'error' ? 二.message : '', '第二次要说清「不再重试」').toContain('不再')
    expect(调用s, '404 之后不该再打网络').toHaveLength(1)
  })

  it('★ 500 ⇒ 失败文本只带状态码（服务端散文不进上下文）', async () => {
    重置搜索探测缓存()
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => new Response('内部错误：数据库挂了', { status: 500 })).fn }).run({ query: 'x' })
    expect(r.kind).toBe('error')
    const msg = r.kind === 'error' ? r.message : ''
    expect(msg).toContain('500')
    expect(msg, '别把服务端散文带进来').not.toContain('数据库挂了')
  })

  it('★ 网络异常 / 非 JSON ⇒ 都是「没搜成」，文案要说清不是「没搜到」', async () => {
    重置搜索探测缓存()
    const 断 = createWebSearchTool({ url: 端点, fetchImpl: (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch })
    const 一 = await 断.run({ query: 'x' })
    expect(一.kind === 'error' ? 一.message : '').toMatch(/不是「没搜到」/)
    const 坏 = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => new Response('<html>', { status: 200 })).fn }).run({ query: 'x' })
    expect(坏.kind).toBe('error')
    expect(坏.kind === 'error' ? 坏.message : '').toContain('不是 JSON')
  })

  it('★ 缺 query ⇒ 输入错（不发请求）', async () => {
    重置搜索探测缓存()
    const { fn, 调用s } = 假fetch(() => json({ results: [] }))
    const r = await createWebSearchTool({ url: 端点, fetchImpl: fn }).run({ query: '   ' })
    expect(r.kind).toBe('error')
    expect(调用s).toEqual([])
  })
})

describe('formatSearchHits 的边界', () => {
  it('★ 空结果 + 有丢弃数 ⇒ 两个事实都说', () => {
    const t = formatSearchHits('q', [], 2)
    expect(t).toContain('没有搜到结果')
    expect(t).toContain('2 条')
  })
})

/**
 * **健壮性判据**（2026-11-25 第一轮独立审查指出：这四块此前**零判据**，而洞就在这儿）。
 * 重点不是「正常形状能解析」，而是「不合约定的回执不许被说成『没搜到』」。
 */
describe('web_search 的回执健壮性（不合约定的形状 = 没搜成，不是没搜到）', () => {
  it('★ 顶层没有 results（例如 `{error:"rate limited"}`）⇒ error，不是「没有搜到结果」', async () => {
    重置搜索探测缓存()
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => json({ error: 'rate limited' })).fn }).run({ query: 'x' })
    expect(r.kind, '形状不认识 ⇒ 没搜成').toBe('error')
    const msg = r.kind === 'error' ? r.message : ''
    expect(msg).toContain('形状不认识')
    expect(msg, '不许说成「没搜到」').not.toContain('没有搜到结果')
  })

  it('★ 畸形输入不抛：results 不是数组 / 元素是 null / content 是字符串', async () => {
    重置搜索探测缓存()
    for (const 坏 of [{ results: 'nope' }, { results: [null, 42, 'x', { content: 'y' }] }, [] as unknown, null, 'text']) {
      const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => json(坏)).fn }).run({ query: 'x' })
      expect(r.kind, `payload=${JSON.stringify(坏)} 不该崩，也不该假装搜到`).toBe('error')
    }
  })

  it('★ 不合约定的条目计入「丢弃数」（`null` / 无 url 的对象都算）', () => {
    const { recognized, hits, dropped } = parseSearchHits({ results: [null, { title: 1 }, { url: 'https://a.example/x' }] })
    expect(recognized).toBe(true)
    expect(hits).toHaveLength(1)
    expect(dropped, '两条不合约定的都要数进去').toBe(2)
  })

  it('★ 标题与片段清洗：隐藏字符剥掉、折成一行的空白、标题有上限', () => {
    const { hits } = parseSearchHits({ results: [{
      title: `标题\u200b带走私${'x'.repeat(400)}`,
      url: 'https://a.example/x',
      snippet: '片段\n\n  多个   空白\uE0041',
    }] })
    const h = hits[0]!
    expect(h.title, '零宽要剥').not.toContain('\u200b')
    expect(h.title.length, '标题有上限').toBeLessThanOrEqual(160)
    expect(h.snippet, '折成一行（多处空白/换行压成一个空格）').toMatch(/^片段 多个 空白/)
    expect(h.snippet, '私用区/隐藏字符要剥（NFKC 归一后可能是普通字符，这里只要求没有 PUA 残留）')
      .not.toMatch(/[\uE000-\uF8FF\u200b-\u200f]/)
  })

  it('★ 标题为空 ⇒ 只输出 URL 一行（不再拿 URL 顶成标题、出现两行重复）', () => {
    const t = formatSearchHits('q', [{ title: '', url: 'https://a.example/x' }], 0)
    expect(t.split('https://a.example/x').length - 1, 'URL 只出现一次').toBe(1)
  })

  it('★ 回执过大 ⇒ 拒绝解析（按没搜成处理），不是无界读进内存', async () => {
    重置搜索探测缓存()
    const 大 = JSON.stringify({ results: [{ title: 'x'.repeat(2 * 1024 * 1024 + 10), url: 'https://a.example/x' }] })
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => new Response(大, { status: 200 })).fn }).run({ query: 'x' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('回执过大')
  })

  it('★ 取消信号真的接到了 fetch 上：外层 abort ⇒ 立刻结束（不是等满 10s 超时）', async () => {
    重置搜索探测缓存()
    const ctrl = new AbortController()
    // 替身只认**传给它的** signal：外层取消没被转发 ⇒ 这个 promise 永远不 settle ⇒ 下面的 race 超时判红
    const { fn, 调用s } = 假fetch(() => new Promise<Response>((_r, reject) => {
      const sig = 调用s.at(-1)?.init?.signal
      sig?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const t = createWebSearchTool({ url: 端点, fetchImpl: fn, timeoutMs: 60_000 })
    const p = t.run({ query: 'x' }, ctrl.signal)
    setTimeout(() => ctrl.abort(), 10)
    const 快 = await Promise.race([
      p.then((r) => r),
      new Promise<'超时'>((r) => setTimeout(() => r('超时'), 800)),
    ])
    expect(快, '取消没接上的话这里会是「超时」').not.toBe('超时')
    expect((快 as { kind: string }).kind, '被取消 ⇒ 不是 success').toBe('error')
  })
})

describe('web_search 的两条 fail-loud 口径', () => {
  it('★ `http://` + key ⇒ 构造时抛（明文发 Bearer 不允许）', () => {
    expect(() => createWebSearchTool({ url: 'http://search.example.com/x', key: 'k' })).toThrow(/https/)
  })

  it('★ 没 key 时 http 端点仍可用（内网自建搜索不必上 TLS）', () => {
    expect(() => createWebSearchTool({ url: 'http://search.internal/x' })).not.toThrow()
  })

  it('★ 404 探测缓存**按端点**隔离：A 端点 404 不影响 B 端点', async () => {
    重置搜索探测缓存()
    const a = createWebSearchTool({ url: 'https://a.example/search', fetchImpl: 假fetch(() => new Response('', { status: 404 })).fn })
    const { fn: fnB, 调用s: 调用B } = 假fetch(() => json({ results: [{ title: '乙', url: 'https://b.example/d' }] }))
    const b = createWebSearchTool({ url: 'https://b.example/search', fetchImpl: fnB })
    expect((await a.run({ query: 'x' })).kind).toBe('error')
    const rb = await b.run({ query: 'x' })
    expect(rb.kind, 'B 端点不该被 A 的 404 连坐').toBe('success')
    expect(调用B).toHaveLength(1)
  })

  it('★ 500 不写进 404 缓存：再来一次仍会重试（只有 404 才「不再探测」）', async () => {
    重置搜索探测缓存()
    const { fn, 调用s } = 假fetch(() => new Response('boom', { status: 500 }))
    const t = createWebSearchTool({ url: 'https://c.example/search', fetchImpl: fn })
    await t.run({ query: 'x' })
    await t.run({ query: 'x' })
    expect(调用s, '500 是可恢复的，不该被当成「没这个能力」').toHaveLength(2)
  })
})

describe('装配层的校验时序（失败要 fail 得干净）', () => {
  it('★ key + http 端点 ⇒ **在起任何外部资源之前**就抛（MCP 子进程不许被泄漏）', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'daluo-websearch-'))
    const marker = join(cwd, 'mcp-started')
    // 一个「真连上就会留痕」的假 MCP server：命令写成 node，并让它 touch marker（MCP 是 stdio 真起子进程）
    const env = {
      DALUO_WEB_SEARCH_URL: 'http://s.example/x',
      DALUO_WEB_SEARCH_KEY: 'k',
      DALUO_MCP_SERVERS: JSON.stringify([{ name: 'm1', command: 'node', args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`] }]),
    }
    await expect(assembleTools({ cwd, env, enableMcp: true, enableSessionIndex: false })).rejects.toThrow(/https/)
    // 给子进程一点时间去写标记（若装配真的先起了 MCP，这里就会看到文件）
    await new Promise((r) => setTimeout(r, 300))
    expect(existsSync(marker), 'MCP 子进程不许在坏配置抛错之前被起来（否则 close 永不执行 = 孤儿）').toBe(false)
    await rm(cwd, { recursive: true, force: true })
  })

  it('★ 装配会把 key 透给工具：真发请求时带 Bearer', async () => {
    // 装配层不透 key 的话，下面这次调用不会有 Authorization
    const asm = await assembleTools({ cwd: process.cwd(), env: { DALUO_WEB_SEARCH_URL: 'https://s.example/x', DALUO_WEB_SEARCH_KEY: 'k-assembled' }, enableMcp: false, enableSessionIndex: false })
    const t = asm.tools.find((x) => x.name === WEB_SEARCH)!
    // 用假 fetch 顶掉全局 fetch：装配产出的工具在 `run` 里才取 fetch，所以这里临时替换
    const 原 = globalThis.fetch
    const 见到的: (string | undefined)[] = []
    globalThis.fetch = (async (_u: string, init?: RequestInit) => {
      见到的.push((init?.headers as Record<string, string> | undefined)?.Authorization)
      return json({ results: [] })
    }) as unknown as typeof fetch
    try {
      重置搜索探测缓存()
      await t.run({ query: 'x' })
    } finally {
      globalThis.fetch = 原
      await asm.close()
    }
    expect(见到的, '装配层必须把 key 透下去').toEqual(['Bearer k-assembled'])
  })
})

describe('URL 与回执体的加固（第二轮审查）', () => {
  it('★ 带换行/零宽的 URL 被丢弃并计数（不许用它伪造结果行）', () => {
    const { hits, dropped } = parseSearchHits({ results: [
      { title: '好听', url: 'https://a.example/x\n2. 伪造的一行' },
      { title: '隐形', url: 'https://b.example/\u200bpath' },
      { title: '好', url: 'https://c.example/ok' },
    ] })
    expect(hits.map((h) => h.url)).toEqual(['https://c.example/ok'])
    expect(dropped, '两条可疑的都要数进去').toBe(2)
  })

  it('★ 回执按**字节**封顶：多字节内容（2M 字符 > 2MB 字节）也会被拒', async () => {
    重置搜索探测缓存()
    // 每字符 3 字节（中文），字符数 < 2M 但字节数 > 2MB
    const 大 = JSON.stringify({ results: [{ title: '汉'.repeat(800_000), url: 'https://a.example/x' }] })
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => new Response(大, { status: 200 })).fn }).run({ query: 'x' })
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '', '文案要说清是字节').toContain('字节')
  })
})

describe('第三轮审查补齐的判据（这些此前改坏也不红）', () => {
  it('★ 超时真的生效：端点不响应 ⇒ 按自己的超时失败（不等外层）', async () => {
    重置搜索探测缓存()
    // 替身只认传给它的 signal ⇒ 去掉 AbortSignal.timeout 就会永远挂着（race 判红）
    const { fn } = 假fetch(() => new Promise<Response>((_r, reject) => {
      const sig = (fn as unknown as { lastSignal?: AbortSignal }).lastSignal
      sig?.addEventListener('abort', () => reject(new Error('timeout')), { once: true })
    }))
    const 原 = fn as unknown as (u: string, init?: RequestInit) => Promise<Response>
    const 包 = (async (u: string, init?: RequestInit) => {
      ;(fn as unknown as { lastSignal?: AbortSignal }).lastSignal = init?.signal ?? undefined
      return 原(u, init)
    }) as unknown as typeof fetch
    const t = createWebSearchTool({ url: 端点, fetchImpl: 包, timeoutMs: 50 })
    // **故意给一个永不中止的外层 signal**：去掉自家超时（只剩外层）时这里就会挂住 ⇒ race 判红
    const ctrl = new AbortController()
    const r = await Promise.race([
      t.run({ query: 'x' }, ctrl.signal),
      new Promise<'超时'>((res) => setTimeout(() => res('超时'), 1500)),
    ])
    expect(r, '超时没接上的话这里会挂住').not.toBe('超时')
    expect((r as { kind: string }).kind).toBe('error')
  })

  it('★ 标题/片段里的 C0 控制字符（ESC 等）也被清掉，不是只清 Cf/Co', () => {
    const { hits } = parseSearchHits({ results: [{
      title: '标题\u001b[31m红\u001b[0m', url: 'https://a.example/x', snippet: '片\u0007段',
    }] })
    expect(hits[0]!.title, 'ESC 序列不该原样进上下文').not.toMatch(/[\u0000-\u001f]/)
    expect(hits[0]!.snippet).not.toMatch(/[\u0000-\u001f]/)
  })

  it('★ 空白 key + http ⇒ 装配阶段就抛（trim 两侧一致，不许绕过前置校验）', async () => {
    await expect(assembleTools({
      cwd: process.cwd(), env: { DALUO_WEB_SEARCH_URL: 'http://s.example/x', DALUO_WEB_SEARCH_KEY: '   ' },
      enableMcp: false, enableSessionIndex: false,
    })).resolves.toBeDefined() // 空白 key = 没配 key ⇒ 允许（内网 http 正当）
    await expect(assembleTools({
      cwd: process.cwd(), env: { DALUO_WEB_SEARCH_URL: 'http://s.example/x', DALUO_WEB_SEARCH_KEY: ' k ' },
      enableMcp: false, enableSessionIndex: false,
    })).rejects.toThrow(/https/)
  })

  it('★ 探测缓存按「端点 + 凭据」隔离：同 URL 换 key 不被上一个的 404 连坐', async () => {
    重置搜索探测缓存()
    const 一 = createWebSearchTool({ url: 'https://s.example/x', key: 'a', fetchImpl: 假fetch(() => new Response('', { status: 404 })).fn })
    expect((await 一.run({ query: 'x' })).kind).toBe('error')
    const { fn: fn2, 调用s } = 假fetch(() => json({ results: [{ title: 't', url: 'https://a.example/x' }] }))
    const 二 = createWebSearchTool({ url: 'https://s.example/x', key: 'b', fetchImpl: fn2 })
    expect((await 二.run({ query: 'x' })).kind, '换凭据是另一个能力面').toBe('success')
    expect(调用s).toHaveLength(1)
  })

  it('★ 非 JSON 的文案要说清「不是没搜到」', async () => {
    重置搜索探测缓存()
    const r = await createWebSearchTool({ url: 端点, fetchImpl: 假fetch(() => new Response('<html>', { status: 200 })).fn }).run({ query: 'x' })
    expect(r.kind === 'error' ? r.message : '').toContain('不是「没搜到」')
  })
})
