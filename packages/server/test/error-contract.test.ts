import { readdirSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { DEFAULT_ERROR_CODE, ERROR_CODES, isErrorCode, withErrorCode } from '../src/error-codes.ts'
// 从**包入口**再取一次：产品拿得到才叫契约（spec/web-errors.md 破坏性变更第 4 条）
import { ERROR_CODES as 入口词表 } from '../src/server.ts'
import { createDaluoServer } from '../src/server.ts'

/**
 * 统一错误契约（R3；spec/web-errors.md）。
 *
 * 清单原话：「`{error, code?}` 的 `code` **时有时无**……我不能依赖它」。本仓实测
 * （`.scratch/r3/scan.mjs`）：**202 处错误响应里 36 处没有 `code`**，还有 4 处 405 的码写成了
 * `bad-request`（与状态码矛盾）。这里把三条都钉住：纯函数矩阵、真 HTTP 扫面、结构门。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 剥块注释：`json(400, …)` 这类锚点不该被注释里的示例带跑偏（本仓在 CRLF 上栽过多次）。 */
const stripBlockComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//gu, '')

describe('错误契约：纯函数（R3）', () => {
  it('★ 4xx/5xx 没给 code ⇒ 按状态码补；2xx 原样', () => {
    expect(withErrorCode(400, { error: 'x' })).toEqual({ error: 'x', code: 'bad-request' })
    expect(withErrorCode(401, { error: 'x' })).toEqual({ error: 'x', code: 'unauthorized' })
    expect(withErrorCode(403, { error: 'x' })).toEqual({ error: 'x', code: 'forbidden' })
    expect(withErrorCode(404, { error: 'x' })).toEqual({ error: 'x', code: 'not-found' })
    expect(withErrorCode(405, { error: 'x' })).toEqual({ error: 'x', code: 'method-not-allowed' })
    expect(withErrorCode(409, { error: 'x' })).toEqual({ error: 'x', code: 'conflict' })
    expect(withErrorCode(413, { error: 'x' })).toEqual({ error: 'x', code: 'payload-too-large' })
    expect(withErrorCode(500, { error: 'x' })).toEqual({ error: 'x', code: 'internal' })
    expect(withErrorCode(501, { error: 'x' })).toEqual({ error: 'x', code: 'not-implemented' })
    // 成功响应**不带** code（决策 6）：原样返回，不做任何加工
    expect(withErrorCode(200, { reply: 'ok' })).toEqual({ reply: 'ok' })
    expect(withErrorCode(304, null)).toBeNull()
  })

  it('★ 显式 code **优先**（409 说自己更具体：busy）', () => {
    const 码 = (s: number, b: unknown) => (withErrorCode(s, b) as { code: string }).code
    expect(withErrorCode(409, { error: '会话正在跑', code: 'busy' })).toEqual({ error: '会话正在跑', code: 'busy' })
    expect(码(400, { error: 'x', code: 'outside-workspace' })).toBe('outside-workspace')
    expect(码(501, { error: 'x', code: 'no-screen' })).toBe('no-screen')
    expect(码(415, { error: 'x', code: 'not-text' }), '文件面的码也在词表里').toBe('not-text')
  })

  it('★ fail loud 三条：码不在词表 / 状态码没缺省码又没给 / 体不是对象', () => {
    expect(() => withErrorCode(400, { error: 'x', code: 'nope' }), '不在词表').toThrow(/不在词表/)
    expect(() => withErrorCode(422, { error: 'x' }), '422 没进映射表').toThrow(/没有缺省错误码/)
    expect(() => withErrorCode(500, '炸了'), '体必须是 JSON 对象').toThrow(/必须是 JSON 对象/)
    expect(() => withErrorCode(500, null)).toThrow(/必须是 JSON 对象/)
  })

  it('★ 词表自洽：去重、映射值都在词表里、映射键都是 4xx/5xx', () => {
    expect(new Set(ERROR_CODES).size, '词表不许有重复').toBe(ERROR_CODES.length)
    for (const [状态, 码] of Object.entries(DEFAULT_ERROR_CODE)) {
      expect(Number(状态), `${状态} 要是 4xx/5xx`).toBeGreaterThanOrEqual(400)
      expect(isErrorCode(码), `${状态} → ${码} 必须在词表里`).toBe(true)
    }
    expect(isErrorCode('bad-request')).toBe(true)
    expect(isErrorCode('too-large'), '旧名已废（破坏性变更第 2 条）').toBe(false)
    expect(isErrorCode(42)).toBe(false)
  })

  it('★ 产品拿得到：词表从包入口（`src/server.ts`）导出，且与内部那份同一份', () => {
    expect(入口词表).toBe(ERROR_CODES)
  })
})

describe('错误契约：真 HTTP 扫面（R3）', () => {
  async function 起服务() {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-err-'))
    dirs.push(dir)
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
      new Response('{}', { status: 200 })) as unknown as typeof fetch)
    const server = createDaluoServer({
      llm,
      cwd: dir,
      configHome: join(dir, 'cfg'),
      guardian: false,
      routes: [
        { method: 'GET', path: '/boom', auth: 'any', run: () => { throw new Error('故意的') } },
        { method: 'GET', path: '/admin', auth: 'any', roles: ['editor'], run: () => new Response('{}') },
      ],
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const auth = await fetch(`${base}/auth`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
    })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
  }

  it('★ 一批错误响应**每个**都带 code 且在词表里（202 处收口的采样式验收）', async () => {
    const h = await 起服务()
    try {
      const 大body = 'x'.repeat(2 * 1024 * 1024) // 超过 1 MiB 的缺省上限（走适配器的 413 那条路）
      const 探 = async (名: string, 期望: number, path: string, init: RequestInit = {}, 带cookie = true) => {
        const res = await fetch(`${h.base}${path}`, { ...init, headers: { ...(带cookie ? { cookie: h.cookie } : {}), ...(init.headers ?? {}) } })
        let body: unknown
        try { body = await res.json() } catch { body = undefined }
        const 码 = (body as { code?: unknown } | undefined)?.code
        expect(res.status, `${名}：状态码`).toBe(期望)
        expect(isErrorCode(码), `${名}：code=${JSON.stringify(码)} 要在词表里（体=${JSON.stringify(body)?.slice(0, 120)}）`).toBe(true)
        return body as { error: string; code: string }
      }
      await 探('未知路径', 404, '/nope')
      await 探('无凭证', 401, '/sessions', {}, false)
      await 探('body 非 JSON', 400, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'not-json' })
      await 探('缺 prompt', 400, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      await 探('未知 run', 404, '/runs/run-不存在')
      await 探('status 非法', 400, '/runs?status=bogus')
      await 探('meta 没等号', 400, '/runs?meta=nope')
      const 方 = await 探('方法不对', 405, '/provider/test')
      expect(方.code, '405 与码必须一致（破坏性变更第 3 条）').toBe('method-not-allowed')
      await 探('体超限', 413, '/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: 大body })
      await 探('注入路由抛错 → internal', 500, '/boom')
      await 探('角色不够 → forbidden', 403, '/admin')
    } finally {
      await h.close()
    }
  })
})

/**
 * 结构门（R3）：防"以后再加一条不带码的路"。
 *
 * **扫整个 `src/`，不是只扫 `server.ts`**——第一版只扫 `server.ts`，于是 `files.ts` 里
 * （`FileApiError` 拼出来的）`not-text` / `not-directory` / `not-regular-file` 三个码**逃过预览**，
 * 上线即让那几条端点变 500（全量跑逮到的）。教训：**闸的扫描面要盖住"码能从哪来"，不是"我最常改哪个文件"**。
 *
 * 扫描方式：剥块注释后同时取两种写法——`json(<三位数>, {` 的状态码、`code: '…'` 与
 * `new FileApiError(<三位数>, '…'` 的码。**不是**按行 grep（多行响应体会漏）。
 */
describe('错误契约：结构门（R3）', () => {
  const 源文件 = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.ts'))
  const 源码们 = 源文件
    .filter((f) => f !== 'error-codes.ts') // 词表自己装着全部码，不是"用法"
    .map((f) => ({ 名: f, 码: stripBlockComments(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')) }))

  it('★ 所有 `json(<4xx/5xx>, {…})` 的状态码都在 DEFAULT_ERROR_CODE 里', () => {
    const 状态们 = 源码们.flatMap(({ 名, 码 }) =>
      [...码.matchAll(/json\(\s*(\d{3})\s*,\s*\{/gu)].map((m) => Number(m[1])).filter((s) => s >= 400).map((s) => ({ 名, s })),
    )
    expect(状态们.length, '扫描数下限（防空集上的真命题）').toBeGreaterThanOrEqual(150)
    const 漏 = [...new Set(状态们.filter(({ s }) => DEFAULT_ERROR_CODE[s] === undefined).map(({ 名, s }) => `${名}:${s}`))]
    expect(漏, `这些状态码没有缺省错误码：${漏.join('、')}`).toEqual([])
  })

  it('★ 所有 `code: \'…\'` / `new FileApiError(<n>, \'…\')` 的码都在词表里', () => {
    const 码们 = 源码们.flatMap(({ 名, 码 }) => [
      ...[...码.matchAll(/code:\s*'([a-z][a-z-]*)'/gu)].map((m) => ({ 名, c: m[1]! })),
      ...[...码.matchAll(/new FileApiError\(\s*\d+\s*,\s*'([a-z][a-z-]*)'/gu)].map((m) => ({ 名, c: m[1]! })),
    ])
    expect(码们.length, '扫描数下限').toBeGreaterThanOrEqual(100)
    const 野 = [...new Set(码们.filter(({ c }) => !isErrorCode(c)).map(({ 名, c }) => `${名}:${c}`))]
    expect(野, `词表外的码：${野.join('、')}（加码要同步 error-codes.ts 与 spec/web-errors.md）`).toEqual([])
  })

  it('★ 闸自证能红：喂一段带野码 / 野状态码的样本，两道都要报', () => {
    // 与 `check-erasable` 的"自检"同款：闸要**证明它能失败**，不是"当前恰好干净"
    const 样本 = "json(422, { error: 'x' })\njson(400, { error: 'y', code: 'nope' })\nnew FileApiError(400, 'also-nope', 'z')\n"
    const 野状态 = [...样本.matchAll(/json\(\s*(\d{3})\s*,\s*\{/gu)].map((m) => Number(m[1])).filter((s) => s >= 400 && DEFAULT_ERROR_CODE[s] === undefined)
    expect(野状态, '422 该被判为"没有缺省码"').toEqual([422])
    const 野码 = [
      ...[...样本.matchAll(/code:\s*'([a-z][a-z-]*)'/gu)].map((m) => m[1]!),
      ...[...样本.matchAll(/new FileApiError\(\s*\d+\s*,\s*'([a-z][a-z-]*)'/gu)].map((m) => m[1]!),
    ].filter((c) => !isErrorCode(c))
    expect(野码.sort(), '两个野码都该被逮到').toEqual(['also-nope', 'nope'])
  })
})
