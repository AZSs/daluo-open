/**
 * 回合模型（纯派生）判据：切回合 / 分片 / 回挂 / 折与摘要 / 刻度文案 / 任务 dock / 统计。
 *
 * 这一层不碰 React——`Stream` 只是它的渲染壳。边界（不重复 store 的活）在文件头写着：
 * **排序与去重是 store 的**，这里只做分段与配对。
 */
import { describe, expect, it } from 'vitest'

import type { Ev } from '../../src/lib/types.ts'
import {
  buildStreamModel,
  foldOfTurn,
  latestTodos,
  sessionStats,
  turnAnchors,
  turnBadge,
} from '../../src/stream/stream-model.ts'

const T0 = Date.UTC(2026, 10, 2, 0, 0, 0)
let seq = 0
function ev(type: string, extra: Record<string, unknown> = {}): Ev {
  seq += 1
  return { type, seq, ts: new Date(T0 + (seq - 1) * 1000).toISOString(), ...extra }
}

function text(value: string): { type: 'text'; text: string } {
  return { type: 'text', text: value }
}
function toolCall(toolCallId: string, toolName = 'shell', input: unknown = { command: 'ls' }): {
  type: 'tool-call'
  toolCallId: string
  toolName: string
  input: unknown
} {
  return { type: 'tool-call', toolCallId, toolName, input }
}
function assistant(content: unknown[], extra: Record<string, unknown> = {}): Ev {
  return ev('message/assistant', { content, ...extra })
}
function result(toolCallId: string, output: unknown, extra: Record<string, unknown> = {}): Ev {
  return ev('tool/result', { toolCallId, output, ...extra })
}

describe('回合切分', () => {
  it('每条 message/user 切一回合；系统注入也切，但不计入"轮"', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '第一个问题' }),
      assistant([text('答一')]),
      ev('message/user', { content: '[system 完成门纠正] 还差一步' }),
      assistant([text('答二')]),
      ev('message/user', { content: '第二个问题' }),
    ])
    expect(model.turns.length).toBe(3)
    expect(model.turns[0]?.user?.systemInjected).toBe(false)
    expect(model.turns[1]?.user?.systemInjected).toBe(true)
    expect(model.turns[1]?.items[0]).toMatchObject({ kind: 'user', systemInjected: true })
    expect(model.stats.turns).toBe(2)
  })

  it('中段重放（第一条不是 user）也给一个 preamble 回合，内容不丢', () => {
    const model = buildStreamModel([
      assistant([text('半截回答')]),
      ev('message/user', { content: '继续' }),
    ])
    expect(model.turns.length).toBe(2)
    expect(model.turns[0]?.user).toBeNull()
    expect(model.turns[0]?.messageCount).toBe(1)
  })

  it('回合用时 = 首事件 → 下一条 user 事件的 ts（旧页 seal 口径，含回合间空闲）', () => {
    const u1 = ev('message/user', { content: '问' })
    const a1 = assistant([text('答')])
    const u2 = ev('message/user', { content: '再问' })
    const model = buildStreamModel([u1, a1, u2])
    const first = model.turns[0]
    expect(first?.startedMs).toBe(Date.parse(u1.ts))
    expect(first?.endedMs).toBe(Date.parse(u2.ts))
  })

  it('聚合：工具数 / 失败数（只认 isErrOutput）/ 消息数 / usage 累计', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a'), toolCall('b')], {
        usage: { promptTokens: 100, completionTokens: 20, cachedTokens: 60 },
      }),
      result('a', 'ok'),
      result('b', { error: '炸了' }),
      assistant([text('收尾')], { usage: { promptTokens: 10, completionTokens: 5 } }),
    ])
    const turn = model.turns[0]
    expect(turn?.toolCount).toBe(2)
    expect(turn?.failedCount).toBe(1)
    expect(turn?.messageCount).toBe(2)
    expect(turn?.usage).toEqual({ prompt: 110, completion: 25, total: 135 })
    expect(model.stats).toEqual({
      turns: 1,
      steps: 2,
      promptTokens: 110,
      completionTokens: 25,
      cachedTokens: 60,
    })
  })
})

describe('assistant 分片', () => {
  it('reasoning / text / tool-call 按 content 原顺序保留在 blocks 里（渲染层再做"先想后答"）', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      assistant([
        text('先说话'),
        { type: 'reasoning', text: '想一想' },
        toolCall('t1'),
        text(''),
        text('再说话'),
      ]),
    ])
    const blocks = model.turns[0]?.assistants[0]?.blocks ?? []
    expect(blocks.map((block) => block.kind)).toEqual(['text', 'reasoning', 'tool', 'text', 'text'])
    expect(model.turns[0]?.assistants[0]?.usage).toBeNull()
  })
})

describe('tool/result ↔ tool-call 配对（toolCallId）', () => {
  it('结果挂到卡片上、不再单独成行', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a')]),
      result('a', '输出正文', { present: { title: '列出文件', kind: 'shell' } }),
    ])
    expect(model.pairedResults.size).toBe(1)
    const turn = model.turns[0]
    const items = turn?.items ?? []
    expect(items.filter((item) => item.kind === 'atom')).toHaveLength(0)
    const block = turn?.assistants[0]?.blocks[0]
    expect(block?.kind === 'tool' ? block.result : null).toMatchObject({
      text: '输出正文',
      failed: false,
      present: { title: '列出文件', kind: 'shell' },
    })
  })

  it('结果先于调用到（中段重放）也能配上', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '跑' }),
      result('a', '先到的结果'),
      assistant([toolCall('a')]),
    ])
    const block = model.turns[0]?.assistants[0]?.blocks[0]
    expect(block?.kind === 'tool' ? block.result?.text : null).toBe('先到的结果')
  })

  it('配不到调用的结果 → 如实标「未配到调用」，不静默丢', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      result('ghost', '孤立结果'),
    ])
    const atom = model.turns[0]?.items.find((item) => item.kind === 'atom')
    expect(atom?.kind === 'atom' ? atom.text : '').toContain('未配到调用')
    expect(atom?.kind === 'atom' ? atom.text : '').toContain('孤立结果')
  })

  it('同一调用的重复结果都算已回挂（卡片取最后一份），不刷成两行 meta', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      assistant([toolCall('a')]),
      result('a', '第一份'),
      result('a', '第二份'),
    ])
    expect(model.pairedResults.size).toBe(2)
    expect(model.turns[0]?.items.filter((item) => item.kind === 'atom')).toHaveLength(0)
    const block = model.turns[0]?.assistants[0]?.blocks[0]
    expect(block?.kind === 'tool' ? block.result?.text : null).toBe('第二份')
  })

  it('exitSemantics 保留（非失败语义，不参与 failedCount）', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '跑' }),
      assistant([toolCall('a')]),
      result('a', '查无匹配', { exitSemantics: { code: 1, label: '无匹配' } }),
    ])
    expect(model.turns[0]?.failedCount).toBe(0)
    const block = model.turns[0]?.assistants[0]?.blocks[0]
    expect(block?.kind === 'tool' ? block.result?.exitSemantics : null).toEqual({ code: 1, label: '无匹配' })
  })
})

describe('斜杠命令 run ↔ done 配对（commandId）', () => {
  it('done 接在 run 行上（outcome），不另画一行', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '跑命令' }),
      ev('command/run', { commandId: 'c1', name: 'compact', args: '--now', source: 'user' }),
      ev('command/done', { commandId: 'c1', outcome: { kind: 'ok', message: '已压缩' } }),
    ])
    expect(model.pairedCommands.size).toBe(1)
    const command = model.turns[0]?.items.find((item) => item.kind === 'command')
    expect(command?.kind === 'command' ? command.name : '').toBe('compact')
    expect(command?.kind === 'command' ? command.outcome : null).toEqual({ kind: 'ok', message: '已压缩' })
    expect(model.turns[0]?.items.filter((item) => item.kind === 'atom')).toHaveLength(0)
  })

  it('配不到 run 的 done → 「命令结果（未配到命令行）」', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      ev('command/done', { commandId: 'ghost', outcome: { kind: 'error' } }),
    ])
    const atom = model.turns[0]?.items.find((item) => item.kind === 'atom')
    expect(atom?.kind === 'atom' ? atom.text : '').toContain('未配到命令行')
    expect(atom?.kind === 'atom' ? atom.text : '').toContain('执行失败')
  })
})

describe('折叠决策 foldOfTurn', () => {
  function foldEvents(options: { processDisplay?: 'fold' | 'expand'; failed?: boolean } = {}): {
    turn: ReturnType<typeof buildStreamModel>['turns'][number]
    model: ReturnType<typeof buildStreamModel>
  } {
    const events: Ev[] = [
      ev('message/user', { content: '问' }),
      assistant([toolCall('a'), toolCall('b')]),
      result('a', options.failed === true ? { error: '炸' } : 'ok'),
      result('b', 'ok'),
      ev('message/user', { content: '再问' }),
    ]
    const model = buildStreamModel(events)
    const turn = model.turns[0]
    if (turn === undefined) throw new Error('missing turn')
    return { turn, model }
  }

  function foldedOnce(options: { processDisplay?: 'fold' | 'expand'; failed?: boolean } = {}): {
    folded: boolean
    summary: string
    model: ReturnType<typeof buildStreamModel>
  } {
    const { turn, model } = foldEvents(options)
    return {
      ...foldOfTurn(turn, false, { processDisplay: options.processDisplay ?? 'fold', focusSeq: null }),
      model,
    }
  }

  it('两个工具、无失败、非末回合 ⇒ 折；摘要报工具数/消息数/用时', () => {
    const decision = foldedOnce()
    expect(decision.folded).toBe(true)
    expect(decision.summary).toContain('2 个工具调用')
    expect(decision.summary).toContain('1 条消息')
  })

  it('★ 最后一个回合（正在跑的那条）永不折', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      assistant([toolCall('a'), toolCall('b')]),
      result('a', 'ok'),
      result('b', 'ok'),
    ])
    const last = model.turns[model.turns.length - 1]
    if (last === undefined) throw new Error('missing turn')
    expect(foldOfTurn(last, true, { processDisplay: 'fold' }).folded).toBe(false)
  })

  it('有失败不折（错误就该吵）', () => {
    expect(foldedOnce({ failed: true }).folded).toBe(false)
  })

  it('只有 1 个工具不折', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      assistant([toolCall('a')]),
      result('a', 'ok'),
      ev('message/user', { content: '再问' }),
    ])
    const turn = model.turns[0]
    if (turn === undefined) throw new Error('missing turn')
    expect(foldOfTurn(turn, false, { processDisplay: 'fold' }).folded).toBe(false)
  })

  it('偏好 expand ⇒ 全摊开', () => {
    expect(foldedOnce({ processDisplay: 'expand' }).folded).toBe(false)
  })

  it('刚跳中的回合不折；跳到别处照折', () => {
    const { turn } = foldEvents()
    const userSeq = turn.user?.event.seq
    if (userSeq === undefined) throw new Error('missing user seq')
    expect(foldOfTurn(turn, false, { processDisplay: 'fold', focusSeq: userSeq }).folded).toBe(false)
    expect(foldOfTurn(turn, false, { processDisplay: 'fold', focusSeq: 999_999 }).folded).toBe(true)
  })
})

describe('回合徽章 / 刻度 / dock / 统计', () => {
  it('动作行读数：token 总数取回合累计，用时取最后一条 assistant 到回合首事件', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '问' }),
      assistant([text('答')], { usage: { promptTokens: 1000, completionTokens: 200 } }),
    ])
    const turn = model.turns[0]
    if (turn === undefined) throw new Error('missing turn')
    const badge = turnBadge(turn)
    expect(badge.tokens).toBe(1200)
    expect(badge.durationMs).toBeGreaterThan(0)
  })

  it('刻度文案 = 用户首句 + 第一段回答；系统注入不占刻度', () => {
    const model = buildStreamModel([
      ev('message/user', { content: '  这句话是用户说的第一句  ' }),
      assistant([{ type: 'reasoning', text: '想' }, text('第一段回答正文')]),
      ev('message/user', { content: '[system 纠正] 补一句' }),
      assistant([text('好')]),
    ])
    const anchors = turnAnchors(model)
    expect(anchors.length).toBe(1)
    expect(anchors[0]?.label).toBe('这句话是用户说的第一句 — 第一段回答正文')
    expect(model.turns[0]?.user?.event.seq).toBe(anchors[0]?.seq)
  })

  it('任务清单取最后一份整表（todo/update 是全量替换）', () => {
    const events = [
      ev('todo/update', { todos: [{ id: '1', content: '旧', status: 'pending' }] }),
      ev('todo/update', {
        todos: [
          { id: '1', content: '写测试', status: 'completed' },
          { id: '2', content: '跑绿灯', status: 'in_progress' },
        ],
      }),
    ]
    expect(latestTodos(events)).toEqual([
      { id: '1', content: '写测试', status: 'completed' },
      { id: '2', content: '跑绿灯', status: 'in_progress' },
    ])
    expect(latestTodos([ev('message/user', { content: '没有清单' })])).toEqual([])
  })

  it('统计：缓存命中只在 provider 真给过 cachedTokens 时非 null', () => {
    const withoutCache = sessionStats([
      ev('message/user', { content: '问' }),
      assistant([text('答')], { usage: { promptTokens: 10, completionTokens: 2 } }),
    ])
    expect(withoutCache.cachedTokens).toBeNull()
    const withCache = sessionStats([
      ev('message/user', { content: '问' }),
      assistant([text('答')], { usage: { promptTokens: 10, completionTokens: 2, cachedTokens: 5 } }),
      assistant([text('再答')], { usage: { promptTokens: 10, completionTokens: 2, cachedTokens: 5 } }),
    ])
    expect(withCache.cachedTokens).toBe(10)
  })
})
