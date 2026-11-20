import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { isToolCallPart } from '@daluo/core/internal'
import { loadEvents } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'
import { 有可用POSIX壳 } from '../../core/test/helpers/posix-shell.ts'

/**
 * 页面侧插件行（`spec/plugin-ui.md`）：端点 + **跨层**判据。
 *
 * 最硬的一条是最后那个 `★`：页面里 POST 打开开关之后，**同一个服务进程**跑一次真会话，
 * agent 的 bash 真的被拒——这条同时证明「页面改的值」与「agent 吃到的策略」是**同一份注册表**
 * （server 里按根缓存装配的关键断言；两处各建一份的话，这个用例会绿得毫无意义地失败）。
 */

/** 仓库外的样例插件（`packages/` 之外——「不改源码也能加能力」的判据之一）。 */
const FIXTURE = join(import.meta.dirname, '../../../fixtures/plugins/bash-guard-switch.ts')

const dirs: string[] = []
const savedEnv = new Map<string, string | undefined>()
afterEach(async () => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  savedEnv.clear()
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-ui-'))
  dirs.push(dir)
  return dir
}

/** 把插件配置写进临时目录并挂到进程环境（server 的装配按 `spec/plugin-system.md` 读进程 env）。 */
async function usePlugins(config: unknown): Promise<void> {
  const dir = await tempDir()
  const file = join(dir, 'plugins.ts')
  await writeFile(file, `export default ${JSON.stringify(config)}\n`)
  savedEnv.set('DALUO_PLUGINS_FILE', process.env.DALUO_PLUGINS_FILE)
  process.env.DALUO_PLUGINS_FILE = file
}

/**
 * 假 provider：**按请求体决定**——这一轮还没拿到 bash 的结果就要 bash，拿到了就收尾。
 *
 * 为什么不用"计数发脚本"：一轮 run 里 LLM 调用次数不是固定的（开场/收尾/goal 都可能多来一次），
 * 计数器一错位就会静默地少跑一条工具（第一版正是这样红在这里：第二轮 `[]`）。
 * 按请求体判据则与调用次数无关。
 */
function bashFirstLlm(): LlmClient {
  const impl = (async (_url: string, init?: { body?: unknown }) => {
    const body = String(init?.body ?? '')
    const hasResult = body.includes('"role":"tool"')
    const message = hasResult
      ? { role: 'assistant', content: '看到结果了。' }
      : { role: 'assistant', content: null, tool_calls: [{ id: 'call_bash', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo plugin-ui-probe' }) } }] }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: hasResult ? 'stop' : 'tool_calls', message }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

/** 只回文本的假 provider（端点判据不需要工具）。 */
function fakeLlm(script: Array<{ text?: string }>): LlmClient {
  const impl = (async () => {
    const step = script[0] ?? { text: '好' }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: step.text ?? '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

async function startServer(cwd: string, llm: LlmClient): Promise<{ base: string; cookie: string; close: () => Promise<void> }> {
  const server = createDaluoServer({ llm, cwd, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const get = (h: { base: string; cookie: string }) => fetch(`${h.base}/plugin-ui`, { headers: { cookie: h.cookie } })
const post = (h: { base: string; cookie: string }, body: unknown) =>
  fetch(`${h.base}/plugin-ui`, { method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** 从会话日志里读 bash 的 tool/result（**日志是唯一真相**，不看 reply 自述）。 */
async function bashResults(root: string, logName: string): Promise<string[]> {
  const events = await loadEvents(join(root, '.daluo', 'sessions', logName))
  const names = new Map<string, string>()
  for (const ev of events) {
    if (ev.type !== 'message/assistant') continue
    for (const part of ev.content) if (isToolCallPart(part)) names.set(part.toolCallId, part.toolName)
  }
  const out: string[] = []
  for (const ev of events) {
    if (ev.type !== 'tool/result' || names.get(ev.toolCallId) !== 'bash') continue
    out.push(typeof ev.output === 'string' ? ev.output : JSON.stringify(ev.output))
  }
  return out
}

describe('GET /plugin-ui', () => {
  it('没装插件 → 空表（页面据此整块不画）', async () => {
    // 显式给「空插件配置」：装配的发现顺序会回落到开发者**用户目录**的 plugins.ts,
    // 真装过插件（比如 popo-channel）时这里就不再是「没装插件」。测试必须自己钉住环境（2026-11-20 实测暴露）。
    await usePlugins([])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm([{ text: '好' }]))
    try {
      expect(await (await get(h)).json()).toEqual({ rows: [] })
    } finally {
      await h.close()
    }
  })

  it('装了插件 → 行含 label/kind/value/note（值是**现问插件**要的）', async () => {
    await usePlugins([{ id: 'bash-guard-switch', name: FIXTURE }])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm([{ text: '好' }]))
    try {
      const body = (await (await get(h)).json()) as { rows: Array<Record<string, unknown>> }
      expect(body.rows).toEqual([
        {
          id: 'bash-guard',
          label: '拒绝 bash（插件提供）',
          kind: 'toggle',
          value: false,
          note: '这个开关连着决策点：打开后 agent 的 bash 会被这个插件拒绝',
        },
      ])
    } finally {
      await h.close()
    }
  })

  it('未认证 → 401（不新开免认证面）', async () => {
    const root = await tempDir()
    const h = await startServer(root, fakeLlm([{ text: '好' }]))
    try {
      expect((await fetch(`${h.base}/plugin-ui`)).status).toBe(401)
    } finally {
      await h.close()
    }
  })
})

describe('POST /plugin-ui（服务端为准）', () => {
  it('改值 → 返回**插件给出的**新值，GET 也能看到', async () => {
    await usePlugins([{ id: 'bash-guard-switch', name: FIXTURE }])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm([{ text: '好' }]))
    try {
      const res = await post(h, { id: 'bash-guard', value: true })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ id: 'bash-guard', value: true })
      const rows = ((await (await get(h)).json()) as { rows: Array<{ value: unknown }> }).rows
      expect(rows[0]!.value).toBe(true)
    } finally {
      await h.close()
    }
  })

  it('未知 id → 404；非法值 → 400 并说明；缺 value → 400（都**不当成功**）', async () => {
    await usePlugins([{ id: 'bash-guard-switch', name: FIXTURE }])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm([{ text: '好' }]))
    try {
      expect((await post(h, { id: '没有这行', value: true })).status).toBe(404)
      const bad = await post(h, { id: 'bash-guard', value: 'yes' }) // 字符串冒充布尔：宿主不替插件猜
      expect(bad.status).toBe(400)
      expect(String(((await bad.json()) as { error: string }).error)).toContain('只接受 true / false')
      expect((await post(h, { id: 'bash-guard' })).status).toBe(400)
      expect((await post(h, { value: true })).status).toBe(400)
    } finally {
      await h.close()
    }
  })

  it.skipIf(!有可用POSIX壳())('★ 跨层：页面里打开开关 ⇒ 同一个进程跑的真会话里 bash 被插件拒（关掉则放行）', async () => {
    await usePlugins([{ id: 'bash-guard-switch', name: FIXTURE }])
    const root = await tempDir()
    const h = await startServer(root, bashFirstLlm())
    try {
      // 开关初始是关的 ⇒ bash 真跑
      const run1 = (await (await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '跑一下 bash', logFile: 'run1.jsonl', sessionId: 's1' }),
      })).json()) as { logFile: string }
      const first = await bashResults(root, run1.logFile)
      expect(first.some((t) => t.includes('plugin-ui-probe')), `第一轮应当真跑：${JSON.stringify(first)}`).toBe(true)

      // 页面里把开关打开（这一步就是页面点按钮做的事）
      expect((await post(h, { id: 'bash-guard', value: true })).status).toBe(200)

      const run2 = (await (await fetch(`${h.base}/chat`, {
        method: 'POST', headers: { cookie: h.cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: '再跑一下 bash', logFile: 'run2.jsonl', sessionId: 's2' }),
      })).json()) as { logFile: string }
      const second = await bashResults(root, run2.logFile)
      expect(second.some((t) => t.includes('插件开关：拒绝 bash')), `第二轮应当被拒：${JSON.stringify(second)}`).toBe(true)
      expect(second.some((t) => t.includes('plugin-ui-probe'))).toBe(false)
    } finally {
      await h.close()
    }
  }, 60_000)
})
