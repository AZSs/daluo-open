import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * 命令实时区的两段纯函数（`G2-44`，spec/command-stream.md 呈现侧）：判据跑的就是发出去的源码
 * ——从 `UI_JS` 按 `command-core` 标记切出来喂真输入（同 `ui-refs` / `ui-watch` 的法子）。
 *
 * 钉两条：①实时区**只留尾巴**（`yes` 那种命令吐字符的速度不是客户端能选的，逐块 append 到
 * 一个文本节点上几分钟就是几十 MB ⇒ 页面卡死）；②收场那一行**说清是谁停的**
 * （用户停 ≠ 超时 ≠ 中断 ≠ 转后台 —— 用户与模型据此做的事完全不同）。
 */
interface Core {
  命令尾部: (旧文本: unknown, 新文本: unknown, 上限: number) => string
  命令收场文案: (帧: unknown) => string
}

function loadCore(): Core {
  const mark = ['/* command-core:start', '/* command-core:end */'] as const
  for (const m of mark) {
    expect(UI_JS.indexOf(m), `${m} 必须存在且恰好一处`).toBe(UI_JS.lastIndexOf(m))
    expect(UI_JS.indexOf(m)).toBeGreaterThan(0)
  }
  const src = UI_JS.slice(UI_JS.indexOf(mark[0]), UI_JS.indexOf(mark[1]))
  expect(src.length).toBeGreaterThan(400)
  expect(src).toContain('function 命令尾部')
  expect(src, '纯函数区段不许碰 DOM').not.toContain('document')
  return new Function(`${src}\nreturn { 命令尾部: 命令尾部, 命令收场文案: 命令收场文案 }`)() as Core
}

const core = loadCore()

describe('命令尾部：只留最新那一截', () => {
  it('★ 没超上限就照接；超了就**留最新**（人看的是「现在打到哪儿了」）', () => {
    expect(core.命令尾部('甲', '乙', 10)).toBe('甲乙')
    expect(core.命令尾部('', '从头来', 10)).toBe('从头来')
    const 长 = 'A'.repeat(50)
    expect(core.命令尾部(长, '尾巴', 10), '52 个字符裁到 10 = 8 个 A + 尾巴').toBe('A'.repeat(8) + '尾巴')
    expect(core.命令尾部(长, '', 10).length, '只裁剪、不膨胀').toBe(10)
  })

  it('★ 缺字段 / 怪输入不炸（帧是网络来的，形状由不得页面）', () => {
    expect(core.命令尾部(undefined, undefined, 10)).toBe('')
    expect(core.命令尾部(null, 123, 10)).toBe('123')
  })
})

describe('命令收场文案：说清是谁停的', () => {
  it('★ 用户停 / 超时 / 中断 / maxBuffer / 自然退出——五档各不相同', () => {
    expect(core.命令收场文案({ 停止: '用户' })).toContain('你单独停的')
    expect(core.命令收场文案({ 停止: '超时' })).toContain('超时')
    expect(core.命令收场文案({ 停止: '中断' })).toContain('中断')
    expect(core.命令收场文案({ 停止: 'maxBuffer' })).toContain('上限')
    expect(core.命令收场文案({ 退出码: 0 })).toBe('结束（退出码 0）')
    expect(core.命令收场文案({ 退出码: 3 })).toBe('结束（退出码 3）')
  })

  it('★ `备注` 优先（转后台那种「还在跑」不能被画成「结束了」），缺字段兜底不炸', () => {
    expect(core.命令收场文案({ 备注: '转后台 task-3（进程仍在跑）', 退出码: 0 })).toContain('仍在跑')
    expect(core.命令收场文案({})).toBe('结束')
    expect(core.命令收场文案(null)).toBe('结束')
    expect(core.命令收场文案(undefined)).toBe('结束')
  })
})
