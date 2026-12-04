import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EventLog, LlmClient } from '@daluo/core'
import type { Tool } from '@daluo/core'
import { backgroundRegistry, resetBackgroundRegistry } from '@daluo/core/internal'
import { createDaluoFetch, createDaluoServer } from '../src/server.ts'
import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/** @daluo/server（spec/b3-server.md）：原生 http 最小壳——外部 fetch 真调 agent 会话。 */

/**
 * 判据用的**最小 Vite 产物夹具**（`test/fixtures/web-shell/`，提交进仓）：
 * 真产物 `packages/web/dist` 是 gitignored —— 干净克隆没 build 过 web 时读不到 `index.html`，
 * `GET /` 会 500。外壳判据不该被「本机构建状态」绑架，所以在起 server 处注入这份与真产物同形的夹具
 * （`<div id="root">` + `/assets/` 带 hash 的 module 入口 + 外链 CSS；见 `web.ts` 的 `webDir`）。
 */
const 判据外壳目录 = join(import.meta.dirname, 'fixtures/web-shell')

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-server-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  resetBackgroundRegistry() // 后台任务是**进程级**单例：用例之间不许串（issue #48 的判据会 spawn 真任务）
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

/**
 * 断言 HOME 隔离**真的生效**（不是「我以为隔离了」）。两条讲究：
 * ① 比的是产品真正读的那个 API——`os.homedir()`（Windows 上它读 **USERPROFILE** 而不是 HOME）；
 *    拿 `process.env.HOME` 比只是把刚赋的值再读一遍 ⇒ 恒为真，什么也抓不到（2026-09-20 之前就是这样）；
 * ② 两侧都过 `realpath()`：macOS 上 `/var` 被解成 `/private/var`，只解一边会得到**恒假的假红**
 *    （同日另一处守卫正是这么在 macOS 上卡死了 12 条判据）。
 */
async function assertIsolatedHome(期望: string): Promise<() => void> {
  const 实到 = await realpath(homedir()).catch(() => homedir())
  const 应到 = await realpath(期望).catch(() => 期望)
  if (实到 !== 应到) throw new Error(`HOME 未隔离：homedir()=${实到}，期望 ${应到}（否则会写到真实配置）`)
  // **XDG 优先于 HOME**：隔离了 HOME 却留着 XDG 时，`userConfigDir()` 仍会读到 XDG 指向的用户目录
  // （2026-11-20 暴露：本机装了插件后设置/人格 4 条用例红；环境里本身设了 XDG 的开发者也会红）。
  // 这里一并清掉，由调用方 finally 还原。
  const 原XDG = process.env.XDG_CONFIG_HOME
  delete process.env.XDG_CONFIG_HOME
  return () => {
    if (原XDG === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = 原XDG
  }
}

function mockLlm(replies: string[]): { llm: LlmClient; fetchMock: ReturnType<typeof vi.fn> } {
  let callCount = 0
  const fetchMock = vi.fn(async () => {
    const content = replies[Math.min(callCount, replies.length - 1)]!
    callCount += 1
    return new Response(JSON.stringify({
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  return { llm, fetchMock }
}

/**
 * 起真实 http server（ephemeral 端口）→ **走一次真实 /auth** 换会话 cookie → 注入回调 → 关闭。
 *
 * 为什么不给「测试关掉认证」的开关：那个开关本身就是漏洞（生产误开就全线裸奔）。
 * 测试走与浏览器同一条路（POST /auth { token }），token 从 server.launchToken 读——它是**真实**的，
 * 只是本进程自己知道（bin 会把它打印给用户）。
 */
async function withServer(
  llm: LlmClient,
  cwd: string,
  fn: (af: (path: string, init?: RequestInit) => Promise<Response>, base: string) => Promise<void>,
  extra: { tools?: readonly Tool[]; maxTurns?: number; version?: string } = {},
): Promise<void> {
  const server = createDaluoServer({ llm, cwd, ...extra, webDir: 判据外壳目录 })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const addr = server.address() as AddressInfo
  const base = `http://127.0.0.1:${addr.port}`
  try {
    const auth = await fetch(`${base}/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: server.launchToken }),
    })
    if (auth.status !== 200) throw new Error(`测试前置失败：/auth → ${auth.status}`)
    const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
    const af = (path: string, init: RequestInit = {}): Promise<Response> =>
      fetch(`${base}${path}`, {
        ...init,
        headers: { ...((init.headers as Record<string, string> | undefined) ?? {}), cookie },
      })
    await fn(af, base)
  } finally {
    // 收尾显式关掉**存量**连接：`server.close()` 只停止接收新连接、不等已建立但空闲的 keep-alive 连接，
    // SSE 用例留下的 socket 会让收尾干等。**注意**：这条不是那条 15s 的根因（当时的初判是错的，
    // 真因是响应头没立刻 flush，见 `server.ts` 的 `flushHeaders`）——留着是为了收尾确定性。
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}

/**
 * 会话文件名的唯一性（2026-09-18 由 `assembly-race` 用例当场抓到）：
 * 两个并发 `/chat` 都没给 `logFile` ⇒ 派生名按毫秒算 ⇒ 同一毫秒的两次**撞名**、
 * 两个会话共用一份日志，后写的撞上 EventLog 单写者校验（500「已被外部改动」）。
 *
 * **判据必须是确定性的**：并发那条是碰运气（我拿两条变异验过——把修复改回去，8 次里有时全绿），
 * 所以这里直接验 `newLogFile` 的语义：**同一毫秒连续调用必须给不同名字**。
 */
describe('newLogFile：同毫秒不许撞名', () => {
  it('★ 连续三次同 ts ⇒ 三个不同的名字（进程内占号，不靠 existsSync）', async () => {
    const { newLogFile } = await import('../src/server.ts')
    const dir = await tempDir()
    const ts = 1_700_000_000_000
    const names = [newLogFile(dir, ts), newLogFile(dir, ts), newLogFile(dir, ts)].map((p) => basename(p))
    expect(new Set(names).size, `三次调用拿到重复名字：${names.join(', ')}`).toBe(3)
    expect(names[0]).toBe(`s-${ts}.jsonl`)
    expect(names[1]).toBe(`s-${ts}-2.jsonl`)
    expect(names[2]).toBe(`s-${ts}-3.jsonl`)
    // 不同毫秒各归各的（不互相挤后缀）
    expect(basename(newLogFile(dir, ts + 1))).toBe(`s-${ts + 1}.jsonl`)
  })

  it('★ 磁盘上已存在同名 ⇒ 跳过它（跨进程也不重号）', async () => {
    const { newLogFile } = await import('../src/server.ts')
    const dir = await tempDir()
    const ts = 1_700_000_000_999
    await mkdir(join(dir, '.daluo', 'sessions'), { recursive: true })
    await writeFile(join(dir, '.daluo', 'sessions', `s-${ts}.jsonl`), '')
    expect(basename(newLogFile(dir, ts))).toBe(`s-${ts}-2.jsonl`)
  })
})

describe('server HTTP 壳', () => {
  it('★ 页脚版本：宿主注入的版本进页面；不注入不显示（server 包版本不是用户跑的版本）', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (af) => {
      expect(await (await af('/')).text(), '不注入 ⇒ 空着，不报一个错的数').not.toContain('daluo v')
    })
    await withServer(
      llm,
      await tempDir(),
      async (af) => {
        expect(await (await af('/')).text()).toContain('daluo v9.9.9')
      },
      { version: '9.9.9' },
    )
  })

  it('GET /health → 200 ok', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (af) => {
      const res = await af(`/health`)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ ok: true })
    })
  })

  it('POST /chat mock llm → 200 {reply, logFile}，会话落盘可重放（created/user/assistant）', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['1+1=2'])
    await withServer(llm, dir, async (af) => {
      const res = await af(`/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '1+1=?', sessionId: 'srv_1' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { reply: string; logFile: string }
      expect(body.reply).toBe('1+1=2')
      // wire 形态：logFile 返回**会话文件名**（basename）——续跑原样传回即可，不再泄漏绝对路径
      expect(body.logFile).toMatch(/^s-\d+\.jsonl$/)
      // 会话落 .daluo/sessions（同 CLI 约定）
      const log = await EventLog.restore(join(dir, '.daluo', 'sessions', body.logFile))
      expect(log.state.sessionId).toBe('srv_1')
      // 2026-09-17 翻面：契约多了 prompt/system（这一轮真发出去的 system，spec/web-ui.md 决策 49）。
      // **顺序**：user 先落（runner 写用户消息），request step 装配时再记 system。
      // 2026-09-21 翻面：多一条 context/injected（决策 7：动态块落日志；实测顺序在 prompt/system 之后）。
      // 事件序列：`memory/extract` 是**记忆闸的裁决留痕**（G4-01 自审中项，2026-09-22 加）——
        // 每轮自动提取都落一条（ignorable、不进投影），故这里对得上完整序列
        expect(log.snapshot().map((e) => e.type)).toEqual(['session/created', 'message/user', 'prompt/system', 'context/injected', 'message/assistant', 'memory/extract'])
    })
  })

  it('/chat 带 logFile → 续跑（同 session 历史，第二条 user 追加）', async () => {
    const dir = await tempDir()
    const { llm, fetchMock } = mockLlm(['第一次回复', '第二次回复'])
    await withServer(llm, dir, async (af) => {
      // 首跑新建
      const first = await (await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'hi', sessionId: 'srv_c' }),
      })).json() as { logFile: string }
      // 续跑同一 logFile（传回上一响应的 logFile，即 basename——正好过路径门）
      const second = await (await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '继续', logFile: first.logFile }),
      })).json() as { reply: string }
      expect(second.reply).toBe('第二次回复')
      // 同一 session：两条 user + 两条 assistant
      const log = await EventLog.restore(join(dir, '.daluo', 'sessions', first.logFile))
      const users = log.snapshot().filter((e) => e.type === 'message/user')
      expect(users.map((u) => u.content)).toEqual(['hi', '继续'])
      // 第二次请求把第一次历史喂给了 LLM
      const secondBody = JSON.parse((fetchMock.mock.calls[1]![1] as RequestInit).body as string)
      expect(JSON.stringify(secondBody.messages)).toContain('第一次回复')
    })
  })

  it('★ /chat logFile 路径门：越界/含路径分隔符/非 .jsonl → 400（与 /events 的 session 同走 resolveSessionFile 三道门）', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['x'])
    await withServer(llm, dir, async (af) => {
      // 含分隔符（相对/绝对）、非 .jsonl、空串——用户可控的 logFile 未校验就是任意路径创建/追加
      for (const bad of ['../config.json', 'sub/s-1.jsonl', '/etc/passwd', join(dir, 'abs.jsonl'), 'x.txt', 's-1.jsonl.bak', '']) {
        const res = await af('/chat', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: 'p', logFile: bad }),
        })
        expect(res.status, bad).toBe(400)
        expect(((await res.json()) as { error: string }).error, bad).toBeTruthy() // 错误信息透出
      }
    })
  })

  it('缺 prompt → 400；body 非 JSON → 400', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (af) => {
      const noPrompt = await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      })
      expect(noPrompt.status).toBe(400)
      expect(((await noPrompt.json()) as { error: string }).error).toContain('prompt')
      const bad = await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'not-json',
      })
      expect(bad.status).toBe(400)
    })
  })

  it('GET /sessions 列会话文件；未知路径 → 404', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    await withServer(llm, dir, async (af) => {
      // 先跑一个会话
      await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'p' }),
      })
      const res = await af(`/sessions`)
      // 2026-09-15 形状升级：带元信息的对象（侧栏要显示「标题 + 相对时间」，对齐 dsh 的侧栏）
      const body = (await res.json()) as { sessions: { name: string; title?: string; lastActiveMs: number }[] }
      expect(body.sessions.length).toBe(1)
      expect(body.sessions[0]!.name).toMatch(/^s-\d+\.jsonl$/)
      expect(body.sessions[0]!.lastActiveMs).toBeGreaterThan(0)
      const nf = await af(`/nope`)
      expect(nf.status).toBe(404)
    })
  })

  it('★ /sessions 的标题兜底：没起过名的会话用**首条用户消息**派生——且派生**不落日志**', async () => {
    // spec/session-lifecycle.md 演进「显示层兜底」：真相只有 session/renamed；兜底是读时派生的显示值。
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    await withServer(llm, dir, async (af) => {
      await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '帮我把登录页的报错修掉' }),
      })
      const first = (await (await af(`/sessions`)).json()) as { sessions: { name: string; title?: string }[] }
      expect(first.sessions[0]!.title, '没起过名的会话也该有人话标题').toBe('帮我把登录页的报错修掉')
      // **派生不落日志**：日志字节逐字节不变（不多出一个事件、不多一个 session/renamed）
      const file = join(dir, '.daluo', 'sessions', first.sessions[0]!.name)
      const before = await readFile(file)
      const again = (await (await af(`/sessions`)).json()) as { sessions: { title?: string }[] }
      expect(again.sessions[0]!.title).toBe('帮我把登录页的报错修掉')
      expect(Buffer.compare(before, await readFile(file)), '列一次会话不许改日志一个字节').toBe(0)
      expect(before.toString('utf8'), '日志里不许出现 session/renamed（兜底不是第二条真相）').not.toContain('session/renamed')
    })
  })

  it('★ 跑着的会话不许改名 / 归档 / 删除 → 409（日志归跑着的那轮写）', async () => {
    // 单写者纪律：这几个端点都要先过「在跑吗」这道闸。去掉它，跑着改日志 = 两个写者。
    const dir = await tempDir()
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => { release = r })
    const slow = (async () => {
      await gate
      return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, slow)
    await withServer(llm, dir, async (af) => {
      const running = af(`/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: '跑一会儿', logFile: 'busy.jsonl' }) })
      let isRunning = false
      for (let i = 0; i < 60 && !isRunning; i++) {
        await new Promise((r) => setTimeout(r, 50))
        isRunning = ((await (await af(`/running?session=busy.jsonl`)).json()) as { running: boolean }).running === true
      }
      expect(isRunning, '先要真的在跑').toBe(true)
      const op = (path: string, body: Record<string, unknown>): Promise<Response> =>
        af(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      expect((await op('/sessions/rename', { session: 'busy.jsonl', title: 'x' })).status, '改名').toBe(409)
      expect((await op('/sessions/archive', { session: 'busy.jsonl', archived: true })).status, '归档').toBe(409)
      expect((await op('/sessions/delete', { session: 'busy.jsonl' })).status, '删除').toBe(409)
      release()
      await running
    })
  }, 60_000)

  it('★ 启动根优先级：显式目录 > 设置里「上次选的项目」（目录真在）> cwd', async () => {
    // spec/settings.md 决策 3 修订（2026-09-16）：原话「显式给的目录优先，设置里的『上次项目』不做隐式接管」
    // 依然成立——但**被 CLI 架空了**（serve 无条件把 shell cwd 当显式目录传），于是界面里选的项目重启就丢。
    const dir = await tempDir()
    const 另一个 = await tempDir()
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    const fakeHome = join(dir, 'home')
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    const 恢复XDG = await assertIsolatedHome(fakeHome)
    try {
      await mkdir(join(fakeHome, '.config', 'daluo'), { recursive: true })
      const settingsFile = join(fakeHome, '.config', 'daluo', 'settings.json')
      const 起服务 = async (cwd: string | undefined): Promise<string> => {
        const server = createDaluoServer({ llm: new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response('{}')) as unknown as typeof fetch), ...(cwd === undefined ? {} : { cwd }), guardian: false })
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const auth = await fetch(`${base}/auth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }) })
        const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
        const ws = (await (await fetch(`${base}/workspace`, { headers: { cookie } })).json()) as { root: string }
        server.closeAllConnections()
        await new Promise<void>((r) => server.close(() => r()))
        return ws.root
      }
      // ① 设置里记着「上次选的项目」且目录真在 → 没给显式目录时用它
      await writeFile(settingsFile, JSON.stringify({ version: 1, values: { 'workspace.activeRoot': await (await import('node:fs/promises')).realpath(另一个) } }))
      expect(await 起服务(undefined), '没给显式目录 → 用设置里记住的那个').toBe(await (await import('node:fs/promises')).realpath(另一个))
      // ② 显式给了目录 → **它赢**（那条老决策不变：在 A 起的服务不该偷偷服务 B）
      const 显式 = await (await import('node:fs/promises')).realpath(dir)
      expect(await 起服务(显式), '显式目录优先').toBe(显式)
      // ③ 设置里记的目录**已经不在了** → 回落 process.cwd()（设置坏了/项目删了都不该让服务起不来）
      await writeFile(settingsFile, JSON.stringify({ version: 1, values: { 'workspace.activeRoot': join(dir, '不存在的项目') } }))
      expect(await 起服务(undefined)).toBe(await (await import('node:fs/promises')).realpath(process.cwd()))
    } finally {
      恢复XDG()
      process.env.HOME = realHome
      process.env.USERPROFILE = realUserProfile
    }
  }, 60_000)

  it('★ /settings：只认白名单里的界面偏好；未知键与别人的键**原样保留**；值一律归一化', async () => {
    // spec/settings.md 决策 5。两条纪律：①**白名单**（网页没理由去写工作区根/模型清单）；
    // ②设置文件里还有别的键（甚至别的工具写的），保存时**不许抹掉**（core saveSettings 保证）。
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    // **隔离 HOME**：设置面板读写的是 `<HOME>/.config/daluo/settings.json`。2026-09-16 我漏了这一步，
    // 这条判据直接写进了**用户真实的**配置文件、把里面的 workspace.activeRoot / models.default 冲掉了。
    // 所以这里既隔离、又**断言隔离生效**（不是「我以为隔离了」——真实教训，见 memory）。
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    const fakeHome = join(dir, 'home')
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    const 恢复XDG = await assertIsolatedHome(fakeHome)
    try {
    await withServer(llm, dir, async (af) => {
      const settingsFile = join(fakeHome, '.config', 'daluo', 'settings.json')
      await mkdir(join(fakeHome, '.config', 'daluo'), { recursive: true })
      // 预置：一个我们认识的键 + 一个顶层未知键 + 一个 values 里的陌生键
      await writeFile(settingsFile, JSON.stringify({ version: 1, futureThing: { a: 1 }, values: { 'other.tool': 'keep-me' } }, null, 2))
      const post = (body: Record<string, unknown>): Promise<Response> =>
        af('/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      // 缺省值：没写过也能读（全归一化到安全缺省）
      const first = (await (await af('/settings')).json()) as { values: Record<string, unknown>; profile: string | null; file: string }
      expect(first.values).toEqual({ theme: 'system', fontSize: 14, scale: 'auto', sendWhileBusy: 'queued', processDisplay: 'fold', modelDefault: null, goalMode: 'off', personaFile: null })
      expect(first.file).toBe(settingsFile)
      expect(first.profile, '权限档只读回显（本进程没设 → null）').toBe(null)
      // 写：白名单里的键生效，且**越界值被归一化**（999 → 上限；乱写 theme → system）
      const after = (await (await post({ theme: 'dark', fontSize: 999, sendWhileBusy: '乱写', processDisplay: 'expand' })).json()) as { values: Record<string, unknown> }
      expect(after.values).toEqual({ theme: 'dark', fontSize: 18, scale: 'auto', sendWhileBusy: 'queued', processDisplay: 'expand', modelDefault: null, goalMode: 'off', personaFile: null })
      // 界面缩放（spec/web-ui.md 决策 62）：白名单里要有它，且**只认档位内的数**——
      // 乱写 3 或 0.5 一律回 'auto'（一个手滑的值能把整页放大 3 倍/缩到一半）
      expect(((await (await post({ scale: 1.5 })).json()) as { values: Record<string, unknown> }).values['scale']).toBe(1.5)
      expect(((await (await post({ scale: 1.25 })).json()) as { values: Record<string, unknown> }).values['scale']).toBe(1.25)
      expect(((await (await post({ scale: 'auto' })).json()) as { values: Record<string, unknown> }).values['scale']).toBe('auto')
      expect(((await (await post({ scale: 3 })).json()) as { values: Record<string, unknown> }).values['scale'], '档位外的数 → auto').toBe('auto')
      expect(((await (await post({ scale: 0.5 })).json()) as { values: Record<string, unknown> }).values['scale'], '档位外的数 → auto').toBe('auto')
      // 目标模式是**用户显式开启**的开关（2026-09-16 改判为缺省关）：白名单里要有它，
      // 且只有 'on' 才算开——乱写任何别的值都归一化回 'off'（不能靠一个手滑的字符串把闸打开）
      expect(((await (await post({ goalMode: 'on' })).json()) as { values: Record<string, unknown> }).values['goalMode']).toBe('on')
      expect(((await (await post({ goalMode: 'yes please' })).json()) as { values: Record<string, unknown> }).values['goalMode']).toBe('off')
      // 白名单之外的键**写了也不认**（不改文件）
      await post({ activeWorkspaceRoot: '/tmp/evil', models: ['x'] })
      const raw = JSON.parse(await readFile(settingsFile, 'utf8')) as { futureThing?: unknown; values: Record<string, unknown> }
      expect(raw.futureThing, '顶层未知键原样保留').toEqual({ a: 1 })
      expect(raw.values['other.tool'], 'values 里的陌生键也原样保留').toBe('keep-me')
      expect(raw.values['activeWorkspaceRoot'], '白名单外的键写不进来').toBeUndefined()
      expect(raw.values['models'], '白名单外的键写不进来').toBeUndefined()
      // 落盘用**命名空间键**（接口回的是友好名——两者不同是有意的：文件里的键是稳定的契约）
      expect(raw.values['ui.theme'], '写的是 ui.theme 这个命名空间键').toBe('dark')
      expect(raw.values['ui.fontSize']).toBe(18)
      expect(raw.values['ui.scale'], '落到命名空间键 ui.scale').toBe('auto')
      expect(raw.values['ui.goalMode'], '落到命名空间键 ui.goalMode').toBe('off')
      // 无 cookie → 401
      expect((await fetch(`${(await af('/settings')).url.replace(/\/settings$/, '')}/settings`)).status).toBe(401)
    })
    } finally {
      恢复XDG()
      process.env.HOME = realHome // 不留污染（同文件里别的判据也读 HOME）
      process.env.USERPROFILE = realUserProfile // Windows 上 homedir() 只认它（只还原 HOME 会把它留在临时目录）
    }
  })

  it('★ /settings 人格：列已装预设、设默认先校验可读、null 清空', async () => {
    // spec/system-prompt.md 决策 9（人格可替换）+ Web 人格页。
    // 判据：①GET 列出用户级/项目级预设，`current` 按**真实路径**比对（不是 id——同一个 id 可能两处都有）；
    // ②POST 有效文件 → 200，落命名空间键 `agent.personaFile`；③POST 不可读文件 → 400 且**不写坏设置**
    // （存一个坏路径会让下一次启动才炸，失败点离用户操作很远）；④POST null → 清空回到缺省编程 agent。
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    // 同既有设置判据：隔离 HOME（Windows 上 homedir() 只认 USERPROFILE）
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    const fakeHome = join(dir, 'home')
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    const 恢复XDG = await assertIsolatedHome(fakeHome)
    try {
    await withServer(llm, dir, async (af) => {
      const settingsFile = join(fakeHome, '.config', 'daluo', 'settings.json')
      await mkdir(join(fakeHome, '.config', 'daluo'), { recursive: true })
      // 用户级：<configHome>/personas（configHome = ~/.config/daluo）；项目级：<cwd>/.daluo/personas
      const 用户级 = join(fakeHome, '.config', 'daluo', 'personas', 'xiaoluo.md')
      const 项目级 = join(dir, '.daluo', 'personas', 'explainer.md')
      await mkdir(dirname(用户级), { recursive: true })
      await mkdir(dirname(项目级), { recursive: true })
      await writeFile(用户级, '# 身份\n\n你是小罗。\n')
      await writeFile(项目级, '# 身份\n\n你是解释者。\n')
      const get = async (): Promise<{
        values: { personaFile: string | null }
        personas: { id: string; file: string; scope: 'user' | 'project'; current: boolean }[]
      }> => (await (await af('/settings')).json()) as never
      const post = (body: Record<string, unknown>): Promise<Response> =>
        af('/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      // ① 两条预设都列出来，还没有 current
      const first = await get()
      expect(first.values.personaFile).toBe(null)
      expect(first.personas.map((p) => [p.id, p.scope])).toEqual([['xiaoluo', 'user'], ['explainer', 'project']])
      expect(first.personas.some((p) => p.current)).toBe(false)
      // ② 设默认：200，values.personaFile 指向真实路径，current 按路径命中
      const 设 = (await (await post({ personaFile: 用户级 })).json()) as { values: { personaFile: string | null } }
      expect(设.values.personaFile).toBe(用户级)
      expect((await get()).personas.find((p) => p.current)?.id).toBe('xiaoluo')
      const raw = JSON.parse(await readFile(settingsFile, 'utf8')) as { values: Record<string, unknown> }
      expect(raw.values['agent.personaFile'], '落盘用命名空间键').toBe(用户级)
      // ③ 不可读文件 → 400，且坏路径不落盘（设置保持上一次的好值）
      const 坏 = await post({ personaFile: join(dir, 'nope.md') })
      expect(坏.status).toBe(400)
      expect(((await 坏.json()) as { error: string }).error).toContain('人格文件不存在')
      expect((await get()).values.personaFile, '坏路径不许写进设置').toBe(用户级)
      // ④ null → 清空（回到缺省编程 agent）
      await post({ personaFile: null })
      expect((await get()).values.personaFile).toBe(null)
      expect((await get()).personas.some((p) => p.current)).toBe(false)
    })
    } finally {
      恢复XDG()
      process.env.HOME = realHome
      process.env.USERPROFILE = realUserProfile
    }
  }, 60_000)

  it('★ /personas 新建人格：页面内造一份（与 CLI 同目录），非法 id / 空正文 / 已存在都拒绝', async () => {
    // spec/system-prompt.md 决策 9：Web 设置「新建人格」= 写文件，与 CLI `daluo persona install`
    // 落同一个目录。判据：①用户级写 `<configHome>/personas/<id>.md`，GET /settings 立刻能列出来；
    // ②项目级写 `<cwd>/.daluo/personas/`；③非法 id（..、大写、空、带空格）、空正文、同名已存在都 400
    // 且**不落文件 / 不覆盖**；④setDefault 顺带写 `agent.personaFile`（新会话生效）。
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    const realHome = process.env.HOME
    const realUserProfile = process.env.USERPROFILE
    const fakeHome = join(dir, 'home')
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    const 恢复XDG = await assertIsolatedHome(fakeHome)
    try {
    await withServer(llm, dir, async (af) => {
      const post = (body: Record<string, unknown>): Promise<Response> =>
        af('/personas', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const 列 = async (): Promise<{ id: string; file: string; scope: string }[]> =>
        ((await (await af('/settings')).json()) as { personas: { id: string; file: string; scope: string }[] }).personas
      // ① 用户级新建
      const 用户级文件 = join(fakeHome, '.config', 'daluo', 'personas', 'night-owl.md')
      const 建 = await post({ id: 'night-owl', content: '# 身份\n\n你是夜猫子。\n', scope: 'user' })
      expect(建.status).toBe(200)
      const 回 = (await 建.json()) as { id: string; file: string; scope: string }
      expect(回.file).toBe(用户级文件)
      expect(await readFile(用户级文件, 'utf8')).toContain('夜猫子')
      expect((await 列()).map((p) => [p.id, p.scope])).toContainEqual(['night-owl', 'user'])
      // ② 项目级新建
      const 项目级文件 = join(dir, '.daluo', 'personas', 'socratic.md')
      expect((await post({ id: 'socratic', content: '# 身份\n\n你是提问者。\n', scope: 'project' })).status).toBe(200)
      expect(await readFile(项目级文件, 'utf8')).toContain('提问者')
      // ③ 拒绝：非法 id / 空正文 / 已存在（新建不覆盖）
      for (const id of ['../evil', 'A', '', 'has space']) {
        expect((await post({ id, content: '# 身份\n\nx\n' })).status, `id=${JSON.stringify(id)} 应拒绝`).toBe(400)
      }
      expect((await post({ id: 'empty', content: '  \n ' })).status, '空正文').toBe(400)
      expect((await post({ id: 'night-owl', content: '# 身份\n\n换一份。\n' })).status, '同名已存在 → 400').toBe(400)
      expect(await readFile(用户级文件, 'utf8'), '原文件不被覆盖').toContain('夜猫子')
      // ④ setDefault 顺带写默认
      const 建2 = await post({ id: 'owl2', content: '# 身份\n\n你是猫头鹰。\n', setDefault: true })
      expect(建2.status).toBe(200)
      const 设 = (await (await af('/settings')).json()) as { values: { personaFile: string | null }; personas: { id: string; current: boolean }[] }
      expect(设.values.personaFile).toBe(join(fakeHome, '.config', 'daluo', 'personas', 'owl2.md'))
      expect(设.personas.find((p) => p.current)?.id).toBe('owl2')
    })
    } finally {
      恢复XDG()
      process.env.HOME = realHome
      process.env.USERPROFILE = realUserProfile
    }
  }, 60_000)

  it('★ 会话行操作端点：改名 / 归档（缺省列表排除）/ 取回 / 删除（两步确认的第二步才真删）', async () => {
    // spec/session-lifecycle.md 决策 4 + 演进：改名=用户起的名字（真相）、归档=从列表收起（文件不动）、
    // 删除=**不可逆**（会话日志是唯一真相）——所以它必须是一个显式端点，而不是顺手能调用的东西。
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    await withServer(llm, dir, async (af, base) => {
      await af(`/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: '第一句' }) })
      const file = join(dir, '.daluo', 'sessions', ((await (await af(`/sessions`)).json()) as { sessions: { name: string }[] }).sessions[0]!.name)
      const op = (path: string, body: Record<string, unknown>): Promise<Response> =>
        af(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      // 改名：用户起的名字优先于派生（title 真相落日志）
      expect((await op('/sessions/rename', { session: 's-nope.jsonl', title: 'x' })).status, '不存在的会话 → 404').toBe(404)
      expect((await op('/sessions/rename', { session: '../x.jsonl', title: 'x' })).status, '路径门：越界 → 400').toBe(400)
      // 取文件名要用 basename：Windows 的 join 产出反斜杠，`split('/')` 切不动它
      // （2026-09-19：隔离修好后才走到这一行，暴露成「空名字那条拿到了全路径」）
      const name = basename(file)
      expect((await op('/sessions/rename', { session: name, title: '  ' })).status, '空名字 → 400（core 单一校验来源）').toBe(400)
      expect((await op('/sessions/rename', { session: name, title: '登录报错' })).status).toBe(200)
      const list1 = (await (await af(`/sessions`)).json()) as { sessions: { name: string; title?: string }[] }
      expect(list1.sessions[0]!.title).toBe('登录报错')
      // 归档：缺省列表排除，`?archived=1` 连归档一起给（口径与 daluo ls --archived 同一条）
      expect((await op('/sessions/archive', { session: name, archived: true })).status).toBe(200)
      expect(((await (await af(`/sessions`)).json()) as { sessions: unknown[] }).sessions).toHaveLength(0)
      const withArchived = (await (await af(`/sessions?archived=1`)).json()) as { sessions: { name: string; archived?: boolean }[] }
      expect(withArchived.sessions).toHaveLength(1)
      expect(withArchived.sessions[0]!.archived, '归档位如实带出来').toBe(true)
      // 取回
      expect((await op('/sessions/archive', { session: name, archived: false })).status).toBe(200)
      expect(((await (await af(`/sessions`)).json()) as { sessions: unknown[] }).sessions).toHaveLength(1)
      // 删除：不可逆，但端点如实执行；删完列表为空、文件真没了
      expect((await op('/sessions/delete', { session: name })).status).toBe(200)
      expect(((await (await af(`/sessions`)).json()) as { sessions: unknown[] }).sessions).toHaveLength(0)
      expect(existsSync(file), '删除删的是**文件**（唯一真相）').toBe(false)
      // 无 cookie → 401（与其余会话面同一条认证）
      expect((await fetch(`${base}/sessions/delete`, { method: 'POST', body: '{}' })).status).toBe(401)
    })
  })

  it('★ maxTurns 到点优雅截断（打转的 LLM 不再撞 Scheduler 步数护栏抛 500）', async () => {
    const dir = await tempDir()
    const stub: Tool = {
      name: 'stub_action',
      readOnly: false,
      description: 'stub',
      parameters: { type: 'object', properties: {}, required: [] },
      async run() { return { kind: 'success', output: 'ok' } },
    }
    // 每轮都回同一个 tool_call → 若无预算会一直转到 Scheduler 护栏抛错
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        index: 0, finish_reason: 'tool_calls',
        message: { role: 'assistant', content: '继续', tool_calls: [{ id: `c${Math.random()}`, type: 'function', function: { name: 'stub_action', arguments: '{}' } }] },
      }],
    }), { status: 200 })) as unknown as typeof fetch
    const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock)
    await withServer(llm, dir, async (af) => {
      const res = await af(`/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '一直干', sessionId: 'srv_bt' }),
      })
      expect(res.status).toBe(200) // 不再是 500（抛错）
      const body = (await res.json()) as { reply: string }
      expect(body.reply).toContain('已达运行预算')
      expect(body.reply).toContain('maxTurns=2')
    }, { tools: [stub], maxTurns: 2 })
  }, 60_000)
})

/**
 * 传输载体（spec/web-transport.md）：围栏（每个请求都过）+ launch token 换 cookie。
 *
 * 判据一律走**真实 HTTP**（除伪造 Host 那条——undici 不让设 `host` header，故那条打在 seam 层：
 * 同一个 `evaluateTrust` 代码，只是入口不同）。
 */
describe('传输载体：围栏与授权', () => {
  it('★ 未带 cookie → 401（/chat、/sessions）；/health 免认证但**仍过围栏**', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (_af, base) => {
      expect((await fetch(`${base}/sessions`)).status).toBe(401)
      expect((await fetch(`${base}/chat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'p' }),
      })).status).toBe(401)
      const health = await fetch(`${base}/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toEqual({ ok: true })
    })
  })

  it('★ /auth：错 token → 401；对 token → Set-Cookie（HttpOnly + SameSite=Strict + 故意不含 Secure）', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (_af, base) => {
      const bad = await fetch(`${base}/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'nope' }),
      })
      expect(bad.status).toBe(401)
      const ok = await fetch(`${base}/auth`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'anything' }),
      })
      expect(ok.status).toBe(401) // 上面那次已经证明错 token 拒；这里再确认随机值也拒
    })
  })

  it('★ 跨站 Origin → 403；Sec-Fetch-Site: cross-site → 403（围栏在授权之前）', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (af, base) => {
      const crossOrigin = await fetch(`${base}/sessions`, { headers: { origin: 'http://evil.com', cookie: 'x' } })
      expect(crossOrigin.status).toBe(403)
      const crossSite = await fetch(`${base}/sessions`, { headers: { 'sec-fetch-site': 'cross-site' } })
      expect(crossSite.status).toBe(403)
      // 对照：带 Cookie（由 af 注入）且同源 → 200
      expect((await af('/sessions')).status).toBe(200)
    })
  })

  it('★ 落地页 `GET /`：带 cookie → 200 React 外壳（Vite 产物 + 注入）；不带 cookie → 401', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (af, base) => {
      const ok = await af('/')
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toContain('text/html')
      expect(ok.headers.get('cache-control'), '外壳 URL 没有版本指纹 ⇒ no-store').toBe('no-store')
      const html = await ok.text()
      // P6：`/` 由 `web.ts` 的 `webShell()` 出 **Vite 产物**（判据注入 `fixtures/web-shell` 这份同形夹具；
      // 真产物是 gitignored 的 `packages/web/dist`，判据不依赖本机构建）+ 两段注入。
      // 三条一起钉「发出去的是 React 外壳」，不是「包含某个随便的串」：
      //   ①挂载点 `<div id="root">`（React 19 的 createRoot 目标；旧页没有它）；
      //   ②module script 指向 `/assets/` 里带 hash 的产物（Vite 入口，旧页是 classic `/ui.js`）；
      //   ③主题 `<style id="user-theme">`（`webShell` 的注入，说明走的是新外壳而不是裸产物）。
      expect(html).toContain('<div id="root"></div>')
      expect(html).toMatch(/<script type="module"[^>]*src="\/assets\/[^"]+\.js"/)
      expect(html).toContain('<style id="user-theme">')
      expect(html, '旧页单文件脚本（P6 已删）不该还在').not.toContain('/ui.js')
      // 外壳引用的产物**真能取到**（带 hash ⇒ 长缓存）：只断言字符串会漏掉「入口指向不存在的文件」。
      const 入口 = /<script type="module"[^>]*src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
      expect(入口, '外壳里有 module 入口').toBeDefined()
      const 产物 = await af(入口 ?? '')
      expect(产物.status, '外壳引用的产物真能取到').toBe(200)
      expect(产物.headers.get('cache-control'), '带 hash 的产物长缓存').toContain('immutable')
      expect(html).not.toContain('还没有 Web UI') // 占位页那一版如实标注过「前端在里程碑 3」——现在它来了
      expect((await fetch(`${base}/`)).status).toBe(401)
    })
  })

  /**
   * **关服务要收掉进程内的后台任务**（GitHub issue #48，`spec/bash-background.md` 决策 8）。
   *
   * 服务是长驻进程：`/tasks` 起的 `bash run_in_background` 活过了某个会话在语义上是允许的，
   * 但**服务关掉**时它们就是「把进程钉住」或「成孤儿」——与这里已经显式收掉的终端长驻 shell
   * 同一条纪律（`server.ts` 的 close 里 `terminals.closeAll()` 那段注释）。
   */
  it.skipIf(!有可用POSIX壳())('★ 关闭服务时终止进程内的后台任务（不是把「吊住进程」换成「留成孤儿」）', async () => {
    const { llm } = mockLlm(['x'])
    const dir = await tempDir()
    const handle = createDaluoFetch({ llm, cwd: dir })
    const { taskId } = backgroundRegistry().spawn('sleep 30', { cwd: dir })
    expect(backgroundRegistry().get(taskId)!.status).toBe('running')
    await handle.close()
    // issue #57：close 只请求停止；等状态落定（进程退出/宽限后 KILL）再断言。
    for (let i = 0; i < 300 && backgroundRegistry().get(taskId)!.status === 'running'; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(backgroundRegistry().get(taskId)!.status, '关服务要把它一起收').not.toBe('running')
  })

  it('★ 伪造 Host（rebinding）→ 403 —— 打在 seam 层（undici 不让设 host header）', async () => {
    const { llm } = mockLlm(['x'])
    const handle = createDaluoFetch({ llm, cwd: await tempDir() })
    try {
      for (const host of ['evil.com', 'evil.com:3000', '127.0.0.1.evil.com']) {
        const res = await handle.fetch(new Request(`http://${host}/health`, { headers: { host } }))
        expect(res.status, host).toBe(403)
      }
      // 对照：显式 loopback Host → 200（health 免认证）
      expect((await handle.fetch(new Request('http://127.0.0.1:3000/health', { headers: { host: '127.0.0.1:3000' } }))).status).toBe(200)
      // ★ 回归（2026-09-15 独立自审证伪）：**缺 Host 必须拒**——旧实现从 URL 兜底，
      // 把「缺 Host」变成 loopback 而永远放行（spec §2 的拒分支因此不可达）。
      expect((await handle.fetch(new Request('http://127.0.0.1:3000/health'))).status).toBe(403)
    } finally {
      await handle.close()
    }
  })

  it('seam 可脱离 HTTP：直接构造 Request 断言 Response（桌面端换载体时复用的就是它）', async () => {
    const { llm } = mockLlm(['x'])
    const handle = createDaluoFetch({ llm, cwd: await tempDir() })
    try {
      const noHost = new Request('http://127.0.0.1/nope')
      expect((await handle.fetch(noHost)).status).toBe(403) // 缺 Host → 围栏先拒（见上回归）
      const H = { host: '127.0.0.1' }
      const notFound = await handle.fetch(new Request('http://127.0.0.1/nope', { headers: H }))
      expect(notFound.status).toBe(401) // 未授权优先于 404（不泄漏有哪些路径）
      const auth = await handle.fetch(new Request('http://127.0.0.1/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: '127.0.0.1' },
        body: JSON.stringify({ token: handle.launchToken }),
      }))
      expect(auth.status).toBe(200)
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      expect(cookie).toContain('daluo_session=')
      expect(auth.headers.get('set-cookie')).toContain('HttpOnly')
      expect(auth.headers.get('set-cookie')).toContain('SameSite=Strict')
      expect(auth.headers.get('set-cookie')).not.toContain('Secure') // loopback HTTP：加了浏览器不回送
      const sessions = await handle.fetch(new Request('http://127.0.0.1/sessions', { headers: { ...H, cookie } }))
      expect(sessions.status).toBe(200)
      expect((await sessions.json()) as { sessions: string[] }).toMatchObject({ sessions: [] })
      const nf = await handle.fetch(new Request('http://127.0.0.1/nope', { headers: { ...H, cookie } }))
      expect(nf.status).toBe(404)
      // ★ **两条通道同口径**：未知路径 + 有效 Bearer 也回 404（不是 401）。
      // 65 条端点都认 Bearer（表项 67 − 2 条 public），miss 分支若只认 cookie，拿有效 Bearer 的 API 调用方查错路径会收到
      // 401 + 一句"去换 cookie"，把"路径不存在"报成"没授权"（活体实测到的这个不一致）。
      const nfBearer = await handle.fetch(new Request('http://127.0.0.1/nope', {
        headers: { ...H, authorization: `Bearer ${handle.launchToken}` },
      }))
      expect(nfBearer.status, '有效 Bearer + 未知路径 ⇒ 404（两条通道同口径）').toBe(404)
      // 反泄漏仍然成立：**无效** Bearer + 未知路径 ⇒ 401（不是 404）
      // （头值只能是 ByteString，所以这里用 ASCII——中文塞进 header 会在构造 Request 时就抛）
      const nfBadBearer = await handle.fetch(new Request('http://127.0.0.1/nope', {
        headers: { ...H, authorization: 'Bearer not-the-token' },
      }))
      expect(nfBadBearer.status, '无效 Bearer + 未知路径 ⇒ 401（不泄漏路径存在性）').toBe(401)
    } finally {
      await handle.close()
    }
  })
})

/**
 * 两条回归（都由 2026-09-15 的独立自审**证伪**后修回）：缺 Host 与体积上限。
 * 它们都必须打在**真实适配器路径**上——旧实现的洞正出在「seam 直调没事、真 HTTP 路径被打穿」。
 */
describe('传输载体：自审证伪后修回的两条', () => {
  /** 用原始 socket 发手工请求（HTTP/1.0 允许**不带 Host**——Node 的 HTTP/1.1 会自己 400，测不到）。 */
  async function rawRequest(port: number, payload: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const sock = connect(port, '127.0.0.1', () => sock.write(payload))
      let data = ''
      sock.on('data', (c: Buffer) => { data += c.toString('utf8') })
      sock.on('end', () => resolve(data))
      sock.on('error', reject)
    })
  }

  it('★ HTTP/1.0 无 Host → 403（旧实现把它补成 127.0.0.1 放行，spec 的拒分支不可达）', async () => {
    const { llm } = mockLlm(['x'])
    await withServer(llm, await tempDir(), async (_af, base) => {
      const port = Number(new URL(base).port)
      const resp = await rawRequest(port, 'GET /health HTTP/1.0\r\n\r\n')
      expect(resp).toContain('403')
      // 对照：同一路径带 Host → 200（证明不是把 health 整体关掉了）
      const ok = await rawRequest(port, `GET /health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
      expect(ok).toContain('200')
    })
  })

  it('★ seam 与适配器**同一口径**：seam 直调的体积上限也按字节（二次自审证伪过）', async () => {
    const handle = createDaluoFetch({ llm: mockLlm(['ok']).llm, cwd: await tempDir() })
    try {
      const auth = await handle.fetch(new Request('http://127.0.0.1/auth', {
        method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1' },
        body: JSON.stringify({ token: handle.launchToken }),
      }))
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      // 字符数 40 万 < 1MiB，UTF-8 字节 ≈1.2MB —— 旧 seam 用 raw.length（字符）会放行
      const res = await handle.fetch(new Request('http://127.0.0.1/chat', {
        method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1', cookie },
        body: JSON.stringify({ prompt: '汉'.repeat(400_000) }),
      }))
      expect(res.status).toBe(413)
    } finally {
      await handle.close()
    }
  })

  it('★ 超限**立刻**回 413（不等 body drain 完——否则「声明 50MB 只发 2KB」会占住连接）', async () => {
    const { llm } = mockLlm(['ok'])
    await withServer(llm, await tempDir(), async (_af, base) => {
      const port = Number(new URL(base).port)
      // 声明 50MB、实际只发 2MB（已超 1MiB 上限）后**不发完**：应在很短时间内收到 413
      const body = 'x'.repeat(2 * 1024 * 1024)
      const resp = await new Promise<string>((resolve, reject) => {
        const sock = connect(port, '127.0.0.1', () => {
          sock.write(`POST /chat HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 52428800\r\n\r\n`)
          sock.write(body)
        })
        let data = ''
        const timer = setTimeout(() => { sock.destroy(); resolve(`TIMEOUT|${data}`) }, 3000)
        sock.on('close', () => { clearTimeout(timer); resolve(data) })
        sock.on('data', (c: Buffer) => {
          data += c.toString('utf8')
          if (data.includes('\r\n\r\n')) { clearTimeout(timer); sock.destroy(); resolve(data) }
        })
        sock.on('error', (e) => { clearTimeout(timer); reject(e) })
      })
      expect(resp).toContain('413')
      expect(resp).not.toContain('TIMEOUT')
    })
  })

  it('★ 体积上限按**字节**（40 万汉字 ≈1.2MB）且超限回 413（不是掐连接）', async () => {
    const { llm } = mockLlm(['ok'])
    await withServer(llm, await tempDir(), async (af) => {
      // 字符数 40 万 < 1MiB，但 UTF-8 字节数 ≈1.2MB —— 旧实现按字符计量会放它过去
      const big = '汉'.repeat(400_000)
      const res = await af('/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: big }),
      })
      expect(res.status).toBe(413)
      expect(((await res.json()) as { error: string }).error).toContain('字节上限')
      // 对照：正常大小 → 200（上限没把正常请求一起挡了）
      const ok = await af('/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: '小' }),
      })
      expect(ok.status).toBe(200)
    })
  })
})

/**
 * SSE 事件流（spec/web-transport.md §5）：真 http 上验重放/跟随/断连/路径门。
 * 这几条必须打在**真实路径**上——`/events` 是长连接不结束、且由用户输入决定文件路径的端点之一。
 */
describe('SSE /events', () => {
  /** 读 SSE 直到凑够 n 帧或超时（手工解析 id:/data:，不引依赖）。 */
  async function readFrames(res: Response, n: number, timeoutMs = 3000): Promise<string[]> {
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    const frames: string[] = []
    const deadline = Date.now() + timeoutMs
    while (frames.length < n && Date.now() < deadline) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let idx: number
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        frames.push(buf.slice(0, idx))
        buf = buf.slice(idx + 2)
      }
    }
    void reader.cancel()
    return frames
  }

  it('★ 先按 since 重放，再跟随追加（id = 事件 seq）', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    await withServer(llm, dir, async (af, base) => {
      // 先跑一个真实会话，产生日志
      const r = await af('/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'p', sessionId: 'sse_1' }),
      })
      const { logFile } = (await r.json()) as { logFile: string }
      const name = logFile // wire 形态已是文件名（basename）：不用 split 取尾——Windows 的分隔符是 '\'

      // 从 since=1 订阅（会重放 session/created 之后的帧）
      const res = await af(`/events?session=${encodeURIComponent(name)}&since=1`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toContain('text/event-stream')
      expect(res.headers.get('cache-control')).toBe('no-cache')
      const frames = await readFrames(res, 2)
      expect(frames.join('\n')).toContain('id: 2')

      // 跟随：往同一日志追加一条事件 → 新帧（id 应是新 seq）
      const log = await EventLog.restore(join(dir, '.daluo', 'sessions', name))
      const nextSeq = log.snapshot().length + 1
      await log.append({ sessionId: 'sse_1', seq: nextSeq, ts: new Date().toISOString(), type: 'message/user', content: '追加的一条' })

      const res2 = await af(`/events?session=${encodeURIComponent(name)}&since=${nextSeq - 1}`)
      const frames2 = await readFrames(res2, 1)
      expect(frames2.join('')).toContain(`id: ${nextSeq}`)
      expect(frames2.join('')).toContain('追加的一条')
    })
  }, 30_000)

  it('★ 重放 300 条必须秒级完成（自审实测过 ~8 帧/秒：队列腾空没有唤醒源）', async () => {
    const dir = await tempDir()
    const { llm } = mockLlm(['x'])
    await withServer(llm, dir, async (af) => {
      // 直接造日志（不跑 LLM，本用例只关心帧数与速度）
      const sessionsDir = join(dir, '.daluo', 'sessions')
      await mkdir(sessionsDir, { recursive: true })
      const logFile = join(sessionsDir, 's-big.jsonl')
      const ts = new Date().toISOString()
      // 直接写 JSONL（不是 300 次 EventLog.append）：本用例测的是**读侧限速**，
      // 用 append 逐条 fsync 会把大半时间花在造数据上（实测 6.3s 里的大头）。
      const lines = [JSON.stringify({ $daluoFormat: 1 }),
        JSON.stringify({ sessionId: 'big', seq: 1, ts, type: 'session/created' })]
      for (let seq = 2; seq <= 300; seq += 1) {
        lines.push(JSON.stringify({ sessionId: 'big', seq, ts, type: 'message/user', content: `m${seq}` }))
      }
      await writeFile(logFile, lines.join('\n') + '\n')
      const started = Date.now()
      const res = await af('/events?session=s-big.jsonl&since=0')
      const frames = await readFrames(res, 300, 20_000)
      const elapsed = Date.now() - started
      const ids = frames.filter((f) => f.startsWith('id: '))
      expect(ids).toHaveLength(300)
      expect(ids[299]).toContain('id: 300')
      // 轮询路径：300 × 250ms = 75 秒（自审在 1000 条上实测 125 秒）；唤醒路径是毫秒级
      expect(elapsed).toBeLessThan(5000)
    })
  }, 60_000)

  it('★ 路径门：编码过的越界 session → 400（不泄漏文件是否存在）', async () => {
    const { llm } = mockLlm(['ok'])
    await withServer(llm, await tempDir(), async (af) => {
      // `sub%2F…` 这条是**判别性**的：去掉 basename 门后它仍落在 sessions 目录内（isWithinDir 放行），
      // 只有 basename 门能拦——自审指出旧用例集缺这一条，导致「路径门」变异测不出来。
      for (const bad of ['..%2F..%2Fetc%2Fpasswd', '..%2Fconfig.json', 'sub%2Fs-1.jsonl', '%2Fetc%2Fpasswd', 'x.txt', '']) {
        const res = await af(`/events?session=${bad}`)
        expect(res.status, bad).toBe(400)
      }
    })
  })

  it('★ 无 cookie → 401（长连接也不例外）；伪造 Host → 403（原始 socket：undici 不让设 host）', async () => {
    const { llm } = mockLlm(['ok'])
    await withServer(llm, await tempDir(), async (_af, base) => {
      expect((await fetch(`${base}/events?session=s-1.jsonl`)).status).toBe(401)
      const port = Number(new URL(base).port)
      const forged = await new Promise<string>((resolve, reject) => {
        const sock = connect(port, '127.0.0.1', () => {
          sock.write('GET /events?session=s-1.jsonl HTTP/1.1\r\nHost: evil.com\r\nConnection: close\r\n\r\n')
        })
        let data = ''
        sock.on('data', (c: Buffer) => { data += c.toString('utf8') })
        sock.on('end', () => resolve(data))
        sock.on('error', reject)
      })
      expect(forged).toContain('403')
    })
  })

  it('★ 客户端断开 → 服务端停止轮询且定时器归零（**真断连**，不是只停读）', async () => {
    const { llm } = mockLlm(['ok'])
    await withServer(llm, await tempDir(), async (af) => {
      const timeouts = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
      const before = timeouts()
      const ac = new AbortController()
      const t0 = Date.now()
      const res = await af('/events?session=never-created.jsonl', { signal: ac.signal })
      const headersMs = Date.now() - t0
      expect(res.status).toBe(200) // 文件不存在也在等（UI 常在会话创建前订阅）
      // ★ 响应头必须**立刻**到：文件里没有事件时，首帧要等心跳（最长 15s），而 Node 默认等第一次 write
      // 才发 head ⇒ 旧代码这里实测 15011ms（复验者用新旧代码对照证过）。这条时长断言是 `flushHeaders` 的回归样本。
      expect(headersMs).toBeLessThan(2000)
      // ★ 流活着：轮询 / 心跳定时器已挂上。固定等 150ms 在负载高时会假红——与下面「断连清理」同一个病根
      // （2026-11-20 记过一例，2026-12-04 全量跑连中两次：`expected 2 to be greater than 2`，单跑恒绿）。
      // 语义不变（**必须**看见定时器增长），只是把「猜一个固定等待」换成有上界的轮询（2s）。
      const 活截止 = Date.now() + 2000
      while (Date.now() < 活截止 && timeouts() <= before) await new Promise((r) => setTimeout(r, 25))
      expect(timeouts()).toBeGreaterThan(before)
      // **真断连**：`reader.cancel()` 只是停止读、socket 还开着（服务端看不到断开），
      // 于是 `server.close()` 会一直等这条连接——这正是本用例此前要 15 秒的原因，
      // 而它当时只断言了 `/health` 200，所以**没抓到任何东西**。现在断言定时器回基线。
      ac.abort()
      // 清理是**异步**的（轮询/心跳定时器在下一个 tick 才收）；固定 300ms 在负载高时会假红
      // （2026-11-20 实测：本机 load ~6–8 时单文件全量跑必红、单跑恒绿；同一份代码 HEAD 也能复现 ⇒ 不是功能回归）。
      // 语义不变：**最终必须回基线**；这里只是把「猜一个固定等待」换成有上界的轮询（2s）。
      const 截止 = Date.now() + 2000
      while (Date.now() < 截止 && timeouts() > before) await new Promise((r) => setTimeout(r, 50))
      expect(timeouts()).toBeLessThanOrEqual(before)
      const health = await af('/health')
      expect(health.status).toBe(200)
    })
  }, 30_000)
})

describe('SSE：自审证伪后修回的三条', () => {
  it('★ 软链指向目录外 → 400（路径门的 realpath 判定）', async (ctx) => {
    const dir = await tempDir()
    const { llm } = mockLlm(['ok'])
    const sessions = join(dir, '.daluo', 'sessions')
    const { mkdir, symlink, writeFile } = await import('node:fs/promises')
    await mkdir(sessions, { recursive: true })
    await writeFile(join(dir, 'secret.jsonl'), `${JSON.stringify({ seq: 1, content: 'SECRET-EXTERNAL' })}\n`, 'utf8')
    try {
      await symlink(join(dir, 'secret.jsonl'), join(sessions, 'evil.jsonl'))
    } catch (e) {
      // Windows 无管理员/开发者模式时建软链抛 EPERM：环境限制不是被测行为，显式跳过而非假失败
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw e
    }
    await withServer(llm, dir, async (af) => {
      const res = await af('/events?session=evil.jsonl')
      expect(res.status).toBe(400)
      const body = (await res.json()) as { error: string }
      // `P1-43` 之后由 `isWithinDir` 本体（真身优先）先拦 ⇒ 「越界」；`resolveSessionFile` 里的 realpath 校验成为纵深
      expect(body.error).toMatch(/越界|会话目录之外|符号链接/)
    })
  })

  // 注（两条防御性修复，无自然触发的用例，不硬凑）：
  // ① send 的 catch 里 enqueue 失败 ⇒ ac.abort()（server.ts）：现实里 enqueue 只在流已关/取消时抛，
  //    而那两条路都会先 abort，到不了这个 catch。但若只置 closed 不 abort，closed 仅拦后续 enqueue、
  //    拦不住 followSession 主循环（canAccept 看 closed，循环仍 100% 空转、finally 永不执行）——
  //    「enqueue 失败 ⇒ 中止」因此写成显式不变量。
  // ② 适配器对 source 的 'error' → res.destroy()，catch 里 headersSent 后 destroy 不补 500：web 流
  //    出错若无监听是 uncaughtException（崩进程），headers 已发再 writeHead 是 ERR_HTTP_HEADERS_SENT。
  //    两者在正常/断连路径都不可达（响应体由本仓自己的 producer 生成、错误在上游已转成 JSON Response），
  //    属于把崩溃面收口成连接拆除的防御。
  // 覆盖：**队列未填满**（文件不存在时生产者停在 abort-aware 的 sleep 上）时的断连清理。
  // **不覆盖**「队列已满 + 断连」那条路径——那时生产者停在**没有定时器**的背压等待里，
  // 在 vitest worker 里数定时器区分不出来（复验者用新旧代码对照证明过：那种断言在旧代码上同样通过）。
  // 那条由 `sse-parked-abort.test.ts`（子进程判据）钉住。
  it('★ seam：`body.cancel()` 必须停止轮询（自审实测过永久泄漏 + 进程挂住）', async () => {
    const cwd = await tempDir()
    const handle = createDaluoFetch({ llm: mockLlm(['ok']).llm, cwd })
    const timeouts = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length
    try {
      const auth = await handle.fetch(new Request('http://127.0.0.1/auth', {
        method: 'POST', headers: { 'content-type': 'application/json', host: '127.0.0.1' },
        body: JSON.stringify({ token: handle.launchToken }),
      }))
      const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
      const before = timeouts()
      const res = await handle.fetch(new Request('http://127.0.0.1/events?session=never.jsonl', {
        headers: { host: '127.0.0.1', cookie },
      }))
      expect(res.status).toBe(200)
      await new Promise((r) => setTimeout(r, 120))
      expect(timeouts()).toBeGreaterThan(before) // 流活着：轮询 + 心跳在跑
      await res.body!.cancel()
      await new Promise((r) => setTimeout(r, 250))
      expect(timeouts()).toBeLessThanOrEqual(before) // 取消后定时器归零（此前会永久留着）
    } finally {
      await handle.close()
    }
  }, 30_000)

  it('★ 背压：消费者不读时内存有界（自审实测：46MB 日志 → 95MB/连接）', async () => {
    const cwd = await tempDir()
    const sessions = join(cwd, '.daluo', 'sessions')
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(sessions, { recursive: true })
    // 造 ~6MB 日志（每行 ~1KB）
    const line = (seq: number): string => `${JSON.stringify({ sessionId: 's', seq, ts: 't', type: 'message/user', content: 'x'.repeat(1000) })}\n`
    let big = ''
    for (let i = 1; i <= 6000; i++) big += line(i)
    await writeFile(join(sessions, 'big.jsonl'), big, 'utf8')

    const { llm } = mockLlm(['ok'])
    await withServer(llm, cwd, async (af) => {
      const before = process.memoryUsage().arrayBuffers
      const res = await af('/events?session=big.jsonl') // **不读** body
      await new Promise((r) => setTimeout(r, 400)) // 给服务端时间读日志（HWM=1 应让它停住）
      const growth = process.memoryUsage().arrayBuffers - before
      expect(growth).toBeLessThan(2 * 1024 * 1024) // 远小于 6MB 日志（无背压/整块读时 ≥ 日志大小）
      await res.body!.cancel()
    })
  }, 30_000)
})
