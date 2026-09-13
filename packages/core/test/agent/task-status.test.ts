import { describe, expect, it } from 'vitest'

import {
  FROM_ASYNC_AGENT,
  FROM_BACKGROUND,
  FROM_MEMBER_RUN,
  TASK_STATUS_LABEL,
  isTerminal,
  memberRunProse,
  statusLabel,
  type TaskStatus,
} from '../../src/agent/task-status.ts'

/**
 * 统一任务状态面（spec/tool-registry.md「统一执行态」）。
 *
 * 要锁死的性质：
 * ① **四套来源词表都能无损映射进四个统一态**，且映射表是 `Record<来源状态, TaskStatus>`——
 *    来源新增字面量会在**编译期**红（这是「一处维护」的机制，不是靠人记）；
 * ② 语义对齐**逐条钉住**（`stopped`/`interrupted`/`skipped` → `cancelled`；`error`/`failed` → `failed`）；
 * ③ **`memberRunProse` 不把「被中断」报成「已完成」**——这是统一之前真实存在的误报（回归钉子）；
 * ④ 标签**只有一份**（渲染点不再各写映射）。
 */
const UNIFIED: readonly TaskStatus[] = ['running', 'completed', 'failed', 'cancelled']

describe('映射表（穷尽 + 语义对齐）', () => {
  it('四个来源的映射键 = 各自的完整词表（删键即红；增键由 Record 类型在编译期红）', () => {
    expect(Object.keys(FROM_BACKGROUND).sort()).toEqual(['completed', 'error', 'running', 'stopped'])
    expect(Object.keys(FROM_ASYNC_AGENT).sort()).toEqual(['completed', 'failed', 'running', 'stopped'])
    expect(Object.keys(FROM_MEMBER_RUN).sort()).toEqual(['completed', 'failed', 'interrupted', 'running'])
  })

  it('★ 语义对齐逐条钉住（同义不同词的收敛）', () => {
    // 「被主动停」三种写法 → 统一 cancelled
    expect(FROM_BACKGROUND.stopped).toBe('cancelled')
    expect(FROM_ASYNC_AGENT.stopped).toBe('cancelled')
    expect(FROM_MEMBER_RUN.interrupted).toBe('cancelled')
    // 「失败」两种写法 → 统一 failed
    expect(FROM_BACKGROUND.error).toBe('failed')
    expect(FROM_ASYNC_AGENT.failed).toBe('failed')
    // 运行/完成一致
    expect(FROM_BACKGROUND.running).toBe('running')
    expect(FROM_MEMBER_RUN.completed).toBe('completed')
  })

  it('映射值都落在统一词表内（不引入第五个态）', () => {
    for (const table of [FROM_BACKGROUND, FROM_ASYNC_AGENT, FROM_MEMBER_RUN]) {
      for (const value of Object.values(table)) expect(UNIFIED).toContain(value)
    }
  })
})

describe('标签与终态（渲染唯一来源）', () => {
  it('每个统一态都有标签（不缺项）', () => {
    expect(Object.keys(TASK_STATUS_LABEL).sort()).toEqual([...UNIFIED].sort())
    expect(statusLabel('cancelled')).toBe('已停止')
    expect(statusLabel('failed')).toBe('失败')
  })

  it('isTerminal：只有 running 不是终态', () => {
    expect(isTerminal('running')).toBe(false)
    expect(isTerminal('completed')).toBe(true)
    expect(isTerminal('failed')).toBe(true)
    expect(isTerminal('cancelled')).toBe(true)
  })
})

describe('memberRunProse（★ 回归：被中断 ≠ 已完成）', () => {
  it('★ interrupted 不得报成「已完成」（统一前这里确实误报过）', () => {
    const text = memberRunProse('reviewer', { status: 'interrupted', reply: '写了一半' })
    expect(text).not.toContain('已完成')
    expect(text).toContain('已取消/被中断')
    expect(text).toContain('写了一半')
  })

  it('其余三态文案各自正确', () => {
    expect(memberRunProse('a', { status: 'running' })).toContain('仍在运行中')
    expect(memberRunProse('b', { status: 'failed', reply: 'boom' })).toContain('执行失败：boom')
    expect(memberRunProse('c', { status: 'completed', reply: 'ok' })).toContain('已完成')
  })

  it('缺 reply 时不炸（给出占位）', () => {
    expect(memberRunProse('d', { status: 'completed' })).toContain('(无文本产出)')
    expect(memberRunProse('e', { status: 'interrupted' })).toContain('(无文本产出)')
  })
})
