import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LlmClient } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * 结构化权限应答的**线上形状**（`spec/permission-response.md` 决策 1/2/3）：`daluo serve` 这一侧
 * 三件事必须真的通——
 * ①`ask/requested` 带上**请求方给的选项表**（`permissionOptions` / `allowModify` / `input`），
 *   页面照它画按钮（core 侧的投影与解析已各有判据，这里钉的是**它们过没过 wire**）；
 * ②`/answer` 收 `optionId` 与 `modifiedInput`（改后批准）；
 * ③`/grants` 与 `/grants/revoke` 把**本会话总是允许**做成可枚举、可撤销，且撤销**立刻恢复询问**。
 *
 * **为什么不在这里判「改写后的命令真跑」**：那要真起一个 bash，而它是否可用取决于本机沙箱后端
 * （`sandbox_apply: Operation not permitted` 那条环境项）⇒ 判据会随环境漂。那一条由 core 的
 * `permission-modify.test.ts` 用 bash 真跑钉住（`★ 重检仍是 ask ⇒ 再问一轮；最终用改写后的命令真执行`），
 * 本文件只管 wire（第③组靠「有没有新询问」与文件内容，全是确定性的）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-perm-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/**
 * mock LLM：**按请求形状**决定回什么，**不按调用次序**。
 *
 * 为什么不按次序（2026-09-22 实测踩到的坑）：一回合里除了 agent 那两次调用，还有**旁路消费者**
 * ——记忆提取器（`你是记忆提取器。…`，单条 user 消息）会在回合收尾时也打一次 LLM。
 * 「第 N 次调用 ⇒ 脚本第 N 步」会被它整条错位一格，症状是**第二个回合什么都没干**
 * （脚本那一步被旁路吃掉了）。形状判据稳得多：**agent 调用的首条是 system 提示词**，
 * 而旁路消费者首条就是 user。
 *
 * 于是三条规则：①首条不是 system ⇒ 旁路消费者，回一个合法的空结果、**不动脚本**；
 * ②首条是 system 且末条是 user（新一回合的开头）⇒ 发脚本里的下一个工具调用；
 * ③其余（末条是工具结果 / 末条是 `[system 纠正]` 那类纠正）⇒ 文本收尾。
 */
function 脚本llm(步骤: readonly { name: string; args: unknown }[]): LlmClient {
  let i = 0
  const 响应 = (choices: unknown[]): Response =>
    new Response(JSON.stringify({ choices }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const 文本 = (content: string): Response =>
    响应([{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }])
  const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const req = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content?: unknown }[] }
    const msgs = req.messages ?? []
    if (msgs[0]?.role !== 'system') return 文本('[]') // 旁路消费者（记忆提取）：别动脚本
    const 末条 = msgs[msgs.length - 1]
    const 末条文本 = typeof 末条?.content === 'string' ? 末条.content : ''
    // 「新回合的开头」= 末条是用户输入，且不是完成契约那种纠正提示
    if (末条?.role !== 'user' || 末条文本.startsWith('[system 纠正]') || i >= 步骤.length) return 文本('已处理')
    const 步 = 步骤[i]!
    i += 1
    return 响应([{
      index: 0, finish_reason: 'tool_calls',
      message: {
        role: 'assistant', content: null,
        tool_calls: [{ id: `call_${i}`, type: 'function', function: { name: 步.name, arguments: JSON.stringify(步.args) } }],
      },
    }])
  })
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
}

interface Harness { base: string; cookie: string; close: () => Promise<void> }
async function startServer(opts: { cwd: string; llm: LlmClient; policyAsk: { paths?: string[]; commands?: string[] } }): Promise<Harness> {
  const server = createDaluoServer({
    llm: opts.llm,
    cwd: opts.cwd,
    // **用户级目录必须注入**（`createDaluoServer` 的注释原话：不注入就是写用户真实配置）——
    // 本用例会走到记忆抽取那条旁路，它会往用户级目录里写东西。
    configHome: join(opts.cwd, 'cfg'),
    // 触发源按用例给：`.env` / `.md` 走「路径确认」，`touch` 是**命令确认**——
    // 后者是 shell 工具 ⇒ 选项表里**才**会有「改后批准」（决策 1 的关键分档）。
    policyAsk: opts.policyAsk,
    askTimeoutMs: 30_000,
    guardian: false, // 同 answer.test.ts：Guardian 会再打一次 LLM
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const post = (h: Harness, path: string, body: unknown): Promise<Response> =>
  fetch(`${h.base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie: h.cookie }, body: JSON.stringify(body) })
const get = (h: Harness, path: string, cookie = h.cookie): Promise<Response> =>
  fetch(`${h.base}${path}`, { headers: { cookie } })

interface AskEvent {
  id: string
  question: string
  toolName?: string
  input?: unknown
  permissionOptions?: { optionId: string }[]
  allowModify?: boolean
}

/**
 * 从日志里数 `ask/requested`（**以事实为准**：直接解析文本，只读、容忍末行半截——
 * 与 answer.test.ts 同一条理由：对活日志用 `EventLog.restore` 会触发 `repairTornTail` 的**写**）。
 */
async function readAsks(file: string): Promise<AskEvent[]> {
  const text = await readFile(file, 'utf8').catch(() => '')
  const out: AskEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.includes('"ask/requested"')) continue
    try {
      out.push(JSON.parse(line) as AskEvent)
    } catch {
      // 末行可能正写到一半：跳过（下一轮再看）
    }
  }
  return out
}
async function waitForAsks(file: string, n: number): Promise<AskEvent[]> {
  for (let i = 0; i < 400; i += 1) {
    const got = await readAsks(file)
    if (got.length >= n) return got
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error(`waitForAsks 超时：等第 ${n} 条 ask，只见 ${(await readAsks(file)).length} 条`)
}

interface 授予行 { toolName: string; description: string; allowed: boolean; at?: string; reason?: string }
async function grantsOf(h: Harness, session: string): Promise<授予行[]> {
  const res = await get(h, `/grants?session=${encodeURIComponent(session)}`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { grants: 授予行[] }).grants
}

/** 应答并断言被接受（一次，不在这里补偿——竞态已在产品侧修掉，见 answer.test.ts 的注释）。 */
async function answerExpectOk(
  h: Harness,
  body: { session: string; id: string; allow?: boolean; optionId?: string; modifiedInput?: unknown },
): Promise<void> {
  const res = await post(h, '/answer', body)
  if (res.status === 200) return
  expect(res.status, `/answer 未被接受：${await res.text()}`).toBe(200)
}

describe('结构化解——选项表 / 改后批准（spec/permission-response.md 决策 1/2）', () => {
  it('★ 选项表由**请求方**给：路径确认给「允许一次/本会话总是允许/拒绝」，shell 才多一个「改后批准」', async () => {
    const dir = await tempDir()
    const envPath = join(dir, '.env')
    const h = await startServer({
      cwd: dir,
      llm: 脚本llm([{ name: 'write_file', args: { path: envPath, content: 'A' } }]),
      policyAsk: { paths: ['.env'], commands: ['touch'] },
    })
    try {
      const session = 's-opts.jsonl'
      const chat = post(h, '/chat', { prompt: '写 .env', logFile: session })
      const 问 = (await waitForAsks(join(dir, '.daluo', 'sessions', session), 1))[0]!

      expect(问.toolName).toBe('write_file') // 呈现方要标「批准什么」，会话授予也按它记账
      expect(问.permissionOptions?.map((o) => o.optionId)).toEqual(['allow-once', 'allow-session', 'deny'])
      // **非 shell 工具不给「改后批准」**：改 write 的输入 = 让用户手改文件内容，呈现面做不了、
      // 语义也含糊（见 permission-options.ts 的头注）。这一档只由请求方声明，不由呈现方猜。
      expect(问.allowModify).toBeUndefined()
      expect(问.input).toMatchObject({ path: envPath }) // 预填「要改什么」的起点

      await answerExpectOk(h, { session, id: 问.id, optionId: 'allow-once' })
      await chat
      expect(await readFile(envPath, 'utf8')).toBe('A')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 改后批准：改写后的输入**重过 policy**（不是「改了就放」）——新一轮问的是改写后那条', async () => {
    const dir = await tempDir()
    const 原文件 = join(dir, 'orig.txt')
    const 改后文件 = join(dir, 'edited.txt')
    const h = await startServer({
      cwd: dir,
      llm: 脚本llm([{ name: 'bash', args: { command: `touch ${原文件}` } }]),
      policyAsk: { paths: ['.env'], commands: ['touch'] },
    })
    try {
      const session = 's-modify.jsonl'
      const chat = post(h, '/chat', { prompt: '跑一下', logFile: session })
      const a1 = (await waitForAsks(join(dir, '.daluo', 'sessions', session), 1))[0]!

      // shell 工具 ⇒ 选项表里**有** modify（决策 1 的分档），且输入原样落进事件（呈现方要预填）
      expect(a1.permissionOptions?.map((o) => o.optionId)).toEqual(['allow-once', 'allow-session', 'modify', 'deny'])
      expect(a1.allowModify).toBe(true)
      expect(a1.input).toMatchObject({ command: `touch ${原文件}` })

      // 回「改后批准」+ 改写后的输入。**改写后的这条仍命中 ask 规则**（还是 touch）——正是要害：
      // 参考的原文是「修改后的输入不能沿用修改前的权限结果」，所以这里**必须再问一轮**。
      await answerExpectOk(h, {
        session, id: a1.id, optionId: 'modify', modifiedInput: { command: `touch ${改后文件}` },
      })
      const a2 = (await waitForAsks(join(dir, '.daluo', 'sessions', session), 2))[1]!
      expect(a2.id).not.toBe(a1.id) // 新的一轮（不是同一个 id 被复用）
      expect(a2.question).toContain(`touch ${改后文件}`) // 问的是**改写后**那条命令
      expect(a2.input).toMatchObject({ command: `touch ${改后文件}` }) // 注入给下一轮的 input 也是改写后的

      // 这一轮拒 ⇒ 两条都没跑（改写**没有**替原命令拿到放行）
      await answerExpectOk(h, { session, id: a2.id, optionId: 'deny' })
      await chat
      expect(existsSync(原文件)).toBe(false)
      expect(existsSync(改后文件)).toBe(false)
    } finally {
      await h.close()
    }
  }, 60_000)

  it('★ 认不出的 optionId → 409，且这次询问**仍在等待**（答错一次不许消耗掉它）', async () => {
    const dir = await tempDir()
    const envPath = join(dir, '.env')
    const h = await startServer({
      cwd: dir,
      llm: 脚本llm([{ name: 'write_file', args: { path: envPath, content: 'A' } }]),
      policyAsk: { paths: ['.env'], commands: ['touch'] },
    })
    try {
      const session = 's-badopt.jsonl'
      const chat = post(h, '/chat', { prompt: '写 .env', logFile: session })
      const askId = (await waitForAsks(join(dir, '.daluo', 'sessions', session), 1))[0]!.id

      const 坏 = await post(h, '/answer', { session, id: askId, optionId: 'allow-forever' })
      expect(坏.status).toBe(409)
      expect(((await 坏.json()) as { error: string }).error).toContain('认不出的选项')
      // **没被消耗**：条目还在（没写 ask/answered），随后用合法选项照样答得上——
      // 否则「客户端拼错一个字符串」= 这次询问白问了。
      const 日志 = await readFile(join(dir, '.daluo', 'sessions', session), 'utf8')
      expect(日志.includes('"ask/answered"')).toBe(false)
      await answerExpectOk(h, { session, id: askId, optionId: 'allow-once' })
      await chat
      expect(await readFile(envPath, 'utf8')).toBe('A')
    } finally {
      await h.close()
    }
  }, 60_000)
})

describe('本会话总是允许：可枚举、可撤销（spec/permission-response.md 决策 3）', () => {
  it('★ /answer 回 allow-session → /grants 数得出来 → 下一回合**不再问** → 撤销后**又问**', async () => {
    const dir = await tempDir()
    // 两条与**被测性质无关**的环境隔离，各记原因：
    // ①目标用 `.md`：非文档文件的改动会触发完成契约（「改过文件却没跑验证」），那个 nudge
    //   会多打几次 LLM，把回合推演搅乱；
    // ②**每回合换一个目标**：`write_file` 自己有「覆盖已存在文件需先 read_file」的闸
    //   （活体抓到过：同一路径的第二次写被它挡下，症状是「第二回合什么都没改」）。
    const 目标 = [join(dir, 'a.md'), join(dir, 'b.md'), join(dir, 'c.md')] as const
    const 日志路径 = join(dir, '.daluo', 'sessions', 's-grant.jsonl')
    const h = await startServer({
      cwd: dir,
      llm: 脚本llm([
        { name: 'write_file', args: { path: 目标[0], content: 'A' } },
        { name: 'write_file', args: { path: 目标[1], content: 'B' } },
        { name: 'write_file', args: { path: 目标[2], content: 'C' } },
      ]),
      policyAsk: { paths: ['a.md', 'b.md', 'c.md'] },
    })
    try {
      const session = 's-grant.jsonl'
      // ① 第一回合：问 → 答「本会话总是允许」
      const chat1 = post(h, '/chat', { prompt: '写笔记', logFile: session })
      const 问 = (await waitForAsks(日志路径, 1))[0]!
      await answerExpectOk(h, { session, id: 问.id, optionId: 'allow-session' })
      await chat1
      expect(await readFile(目标[0], 'utf8')).toBe('A')

      // ② 账本**可枚举**（这是「撤得掉」的前提）——描述、来源时刻都在
      const 授予 = await grantsOf(h, session)
      expect(授予).toHaveLength(1)
      expect(授予[0]).toMatchObject({ toolName: 'write_file', allowed: true, description: '本会话内 write_file 的权限确认' })
      expect(typeof 授予[0]!.at).toBe('string')

      // ③ 第二回合（**新的一次 /chat**，同一个会话）：同一个工具 ⇒ 不再问。
      //    这一条同时钉住「授予是会话级、不是 run 级」——通道随 run 收尾就删了，账本还在。
      await post(h, '/chat', { prompt: '再写一次', logFile: session })
      expect(await readFile(目标[1], 'utf8')).toBe('B') // 真写了（**免确认**）
      expect((await readAsks(日志路径)).length).toBe(1) // 没有新的询问

      // ④ 撤销：**立刻**恢复询问（否则「可撤销」只是总览上的一句话）
      const 撤 = await post(h, '/grants/revoke', { session, toolName: 'write_file' })
      expect(await 撤.json()).toEqual({ ok: true, changed: true })
      // 幂等：再撤一次不是错误，只是没变化
      expect(await (await post(h, '/grants/revoke', { session, toolName: 'write_file' })).json()).toEqual({ ok: true, changed: false })
      // 账本视图里那一条还在（审计：我撤过它），但不再放行——呈现侧只画 allowed 的
      expect(await grantsOf(h, session)).toMatchObject([{ toolName: 'write_file', allowed: false }])

      const chat3 = post(h, '/chat', { prompt: '第三次', logFile: session })
      const a3 = (await waitForAsks(日志路径, 2))[1]!
      await answerExpectOk(h, { session, id: a3.id, optionId: 'deny' })
      await chat3
      expect(existsSync(目标[2])).toBe(false) // 拒了 ⇒ 没被写
    } finally {
      await h.close()
    }
  }, 60_000)

  it('两个端点的围栏：无 cookie → 401；越界 session → 400；没授予过 ⇒ 空表 / changed:false', async () => {
    const dir = await tempDir()
    const h = await startServer({ cwd: dir, llm: 脚本llm([]), policyAsk: { paths: ['.env'] } })
    try {
      // 无 cookie：与 /answer 同一道围栏
      expect((await get(h, '/grants?session=s-x.jsonl', '')).status).toBe(401)
      expect((await fetch(`${h.base}/grants/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401)
      // 用户可控文件名**只有**那几处 —— 同一条路径门
      expect((await get(h, '/grants?session=..%2Fetc%2Fpasswd')).status).toBe(400)
      expect((await post(h, '/grants/revoke', { session: '../etc/passwd', toolName: 'bash' })).status).toBe(400)
      // 字段缺失 → 400（不拿 undefined 当 toolName 去撤销）
      expect((await post(h, '/grants/revoke', { session: 's-x.jsonl' })).status).toBe(400)
      // 没授予过 ⇒ 空表（**不是错误**：问一个没批过的会话本该得到「没有」）
      expect(await grantsOf(h, 's-nothing.jsonl')).toEqual([])
      // 撤销一个不存在的授予 ⇒ changed:false（幂等：撤销不该让人处理失败）
      expect(await (await post(h, '/grants/revoke', { session: 's-nothing.jsonl', toolName: 'bash' })).json())
        .toEqual({ ok: true, changed: false })
    } finally {
      await h.close()
    }
  }, 60_000)
})

/**
 * issue #70：通道曾是模块级单例（`let runningChannel`）——并发会话互相覆盖，且**任一 run 收尾会把
 * 别人正在用的通道清空**（A 结束时 B 之后的 ask 直接落到 `?? deny`）。判据：两会话并发，
 * A 结束不影响 B 的下一轮询问。
 */
describe('并发会话的审批通道互不串台（issue #70）', () => {
  /** 按**会话首条用户输入**路由（并发下不能按调用次序；记忆提取等旁路消费者仍返回合法空结果）。 */
  function 并发脚本llm(dir: string): LlmClient {
    const 轮 = new Map<string, number>()
    const 响应 = (choices: unknown[]): Response => new Response(JSON.stringify({ choices }), { status: 200 })
    const 文本 = (content: string): Response => 响应([{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }])
    const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
      const req = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content?: unknown }[] }
      const msgs = req.messages ?? []
      if (msgs[0]?.role !== 'system') return 文本('[]') // 旁路（记忆提取）：别动脚本
      const 首用户 = msgs.find((m) => m.role === 'user')
      const 首文本 = typeof 首用户?.content === 'string' ? 首用户.content : ''
      const 键 = 首文本.includes('A问') ? 'A' : 首文本.includes('B问') ? 'B' : ''
      if (键 === '') return 文本('已处理')
      const 末 = msgs[msgs.length - 1]
      const n = 末?.role === 'user' ? 0 : (轮.get(键) ?? 0) + 1
      轮.set(键, n)
      const 目标 = 键 === 'A' ? ['a.txt'] : ['b1.txt', 'b2.txt']
      if (n < 目标.length) {
        return 响应([{
          index: 0, finish_reason: 'tool_calls',
          message: {
            role: 'assistant', content: null,
            tool_calls: [{ id: `call_${键}_${n}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: `touch ${join(dir, 目标[n]!)}` }) } }],
          },
        }])
      }
      return 文本(`${键}完成`)
    })
    return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, fetchMock as unknown as typeof fetch)
  }

  it('★ A 结束不许掐断 B：B 的下一轮询问照常出现并可应答', async () => {
    const dir = await tempDir()
    const h = await startServer({ cwd: dir, llm: 并发脚本llm(dir), policyAsk: { commands: ['touch'] } })
    try {
      const 文件A = 's-a70.jsonl'
      const 文件B = 's-b70.jsonl'
      const 目录 = join(dir, '.daluo', 'sessions')

      const runA = post(h, '/chat', { prompt: 'A问', logFile: 文件A })
      const a1 = (await waitForAsks(join(目录, 文件A), 1))[0]!
      expect(a1.toolName).toBe('bash')

      const runB = post(h, '/chat', { prompt: 'B问', logFile: 文件B })
      const b1 = (await waitForAsks(join(目录, 文件B), 1))[0]!

      // 先放 A 走；A 收尾时（bug 版本）会把**全局**通道置空 —— 之后 B 的下一轮 ask 就会 deny。
      await answerExpectOk(h, { session: 文件A, id: a1.id, optionId: 'allow-once' })
      await runA

      // A 已结束、B 仍在跑：先答 B 的第 1 问，B 随即发起第 2 问（此时取通道必须仍拿到 B 自己的）。
      await answerExpectOk(h, { session: 文件B, id: b1.id, optionId: 'allow-once' })
      const b2 = (await waitForAsks(join(目录, 文件B), 2))[1]!
      await answerExpectOk(h, { session: 文件B, id: b2.id, optionId: 'allow-once' })
      await runB

      expect(existsSync(join(dir, 'a.txt')), 'A 的两次审批各自生效').toBe(true)
      expect(existsSync(join(dir, 'b1.txt')) && existsSync(join(dir, 'b2.txt')), 'B 两轮询问都真正放行').toBe(true)
      // 串台反例：A 的通道里不该多出 B 的询问
      expect(await readAsks(join(目录, 文件A)), 'A 只有自己那一条 ask').toHaveLength(1)
    } finally {
      await h.close()
    }
  }, 60_000)
})
