import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import type { TurnChangeTurnData } from '../src/api.ts'
import { 提交路径s, 提交面板, TurnChangesCard } from '../src/components/TurnChangesCard.tsx'

/**
 * **[AC-73] 提交本轮改动（`D-24` 第十四刀）**：两键确认（先开面板、再点「确认提交」），
 * 信息必须用户自己写；只提交这一轮的路径、**不 push**；空信息时确认键不可用。
 */
const 数据 = (over: Partial<TurnChangeTurnData> = {}): TurnChangeTurnData => ({
  key: 1,
  files: [
    { path: 'a.txt', added: 2, removed: 1, status: 'M' },
    { path: 'b.txt', added: 1, removed: 0, status: 'A' },
  ],
  added: 3,
  removed: 1,
  denied: 0,
  undoable: true,
  ...over,
})

const 画 = (props: {
  readonly 消息?: string
  readonly 结果?: string | null
  readonly 错误?: string | null
  readonly 提交中?: boolean
}): string =>
  renderToStaticMarkup(
    createElement(提交面板, {
      文件数: 2,
      消息: props.消息 ?? '',
      提交中: props.提交中 ?? false,
      结果: props.结果 ?? null,
      错误: props.错误 ?? null,
      on消息: () => undefined,
      on取消: () => undefined,
      on确认: () => undefined,
    }),
  )

describe('[AC-73] 提交面板（两键确认）', () => {
  it('★ 空信息：确认键禁用；文案说清「只这一轮、不 push」', () => {
    const html = 画({})
    expect(html).toContain('只提交这一轮改过的 2 个文件')
    expect(html).toContain('<strong>不 push</strong>')
    expect(html).toContain('确认提交')
    expect(/<button[^>]*class="btn primary"[^>]*disabled/u.test(html), '空信息必须禁用确认').toBe(true)
  })

  it('★ 写了信息：确认键可用', () => {
    const html = 画({ 消息: '修好提交面板' })
    expect(/<button[^>]*class="btn primary"[^>]*disabled/u.test(html)).toBe(false)
  })

  it('★ 成功：显示短 hash，且不再显示输入框（避免重复提交）', () => {
    const html = 画({ 结果: 'abc1234' })
    expect(html).toContain('已提交')
    expect(html).toContain('abc1234')
    expect(html).not.toContain('commit-msg')
  })

  it('★ 失败：服务端原话贴着面板显示', () => {
    expect(画({ 错误: '有会话在跑：提交会动工作区/索引，等它结束再提交' })).toContain('有会话在跑')
  })

  it('★ 提交路径 = 本轮文件（去重、保持顺序、跳过空路径）', () => {
    expect(提交路径s(数据())).toEqual(['a.txt', 'b.txt'])
    expect(提交路径s(数据({ files: [
      { path: 'a.txt', added: 0, removed: 0, status: 'M' },
      { path: 'a.txt', added: 0, removed: 0, status: 'M' },
      { path: '', added: 0, removed: 0, status: 'M' },
    ] }))).toEqual(['a.txt'])
  })

  it('★ 卡片：只有可撤销（最后一轮）才给「提交…」', () => {
    const 可 = renderToStaticMarkup(createElement(TurnChangesCard, { data: 数据(), session: 's-1.jsonl', onUndone: () => undefined }))
    expect(可).toContain('提交…')
    const 不可 = renderToStaticMarkup(createElement(TurnChangesCard, { data: 数据({ undoable: false }), session: 's-1.jsonl', onUndone: () => undefined }))
    expect(不可).not.toContain('提交…')
  })
})
