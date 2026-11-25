import { describe, expect, it } from 'vitest'

import { DARK } from '../src/tui/theme.ts'
import { bodyLines, emptyTui, pushToolCall, resolveTool } from '../src/tui/screen.ts'

/**
 * **子执行体（子代理 / 验证者 / 成员）的工具事件不进主面板**（2026-11-25 用户裁定；取代 `spec/tui.md` 刀73）。
 *
 * 现场（用户截图）：一次并行分析里，子代理的 `bash` / `read_file` 被画成一张张带文件正文预览的工具卡，
 * 十几张铺满主面板——真正要看的父级回复被挤到屏外，读起来是「主代理莫名其妙在调一堆工具」。
 *
 * 新口径：主面板只留**父级那一张卡**（`subagent` / `verify_work` 的调用与结果，它们是主代理自己的工具调用）；
 * 子会话的完整轨迹在它自己的日志里（`daluo log <子会话>`）。后台子代理本来就走 `静默` 不转发（刀73），
 * 这条把**前台**也统一了。
 */
const 子 = (kind: 'subagent' | 'verify' | 'teammate' | 'workflow-node' = 'subagent', label?: string) => ({
  kind,
  id: 'sub-9f3c2a1b-0000-4000-8000-000000000000',
  ...(label === undefined ? {} : { label }),
})

describe('子执行体的工具事件不进主面板（2026-11-25）', () => {
  it('★ 子代理的调用不产生任何条目 / 任何屏上行', () => {
    const m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'read_file', summary: '/tmp/x.txt', agent: 子('subagent', 'log-forensics') })
    expect(m.entries, '不追加条目').toHaveLength(0)
    const 屏 = bodyLines(m, DARK, 80).join('\n')
    expect(屏, '不画工具卡').not.toContain('read_file')
    expect(屏, '也不画来源标签').not.toContain('子代理')
  })

  it('★ 验证者 / 成员 / 工作流节点同一条规则（不是只对子代理特判）', () => {
    for (const kind of ['verify', 'teammate', 'workflow-node'] as const) {
      const m = pushToolCall(emptyTui(), { toolCallId: `c-${kind}`, toolName: 'bash', summary: 'ls', agent: 子(kind) })
      expect(m.entries, kind).toHaveLength(0)
    }
  })

  it('★ 子结果也不会凭空造行（`resolveTool` 找不到配对就忽略）', () => {
    const m = resolveTool(pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'bash', summary: 'ls', agent: 子() }), 'c1', true, '输出')
    expect(m.entries).toHaveLength(0)
  })

  it('★ 主代理自己的工具行**一个字都不变**（老形态不退化）', () => {
    const m = pushToolCall(emptyTui(), { toolCallId: 'c1', toolName: 'read_file', summary: '/tmp/x.txt' })
    expect(m.entries).toHaveLength(1)
    const 头 = bodyLines(m, DARK, 80).find((l) => l.includes('read_file'))!
    expect(头, '还是「运行中」那个字形').toContain('◌')
    expect(头, '没有来源前缀').not.toContain('子代理')
  })

  it('★ 父级的 `subagent` 调用卡照常显示（它是主代理自己的工具调用，主人要看得到）', () => {
    const m = pushToolCall(emptyTui(), { toolCallId: 'c-parent', toolName: 'subagent', summary: '深入分析 pnpm monorepo' })
    const 头 = bodyLines(m, DARK, 120).find((l) => l.includes('subagent'))!
    expect(头).toContain('subagent')
    expect(头).toContain('深入分析 pnpm monorepo')
  })

  it('★ 过滤不破坏「流式尾固化」：子事件到达时那半句话照样落地（不粘到下一轮）', () => {
    const m = pushToolCall({ ...emptyTui(), streamTail: '先说一半' }, { toolCallId: 'c1', toolName: 'bash', summary: 'ls', agent: 子() })
    expect(m.streamTail, '尾被固化').toBe('')
    expect(m.entries, '固化的是助手那条，不是子代理的').toHaveLength(1)
    expect(m.entries[0]?.role).toBe('assistant')
    expect(m.entries[0]?.text).toContain('先说一半')
  })
})

/**
 * 活动面板（2026-11-25，对齐 claudecode 输入框下方那块）：子执行体的事件**不进转写**，
 * 但要有一行「它在干什么 / 跑了多久 / 烧了多少 token」。数据从同一条 `onToolCall` 来，
 * 按子会话 id 聚合成 `model.agents`；父调用收尾或整轮结束就撤行。
 */
import { agentLines, clearAgents, 记代理活动, 记代理用量 } from '../src/tui/screen.ts'
import { formatTokens } from '../src/tui/status-bar.ts'

const 记 = (m = emptyTui(), tool = 'read_file') => 记代理活动(m, { kind: 'subagent', id: 'sub-1', label: 'log-forensics', parentCallId: 'c-parent' }, tool, 1_000)

describe('子执行体活动面板（2026-11-25）', () => {
  it('★ 第一次事件开一行，第二次只更新计数与最新工具（不刷屏）', () => {
    const a = 记()
    expect(a.entries, '转写里仍然一条都不加').toHaveLength(0)
    expect(a.agents).toHaveLength(1)
    expect(a.agents[0]).toMatchObject({ id: 'sub-1', kind: 'subagent', label: 'log-forensics', count: 1, latest: 'read_file', parentCallId: 'c-parent' })
    const b = 记代理活动(a, { kind: 'subagent', id: 'sub-1', label: 'log-forensics' }, 'bash', 2_000)
    expect(b.agents).toHaveLength(1)
    expect(b.agents[0]).toMatchObject({ count: 2, latest: 'bash', startedAt: 1_000 })
  })

  it('★ 一行说清谁 / 在干什么 / 多久 / 几次；有 usage 才印 ↓tokens', () => {
    const m = 记代理用量(记(), 'sub-1', { promptTokens: 20_000, completionTokens: 1_500 })
    expect(agentLines(m.agents, 4_000, formatTokens)).toEqual([
      `↳ 子代理 log-forensics · read_file · 3s · 1 次 · ↓22k`,
    ])
  })

  it('★ 没有 usage 时不印 0（宁可没有，也不给一个假读数）', () => {
    expect(agentLines(记().agents, 1_000, formatTokens)[0]).not.toContain('↓')
  })

  it('★ 父调用收尾 ⇒ 它派的活动行一起撤；别的父调用不受影响', () => {
    const m = 记()
    const 别的 = 记代理活动(m, { kind: 'verify', id: 'v-1', parentCallId: 'c-other' }, 'bash', 1_000)
    const 收尾 = resolveTool(别的, 'c-parent', true, '')
    expect(收尾.agents.map((a) => a.id)).toEqual(['v-1'])
  })

  it('★ 超过 4 个折成「还有 N 个在跑」（面板不许把消息区挤没）', () => {
    let m = emptyTui()
    for (let i = 0; i < 6; i++) m = 记代理活动(m, { kind: 'workflow-node', id: `n${String(i)}` }, 'bash', 1_000)
    const 行 = agentLines(m.agents, 1_000, formatTokens)
    expect(行).toHaveLength(5)
    expect(行[4]).toBe('↳ 还有 2 个在跑')
  })

  it('★ clearAgents：整轮结束全撤（后台子代理本来就不进这块）', () => {
    expect(clearAgents(记()).agents).toHaveLength(0)
  })
})
