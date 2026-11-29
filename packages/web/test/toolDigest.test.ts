import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { ThreadToolCallData } from '../src/api.ts'
import { 工具行 } from '../src/components/Thread.tsx'
import { 摘要文案 } from '../src/toolDigest.ts'

/**
 * 工具行的结构化摘要（`X-01`，`spec/tool-result-data.md` AC-6/AC-7）。
 *
 * **为什么必须真渲染**：上一版这里只有 `摘要文案` 这个转发函数的判据——把 `Thread.tsx` 里画摘要的
 * JSX 整段删掉，测试照样全绿（本仓记过的「纯函数判据管不到接线」）。所以这里用
 * `renderToStaticMarkup` 渲**真实的 `Thread`**，判据落在 HTML 上。
 */

const 调用 = (extra: Partial<ThreadToolCallData>): ThreadToolCallData => ({
  toolCallId: 't1',
  toolName: 'read_file',
  input: { path: 'a.ts' },
  output: { ok: true },
  state: 'done',
  ...extra,
})

const 画 = (call: ThreadToolCallData): string =>
  // 直接渲**工具行**：整条 `Thread` 默认折叠已完成调用，那会把"渲染接线"这条判据绕开
  renderToStaticMarkup(createElement(工具行, { call, 在跑: false }))

describe('[AC-6] [AC-7] 工具行摘要渲染', () => {
  it('[AC-6] ★ 有摘要就画出来（服务端算好的那一行，工具行里真的出现）', () => {
    const html = 画(调用({ 摘要: '2.0 KB · 120 行', data: { path: 'a.ts', bytes: 2048, lines: 120 } }))
    expect(html).toContain('tool-digest')
    expect(html).toContain('2.0 KB · 120 行')
  })

  it('[AC-7] ★ 只有 data、没有摘要 ⇒ 不画、不猜（页面不解析 data 形状）', () => {
    const html = 画(调用({ data: { code: 0, lines: 12 } }))
    expect(html).not.toContain('tool-digest')
  })

  it('[AC-7] ★ 转发函数：空串/缺省/非字符串一律当没有', () => {
    expect(摘要文案({ 摘要: 'exit 0 · 12 行输出' })).toBe('exit 0 · 12 行输出')
    expect(摘要文案({ 摘要: '  ' })).toBeUndefined()
    expect(摘要文案({})).toBeUndefined()
    expect(摘要文案({ 摘要: 42 as unknown as string })).toBeUndefined()
  })
})
