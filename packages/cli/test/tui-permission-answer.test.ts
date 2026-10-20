import { describe, expect, it } from 'vitest'

import { 落实持久应答 } from '../src/tui/session.ts'

/**
 * 「总是允许（写进设置）」的**收尾**（刀67b）：`落实持久应答` 把一次带规则的应答翻成执行侧语义。
 *
 * 这条判据盯的是**失败方向**——那是这个分支存在的全部意义：
 * 落盘失败时**不许放行**（也不许静默降级成「只放这一次」），而要给出一句用户看得懂、
 * 且知道下一步点什么的理由。成功时按 `allow` 收尾（规则已进 policy 那份活数组，下一次自己免问）。
 */

const 规则 = { action: 'allow' as const, tool: 'bash', prefix: 'npm test' }

describe('落实持久应答（刀67b）', () => {
  it('不是这一档 ⇒ 原样返回（不碰 allow / allow-session / deny / modify）', async () => {
    const 记录: unknown[] = []
    const persist = async (r: unknown): Promise<void> => { 记录.push(r) }
    for (const 答 of [{ kind: 'allow' }, { kind: 'allow-session' }, { kind: 'deny' }, { kind: 'modify', input: {} }] as const) {
      await expect(落实持久应答(答, persist)).resolves.toEqual(答)
    }
    expect(记录, '别的档不该顺手写盘').toEqual([])
  })

  it('★ 落盘成功 ⇒ 按 allow 收尾，且把**选项里那条规则**原样交给落盘口', async () => {
    const 收到: unknown[] = []
    await expect(落实持久应答({ kind: 'allow-persist', rule: 规则 }, async (r) => { 收到.push(r) }))
      .resolves.toEqual({ kind: 'allow' })
    expect(收到).toEqual([规则])
  })

  it('★ 落盘失败 ⇒ 不放行，理由里带上错误原文与**备选的两档**（用户知道下一步能点什么）', async () => {
    const 答 = await 落实持久应答({ kind: 'allow-persist', rule: 规则 }, async () => { throw new Error('EACCES: 只读文件系统') })
    expect(答.kind, '不是「只放这一次」——按钮写的是「总是允许」').toBe('deny')
    expect(答.kind === 'deny' ? 答.reason : '').toContain('写不进设置')
    expect(答.kind === 'deny' ? 答.reason : '').toContain('EACCES')
    expect(答.kind === 'deny' ? 答.reason : '').toContain('允许一次')
    expect(答.kind === 'deny' ? 答.reason : '').toContain('本会话总是允许')
  })

  it('抛的不是 Error（字符串）也如实转述，不变成 `[object Object]`', async () => {
    const 答 = await 落实持久应答({ kind: 'allow-persist', rule: 规则 }, async () => { throw '磁盘满了' })
    expect(答.kind === 'deny' ? 答.reason : '').toContain('磁盘满了')
  })
})
