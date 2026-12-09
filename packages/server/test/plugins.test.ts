import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { isToolCallPart, loadEvents } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * 模块 11「插件」页（`spec/web-ui.md` 模块 11 + `spec/plugin-system.md` 演进节）：
 * ①列表读的是**当前这次装配**（与 agent 吃到的是同一份），内置 / 注册表标 `locked:true`；
 * ②启停只动**用户插件**：内置 / 注册表直调也 403（不是把开关藏起来就完事）；
 * ③**立即生效**：写设置 + 弃旧装配 ⇒ 下一条消息重新装配（不重启 serve）——这条必须在同一进程里
 *   真跑一轮会话证明，否则绿得毫无意义。
 */

const FIXTURE = join(import.meta.dirname, '../../../fixtures/plugins/bash-guard-switch.ts')
const CLIENT_DEMO = join(import.meta.dirname, '../../../fixtures/plugins/client-demo.ts')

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
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plugins-page-'))
  dirs.push(dir)
  return dir
}

async function usePlugins(config: unknown): Promise<void> {
  const dir = await tempDir()
  const file = join(dir, 'plugins.ts')
  await writeFile(file, `export default ${JSON.stringify(config)}\n`)
  savedEnv.set('DALUO_PLUGINS_FILE', process.env.DALUO_PLUGINS_FILE)
  process.env.DALUO_PLUGINS_FILE = file
}

/** 假 provider：这一轮还没拿到 bash 结果就要 bash，拿到了就收尾（同 plugin-ui 判据的先例）。 */
function bashFirstLlm(): LlmClient {
  const impl = (async (_url: string, init?: { body?: unknown }) => {
    const body = String(init?.body ?? '')
    const hasResult = body.includes('"role":"tool"')
    const message = hasResult
      ? { role: 'assistant', content: '看到结果了。' }
      : { role: 'assistant', content: null, tool_calls: [{ id: 'call_bash', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo plugins-page-probe' }) } }] }
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: hasResult ? 'stop' : 'tool_calls', message }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

function fakeLlm(): LlmClient {
  const impl = (async () => new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch
  return new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, impl)
}

interface 服务 {
  readonly base: string
  readonly cookie: string
  readonly configHome: string
  readonly cwd: string
  readonly close: () => Promise<void>
}

async function startServer(cwd: string, llm: LlmClient, configHome: string): Promise<服务> {
  const server = createDaluoServer({ llm, cwd, configHome, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, configHome, cwd, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

const 头 = (h: 服务) => ({ cookie: h.cookie })
const GET插件 = async (h: 服务): Promise<Record<string, unknown>> =>
  (await (await fetch(`${h.base}/plugins`, { headers: 头(h) })).json()) as Record<string, unknown>
const 点开关 = (h: 服务, body: unknown): Promise<Response> =>
  fetch(`${h.base}/plugins/toggle`, { method: 'POST', headers: { ...头(h), 'content-type': 'application/json' }, body: JSON.stringify(body) })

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

async function 跑一轮(h: 服务, tag: string): Promise<string[]> {
  const res = await fetch(`${h.base}/chat`, {
    method: 'POST', headers: { ...头(h), 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: `跑一下 bash ${tag}`, logFile: `${tag}.jsonl`, sessionId: tag }),
  })
  const run = (await res.json()) as { logFile: string; error?: string }
  if (run.error !== undefined) throw new Error(`chat 失败：${String(res.status)} ${run.error}`)
  return bashResults(h.cwd, run.logFile)
}

interface 卡片 { id: string; kind: string; locked: boolean; state: string; title: string; description: string }

describe('GET /plugins', () => {
  it('没装用户插件：内置 / 注册表都在、全部 locked、user 为空（页面画「没有配置用户插件」）', async () => {
    // 显式给「空插件配置」：发现顺序会回落到开发者用户目录的 plugins.ts；真装过插件时这条前提就不成立
    // （2026-11-20 装 popo-channel 后实测暴露）。测试自己钉住环境，别依赖机器状态。
    await usePlugins([])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm(), await tempDir())
    try {
      const body = await GET插件(h)
      expect(body.ok).toBe(true)
      const builtin = body.builtin as 卡片[]
      const ids = builtin.map((c) => c.id)
      expect(ids).toContain('plugin-ui')
      expect(ids).toContain('policy')
      expect(builtin.every((c) => c.locked)).toBe(true)
      expect(builtin.some((c) => c.kind === 'registry')).toBe(true)
      expect(builtin.some((c) => c.kind === 'builtin' && c.state === 'active')).toBe(true)
      expect(body.user).toEqual([])
      expect(body.counts).toMatchObject({ failed: 0, pending: 0, disabled: 0 })
    } finally {
      await h.close()
    }
  })

  it('用户插件：卡片带 id/来源/可停用（locked:false），贡献面按插件 id 同名归因', async () => {
    await usePlugins([{ id: 'guard', name: FIXTURE }])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm(), await tempDir())
    try {
      const body = await GET插件(h)
      const user = body.user as 卡片[]
      expect(user).toHaveLength(1)
      expect(user[0]!.id).toBe('guard')
      expect(user[0]!.locked).toBe(false)
      expect(user[0]!.state).toBe('active')
      const sources = body.sources as string[]
      expect(sources.length).toBe(1)
    } finally {
      await h.close()
    }
  })

  it('装载失败：ok:false + loader 原话行（不显示空列表、不吞原因）', async () => {
    await usePlugins([{ id: 'broken', name: './no-such-plugin.ts' }])
    const root = await tempDir()
    const h = await startServer(root, fakeLlm(), await tempDir())
    try {
      const body = await GET插件(h)
      expect(body.ok).toBe(false)
      expect(String(body.error)).toContain('broken')
      const rows = body.rows as Array<{ id: string; state: string; detail?: string }>
      expect(rows.find((r) => r.id === 'broken')?.state).toBe('failed')
      expect(rows.find((r) => r.id === 'broken')?.detail).toContain('import 失败')
    } finally {
      await h.close()
    }
  })
})

describe('POST /plugins/toggle', () => {
  it('★ 内置 / 注册表：直调也 403（内置插件不允许停止），设置文件不被写', async () => {
    const root = await tempDir()
    const configHome = await tempDir()
    const h = await startServer(root, fakeLlm(), configHome)
    try {
      for (const id of ['policy', 'plugin-ui', 'plugin-tools', 'plugin-page']) {
        const res = await 点开关(h, { id, enabled: false })
        expect(res.status, `${id} 应 403`).toBe(403)
        const body = (await res.json()) as { code: string; error: string }
        expect(body.code).toBe('forbidden')
        expect(body.error).toContain('内置插件不允许停止')
      }
      const settings = JSON.parse(await readFile(join(configHome, 'settings.json'), 'utf8').catch(() => '{"values":{}}')) as { values: Record<string, unknown> }
      expect(settings.values['plugins.disabled']).toBeUndefined()
    } finally {
      await h.close()
    }
  })

  it('未知 id → 404；缺 enabled → 400（都不当成功）', async () => {
    const root = await tempDir()
    const h = await startServer(root, fakeLlm(), await tempDir())
    try {
      expect((await 点开关(h, { id: 'nope', enabled: true })).status).toBe(404)
      expect((await 点开关(h, { id: 'policy' })).status).toBe(400)
      expect((await 点开关(h, {})).status).toBe(400)
    } finally {
      await h.close()
    }
  })

  it('★ 立即生效（不重启）：停用用户插件 ⇒ 下一条消息它真的不装（旧装配被弃掉）；再开回来又装上', async () => {
    await usePlugins([{ id: 'guard', name: FIXTURE }])
    const root = await tempDir()
    const configHome = await tempDir()
    const h = await startServer(root, bashFirstLlm(), configHome)
    try {
      // 先把插件自带的开关打开 ⇒ 同一个进程里 bash 被插件拒（证明它真的装上了、也真的有行为）
      const on = await fetch(`${h.base}/plugin-ui`, {
        method: 'POST', headers: { ...头(h), 'content-type': 'application/json' }, body: JSON.stringify({ id: 'bash-guard', value: true }),
      })
      expect(on.status).toBe(200)
      const 第一轮 = await 跑一轮(h, 'run1')
      expect(第一轮.some((t) => t.includes('插件开关：拒绝 bash')), `第一轮应被拒：${JSON.stringify(第一轮)}`).toBe(true)

      // 页面点「停用」⇒ 只写设置 + 弃旧装配
      expect((await 点开关(h, { id: 'guard', enabled: false })).status).toBe(200)
      const 设置 = JSON.parse(await readFile(join(configHome, 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
      expect(设置.values['plugins.disabled']).toEqual(['guard'])

      // 同一条 serve：这一轮 bash 真跑（插件已不装配；如果旧装配没被弃，这里会继续被拒）
      const 第二轮 = await 跑一轮(h, 'run2')
      expect(第二轮.some((t) => t.includes('plugins-page-probe')), `停用后应当放行：${JSON.stringify(第二轮)}`).toBe(true)

      const 卡片 = await GET插件(h)
      const guard = (卡片.user as 卡片[]).find((c) => c.id === 'guard')!
      expect(guard.state).toBe('disabled')

      // 再打开：重新装回来、开关值回到缺省（false）⇒ 下一轮 bash 又跑
      expect((await 点开关(h, { id: 'guard', enabled: true })).status).toBe(200)
      const 第三轮 = await 跑一轮(h, 'run3')
      expect(第三轮.some((t) => t.includes('plugins-page-probe')), `重新启用后应放行：${JSON.stringify(第三轮)}`).toBe(true)
      const 重开 = await GET插件(h)
      expect((重开.user as 卡片[]).find((c) => c.id === 'guard')!.state).toBe('active')
    } finally {
      await h.close()
    }
  }, 90_000)

  it('★ #148 并发停用两个不同用户插件：两次修改都必须保留', async () => {
    await usePlugins([
      { id: 'one', name: FIXTURE },
      { id: 'two', name: CLIENT_DEMO },
    ])
    const root = await tempDir()
    const configHome = await tempDir()
    const h = await startServer(root, fakeLlm(), configHome)
    try {
      const [甲, 乙] = await Promise.all([
        点开关(h, { id: 'one', enabled: false }),
        点开关(h, { id: 'two', enabled: false }),
      ])
      expect(甲.status).toBe(200)
      expect(乙.status).toBe(200)
      const 体甲 = (await 甲.json()) as { disabled: string[] }
      const 体乙 = (await 乙.json()) as { disabled: string[] }
      expect(体甲.disabled).toContain('one')
      expect(体乙.disabled).toContain('two')
      expect(new Set([...体甲.disabled, ...体乙.disabled])).toEqual(new Set(['one', 'two']))

      const 设置 = JSON.parse(await readFile(join(configHome, 'settings.json'), 'utf8')) as { values: Record<string, unknown> }
      expect(new Set(设置.values['plugins.disabled'] as string[])).toEqual(new Set(['one', 'two']))

      const 卡片 = await GET插件(h)
      const 用户 = 卡片.user as 卡片[]
      expect(用户.find((c) => c.id === 'one')?.state).toBe('disabled')
      expect(用户.find((c) => c.id === 'two')?.state).toBe('disabled')
    } finally {
      await h.close()
    }
  }, 60_000)

  it('未认证 → 401（不新开免认证面）', async () => {
    const root = await tempDir()
    const h = await startServer(root, fakeLlm(), await tempDir())
    try {
      expect((await fetch(`${h.base}/plugins`)).status).toBe(401)
      expect((await fetch(`${h.base}/plugins/toggle`, { method: 'POST' })).status).toBe(401)
    } finally {
      await h.close()
    }
  })
})
