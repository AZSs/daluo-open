import { describe, expect, it } from 'vitest'

import { MIN_通过, 检查们, 解析参数 } from '../../../../scripts/check-verify-tools.ts'

// **工具真机验收闸的自我约束**（`U-25`）。这里**不重跑**那 20 条真机检查
// （它们每次提交都由 `check:verify-tools` 真跑），只钉住「闸自身不会悄悄退化成永远绿」。
describe('check:verify-tools 的闸自身', () => {
  it('★ 检查 id 唯一（撞 id 会让 `--fault` 打偏、也会让计数失真）', () => {
    const ids = 检查们.map((c) => c.id)
    expect(new Set(ids).size, `重复的 id：${ids.join(',')}`).toBe(ids.length)
  })

  it('★ 下限必须**留出合法跳过**的余量（定成条数上限会让新克隆误报「闸门失效」）', () => {
    // 可跳过的：session_read 要会话日志、repo_graph 两条要代码图索引
    const 可跳过 = 検査可跳过数()
    expect(MIN_通过, '下限等于总条数 ⇒ 任何一条合法跳过都会变成「闸门失效」').toBeLessThan(检查们.length)
    expect(
      MIN_通过,
      `下限 ${String(MIN_通过)} > 总条数 ${String(检查们.length)} − 可跳过 ${String(可跳过)} ⇒ 新克隆上会误报失效`,
    ).toBeLessThanOrEqual(检查们.length - 可跳过)
  })

  it('★ `--fault` / `--root` / `--json` 解析正确（打偏就等于关了闸）', () => {
    expect(解析参数([])).toEqual({ json: false })
    expect(解析参数(['--fault=x'])).toEqual({ json: false, fault: 'x' })
    expect(解析参数(['--root=/a', '--json'])).toEqual({ json: true, 仓根: '/a' })
    // 未知参数**不许**被当成 fault（否则手滑就关掉一条检查）
    expect(解析参数(['--faul=x'])).toEqual({ json: false })
  })

  it('★ 每条检查都声明了名字与 id（空名字会让失败时不知道是哪条坏了）', () => {
    for (const c of 检查们) {
      expect(c.id.trim(), 'id 不许空').not.toBe('')
      expect(c.名.trim(), `${c.id} 的名字不许空`).not.toBe('')
      expect(typeof c.跑).toBe('function')
    }
  })
})

/** 读源码里声明为「可跳过」的条数 —— 跳过分支用的是 `{ 跳过: … }`，直接数它可避免手工维护一份清单。 */
function 検査可跳过数(): number {
  let n = 0
  for (const c of 检查们) {
    // 跑函数体里出现 `{ 跳过:` 即视为该条可跳过（这是它唯一的跳过语法）
    if (c.跑.toString().includes('跳过:')) n += 1
  }
  return Math.max(1, n)
}
