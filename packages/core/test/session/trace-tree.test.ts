import { describe, expect, it } from 'vitest'

import { buildTraceTree } from '../../src/session/trace-tree.ts'
import type { SessionEvent } from '../../src/session/event/schema.ts'

/**
 * 因果树投影（spec/trace-tree.md）：把「会话事件流」派生成 **run → 工具批次/子代理/工作流** 的树。
 *
 * 三条纪律各配判据：
 * 1. **纯函数**——同输入两次结果深比较相等，且不改动输入（导出层将来只消费它，不碰日志）。
 * 2. **证据分级可见**——每条边标 `evidence`：`seq` = 只能按 append 顺序推断（当前全部如此），
 *    `data` = 事件里真有引用字段。这是「留口」的可测形态：将来补了 `parentSeq`，这条就从 seq 变 data，
 *    而**消费方一个字都不用改**。
 * 3. **不猜闭合**——没有收尾事件的 span 标 `unfinished`，不拿「下一条同类事件」当收尾。
 */

const TS = '2026-11-09T00:00:00.000Z'
const ev = (seq: number, extra: Record<string, unknown>): SessionEvent =>
  ({ sessionId: 's1', seq, ts: TS, ...extra }) as SessionEvent

const user = (seq: number, text = '做点事'): SessionEvent => ev(seq, { type: 'message/user', content: text })
const assistant = (seq: number, ...calls: { id: string; name: string }[]): SessionEvent =>
  ev(seq, {
    type: 'message/assistant',
    content: [
      { type: 'text', text: '好' },
      ...calls.map((c) => ({ type: 'tool-call', toolCallId: c.id, toolName: c.name, input: {} })),
    ],
  })

describe('策展面可用性（宿主从 `@daluo/core` 直接拿，不必走 /internal）', () => {
  it('★ index.ts 导出的是同一个实现引用（不是拷贝/垫片）', async () => {
    const curated = await import('../../src/index.ts')
    // 引用相等：策展面若另起一份实现，宿主的 RCA 结果会和 cli `daluo log --tree` 分叉
    expect(curated.buildTraceTree).toBe(buildTraceTree)
    expect(curated.buildTraceTree([user(1), assistant(2)]).runs).toHaveLength(1)
  })
})

describe('buildTraceTree：run 是根', () => {
  it('空输入 ⇒ 没有 run、没有 preamble（空转不许绿也得是空）', () => {
    expect(buildTraceTree([])).toEqual({ runs: [], preamble: [] })
  })

  it('★ 真实 user 消息开新 run；harness 纠正注入不开新 run', () => {
    const tree = buildTraceTree([
      user(1),
      assistant(2),
      ev(3, { type: 'message/user', content: '[system 纠正] 你还没验证' }),
      assistant(4),
      user(5, '第二个问题'),
      assistant(6),
    ])
    expect(tree.runs).toHaveLength(2)
    expect(tree.runs[0]).toMatchObject({ kind: 'run', fromSeq: 1, toSeq: 4 })
    expect(tree.runs[1]).toMatchObject({ kind: 'run', fromSeq: 5, toSeq: 6 })
  })

  it('第一个 user 消息之前的编排事件进 preamble（不为它们造空 run）', () => {
    const tree = buildTraceTree([
      ev(1, { type: 'workflow/start', workflowId: 'wf1', nodes: [{ id: 'a', task: '甲' }], dependsOn: {} }),
      ev(2, { type: 'workflow/end', workflowId: 'wf1', results: [{ nodeId: 'a', status: 'completed' }] }),
      user(3),
    ])
    expect(tree.runs).toHaveLength(1)
    expect(tree.preamble).toHaveLength(1)
    expect(tree.preamble[0]).toMatchObject({ kind: 'workflow', name: 'wf1' })
  })

  it('workflow/start.waves 进 span.attrs（S12：进度条分母有消费方）', () => {
    const tree = buildTraceTree([
      ev(1, { type: 'workflow/start', workflowId: 'wf2', nodes: [{ id: 'a', task: '甲' }, { id: 'b', task: '乙' }], dependsOn: {}, waves: [['a'], ['b']] }),
      ev(2, { type: 'workflow/end', workflowId: 'wf2', results: [{ nodeId: 'a', status: 'completed' }, { nodeId: 'b', status: 'completed' }] }),
      user(3),
    ])
    expect(tree.preamble[0]?.attrs?.waves).toBe(2)
  })
})

describe('buildTraceTree：工具批次与调用', () => {
  it('★ 一个批次 + 两个结果 ⇒ 一个 span（含成败计数与实测耗时），调用各成子节点', () => {
    const tree = buildTraceTree([
      user(1),
      assistant(2, { id: 'c1', name: 'grep' }, { id: 'c2', name: 'read_file' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1', 'c2'], startedAt: TS, ok: 1, failed: 1 }),
      ev(4, { type: 'tool/result', toolCallId: 'c1', output: { matches: [] } }),
      ev(5, { type: 'tool/result', toolCallId: 'c2', output: { error: '没这个文件' } }),
    ])
    const batch = tree.runs[0]?.children[0]
    expect(batch).toMatchObject({ kind: 'tool-batch', fromSeq: 3, status: 'failed' })
    // 名字来自 assistant 的工具调用块（tool/result 自己不带工具名）
    expect(batch?.children.map((c) => c.name)).toEqual(['grep', 'read_file'])
    expect(batch?.children.map((c) => c.status)).toEqual(['ok', 'failed'])
  })

  it('批次里没失败的调用 ⇒ status ok；结果缺一条 ⇒ 该调用 unfinished（不猜）', () => {
    const tree = buildTraceTree([
      user(1),
      assistant(2, { id: 'c1', name: 'grep' }, { id: 'c2', name: 'read_file' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1', 'c2'], startedAt: TS, ok: 1, failed: 0 }),
      ev(4, { type: 'tool/result', toolCallId: 'c1', output: { matches: [] } }),
    ])
    const batch = tree.runs[0]?.children[0]
    expect(batch?.status).toBe('ok')
    expect(batch?.children.map((c) => c.status)).toEqual(['ok', 'unfinished'])
  })

  it('★ 批次是**自闭合**事件：没有后续「收尾事件」也不许标 unfinished（第一版就这么错过）', () => {
    const tree = buildTraceTree([
      user(1),
      assistant(2, { id: 'c1', name: 'grep' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1'], startedAt: TS, ok: 1, failed: 0 }),
      ev(4, { type: 'tool/result', toolCallId: 'c1', output: {} }),
    ])
    const batch = tree.runs[0]?.children[0]
    expect(batch).toMatchObject({ status: 'ok' })
    // 未闭合的 span 会带人话原因；批次有成败计数在身，不该被当成「等收尾」
    expect(batch?.note).toBeUndefined()
  })

  it('★ 父的覆盖范围包含子（结果可能写在批次之后）＋ 调用起点取批次的 startedAt', () => {
    const 开跑 = '2026-11-09T00:00:00.000Z'
    const 收尾 = '2026-11-09T00:00:02.500Z'
    const tree = buildTraceTree([
      user(1),
      assistant(2, { id: 'c1', name: 'bash' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1'], startedAt: 开跑, ok: 1, failed: 0 }),
      { ...ev(4, { type: 'tool/result', toolCallId: 'c1', output: 'ok' }), ts: 收尾 } as SessionEvent,
    ])
    const batch = tree.runs[0]?.children[0]
    const call = batch?.children[0]
    expect(batch?.toSeq).toBe(4) // 父覆盖到子的结果（实测 tool/batch 先于 tool/result 落盘）
    expect(call?.startedAt).toBe(开跑) // 起点是批次开跑时刻，不是批次落盘时刻
    expect(call?.durationMs).toBe(2500) // 起点错了的话这里会是 0（= 测不到却显示成 0ms）
  })
})

describe('buildTraceTree：子代理', () => {
  it('★ start + report 配对 ⇒ 闭合；report 缺失 ⇒ unfinished（不拿下一条同类事件收尾）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'subagent/start', subagentId: 'sub-a', task: '读大文件' }),
      ev(3, { type: 'subagent/report', subagentId: 'sub-a', result: '读完了' }),
      ev(4, { type: 'subagent/start', subagentId: 'sub-b', task: '还没回' }),
    ])
    const [a, b] = tree.runs[0]?.children ?? []
    expect(a).toMatchObject({ kind: 'subagent', name: 'sub-a', status: 'ok', fromSeq: 2, toSeq: 3 })
    expect(b).toMatchObject({ kind: 'subagent', name: 'sub-b', status: 'unfinished' })
  })

  it('★ report.status 是权威：failed/unverified 不再显示成 ok（老日志缺 status 仍 ok）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'subagent/start', subagentId: 'fail', task: 'x' }),
      ev(3, { type: 'subagent/report', subagentId: 'fail', result: 'boom', status: 'failed', failureKind: 'subagent-error' }),
      ev(4, { type: 'subagent/start', subagentId: 'unv', task: 'y' }),
      ev(5, { type: 'subagent/report', subagentId: 'unv', result: '没有证据', status: 'unverified' }),
      ev(6, { type: 'subagent/start', subagentId: 'old', task: 'z' }),
      ev(7, { type: 'subagent/report', subagentId: 'old', result: '读完了' }),
    ])
    const [f, u, o] = tree.runs[0]?.children ?? []
    expect(f).toMatchObject({ name: 'fail', status: 'failed' })
    expect(u).toMatchObject({ name: 'unv', status: 'inconclusive' })
    expect(o).toMatchObject({ name: 'old', status: 'ok' })
  })

  it('老日志（无 status）的失败前缀也映射成 failed（reportVerdict 回退）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'subagent/start', subagentId: 'old-fail', task: 'x' }),
      ev(3, { type: 'subagent/report', subagentId: 'old-fail', result: '__subagent_error__: boom' }),
    ])
    expect(tree.runs[0]?.children[0]).toMatchObject({ name: 'old-fail', status: 'failed' })
  })

  it('verify_work 的验证者用 verify/verdict 收尾（不是 subagent/report）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'subagent/start', subagentId: 'verify-abc', task: '核验交付' }),
      ev(3, { type: 'verify/verdict', verifierId: 'verify-abc', claim: '交付自述', verdict: 'verified', artifacts: [] }),
    ])
    expect(tree.runs[0]?.children[0]).toMatchObject({ kind: 'subagent', name: 'verify-abc', status: 'ok' })
  })
})

describe('buildTraceTree：工作流', () => {
  it('★ start + end ⇒ workflow span，node 状态来自 end 的 results（skipped 也算完成）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, {
        type: 'workflow/start',
        workflowId: 'wf1',
        nodes: [{ id: 'a', task: '甲' }, { id: 'b', task: '乙' }, { id: 'c', task: '丙' }],
        dependsOn: { b: ['a'] },
      }),
      ev(3, {
        type: 'workflow/end',
        workflowId: 'wf1',
        results: [
          { nodeId: 'a', status: 'completed' },
          { nodeId: 'b', status: 'failed' },
          { nodeId: 'c', status: 'skipped' },
        ],
      }),
    ])
    const wf = tree.runs[0]?.children[0]
    expect(wf).toMatchObject({ kind: 'workflow', name: 'wf1', status: 'failed' })
    expect(wf?.children.map((n) => [n.name, n.status])).toEqual([
      ['a', 'ok'],
      ['b', 'failed'],
      ['c', 'ok'], // skipped = 没跑但不算失败
    ])
  })

  it('workflow/start 没有 end ⇒ unfinished（含它的 node 全部 unfinished）', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'workflow/start', workflowId: 'wf1', nodes: [{ id: 'a', task: '甲' }], dependsOn: {} }),
    ])
    const wf = tree.runs[0]?.children[0]
    expect(wf?.status).toBe('unfinished')
    expect(wf?.children[0]?.status).toBe('unfinished')
  })
})

describe('buildTraceTree：纪律自证', () => {
  it('★ 纯函数：同输入两次深比较相等，且不改动输入数组', () => {
    const events = [
      user(1),
      assistant(2, { id: 'c1', name: 'grep' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1'], startedAt: TS, ok: 1, failed: 0 }),
      ev(4, { type: 'tool/result', toolCallId: 'c1', output: {} }),
    ]
    const before = JSON.stringify(events)
    expect(buildTraceTree(events)).toEqual(buildTraceTree(events))
    expect(JSON.stringify(events)).toBe(before)
  })

  it('★ 证据分级可见：当前数据全按 seq 推断；将来补了引用字段即变 data（消费方零改动）', () => {
    const events = [
      user(1),
      assistant(2, { id: 'c1', name: 'grep' }),
      ev(3, { type: 'tool/batch', ignorable: true, toolCallIds: ['c1'], startedAt: TS, ok: 1, failed: 0 }),
      ev(4, { type: 'tool/result', toolCallId: 'c1', output: {} }),
    ]
    const batch = buildTraceTree(events).runs[0]?.children[0]
    expect(batch?.evidence).toBe('seq')
    // 模拟「将来事件带了 parentSeq」：同一份投影直接认 data，不需要改投影代码以外的任何东西
    const 带引用 = events.map((e) =>
      e.type === 'tool/batch' ? ({ ...e, parentSeq: 2 } as SessionEvent) : e)
    const batch2 = buildTraceTree(带引用).runs[0]?.children[0]
    expect(batch2?.evidence).toBe('data')
    expect(batch2?.parentSeq).toBe(2)
  })

  it('无关事件（纯遥测/流式分片）不进树，但不影响 run 的 seq 覆盖', () => {
    const tree = buildTraceTree([
      user(1),
      ev(2, { type: 'context/report', ignorable: true, tokens: 100 }),
      ev(3, { type: 'assistant/delta', text: '流式' }),
      assistant(4),
    ])
    expect(tree.runs[0]?.children).toEqual([])
    expect(tree.runs[0]).toMatchObject({ fromSeq: 1, toSeq: 4 })
  })
})
