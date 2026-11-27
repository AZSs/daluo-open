import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { 交付物行 } from '../src/components/DeliverablesRow.tsx'
import { 交付物们 } from '../src/deliverables.ts'

/**
 * **[AC-35] 交付物行真的画出来（D-14）**：纯函数判据管不到「组件有没有画」——
 * 这一条用 `react-dom/server` **真渲染**，补的正是纯函数与界面之间的那段接线。
 */
describe('[AC-35] 交付物行渲染', () => {
  const 交付 = 交付物们([
    { toolName: 'send_file', input: { path: 'out/report.md' }, state: 'done' },
    { toolName: 'send_file', input: { path: 'out/data.csv' }, state: 'done' },
  ])

  it('★ 有交付 ⇒ 画出摘要与每个文件名（取 basename，不画整条路径）', () => {
    const html = renderToStaticMarkup(createElement(交付物行, { 交付 }))
    expect(html).toContain('本轮交付 2 个文件')
    expect(html).toContain('report.md')
    expect(html).toContain('data.csv')
    expect(html).not.toContain('>out/report.md<')
  })

  it('★ 没有交付 ⇒ 整行不画（空行会让「没产出」和「坏了」看起来一样）', () => {
    expect(renderToStaticMarkup(createElement(交付物行, { 交付: [] }))).toBe('')
  })

  it('★ 只算 `send_file`：`write_file` 不进这一行（那是回合改动卡的活）', () => {
    const 只有写 = 交付物们([{ toolName: 'write_file', input: { path: 'a.ts' }, state: 'done' }])
    expect(renderToStaticMarkup(createElement(交付物行, { 交付: 只有写 }))).toBe('')
  })
})
