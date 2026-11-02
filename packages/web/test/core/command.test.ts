import { describe, expect, it } from 'vitest'

import { 命令收场文案, 命令尾部 } from '../../src/core/command.ts'

/**
 * 命令实时区的两段纯函数（`G2-44`，spec/command-stream.md 呈现侧）：判据直接 import 页面用的
 * 同一份模块（迁移自 `packages/server/test/ui-command.test.ts`；旧判据按 `command-core` 标记切
 * `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①实时区**只留尾巴**（`yes` 那种命令吐字符的速度不是客户端能选的，逐块 append 到
 * 一个文本节点上几分钟就是几十 MB ⇒ 页面卡死）；②收场那一行**说清是谁停的**
 * （用户停 ≠ 超时 ≠ 中断 ≠ 转后台 —— 用户与模型据此做的事完全不同）。
 */
describe('命令尾部：只留最新那一截', () => {
  it('★ 没超上限就照接；超了就**留最新**（人看的是「现在打到哪儿了」）', () => {
    expect(命令尾部('甲', '乙', 10)).toBe('甲乙')
    expect(命令尾部('', '从头来', 10)).toBe('从头来')
    const 长 = 'A'.repeat(50)
    expect(命令尾部(长, '尾巴', 10), '52 个字符裁到 10 = 8 个 A + 尾巴').toBe('A'.repeat(8) + '尾巴')
    expect(命令尾部(长, '', 10).length, '只裁剪、不膨胀').toBe(10)
  })

  it('★ 缺字段 / 怪输入不炸（帧是网络来的，形状由不得页面）', () => {
    expect(命令尾部(undefined, undefined, 10)).toBe('')
    expect(命令尾部(null, 123, 10)).toBe('123')
  })
})

describe('命令收场文案：说清是谁停的', () => {
  it('★ 用户停 / 超时 / 中断 / maxBuffer / 自然退出——五档各不相同', () => {
    expect(命令收场文案({ 停止: '用户' })).toContain('你单独停的')
    expect(命令收场文案({ 停止: '超时' })).toContain('超时')
    expect(命令收场文案({ 停止: '中断' })).toContain('中断')
    expect(命令收场文案({ 停止: 'maxBuffer' })).toContain('上限')
    expect(命令收场文案({ 退出码: 0 })).toBe('结束（退出码 0）')
    expect(命令收场文案({ 退出码: 3 })).toBe('结束（退出码 3）')
  })

  it('★ `备注` 优先（转后台那种「还在跑」不能被画成「结束了」），缺字段兜底不炸', () => {
    expect(命令收场文案({ 备注: '转后台 task-3（进程仍在跑）', 退出码: 0 })).toContain('仍在跑')
    expect(命令收场文案({})).toBe('结束')
    expect(命令收场文案(null)).toBe('结束')
    expect(命令收场文案(undefined)).toBe('结束')
  })
})
