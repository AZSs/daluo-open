import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { configFilePath, saveUserConfig, userConfigDir } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'

/**
 * `/models` 的「当前模型支不支持图片输入」（2026-11-05 用户裁定）：
 * 发送带图的消息时，Web 用它决定要不要直接提示「本模型不支持图片」。
 *
 * 口径与 CLI 生成 `DALUO_LLM_VISION_MODELS` 同源：**模型级 `vision` > 提供方级 `vision`**，
 * 都没声明 = `false`（fail-closed）。能力位是**模型属性**：同一提供方下可以一个能看图、一个不能。
 */

const dirs: string[] = []
const savedHome = process.env.HOME
const savedUserProfile = process.env.USERPROFILE
afterEach(async () => {
  process.env.HOME = savedHome
  process.env.USERPROFILE = savedUserProfile
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 假上游：`/models` 回三家模型的并集；补全回一句「好」。 */
function fakeUpstream(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = String(input)
    if (url.endsWith('/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'v-model' }, { id: 't-model' }, { id: 'f-model' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    // 真发出去的请求体不看；这里只要补全成功
    void init
    return new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as unknown as typeof fetch
}

interface Handle {
  readonly base: string
  readonly cookie: string
  readonly close: () => Promise<void>
}

async function startServer(): Promise<Handle> {
  const home = await mkdtemp(join(tmpdir(), 'daluo-vision-'))
  dirs.push(home)
  process.env.HOME = home
  process.env.USERPROFILE = home
  await mkdir(join(home, '.config', 'daluo'), { recursive: true })
  await saveUserConfig(configFilePath(userConfigDir(process.env)), {
    providers: [
      // 甲：模型级声明「能看图」
      { id: 'pv-img', name: '视觉', baseUrl: 'https://img.test/v1', apiKey: 'k1', model: 'v-model', models: [{ name: 'v-model', vision: true }] },
      // 乙：模型级声明「不能看图」
      { id: 'pv-txt', name: '文本', baseUrl: 'https://txt.test/v1', apiKey: 'k2', models: [{ name: 't-model', vision: false }] },
      // 丙：只有提供方级兜底 —— 没声明的模型随它「能看图」
      { id: 'pv-fb', name: '兜底', baseUrl: 'https://fb.test/v1', apiKey: 'k3', vision: true, models: [{ name: 'f-model' }] },
      // 丁 / 戊：面板「输入类型」两格写的新位 `inputTypes`（决策 92）——发送闸必须认它
      { id: 'pv-new', name: '新位', baseUrl: 'https://new.test/v1', apiKey: 'k4', models: [{ name: 'n-model', inputTypes: ['text', 'image'] }] },
      { id: 'pv-over', name: '新位覆盖', baseUrl: 'https://over.test/v1', apiKey: 'k5', vision: true, models: [{ name: 'o-model', inputTypes: ['text'] }] },
    ],
    activeProviderId: 'pv-img',
  })
  const llm = new LlmClient({ baseUrl: 'https://img.test/v1', apiKey: 'k1', model: 'v-model' }, fakeUpstream())
  const server = createDaluoServer({ llm, cwd: home, guardian: false })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}

async function get(h: Handle, path: string): Promise<Record<string, unknown>> {
  return (await (await fetch(`${h.base}${path}`, { headers: { cookie: h.cookie } })).json()) as Record<string, unknown>
}

async function post(h: Handle, path: string, body: unknown): Promise<Response> {
  return fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    body: JSON.stringify(body),
  })
}

/** 先建一个会话（`/chat` 一次），/session-model 才有会话可写。 */
async function 建会话(h: Handle, logFile: string): Promise<void> {
  const res = await post(h, '/chat', { prompt: '干活', logFile, sessionId: logFile.replace(/\.jsonl$/u, '') })
  expect(res.status).toBe(200)
  await res.text()
}

describe('/models：当前模型支不支持图片（spec/web-ui.md 模块 16 补丁）', () => {
  it('★ 模型级声明优先：v-model 声明 true ⇒ currentVision:true', async () => {
    const h = await startServer()
    try {
      const catalog = await get(h, '/models')
      expect(catalog.current).toBe('v-model')
      expect(catalog.currentVision, '模型级 vision:true').toBe(true)
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 会话切到 t-model（模型级 false）⇒ currentVision:false', async () => {
    const h = await startServer()
    try {
      await 建会话(h, 'sv.jsonl')
      const switched = await post(h, '/session-model', { session: 'sv.jsonl', model: 't-model' })
      expect(switched.status).toBe(200)
      const catalog = await get(h, '/models?session=sv.jsonl')
      expect(catalog.current, '会话日志里的 model-changed 是真相').toBe('t-model')
      expect(catalog.currentVision, '模型级 vision:false').toBe(false)
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 提供方级兜底：换到 pv-fb 的 f-model，f-model 没有模型级声明 ⇒ 随提供方 vision:true', async () => {
    const h = await startServer()
    try {
      await 建会话(h, 'sf.jsonl')
      // 提供方与模型是**一次选择的两半**（`/session-model` 的 `provider` 分支）：
      // 只换模型名不换提供方时连接还是原来那条，能力位按原来的提供方算——所以这里两半一起给。
      const switched = await post(h, '/session-model', { session: 'sf.jsonl', model: 'f-model', provider: 'pv-fb' })
      expect(switched.status).toBe(200)
      const catalog = await get(h, '/models?session=sf.jsonl')
      expect(catalog.current).toBe('f-model')
      expect(catalog.currentVision, '提供方级 vision:true 兜底').toBe(true)
    } finally {
      await h.close()
    }
  }, 30_000)

  /**
   * 决策 92（2026-12-06）：面板的「输入类型」两格写的是 `inputTypes` 新位。
   * 这一条钉的是**面板勾完就有真效果**——发送闸（`currentVision`）认的正是这一位。
   */
  it('★ 面板写的新位 inputTypes 含 image ⇒ currentVision:true（勾完就能发图）', async () => {
    const h = await startServer()
    try {
      await 建会话(h, 'sn.jsonl')
      const switched = await post(h, '/session-model', { session: 'sn.jsonl', model: 'n-model', provider: 'pv-new' })
      expect(switched.status).toBe(200)
      const catalog = await get(h, '/models?session=sn.jsonl')
      expect(catalog.currentVision, 'inputTypes: ["text","image"]').toBe(true)
    } finally {
      await h.close()
    }
  }, 30_000)

  it('★ 面板把「图片」取消（只剩文本）⇒ 压过提供方的 vision:true，currentVision:false', async () => {
    const h = await startServer()
    try {
      await 建会话(h, 'so.jsonl')
      const switched = await post(h, '/session-model', { session: 'so.jsonl', model: 'o-model', provider: 'pv-over' })
      expect(switched.status).toBe(200)
      const catalog = await get(h, '/models?session=so.jsonl')
      expect(catalog.currentVision, '显式声明赢过提供方兜底').toBe(false)
    } finally {
      await h.close()
    }
  }, 30_000)
})
