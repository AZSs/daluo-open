import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import { EventLog } from '../../src/session/event-log.ts'
import { CommandRegistry } from '../../src/session/commands.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/** 命令注册表 CommandRegistry（spec: spec/commands.md）——注册/列出/执行 + 结果落事件。 */

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 建一个有身份的日志（session/created + 一条 user），命令事件落其上。 */
async function newLog(): Promise<EventLog> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-cmd-'))
  dirs.push(dir)
  const log = await EventLog.create(join(dir, `${randomUUID()}.jsonl`))
  const events: SessionEvent[] = [
    { sessionId: 's1', seq: 1, ts: '2026-09-07T00:00:00.000Z', type: 'session/created' },
  ]
  for (const e of events) await log.append(e)
  return log
}

/** 日志末尾的 command/* 事件（测试断言用）。 */
function commandEvents(log: EventLog) {
  return log.snapshot().filter((e) => e.type === 'command/run' || e.type === 'command/done')
}

describe('CommandRegistry 注册与列出', () => {
  it('list 按名排序返回 descriptor（name + description）', () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'echo', description: '回显', handler: async () => 'x' })
    registry.register({ name: 'alpha', description: 'a', handler: async () => 'x' })
    registry.register({ name: 'title', description: '改名', handler: async () => 'x' })
    expect(registry.list()).toEqual([
      { name: 'alpha', description: 'a' },
      { name: 'echo', description: '回显' },
      { name: 'title', description: '改名' },
    ])
  })

  it('重名注册 → throw（fail loud）', () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'echo', description: '回显', handler: async () => 'x' })
    expect(() => registry.register({ name: 'echo', description: '又来', handler: async () => 'x' })).toThrow(/已注册/)
  })

  it('坏名（大写 / 含斜杠 / 含空白 / 数字开头 / 空）注册 → throw（注册时就拦，不等到执行静默 miss）', () => {
    const registry = new CommandRegistry()
    for (const name of ['Echo', 'a/b', 'a b', '1abc', '-abc', '']) {
      expect(() => registry.register({ name, description: 'x', handler: async () => 'x' }), `名字 "${name}"`).toThrow(/非法命令名/)
    }
  })

  it('disposer 注销后 list 不可见且 execute 视为未知名', async () => {
    const registry = new CommandRegistry()
    const dispose = registry.register({ name: 'temp', description: '临时', handler: async () => '不该执行' })
    expect(registry.list().map((c) => c.name)).toContain('temp')
    dispose()
    expect(registry.list().map((c) => c.name)).not.toContain('temp')
    const log = await newLog()
    expect(await registry.execute(log, '/temp')).toBeUndefined()
  })
})

describe('CommandRegistry.execute 落事件（spec 决策 2）', () => {
  it('★ 注册 → 列出 → 执行 → 结果落事件：/name args 产生 run（含 args）+ done（ok + message），restore 全新实例重放仍在', async () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'echo', description: '回显', handler: async (ctx) => `收到:${ctx.args}` })
    expect(registry.list().map((c) => c.name)).toEqual(['echo']) // 判据链第一步：列出可见

    const log = await newLog()
    const before = log.snapshot().length
    const result = await registry.execute(log, '/echo 你好')
    expect(result).toBe('收到:你好')

    const events = commandEvents(log)
    expect(events).toHaveLength(2)
    const run = events[0]!
    const done = events[1]!
    expect(run.type).toBe('command/run')
    expect(run).toMatchObject({
      sessionId: 's1', seq: before + 1, commandId: run.commandId, name: 'echo', args: '你好', source: 'user',
    })
    expect(run.commandId).toMatch(/^c-/) // c-<uuid> 配对 run/done
    expect(done.type).toBe('command/done')
    expect(done).toMatchObject({
      sessionId: 's1', seq: before + 2, commandId: run.commandId, outcome: { kind: 'ok', message: '收到:你好' },
    })

    // 真持久化：全新实例 restore 重放后仍在（不是内存对象复用）
    const replayed = await EventLog.restore(log.file)
    expect(commandEvents(replayed)).toEqual(events)
  })

  it('handler 抛错 → command/done kind:error + 错误信息，execute 不抛（settle 语义）', async () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'boom', description: '炸', handler: async () => { throw new Error('炸了') } })
    const log = await newLog()
    const before = log.snapshot().length
    const result = await registry.execute(log, '/boom')
    expect(result).toBe('炸了') // 不抛，返回用户可读的错误文本
    const events = commandEvents(log)
    expect(events).toHaveLength(2) // run + error done 都落了
    expect(events[1]).toMatchObject({
      type: 'command/done', commandId: events[0]!.commandId, outcome: { kind: 'error', message: '炸了' },
    })
    expect(log.snapshot().length).toBe(before + 2)
  })

  it('未知名 / 非 / 行 / 坏名字形态 → undefined 且日志快照长度不变（admission miss 不落事件）', async () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'echo', description: '回显', handler: async () => 'x' })
    const log = await newLog()
    const before = log.snapshot().length
    expect(await registry.execute(log, '/nope')).toBeUndefined() // 未注册名
    expect(await registry.execute(log, '普通输入')).toBeUndefined() // 非 / 开头
    expect(await registry.execute(log, '/Bad')).toBeUndefined() // 大写 → 名字形态不对
    expect(await registry.execute(log, '/a/b')).toBeUndefined() // 含斜杠
    expect(await registry.execute(log, '/')).toBeUndefined() // 裸 /
    expect(log.snapshot().length).toBe(before)
  })

  it('recordArgs:false → run 事件无 args 字段（敏感命令的面），但 handler 拿到完整 args', async () => {
    const registry = new CommandRegistry()
    let saw = ''
    registry.register({
      name: 'secret', description: '敏感', recordArgs: false,
      handler: async (ctx) => { saw = ctx.args; return 'ok' },
    })
    const log = await newLog()
    const result = await registry.execute(log, '/secret token123')
    expect(result).toBe('ok')
    expect(saw).toBe('token123') // 记录与执行分离：不落日志 ≠ 执行时看不到
    const run = commandEvents(log)[0]!
    expect(run.type).toBe('command/run')
    expect('args' in run).toBe(false) // 字段整个不写（非空串遮蔽）
  })

  it('空会话还没有身份 → execute 拒绝（fail loud）且不落任何事件', async () => {
    const registry = new CommandRegistry()
    registry.register({ name: 'echo', description: '回显', handler: async () => 'x' })
    const dir = await mkdtemp(join(tmpdir(), 'daluo-cmd-'))
    dirs.push(dir)
    const log = await EventLog.create(join(dir, `${randomUUID()}.jsonl`))
    await expect(registry.execute(log, '/echo hi')).rejects.toThrow(/sessionId/)
    expect(log.snapshot()).toHaveLength(0)
  })
})
