/**
 * 轨迹视图的真输出判据（`renderToStaticMarkup`，不需要 jsdom）：
 * 表结构（`.trajpane/.trajtool/.trajstat/.trajscroll/.trajtable/.trajrow/.trajlab/.kindtag/.turntag`）、
 * 行列对齐（每行 td 数 = 列数）、kind 徽章样式档、Turn 标签只标回合首行、空/失败/未选会话如实说、
 * 视图切换条（`#tab-chat`/`#tab-traj` 的 aria-selected）。
 *
 * 交互（切页签、真正取数）不在这一层测：切页签的状态归 Lead 接线；取数编排在 `load.test.ts` 用假 api 覆盖。
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { buildTable } from '../../src/traj/model.ts'
import { TrajectoryPane, TrajectoryTabs, TrajectoryView } from '../../src/traj/TrajectoryView.tsx'
import type { TrajectoryState } from '../../src/traj/load.ts'
import { 示例轨迹 } from './fixture.ts'

function render(node: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(node)
}

const ready: TrajectoryState = { kind: 'ready', session: 's1.jsonl', table: buildTable(示例轨迹()) }

function renderPane(state: TrajectoryState): string {
  return render(createElement(TrajectoryPane, { state }))
}

describe('TrajectoryPane：一张平表，行列对齐', () => {
  it('骨架类/id + 工具栏计数 + 表头', () => {
    const html = renderPane(ready)
    expect(html).toContain('class="trajpane" id="trajpane"')
    expect(html).toContain('class="trajtool"')
    expect(html).toContain('class="trajstat" id="traj-stat"')
    expect(html).toContain('1 回合 · 7 行 · 1 次工具调用')
    expect(html).toContain('class="trajtable" id="traj-table"')
    for (const label of ['种类', 'seq', '位置', '子调用', '摘要', '耗时']) expect(html).toContain(`<th scope="col">${label}</th>`)
    expect(html).not.toContain('token</th>')
  })

  it('每行 td 数 = 列数（6 列；表头 th 也是 6 个）', () => {
    const html = renderPane(ready)
    expect([...html.matchAll(/<th scope="col">/g)]).toHaveLength(6)
    const rows = html.split('<tr class="trajrow"').slice(1)
    expect(rows).toHaveLength(7)
    for (const row of rows) expect([...row.matchAll(/<td /g)]).toHaveLength(6)
  })

  it('kind 徽章带样式档；Turn 标签只标回合首行一次；`data-turn-start` 只出现一次', () => {
    const html = renderPane(ready)
    expect(html).toContain('class="kindtag kt-tool">TOOL<')
    expect(html).toContain('class="kindtag kt-user">USER<')
    expect(html).toContain('class="kindtag kt-sub">SUBAGENT<')
    expect(html).toContain('class="kindtag kt-sys">GOAL<')
    expect(html).toContain('class="turntag">Turn 1<')
    expect([...html.matchAll(/class="turntag"/g)]).toHaveLength(1)
    expect([...html.matchAll(/data-turn-start="true"/g)]).toHaveLength(1)
  })

  it('工具行摘要用等宽档；位置列写 前置 / Turn / Turn·Step；耗时列来自投影', () => {
    const html = renderPane(ready)
    expect(html).toContain('class="trajtext mono"')
    expect(html).toContain('>前置<')
    expect(html).toContain('>Turn 1<')
    expect(html).toContain('>Turn 1 · Step 1<')
    expect(html).toContain('>1秒<')
    expect(html).toContain('>5→6<')
    expect(html).toContain('>call-1<')
  })

  it('没有逐格 token 时表里没有 token 列（不摆假列）；有则多一列', () => {
    expect(renderPane(ready)).not.toContain('token')
    const 带token = 示例轨迹()
    const 子代理格 = 带token.turns[0]?.steps[1]?.cells[0]
    if (子代理格 === undefined) throw new Error('fixture 缺子代理格')
    子代理格.tokens = 1180
    const html = renderPane({ kind: 'ready', session: 's1.jsonl', table: buildTable(带token) })
    expect(html).toContain('<th scope="col">token</th>')
    expect(html).toContain('>1.2K<')
  })
})

describe('TrajectoryPane：空 / 失败 / 未选会话都如实说（不画空表）', () => {
  it('空投影：说没有可显示的轨迹，且不渲染表', () => {
    const html = renderPane({ kind: 'empty', session: 's1.jsonl' })
    expect(html).toContain('id="traj-state"')
    expect(html).toContain('data-state="empty"')
    expect(html).toContain('这个会话还没有可显示的轨迹。')
    expect(html).not.toContain('id="traj-table"')
    expect(html).toContain('>没有可显示的轨迹<')
  })

  it('取不到：服务端原话进页面（不静默、不画空表）', () => {
    const html = renderPane({ kind: 'error', session: 's1.jsonl', message: '轨迹取不到：会话文件不存在：s1.jsonl' })
    expect(html).toContain('data-state="error"')
    expect(html).toContain('轨迹取不到：会话文件不存在：s1.jsonl')
    expect(html).not.toContain('id="traj-table"')
    expect(html).toContain('>轨迹取不到<')
  })

  it('未选会话：说先选会话；读取中：说在取', () => {
    const 未选 = renderPane({ kind: 'no-session' })
    expect(未选).toContain('data-state="no-session"')
    expect(未选).toContain('还没有选会话')
    expect(未选).not.toContain('id="traj-table"')

    const 读取中 = renderPane({ kind: 'loading', session: 's1.jsonl' })
    expect(读取中).toContain('data-state="loading"')
    expect(读取中).toContain('读取轨迹…')
    expect(读取中).not.toContain('id="traj-table"')
  })
})

describe('TrajectoryView：取数壳的首帧（SSR 不跑 effect）', () => {
  it('session null → 未选会话文案，且不求数', () => {
    const html = render(createElement(TrajectoryView, { session: null }))
    expect(html).toContain('还没有选会话')
    expect(html).not.toContain('id="traj-table"')
  })

  it('session 非 null → 先显示「读取中」（服务端结果由 effect 到）', () => {
    const html = render(createElement(TrajectoryView, { session: { root: '/w', name: 's1.jsonl' } }))
    expect(html).toContain('读取轨迹…')
    expect(html).toContain('data-state="loading"')
  })
})

describe('TrajectoryTabs：对话 / 轨迹 的 aria-selected 只说一件事', () => {
  it('events 档：对话选中；trajectory 档：轨迹选中', () => {
    const events = render(createElement(TrajectoryTabs, { mode: 'events', onMode: () => undefined }))
    expect(events).toContain('class="tabs"')
    expect(events).toMatch(/id="tab-chat"[^>]*aria-selected="true"/)
    expect(events).toMatch(/id="tab-traj"[^>]*aria-selected="false"/)
    expect(events).toContain('>对话<')
    expect(events).toContain('>轨迹<')

    const trajectory = render(createElement(TrajectoryTabs, { mode: 'trajectory', onMode: () => undefined }))
    expect(trajectory).toMatch(/id="tab-chat"[^>]*aria-selected="false"/)
    expect(trajectory).toMatch(/id="tab-traj"[^>]*aria-selected="true"/)
  })
})
