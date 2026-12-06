import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import { LlmClient } from '@daluo/core'
import { configFilePath, saveUserConfig } from '@daluo/core/internal'
import { createDaluoServer } from '../src/server.ts'
import { 载体实现源 } from './carrier-source.ts'

/**
 * 模型设置页的服务端面（spec/web-ui.md 决策 64，2026-09-19 用户指定参考图）。
 *
 * 参考图里最有分量的是模型行那个 `1M` 徽章——本文件钉的就是它**有真效果**：
 * 同一提供方下两个模型声明不同窗口，会话切到哪个就用哪个算压缩阈值。
 * 改前提供方级那**一个**窗口在进程装配时定死，两个模型只能共用一个数（猜小 = 每轮白压、猜大 = 撞 400）。
 *
 * 另外两条纪律来自本仓已栽过的坑：①**密钥只写不读**（改前改后都只回尾四位）；
 * ②**关掉的不能被设为当前**（开关一关就该真挡住，否则那开关是装饰）。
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

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-pv64-'))
  dirs.push(dir)
  return dir
}

interface Handle { base: string; cookie: string; close: () => Promise<void> }
async function startServer(cwd: string, configHome: string, env?: Record<string, string | undefined>): Promise<Handle> {
  const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () =>
    new Response(JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch)
  // `env` = 宿主合成的那份（`daluo serve` 交 merged；缺省 process.env）。判据要能把「只写在 .env 里」
  // 的值喂进来——那正是 `envOverride` 之前说错话的场景。
  const server = createDaluoServer({ llm, cwd, guardian: false, configHome, ...(env === undefined ? {} : { env }) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const auth = await fetch(`${base}/auth`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: server.launchToken }),
  })
  const cookie = (auth.headers.get('set-cookie') ?? '').split(';')[0]!
  return { base, cookie, close: async () => { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())) } }
}
async function provider(h: Handle, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/provider`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', cookie: h.cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

describe('模型清单：读得回、密钥只写不读', () => {
  it('★ `models` 与 `enabled` 全量回给页面（密钥之外没有秘密——界面要就地编辑它们）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.config', 'daluo'), { recursive: true })
    await saveUserConfig(configFilePath(join(home, '.config', 'daluo')), {
      providers: [{
        id: 'p1', name: '本地', baseUrl: 'http://127.0.0.1:15721', apiKey: 'sk-secret-abcd',
        models: [
          { name: 'deepseek-flash', contextWindowTokens: '1000000' },
          { name: 'glm-5.3', contextWindowTokens: '128000', enabled: false },
        ],
      }],
      activeProviderId: 'p1',
    })
    const h = await startServer(dir, join(home, '.config', 'daluo'))
    try {
      const res = await provider(h)
      expect(res.status).toBe(200)
      const p = (res.body.providers as Record<string, unknown>[])[0]!
      expect(p['models'], '清单原样回（含顺序）').toEqual([
        { name: 'deepseek-flash', contextWindowTokens: '1000000', enabled: true },
        { name: 'glm-5.3', contextWindowTokens: '128000', enabled: false },
      ])
      expect(p['enabled'], '提供方级开关也回').toBe(true)
      // **密钥只写不读**：全量值一个字都不许出现在响应里
      const 全文 = JSON.stringify(res.body)
      expect(全文, '不许回全量密钥').not.toContain('sk-secret-abcd')
      expect(p['apiKeySet']).toBe(true)
      expect(p['apiKeyHint'], '只给尾四位').toBe('abcd')
    } finally {
      await h.close()
    }
  })

  it('★ 写入：整表替换（增删改排序开关都是同一次 POST）；没给 `models` 就不动它', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    const h = await startServer(dir, cfg)
    try {
      const 建 = await provider(h, { name: '本地', baseUrl: 'http://127.0.0.1:15721', models: [{ name: 'a', contextWindowTokens: '8000' }] })
      expect(建.status).toBe(200)
      const id = (建.body.providers as { id: string }[])[0]!.id

      // 整表替换：加一条、关掉一条、换顺序
      await provider(h, { id, baseUrl: 'http://127.0.0.1:15721', models: [
        { name: 'b', contextWindowTokens: '200000' },
        { name: 'a', contextWindowTokens: '8000', enabled: false },
      ] })
      const 读 = await provider(h)
      expect((读.body.providers as Record<string, unknown>[])[0]!['models']).toEqual([
        { name: 'b', contextWindowTokens: '200000', enabled: true },
        { name: 'a', contextWindowTokens: '8000', enabled: false },
      ])
      // 只改名字（不带 models 键）⇒ 清单**不许被清空**
      await provider(h, { id, name: '改个名', baseUrl: 'http://127.0.0.1:15721' })
      const 再读 = await provider(h)
      expect((再读.body.providers as Record<string, unknown>[])[0]!['models'], '没给 models ⇒ 不动').toHaveLength(2)
      // 坏窗口被丢掉（不是报错、也不是原样存进去）。回给页面的是**统一形状**（缺窗口给空串）
      await provider(h, { id, baseUrl: 'http://127.0.0.1:15721', models: [{ name: 'c', contextWindowTokens: 'abc' }] })
      const 三读 = await provider(h)
      expect((三读.body.providers as Record<string, unknown>[])[0]!['models']).toEqual([
        { name: 'c', contextWindowTokens: '', enabled: true },
      ])
    } finally {
      await h.close()
    }
  })
})

/**
 * 决策 92（2026-12-06 用户报「模型编辑框不支持设置读取图片」）：模型行多了「输入类型」，
 * 落盘位是 `inputTypes`（新位），旧位 `vision` 仍读。这一组钉的是**面板与配置文件之间的往返**——
 * 页面拿到的行里必须带着这些位，否则整表回传时它们会被静默抹掉（那就是这次报障的真身：
 * 用「获取模型」并入清单后，模型级的 `vision` / `charsPerToken` 全没了）。
 */
describe('模型行往返：整表回传不许抹掉输入类型 / 旧位 vision / 每 token 字数', () => {
  it('★ GET /provider 回 `inputTypes` 与旧位 `vision` 与 `charsPerToken`（页面不回就一定会被抹）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    await saveUserConfig(configFilePath(cfg), {
      providers: [{
        id: 'p1', name: '本地', baseUrl: 'http://127.0.0.1:15721',
        models: [
          { name: '看图的', inputTypes: ['text', 'image'] },
          { name: '老配置', vision: true },
          { name: '带字数', charsPerToken: '1.5' },
        ],
      }],
      activeProviderId: 'p1',
    })
    const h = await startServer(dir, cfg)
    try {
      const p = (await provider(h)).body.providers as Record<string, unknown>[]
      expect(p[0]!['models']).toEqual([
        { name: '看图的', contextWindowTokens: '', enabled: true, inputTypes: ['text', 'image'] },
        { name: '老配置', contextWindowTokens: '', enabled: true, vision: true },
        { name: '带字数', contextWindowTokens: '', enabled: true, charsPerToken: '1.5' },
      ])
    } finally {
      await h.close()
    }
  })

  it('★ POST /provider 把读到的那行原样回传 ⇒ 三位都还在（整表替换不该吃掉没编辑的字段）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    await saveUserConfig(configFilePath(cfg), {
      providers: [{
        id: 'p1', name: '本地', baseUrl: 'http://127.0.0.1:15721',
        models: [
          { name: '看图的', inputTypes: ['text', 'image'] },
          { name: '老配置', vision: true },
          { name: '带字数', charsPerToken: '1.5' },
        ],
      }],
      activeProviderId: 'p1',
    })
    const h = await startServer(dir, cfg)
    try {
      const 读 = (await provider(h)).body.providers as Record<string, unknown>[]
      const 行 = 读[0]!['models']
      // 页面「保存」的写法：整表回传（这里是原样）
      const 存 = await provider(h, { id: 'p1', baseUrl: 'http://127.0.0.1:15721', models: 行 })
      expect(存.status).toBe(200)
      // 再从**配置文件**读（不只看响应）：真落盘了才算
      const 落盘 = JSON.parse(await readFile(configFilePath(cfg), 'utf8')) as {
        providers: { models: { name: string; inputTypes?: string[]; vision?: boolean; charsPerToken?: string }[] }[]
      }
      const 模型 = 落盘.providers[0]!.models
      expect(模型.find((m) => m.name === '看图的')?.inputTypes).toEqual(['text', 'image'])
      expect(模型.find((m) => m.name === '老配置')?.vision).toBe(true)
      expect(模型.find((m) => m.name === '带字数')?.charsPerToken).toBe('1.5')
    } finally {
      await h.close()
    }
  })

  it('★ 面板改「输入类型」：只回一行也能写进去，且回读是规范序（文本在前、去重）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    const h = await startServer(dir, cfg)
    try {
      const 建 = await provider(h, { name: '本地', baseUrl: 'http://127.0.0.1:15721', models: [{ name: 'm' }] })
      const id = (建.body.providers as { id: string }[])[0]!.id
      await provider(h, { id, baseUrl: 'http://127.0.0.1:15721', models: [{ name: 'm', inputTypes: ['image', 'text', 'image'] }] })
      const p = (await provider(h)).body.providers as Record<string, unknown>[]
      expect(p[0]!['models']).toEqual([{ name: 'm', contextWindowTokens: '', enabled: true, inputTypes: ['text', 'image'] }])
    } finally {
      await h.close()
    }
  })
})

describe('提供方开关：关掉的不许被设为当前，当前那条不许被关', () => {
  it('★ activate 一条已关闭的 ⇒ 409（开关要真挡住，否则只是装饰）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    const h = await startServer(dir, cfg)
    try {
      await provider(h, { name: 'A', baseUrl: 'https://a/v1' })
      const 两条 = await provider(h, { name: 'B', baseUrl: 'https://b/v1' })
      const list = 两条.body.providers as { id: string; name: string }[]
      const B = list.find((p) => p.name === 'B')!
      // 关掉 B
      expect((await provider(h, { id: B.id, baseUrl: 'https://b/v1', enabled: false })).status).toBe(200)
      const 试切 = await provider(h, { op: 'activate', id: B.id })
      expect(试切.status, '关掉的不能设为当前').toBe(409)
      expect(String(试切.body.error)).toContain('已关闭')
    } finally {
      await h.close()
    }
  })

  it('★ 关掉**当前那条** ⇒ 409（不然「当前是谁」就没有诚实的答案了）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    const h = await startServer(dir, cfg)
    try {
      const 建 = await provider(h, { name: 'A', baseUrl: 'https://a/v1' })
      const id = (建.body.providers as { id: string }[])[0]!.id
      const 关 = await provider(h, { id, baseUrl: 'https://a/v1', enabled: false })
      expect(关.status, '当前在用的那条不许关').toBe(409)
      expect(String(关.body.error)).toContain('先切到别处再关')
    } finally {
      await h.close()
    }
  })
})

describe('每模型窗口真的驱动压缩（本片最承重的一条）', () => {
  it('★ 同一提供方下两个模型声明不同窗口 ⇒ /models 回各自那条（含 declared 清单）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    await saveUserConfig(configFilePath(cfg), {
      providers: [{
        id: 'p1', name: '本地', baseUrl: 'http://127.0.0.1:15721',
        models: [
          { name: 'glm-5.3', contextWindowTokens: '1000000' },
          { name: 'deepseek-flash', contextWindowTokens: '128000' },
          { name: 'secret-model', contextWindowTokens: '64000', enabled: false },
        ],
      }],
      activeProviderId: 'p1',
    })
    const h = await startServer(dir, cfg)
    try {
      const res = await fetch(`${h.base}/models`, { headers: { cookie: h.cookie } })
      // 2026-09-19 翻面：目录改成**按提供方分组**（`groups`），`declared` 也随之变成「**启用**的那些
      // （带窗口）」——关掉的不该出现在那份给选择器画徽章的清单里（组里的 `models` 也已经滤掉了它）。
      const j = (await res.json()) as {
        models: string[]
        declared: { name: string; contextWindowTokens: string }[]
        groups: { id: string; active: boolean; models: { name: string; contextWindowTokens: string }[] }[]
      }
      expect(j.groups, '一条提供方 = 一组').toHaveLength(1)
      expect(j.groups[0]!.active).toBe(true)
      expect(j.groups[0]!.models.map((m) => m.name), '关掉的不进组').toEqual(['glm-5.3', 'deepseek-flash'])
      expect(j.groups[0]!.models[0]!.contextWindowTokens, '窗口跟着模型走（1M 徽章的来源）').toBe('1000000')
      // declared 与「当前那组**启用**的模型」同源（选择器画徽章用它，不必再问一次 /provider）
      expect(j.declared).toEqual([
        { name: 'glm-5.3', contextWindowTokens: '1000000' },
        { name: 'deepseek-flash', contextWindowTokens: '128000' },
      ])
      expect(j.models).toContain('glm-5.3')
      expect(j.models).toContain('deepseek-flash')
    } finally {
      await h.close()
    }
  })

  it('★ `compactBudgetForModel`：按会话当前模型取窗口（真输入跑纯函数）', async () => {
    // 这条是「1M 徽章有真效果」的全部依据。之前的写法只断言了 `windowTokensForModel`
    // （取窗口那一半）——那**证明不了预算真的按它算**，等于把一半接线留在判据之外。
    // 现在把「取窗口 → 算预算」整条链收进 core 的一个纯函数，判据直接拿真输入跑它。
    const { compactBudgetForModel } = await import('@daluo/core')
    const provider = {
      contextWindowTokens: '9999', // 提供方级：**不该赢**
      models: [
        { name: 'big', contextWindowTokens: '1000000' },
        { name: 'off', contextWindowTokens: '500', enabled: false },
      ],
    }
    const fallback = { contextWindowTokens: 128_000, keepMessages: 8 }
    expect(compactBudgetForModel(provider, 'big', fallback).contextWindowTokens, '模型级赢').toBe(1_000_000)
    expect(compactBudgetForModel(provider, '没说过的模型', fallback).contextWindowTokens, '落到提供方级').toBe(9999)
    expect(compactBudgetForModel(provider, 'off', fallback).contextWindowTokens, '关掉的模型不算数').toBe(9999)
    expect(compactBudgetForModel(provider, 'big', fallback).keepMessages, '没设 env 时保留窗口数不变').toBe(8)
    expect(compactBudgetForModel(undefined, 'big', fallback), '没有提供方 ⇒ 原样回落').toEqual(fallback)
    expect(compactBudgetForModel({ contextWindowTokens: '乱写' }, 'm', fallback), '坏值回落（不抛、不猜）').toEqual(fallback)
    expect(compactBudgetForModel({ contextWindowTokens: '0' }, 'm', fallback), '0 也不认').toEqual(fallback)
    // env 能覆盖保留窗口数（那条链照旧走 sessionCompactBudget）
    expect(compactBudgetForModel(provider, 'big', fallback, { DALUO_SESSION_KEEP_MESSAGES: '12' }).keepMessages).toBe(12)
    // ★ 刀28：按模型重算**只覆盖窗口与保留条数**，其余旋钮（`keepTokens` / `enableLlmSummary`）跟着
    // fallback 一起带过去。改前这里是**新造一个两字段的对象** ⇒ 装配时那份里带的旋钮在
    // 「客户声明了窗口」这条**正常路径**上被静默洗掉（web 入口的 `DALUO_SESSION_LLM_SUMMARY` 等于没接）。
    const 带旋钮 = { contextWindowTokens: 128_000, keepMessages: 8, keepTokens: 5_000, enableLlmSummary: true }
    expect(compactBudgetForModel(provider, 'big', 带旋钮), '换窗口不该把别的旋钮洗掉').toEqual({
      ...带旋钮,
      contextWindowTokens: 1_000_000,
    })
    expect(compactBudgetForModel(provider, 'big', 带旋钮, { DALUO_SESSION_KEEP_MESSAGES: '12' })).toEqual({
      ...带旋钮,
      contextWindowTokens: 1_000_000,
      keepMessages: 12,
    })
  })

  it('★ 接线：run 装配处用**它**算预算（不是装配时那份常量）', async () => {
    // 纯函数对了，还得真的接在跑的那条路上——否则「模型级窗口」只是个算得出来却没人用的数。
    const src = 载体实现源()
    // 形状（供方配置先取一次、再按**会话当前模型**算）在 2026-10-14 的 `G5-57` 里改过一处：
    // 那次把 `await activeProviderCfg()` 提成局部 `提供方`（子运行也要用同一份），**判据的意图不变** ——
    // 仍然钉「算预算用的是会话当前模型，而不是装配期那份常量」。
    // 2026-11-12 又改了一处：env 那一槽从字面 `process.env` 换成本地 `配置env`（`opts.env ?? process.env`，
    // 配置面 env 走宿主那份——见 `spec/web-transport.md` §8）。所以那一槽只判「是个标识符」，
    // 判据钉住的仍是「同一行里 chosenModel 与 compact 一起算」这层意图，而不是某个字面量。
    expect(src, '按模型算预算').toMatch(/compactBudgetForModel\([^)]*chosenModel, (?:deps\.)?compact, [^,)]+\)/)
    // 且这个结果**真的喂给了 runner**（改前是那个装配期常量 compact）
    expect(src, '喂给 runner 的是按模型算出来的那份').toContain('compact: 本run预算,')
    // 2026-11-13 再改一处：agent 装配档（`spec/agent-profiles.md`）的 `model`。判据的意图没变，而且更紧：
    // ①会话模型 + **它的来源**（session / settings / client）由那一次 `modelFor` 给出；
    // ②这一轮真正用的模型由它派生：**来源是 session 时压过档**（`/session-model` 不许被档静默作废），
    //   否则档 > 会话（档 > 设置缺省 > 客户端自带）；
    // ③预算按「这一轮真正用的模型」算（`chosenModel` 就是那个最终值，不是会话模型本身）。
    expect(src, '会话模型与它的来源来自会话日志').toMatch(
      /const \{ model: 会话model, source: 模型来源 \} = await (?:deps\.)?modelFor\(logFile\)/,
    )
    expect(src, '档模型 inherit 归一').toMatch(
      /const 档模型 = 档\?\.model !== undefined && 档\.model !== 'inherit' \? 档\.model : undefined/,
    )
    expect(src, '优先级：会话内显式切换 > 档（源的判断与取值同一行）').toMatch(
      /const chosenModel = 模型来源 === 'session' \? 会话model : 档模型 \?\? 会话model/,
    )
    expect(src, '预算与最终模型在同一处').toMatch(/const chosenModel = [^\n]*[\s\S]{0,600}compactBudgetForModel/)
  })

  it('★ envOverride 报的是宿主那份 env（serve 下凭证来自 .env，页面不许说「无覆盖」）', async () => {
    // 页面把它渲染成「环境变量覆盖：无/xxx」（`SettingsPage.tsx` 两处消费）。改前这里读 `process.env`：
    // serve 部署下凭证来自 `.env`（经 merged 生效），`process.env.DALUO_LLM_API_KEY` 是空的
    // ⇒ 页面报「无覆盖」，用户据此以为改 UI 能生效，下一轮读的还是 `.env` 那份。
    // 同一段代码里已经有 `projectDotenv`（`.env` 在不在）——两处说的必须是同一件事。
    const dir = await tempDir()
    const cfg = join(dir, 'home')
    await mkdir(cfg, { recursive: true })
    const 原 = process.env.DALUO_LLM_API_KEY
    delete process.env.DALUO_LLM_API_KEY
    try {
      const 有 = await startServer(dir, cfg, { DALUO_LLM_API_KEY: 'sk-from-dotenv-abcdef' })
      try {
        expect(
          (await provider(有)).body.envOverride,
          '宿主 env 里有这个键 ⇒ 页面必须说「环境变量覆盖：DALUO_LLM_API_KEY」',
        ).toContain('DALUO_LLM_API_KEY')
      } finally {
        await 有.close()
      }
      // 阴性对照：宿主 env 里没有 ⇒ 空（否则上面那条可能只是「每轮都报」的恒真）
      const 无 = await startServer(dir, cfg, {})
      try {
        expect((await provider(无)).body.envOverride, '不配就在，说明读的不是宿主那份').toEqual([])
      } finally {
        await 无.close()
      }
    } finally {
      if (原 === undefined) delete process.env.DALUO_LLM_API_KEY
      else process.env.DALUO_LLM_API_KEY = 原
    }
  })

  it('★ 落盘：模型级与提供方级各存各的（互不覆盖）', async () => {
    const dir = await tempDir()
    const home = join(dir, 'home')
    const cfg = join(home, '.config', 'daluo')
    await mkdir(cfg, { recursive: true })
    await saveUserConfig(configFilePath(cfg), {
      providers: [{
        id: 'p1', name: '本地', baseUrl: 'http://127.0.0.1:15721',
        contextWindowTokens: '9999',
        models: [{ name: 'big', contextWindowTokens: '1000000' }],
      }],
      activeProviderId: 'p1',
    })
    const h = await startServer(dir, cfg)
    try {
      const 原文 = JSON.parse(await readFile(configFilePath(cfg), 'utf8')) as { providers: { contextWindowTokens: string; models: { contextWindowTokens: string }[] }[] }
      expect(原文.providers[0]!.contextWindowTokens).toBe('9999')
      expect(原文.providers[0]!.models[0]!.contextWindowTokens).toBe('1000000')
      // 真起服务读回的窗口归属（与 run 装配处用的是同一对函数）
      const { loadUserConfig, activeProvider, windowTokensForModel } = await import('@daluo/core/internal')
      const user = await loadUserConfig(configFilePath(cfg))
      expect(windowTokensForModel(activeProvider(user), 'big')).toBe('1000000')
      expect(windowTokensForModel(activeProvider(user), '别的模型'), '没命中模型级 → 提供方级').toBe('9999')
    } finally {
      await h.close()
    }
  })

  /**
   * **取值链分叉**（2026-12-02 下游审查 issue #10，`postmortem/0017-repro-issue8-10-before.txt`）：
   * provider 路由的 `projectRoot` 曾是 `opts.cwd ?? process.cwd()`——跳过了「记住的工作区」那一档，
   * 而其余全部路由走 `activeRoot`。不传 cwd、设置里记着项目时，会话/文件/git 全在记着的那个根，
   * 唯独设置页认为项目根是进程 cwd：页面说「没有 .env」，而跑着的那份正读着它。
   * 同一个旋钮两个入口两套待遇——与 planMode / sessionCompactBudget / skillRoots 是同一个形状。
   */
  it('★ `projectDotenv` 与其余路由同源：看的是**当前活动根**（设置里记的工作区），不是 process.cwd()', async () => {
    const dir = await tempDir()
    const cfg = join(dir, 'cfg')
    await mkdir(cfg, { recursive: true })
    const 同源 = async (记着的: string): Promise<void> => {
      await writeFile(join(cfg, 'settings.json'), JSON.stringify({ values: { 'workspace.activeRoot': 记着的 } }))
      const llm = new LlmClient({ baseUrl: 'https://x/v1', apiKey: 'k', model: 'm' }, (async () => new Response(
        JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch)
      const server = createDaluoServer({ llm, guardian: false, configHome: cfg }) // **不传 cwd** ⇒ 走「记住的工作区」
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
      const headers = { authorization: `Bearer ${server.launchToken}` }
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      try {
        const 根 = ((await (await fetch(`${base}/workspace`, { headers })).json()) as { root: string }).root
        const 页 = (await (await fetch(`${base}/provider`, { headers })).json()) as { projectDotenv: boolean }
        expect(根, '服务实际在用的根 = 设置里记的那个').toBe(记着的)
        expect(页.projectDotenv, 'provider 页报的必须与跑着的那一份同源').toBe(existsSync(join(根, '.env')))
      } finally {
        server.closeAllConnections()
        await new Promise<void>((r) => server.close(() => r()))
      }
    }
    // 两个方向都钉（哪一台机器上至少有一个方向能区分修前修后）：记着的根**有** .env ⇒ true
    // （修前看 process.cwd()：仓根没有 .env ⇒ 报 false）；记着的根**没有** .env ⇒ false
    // （修前在「仓根恰好有本地 .env」的机器上会误报 true）。
    const 有 = join(dir, 'has-dotenv')
    await mkdir(有, { recursive: true })
    await writeFile(join(有, '.env'), 'DALUO_LLM_MODEL=from-remembered-dotenv\n')
    await 同源(有)
    const 没有 = join(dir, 'no-dotenv')
    await mkdir(没有, { recursive: true })
    await 同源(没有)
  })
})
