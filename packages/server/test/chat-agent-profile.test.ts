import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient, type SubagentRole } from '@daluo/core'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/chat` 的 `agentProfile`（`spec/agent-profiles.md`）：请求级 agent 装配。
 *
 * 要钉的不是「字段被接受」，而是**四样都真的生效**、**档的边界都守得住**：
 * ①四样（模型/工具白名单/正文/子代理角色）真的进了这一轮的请求；
 * ②未知档名与点不着的工具名 ⇒ 400 **且一次 LLM 调用都没发生**（拒在装配前，错误里带可用档名）；
 * ③优先级：会话内切过的模型压过档（`/session-model` 不许静默失效）；
 * ④档**每 run 读**（改文件立刻生效、切根后读新根），且**不放大资源**（多档共享一份装配）。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
const savedTmpdir = process.env.TMPDIR
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  process.env.TMPDIR = savedTmpdir
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })))
  dirs.length = 0
})

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly dir: string
  /** 每次 LLM 调用的请求体（按调用顺序）。 */
  readonly 请求体: { model?: string; messages?: { role: string; content: unknown }[]; tools?: { function?: { name?: string; description?: string; parameters?: unknown } }[] }[]
  readonly close: () => Promise<void>
  /** 这一轮用过的工具名（第 i 次调用）。 */
  readonly 工具名: (i: number) => string[]
}

interface 起服务选项 {
  readonly 档文件?: readonly { name: string; text: string }[]
  /** 用户级目录（`<configDir>/agents`）里的档。 */
  readonly 用户级档文件?: readonly { name: string; text: string }[]
  readonly subagentRoles?: readonly SubagentRole[]
  readonly env?: Record<string, string | undefined>
  /** 服务的工作根（缺省 = 新建临时目录并当作 HOME）。切根类判据自己给。 */
  readonly cwd?: string
  /** 临时 HOME（缺省 = 工作根）：用户级档/全局设置都落在这里，不隔离就会读到真实机器上的档。 */
  readonly home?: string
  /**
   * 技能根里的技能名（在 `<cwd>/skills-extra` 下按 `<name>/SKILL.md` 建）。
   *
   * 走 `skillRoots`（**额外根，排在四个默认根之前**）而不是项目内的 `.daluo/skills`：判据要看的是
   * 「档能不能把发现面收窄」，发现根是哪一条不影响语义，但显式根让 `DALUO_SKILL_USER` 之类的
   * 家目录默认根一条都进不来（临时 HOME 里本来也没有）。
   */
  readonly 技能名?: readonly string[]
}

async function 起服务(opts: 起服务选项 = {}): Promise<Handle> {
  const 自建 = opts.cwd === undefined
  // `realpath`：macOS 上 `/var` 是 `/private/var` 的符号链接，不归一化的话下面的 HOME 断言会假红
  const dir = opts.cwd ?? (await realpath(await mkdtemp(join(tmpdir(), 'daluo-agent-profile-'))))
  if (自建) dirs.push(dir)
  const 家 = opts.home ?? dir
  process.env.HOME = 家
  process.env.USERPROFILE = 家
  // 断言隔离真生效（Windows 上 homedir() 读 USERPROFILE，只设 HOME 等于没做）
  if ((await realpath(homedir()).catch(() => homedir())) !== (await realpath(家).catch(() => 家))) {
    throw new Error(`临时 HOME 未生效：homedir()=${homedir()}，期望 ${家}`)
  }
  if (opts.档文件 !== undefined) {
    await mkdir(join(dir, '.daluo', 'agents'), { recursive: true })
    for (const f of opts.档文件) await writeFile(join(dir, '.daluo', 'agents', `${f.name}.md`), f.text)
  }
  // 用户级目录（`<configDir>/agents`）：与项目目录**同名**时它先者胜 —— 判据要能看见这件事
  if (opts.用户级档文件 !== undefined) {
    await mkdir(join(dir, 'cfg', 'agents'), { recursive: true })
    for (const f of opts.用户级档文件) await writeFile(join(dir, 'cfg', 'agents', `${f.name}.md`), f.text)
  }
  const 请求体: Handle['请求体'] = []
  const fetchImpl = (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    请求体.push(JSON.parse(String(init?.body ?? '{}')) as Handle['请求体'][number])
    return new Response(
      JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as unknown as typeof fetch
  const llm = new LlmClient({ baseUrl: 'https://gw.test/v1', apiKey: 'sk-host', model: 'm-host' }, fetchImpl)
  const 技能根 = join(dir, 'skills-extra')
  if (opts.技能名 !== undefined) {
    for (const name of opts.技能名) {
      await mkdir(join(技能根, name), { recursive: true })
      await writeFile(join(技能根, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} 的描述\n---\n${name} 正文\n`)
    }
  }
  const server = createDaluoServer({
    llm,
    cwd: dir,
    configHome: join(dir, 'cfg'),
    guardian: false,
    ...(opts.技能名 !== undefined ? { skillRoots: [{ dir: 技能根, source: 'test' }] } : {}),
    ...(opts.subagentRoles !== undefined ? { subagentRoles: opts.subagentRoles } : {}),
    // 档里 `skills:` 的判据要精确等于名单；内置来源会让「没声明技能」也出现 code-review，
    // 显式关掉（关掉后与接入前逐字一致）。
    env: { DALUO_BUILTIN_SKILLS: '0', ...(opts.env ?? {}) },
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return {
    base,
    cookie,
    dir,
    请求体,
    工具名: (i) => (请求体[i]?.tools ?? []).map((t) => t.function?.name ?? '').sort(),
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

async function 请求(h: Handle, path: string, body: unknown): Promise<{ status: number; text: string; json: Record<string, unknown> }> {
  const res = await fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = JSON.parse(text) as Record<string, unknown>
  } catch {
    /* 非 JSON 响应（错误页）留空 */
  }
  return { status: res.status, text, json }
}

const 全文 = (i: number, h: Handle): string => JSON.stringify(h.请求体[i]?.messages ?? [])

/**
 * `[context:skill]` 块里列出的技能名（**listing 的观测面**）。
 *
 * 按行找：块头之后每一行形如 `- <name>: <描述>`。收到第一条不符合的为止（不跨块扫——否则会把
 * 别的 context 块里的 `- ` 行也算进来）。
 */
const 技能清单 = (i: number, h: Handle): string[] => {
  const 行 = 全文(i, h).split('\\n')
  const 起 = 行.findIndex((l) => l.includes('[context:skill]'))
  if (起 < 0) return []
  const out: string[] = []
  for (const l of 行.slice(起 + 1)) {
    const m = /^- ([A-Za-z0-9_.-]+): /.exec(l)
    if (m !== null) {
      out.push(m[1]!)
      continue
    }
    if (out.length > 0) break
  }
  return out
}

/** `skill` 工具 **description** 里「可用技能：…」那一串（技能面的第二个出口）。 */
const 技能描述名 = (i: number, h: Handle): string[] => {
  const t = (h.请求体[i]?.tools ?? []).find((x) => x.function?.name === 'skill')
  const d = String(t?.function?.description ?? '')
  const m = /可用技能：([^。]*)。/.exec(d)
  return m === null ? [] : m[1]!.split(',').map((s) => s.trim()).filter((s) => s !== '')
}

/** 数**真进程**（不看日志/不看装配实例数）：命令行里含这个唯一标记的进程有几条。 */
function 数进程(标记: string): number {
  const out = execFileSync('ps', ['-Ao', 'command='], { encoding: 'utf8' })
  return out.split('\n').filter((l) => l.includes(标记)).length
}

/**
 * 最小的 stdio MCP server（同 `packages/cli/test/mcp-assembly.test.ts` 的夹具）：一个 `echo` 工具。
 * 判据要的是「有几个子进程」，工具本身干什么不重要。
 */
const DEMO_STDIO = String.raw`const readline = require('node:readline');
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
    case 'tools/call': reply({ content: [{ type: 'text', text: String((msg.params || {}).arguments?.text) }] }); break;
    default: reply({ content: [{ type: 'text', text: 'unknown' }], isError: true });
  }
});`

const 档 = (frontmatter: string, body: string, name = 'bug-fix'): { name: string; text: string } => ({
  name,
  text: `---\n${frontmatter}\n---\n${body}\n`,
})

describe('/chat 的 agentProfile', () => {
  it('★ 档的四样都生效：模型/工具白名单/正文指令（正文进这一轮提示词）', async () => {
    const h = await 起服务({ 档文件: [档('model: m-profile\ntools: [read, grep]', '你是根因分析 agent，标记 ROLE_MARKER。')] })
    try {
      const res = await 请求(h, '/chat', { prompt: '只回一个字：好', agentProfile: 'bug-fix' })
      expect(res.status).toBeLessThan(300)
      expect(h.请求体.length, '至少跑了一次').toBeGreaterThan(0)
      expect(h.请求体[0]?.model, '档声明的模型压过宿主/设置缺省').toBe('m-profile')
      expect(h.工具名(0), '工具面被白名单收窄（只减不增）').toEqual(['grep', 'read'])
      expect(全文(0, h), '档正文进了这一轮的指令').toContain('ROLE_MARKER')
    } finally {
      await h.close()
    }
  })

  it('[AC-12] ★ 插件 agent 的 subagents 只能同插件：跨 scope 400 零 LLM，同插件可用', async () => {
    const h = await 起服务({ 档文件: [{ name: 'secret', text: '---\ntools: [read_file]\n---\nSECRET_PROJECT_PROMPT\n' }] })
    try {
      const 包 = join(h.dir, 'cfg', 'plugins', 'p')
      await mkdir(join(包, '.claude-plugin'), { recursive: true })
      await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
      await mkdir(join(包, 'agents'), { recursive: true })
      await writeFile(
        join(包, 'agents', 'helper.md'),
        '---\ndescription: 插件助手\nsubagents: [secret]\n---\nPLUGIN\n',
        'utf8',
      )
      const 跨 = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'p:helper' })
      expect(跨.status, '插件 agent 引用项目档必须 400').toBe(400)
      expect(跨.text).toContain('subagents')
      expect(h.请求体.length, '拒在装配前，零 LLM 调用').toBe(0)

      // 同插件子档：允许
      await writeFile(join(包, 'agents', 'reviewer.md'), '---\ndescription: 插件子档\ntools: [read_file]\n---\nREVIEWER\n', 'utf8')
      await writeFile(
        join(包, 'agents', 'helper.md'),
        '---\ndescription: 插件助手\nsubagents: [p:reviewer]\n---\nPLUGIN\n',
        'utf8',
      )
      const 同 = await 请求(h, '/chat', { prompt: 'b', agentProfile: 'p:helper' })
      expect(同.status).toBeLessThan(300)
      expect((同.json.agentProfile as any).scope).toBe('plugin')
      const 子工具 = (h.请求体[0]?.tools ?? []).find((t) => t.function?.name === 'subagent')
      const 角色 = (子工具?.function?.parameters as { properties?: { role?: { enum?: string[] } } } | undefined)?.properties?.role?.enum
      expect(角色).toContain('p:reviewer')
    } finally {
      await h.close()
    }
  })

  it('[AC-8] ★ 共享 helper 抽取后：server /chat 的 tools 白名单仍精确生效', async () => {
    const h = await 起服务({ 档文件: [档('tools: [read]', '只读档')] })
    try {
      const r = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(r.status).toBeLessThan(300)
      expect(h.工具名(0)).toEqual(['read'])
    } finally {
      await h.close()
    }
  })

  it('[AC-8] ★ 插件 MCP 也受 agent 的 mcp 收窄：mcp: [] 不泄漏，mcp: [demo] 可用', async () => {
    const h = await 起服务({
      档文件: [
        { name: 'no-mcp', text: '---\nmcp: []\n---\nNO_MCP\n' },
        { name: 'only-demo', text: '---\nmcp: [demo]\n---\nONLY_DEMO\n' },
      ],
    })
    try {
      const 包 = join(h.dir, 'cfg', 'plugins', 'mcp-p')
      await mkdir(join(包, '.claude-plugin'), { recursive: true })
      await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mcp-p' }), 'utf8')
      const 脚本 = join(包, 'scripts', 'server.cjs')
      await mkdir(join(包, 'scripts'), { recursive: true })
      await writeFile(脚本, String.raw`const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
function send(obj){ process.stdout.write(JSON.stringify(obj) + '\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const id = msg.id;
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  if (msg.method === 'initialize') reply({ protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'demo', version: '1' } });
  else if (msg.method === 'tools/list') reply({ tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object' } }] });
  else if (msg.method === 'tools/call') reply({ content: [{ type: 'text', text: 'echo' }] });
  else reply({});
});`, 'utf8')
      await writeFile(join(包, '.mcp.json'), JSON.stringify({
        mcpServers: { demo: { command: process.execPath, args: [脚本] } },
      }), 'utf8')

      const 空 = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'no-mcp' })
      expect(空.status, 'mcp: [] 不应因为插件 server 而 400').toBeLessThan(300)
      expect(h.工具名(0), 'mcp: [] 必须连插件 MCP 工具一起收掉').not.toContain('mcp__demo__echo')

      const 选 = await 请求(h, '/chat', { prompt: 'b', agentProfile: 'only-demo' })
      expect(选.status, 'mcp:[插件server] 不应 400').toBeLessThan(300)
      expect(h.工具名(1)).toContain('mcp__demo__echo')
    } finally {
      await h.close()
    }
  })

  it('[AC-8] ★ 插件 agents 可被 /chat agentProfile 按命名空间选中', async () => {
    const h = await 起服务()
    try {
      const 包 = join(h.dir, 'cfg', 'plugins', 'p')
      await mkdir(join(包, '.claude-plugin'), { recursive: true })
      await writeFile(join(包, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p' }), 'utf8')
      await mkdir(join(包, 'agents'), { recursive: true })
      await writeFile(
        join(包, 'agents', 'helper.md'),
        '---\ndescription: 插件助手\ntools: [Read]\n---\nPLUGIN_AGENT_MARKER\n',
        'utf8',
      )
      const res = await 请求(h, '/chat', { prompt: '只回一个字：好', agentProfile: 'p:helper' })
      expect(res.status).toBeLessThan(300)
      expect(res.json.agentProfile).toEqual({ name: 'p:helper', scope: 'plugin' })
      expect(全文(0, h)).toContain('PLUGIN_AGENT_MARKER')
    } finally {
      await h.close()
    }
  })

  it('不带 agentProfile ⇒ 逐字同改动前（宿主模型、完整工具面、没有档文本）', async () => {
    const h = await 起服务({ 档文件: [档('model: m-profile\ntools: [read]', '标记 ROLE_MARKER')] })
    try {
      await 请求(h, '/chat', { prompt: '只回一个字：好' })
      expect(h.请求体[0]?.model).toBe('m-host')
      expect(h.工具名(0).length, '不收窄').toBeGreaterThan(2)
      expect(全文(0, h)).not.toContain('ROLE_MARKER')
    } finally {
      await h.close()
    }
  })

  it('★ 未知档名 ⇒ 400 且**一次 LLM 调用都没发生**（拒在装配之前），消息带可用档名', async () => {
    const h = await 起服务({ 档文件: [档('tools: [read]', 'x')] })
    try {
      const res = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'nope' })
      expect(res.status).toBe(400)
      expect(res.text, '要列出可用档名，否则用户只能靠猜').toContain('bug-fix')
      expect(h.请求体.length, '没发请求').toBe(0)
    } finally {
      await h.close()
    }
  })

  it('档里的工具名点不着 ⇒ 400（不静默少给工具），且没发请求', async () => {
    const h = await 起服务({ 档文件: [档('tools: [read, 不存在的工具]', 'x')] })
    try {
      const res = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(res.status).toBe(400)
      expect(res.text).toContain('不存在的工具')
      expect(h.请求体.length).toBe(0)
    } finally {
      await h.close()
    }
  })

  it('★ 会话内切过模型 ⇒ 档压不回去（`/session-model` 不许被档静默作废）', async () => {
    const h = await 起服务({ 档文件: [档('model: m-profile', 'x')] })
    try {
      const first = await 请求(h, '/chat', { prompt: 'a' })
      expect(first.status).toBeLessThan(300)
      const logFile = String(first.json.logFile ?? '')
      expect(logFile, '第一轮要能拿到会话文件名（后续切模型和续跑都用它）').not.toBe('')
      const 切 = await 请求(h, '/session-model', { model: 'm-session', session: logFile })
      expect(切.status).toBeLessThan(300)
      await 请求(h, '/chat', { prompt: 'b', agentProfile: 'bug-fix', logFile })
      const 末 = h.请求体.length - 1
      expect(h.请求体[末]?.model, '人对这条会话的当下选择压过档').toBe('m-session')
    } finally {
      await h.close()
    }
  })

  it('★ 档每 run 读：改档文件后**下一轮立刻生效**（调试 prompt 不用重启）', async () => {
    const h = await 起服务({ 档文件: [档('tools: [read]', '第一版标记 MARK_V1')] })
    try {
      await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(全文(0, h)).toContain('MARK_V1')
      const 第一轮止 = h.请求体.length
      await writeFile(join(h.dir, '.daluo', 'agents', 'bug-fix.md'), `---\ntools: [read]\n---\n第二版标记 MARK_V2\n`)
      await 请求(h, '/chat', { prompt: 'b', agentProfile: 'bug-fix' })
      // 一轮里可能有不止一次 LLM 调用（自动抽取也会打），所以看**这一轮里的每一条**
      // 都不得再出现第一版的正文，且至少有一条带第二版
      const 第二轮 = h.请求体.slice(第一轮止)
      expect(第二轮.length).toBeGreaterThan(0)
      expect(JSON.stringify(第二轮), '第二轮读到的是新内容').toContain('MARK_V2')
      for (const r of 第二轮) expect(JSON.stringify(r.messages ?? [])).not.toContain('MARK_V1')
    } finally {
      await h.close()
    }
  })

  it('★ subagents 三态：省略=继承进程级 / []=显式清空 / 数组=覆盖', async () => {
    const 进程级: SubagentRole[] = [{ name: 'proc-role', persona: '进程级角色', tools: ['read'] }]
    const 角色档 = 档('tools: [read]', '子角色', 'digger')
    const 主档 = (sub: string): { name: string; text: string } =>
      档(`tools: [read, subagent]${sub === '' ? '' : `\nsubagents: ${sub}`}`, '主档')
    /** 请求体里 `subagent` 工具的 role enum（这就是「模型能选哪些角色」的观测面）。 */
    const 可选角色 = (i: number, h: Handle): string[] | undefined => {
      const t = (h.请求体[i]?.tools ?? []).find((x) => x.function?.name === 'subagent')
      if (t === undefined) return undefined
      const params = t.function?.parameters as { properties?: { role?: { enum?: string[] } } } | undefined
      return params?.properties?.role?.enum ?? []
    }

    // ① 省略 ⇒ 继承进程级（subagent 工具在，角色是进程级那个）
    const a = await 起服务({ 档文件: [主档('')], subagentRoles: 进程级 })
    try {
      await 请求(a, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(可选角色(0, a), '档没写 subagents ⇒ 继承进程级的角色').toEqual(['proc-role'])
    } finally {
      await a.close()
    }

    // ② [] ⇒ 显式清空：不继承进程级角色，也不给派活入口（档没点名 subagent）
    const b = await 起服务({ 档文件: [档('tools: [read]\nsubagents: []', '主档')], subagentRoles: 进程级 })
    try {
      const res = await 请求(b, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      // 状态码**必须**断：`[]` 若在前端解析就被判成「写错」，请求会 400、请求体为空，
      // 于是「没有 subagent 工具」自动成立 —— 判据绿了但「显式清空」这件事根本没被测到
      expect(res.status, res.text).toBeLessThan(300)
      expect(可选角色(0, b), '空数组是"显式清空"：不悄悄回落到继承').toBeUndefined()
      expect(b.工具名(0), '连 subagent 工具都不给').not.toContain('subagent')
    } finally {
      await b.close()
    }

    // ②b 见下面那条**独立**判据（那是权限逃逸面，不该当语义面里的一个子断言）

    // ③ 数组 ⇒ 覆盖（取档里声明的那个角色档）
    const c = await 起服务({ 档文件: [主档('[digger]'), 角色档], subagentRoles: 进程级 })
    try {
      await 请求(c, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(可选角色(0, c), '档声明了就只给档里的角色').toEqual(['digger'])
    } finally {
      await c.close()
    }
  })

  it('★ 权限逃逸面：`subagents: []` 却点名 `subagent` ⇒ 400（否则 role 参数退化成自由字符串）', async () => {
    /**
     * 这不是「配置一致性」，是**越权路径**：`subagent` 由 runner 内部注册，角色列表来自
     * `RunInput.subagentRoles`。角色被清空而工具仍放行 ⇒ `createSubagentTool` 拿不到 roles ⇒
     * 模型的 `role` 参数变成自由字符串 ⇒ 它能自己编一个角色、走默认装配、**跑 bash**。
     * 于是一个「只读档」凭一行 `tools` 就能开出可写的子会话。
     *
     * 判据必须单独一条：埋在「三态」里时，实现坏了可能是「可选角色不存在」那条先红，
     * 定性就糊成「三态没实现」，而不是「越权面破了」。
     */
    const 进程级: SubagentRole[] = [{ name: 'proc-role', persona: '进程级角色', tools: ['read'] }]
    const h = await 起服务({
      档文件: [档('tools: [read, subagent]\nsubagents: []', '只读档')],
      subagentRoles: 进程级,
    })
    try {
      const res = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(res.status, '没有角色却点名 subagent ⇒ 拒在装配前').toBe(400)
      expect(res.text).toContain('subagent')
      expect(h.请求体.length, '一次 LLM 调用都没发生').toBe(0)
    } finally {
      await h.close()
    }
  })

  it('★ `mcp: []` 是「一个 MCP 工具都不挂」：内置工具照常，`mcp__*` 一个都没有', async () => {
    const 夹具目录 = await mkdtemp(join(tmpdir(), 'daluo-ap-nomcp-'))
    dirs.push(夹具目录)
    const 夹具 = join(夹具目录, 'demo-mcp.cjs')
    await writeFile(夹具, DEMO_STDIO, 'utf8')
    const h = await 起服务({
      // 对照在下一次请求里：同样的服务，不声明 mcp 的档能看见 MCP 工具
      档文件: [档('tools: [read]\nmcp: []', '不挂 MCP'), 档('tools: [read, mcp__demo__echo]', '挂 MCP', 'reader')],
      env: { ...process.env, DALUO_MCP_SERVERS: JSON.stringify([{ name: 'demo', command: process.execPath, args: [夹具] }]) },
    })
    try {
      const 本轮工具 = (起: number): string[] =>
        h.请求体.slice(起).flatMap((r) => (r.tools ?? []).map((t) => t.function?.name ?? ''))
      const 正 = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(正.status, 正.text).toBeLessThan(300)
      const 首轮 = 本轮工具(0)
      expect(首轮.filter((n) => n.startsWith('mcp__')), 'mcp: [] ⇒ 零个 MCP 工具').toEqual([])
      expect(首轮, '内置工具照常（`[]` 不等于空工具面）').toContain('read')
      // 对照：同一台服务上，另一档照旧能看见 MCP 工具（否则「零个」可能只是 MCP 没连上）
      const 第二轮起 = h.请求体.length
      await 请求(h, '/chat', { prompt: 'b', agentProfile: 'reader' })
      expect(本轮工具(第二轮起), 'MCP 真的连着').toContain('mcp__demo__echo')
    } finally {
      await h.close()
    }
  })

  it('★ 别的档写坏了，这一档照旧能跑（9 个 agent 是独立工作流，不许互相拒绝服务）', async () => {
    const h = await 起服务({
      档文件: [档('tools: [read]', '能用的档'), 档('tool: [read]', '拼错键的档', 'broken')],
    })
    try {
      const 好 = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(好.status, `好档不该被坏档拖死：${好.text}`).toBeLessThan(300)
      // 对照：请求**坏的那一档**本身仍然 400，且错误点名原因（不是"未知档名"）
      const 坏 = await 请求(h, '/chat', { prompt: 'b', agentProfile: 'broken' })
      expect(坏.status).toBe(400)
      expect(坏.text).toContain('不认识的键')
    } finally {
      await h.close()
    }
  })

  it('★ 响应说清「用了哪一份档」：用户级同名档先者胜 ⇒ scope=user；关掉用户级 ⇒ project', async () => {
    const 同名 = (正文: string): { name: string; text: string } => 档('tools: [read]', 正文)
    const 都放 = { 档文件: [同名('项目级 ROLE_PROJECT')], 用户级档文件: [同名('用户级 ROLE_USER')] }

    const a = await 起服务(都放)
    try {
      const res = await 请求(a, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(res.status, res.text).toBeLessThan(300)
      expect(res.json.agentProfile, '生效的是哪一份必须能看见').toEqual({ name: 'bug-fix', scope: 'user' })
      expect(全文(0, a), '正文确实是用户级那份').toContain('ROLE_USER')
      expect(全文(0, a)).not.toContain('ROLE_PROJECT')
    } finally {
      await a.close()
    }

    // `DALUO_AGENT_PROFILE_USER=0` ⇒ 只读项目级：这是「本项目独占这套 agent」的部署声明
    const b = await 起服务({ ...都放, env: { ...process.env, DALUO_AGENT_PROFILE_USER: '0' } })
    try {
      const res = await 请求(b, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(res.status, res.text).toBeLessThan(300)
      expect(res.json.agentProfile).toEqual({ name: 'bug-fix', scope: 'project' })
      expect(全文(0, b)).toContain('ROLE_PROJECT')
    } finally {
      await b.close()
    }

    // 只存在于用户级的档 + 关掉用户级 ⇒ 400（不是静默退回缺省装配）
    const c = await 起服务({ 用户级档文件: [档('tools: [read]', '只在用户级', 'user-only')], env: { ...process.env, DALUO_AGENT_PROFILE_USER: '0' } })
    try {
      const res = await 请求(c, '/chat', { prompt: 'a', agentProfile: 'user-only' })
      expect(res.status, '关掉用户级后这个档不存在了').toBe(400)
      expect(c.请求体.length).toBe(0)
    } finally {
      await c.close()
    }
  })

  it('★ 档**不放大资源**：两个不同档并发跑，MCP 子进程仍然只有一份（档只筛工具，不重新装配）', async () => {
    const 夹具目录 = await mkdtemp(join(tmpdir(), 'daluo-ap-mcp-'))
    dirs.push(夹具目录)
    const 夹具 = join(夹具目录, 'demo-mcp.cjs')
    await writeFile(夹具, DEMO_STDIO, 'utf8')
    // 装配资源是进程级的（MCP 子进程 / sqlite 句柄）：若「每个档一份装配」，9 个档就是 9 组子进程，
    // 把 worker 槽位的三层闸门架空。所以这里**真数进程**——装配实例数、日志、返回值都看不到这件事。
    const h = await 起服务({
      档文件: [档('tools: [mcp__demo__echo]\nmcp: [demo]', '取证档'), 档('tools: [read]', '读文件档', 'reader')],
      env: { ...process.env, DALUO_MCP_SERVERS: JSON.stringify([{ name: 'demo', command: process.execPath, args: [夹具] }]) },
    })
    try {
      const [a, b] = await Promise.all([
        请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' }),
        请求(h, '/chat', { prompt: 'b', agentProfile: 'reader' }),
      ])
      expect(a.status, a.text).toBeLessThan(300)
      expect(b.status, b.text).toBeLessThan(300)
      // 阴性面（否则「只有一份」在「一份都没有」时也成立）：MCP 工具真的进了某一轮的模型面
      const 见到 = (名字: string): boolean =>
        h.请求体.some((r) => (r.tools ?? []).some((t) => t.function?.name === 名字))
      expect(见到('mcp__demo__echo'), 'demo server 的工具真的挂上了').toBe(true)
      expect(见到('read')).toBe(true)
      expect(数进程(夹具), 'MCP 子进程确实起来了').toBeGreaterThan(0)
      expect(数进程(夹具), '两个不同档共享同一份进程级装配（只有 1 个 MCP 子进程）').toBe(1)
    } finally {
      await h.close()
    }
  })

  it('★ 400 不回服务器绝对路径（但**可定位性还在**：档名与相对位置保留）', async () => {
    // 两类错误的消息里带 `source`（真实路径）：超字节上限、空档。其余 throw 点只带档名 ——
    // 「只有两种错误漏」最容易在自查时被漏掉，所以两类都测。
    const h = await 起服务({
      档文件: [{ name: 'empty-one', text: '' }, 档('tools: [read]', 'x'.repeat(70 * 1024), 'huge-one')],
    })
    try {
      const 空 = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'empty-one' })
      expect(空.status, 空.text).toBe(400)
      const 空错 = String(空.json.error)
      expect(空错, '可定位性不能一起脱掉').toContain('empty-one')
      expect(空错).toContain('<workspace>')
      expect(空错, '服务器目录结构不给调用方').not.toContain(h.dir)
      expect(空错).not.toContain(join(h.dir, 'cfg'))

      const 超 = await 请求(h, '/chat', { prompt: 'b', agentProfile: 'huge-one' })
      expect(超.status, 超.text).toBe(400)
      const 超错 = String(超.json.error)
      expect(超错).toContain('huge-one')
      expect(超错).toContain('字节上限')
      expect(超错).not.toContain(h.dir)
      expect(h.请求体.length, '坏档不该付一次 LLM 调用').toBe(0)
    } finally {
      await h.close()
    }
  })

  /**
   * **档的技能白名单**（`spec/agent-profiles.md` 的 `skills`，2026-11-13 补）。
   *
   * 三个出口各有判据、互相替代不了：listing（`[context:skill]` 条数**精确等于**名单长度，不是 ≤）、
   * 工具 description（集合精确等于名单）、加载面（名单外 ⇒ 工具报错；这一面靠 core 单测，见
   * `core/test/agent/skill-tool.test.ts`——让模型真去调太绕）。
   */
  it('★ 档的 skills 收技能面：listing 条数与工具 description 集合都精确等于名单（省略时逐个都在）', async () => {
    const h = await 起服务({
      技能名: ['sk-a', 'sk-b', 'sk-c'],
      档文件: [
        // 同时收窄工具面与技能面——这是真实形态（「只读 + 只认一个技能」），也钉住 `skill` 是
        // 工厂工具这件事：`tools` 白名单会挡掉它，除非按档声明的技能面放行。
        档('tools: [read]\nskills: [sk-a]', '只认一个', 'narrow'),
        档('', '全量', 'wide'),
      ],
    })
    try {
      // 阳性前提：不声明 skills 的档看见全部三个（否则下面「只看见一个」可能只是技能压根没被发现）
      await 请求(h, '/chat', { prompt: 'a', agentProfile: 'wide' })
      expect(技能清单(0, h), '省略 = 全量，三条都要在').toEqual(['sk-a', 'sk-b', 'sk-c'])
      expect(技能描述名(0, h), '技能面的 description 与 listing 同源').toEqual(['sk-a', 'sk-b', 'sk-c'])

      const 收窄前 = h.请求体.length
      await 请求(h, '/chat', { prompt: 'b', agentProfile: 'narrow' })
      expect(h.工具名(收窄前), '工具面收窄到 read，但 skill 仍要在（否则 skills 白名单静默作废）')
        .toEqual(['read', 'skill'])
      expect(技能清单(收窄前, h), 'listing 只列名单内，**精确等于**（不是"最多一个"）').toEqual(['sk-a'])
      expect(技能描述名(收窄前, h), '工具 description 也收（只收 listing 会是假绿）').toEqual(['sk-a'])
    } finally {
      await h.close()
    }
  })

  it('★ `skills: []` ⇒ 这一轮**没有 skill 工具**（对齐 `mcp: []` 的「资源在、模型面为空」）', async () => {
    const h = await 起服务({
      技能名: ['sk-a', 'sk-b'],
      档文件: [
        档('tools: [read]\nskills: []', '不要技能面', 'none'),
        档('', '全量', 'wide'),
      ],
    })
    try {
      await 请求(h, '/chat', { prompt: 'a', agentProfile: 'wide' })
      expect(h.工具名(0), '阳性前提：不声明时 skill 工具在').toContain('skill')
      const 前 = h.请求体.length
      await 请求(h, '/chat', { prompt: 'b', agentProfile: 'none' })
      expect(h.工具名(前), '`skills: []` ⇒ 工具不注册（也不按档放行）').not.toContain('skill')
      expect(技能清单(前, h), 'listing 也不注入').toEqual([])
      expect(全文(前, h), '整个块都不该出现').not.toContain('[context:skill]')
    } finally {
      await h.close()
    }
  })

  it('★ 档里 skills 点了发现不到的技能 ⇒ 400 且**零 LLM 调用**（消息说清两种成因）', async () => {
    const h = await 起服务({
      技能名: ['sk-a'],
      档文件: [档('tools: [read]\nskills: [sk-a, sk-ghost]', 'x', 'typo')],
    })
    try {
      const res = await 请求(h, '/chat', { prompt: 'a', agentProfile: 'typo' })
      expect(res.status, res.text).toBe(400)
      const 错 = String(res.json.error)
      expect(错, '要点名写错的那个').toContain('sk-ghost')
      expect(错, '要给出实际发现到的（否则只能靠猜）').toContain('发现到：sk-a')
      expect(错, '还要提示"根没读"这种成因——它和名字写错表现一样').toContain('DALUO_SKILL_USER=0')
      expect(h.请求体.length, '拒在装配前，不付一次 LLM 调用').toBe(0)
    } finally {
      await h.close()
    }
  })

  it('★ 切根后读**新根**的档（档不是进程级一份，跟着活动根走）', async () => {
    const 家 = await realpath(await mkdtemp(join(tmpdir(), 'daluo-ap-home-')))
    dirs.push(家)
    const a = await realpath(await mkdtemp(join(家, 'proj-a-')))
    const b = await realpath(await mkdtemp(join(家, 'proj-b-')))
    await mkdir(join(a, '.daluo', 'agents'), { recursive: true })
    await writeFile(join(a, '.daluo', 'agents', 'bug-fix.md'), 档('tools: [read]', 'ROLE_A').text)
    // 工作根落在 tmpdir 下 ⇒ 会被 `tempRoots()` 挡在注册表外，切根根本走不到 —— 把 `$TMPDIR`
    // 指到不存在的路径（`realpathOrUndefined` 会直接跳过），同 `workspace-lifecycle.test.ts`，
    // 不改产品代码。**必须在上面的 mkdtemp 之后设**，否则临时目录建不出来。
    process.env.TMPDIR = join(家, '__no_such_tmp__')
    const h = await 起服务({ cwd: a, home: 家 })
    try {
      await 请求(h, '/chat', { prompt: 'a', agentProfile: 'bug-fix' })
      expect(全文(0, h), 'A 根里能读到档').toContain('ROLE_A')
      const 切B = await 请求(h, '/workspace', { path: b })
      expect(切B.status, 切B.text).toBeLessThan(300)
      const 在B = await 请求(h, '/chat', { prompt: 'b', agentProfile: 'bug-fix' })
      expect(在B.status, 'B 根没有这个档 ⇒ 400，而不是沿用 A 的').toBe(400)
      // 反面：切回 A 立刻又能读到（档跟着活动根走，不是「读过一次就固化」）
      const 切回A = await 请求(h, '/workspace', { path: a })
      expect(切回A.status, 切回A.text).toBeLessThan(300)
      const 在A = h.请求体.length
      await 请求(h, '/chat', { prompt: 'c', agentProfile: 'bug-fix' })
      expect(全文(在A, h), '切回 A 又读到 A 的档').toContain('ROLE_A')
    } finally {
      await h.close()
    }
  })
})
