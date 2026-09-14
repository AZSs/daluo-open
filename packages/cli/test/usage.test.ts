import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import { usageForDir, usageForLog } from '../src/usage.ts'

/**
 * `daluo usage`（spec/session-event.md 演进节）：usage 落盘后的**读侧消费者**——
 * 没有它，落盘的 usage 就是死字段（本仓有 `Tool.timeoutMs` 的前车之鉴）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-usage-cli-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一个含两轮 assistant 的会话日志（一轮有 usage、一轮没有 → 验「无账轮」也如实报）。 */
async function seedLog(file: string, usage?: { promptTokens: number; completionTokens: number; cachedTokens?: number; reasoningTokens?: number }): Promise<void> {
  const log = await EventLog.create(file)
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-09-14T00:00:00.000Z', type: 'session/created' })
  await log.append({ sessionId: 's1', seq: 2, ts: '2026-09-14T00:00:01.000Z', type: 'message/user', content: 'hi' })
  await log.append({
    sessionId: 's1', seq: 3, ts: '2026-09-14T00:00:02.000Z', type: 'message/assistant',
    content: [{ type: 'text', text: 'a' }], ...(usage ? { usage } : {}),
  })
  await log.append({
    sessionId: 's1', seq: 4, ts: '2026-09-14T00:00:03.000Z', type: 'message/assistant',
    content: [{ type: 'text', text: 'b' }],
  })
}

describe('usageForLog / usageForDir', () => {
  it('★ 单文件：合计 prompt/completion，并如实报「有账轮数 / 总轮数」', async () => {
    const dir = await tempDir()
    const file = join(dir, 's.jsonl')
    await seedLog(file, { promptTokens: 100, completionTokens: 20 })
    const r = await usageForLog(file, 's.jsonl')
    expect(r).toMatchObject({ file: 's.jsonl', requests: 2, withUsage: 1, promptTokens: 100, completionTokens: 20, totalTokens: 120 })
  })

  it('目录：多会话按合计降序；损坏文件标 corrupt 不炸整表', async () => {
    const dir = await tempDir()
    await seedLog(join(dir, 'a.jsonl'), { promptTokens: 10, completionTokens: 1 })
    await seedLog(join(dir, 'b.jsonl'), { promptTokens: 500, completionTokens: 50 })
    await (await import('node:fs/promises')).writeFile(join(dir, 'broken.jsonl'), '{ not json\n', 'utf8')
    const reports = await usageForDir(dir)
    expect(reports.map((r) => r.file)).toEqual(['b.jsonl', 'a.jsonl', 'broken.jsonl'])
    expect(reports[0]?.totalTokens).toBe(550)
    expect(reports[2]?.corrupt).toBe(true)
  })

  it('目录不存在 → 空表（不抛）', async () => {
    expect(await usageForDir(join(await tempDir(), 'nope'))).toEqual([])
  })
})

describe('读侧展示：缓存命中率（prompt cache 是否生效的唯一观测面）', () => {
  it('★ 有 cachedTokens → 报表含 cache 数字与命中率；一轮都没报 → 不显示（不伪装 0%）', async () => {
    const dir = await tempDir()
    const withCache = join(dir, 'cache.jsonl')
    await seedLog(withCache, { promptTokens: 200, completionTokens: 10, cachedTokens: 150 })
    const r = await usageForLog(withCache)
    expect(r.cachedTokens).toBe(150)
    expect(Math.round((r.cachedTokens! / r.promptTokens) * 100)).toBe(75)

    const noCache = join(dir, 'nocache.jsonl')
    await seedLog(noCache, { promptTokens: 200, completionTokens: 10 })
    expect((await usageForLog(noCache)).cachedTokens).toBeUndefined()
  })
})
