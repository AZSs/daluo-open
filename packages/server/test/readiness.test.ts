import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoFetch, resolvePublicTrust } from '../src/server.ts'
import { evaluateReadiness } from '../src/readiness.ts'

/**
 * **就绪探针**（`spec/web-readiness.md`，2026-12-02）：`/ready` 查四件便宜的本地事实、不打模型；
 * `/health` 一个字不动。参考分层是 LiteLLM：存活不查依赖、就绪免认证低细节、「模型通不通」另有要认证的端点。
 */

const TOKEN = 't'.repeat(40)
const 三键 = { DALUO_LLM_BASE_URL: 'http://127.0.0.1:9/v1', DALUO_LLM_API_KEY: 'sk-readiness-dummy', DALUO_LLM_MODEL: 'm' }

const dirs: string[] = []
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-readiness-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

function mockLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}')) as unknown as typeof fetch)
}

describe('就绪探针 /ready（spec/web-readiness.md）', () => {
  it('[AC-1] ★ 四项都过 ⇒ ready：根可读、.daluo/sessions 可写、配置目录可写、凭据齐全', () => {
    const root = dir()
    const cfg = join(dir(), 'cfg')
    const report = evaluateReadiness({ root, configDir: cfg, env: 三键, userProviderConfigured: false })
    expect(report).toEqual({ status: 'ready', checks: { workspace: 'ok', sessions: 'ok', config: 'ok', llm: 'ok' } })
    // sessions / 配置目录是「建得出来且可写」——首次 /chat 落会话时做的也是这件事（幂等）
    expect(existsSync(join(root, '.daluo', 'sessions'))).toBe(true)
    expect(existsSync(cfg)).toBe(true)
  })

  it('[AC-2] ★ 根不存在 ⇒ workspace=missing；根存在但不可读 ⇒ unreadable；整体未就绪、其余照常报告', () => {
    const 没有的 = evaluateReadiness({ root: join(dir(), 'nope'), configDir: join(dir(), 'cfg'), env: 三键, userProviderConfigured: false })
    expect(没有的.status).toBe('not_ready')
    expect(没有的.checks).toEqual({ workspace: 'missing', sessions: 'missing', config: 'ok', llm: 'ok' })
    // 根是个文件（存在、但不是目录）⇒ 当目录读不了
    const 当文件 = join(dir(), 'as-file')
    writeFileSync(当文件, 'x')
    expect(evaluateReadiness({ root: 当文件, configDir: join(dir(), 'cfg'), env: 三键, userProviderConfigured: false }).checks.workspace).toBe('unreadable')
  })

  it('[AC-2] ★ 配置目录落在根下而根已丢失 ⇒ 探针不建根（config=missing，根仍不存在）', () => {
    const 父 = dir()
    const 根 = join(父, 'gone-root')
    const 配置 = join(根, '.config') // 在工作区根之下
    const 报 = evaluateReadiness({ root: 根, configDir: 配置, env: 三键, userProviderConfigured: false })
    expect(报.status).toBe('not_ready')
    expect(报.checks.workspace).toBe('missing')
    expect(报.checks.config, '配置目录的根都不在，报 missing 而不是自己去建').toBe('missing')
    expect(existsSync(根), '★ 探针不许把丢失的根建出来（否则 workspace=missing 被自己掩盖）').toBe(false)
    expect(existsSync(配置)).toBe(false)
  })

  it('[AC-1] ★ 未就绪的 503 体带 error（spec/web-errors 的 4xx/5xx 必备字段）与 code，且 cache-control: no-store', async () => {
    const 根 = join(dir(), 'gone')
    const h = createDaluoFetch({ llm: mockLlm(), cwd: 根, guardian: false, configHome: join(dir(), 'cfg'), env: 三键 })
    try {
      const res = await h.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))
      expect(res.status).toBe(503)
      const body = (await res.json()) as { error?: string; code?: string; status: string }
      expect(body.status).toBe('not_ready')
      expect(body.code, '503 的缺省码').toBe('service-unavailable')
      expect(body.error, '要有人能改的字段').toContain('未就绪')
      expect(body.error).toContain('workspace')
      expect(res.headers.get('cache-control'), '探针结果不许被中间层缓存').toBe('no-store')
      // 就绪时同样 no-store
      const ok = await h.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))
      expect(ok.headers.get('cache-control')).toBe('no-store')
    } finally {
      await h.close()
    }
  })

  it('[AC-3] ★ 根只读（.daluo 建不出来）⇒ sessions=read-only 且整体未就绪', () => {
    const root = dir()
    writeFileSync(join(root, '.daluo'), '占位：让 .daluo/sessions 建不出来') // `.daluo` 是文件 ⇒ mkdir ENOTDIR
    const report = evaluateReadiness({ root, configDir: join(dir(), 'cfg'), env: 三键, userProviderConfigured: false })
    expect(report.status).toBe('not_ready')
    expect(report.checks.sessions).toBe('read-only')
    expect(report.checks.workspace).toBe('ok')
  })

  it('[AC-4] ★ 凭据不全 ⇒ llm=not-configured；求值过程没有任何网络调用（配了但打不通也照样 ok——那归 /provider/test）', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const 缺 = evaluateReadiness({ root: dir(), configDir: join(dir(), 'cfg'), env: {}, userProviderConfigured: false })
    expect(缺.checks.llm).toBe('not-configured')
    expect(缺.status).toBe('not_ready')
    // 用户配置里有带 key 的提供方也算配好（桌面形态：凭据不在 env）
    expect(evaluateReadiness({ root: dir(), configDir: join(dir(), 'cfg'), env: {}, userProviderConfigured: true }).checks.llm).toBe('ok')
    // 三键指向一个没人听的端口：就绪检查不去连它
    expect(evaluateReadiness({ root: dir(), configDir: join(dir(), 'cfg'), env: 三键, userProviderConfigured: false }).checks.llm).toBe('ok')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('[AC-5] ★ 对外模式：kubelet 形态（Host=Pod IP）的 GET /ready 与 /health 一样放行；本机模式 Host 判据照旧', async () => {
    const policy = resolvePublicTrust({ origin: 'https://qtp-sandbox-1.demo.corp' })!
    const 对外 = createDaluoFetch({ llm: mockLlm(), cwd: dir(), guardian: false, configHome: join(dir(), 'cfg'), trust: policy, launchToken: TOKEN, env: 三键 })
    try {
      const 探针 = await 对外.fetch(new Request('http://10.244.0.7:3000/ready', { headers: { host: '10.244.0.7:3000' } }))
      expect(探针.status, '不是 403 就说明 Host 判据没拦它').not.toBe(403)
      expect([200, 503]).toContain(探针.status)
    } finally {
      await 对外.close()
    }
    const 本机根 = dir()
    const 本机 = createDaluoFetch({ llm: mockLlm(), cwd: 本机根, guardian: false, configHome: join(dir(), 'cfg'), env: 三键 })
    try {
      expect((await 本机.fetch(new Request('http://x/ready', { headers: { host: '10.244.0.7:3000' } }))).status).toBe(403)
      const 就绪 = await 本机.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))
      expect(就绪.status).toBe(200)
      // 根没了 ⇒ 路由层必须回 **503**（不是永远 200）：编排器靠状态码摘流量
      rmSync(本机根, { recursive: true, force: true })
      dirs.splice(dirs.indexOf(本机根), 1)
      const 未就绪 = await 本机.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))
      expect(未就绪.status).toBe(503)
      expect(((await 未就绪.json()) as { status: string }).status).toBe('not_ready')
    } finally {
      await 本机.close()
    }
  })

  it('[AC-6] ★ API 面（受信浏览器源）的 GET /ready：照常回状态并带 CORS 头', async () => {
    const policy = resolvePublicTrust({ origin: 'https://qtp-sandbox-1.demo.corp', apiOrigins: 'https://qtp.demo.corp' })!
    const h = createDaluoFetch({ llm: mockLlm(), cwd: dir(), guardian: false, configHome: join(dir(), 'cfg'), trust: policy, launchToken: TOKEN, env: 三键 })
    try {
      const res = await h.fetch(new Request('https://qtp-sandbox-1.demo.corp/ready', {
        headers: { host: 'qtp-sandbox-1.demo.corp', origin: 'https://qtp.demo.corp', 'sec-fetch-site': 'same-site' },
      }))
      expect(res.status).toBe(200)
      expect(res.headers.get('access-control-allow-origin')).toBe('https://qtp.demo.corp')
    } finally {
      await h.close()
    }
  })

  it('[AC-7] ★ 免认证探针读到的响应是低细节：不含绝对路径、token、凭据（就绪与未就绪都一样）', async () => {
    const root = dir()
    const cfg = join(root, 'cfg')
    const h = createDaluoFetch({ llm: mockLlm(), cwd: root, guardian: false, configHome: cfg, env: 三键, launchToken: TOKEN })
    try {
      const 就绪 = await (await h.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))).text()
      expect(就绪).not.toContain(root)
      expect(就绪).not.toContain(TOKEN)
      expect(就绪).not.toContain('sk-readiness-dummy')
      expect(Object.keys(JSON.parse(就绪).checks)).toEqual(['workspace', 'sessions', 'config', 'llm'])
    } finally {
      await h.close()
    }
    const 未就绪 = JSON.stringify(evaluateReadiness({ root: join(root, 'gone'), configDir: cfg, env: {}, userProviderConfigured: false }))
    expect(未就绪).not.toContain(root)
    expect(未就绪).not.toContain('DALUO_LLM_API_KEY')
  })

  it('[AC-8] ★ /health 一个字不动：恒 {ok:true} 且无副作用（不建目录、不读配置）', async () => {
    const root = dir()
    const cfg = join(root, 'cfg-that-must-not-be-created')
    const h = createDaluoFetch({ llm: mockLlm(), cwd: root, guardian: false, configHome: cfg })
    try {
      // 装配本身会建配置目录（遥测 / mods 初始化）——那是装配的副作用，不是探针的。对照点放在装配**之后**：
      // 快照哪些目录存在，打完 /health 必须一模一样。
      const 快照 = { cfg: existsSync(cfg), sessions: existsSync(join(root, '.daluo', 'sessions')) }
      const 装配后清单 = existsSync(cfg) ? readdirSync(cfg).sort() : []
      const res = await h.fetch(new Request('http://127.0.0.1:3000/health', { headers: { host: '127.0.0.1:3000' } }))
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
      expect({ cfg: existsSync(cfg), sessions: existsSync(join(root, '.daluo', 'sessions')) }, '存活探针无副作用').toEqual(快照)
      expect(快照.sessions, '前提：装配不建会话目录（否则这条对照是空判据）').toBe(false)
      // 更强的一条（2026-12-02 对抗审查：只比「目录在不在」会让「装配时已存在」的 cfg 恒真）：
      // 打 /health 前后，配置目录的**内容清单**必须一字不变——读配置若写回任何文件，这里会红。
      expect(readdirSync(cfg).sort(), '存活探针不许改动配置目录里的任何文件').toEqual(装配后清单)
    } finally {
      await h.close()
    }
  })

  it('[AC-9] ★ 「模型通不通」另有端点：POST /provider/test 要认证、且真打一次模型；/ready 不打', async () => {
    let 打了 = 0
    const 上游 = createServer((_req, res) => { 打了 += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] })) })
    await new Promise<void>((r) => 上游.listen(0, '127.0.0.1', () => r()))
    const baseUrl = `http://127.0.0.1:${(上游.address() as AddressInfo).port}/v1`
    const h = createDaluoFetch({ llm: new LlmClient({ baseUrl, apiKey: 'k', model: 'm' }), cwd: dir(), guardian: false, configHome: join(dir(), 'cfg'), env: { ...三键, DALUO_LLM_BASE_URL: baseUrl }, launchToken: TOKEN })
    try {
      expect((await h.fetch(new Request('http://127.0.0.1:3000/ready', { headers: { host: '127.0.0.1:3000' } }))).status).toBe(200)
      expect(打了, '就绪探针不打模型').toBe(0)
      const 未带凭证 = await h.fetch(new Request('http://127.0.0.1:3000/provider/test', { method: 'POST', headers: { host: '127.0.0.1:3000', 'content-type': 'application/json' }, body: '{}' }))
      expect(未带凭证.status).toBe(401)
      const 带凭证 = await h.fetch(new Request('http://127.0.0.1:3000/provider/test', { method: 'POST', headers: { host: '127.0.0.1:3000', 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` }, body: '{}' }))
      expect(带凭证.status).toBe(200)
      expect(打了, 'provider/test 真打了一次模型').toBeGreaterThan(0)
    } finally {
      await h.close()
      上游.closeAllConnections()
      await new Promise<void>((r) => 上游.close(() => r()))
    }
  })

  it('[AC-10] ★ 读表：public 恰好三条（/health、/ready、/auth），带 fence 的恰好两条（liveness + readiness）', async () => {
    mkdirSync(join(dir(), 'ws'), { recursive: true })
    const h = createDaluoFetch({ llm: mockLlm(), cwd: join(dir(), 'ws'), guardian: false, configHome: join(dir(), 'cfg'), env: 三键 })
    try {
      const routes = h.routes
      expect(routes.filter((r) => r.auth === 'public').map((r) => `${r.method} ${r.path}`).sort())
        .toEqual(['ANY /auth', 'GET /health', 'GET /ready'])
      expect(routes.filter((r) => r.fence !== undefined).map((r) => `${r.method} ${r.path}:${r.fence}`).sort())
        .toEqual(['GET /health:liveness', 'GET /ready:readiness'])
    } finally {
      await h.close()
    }
  })
})
