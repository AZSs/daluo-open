/**
 * **已知领域状态不许冒充 `500 internal`**（issue #28 / #32；spec/web-errors.md 的 R3 演进节）。
 *
 * 要钉三件事，缺一条都可能是假绿：
 * ①**分类表本身**（纯函数）：四个具名错误各自映射到哪个状态/码，未命中仍 `undefined`；
 * ②**它真的接在请求路径上**——两条路径都要覆盖：错误**冒到派发兜底**的（`/page` 没有自己的 catch）
 *   与**路由自己 catch 后再 500** 的（`/sessions/anchors`、`/queue`）。只测前者的话，把后者那十几处
 *   `if (分类 !== undefined) return 分类` 删掉也不会红；
 * ③**判据能区分「真的是分类器给的 413」与「请求体适配器自己拦的 413」**——两者状态码与码完全一样
 *   （都是 413 `payload-too-large`），只看状态码的话，即使分类器整段没生效也照样绿。所以对超大输入
 *   额外断 `error` 里 core 的原话（「事件体积超限」）：适配器那条路不会说这句话。
 */
import { appendFile, mkdtemp, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog, EventTooLargeError, LlmClient, type SessionEvent } from '@daluo/core'
import { CorruptLogError, SessionFormatUnsupportedError, WriterBusyError, appendEvents, 锁占用错误 } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'
import { classifyRouteError, classifiedErrorResponse } from '../src/error-classify.ts'
import { isErrorCode } from '../src/error-codes.ts'

const dirs: string[] = []
async function tempDir(): Promise<string> {
  // `realpath`：macOS 的 `/var` 是指向 `/private/var` 的符号链接（本仓踩过的假红）
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'daluo-err-classify-')))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 一个不碰网络、但可以**拖住**的 mock（写者忙那条判据要它：第一个 /chat 得活着一段时间）。 */
function mockLlm(延迟毫秒 = 0): LlmClient {
  const fetchMock = async (): Promise<Response> => {
    if (延迟毫秒 > 0) await new Promise((r) => setTimeout(r, 延迟毫秒))
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200 })
  }
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

interface 句柄 {
  readonly base: string
  readonly cookie: string
  readonly dir: string
  readonly close: () => Promise<void>
}

async function 起服务(opts: { llm?: LlmClient; routes?: Parameters<typeof createDaluoServer>[0]['routes'] } = {}): Promise<句柄> {
  const dir = await tempDir()
  const server: Server & { launchToken: string } = createDaluoServer({
    llm: opts.llm ?? mockLlm(),
    cwd: dir,
    ...(opts.routes === undefined ? {} : { routes: opts.routes }),
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const close = async (): Promise<void> => {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
  try {
    const auth = await fetch(`${base}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: server.launchToken }),
    })
    if (auth.status !== 200) throw new Error(`测试前置失败：/auth → ${auth.status}`)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    return { base, cookie, dir, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** 手写一份会话日志（**故意**不走 `appendEvents`——截头/版本过新这类样本必须能原样写出来）。 */
async function 手写会话(dir: string, name: string, 行们: readonly string[], 头 = JSON.stringify({ $daluoFormat: 1 })): Promise<string> {
  const file = join(dir, '.daluo', 'sessions', name)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${头}\n${行们.join('\n')}\n`, 'utf8')
  return file
}

/** 一条 `session/created`（`state.sessionId` 由它设定——没有它的会话「没有可操作的身份」）。 */
function 出生(seq: number, sessionId = 's-ok'): SessionEvent {
  return { sessionId, seq, ts: '2026-11-16T00:00:00.000Z', type: 'session/created' }
}

/** 一条 `message/user`。 */
function 用户(seq: number, content = 'hi', sessionId = 's-ok'): SessionEvent {
  return { sessionId, seq, ts: '2026-11-16T00:00:00.000Z', type: 'message/user', content }
}

/** 正常会话（走 `appendEvents` ⇒ 与 `daluo run` 写出来的东西同形，含校验和）。 */
async function 造会话(dir: string, name: string, events: readonly SessionEvent[]): Promise<string> {
  const file = join(dir, '.daluo', 'sessions', name)
  await appendEvents(file, events)
  return file
}

describe('classifyRouteError：分类表（纯函数）', () => {
  it('★ 写者忙 → 409 busy，文案仍是那句带 pid 的话（一个字段都没另写）', () => {
    const c = classifyRouteError(new WriterBusyError(4321))
    expect(c).toMatchObject({ status: 409, code: 'busy' })
    expect(c?.error).toContain('pid 4321')
    expect(c?.error).toContain('正被另一个进程写')
  })

  it('★ 日志损坏 → 409 corrupt-session；格式过新 → 409 unsupported-format（两者不许混成一个）', () => {
    const 坏 = classifyRouteError(new CorruptLogError('corrupt session log at /x.jsonl:2: 该行是合法 JSON 但不是对象（null）'))
    const 新 = classifyRouteError(new SessionFormatUnsupportedError('session log "/x.jsonl" has format version 9 — 需升级以读取该文件'))
    expect(坏).toMatchObject({ status: 409, code: 'corrupt-session' })
    expect(新).toMatchObject({ status: 409, code: 'unsupported-format' })
    expect(坏?.code).not.toBe(新?.code)
  })

  it('★ 等锁超时 → 409 busy（资源占用，不是服务端 bug）', () => {
    const c = classifyRouteError(new 锁占用错误('/tmp/settings.json.lock', { pid: 4321, token: 't', at: '' }, 5000))
    expect(c).toMatchObject({ status: 409, code: 'busy' })
    expect(c?.error).toContain('pid 4321')
  })

  it('★ 事件超过单事件上限 → 413 payload-too-large（不是 500，也不是被吞掉）', () => {
    const c = classifyRouteError(new EventTooLargeError('session/renamed', 1_000_000, 65_536))
    expect(c).toMatchObject({ status: 413, code: 'payload-too-large' })
    expect(c?.error).toContain('事件体积超限')
  })

  it('★ 未命中不硬猜：普通 Error / 字符串 / undefined 都返回 undefined（真 bug 仍 500）', () => {
    expect(classifyRouteError(new Error('TypeError: x is not a function'))).toBeUndefined()
    expect(classifyRouteError('随便一句')).toBeUndefined()
    expect(classifyRouteError(undefined)).toBeUndefined()
    expect(classifyRouteError({ name: 'WriterBusyError', message: '长得像但不是' })).toBeUndefined()
  })

  it('★ classifiedErrorResponse：命中给响应（码在词表里），未命中给 undefined', async () => {
    const res = classifiedErrorResponse(new WriterBusyError(7))
    expect(res?.status).toBe(409)
    const body = (await res!.json()) as { code?: unknown; error?: unknown }
    expect(isErrorCode(body.code)).toBe(true)
    expect(body.code).toBe('busy')
    expect(classifiedErrorResponse(new Error('普通'))).toBeUndefined()
  })
})

describe('分类接在请求路径上：派发兜底那条（issue #28）', () => {
  it('★ 注入路由抛四类具名错误 → 各自的状态/码；普通错误仍是 500 internal', async () => {
    const h = await 起服务({
      routes: [
        { method: 'GET', path: '/t-busy', auth: 'any', run: () => { throw new WriterBusyError(999) } },
        { method: 'GET', path: '/t-corrupt', auth: 'any', run: () => { throw new CorruptLogError('corrupt session log at x:1: 假的') } },
        { method: 'GET', path: '/t-new', auth: 'any', run: () => { throw new SessionFormatUnsupportedError('太新了') } },
        { method: 'GET', path: '/t-big', auth: 'any', run: () => { throw new EventTooLargeError('session/renamed', 10, 1) } },
        { method: 'GET', path: '/t-boom', auth: 'any', run: () => { throw new Error('故意的真 bug') } },
      ],
    })
    try {
      const 表 = [
        ['/t-busy', 409, 'busy'],
        ['/t-corrupt', 409, 'corrupt-session'],
        ['/t-new', 409, 'unsupported-format'],
        ['/t-big', 413, 'payload-too-large'],
        ['/t-boom', 500, 'internal'],
      ] as const
      for (const [path, status, code] of 表) {
        const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
        const body = (await res.json()) as { code?: string }
        expect([path, res.status, body.code], `${path} 的状态/码`).toEqual([path, status, code])
      }
    } finally {
      await h.close()
    }
  })
})

describe('真会话：损坏 / 截头 / 格式过新（issue #28 的原表）', () => {
  it('★ 含 null 行的会话：/page（兜底路径）与 /queue（路由自己 catch 的路径）都是 409 corrupt-session', async () => {
    const h = await 起服务()
    try {
      const 坏 = await 造会话(h.dir, 's-null.jsonl', [出生(1), 用户(2)])
      await appendFile(坏, 'null\n') // 合法 JSON 但不是对象（issue #21 那一档）
      for (const path of ['/page?session=s-null.jsonl', '/sessions/anchors?session=s-null.jsonl']) {
        const res = await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })
        const body = (await res.json()) as { code?: string; error?: string }
        expect([path, res.status, body.code], `${path} 不许再是 500`).toEqual([path, 409, 'corrupt-session'])
        expect(body.error).toContain('corrupt session log')
      }
      const q = await fetch(`${h.base}/queue`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's-null.jsonl', op: 'add', content: '接着干' }),
      })
      const qb = (await q.json()) as { code?: string }
      expect([q.status, qb.code]).toEqual([409, 'corrupt-session'])
    } finally {
      await h.close()
    }
  })

  it('★ 截头会话（首条 seq=5）：/sessions/anchors 是 409 corrupt-session', async () => {
    const h = await 起服务()
    try {
      await 手写会话(h.dir, 's-trunc.jsonl', [JSON.stringify({ sessionId: 's-trunc', seq: 5, ts: '2026-11-16T00:00:00.000Z', type: 'message/user', content: 'hi' })])
      const res = await fetch(`${h.base}/sessions/anchors?session=s-trunc.jsonl`, { headers: { cookie: h.cookie } })
      const body = (await res.json()) as { code?: string; error?: string }
      expect([res.status, body.code]).toEqual([409, 'corrupt-session'])
      expect(body.error).toContain('首条事件 seq 必须是 1')
    } finally {
      await h.close()
    }
  })

  it('★ 格式比本 build 新：409 unsupported-format（不是 corrupt-session——文件没坏，是要升级）', async () => {
    const h = await 起服务()
    try {
      await 手写会话(h.dir, 's-new.jsonl', [], JSON.stringify({ $daluoFormat: 999 }))
      const res = await fetch(`${h.base}/page?session=s-new.jsonl`, { headers: { cookie: h.cookie } })
      const body = (await res.json()) as { code?: string; error?: string }
      expect([res.status, body.code]).toEqual([409, 'unsupported-format'])
      expect(body.error).toContain('需升级以读取')
    } finally {
      await h.close()
    }
  })
})

describe('超大的用户输入：413 payload-too-large，且**真的**来自分类器（issue #28）', () => {
  /** 恰好过得了请求体上限（1 MiB）、又超得了单事件上限（64 KiB）的字符串。 */
  const 大 = 'x'.repeat(1_000_000)

  it('★ 1MB title → POST /sessions/rename 413 + core 的原话「事件体积超限」', async () => {
    const h = await 起服务()
    try {
      await 造会话(h.dir, 's-ok.jsonl', [出生(1), 用户(2)])
      const res = await fetch(`${h.base}/sessions/rename`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's-ok.jsonl', title: 大 }),
      })
      const body = (await res.json()) as { code?: string; error?: string }
      expect([res.status, body.code]).toEqual([413, 'payload-too-large'])
      // **区分假绿的关键**：适配器自己拦请求体时不会说这句话（两者状态码/码完全相同）
      expect(body.error, '这不是分类器给的 413，而是请求体适配器拦的').toContain('事件体积超限')
    } finally {
      await h.close()
    }
  })

  it('★ 1MB objective → POST /goal 413 payload-too-large（goal-routes 自己 catch 的那条路）', async () => {
    const h = await 起服务()
    try {
      await 造会话(h.dir, 's-ok.jsonl', [出生(1), 用户(2)])
      const res = await fetch(`${h.base}/goal`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's-ok.jsonl', op: 'set', objective: 大 }),
      })
      const body = (await res.json()) as { code?: string; error?: string }
      expect([res.status, body.code]).toEqual([413, 'payload-too-large'])
      expect(body.error).toContain('事件体积超限')
    } finally {
      await h.close()
    }
  })

  /**
   * #28 原表里这条是**第三种接缝**：`provider-routes` 的 `/session-model` 自己 `return json(500,
   * { error: `写会话日志失败：…` })` ——错误被**拼进文案**而不是冒到兜底，所以只测兜底路径不会红。
   */
  it('★ 1MB model → POST /session-model 413（provider-routes 自己拼 500 那条接缝）', async () => {
    const h = await 起服务()
    try {
      await 造会话(h.dir, 's-ok.jsonl', [出生(1), 用户(2)])
      const res = await fetch(`${h.base}/session-model`, {
        method: 'POST',
        headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ session: 's-ok.jsonl', model: 大 }),
      })
      const body = (await res.json()) as { code?: string; error?: string }
      expect([res.status, body.code]).toEqual([413, 'payload-too-large'])
      expect(body.error, '还是那句：适配器的 413 不会说「事件体积超限」').toContain('事件体积超限')
    } finally {
      await h.close()
    }
  })
})

describe('写者忙：两个并发 /chat（issue #32 的真机复现）', () => {
  it('★ 第二个请求 409 busy（不是 500 internal），第一个 200，日志 seq 连续可 restore', async () => {
    const h = await 起服务({ llm: mockLlm(600) })
    try {
      await 造会话(h.dir, 's-h.jsonl', [出生(1), 用户(2)])
      const 发 = (prompt: string): Promise<Response> =>
        fetch(`${h.base}/chat`, {
          method: 'POST',
          headers: { cookie: h.cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ prompt, logFile: 's-h.jsonl' }),
        })
      const 甲 = 发('第一轮')
      // 等第一个请求**确实**持上写者锁——不然「第二个 409」可能只是撞上了别的错（判据的前置条件）
      const 锁 = join(h.dir, '.daluo', 'sessions', 's-h.jsonl.writer')
      let 有锁 = false
      for (let i = 0; i < 500 && !有锁; i++) {
        有锁 = await stat(锁).then(() => true, () => false)
        if (!有锁) await new Promise((r) => setTimeout(r, 10))
      }
      expect(有锁, '前置：第一个请求必须已经持上写者锁（否则这条 409 是假绿）').toBe(true)
      const 乙 = await 发('第二轮')
      const 乙体 = (await 乙.json()) as { code?: string; error?: string }
      expect([乙.status, 乙体.code], '第二个请求不许是 500').toEqual([409, 'busy'])
      expect(乙体.error).toContain('正被另一个进程写')
      const 甲res = await 甲
      expect(甲res.status).toBe(200)
      // 日志没被写坏：seq 连续（写者锁与 EventLog 的身份校验都该守住这件事）
      const log = await EventLog.restore(join(h.dir, '.daluo', 'sessions', 's-h.jsonl'))
      const seqs = log.snapshot().map((e) => e.seq)
      expect(seqs).toEqual(seqs.map((_, i) => i + 1))
    } finally {
      await h.close()
    }
  })
})
