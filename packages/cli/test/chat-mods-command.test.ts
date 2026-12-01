import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '@daluo/core'
import { createChatCommandRegistry } from '../src/chat.ts'

/**
 * readline `chat` 的 mod 面（AC-43）：`/mods` 列表 / 状态行 / 执行。
 * 判据只钉命令面装配，不起真会话。
 */
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

async function newLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-chatmods-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, `${randomUUID()}.jsonl`))
  await log.append({ sessionId: 's1', seq: 1, ts: '2026-12-01T00:00:00.000Z', type: 'session/created' })
  return log
}

const 假面 = {
  命令清单: () => 'mod 命令：\n  demo · plan <目标> — 做计划',
  状态行: () => '迁移进度 3/12',
  运行: (id: string, name: string, args?: string) => {
    if (id === 'demo' && name === 'plan' && args === '重构') return {}
    return { 错误: `没有这条命令：${name}` }
  },
}

describe('chat /mods（AC-43）', () => {
  it('[AC-43] ★ 列表 / status / 执行并回执（错误原话）', async () => {
    const log = await newLog()
    const registry = createChatCommandRegistry({ mods: 假面 })
    expect(await registry.execute(log, '/mods')).toContain('demo · plan <目标> — 做计划')
    expect(await registry.execute(log, '/mods list')).toContain('demo · plan')
    expect(await registry.execute(log, '/mods status')).toBe('迁移进度 3/12')
    expect(await registry.execute(log, '/mods demo plan 重构')).toBe('已执行 demo · plan')
    expect(await registry.execute(log, '/mods demo nope')).toContain('命令执行失败：没有这条命令：nope')
    expect(await registry.execute(log, '/mods onlyid')).toContain('用法')
  })

  it('[AC-43] ★ 没有 mod 面时不注册 /mods（不出现点了就报错的命令）', async () => {
    const log = await newLog()
    const registry = createChatCommandRegistry()
    expect(await registry.execute(log, '/mods')).toBeUndefined()
    expect(registry.list().some((c) => c.name === 'mods')).toBe(false)
  })
})
