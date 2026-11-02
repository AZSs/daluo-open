import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { taskRows, parseTasks } from '../../src/tasks/tasks.ts'
import type { TaskRowView } from '../../src/tasks/tasks.ts'
import { TaskMenu, TasksSection } from '../../src/tasks/Tasks.tsx'
import { TaskMenuView, TasksButtonView, TasksSectionView } from '../../src/tasks/TasksView.tsx'

import { fakeEvent, firstHost, hosts, invoke, propOf, textOf } from '../terminal/fixtures.ts'

/**
 * 任务区两个视图的结构/交互判据（旧页 `renderTaskSection` / `renderTasks` 的 DOM 逐字对齐）：
 * - 侧栏段：`.taskArea#taskarea` > `.taskHead`（`.taskTitle` + `.taskCount#task-head-count`）+ `#tasklist`；
 * - 菜单：`.taskmenu#taskmenu[role=menu]`，行 `.taskrow[data-state]` > `.tcmd` + `.tmeta`（+ 运行中行的「停止」），
 *   点行展开 `pre.taskout`；
 * - 触发钮：`.branchchip#tasks`（0 个任务时 hidden）。
 */

const NOW = Date.parse('2026-11-02T09:00:00.000Z')

function rowsOf(tasks: unknown[]): TaskRowView[] {
  return taskRows(parseTasks({ tasks }), NOW)
}

function sampleRows(): TaskRowView[] {
  return rowsOf([
    {
      taskId: 't-1',
      command: 'npm run dev',
      status: 'running',
      startedAt: new Date(NOW - 12_000).toISOString(),
      outputTail: 'listening on :5173',
      outputBytes: 19,
    },
    {
      taskId: 't-2',
      command: 'npm test',
      status: 'completed',
      startedAt: new Date(NOW - 7_200_000).toISOString(),
      exitCode: 0,
      outputTail: '',
      outputBytes: 0,
    },
  ])
}

function sectionMarkup(node: ReturnType<typeof TaskMenuView> | ReturnType<typeof TasksSectionView>): string {
  return renderToStaticMarkup(node)
}

describe('TasksSectionView：侧栏底部任务段（决策 63：行收一档）', () => {
  it('★ 段头是「任务 + 计数」，行只给 命令 + 状态·用时（没有停止/展开）', () => {
    const html = sectionMarkup(createElement(TasksSectionView, { rows: sampleRows(), error: null }))
    expect(html).toContain('class="taskArea" id="taskarea"')
    expect(html).toContain('class="taskHead"')
    expect(html).toContain('class="taskTitle"')
    expect(html).toContain('class="taskCount" id="task-head-count">2</span>')
    expect(html).toContain('id="tasklist"')
    expect(html).toContain('class="taskrow" data-state="running"')
    expect(html).toContain('class="tcmd">npm run dev</span>')
    expect(html).toContain('class="tmeta">运行中 · 12s</span>')
    expect(html).toContain('class="taskrow" data-state="completed"')
    expect(html).not.toContain('停止')
    expect(html).not.toContain('taskout')
  })

  it('★ 空态：没有任务说「还没有任务」、计数留白；取不到任务如实说原因', () => {
    const empty = sectionMarkup(createElement(TasksSectionView, { rows: [], error: null }))
    expect(empty).toContain('class="taskEmpty">还没有任务</div>')
    expect(empty).toContain('class="taskCount" id="task-head-count"></span>')
    const failed = sectionMarkup(createElement(TasksSectionView, { rows: [], error: '连不上服务端' }))
    expect(failed).toContain('class="taskEmpty">取不到任务：连不上服务端</div>')
  })
})

describe('TaskMenuView：会话头浮层（停止 / 展开输出尾巴）', () => {
  it('★ 开着才可见；运行中的行才有「停止」；每行点一下展开输出', () => {
    const open = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: true,
        rows: sampleRows(),
        error: null,
        expandedId: null,
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(open).toContain('class="taskmenu" id="taskmenu" role="menu"')
    expect(open).not.toContain('hidden')
    expect(open).toContain('class="btn" type="button">停止</button>')
    // 只有一条行有「停止」：已完成那条没有
    expect(open.match(/停止<\/button>/g)).toHaveLength(1)
    expect(open).toContain('class="tmeta">已完成 · 2h</span>')

    const closed = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: false,
        rows: [],
        error: null,
        expandedId: null,
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(closed).toContain('hidden=""')
  })

  it('★ 展开：输出尾巴进 pre.taskout；空输出给「（还没有输出）」；截断补一句', () => {
    const rows = sampleRows()
    const node = TaskMenuView({
      open: true,
      rows,
      error: null,
      expandedId: 't-1',
      onToggleRow: () => undefined,
      onStop: () => undefined,
    })
    const menus = hosts(node, 'pre')
    expect(propOf(menus[0] as (typeof menus)[number], 'className')).toBe('taskout')
    expect(textOf(menus[0] as (typeof menus)[number])).toBe('listening on :5173')

    const emptyOutput = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: true,
        rows,
        error: null,
        expandedId: 't-2',
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(emptyOutput).toContain('（还没有输出）')

    const truncated = rowsOf([
      { taskId: 't-3', command: 'x', status: 'completed', startedAt: '', outputTail: 'tail', outputBytes: 9, truncated: true },
    ])
    const truncatedHtml = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: true,
        rows: truncated,
        error: null,
        expandedId: 't-3',
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(truncatedHtml).toContain('tail\n（输出超限，只留了最新的部分）')
  })

  it('★ 交互：点行切展开；点「停止」不发散到行点击（旧页 stopPropagation）', () => {
    const onToggleRow = vi.fn()
    const onStop = vi.fn()
    const node = TaskMenuView({
      open: true,
      rows: sampleRows(),
      error: null,
      expandedId: null,
      onToggleRow,
      onStop,
    })
    const row = firstHost(node, 'div') // `.taskmenu` 本身
    expect(propOf(row, 'className')).toBe('taskmenu')
    const rows = hosts(node, 'div').filter((host) => propOf(host, 'className') === 'taskrow')
    expect(rows).toHaveLength(2)
    invoke(rows[0] as (typeof rows)[number], 'onClick')
    expect(onToggleRow).toHaveBeenCalledWith('t-1')

    const stopButton = hosts(node, 'button')[0]
    if (stopButton === undefined) throw new Error('停止钮缺了')
    const event = fakeEvent({ stopPropagation: vi.fn() })
    invoke(stopButton, 'onClick', event)
    expect(event.stopPropagation).toHaveBeenCalled()
    expect(onStop).toHaveBeenCalledWith('t-1')
  })

  it('没任务时菜单体是空的（旧页 0 个任务不画行）；取不到时写一行原因', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: true,
        rows: [],
        error: null,
        expandedId: null,
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(emptyHtml).not.toContain('taskEmpty')
    const failedHtml = renderToStaticMarkup(
      createElement(TaskMenuView, {
        open: true,
        rows: [],
        error: 'boom',
        expandedId: null,
        onToggleRow: () => undefined,
        onStop: () => undefined,
      }),
    )
    expect(failedHtml).toContain('取不到任务：boom')
  })
})

describe('TasksButtonView / 容器组件', () => {
  it('★ 触发钮：.branchchip#tasks，0 个任务时 hidden，aria-expanded 跟随开合', () => {
    const visible = renderToStaticMarkup(createElement(TasksButtonView, { count: 2, open: false, onClick: () => undefined }))
    expect(visible).toContain('class="branchchip" id="tasks"')
    expect(visible).toContain('aria-haspopup="menu"')
    expect(visible).toContain('aria-expanded="false"')
    expect(visible).toContain('任务 2</button>')
    expect(visible).toContain('title="后台任务（这个服务进程里的 2 个）"')
    const hidden = renderToStaticMarkup(createElement(TasksButtonView, { count: 0, open: true, onClick: () => undefined }))
    expect(hidden).toContain('hidden=""')
    expect(hidden).toContain('aria-expanded="true"')
  })

  it('★ 容器组件首帧（effects 未跑）也能画出确定形态：段画空态、菜单默认收起', () => {
    const section = renderToStaticMarkup(createElement(TasksSection, {}))
    expect(section).toContain('还没有任务')
    const menu = renderToStaticMarkup(createElement(TaskMenu, {}))
    expect(menu).toContain('id="tasks"')
    expect(menu).toContain('hidden=""')
  })
})
