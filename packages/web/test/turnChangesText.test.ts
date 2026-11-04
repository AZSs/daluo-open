import { describe, expect, it } from 'vitest'

import { 已撤销标题, 撤销确认文案, 改动标题, 增删分段, 文件增删文本, 状态字样, 被拒文案, 增删文本 } from '../src/turnChangesText.ts'

/** 回合文件改动卡的文案判据：数字来自服务端真 diff，页面只排版（不重算 +/−）。 */
describe('回合文件改动卡文案', () => {
  it('标题与增删合计按原型形态：`已编辑 3 个文件`、`+116 −4`（含 U+2212）', () => {
    expect(改动标题(3)).toBe('已编辑 3 个文件')
    expect(增删文本(116, 4)).toBe('+116 −4')
    expect(增删文本(0, 2)).toBe('−2')
    expect(增删文本(0, 0)).toBe('')
  })

  it('增删分段：>0 才给字（0 不显示），两段分别上色', () => {
    expect(增删分段(3, 0)).toEqual({ add: '+3', del: '' })
    expect(增删分段(0, 4)).toEqual({ add: '', del: '−4' })
    expect(增删分段(0, 0)).toEqual({ add: '', del: '' })
  })

  it('单文件：二进制不假装行数可数', () => {
    expect(文件增删文本({ added: 77, removed: 0 })).toBe('+77')
    expect(文件增删文本({ added: 0, removed: 1 })).toBe('−1')
    expect(文件增删文本({ added: 0, removed: 0, binary: true })).toBe('二进制')
    expect(状态字样('A')).toBe('新增')
    expect(状态字样('M')).toBe('修改')
    expect(状态字样('D')).toBe('删除')
  })

  it('撤销确认条说清三件事：撤哪些文件 / 回到本轮开始前 / 跨回合与对话记录的影响', () => {
    const 文案 = 撤销确认文案(3)
    expect(文案).toContain('3 个文件')
    expect(文案).toContain('本轮开始前的快照')
    expect(文案).toContain('对话记录不受影响')
  })

  it('被拒写入单独计数、已撤销标题保留审计事实', () => {
    expect(被拒文案(3)).toBe('另有 3 个写入被拒绝（权限 / Guardian），未计入上面的增删')
    expect(已撤销标题(3)).toBe('已撤销本轮 3 个文件的改动')
  })
})
