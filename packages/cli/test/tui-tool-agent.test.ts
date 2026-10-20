import { describe, expect, it } from 'vitest'

import { DARK } from '../src/tui/theme.ts'
import { bodyLines, emptyTui, pushToolCall } from '../src/tui/screen.ts'

/**
 * 工具行的**归属**渲染（刀73；spec/tui.md 第 73 条）。
 *
 * 现场：同一批 `onToolCall` 里混着主代理 / 子代理 / 验证者 / 成员三种来源，此前屏上**长得一样**——
 * 用户读到的是「主代理莫名其妙调了一堆工具」。这条判据钉的就是「谁在跑」这四个字有没有真的上屏：
 * 子执行体的行换字形（`↳`）并在正文前标出来源；主代理自己那一行**一个字都不变**（老形态不退化）。
 */
function 屏(agent?: { kind: 'subagent' | 'verify' | 'teammate' | 'workflow-node'; id: string; label?: string }): string[] {
  const m = pushToolCall(emptyTui(), {
    toolCallId: 'c1',
    toolName: 'read_file',
    summary: '/tmp/x.txt',
    ...(agent !== undefined ? { agent } : {}),
  })
  return bodyLines(m, DARK, 80)
}

describe('刀73：工具行标出「谁在跑」', () => {
  it('子代理的行：换 `↳` 字形 + 正文前带「子代理 <角色名>」', () => {
    const 行 = 屏({ kind: 'subagent', id: 'sub-9f3c2a1b-0000-4000-8000-000000000000', label: 'log-forensics' })
    const 头 = 行.find((l) => l.includes('read_file'))!
    expect(头, '换字形（不再与主代理的 ◌/✓/✗ 同形）').toContain('↳')
    expect(头, '谁在跑').toContain('子代理 log-forensics · read_file /tmp/x.txt')
    expect(头, '不把 sub-<uuid> 印给用户（对人没有信息量）').not.toContain('sub-9f3c')
  })

  it('★ 主代理自己的行**一个字都不变**（老形态不退化）', () => {
    const 行 = 屏()
    const 头 = 行.find((l) => l.includes('read_file'))!
    expect(头).not.toContain('↳')
    expect(头).not.toContain('子代理')
    expect(头, '还是「运行中」那个字形').toContain('◌')
  })

  it('验证者与成员各有各的叫法（kind 不是摆设）', () => {
    expect(屏({ kind: 'verify', id: 'v-1' }).some((l) => l.includes('验证者 · read_file /tmp/x.txt'))).toBe(true)
    const 成员 = 屏({ kind: 'teammate', id: 'reviewer', label: 'reviewer' })
    expect(成员.some((l) => l.includes('成员 reviewer · read_file'))).toBe(true)
  })

  it('label 太长会裁（一行里「谁」不该把「做什么」挤掉）', () => {
    const 行 = 屏({ kind: 'subagent', id: 'sub-1', label: '一个特别特别长的角色名字用来验证裁剪行为是否生效' })
    const 头 = 行.find((l) => l.includes('read_file'))!
    expect(头).toContain('…')
    expect(头, '裁完仍然接着说做了什么').toContain('read_file /tmp/x.txt')
  })

  it('没有 label 时退回 kind 的中文名（不印空标签、也不印 id）', () => {
    const 头 = 屏({ kind: 'subagent', id: 'sub-9f3c2a1b' }).find((l) => l.includes('read_file'))!
    expect(头).toContain('子代理 · read_file')
    expect(头).not.toContain('sub-9f3c')
  })
})
