import { describe, expect, it } from 'vitest'

import { 筛选条目, 移动下标, type 面板条目 } from '../src/commands.ts'

const 条目 = (id: string, label: string, hint = '', keywords = ''): 面板条目 => ({
  id,
  group: '动作',
  label,
  hint,
  keywords,
  run: () => undefined,
})

const 列表 = [条目('new', '新会话', '⌘N'), 条目('settings', '打开设置', '⌘,'), 条目('dark', '切换到深色', '', 'theme dark')]

describe('筛选条目', () => {
  it('空查询原样返回（不排序、不裁剪）', () => {
    expect(筛选条目(列表, '   ')).toEqual(列表)
  })

  it('匹配 label（中文子串）', () => {
    expect(筛选条目(列表, '设置').map((item) => item.id)).toEqual(['settings'])
    expect(筛选条目(列表, '会话').map((item) => item.id)).toEqual(['new'])
  })

  it('大小写不敏感（keywords 里的大写也能用小写命中）', () => {
    expect(筛选条目(列表, 'THEME').map((item) => item.id)).toEqual(['dark'])
  })

  it('也匹配 hint 与 keywords', () => {
    expect(筛选条目(列表, '⌘,').map((item) => item.id)).toEqual(['settings'])
    expect(筛选条目(列表, 'dark').map((item) => item.id)).toEqual(['dark'])
  })

  it('没有命中就是空数组', () => {
    expect(筛选条目(列表, 'zzz')).toEqual([])
  })
})

describe('移动下标', () => {
  it('上下越界回环', () => {
    expect(移动下标(0, 1, 3)).toBe(1)
    expect(移动下标(2, 1, 3)).toBe(0)
    expect(移动下标(0, -1, 3)).toBe(2)
  })

  it('空列表恒为 0（不抛）', () => {
    expect(移动下标(5, 1, 0)).toBe(0)
  })
})
