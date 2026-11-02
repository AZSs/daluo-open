import { describe, expect, it } from 'vitest'

import {
  TASK_EMPTY_TEXT,
  TASK_NO_OUTPUT_TEXT,
  TASK_POLL_MS,
  TASK_TRUNCATED_TEXT,
  emptyText,
  elapsedText,
  outputText,
  parseTasks,
  shouldPoll,
  statusLabel,
  taskButtonText,
  taskButtonTitle,
  taskCountText,
  taskRows,
} from '../../src/tasks/tasks.ts'
import { taskMenuStyle } from '../../src/tasks/position.ts'

/**
 * 任务区的纯函数判据：`GET /tasks` 回包解析、行文案（状态词/用时）、轮询判定、空态/失败、输出尾巴。
 *
 * 状态词与用时口径来自 `core/jobs.ts`（旧页 `jobs-core` 原样移植，那边另有判据）；
 * 这里钉的是「一行怎么拼」与「什么时候该轮询 / 该说什么话」。
 */
const NOW = Date.parse('2026-11-02T09:00:00.000Z')

function payload(tasks: unknown[]): unknown {
  return { tasks }
}

function task(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    taskId: 't-1',
    command: 'npm run dev',
    status: 'running',
    startedAt: '2026-11-02T08:59:48.000Z',
    outputTail: '',
    outputBytes: 0,
    ...over
  }
}

describe('parseTasks：回包 → 行（坏条目丢掉，不认识的包当空列表）', () => {
  it('★ 合法条目逐项读出；exitCode/truncated 只在有值时保留', () => {
    const tasks = parseTasks(
      payload([
        task({ status: 'completed', exitCode: 0, truncated: true, outputTail: 'done', outputBytes: 4 }),
        task({ taskId: 't-2', command: '', startedAt: '', outputTail: '', status: 7 }),
      ]),
    )
    expect(tasks).toHaveLength(2)
    expect(tasks[0]).toEqual({
      taskId: 't-1',
      command: 'npm run dev',
      status: 'completed',
      startedAt: '2026-11-02T08:59:48.000Z',
      outputTail: 'done',
      outputBytes: 4,
      exitCode: 0,
      truncated: true,
    })
    // 非字符串 status 落成 'unknown'（行不许空白），缺 command/startedAt 给空串
    expect(tasks[1]).toMatchObject({ taskId: 't-2', command: '', startedAt: '', status: 'unknown', outputBytes: 0 })
    expect(tasks[1]?.exitCode).toBeUndefined()
    expect(tasks[1]?.truncated).toBeUndefined()
  })

  it('坏条目丢掉（缺 taskId 的行没法操作）；包形状不认 ⇒ 空数组（旧页 (j&&j.tasks)||[] 同口径）', () => {
    expect(parseTasks(payload([{ command: 'x' }, null, 'row', task({ taskId: '' })]))).toEqual([])
    expect(parseTasks(null)).toEqual([])
    expect(parseTasks({ tasks: 'x' })).toEqual([])
    expect(parseTasks({})).toEqual([])
  })
})

describe('taskRows：一行 = 命令 + 状态·用时（旧页 renderTaskSection 同款）', () => {
  it('★ 运行中带用时；命令空就用 taskId；坏时间不画悬空的「 · 」', () => {
    const rows = taskRows(
      parseTasks(
        payload([
          task(),
          task({ taskId: 't-2', command: '', status: 'error', startedAt: '' }),
          task({ taskId: 't-3', status: 'completed', exitCode: 2, startedAt: '2026-11-02T07:00:00.000Z' }),
        ]),
      ),
      NOW,
    )
    expect(rows[0]?.command).toBe('npm run dev')
    expect(rows[0]?.meta).toBe('运行中 · 12s')
    expect(rows[1]?.command).toBe('t-2')
    expect(rows[1]?.meta).toBe('失败')
    expect(rows[2]?.meta).toBe('已完成 · 2h')
    expect(rows[0]?.state).toBe('running')
  })

  it('状态词与用时口径（与 core/jobs 一致；认不出也说「未知」）', () => {
    expect(statusLabel('running')).toBe('运行中')
    expect(statusLabel('completed')).toBe('已完成')
    expect(statusLabel('stopped')).toBe('已停止')
    expect(statusLabel('error')).toBe('失败')
    expect(statusLabel('weird')).toBe('未知')
    expect(elapsedText('2026-11-02T08:59:48.000Z', NOW)).toBe('12s')
    expect(elapsedText('2026-11-02T08:35:00.000Z', NOW)).toBe('25m')
    expect(elapsedText('', NOW)).toBe('')
    expect(elapsedText('不是时间', NOW)).toBe('')
  })
})

describe('轮询、计数与空态文案', () => {
  it('★ 只在有人看时轮询：watching 或还有 running；跑完就停（否则底部段每 3 秒空转）', () => {
    expect(shouldPoll([], true)).toBe(true)
    expect(shouldPoll([], false)).toBe(false)
    expect(shouldPoll(parseTasks(payload([task()])), false)).toBe(true)
    expect(shouldPoll(parseTasks(payload([task({ status: 'completed' })])), false)).toBe(false)
    expect(TASK_POLL_MS).toBe(3000)
  })

  it('★ 空态：取不到就说原因（旧页静默画空列表，这里按新要求如实说）', () => {
    expect(emptyText(null)).toBe(TASK_EMPTY_TEXT)
    expect(emptyText('连不上服务端')).toBe('取不到任务：连不上服务端')
    expect(taskCountText(0)).toBe('')
    expect(taskCountText(3)).toBe('3')
  })

  it('按钮文案与 title（旧页 renderTasks 的两串）', () => {
    expect(taskButtonText(2)).toBe('任务 2')
    expect(taskButtonTitle(2)).toBe('后台任务（这个服务进程里的 2 个）')
  })
})

describe('outputText：展开的输出尾巴', () => {
  it('★ 空输出给「（还没有输出）」；截断过再补一句；正常输出原样', () => {
    const base = parseTasks(payload([task()]))[0]
    if (base === undefined) throw new Error('行没造出来')
    expect(outputText(base)).toBe(TASK_NO_OUTPUT_TEXT)
    expect(outputText({ ...base, outputTail: 'hello' })).toBe('hello')
    expect(outputText({ ...base, outputTail: 'hello', truncated: true })).toBe(`hello\n${TASK_TRUNCATED_TEXT}`)
    expect(outputText({ ...base, truncated: true })).toBe(`${TASK_NO_OUTPUT_TEXT}\n${TASK_TRUNCATED_TEXT}`)
  })
})

describe('taskMenuStyle：钮矩形（视觉坐标）→ 菜单落点（布局坐标）', () => {
  it('★ left = max(8, round(rect.left / scale))，top = round(rect.bottom / scale + 6)', () => {
    expect(taskMenuStyle({ left: 100, bottom: 50 }, 1)).toEqual({ left: 100, top: 56 })
    expect(taskMenuStyle({ left: 100, bottom: 50 }, 2)).toEqual({ left: 50, top: 31 })
    // 贴左边：夹到 8（旧页 Math.max(8, …)）
    expect(taskMenuStyle({ left: 2, bottom: 10 }, 1)).toEqual({ left: 8, top: 16 })
    // 坏缩放当 1
    expect(taskMenuStyle({ left: 100, bottom: 50 }, 0)).toEqual({ left: 100, top: 56 })
  })
})
