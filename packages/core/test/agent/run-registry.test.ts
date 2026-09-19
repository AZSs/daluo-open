import { describe, expect, it, vi } from 'vitest'

import { RunRegistry } from '../../src/agent/run-registry.ts'

/**
 * run 注册表（R10；spec/run-registry.md）。纯内存、无 IO ⇒ 判据直接喂输入。
 * 这一步把"某个任务在跑吗/谁启的/结果怎样/能不能取消"从**只有服务端内部知道**变成基座能力。
 */

describe('RunRegistry：登记 / 收尾 / 查询', () => {
  it('★ 登记给出稳定 id 与中断器；查得到、状态是 running', () => {
    const r = new RunRegistry()
    const h = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', principalId: 'local', nowMs: 1000 })
    expect(h.id).toMatch(/^run-[0-9a-f]{12}$/)
    expect(h.abort.signal.aborted).toBe(false)
    expect(r.get(h.id)).toMatchObject({ id: h.id, sessionId: 's1', logFile: '/w/s1.jsonl', status: 'running', startedAtMs: 1000, principalId: 'local' })
    expect(r.list()).toHaveLength(1)
  })

  it('★ 收尾写状态与结束时间；**幂等**（不覆盖第一个终止原因）', () => {
    const r = new RunRegistry()
    const h = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', nowMs: 1000 })
    r.finish(h.id, { status: 'done', nowMs: 2000 })
    expect(r.get(h.id)).toMatchObject({ status: 'done', endedAtMs: 2000 })
    r.finish(h.id, { status: 'failed', error: '后来才到的错' })
    expect(r.get(h.id), '后到的收尾不许覆盖').toMatchObject({ status: 'done' })
    expect(r.get(h.id)?.error).toBeUndefined()
    // 认不出的 id：静默（收尾路径不该抛）
    expect(() => r.finish('run-不存在', { status: 'done' })).not.toThrow()
  })

  it('★ 列：按开始时间**倒序**；三种过滤（会话 / 状态 / 谁启的）各自生效', () => {
    const r = new RunRegistry()
    const a = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', principalId: 'u-1', nowMs: 1000 })
    const b = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', principalId: 'u-2', nowMs: 2000 })
    const c = r.start({ sessionId: 's2', logFile: '/w/s2.jsonl', principalId: 'u-1', nowMs: 3000 })
    r.finish(a.id, { status: 'done' })
    expect(r.list().map((x) => x.id), '最近的在最前').toEqual([c.id, b.id, a.id])
    expect(r.list({ sessionId: 's1' }).map((x) => x.id)).toEqual([b.id, a.id])
    expect(r.list({ status: 'running' }).map((x) => x.id)).toEqual([c.id, b.id])
    expect(r.list({ principalId: 'u-1' }).map((x) => x.id), 'R5：只回我启的').toEqual([c.id, a.id])
    expect(r.list({ sessionId: 's9' })).toEqual([])
  })

  it('★ `runningOf`：该会话当前在跑的那条（同会话串行 ⇒ 至多一条）', () => {
    const r = new RunRegistry()
    const a = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', nowMs: 1000 })
    expect(r.runningOf('s1')?.id).toBe(a.id)
    r.finish(a.id, { status: 'done' })
    expect(r.runningOf('s1'), '跑完就没了').toBeUndefined()
    expect(r.runningOf('没这个会话')).toBeUndefined()
  })

  it('★ 取消：abort 信号真的被触发；**幂等**（没在跑回 cancelled:false，不抛）', () => {
    const r = new RunRegistry()
    const h = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl' })
    const 一 = r.cancel(h.id)
    expect(一.cancelled).toBe(true)
    expect(h.abort.signal.aborted, '中断器真的被 abort').toBe(true)
    expect(h.abort.signal.reason).toBe('user-interrupt')
    // 再取消一次：没在跑 ⇒ false，但仍把当前记录给出来（调用方要知道现在的状态）
    const 二 = r.cancel(h.id)
    expect(二.cancelled).toBe(false)
    expect(二.record?.id).toBe(h.id)
    // 不认识的 id：false + 无记录（不抛）
    expect(r.cancel('run-无')).toEqual({ cancelled: false })
    // 按日志文件取消（`/interrupt` 那条路）
    const h2 = r.start({ sessionId: 's2', logFile: '/w/s2.jsonl' })
    expect(r.cancelByLogFile('/w/s2.jsonl')).toMatchObject({ cancelled: true })
    expect(h2.abort.signal.aborted).toBe(true)
    expect(r.cancelByLogFile('/w/没这个.jsonl')).toEqual({ cancelled: false })
  })

  it('★ 订阅：登记与收尾各推一次；订阅者抛错**不影响**注册表（隔离）', () => {
    const r = new RunRegistry()
    const 见过: string[] = []
    const 退订 = r.subscribe((rec) => {
      见过.push(`${rec.status}:${rec.id}`)
      if (rec.status === 'done') throw new Error('订阅者自己炸了')
    })
    const h = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl' })
    expect(() => r.finish(h.id, { status: 'done' }), '订阅者抛错不该冒到收尾路径').not.toThrow()
    expect(见过).toEqual([`running:${h.id}`, `done:${h.id}`])
    expect(r.get(h.id)?.status, '状态照常落库').toBe('done')
    退订()
    r.start({ sessionId: 's3', logFile: '/w/s3.jsonl' })
    expect(见过, '退订后不再收到').toHaveLength(2)
  })

  it('★ 不持有正文：只有身份/状态/标签（进度与结果仍从会话日志读）', () => {
    const r = new RunRegistry()
    const h = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', meta: { record: 'ZHBD-0001' } })
    const rec = r.get(h.id)!
    expect(Object.keys(rec).sort(), '字段就这些——没有 reply/事件/轮次').toEqual(
      ['id', 'logFile', 'meta', 'sessionId', 'startedAtMs', 'status'].sort(),
    )
    expect(rec.meta, 'R14 的预热：任意标签原样带出来').toEqual({ record: 'ZHBD-0001' })
  })

  it('★ 两个实例互不可见（不是进程单例：一个进程里两个 server 不该串台）', () => {
    const a = new RunRegistry()
    const b = new RunRegistry()
    a.start({ sessionId: 's1', logFile: '/w/s1.jsonl' })
    expect(b.list()).toEqual([])
  })

  /**
   * R14（spec/run-registry.md「R14」节）：按 meta 查 run —— **子集匹配**。
   * 这是"实体 → run"那一半：业务库存实体，基座只回答"哪些 run 的标签里有这一对"。
   */
  it('★ R14：`list({ meta })` 子集匹配（给的每一对都要相等；`{}` = 不过滤）', () => {
    const r = new RunRegistry()
    const a = r.start({ sessionId: 's1', logFile: '/w/s1.jsonl', meta: { record: 'R-42', kind: 'fix' }, nowMs: 1000 })
    const b = r.start({ sessionId: 's2', logFile: '/w/s2.jsonl', meta: { record: 'R-42' }, nowMs: 2000 })
    const c = r.start({ sessionId: 's3', logFile: '/w/s3.jsonl', meta: { record: 'R-43' }, nowMs: 3000 })
    const d = r.start({ sessionId: 's4', logFile: '/w/s4.jsonl', nowMs: 4000 }) // 没有 meta

    expect(r.list({ meta: { record: 'R-42' } }).map((x) => x.id), '一对命中两条').toEqual([b.id, a.id])
    expect(r.list({ meta: { record: 'R-42', kind: 'fix' } }).map((x) => x.id), '多对要**全中**').toEqual([a.id])
    expect(r.list({ meta: { kind: 'fix' } }).map((x) => x.id), '只给一对也行').toEqual([a.id])
    expect(r.list({ meta: { record: 'R-99' } })).toEqual([])
    expect(r.list({ meta: { record: 'R-42', nope: 'x' } }), '有一对不中 ⇒ 整条不中').toEqual([])
    expect(r.list({ meta: { record: 'R-43' } }).map((x) => x.id), '没 meta 的那条不被非空过滤命中').toEqual([c.id])
    expect(r.list({ meta: {} }).map((x) => x.id), '空对象 = 不过滤（四条都在）').toEqual([d.id, c.id, b.id, a.id])
    // 与既有过滤**叠加**（两个条件都要满足）
    expect(r.list({ sessionId: 's2', meta: { record: 'R-42' } }).map((x) => x.id)).toEqual([b.id])
    expect(r.list({ sessionId: 's3', meta: { record: 'R-42' } })).toEqual([])
  })
})
