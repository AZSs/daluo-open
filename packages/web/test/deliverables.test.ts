import { describe, expect, it } from 'vitest'

import { 交付物们, 交付物摘要, 归一路径 } from '../src/deliverables.ts'

const 调 = (toolName: string, input: unknown, state: 'running' | 'done' | 'error' = 'done'): { toolName: string; input: unknown; state: 'running' | 'done' | 'error' } => ({ toolName, input, state })

/**
 * **[AC-34] 本轮交付物（D-14）**：`send_file` 把文件交给用户，但只弹一次预览、**没有持久的「本轮交付了哪些」**；
 * 而交付一个**未修改**的文件时改动卡里根本不会出现它（没有 diff）。这一行补的就是这个缺口。
 */
describe('[AC-34] 交付物派生', () => {
  it('★ 只认 `send_file`：`write_file`/`edit` 是**改动卡**的活（重复统计就是两个真相）', () => {
    const r = 交付物们([调('write_file', { path: 'a.ts' }), 调('edit', { path: 'b.ts' }), 调('bash', { command: 'x' })])
    expect(r).toEqual([])
    expect(交付物们([调('send_file', { path: 'report.md' })])).toEqual([{ 路径: 'report.md', 来源: 'send_file' }])
  })

  it('★ **失败/运行中不算交付**（否则会给用户看一个没交付的文件）', () => {
    expect(交付物们([调('send_file', { path: 'a' }, 'error'), 调('send_file', { path: 'b' }, 'running')])).toEqual([])
  })

  it('★ 同一个文件交付两次 ⇒ **仍是一条**（顺序按首次出现）', () => {
    const r = 交付物们([调('send_file', { path: 'a' }), 调('send_file', { path: 'b' }), 调('send_file', { path: 'a' })])
    expect(r.map((d) => d.路径)).toEqual(['a', 'b'])
  })

  it('★ 路径归一：去掉工作区前缀与 `./`（前端要拿它拼 `/file/raw`）', () => {
    expect(归一路径('/work/repo/out/a.md', '/work/repo')).toBe('out/a.md')
    expect(归一路径('./out/a.md')).toBe('out/a.md')
    expect(归一路径('/work/other/a.md', '/work/repo'), '别的工作区路径不硬剥').toBe('/work/other/a.md')
  })

  it('★ 缺路径参数 / 坏形状 ⇒ 不算（不编造）', () => {
    expect(交付物们([调('send_file', {})])).toEqual([])
    expect(交付物们([调('send_file', null)])).toEqual([])
    expect(交付物们([调('send_file', { path: 42 })])).toEqual([])
  })

  it('★ 摘要：没交付给空串（调用方不画那一行）；有交付说清总数', () => {
    expect(交付物摘要([])).toBe('')
    expect(交付物摘要(交付物们([调('send_file', { path: 'a' }), 调('send_file', { path: 'b' })]))).toBe('本轮交付 2 个文件')
  })
})
