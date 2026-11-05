import { describe, expect, it } from 'vitest'

import { 解析目标命令 } from '../src/goalCommand.ts'

/**
 * 模块 18：`/goal` 指令在客户端拦截（不把命令当聊天发给模型）。
 * 空参数只回用法、不写事件；`/goals` 这类形状不对的照常当聊天。
 */
describe('解析目标命令（/goal）', () => {
  it('`/goal <目标>` ⇒ set，objective 是那句话（前后空白修掉）', () => {
    expect(解析目标命令('/goal 用一句话说明这个工作区')).toEqual({ kind: 'set', objective: '用一句话说明这个工作区' })
    expect(解析目标命令('  /goal   修好登录  ')).toEqual({ kind: 'set', objective: '修好登录' })
    expect(解析目标命令('/goal 第一行\n第二行')).toEqual({ kind: 'set', objective: '第一行\n第二行' })
  })

  it('★ 恰好 `/goal`（或全空白参数）⇒ usage，**不写事件**', () => {
    expect(解析目标命令('/goal')).toEqual({ kind: 'usage' })
    expect(解析目标命令('/goal   ')).toEqual({ kind: 'usage' })
    expect(解析目标命令('  /goal  ')).toEqual({ kind: 'usage' })
  })

  it('不是目标命令的文本 ⇒ null（`/goals`、普通聊天、包含 /goal 但不以它开口）', () => {
    expect(解析目标命令('/goals 列表')).toBeNull()
    expect(解析目标命令('我想设一个 /goal')).toBeNull()
    expect(解析目标命令('你好')).toBeNull()
    expect(解析目标命令('')).toBeNull()
  })
})
