import { readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SKILL_TOOL_NAME } from '../../core/src/agent/tools/skill.ts'
import { LlmClient, contextThresholdTokens, type SkillRoot } from '@daluo/core'
import { resolvePublicTrust } from '@daluo/server'
import {
  DEFAULT_SERVE_PORT,
  MIN_SERVE_TOKEN_LENGTH,
  parseServePort,
  resolveServeToken,
  serveCompactBudget,
  serveServerOptions,
  serveStartupLines,
  startServeServer,
  stopServeServer,
} from '../src/serve.ts'

/**
 * `daluo serve`（spec/web-transport.md）：端口/host 解析 + 启动行 + **真起服务的授权往返**。
 *
 * 最要紧的一条：启动行打印的 token 必须就是**真能换 cookie** 的那个——
 * 打印与实际不一致是最容易犯、也最难发现的一类错（用户粘进去得到 401，却不知道错在哪）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-serve-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  /**
   * **`maxRetries` 不是掩盖问题，是应付一个真实的竞态**（`U-31`）：`serve` 的孤儿收尸器在启动时
   * 会往 `<cwd>/.daluo/` 写账本（原子写会**短暂**出现一个 tmp 文件）；`rm -r` 先列目录、再逐个删，
   * 恰在那几毫秒里出现新条目 ⇒ `ENOTEMPTY`。这是「目录在被写的同时被删」的固有形态，
   * 与 `stopServeServer` 有没有等干净无关（别的测试也会碰同一个 `.daluo`）。
   */
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })))
  dirs.length = 0
})

function mockLlm(): LlmClient {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
  }), { status: 200 }))
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

/**
 * 跑一轮**真会话**（`/auth` 换 cookie → `POST /chat` → 等流结束），返回**每次**模型请求带去的工具名。
 *
 * 为什么读工具名而不是断言参数：工具面是「装配真的生效了」唯一可观测的面——参数传下去了但装配
 * 建在另一份 env/根上时，工具名不会出现，而参数断言照样绿（本仓记过的「判据全绿、行为是死的」）。
 */
/** 递归列一个目录下的 `.ts`（源码守卫用）。 */
function 所有源文件(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) 所有源文件(p, out)
    else if (entry.name.endsWith('.ts')) out.push(p)
  }
  return out
}

async function 跑一轮真会话(
  cwd: string,
  输入: { env?: Record<string, string | undefined>; skillRoots?: readonly SkillRoot[] },
  logFile: string,
): Promise<string[][]> {
  const seen: string[][] = []
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: { function: { name: string } }[] }
    seen.push((body.tools ?? []).map((t) => t.function.name))
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
    }), { status: 200 })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  const { server, url, token } = await startServeServer({
    llm, cwd, port: 0, host: '127.0.0.1',
    // 本组测的是 DALUO_SKILL_ROOTS 的接线；内置来源默认开会给阴性对照添上 code-review，
    // 显式关掉才复现「不给根 ⇒ 一个技能都没有」的前提。
    env: { DALUO_BUILTIN_SKILLS: '0', ...(输入.env ?? {}) },
    ...(输入.skillRoots ? { skillRoots: 输入.skillRoots } : {}),
  })
  try {
    const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual' })
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const res = await fetch(`${url}/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
      body: JSON.stringify({ prompt: '只回一个字：好', logFile }),
    })
    expect(res.status, `POST /chat 应 2xx（得到 ${res.status}）`).toBeLessThan(300)
    await res.text() // 等这条流结束 = 一轮跑完
  } finally {
    await stopServeServer(server)
  }
  return seen
}

describe('parseServePort', () => {
  it('缺省 3000；DALUO_PORT 覆盖；位置参数优先', () => {
    expect(parseServePort({ env: {} })).toBe(DEFAULT_SERVE_PORT)
    expect(parseServePort({ env: { DALUO_PORT: '8080' } })).toBe(8080)
    expect(parseServePort({ argPort: '9123', env: { DALUO_PORT: '8080' } })).toBe(9123)
    expect(parseServePort({ env: {} , argPort: '0' })).toBe(0) // 0 = 随机端口（测试/临时用）
  })

  it('★ `PORT` 是云平台约定（spec/web-transport.md §8）：没人声明时兜底，但不盖过 DALUO_PORT', () => {
    expect(parseServePort({ env: { PORT: '4321' } })).toBe(4321)
    expect(parseServePort({ env: { PORT: '4321', DALUO_PORT: '8080' } })).toBe(8080)
    expect(parseServePort({ env: { PORT: '4321' }, argPort: '9123' })).toBe(9123)
    // 非法值仍然 fail loud（不静默回落）
    expect(() => parseServePort({ env: { PORT: 'abc' } })).toThrow(/端口非法/)
  })

  it('★ 非法端口 fail loud（不静默回落——回落会让「我明明填了 8080」变成查不出的悬案）', () => {
    for (const bad of ['abc', '1.5', '-1', '70000']) {
      expect(() => parseServePort({ env: { DALUO_PORT: bad } }), bad).toThrow(/端口非法/)
    }
  })
})

/**
 * `DALUO_SERVE_TOKEN`（spec/web-transport.md §8）：对外模式下唯一的凭据通道。
 * 它是"能不能进"的全部，所以**过短必须 fail loud**——弱口令等于没有闸。
 */
describe('resolveServeToken', () => {
  const 够长 = 'k'.repeat(MIN_SERVE_TOKEN_LENGTH)
  const 对外 = resolvePublicTrust({ origin: 'https://daluo.example.com' })!

  it('未声明/空串 → undefined（＝本机形态：token 在进程内随机生成，行为逐字不变）', () => {
    expect(resolveServeToken(undefined)).toBeUndefined()
    expect(resolveServeToken('')).toBeUndefined()
    expect(resolveServeToken('   ')).toBeUndefined()
    // 本机形态下带了 loopback host 也一样免 token（`localOpen` 那条判据靠的正是这个 undefined）
    expect(resolveServeToken(undefined, undefined)).toBeUndefined()
  })

  it('够长就用它本身（前后空白剥掉）', () => {
    expect(resolveServeToken(够长)).toBe(够长)
    expect(resolveServeToken(`  ${够长}  `)).toBe(够长)
    // 对外模式下够长的 token 照用：下一条拒的是「没设」，不是「设了对外模式」
    expect(resolveServeToken(够长, 对外)).toBe(够长)
  })

  it('★ 过短 fail loud（31 个字符也不行——差一个字符不该被容忍）', () => {
    for (const bad of ['daluo', '123456', 'k'.repeat(MIN_SERVE_TOKEN_LENGTH - 1)]) {
      expect(() => resolveServeToken(bad), bad).toThrow(/DALUO_SERVE_TOKEN/)
    }
  })

  /**
   * **对外模式缺 token ⇒ fail loud**（2026-12-02 下游审查 issue #1，`postmortem/0017-repro-issue1-before.txt`）：
   * 修前只防住了弱口令，没防住「压根没设」——声明了公开源、没给 token，服务改用进程内随机生成的那枚，
   * 而它只打印在本机启动行：云端没有那个终端。表现是容器正常启动、`/health` 200、业务调用一律 401，
   * 可用凭据只存在于 stdout 一行（重启即换）；启动行还自称「token 来自 DALUO_SERVE_TOKEN」。
   * 与 `resolveServeHost` 那条「非 loopback 必须先声明公开源」同级：半套声明在启动时抛，不留悬案。
   */
  it('★ 对外模式（已声明公开源）未设 token ⇒ fail loud（缺省那枚随机 token 只有本机终端看得到：起得来、没人进得去）', () => {
    for (const raw of [undefined, '', '   ']) {
      expect(() => resolveServeToken(raw, 对外), `raw=${JSON.stringify(raw)}`).toThrow(/DALUO_SERVE_TOKEN/)
    }
    // 报错要点名是哪条声明触发的（操作员要知道这两个旋钮是一对）
    expect(() => resolveServeToken(undefined, 对外)).toThrow(/DALUO_SERVE_PUBLIC_ORIGIN/)
  })
})

describe('serveStartupLines', () => {
  it('第一行给 URL、第二行给可直接粘浏览器的 GET /auth 链接（token 只在进程内）', () => {
    const lines = serveStartupLines({ url: 'http://127.0.0.1:3000', token: 'TOK' })
    expect(lines[0]).toContain('http://127.0.0.1:3000')
    expect(lines[1]).toContain('http://127.0.0.1:3000/auth?token=TOK')
    expect(lines.join('\n')).toContain('loopback')
  })

  it('★ 本机免 token 模式：只给可直接打开的 URL，不再打印 /auth 一次性链接（spec §3 修订）', () => {
    const lines = serveStartupLines({ url: 'http://127.0.0.1:3000', token: 'TOK', localOpen: true })
    expect(lines[0]).toContain('http://127.0.0.1:3000')
    expect(lines.join('\n')).not.toContain('/auth?token=')
    expect(lines[1]).toContain('直接')
    expect(lines.join('\n')).toContain('免 token')
  })

  it('★ 对外模式不再说「只监听本机 loopback」——**启动行不许说谎**（那是操作员唯一的依据）', () => {
    const lines = serveStartupLines({ url: 'https://daluo-abc.example.com', token: 'TOK', external: true })
    expect(lines[1]).toContain('https://daluo-abc.example.com/auth?token=TOK')
    expect(lines.join('\n')).not.toContain('只监听本机')
    expect(lines.join('\n')).toContain('DALUO_SERVE_TOKEN')
  })

  /**
   * **工作根及其来源进启动行**（2026-12-02 下游审查 issue #8，`postmortem/0017`）：起点的三档取值链
   * （`--cwd` > 设置里上次的项目 > 进程 cwd）本身是对的，缺的是落在哪一档没有任何输出——容器里配置目录
   * 一旦持久化/共享，重启后根跟着漂到上次那个工作区，而启动行一个字不提。启动行是操作员唯一能照着查的依据。
   */
  it('★ 多一行「工作区根」并点名来源（继承自设置那一档要把「不是进程 cwd」说出来）', () => {
    const 基 = { url: 'http://127.0.0.1:3000', token: 'TOK', localOpen: true } as const
    expect(serveStartupLines({ ...基, workspace: { root: '/w', source: 'cwd' } }).at(-1)).toBe('工作区根：/w（--cwd 显式指定）')
    expect(serveStartupLines({ ...基, workspace: { root: '/w', source: 'settings' } }).at(-1))
      .toBe('工作区根：/w（来自设置里上次打开的项目，不是进程 cwd——要钉死请传 --cwd）')
    expect(serveStartupLines({ ...基, workspace: { root: '/w', source: 'process' } }).at(-1)).toBe('工作区根：/w（进程 cwd）')
    // 对外模式也加（容器里这一行最要紧），且不动前面几行的位置
    const 对外的 = serveStartupLines({ url: 'https://daluo-abc.example.com', token: 'TOK', external: true, workspace: { root: '/w', source: 'process' } })
    expect(对外的[1]).toContain('/auth?token=TOK')
    expect(对外的.at(-1)).toBe('工作区根：/w（进程 cwd）')
    // 不传 workspace ⇒ 不多这一行（嵌入方/桌面宿主自己决定怎么报，不替它们刷屏）
    expect(serveStartupLines(基).some((l) => l.includes('工作区根'))).toBe(false)
  })
})

describe('startServeServer：真起服务 + 授权往返', () => {
  it('★ 启动行里的 token 就是真能换 cookie 的那个（浏览器 GET /auth 路径）', async () => {
    const cwd = await tempDir()
    const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      // 未授权 → 401
      expect((await fetch(`${url}/sessions`)).status).toBe(401)
      // 启动行与真实值一致
      const lines = serveStartupLines({ url, token })
      const authUrl = `${url}/auth?token=${token}`
      expect(lines[1]).toContain(authUrl)
      // 浏览器路径：GET /auth?token=… → 302 + 种 cookie
      const auth = await fetch(authUrl, { redirect: 'manual' })
      expect(auth.status).toBe(302)
      expect(auth.headers.get('location')).toBe('/')
      const setCookie = auth.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain('daluo_session=')
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Strict')
      expect(setCookie).not.toContain('Secure') // loopback HTTP：加了浏览器不回送
      // 拿 cookie 之后可用
      const cookie = setCookie.split(';')[0]!
      const sessions = await fetch(`${url}/sessions`, { headers: { cookie } })
      expect(sessions.status).toBe(200)
      expect(((await sessions.json()) as { sessions: string[] }).sessions).toEqual([])
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })

  it('★ 错 token 的启动链接 → 401 且**不种 cookie**（不能靠错的链接拿到授权）', async () => {
    const cwd = await tempDir()
    const { server, url } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      const bad = await fetch(`${url}/auth?token=wrong`, { redirect: 'manual' })
      expect(bad.status).toBe(401)
      expect(bad.headers.get('set-cookie')).toBeNull()
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
    }
  })
})

/**
 * **对外模式接线**（spec/web-transport.md §8）：`trust` + 固定 `launchToken` 真的走到围栏与凭据上。
 *
 * 为什么单列一条而不是只测纯函数：纯函数全绿、装配那行漏传，页面上就是「起得来但谁都进不去」
 * （换 cookie 的 token 对不上）或「所有请求 403」（策略没下去）——两种都只在真起服务时才露出来。
 */
describe('startServeServer：本机免 token（2026-11-03 用户口径）', () => {
  it('★ 不开 token 也进得去：不带任何 cookie 直接 GET /sessions = 200（此前是 401）', async () => {
    const cwd = await tempDir()
    const { server, url } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', localOpen: true })
    try {
      const 列表 = await fetch(`${url}/sessions`)
      expect(列表.status).toBe(200)
      expect(((await 列表.json()) as { sessions: string[] }).sessions).toEqual([])
      // 静态页也能直接开（浏览器落地页）
      expect((await fetch(`${url}/`)).status).toBe(200)
    } finally {
      await stopServeServer(server)
    }
  })
})

describe('startServeServer 对外模式接线', () => {
  it('★ 固定 token + 公开源策略：公开源 Origin 放行、别的源 403、token 就是服务认的那一个', async () => {
    const cwd = await tempDir()
    const trust = resolvePublicTrust({ origin: 'https://daluo-abc.example.com' })!
    const token = 't'.repeat(MIN_SERVE_TOKEN_LENGTH)
    const { server, token: used } = await startServeServer({
      llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', trust, launchToken: token,
    })
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      expect(used, '固定 token 必须就是服务真正认的那个（否则启动行给的链接换不到 cookie）').toBe(token)
      const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual', headers: { origin: trust.origin } })
      expect(auth.status, '带声明公开源 Origin 的授权请求应放行（本机模式下同一条是 403）').toBe(302)
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      expect((await fetch(`${url}/sessions`, { headers: { cookie, origin: trust.origin } })).status).toBe(200)
      // 别的源仍然拦在授权之前
      expect((await fetch(`${url}/sessions`, { headers: { cookie, origin: 'https://evil.com' } })).status).toBe(403)
    } finally {
      await stopServeServer(server)
    }
  })
})

/**
 * **工作根来源：句柄 → 启动行**（issue #8 的 CLI 那一半；服务端那一半在
 * `packages/server/test/workspace-root-source.test.ts`）。本仓对「库里有没有」与「产品走不走」分开钉
 * （见 `entry-wiring.test.ts`）：句柄报得再准，`runServeCommand` 不把它交给启动行，容器 stdout 里还是没有那一行。
 */
describe('工作根来源：句柄 → 启动行', () => {
  it('★ startServeServer 起的服务如实报根与来源（显式 cwd ⇒ \'cwd\'）', async () => {
    const cwd = await tempDir()
    const { server } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      expect(server.workspaceRoot()).toBe(cwd)
      expect(server.workspaceRootSource()).toBe('cwd')
    } finally {
      await stopServeServer(server)
    }
  })

  it('★ 接线（源码级）：runServeCommand 把句柄报的根与来源交给 serveStartupLines', async () => {
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/serveStartupLines\(\{[\s\S]*?workspace: \{ root: server\.workspaceRoot\(\), source: server\.workspaceRootSource\(\) \}/)
  })
})

/**
 * **对外模式缺 token 的接线**（issue #1）：`resolveServeToken` 抛得再对，`runServeCommand` 不把 `trust`
 * 交给它，命令照样静默回落到随机 token。真起进程那一层的行为在 `serve-public-e2e.test.ts`。
 */
describe('对外模式缺 token 的接线', () => {
  it('★ 接线（源码级）：runServeCommand 把 trust 交给 resolveServeToken', async () => {
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/resolveServeToken\(merged\.DALUO_SERVE_TOKEN, trust\)/)
  })
})

/**
 * **跨源 API 面**（`spec/web-transport-api-plane.md`，2026-12-02）的命令层：旋钮解析与启动行。
 * 服务端那一半（围栏 / 只认 Bearer / CORS / 预检）在 `packages/server/test/api-plane.test.ts`。
 */
describe('跨源 API 面的命令层', () => {
  it('[AC-8] ★ 接线（源码级）：runServeCommand 把 DALUO_SERVE_TRUSTED_ORIGINS 交给 resolvePublicTrust（少了这一跳，env 写了也静默无效）', async () => {
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/resolvePublicTrust\(\{[\s\S]{0,200}?apiOrigins: merged\.DALUO_SERVE_TRUSTED_ORIGINS,?[\s\S]{0,40}?\}\)/)
  })

  it('[AC-12] ★ 启动行多一行「跨源 API 面（只认 Bearer、不认 cookie）」并列出全部受信源；没声明就不多这一行', () => {
    const 基 = { url: 'https://qtp-sandbox-1.demo.corp', token: 'TOK', external: true } as const
    const 有 = serveStartupLines({ ...基, apiOrigins: ['https://qtp.demo.corp', 'https://admin.demo.corp'] })
    expect(有.at(-1)).toBe('跨源 API 面（只认 Bearer、不认 cookie）：https://qtp.demo.corp、https://admin.demo.corp')
    expect(有[1], '不动前面几行的位置').toContain('/auth?token=TOK')
    expect(serveStartupLines(基).some((l) => l.includes('跨源 API 面'))).toBe(false)
    // 本机免 token 形态没有 API 面（没有公开源就没有 API 面）——传了也不该刷出来
    expect(serveStartupLines({ url: 'http://127.0.0.1:3000', token: 'TOK', localOpen: true, apiOrigins: ['https://x.example.com'] }).some((l) => l.includes('跨源 API 面'))).toBe(false)
  })

  it('[AC-12] ★ 接线（源码级）：runServeCommand 把策略里的受信源交给 serveStartupLines（纯函数会印、命令不传，容器 stdout 里还是没有那一行）', async () => {
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/serveStartupLines\(\{[\s\S]*?apiOrigins: trust\.apiOrigins/)
  })
})

describe('stopServeServer：优雅关闭', () => {
  it('★ SSE 长连接还开着时 stop 也要能返回（只调 close 会永远等那条连接——第一次 Ctrl+C 进程挂住）', async () => {
    const cwd = await tempDir()
    const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    // 换 cookie，然后开一条**不会自己结束**的 SSE 连接（= 浏览器还开着页面的形态）
    const auth = await fetch(`${url}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
    expect(auth.status).toBe(200)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const res = await fetch(`${url}/events?session=never-created.jsonl`, { headers: { cookie } })
    expect(res.status).toBe(200)
    try {
      // stop 必须在超时内完成：`/events` 是永续长连接，`server.close()` 的回调要等所有连接结束才触发
      await Promise.race([
        stopServeServer(server),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('stop 挂住：close 在等 SSE 长连接（缺 closeAllConnections）')), 3000)),
      ])
    } finally {
      // 失败路径也要把进程收拾干净（destroy 连接 → close 回调随之触发），别让 worker 挂住
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      await res.body!.cancel().catch(() => undefined)
    }
  })
})

describe('stopServeServer：装配级资源收口', () => {
  it('★ dispose 被 await（fire-and-forget 会让 SIGINT 先于插件子进程的 SIGTERM）', async () => {
    let closed = false
    let disposed = false
    const fake = {
      closeAllConnections: (): void => {},
      close: (cb: () => void): void => {
        closed = true
        cb()
      },
      // 故意异步：不 await 的实现会让断言读到 false
      dispose: async (): Promise<void> => {
        await new Promise((r) => setTimeout(r, 20))
        disposed = true
      },
    } as unknown as Parameters<typeof stopServeServer>[0]
    await stopServeServer(fake)
    expect(closed).toBe(true)
    expect(disposed, 'dispose 没被 await').toBe(true)
  })
})

describe('serveCompactBudget：客户声明的上下文窗口接线（spec/compaction.md「窗口改由客户声明」——serve 入口不得直用 128k 兜底）', () => {
  const CRED = {
    DALUO_LLM_BASE_URL: 'https://x/v1',
    DALUO_LLM_API_KEY: 'k',
    DALUO_LLM_MODEL: 'm',
  }

  it('★ 声明窗口 → 预算随窗口缩放；未声明 → 保守兜底 128k', () => {
    // 期望值写全**返回的每一个字段**：`toEqual` 在这里是「返回面清单」的判据 ——
    // 少写一个字段，那个字段就等于「产品入口没交出去」（`reserveOutputTokens`/`bufferTokens`
    // 正是这么漏掉的，见 `P1-29`）。
    expect(serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000' }))
      .toEqual({
        contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 40, keepTokens: 20_000, enableLlmSummary: true,
      })
    expect(serveCompactBudget(CRED))
      .toEqual({
        contextWindowTokens: 128_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 40, keepTokens: 20_000, enableLlmSummary: true,
      })
  })

  it('★ 阈值那两笔（P1-29）也走 serve 入口：小窗口能靠调小它们救回来', () => {
    // 32k 窗口配缺省扣减 ⇒ 装不下（阈值会算成 0 ⇒ 每轮压），serve 入口必须 fail loud
    expect(() => serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '32000' })).toThrow(/装不下/)
    // 调小两笔 ⇒ 装得下，且预算里**真的带着调整后的值**（不是只有 core 认、壳不认）
    const b = serveCompactBudget({
      ...CRED,
      DALUO_LLM_CONTEXT_WINDOW_TOKENS: '32000',
      DALUO_SESSION_RESERVE_OUTPUT_TOKENS: '4000',
      DALUO_SESSION_COMPACT_BUFFER_TOKENS: '2000',
    })
    expect(b.reserveOutputTokens).toBe(4_000)
    expect(b.bufferTokens).toBe(2_000)
    // 手算的独立期望：32000 − 4000 − 2000
    expect(contextThresholdTokens(b)).toBe(26_000)
  })

  it('★ serve 入口也认 DALUO_SESSION_LLM_SUMMARY（返回类型与真返回一致，不留「读不到」的字段）', () => {
    expect(serveCompactBudget({ ...CRED, DALUO_SESSION_LLM_SUMMARY: '1' }).enableLlmSummary).toBe(true)
    expect(serveCompactBudget({ ...CRED, DALUO_SESSION_LLM_SUMMARY: '0' }).enableLlmSummary).toBe(false)
  })

  it('★ DALUO_SESSION_KEEP_MESSAGES 覆盖保留条数（与 run/chat/mcp 同一条 env 约定）', () => {
    expect(serveCompactBudget({ ...CRED, DALUO_LLM_CONTEXT_WINDOW_TOKENS: '1000000', DALUO_SESSION_KEEP_MESSAGES: '12' }))
      .toEqual({
        contextWindowTokens: 1_000_000, reserveOutputTokens: 20_000, bufferTokens: 13_000,
        keepMessages: 12, keepTokens: 20_000, enableLlmSummary: true,
      })
  })
})

/**
 * 计划模式档的接线（2026-09-18 补）：`DALUO_PLAN_MODE` 必须真的到达会话。
 *
 * **为什么单列一条**：此前 serve 只传了 `profile`、没传 `planMode` ⇒ server 落回 `?? 'auto'`，
 * 「五入口同源接线」在 serve 这一口等于没有（env 不认、网页里也没开关 ⇒ 用户选不到这个档）。
 * 判据**不走字符串匹配、也不只测一个纯函数**：真起服务 → 真 POST /chat → 读**会话日志**里有没有
 * `plan/mode {active:true}`。字符串匹配看不见「值传下去但没生效」这类断线（判据全绿、行为是死的）。
 */
describe('DALUO_PLAN_MODE 接线：真跑一轮，日志里必须有 plan/mode{active:true}', () => {
  it('★ always ⇒ 会话日志落 plan/mode 活跃；不设 ⇒ 不落（缺省 auto 不动既有行为）', async () => {
    const cwd = await tempDir()
    // logFile 只能是**会话目录里的文件名**（服务端三道门：basename / 目录内 / 真 .jsonl），
    // 传绝对路径会 400 —— 所以读的时候自己拼 `<cwd>/.daluo/sessions/<名字>`。
    const run = async (env: Record<string, string | undefined>, name: string): Promise<string[]> => {
      const { server, url, token } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', env })
      try {
        const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual' })
        const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
        const res = await fetch(`${url}/chat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
          body: JSON.stringify({ prompt: '只回一个字：好', logFile: name }),
        })
        expect(res.status, `POST /chat 应 2xx（得到 ${res.status}）`).toBeLessThan(300)
        await res.text() // 等这条流结束 = 一轮跑完（append 带 fsync，读得到）
        return (await readFile(join(cwd, '.daluo', 'sessions', name), 'utf8')).split('\n').filter((l) => l.trim() !== '')
      } finally {
        await stopServeServer(server)
      }
    }

    const withPlan = await run({ DALUO_PLAN_MODE: 'always' }, 'plan-on.jsonl')
    const types = withPlan.map((l) => JSON.parse(l).type as string)
    expect(types, '自检：真跑出了事件（否则下面的断言是空集上恒真）').toContain('message/user')
    expect(types, 'always ⇒ 进计划模式（plan/mode 落进日志，跨轮/重放一致）').toContain('plan/mode')
    expect(JSON.parse(withPlan[types.indexOf('plan/mode')]!).active, '而且是**活跃**那条').toBe(true)

    // 阳性对照：不设这个 env 时不落 plan/mode（否则上面那条可能只是「每轮都落」的恒真）
    const without = await run({}, 'plan-off.jsonl')
    expect(without.map((l) => JSON.parse(l).type as string), '缺省 auto + 这条琐碎 prompt ⇒ 不进计划模式').not.toContain('plan/mode')
  }, 60_000)

  it('★ 非法值 fail loud（静默兜底会让「我明明设了 off」变成查不出的悬案）', async () => {
    const cwd = await tempDir()
    await expect(startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1', env: { DALUO_PLAN_MODE: 'yes' } }))
      .rejects.toThrow(/DALUO_PLAN_MODE/)
  })
})

/**
 * 技能根（`R15`）：`DALUO_SKILL_ROOTS` 在 run/chat/tui/policy-check 早就认了，但 `daluo serve`
 * **一个技能都没有** —— 改前 `serve.ts` 全文连 `skill` 这个词都不出现，于是
 * `DALUO_SKILL_ROOTS=/abs/backend/skills daluo serve` 对 HTTP 会话完全无效：同一个环境变量
 * 命令行里生效、服务里静默失效（与上面 `DALUO_PLAN_MODE` 那次是**同一个形状**——装配点少传一个字段）。
 *
 * 判据看**模型请求体里的工具名**，不看「参数传没传」：技能工具只在**有候选**时装配
 * （`runner.ts`：`skillCandidates.length > 0`），所以这一条同时钉住「根到了 provider」与「目录真被扫到」。
 * 字符串匹配看不见「值传下去但没生效」这类断线（判据全绿、行为是死的）。
 */
describe('DALUO_SKILL_ROOTS 接线：serve 的技能根要真的到模型面前（R15）', () => {
  it('★ 传了根 ⇒ 请求体里出现 skill 工具；不传 ⇒ 没有（阳性 + 阴性对照）', async () => {
    const cwd = await tempDir()
    const 技能根 = await tempDir()
    await mkdir(join(技能根, 'demo'), { recursive: true })
    // 形态是 `<root>/<name>/SKILL.md`（`fs-provider.ts`）；frontmatter 缺 name/description 会被跳过，
    // 那样这条判据就退化成「没有技能 ⇒ 没有工具」的恒真——自检靠下面 seen 的阳性断言兜。
    await writeFile(
      join(技能根, 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: 演示技能（serve 技能根接线判据）\n---\n\n按 demo 的步骤做。\n',
      'utf8',
    )

    const 有根 = await 跑一轮真会话(cwd, { skillRoots: [{ dir: 技能根, source: 'env' }] }, 'skill-on.jsonl')
    expect(有根.length, '自检：至少要真发出一次模型请求（否则下面的断言是空集上恒真）').toBeGreaterThan(0)
    expect(
      有根.some((names) => names.includes(SKILL_TOOL_NAME)),
      `给了技能根、根里有 demo/SKILL.md ⇒ 请求体工具面应当含 \`${SKILL_TOOL_NAME}\`（实际：${JSON.stringify(有根)}）`,
    ).toBe(true)

    // 阴性对照：不给根 ⇒ 不该有。少了这条，「每轮都装着 skill 工具」会让上面那条恒真。
    const 无根 = await 跑一轮真会话(cwd, {}, 'skill-off.jsonl')
    expect(无根.length).toBeGreaterThan(0)
    expect(
      无根.some((names) => names.includes(SKILL_TOOL_NAME)),
      `不给技能根 ⇒ 不该装 \`${SKILL_TOOL_NAME}\`（缺省 = 一个技能都没有，server 不会去扫用户 home）`,
    ).toBe(false)
  }, 60_000)

  it('★ env → 传参那两跳都在（装配点走共享选项 + 字段行为判，不许同文件别处背书）', () => {
    // 上面那条覆盖的是「`startServeServer` 收到 `skillRoots` 之后真往下传」；
    // **env → `startServeServer`** 这一跳测试直连不到（`runServeCommand` 起完服务就等信号）。
    //
    // 2026-11-27 `serveServerOptions` 重构后的判法（比原来的「块里出现 skillRoots 字样」更强）：
    // 原判法只能证明**某个 20 行窗口里出现过这个词**，证明不了「值真进了 options」
    // （传一个 `skillRoots: undefined` 也能过），而且重构一搬位置就假红。
    // 现在拆成两条：①结构——`createDaluoServer` 只允许一处调用且实参来自共享选项函数；
    // ②行为——把 `skillRoots` 注入 `serveServerOptions`，断言它真的出现在返回的 options 里。
    const 源 = readFileSync(resolve(import.meta.dirname, '../src/serve.ts'), 'utf8').split('\n')
    const 窗口们 = (名: string, 行数: number): string[] =>
      源.flatMap((line, i) =>
        line.includes(`${名}(`) && !line.includes('function ')
          ? [源.slice(i, i + 行数).join('\n')]
          : [])

    // 扫面塌陷 = 闸失效（空集上的「零违规」是真命题，不是通过）
    const 装配点 = 窗口们('createDaluoServer', 3)
    expect(装配点.length, 'serve.ts 里应当只有一个 createDaluoServer 装配点').toBeGreaterThan(0)
    for (const 块 of 装配点) expect(块).toContain('serveServerOptions(input)')

    const 注入: SkillRoot[] = [{ dir: '/tmp/skills', source: 'env' }]
    const options = serveServerOptions({
      llm: mockLlm(),
      cwd: '/tmp',
      port: 0,
      host: '127.0.0.1',
      localOpen: true,
      skillRoots: 注入,
    })
    expect(options.skillRoots, '装配时把 skillRoots 丢了 ⇒ 技能根到不了模型').toEqual(注入)

    const 起服务点 = 窗口们('startServeServer', 20)
    expect(起服务点.length, 'runServeCommand 里应当真调 startServeServer').toBeGreaterThan(0)
    for (const 块 of 起服务点) expect(块).toContain('skillRoots')

    // 读 `merged` 而不是 `process.env`：托管平台没有 env 传参入口，`.env` 是唯一能声明的落点。
    expect(
      源.filter((line) => line.includes('skillRootsFromEnv(merged)')).length,
      'runServeCommand 必须从合并后的 env 解析技能根（`skillRootsFromEnv(merged)`）',
    ).toBeGreaterThan(0)
  })
})

/** 最小 MCP stdio server（与 `mcp-assembly.test.ts` 同款夹具）：`tools/list` 一个 `echo`。 */
const DEMO_MCP = String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const id = msg.id;
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  switch (msg.method) {
    case 'initialize': reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'demo', version: '1' } }); break;
    case 'tools/list': reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] }); break;
    case 'tools/call': reply({ content: [{ type: 'text', text: String((msg.params || {}).arguments ? msg.params.arguments.text : '') }] }); break;
    default: reply({ content: [{ type: 'text', text: 'unknown method' }], isError: true });
  }
});`

/**
 * **配置面 env**（2026-11-12）：`@daluo/server` 此前把 `DALUO_MCP_SERVERS` / `DALUO_PLUGINS_FILE` /
 * `DALUO_LSP_SERVERS` / `DALUO_SEARCH_INDEX`（工具与插件装配）和 `DALUO_GOAL` / `DALUO_INVARIANTS` /
 * `DALUO_AUTO_RECALL`（每轮 RunInput）**硬读 `process.env`**。而 `daluo serve` 的取值链是
 * `.env < process.env < 用户配置 < 显式`——于是只写在 `.env`（托管平台唯一能声明的落点）或用户配置里的
 * 值在 HTTP 面**静默无效**：同一个变量 `run`/`chat`/`tui` 生效、`serve` 不生效。
 * 这是 `DALUO_PLAN_MODE` → `DALUO_SKILL_ROOTS` 之后同形状的**第三次**，而且前两次的补法（serve 多传一个
 * 字段）修不了它——读点在整个 server 包里。
 *
 * 判据两层：①行为面（工具名 / 坏值报错）证明「宿主那份 env 真的到了读点」；
 * ②点位守卫钉住 server 包里**没有第二处**直读 `process.env`（防第四次）。
 */
describe('配置面 env 走宿主那份：serve 交的 merged 要真的到读点', () => {
  it('★ DALUO_MCP_SERVERS 从 opts.env 生效 ⇒ 请求体工具面出现 mcp__demo__echo（阳性 + 阴性对照）', async () => {
    // **判据的陷阱就在这里**：进程 env 里也有一份的话，这条会恒真（正是被修的那个 bug 的形状）。
    const 原 = process.env.DALUO_MCP_SERVERS
    delete process.env.DALUO_MCP_SERVERS
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const cwd = await tempDir()
      const 夹具 = join(await tempDir(), 'demo-mcp.cjs')
      await writeFile(夹具, DEMO_MCP, 'utf8')
      const 配置 = JSON.stringify([{ name: 'demo', command: process.execPath, args: [夹具] }])

      const 有 = await 跑一轮真会话(cwd, { env: { DALUO_MCP_SERVERS: 配置 } }, 'mcp-on.jsonl')
      expect(有.length, '自检：至少要真发出一次模型请求').toBeGreaterThan(0)
      expect(
        有.some((names) => names.some((n) => n.startsWith('mcp__demo__'))),
        `宿主 env 里的 DALUO_MCP_SERVERS ⇒ 工具面应有 mcp__demo__*（实际：${JSON.stringify(有)}）`,
      ).toBe(true)

      // 阴性对照：同一份 cwd、不配 MCP ⇒ 一个 mcp__ 工具都没有（否则上面那条可能只是「进程 env 里本来就有」）
      const 无 = await 跑一轮真会话(cwd, {}, 'mcp-off.jsonl')
      expect(无.some((names) => names.some((n) => n.startsWith('mcp__'))), '不配就在，说明读的不是宿主那份').toBe(false)
    } finally {
      warn.mockRestore()
      if (原 === undefined) delete process.env.DALUO_MCP_SERVERS
      else process.env.DALUO_MCP_SERVERS = 原
    }
  }, 60_000)

  it('★ DALUO_AUTO_RECALL 坏值经 opts.env 也 fail loud（chat-routes 那一跳；静默失效会毁掉对照组）', async () => {
    const 原 = process.env.DALUO_AUTO_RECALL
    delete process.env.DALUO_AUTO_RECALL
    try {
      const cwd = await tempDir()
      const { server, url, token } = await startServeServer({
        llm: mockLlm(), cwd, port: 0, host: '127.0.0.1',
        env: { DALUO_AUTO_RECALL: 'abc' }, // 只写在宿主那份里——改前读 process.env ⇒ 这里静默当「开」
      })
      try {
        const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual' })
        const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
        const res = await fetch(`${url}/chat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
          body: JSON.stringify({ prompt: '只回一个字：好', logFile: 'recall-bad.jsonl' }),
        })
        const body = await res.text()
        expect(res.status, '坏值必须报错，不能静默当「开」').toBeGreaterThanOrEqual(400)
        expect(body, '报错要指名那个旋钮（否则用户查不出是哪条配置坏了）').toContain('DALUO_AUTO_RECALL')
      } finally {
        await stopServeServer(server)
      }
    } finally {
      if (原 === undefined) delete process.env.DALUO_AUTO_RECALL
      else process.env.DALUO_AUTO_RECALL = 原
    }
  }, 60_000)

  it('★ 整个 server 包的配置面 env 只许从 opts.env 来（第五处就是这么漏的：扫面只覆盖了两个文件）', () => {
    // 上一版只扫 `tool-assembly.ts` / `chat-routes.ts`——`provider-routes.ts` 的 `envOverride`
    // 正好在扫面外，于是它继续读 `process.env` 并让**页面说谎**（第五处：serve 下凭证来自 `.env`，
    // 页面报「环境变量覆盖：无」，用户据此改 UI，下一轮读的还是 `.env`）。
    // 所以扫面是**整个包**，规则是「零直读，除非登记在豁免表里（带理由）」。
    //
    // 豁免表（每条必须写清「为什么进程 env 就是正确答案」）：
    // - `userConfigDir(process.env)`：用户级配置目录由**进程**决定（XDG/HOME），不是产品旋钮，
    //   也不该被项目 `.env` 里的 `HOME` 改写；
    // - `scrubbedEnv(parent = process.env)`：子进程的脱敏父环境**本来就该**是进程那份
    //   （`.env` 里的变量根本不在进程 env 里，见 `spec/web-transport.md` §8 的部署约定）。
    const 豁免: readonly { 文件: string; 含: string; 理由: string }[] = [
      { 文件: 'server.ts', 含: 'userConfigDir(process.env)', 理由: '用户级配置目录由进程决定，不由项目 .env 改写' },
      { 文件: 'open-external.ts', 含: '= process.env)', 理由: '子进程脱敏的父环境就是进程那份' },
    ]
    const 命中 = new Map(豁免.map((e) => [`${e.文件} ${e.含}`, 0]))
    const 违规: string[] = []
    let 合规点 = 0
    for (const file of 所有源文件(resolve(import.meta.dirname, '../../server/src'))) {
      const rel = basename(file)
      readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        const t = line.trim()
        if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) return // 注释里的说明不算读点
        if (!line.includes('process.env')) return
        if (line.includes('opts.env ?? process.env')) {
          合规点++
          return
        }
        const e = 豁免.find((x) => x.文件 === rel && line.includes(x.含))
        if (e !== undefined) {
          const k = `${e.文件} ${e.含}`
          命中.set(k, 命中.get(k)! + 1)
          return
        }
        违规.push(`${rel}:${i + 1}: ${t}`)
      })
    }
    // 扫面塌陷 = 闸失效（一处合规点都没有时，上面的「零违规」是空集上的真命题）
    expect(合规点, '三处 `opts.env ?? process.env`（tool-assembly / chat-routes / server 的 providerRoutes）都该在').toBeGreaterThanOrEqual(3)
    // 僵尸豁免：登记了却一处都没命中 ⇒ 代码已变、这条理由没人用了（留着就是给下一次漏传开一扇门）
    expect(
      [...命中].filter(([, n]) => n === 0).map(([k]) => k),
      '豁免条目必须至少命中一次（否则删掉它）',
    ).toEqual([])
    expect(违规).toEqual([])
  })
})

/**
 * **运行预算真的从 env 走到了 HTTP 会话**（`spec/budget.md` 演进「墙钟」，issue #46）。
 *
 * 缺陷形态：载体只认 `opts.maxTurns` 一个数，而 `daluo serve` 从来没传过它 ⇒
 * `DALUO_SESSION_MAX_TURNS` 在这个入口**静默失效**（env 传进去了，没人读），墙钟更是连字段都没有。
 * 判据用「模型被请求了几次」当读数：上限 1 且模型一直要调工具 ⇒ 只能请求 1 次；
 * 若 env 没被读到（回落到缺省 200）⇒ 会一直循环到 mock 自己收手（这里给 3 轮）。
 */
describe('★ serve 的运行预算：env 旋钮要真的到 /chat 的 runner 手里（issue #46）', () => {
  async function 跑打转会话(env: Record<string, string | undefined>): Promise<number> {
    const cwd = await tempDir()
    // 只数**正文请求**（带工具定义的那些）：同一份 llm 也会被自动标题之类的旁路调用，
    // 混着数会让读数多 1，而多出来的那一次与预算毫无关系（本笔第一版就是这么假红的）。
    let 正文请求 = 0
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { tools?: unknown[] }
      const 是正文 = Array.isArray(body.tools) && body.tools.length > 0
      if (是正文) 正文请求 += 1
      const 还转 = 是正文 && 正文请求 <= 3
      return new Response(JSON.stringify({
        choices: [{
          index: 0,
          finish_reason: 还转 ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: `第 ${正文请求} 轮`,
            ...(还转 ? { tool_calls: [{ id: `c${正文请求}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] } : {}),
          },
        }],
      }), { status: 200 })
    })
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
    const { server, url, token } = await startServeServer({ llm, cwd, port: 0, host: '127.0.0.1', env })
    try {
      const auth = await fetch(`${url}/auth?token=${token}`, { redirect: 'manual' })
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const res = await fetch(`${url}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify({ prompt: '一直干', logFile: 'budget.jsonl' }),
      })
      expect(res.status, `POST /chat 应 2xx（得到 ${res.status}）`).toBeLessThan(300)
      await res.text()
    } finally {
      await stopServeServer(server)
    }
    return 正文请求
  }

  it('DALUO_SESSION_MAX_TURNS=1 ⇒ 只请求 1 次（此前 env 被忽略，会跑到 mock 自己收手）', async () => {
    expect(await 跑打转会话({ DALUO_SESSION_MAX_TURNS: '1' })).toBe(1)
  })

  it('★ 阴性对照：不设旋钮 ⇒ 缺省 200 轮够不着，跑满 mock 的 3 轮 + 收手那一次（证明上一行读的是旋钮）', async () => {
    expect(await 跑打转会话({})).toBe(4)
  })

  it('墙钟旋钮同样到达（`DALUO_SESSION_MAX_MINUTES` 设了就不该被当成未识别/未接线）', async () => {
    // 1 分钟在本次测试里跑不到 ⇒ 只证明「解析通过、装配不报错」，真正的到点即停由 core 的
    // `maxDurationMs` 判据（`budget.test.ts`，1ms 版）与 describeBudgetStop 覆盖。
    expect(await 跑打转会话({ DALUO_SESSION_MAX_MINUTES: '1' })).toBe(4)
  })
})

/**
 * issue #64：孤儿收尸只在 CLI 启动时跑（`cli-shared` 的 `收孤儿`），`daluo serve` 这种长驻进程**从不调用**
 * ⇒ 子进程记账（共享账本）只积不清，重启后若只起 serve 就永远没人收。
 */
describe('serve 启动时收一次孤儿（issue #64）', () => {
  it('★ 伪造「父进程已死」的账本：serve 启动后该条目被清，活着的不动', async () => {
    const { spawn } = await import('node:child_process')
    const { 记录子进程, 孤儿账本路径 } = await import('@daluo/core/internal')
    const cwd = await tempDir()

    const 死 = spawn(process.execPath, ['-e', '0'])
    const 死pid = 死.pid!
    await new Promise<void>((r) => 死.on('exit', () => r()))
    await 记录子进程(cwd, { pid: 死pid, command: 'node dead', cwd, startedAt: new Date().toISOString(), taskId: 'dead' })
    // 活条目：当前进程（ppid 不是 1）⇒ 收尸器必须保留
    await 记录子进程(cwd, { pid: process.pid, command: 'node live', cwd, startedAt: new Date().toISOString(), taskId: 'live' })

    const { server } = await startServeServer({ llm: mockLlm(), cwd, port: 0, host: '127.0.0.1' })
    try {
      let 文本 = ''
      for (let i = 0; i < 200; i += 1) {
        文本 = await readFile(孤儿账本路径(cwd), 'utf8').catch(() => '')
        /**
         * **空文件不算「已经清完」**（`U-31`）：原来的条件是「死 pid 不在」——而**空文件也不含它**，
         * 于是读到一次空档就 break，下面「活着的不许动」必然失败。
         * 现在要求「账本非空 **且** 死 pid 不在」才算清完（清账后账本里至少还剩那条活的）。
         */
        if (文本.trim() !== '' && !文本.includes(`"pid":${死pid}`)) break
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(文本, '父进程已死的条目该被清').not.toContain(`"pid":${死pid}`)
      expect(文本, '活着的不许动').toContain(`"pid":${process.pid}`)
    } finally {
      await stopServeServer(server)
    }
  })
})

/**
 * **启动行跟着用户敲的命令名**（`daluo web` 是主名，`serve` 是旧名；2026-11-26）。
 *
 * 判据只钉「自称」：敲 `web` 却打印「daluo serve 已启动」，是产品自己打自己的口径。
 */
describe('启动行的自称（web 主名 / serve 旧名）', () => {
  it('★ 敲 web ⇒ 说 web；敲 serve ⇒ 说 serve；不传 ⇒ 缺省 web', async () => {
    const { serveStartupLines } = await import('../src/serve.ts')
    const 基 = { url: 'http://127.0.0.1:3000', token: 't', localOpen: true } as const
    expect(serveStartupLines({ ...基, 命令名: 'web' })[0]).toBe('daluo web 已启动：http://127.0.0.1:3000')
    expect(serveStartupLines({ ...基, 命令名: 'serve' })[0]).toBe('daluo serve 已启动：http://127.0.0.1:3000')
    expect(serveStartupLines(基)[0], '缺省按主名').toBe('daluo web 已启动：http://127.0.0.1:3000')
  })
})

/**
 * **收尾兜底**（2026-11-26）：真机上有一次 `serve` 放了锁、关了端口，却**不退**（第二次 SIGTERM 才退），
 * 四次复现都没出（干净 / 带 POPO / 挂 SSE / 挂插件，全部 2s 内退出）⇒ 根因未知。
 *
 * 所以这里不做「修好那个 bug」（没有的东西修不了），而是把它变成**自解释且一定退得掉**：
 * 收尾之后若还有活动句柄，点名种类 + 挂一个 **unref** 定时器强制退出。
 * unref 是关键：它自己不让事件循环存活 ⇒ 事件循环已经空了就永远不触发（自然退出，零噪音）；
 * 只有别的句柄吊着时才醒来 —— 等价于「只在真卡住时兜底」。
 */
describe('收尾兜底（serve SIGTERM 后不退）', () => {
  it('★ 没有剩余句柄 ⇒ **什么都不做**（自然退出，不发表、不挂定时器）', async () => {
    const { 收尾兜底 } = await import('../src/serve.ts')
    const 报: string[] = []
    const 定时: number[] = []
    const 挂了 = 收尾兜底({
      剩余资源: [], 宽限ms: 2000,
      报: (l) => 报.push(l),
      退出: () => { throw new Error('不该强制退出') },
      定时: (_fn, ms) => { 定时.push(ms); return {} },
    })
    expect(挂了).toBe(false)
    expect(报, '零噪音').toHaveLength(0)
    expect(定时).toHaveLength(0)
  })

  it('★ 有剩余句柄 ⇒ 点名种类与条数 + 挂 unref 定时器；到点才真退', async () => {
    const { 收尾兜底 } = await import('../src/serve.ts')
    const 报: string[] = []
    let 挂的回调: (() => void) | undefined
    let 退出码: number | undefined
    let unref过 = false
    const 挂了 = 收尾兜底({
      剩余资源: ['Timeout', 'Timeout', 'TCPServerWrap'], 宽限ms: 2000,
      报: (l) => 报.push(l),
      退出: (code) => { 退出码 = code },
      定时: (fn, ms) => {
        expect(ms).toBe(2000)
        挂的回调 = fn
        return { unref: () => { unref过 = true } }
      },
    })
    expect(挂了).toBe(true)
    expect(报, '★ 正常收尾不刷屏（诊断只在真卡住时打——第一版打在收尾后，每次 Ctrl+C 都刷一行）').toHaveLength(0)
    expect(unref过, '★ 必须 unref（否则兜底自己也成了吊住进程的句柄）').toBe(true)
    expect(退出码, '还没到点不许退').toBeUndefined()
    挂的回调?.()
    expect(退出码, '到点强制退出 0').toBe(0)
    expect(报.join('\n'), '卡住时要点名是什么吊着（下次复现能直接照着查）').toContain('Timeout×2 · TCPServerWrap')
    expect(报.join('\n')).toContain('剩余 3 个句柄')
  })

  it('★ 真实现在无剩余句柄时不会误报（缺省参数走 process.getActiveResourcesInfo 的类型是字符串数组）', async () => {
    const { 收尾兜底 } = await import('../src/serve.ts')
    // 缺省 `定时` 用的 `setTimeout` 在这里**不会**被调用（没有剩余句柄），故不会挂真定时器
    expect(typeof 收尾兜底).toBe('function')
    expect(Array.isArray(process.getActiveResourcesInfo())).toBe(true)
  })
})

/**
 * **接线判据**（源码级）：`收尾兜底` 这个函数测得再细，也可能根本没被调——上面那条「去掉调用」的
 * 变异就是绿的（第一版漏了）。本仓对「库里有没有」与「产品走不走」分开钉（见 `entry-wiring.test.ts`）。
 */
describe('收尾兜底的接线', () => {
  it('★ `runServeCommand` 在 stopServeServer 之后真的调了它，且喂的是真实句柄表', async () => {
    const { readFile } = await import('node:fs/promises')
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    const 收尾 = src.indexOf('await new Promise<void>((resolve) => {')
    expect(收尾, '找不到信号等待那段').toBeGreaterThan(-1)
    const 调用 = src.indexOf('收尾兜底({', 收尾)
    expect(调用, '★ 收尾之后必须调 收尾兜底（否则「SIGTERM 后不退」还是会发生）').toBeGreaterThan(收尾)
    expect(src.slice(调用, 调用 + 400), '★ 喂真实句柄表，不是空数组').toContain('process.getActiveResourcesInfo()')
    expect(src.slice(调用, 调用 + 400), '退出走 process.exit').toContain('process.exit(code)')
  })
})

/**
 * **对外模式的部署契约（一）**（`spec/web-transport-public-deploy.md`，2026-12-02，下游审查清单 #4）的命令层：启动行列全。
 * 围栏与解析那一半在 `packages/server/test/public-deploy.test.ts`。
 */
describe('对外模式的部署契约（一）的命令层', () => {
  it('[AC-6] ★ 启动行：多个公开源多一行列全（链接仍用主源）；只声明一个时与改动前逐字相同', () => {
    const A = 'https://a.example.com'
    const B = 'https://b.example.com'
    const 多 = serveStartupLines({ url: A, token: 'TOK', external: true, publicOrigins: [A, B] })
    expect(多[0]).toBe(`daluo web 已启动：${A}`)
    expect(多).toContain(`对外公开源（全部）：${A}、${B}（启动行链接用主源）`)
    expect(多[1], '不动前面几行的位置').toContain(`${A}/auth?token=TOK`)
    expect(serveStartupLines({ url: A, token: 'TOK', external: true }).some((l) => l.includes('对外公开源'))).toBe(false)
    expect(serveStartupLines({ url: A, token: 'TOK', external: true, publicOrigins: [A] }).some((l) => l.includes('对外公开源'))).toBe(false)
    // 本机形态没有公开源，传了也不刷
    expect(serveStartupLines({ url: 'http://127.0.0.1:3000', token: 'TOK', localOpen: true, publicOrigins: [A, B] }).some((l) => l.includes('对外公开源'))).toBe(false)
  })

  it('[AC-6] ★ 接线（源码级）：runServeCommand 把全部公开源交给 serveStartupLines（纯函数会印、命令不传 = 假绿）', async () => {
    const src = await readFile(new URL('../src/serve.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/serveStartupLines\(\{[\s\S]*?publicOrigins: trust\.origins/)
  })
})
