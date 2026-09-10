import { describe, expect, it } from 'vitest'

import { createWebFetchTool } from '../../src/agent/tools/web-fetch.ts'

/** web_fetch 工具（spec/web-fetch.md）：抓取文本、Content-Type 白名单、HTML 去标签、错误语义。fetch 注入 mock。 */

const ok = (contentType: string, text: string) => async () => ({ status: 200, contentType, text })

describe('web_fetch 工具（fetch 注入）', () => {
  it('text/plain → 原样返回', async () => {
    const tool = createWebFetchTool(ok('text/plain; charset=utf-8', 'hello'))
    expect(await tool.run({ url: 'https://x/y' })).toEqual({ kind: 'success', output: 'hello' })
  })

  it('text/html → 去标签纯文本', async () => {
    const tool = createWebFetchTool(ok('text/html', '<html><body><h1>标题</h1><p>正文</p></body></html>'))
    expect(await tool.run({ url: 'https://x/y' })).toEqual({ kind: 'success', output: '标题 正文' })
  })

  it('application/json → 原样返回', async () => {
    const tool = createWebFetchTool(ok('application/json', '{"a":1}'))
    expect(await tool.run({ url: 'https://x/y' })).toEqual({ kind: 'success', output: '{"a":1}' })
  })

  it('非文本 Content-Type → error', async () => {
    const tool = createWebFetchTool(ok('image/png', 'binary'))
    expect(await tool.run({ url: 'https://x/y' })).toMatchObject({ kind: 'error', message: expect.stringContaining('内容类型') })
  })

  it('非 200 → error；缺 url → error；fetch 抛 → error result', async () => {
    const tool = createWebFetchTool(async () => ({ status: 404, contentType: 'text/plain', text: 'nope' }))
    expect(await tool.run({ url: 'https://x/y' })).toMatchObject({ kind: 'error', message: expect.stringContaining('404') })
    expect(await tool.run({})).toMatchObject({ kind: 'error' })
    const boom = createWebFetchTool(async () => { throw new Error('SSRF 拦截：127.0.0.1') })
    expect(await boom.run({ url: 'http://127.0.0.1/x' })).toMatchObject({ kind: 'error', message: expect.stringContaining('SSRF') })
  })

  it('2xx（非 200，如 204）→ 放行（不误报 error）', async () => {
    const tool = createWebFetchTool(async () => ({ status: 204, contentType: 'text/plain', text: '' }))
    expect(await tool.run({ url: 'https://x/y' })).toEqual({ kind: 'success', output: '(空内容)' })
  })

  it('空内容 → (空内容)', async () => {
    const tool = createWebFetchTool(ok('text/plain', '  '))
    expect(await tool.run({ url: 'https://x/y' })).toEqual({ kind: 'success', output: '(空内容)' })
  })
})
