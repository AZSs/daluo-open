import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoFetch, evaluateTrust, hostInPublicAllowlist, resolvePublicTrust } from '../src/server.ts'

/**
 * **对外模式的部署契约（一）**（`spec/web-transport-public-deploy.md`，2026-12-02，下游审查清单 #4）：
 * 一份配置声明多个公开源。形状是「Origin 集合与 Host 集合各自显式声明」——不能照搬 dsh 的「Origin ≡ Host」，
 * 因为 2026-09-20 实测过反代会改写 Host。只声明一个源时一切与改动前逐字相同。
 */

const TOKEN = 't'.repeat(40)
const A = 'https://a.example.com'
const B = 'https://b.example.com'
const 多源 = resolvePublicTrust({ origin: `${A}, ${B}` })!

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-public-deploy-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})
function mockLlm(): LlmClient {
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}')) as unknown as typeof fetch)
}

describe('对外模式的部署契约（一）：多个公开源（spec/web-transport-public-deploy.md）', () => {
  it('[AC-1] ★ 逗号分隔的多个源：origins / hosts 是全集，origin / host 仍是第一个（主源）', () => {
    const p = resolvePublicTrust({ origin: ` ${A.toUpperCase()} , ${B}/ ` })!
    expect(p.origins).toEqual([A, B])
    expect(p.hosts).toEqual(['a.example.com', 'b.example.com'])
    expect(p.origin).toBe(A)
    expect(p.host).toBe('a.example.com')
    // 只声明一个：同样带全集（长度 1），其余字段逐字同改动前
    const 单 = resolvePublicTrust({ origin: A, hostSuffix: '.example.net' })!
    expect(单).toMatchObject({ origin: A, host: 'a.example.com', hostSuffix: '.example.net', origins: [A], hosts: ['a.example.com'] })
  })

  it('[AC-2] ★ 任一声明的源都是界面面（Origin=b 放行）；未声明的源 403 且文案列出全部公开源', async () => {
    expect(evaluateTrust({ host: 'b.example.com', origin: B }, 多源)).toEqual({ ok: true })
    expect(evaluateTrust({ host: 'b.example.com', origin: A }, 多源), 'Host 与 Origin 不必同源（反代可改写 Host）').toEqual({ ok: true })
    const 拒 = evaluateTrust({ host: 'a.example.com', origin: 'https://c.example.com' }, 多源)
    expect(拒).toEqual({ ok: false, status: 403, reason: `Origin（https://c.example.com）不是声明的公开源（${A}、${B}）` })
    // 只声明一个源时文案逐字同改动前（括号里只有它一个）
    expect(evaluateTrust({ host: 'a.example.com', origin: B }, resolvePublicTrust({ origin: A })!))
      .toEqual({ ok: false, status: 403, reason: `Origin（${B}）不是声明的公开源（${A}）` })
    // seam：带 Bearer、Host=b、Origin=b ⇒ 200
    const h = createDaluoFetch({ llm: mockLlm(), cwd: await tempDir(), guardian: false, configHome: join(await tempDir(), 'cfg'), trust: 多源, launchToken: TOKEN })
    try {
      const res = await h.fetch(new Request('https://b.example.com/sessions', { headers: { host: 'b.example.com', origin: B, authorization: `Bearer ${TOKEN}` } }))
      expect(res.status).toBe(200)
    } finally {
      await h.close()
    }
  })

  it('[AC-3] ★ Host 允许集 = 各源的主机 ∪ 声明后缀', () => {
    expect(hostInPublicAllowlist('a.example.com', 多源)).toBe(true)
    expect(hostInPublicAllowlist('b.example.com', 多源)).toBe(true)
    expect(hostInPublicAllowlist('c.example.com', 多源)).toBe(false)
    const 带后缀 = resolvePublicTrust({ origin: `${A},${B}`, hostSuffix: '.sandbox.example.net' })!
    expect(hostInPublicAllowlist('3000-abc.sandbox.example.net', 带后缀)).toBe(true)
    expect(evaluateTrust({ host: 'b.example.com' }, 多源), '无 Origin 的服务间请求：Host 命中任一公开主机即放行').toEqual({ ok: true })
    expect(evaluateTrust({ host: 'c.example.com' }, 多源).ok).toBe(false)
  })

  it('[AC-4] ★ 多值里有一项非法 ⇒ 抛错并点名那个值；重复项去重', () => {
    for (const bad of [`${A}, ${B}/x`, `${A}, ftp://b.example.com`, `${A}, not a url`, `${A}, ${B}?q=1`]) {
      expect(() => resolvePublicTrust({ origin: bad }), bad).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
    }
    expect(() => resolvePublicTrust({ origin: `${A}, ${B}/x` })).toThrow('https://b.example.com/x')
    expect(resolvePublicTrust({ origin: `${A}, ${A.toUpperCase()}, ${B}` })!.origins).toEqual([A, B])
  })

  it('★ 非空原文但只有逗号/空白 ⇒ 抛错（静默回落本机会让「我明明配了」变悬案）', () => {
    for (const raw of [',', ' , , ', ',,,']) {
      expect(() => resolvePublicTrust({ origin: raw }), JSON.stringify(raw)).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
    }
    // 对照：未声明/纯空白仍是「本机模式」
    expect(resolvePublicTrust({ origin: '   ' })).toBeUndefined()
  })

  it('[AC-5] ★ 受信源里列了任一公开源 ⇒ 抛错（界面面先判，列了永远不成立）', () => {
    expect(() => resolvePublicTrust({ origin: `${A},${B}`, apiOrigins: B })).toThrow(/界面面/)
    expect(() => resolvePublicTrust({ origin: `${A},${B}`, apiOrigins: 'https://qtp.example.net' })).not.toThrow()
  })

  it('★ 手写策略（只给 origin / host 的嵌入方）照常工作：围栏与 Host 判据按单个源处理（origins / hosts 可缺省）', () => {
    const 手写 = { origin: A, host: 'a.example.com' }
    expect(evaluateTrust({ host: 'a.example.com', origin: A }, 手写)).toEqual({ ok: true })
    expect(evaluateTrust({ host: 'a.example.com', origin: B }, 手写)).toEqual({ ok: false, status: 403, reason: `Origin（${B}）不是声明的公开源（${A}）` })
    expect(hostInPublicAllowlist('a.example.com', 手写)).toBe(true)
    expect(hostInPublicAllowlist('b.example.com', 手写)).toBe(false)
  })
})
