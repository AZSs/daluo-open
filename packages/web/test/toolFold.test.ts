import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ThreadToolCallData } from '../src/api.ts'
import { 工具组 } from '../src/components/Thread.tsx'
import { 折叠可见, 变化量文案 } from '../src/toolFold.ts'
import type { 运行快照 } from '../src/toolState.ts'

/**
 * **[AC-72] 工具行折叠（`D-24` 第十三刀）**：默认折叠，**只藏已完成**；进行中 / 失败 / 中断
 * （进程退出留下的悬挂调用）一律可见。摘要仍统计全部调用，并标出折了几条。
 * `+N −M` 只在本轮变化数据真的取到时显示（不编数字）。
 */
const 调用 = (id: string, state: 'running' | 'done' | 'error'): ThreadToolCallData => ({
  toolCallId: id,
  toolName: 'bash',
  input: { command: id },
  state,
})

const 快照 = (在跑: readonly string[] = []): 运行快照 => ({ 会话在跑: 在跑.length > 0, 在跑调用: new Set(在跑) })

const 画 = (calls: readonly ThreadToolCallData[], 改动?: { added: number; removed: number }): string =>
  renderToStaticMarkup(
    createElement(工具组, {
      calls,
      seq: 10,
      运行快照: 快照(calls.filter((c) => c.state === 'running').map((c) => c.toolCallId)),
      ...(改动 === undefined ? {} : { 改动 }),
    }),
  )

describe('[AC-72] 工具行折叠', () => {
  it('★ 默认折叠只藏已完成：进行中/失败/中断都可见', () => {
    const { 可见, 折叠数 } = 折叠可见([调用('a', 'done'), 调用('b', 'done'), 调用('c', 'running'), 调用('d', 'error')], false)
    expect(可见.map((x) => x.toolCallId)).toEqual(['c', 'd'])
    expect(折叠数).toBe(2)
  })

  it('★ 展开后全部可见、折叠数为 0（不必画切换按钮）', () => {
    const { 可见, 折叠数 } = 折叠可见([调用('a', 'done'), 调用('c', 'running')], true)
    expect(可见).toHaveLength(2)
    expect(折叠数).toBe(0)
  })

  it('★ 变化量：取不到 / 0+0 不显示；有数字才写 +N −M', () => {
    expect(变化量文案(undefined)).toBe('')
    expect(变化量文案({ added: 0, removed: 0 })).toBe('')
    expect(变化量文案({ added: 5, removed: 1 })).toBe('+5 −1')
  })

  it('★ 渲染：默认折叠，摘要统计全部、标出折了几条，已完成行不画', () => {
    const html = 画([调用('done-a', 'done'), 调用('done-b', 'done'), 调用('live-c', 'running'), 调用('bad-d', 'error')])
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('2 条已折叠')
    expect(html, '摘要统计全部 4 条').toContain('跑了 4 条命令')
    expect(html).not.toContain('done-a')
    expect(html).not.toContain('done-b')
    expect(html, '★ 进行中行必须可见').toContain('live-c')
    expect(html, '★ 失败行必须可见').toContain('bad-d')
  })

  it('★ 中断（投影 running 但早就不在了）也强制可见', () => {
    // 会话没在跑、集合为空 ⇒ 这一条是「中断」而不是「进行中」
    const html = renderToStaticMarkup(
      createElement(工具组, { calls: [调用('old-call', 'running')], seq: 10, 运行快照: 快照() }),
    )
    expect(html).toContain('old-call')
    expect(html).toContain('中断')
  })

  it('★ 本轮变化量挂到摘要上（只有真取到数据时）', () => {
    expect(画([调用('x', 'done')], { added: 5, removed: 1 })).toContain('+5 −1')
    expect(画([调用('x', 'done')])).not.toContain('+0 −0')
  })
})
