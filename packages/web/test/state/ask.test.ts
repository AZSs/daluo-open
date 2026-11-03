/**
 * `ask/requested` → `PendingAsk` 的投影判据（`spec/ask-channel.md` 决策 1）。
 *
 * 为什么单独判这一层：`AskBar` 只拿 `PendingAsk` 画，事件里的 **`kind` / `permissionOptions` /
 * `origin`（对象，不是字符串）/ `multiSelect`** 一旦在这里被丢，界面就会「画得出来但答不对」——
 * 2026-11-03 用户实测踩到的就是这一层的下游（审批条整个不显示）。这里逐字段钉住投影。
 */
import { describe, expect, it } from 'vitest'

import { projectAsk } from '../../src/state/ask.ts'
import type { Ev } from '../../src/lib/types.ts'

const base = { seq: 1, ts: '2026-11-03T00:00:00.000Z' }

describe('projectAsk：提问档（kind=question）', () => {
  it('候选（label/description）+ multiSelect 原样投影；权限选项表为空', () => {
    const ask = projectAsk({
      ...base,
      type: 'ask/requested',
      id: 'ask-1',
      kind: 'question',
      question: '你指的是哪个？',
      options: [
        { label: '继续下一步', description: '接着上一轮做' },
        { label: '换一个话题' },
      ],
      multiSelect: true,
    } as Ev)
    expect(ask).not.toBeNull()
    expect(ask?.kind).toBe('question')
    expect(ask?.question).toBe('你指的是哪个？')
    expect(ask?.options).toEqual([
      { label: '继续下一步', description: '接着上一轮做' },
      { label: '换一个话题' },
    ])
    expect(ask?.multiSelect).toBe(true)
    expect(ask?.permissionOptions).toEqual([])
  })
})

describe('projectAsk：权限档（kind=permission）', () => {
  it('permissionOptions（optionId/label/description/effect）、riskLevel、origin、toolName、input 全带出', () => {
    const ask = projectAsk({
      ...base,
      type: 'ask/requested',
      id: 'ask-2',
      kind: 'permission',
      question: '要跑这条命令吗？',
      permissionOptions: [
        { optionId: 'allow-once', label: '允许一次', effect: { kind: 'allow' } },
        { optionId: 'deny', label: '拒绝', effect: { kind: 'deny' } },
      ],
      allowModify: true,
      riskLevel: 'high',
      toolName: 'bash',
      input: { command: 'rm -rf /tmp/x' },
      origin: { kind: 'subagent', agentId: 'sa-1', childSessionId: 'sa-1', parentSessionId: 'p-1', description: '整理目录' },
    } as Ev)
    expect(ask?.kind).toBe('permission')
    expect(ask?.permissionOptions.map((o) => o.optionId)).toEqual(['allow-once', 'deny'])
    expect(ask?.allowModify).toBe(true)
    expect(ask?.riskLevel).toBe('high')
    expect(ask?.toolName).toBe('bash')
    expect(ask?.input).toEqual({ command: 'rm -rf /tmp/x' })
    expect(ask?.origin).toEqual({ kind: 'subagent', agentId: 'sa-1', description: '整理目录' })
  })

  it('缺 kind 的旧事件按权限档收（不猜成提问）；非法 riskLevel / 半截 origin 丢掉而不是画半个徽章', () => {
    const ask = projectAsk({
      ...base,
      type: 'ask/requested',
      id: 'ask-3',
      question: '旧的确认',
      riskLevel: 'nonsense',
      origin: { kind: 'subagent' },
    } as Ev)
    expect(ask?.kind).toBe('permission')
    expect(ask?.riskLevel).toBeUndefined()
    expect(ask?.origin).toBeUndefined()
    expect(ask?.multiSelect).toBe(false)
    expect(ask?.allowModify).toBe(false)
  })
})
