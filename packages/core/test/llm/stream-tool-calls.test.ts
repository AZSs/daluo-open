import { describe, expect, it } from 'vitest'

import {
  createToolCallAcc, finishToolCalls, pushToolCallDeltas, type ToolCallDelta,
} from '../../src/llm/stream-tool-calls.ts'

/**
 * 流式 `tool_calls` 聚合的身份规则（spec/streaming.md §3；GitHub issue #20）。
 *
 * 为什么单测这个纯函数而不是只测 `completeStream`：这里要钉的是**分片 → 槽**的判定（谁归谁、何时矛盾），
 * 起 fetch + 造 SSE 只能覆盖其中一条路（`streaming.test.ts` 另有一条接线判据）。
 */
function 聚合(...分片组: ToolCallDelta[][]): ReturnType<typeof finishToolCalls> {
  const acc = createToolCallAcc()
  for (const 组 of 分片组) pushToolCallDeltas(acc, 组)
  return finishToolCalls(acc)
}

describe('tool_calls 流式聚合：index 正常时行为不变', () => {
  it('同一 index 的分片拼成一个调用（首片带 id/name，后续只带 arguments）', () => {
    expect(聚合(
      [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '' } }],
      [{ index: 0, function: { arguments: '{"path":' } }],
      [{ index: 0, function: { arguments: '"/a"}' } }],
    )).toEqual([{ id: 'call_1', name: 'read_file', arguments: '{"path":"/a"}' }])
  })

  it('两个 index 各自成调用，且保序（0 在 1 前）', () => {
    expect(聚合(
      [{ index: 1, id: 'b', function: { name: 'bash', arguments: '{}' } }],
      [{ index: 0, id: 'a', function: { name: 'read_file', arguments: '{"p":1}' } }],
    )).toEqual([
      { id: 'b', name: 'bash', arguments: '{}' },
      { id: 'a', name: 'read_file', arguments: '{"p":1}' },
    ])
  })
})

describe('tool_calls 流式聚合：分片不带 index（issue #20 主案）', () => {
  it('★ 两个带不同 id 的 delta ⇒ **两个**调用（改前全落 0 号槽，第二个覆盖第一个）', () => {
    expect(聚合(
      [{ id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"/a"}' } }],
      [{ id: 'call_b', type: 'function', function: { name: 'bash', arguments: '{}' } }],
    )).toEqual([
      { id: 'call_a', name: 'read_file', arguments: '{"path":"/a"}' },
      { id: 'call_b', name: 'bash', arguments: '{}' },
    ])
  })

  it('首片带 id、后续只带 arguments ⇒ 同一调用（不许把续片当成新调用）', () => {
    expect(聚合(
      [{ id: 'call_a', function: { name: 'read_file', arguments: '' } }],
      [{ function: { arguments: '{"path":' } }],
      [{ function: { arguments: '"/a"}' } }],
    )).toEqual([{ id: 'call_a', name: 'read_file', arguments: '{"path":"/a"}' }])
  })

  it('★ 并行调用的分片按 id 交错到达 ⇒ 各回原槽（靠 id→槽 记住，不看「当前槽」）', () => {
    expect(聚合(
      [{ id: 'call_a', function: { name: 'read_file', arguments: '' } }],
      [{ id: 'call_b', function: { name: 'bash', arguments: '' } }],
      [{ id: 'call_a', function: { arguments: '{"path":"/a"}' } }],
      [{ id: 'call_b', function: { arguments: '{"cmd":"ls"}' } }],
    )).toEqual([
      { id: 'call_a', name: 'read_file', arguments: '{"path":"/a"}' },
      { id: 'call_b', name: 'bash', arguments: '{"cmd":"ls"}' },
    ])
  })
})

describe('tool_calls 流式聚合：矛盾与不可判定 ⇒ fail loud（不静默产出坏参数）', () => {
  it('★ index 明确但同一槽出现两个不同 id ⇒ 抛（改前静默覆盖 + 拼出非法 JSON）', () => {
    const acc = createToolCallAcc()
    pushToolCallDeltas(acc, [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{"path":"/a"}' } }])
    expect(() => pushToolCallDeltas(acc, [{ index: 0, id: 'call_b', function: { name: 'bash', arguments: '{}' } }]))
      .toThrow(/把两个不同的调用写进了同一个槽.*call_a.*call_b/s)
  })

  it('★ index 与 id 互相矛盾（同一 id 已在别的槽）⇒ 抛（不替上游挑一个信）', () => {
    const acc = createToolCallAcc()
    pushToolCallDeltas(acc, [{ index: 0, id: 'call_a', function: { name: 'read_file', arguments: '{}' } }])
    expect(() => pushToolCallDeltas(acc, [{ index: 1, id: 'call_a', function: { arguments: '{"x":1}' } }]))
      .toThrow(/index 与 id 互相矛盾/)
  })

  it('★ 分片既不带 index 也不带 id、两段参数拼成两个 JSON ⇒ 收尾抛「拼在一起」', () => {
    const acc = createToolCallAcc()
    pushToolCallDeltas(acc, [{ function: { arguments: '{"path":"/a"}' } }])
    pushToolCallDeltas(acc, [{ function: { arguments: '{}' } }])
    expect(() => finishToolCalls(acc)).toThrow(/两个 JSON 值拼在一起.*\{"path":"\/a"\}\{\}/s)
  })
})

describe('tool_calls 流式聚合：不该误伤的形态（阴性断言各有阳性前提）', () => {
  it('★ 被 max_tokens 截断的参数是**前缀**，不是拼接 ⇒ 原样返回，不抛（归因留给下游）', () => {
    expect(聚合([{ id: 'c1', function: { name: 'read_file', arguments: '{"path":' } }]))
      .toEqual([{ id: 'c1', name: 'read_file', arguments: '{"path":' }])
  })

  it('无参工具的空 arguments 不抛，也不被补成 `{}`', () => {
    expect(聚合([{ id: 'd1', function: { name: 'now', arguments: '' } }]))
      .toEqual([{ id: 'd1', name: 'now', arguments: '' }])
  })

  it('缺 name 的槽不进结果（既有 filter 行为），同批完整的槽照常进', () => {
    expect(聚合(
      [{ index: 0, id: 'x', function: { arguments: '{}' } }],
      [{ index: 1, id: 'y', function: { name: 'bash', arguments: '{}' } }],
    )).toEqual([{ id: 'y', name: 'bash', arguments: '{}' }])
  })
})
