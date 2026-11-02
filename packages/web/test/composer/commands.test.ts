/**
 * 斜杠命令菜单（`composer/commands.ts`）判据：
 * 命令位置只在**行首 `/` + 名字形态**（`/Users/...` 这种路径不会被当成命令）；
 * 选中一条 = 整行替换成 `/名字 `（旧页 `acceptCmd` 原样行为）。
 */
import { describe, expect, it } from 'vitest'

import { commandLineOf } from '../../src/core/slash.ts'
import { commandQueryAt, completeCommand, filterCommands, mapCommands } from '../../src/composer/commands.ts'

describe('commandQueryAt', () => {
  it('行首 `/` 返回空查询（菜单列出全部命令）', () => {
    expect(commandQueryAt('/', 1)).toBe('')
  })

  it('行首 `/na` 返回前缀', () => {
    expect(commandQueryAt('/na', 3)).toBe('na')
    expect(commandQueryAt('第一行\n/na', 7)).toBe('na')
  })

  it('出现空白就结束（那时在写参数，菜单该收）', () => {
    expect(commandQueryAt('/title 新名字', 13)).toBeNull()
  })

  it('不在行首或名字形态不对就不是命令', () => {
    expect(commandQueryAt('看看 /na', 7)).toBeNull()
    expect(commandQueryAt('/Users/zhangzhi', 16)).toBeNull() // 大写字母不匹配名字规则
  })
})

describe('filterCommands', () => {
  const all = [
    { name: 'title', description: '改标题' },
    { name: 'compact', description: '压缩上下文' },
    { name: 'todo', description: '列 TODO' },
  ]

  it('前缀匹配（不是任意子串）', () => {
    expect(filterCommands(all, 't').map((c) => c.name)).toEqual(['title', 'todo'])
    expect(filterCommands(all, 'title').map((c) => c.name)).toEqual(['title'])
    expect(filterCommands(all, 'odo')).toEqual([])
  })

  it('空查询列出全部', () => {
    expect(filterCommands(all, '')).toHaveLength(3)
  })
})

describe('completeCommand', () => {
  it('整行替换成 `/名字 `，光标在末尾（参数由用户接着写）', () => {
    expect(completeCommand('title')).toEqual({ value: '/title ', caret: 7 })
  })

  it('插入结果能被 commandLineOf 认出（与 core 注册表同形）', () => {
    const completed = completeCommand('compact')
    expect(commandLineOf(completed.value.trim())).toEqual({ name: 'compact', line: '/compact' })
  })
})

describe('mapCommands', () => {
  it('只认 {commands:[{name,description}]}', () => {
    expect(mapCommands({ commands: [{ name: 'title' }, { name: 'compact', description: '压缩' }] })).toEqual([
      { name: 'title' },
      { name: 'compact', description: '压缩' },
    ])
  })

  it('形状不对/空名 ⇒ 空列表（不造命令）', () => {
    expect(mapCommands(null)).toEqual([])
    expect(mapCommands({})).toEqual([])
    expect(mapCommands({ commands: 'x' })).toEqual([])
    expect(mapCommands({ commands: [{ name: '' }, null, 1] })).toEqual([])
  })
})
