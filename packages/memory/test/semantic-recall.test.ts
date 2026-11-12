import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AUTHORIZATION_SETTING_KEY, globalSettingsFile } from '@daluo/core/internal'

import { MemoryLog, USER_ORIGIN } from '../src/memory.ts'
import { restoreMemoryStores, type SemanticRecallProvider } from '../src/restore.ts'
import { createSemanticRecall } from '../src/semantic-recall.ts'
import type { SemanticRecallLayer, Vectorizer } from '../src/semantic-recall.ts'

/**
 * 语义召回层（第 3 刀）：同步 `rank` + 异步 `prefetch` 的分工、失败冷却、索引重建，
 * 以及**接进 `MemoryLog` 后过滤语义不能漂移**（这是最要紧的一条：语义通道若自建候选池，
 * 被取代/他人格的条目会从这条路径静默漏回注入面）。
 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 可编排的假向量器：文本→固定向量；记录每批入参（用来断言「冷却期一次网络都没打」）。 */
function 假向量器(表: Record<string, readonly number[]>) {
  const 批: string[][] = []
  const embed = vi.fn(async (texts: readonly string[]) => {
    批.push([...texts])
    return texts.map((t) => 表[t] ?? [0.001, 0.001])
  })
  return { embed, 批 } satisfies Vectorizer & { 批: string[][] }
}

async function 等(条件: () => boolean, 描述: string): Promise<void> {
  await vi.waitFor(() => {
    if (!条件()) throw new Error(`等待超时：${描述}`)
  }, { timeout: 2_000 })
}

async function 临时记忆(条目: readonly { key: string; content: string }[]): Promise<MemoryLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-semantic-'))
  dirs.push(dir)
  const file = join(dir, 'memory.jsonl')
  await writeFile(file, JSON.stringify({ $daluoFormat: 1 }) + '\n')
  const log = await MemoryLog.restore(file)
  for (const e of 条目) await log.remember({ key: e.key, content: e.content, origin: USER_ORIGIN })
  return log
}

describe('createSemanticRecall：同步 rank 与异步 prefetch 的分工', () => {
  it('★ 冷启动时 rank 给不出序（= 调用方退回词法），预取就绪后才按余弦出序', async () => {
    const 嵌入 = 假向量器({ 甲记忆: [1, 0], 乙记忆: [0, 1], 问甲: [0.9, 0.1] })
    const 层 = createSemanticRecall({ embed: 嵌入 })
    const 候选 = [{ key: 'a', content: '甲记忆' }, { key: 'b', content: '乙记忆' }]

    // 冷启动：一条向量都没有 —— 给不出序，调用方原样退回词法（这是默认路径，不是异常）
    expect(层.rank('问甲', 候选)).toBeUndefined()

    层.prefetch('问甲', 候选)
    await 等(() => 层.status().indexed === 2 && 层.status().queries === 1, '索引与 query 就绪')

    expect(层.rank('问甲', 候选)).toEqual(['a', 'b'])
  })

  it('rank 会顺手触发预取：同一 query 第二次调用就能出序（不需要外部再调 prefetch）', async () => {
    const 嵌入 = 假向量器({ 甲记忆: [1, 0], 乙记忆: [0, 1], 问乙: [0.1, 0.9] })
    const 层 = createSemanticRecall({ embed: 嵌入 })
    const 候选 = [{ key: 'a', content: '甲记忆' }, { key: 'b', content: '乙记忆' }]

    expect(层.rank('问乙', 候选)).toBeUndefined()
    await 等(() => 层.status().ready, '就绪')
    expect(层.rank('问乙', 候选)).toEqual(['b', 'a'])
  })
})

describe('createSemanticRecall：失败降级', () => {
  it('★ embed 抛错 → 进冷却：冷却期内 rank 恒 undefined 且一次网络都不再打', async () => {
    let 时钟 = 0
    const 嵌入 = { embed: vi.fn(async () => {
      throw new Error('ollama 挂了')
    }) }
    const 层 = createSemanticRecall({ embed: 嵌入, cooldownMs: 1_000, now: () => 时钟 })
    const 候选 = [{ key: 'a', content: '甲' }]

    层.prefetch('问', 候选)
    await 等(() => 层.status().failures > 0, '记下失败')
    expect(层.status().cooling).toBe(true)

    const 已打 = 嵌入.embed.mock.calls.length
    expect(层.rank('问', 候选)).toBeUndefined()
    层.prefetch('另一个问', 候选)
    await 等(() => 层.status().cooling, '冷却中')
    expect(嵌入.embed.mock.calls.length).toBe(已打) // 冷却期零请求（否则每轮都付一次连接超时）

    时钟 = 2_000 // 冷却过期
    expect(层.status().cooling).toBe(false)
  })
})

describe('createSemanticRecall：索引与正文的一致性', () => {
  it('★ 事实正文变了要重建 —— 旧 key 不能拿旧向量顶（记忆会被 supersede 改写）', async () => {
    const 嵌入 = 假向量器({ 旧正文: [1, 0], 新正文: [0, 1], 问: [0.1, 0.9] })
    const 层 = createSemanticRecall({ embed: 嵌入 })

    层.prefetch('问', [{ key: 'a', content: '旧正文' }])
    await 等(() => 层.status().ready, '旧正文就绪')
    expect(层.rank('问', [{ key: 'a', content: '旧正文' }])).toEqual(['a'])

    // 正文改写后：新正文还没向量 ⇒ 本轮退回词法，后台重建
    expect(层.rank('问', [{ key: 'a', content: '新正文' }])).toBeUndefined()
    await 等(() => 嵌入.批.flat().includes('新正文'), '重建已发出')
    await 等(() => 层.rank('问', [{ key: 'a', content: '新正文' }]) !== undefined, '重建完成')
  })
})

describe('接进 MemoryLog：过滤语义不漂移', () => {
  it('★ 不 attach 时与纯词法逐字一致；attach 后走向量序（返回全部候选的全序）', async () => {
    const log = await 临时记忆([{ key: 'a', content: '甲记忆' }, { key: 'b', content: '乙记忆' }])
    const 词法 = log.recallRanked('甲')
    expect(词法.map((f) => f.key)).toEqual(['a']) // 基线：词法只返回词面命中的

    const 层 = createSemanticRecall({ embed: 假向量器({ 甲记忆: [1, 0], 乙记忆: [0, 1], 甲: [0.9, 0.1] }) })
    log.attachSemanticRecall(层)
    log.prefetchRecall('甲')
    await 等(() => 层.status().ready, '就绪')

    // 语义通道返回的是「全候选的序」（含词面不命中的 b）——节流交给调用方的注入上限
    expect(log.recallRanked('甲').map((f) => f.key)).toEqual(['a', 'b'])

    log.attachSemanticRecall(undefined) // 卸掉 = 回到纯词法
    expect(log.recallRanked('甲').map((f) => f.key)).toEqual(['a'])
  })

  it('★ 语义通道只从 recallCandidates 的池里取：已失效的条目不会从这条路径漏回注入面', async () => {
    const log = await 临时记忆([{ key: 'a', content: '甲记忆' }, { key: 'b', content: '乙记忆' }])
    await log.forget({ key: 'b', reason: 'forgotten' })

    const 层 = createSemanticRecall({ embed: 假向量器({ 甲记忆: [1, 0], 乙记忆: [0, 1], 乙: [0.1, 0.9] }) })
    log.attachSemanticRecall(层)
    log.prefetchRecall('乙')
    await 等(() => 层.status().ready, '就绪')

    // 词面明明命中 b（「乙记忆」），但 b 已失效 ⇒ 不在候选池，语义通道也捞不回来。
    // 注意语义通道会返回**全部候选的全序**（这里只剩 a，即便它与 query 毫不相关）——
    // 无阈值是刻意设计（见 semantic-recall.ts 头注），节流靠调用方的注入上限。
    expect(log.recallRanked('乙').map((f) => f.key)).not.toContain('b')
    // 显式 includeHistory 才看得到历史
    expect(log.recallRanked('乙', undefined, true).map((f) => f.key)).toContain('b')
  })
})

describe('装配点：只缓存索引、不缓存 store（server 面修复的边界判据）', () => {
  it('★ 同一个 provider ⇒ 索引跨请求存活；但授权账本每次重读（撤销立刻生效）', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daluo-semantic-wire-'))
    dirs.push(dir)
    const 旧 = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = join(dir, 'config')
    try {
      await mkdir(join(dir, 'config'), { recursive: true })
      const settingsFile = globalSettingsFile()
      // 守卫：写到临时目录之外就当场炸（沿用 authorization.test.ts 那条防事故的断言）
      expect(settingsFile.startsWith(dir), `设置文件必须落在临时目录里，实际：${settingsFile}`).toBe(true)

      // 模拟 server 侧的「按进程缓存一层」——这就是 tool-assembly.ts 里那份 provider 的形状
      const 层池: { projects?: SemanticRecallLayer; global?: SemanticRecallLayer } = {}
      const provider: SemanticRecallProvider = (scope) => {
        const 已有 = 层池[scope]
        if (已有 !== undefined) return 已有
        const 新 = createSemanticRecall({ embed: 假向量器({ 甲记忆: [1, 0], 乙记忆: [0, 1], 问: [0.9, 0.1] }) })
        层池[scope] = 新
        return 新
      }

      // 第一个请求
      const 一 = await restoreMemoryStores(dir, provider)
      await 一.projects.remember({ key: 'a', content: '甲记忆', origin: USER_ORIGIN })
      await 一.projects.remember({ key: 'b', content: '乙记忆', origin: USER_ORIGIN })
      一.projects.prefetchRecall('问')
      await 等(() => 层池.projects?.status().ready === true, '索引就绪')

      // 第二个请求：新 MemoryLog，同一份索引
      const 二 = await restoreMemoryStores(dir, provider)
      expect(二.projects).not.toBe(一.projects) // store 每次都重建（新鲜度靠它）
      // 没有重新预取就能直接出语义序 ⇒ 索引真的活过了请求边界。
      // 若 provider 每次新建层（= 修复前的行为），这里会退回词法，「问」与两条正文零重叠 ⇒ []
      expect(二.projects.recallRanked('问').map((f) => f.key)).toEqual(['a', 'b'])

      // 授权必须**每次重读**：这是「不能连 MemoryLog 一起缓存」的理由的可执行版本
      await writeFile(settingsFile, JSON.stringify({
        version: 1,
        values: {
          [AUTHORIZATION_SETTING_KEY]: {
            [`memory:project:${dir}`]: { decision: 'deny', at: '2026-11-12T00:00:00.000Z', scope: 'persistent', source: { kind: 'cli' }, reason: '撤销' },
          },
        },
      }))
      const 三 = await restoreMemoryStores(dir, provider)
      expect(三.authorization?.('projects').allowed).toBe(false)
    } finally {
      if (旧 === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = 旧
    }
  })
})
