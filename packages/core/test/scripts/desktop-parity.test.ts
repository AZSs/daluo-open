import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { MIN_行, 取行, 校验清单, 自检, 点名端点 } from '../../../../scripts/check-desktop-parity.ts'

/**
 * **[AC-31] 对齐清单防漂闸（D-13）**：`spec/web-desktop.md` 的 50 行「现状」在 2026-11-27 核对时
 * **几乎每条「缺」都过期**（写着「会话改名 缺」「输入队列 缺」「`@` 引用 缺」，
 * 而 `/sessions/rename`、`/queue`、`/refs` 全在）。清单型 spec 不核对就会整代过期，而它读起来像事实。
 */
describe('[AC-31] 对齐清单：现状必须带依据，声称「已有」的端点必须真存在', () => {
  const 好行 = Array.from({ length: MIN_行 }, (_, i) => `| 功能${String(i)} | e | 已有：\`/health\` | 宿主 |`).join('\n')
  const 好 = `## 对齐清单\n${好行}\n\n## Out of Scope\n`
  const 只认health = (p: string): boolean => p === '/health'

  it('★ 闸自检：好样本绿；裸「缺」/ 幽灵端点 / 行数不足 三种坏样本都必须被抓到', () => {
    expect(自检()).toBe(true)
  })

  it('★ 裸写「缺」⇒ `no-basis`（没有前置条件的「缺」会永远缺下去，也没人能复核）', () => {
    const v = 校验清单({ 文本: 好.replace('已有：`/health`', '缺'), 端点存在: 只认health })
    expect(v.some((x) => x.kind === 'no-basis')).toBe(true)
    expect(v[0]?.detail).toContain('前置')
  })

  it('★ 声称「已有」但路由不存在 ⇒ `phantom-endpoint`（这条抓反向撒谎）', () => {
    const v = 校验清单({ 文本: 好.replace('已有：`/health`', '已有：`/nope/x`'), 端点存在: 只认health })
    expect(v.some((x) => x.kind === 'phantom-endpoint')).toBe(true)
  })

  it('★ `缺（前置：…）` 与 `未核实：…` 都算有依据', () => {
    for (const 现状 of ['缺（前置：需要宿主唤醒面）', '未核实：没找到证据']) {
      const v = 校验清单({ 文本: 好.replace('已有：`/health`', 现状), 端点存在: 只认health })
      expect(v, 现状).toEqual([])
    }
  })

  it('★ 行数低于下限 ⇒ `gate-broken`（表被删/格式变了都不是通过）', () => {
    const v = 校验清单({ 文本: '## 对齐清单\n| 功能 | e | 已有：`/health` | 宿主 |\n\n## Out of Scope\n', 端点存在: 只认health })
    expect(v.some((x) => x.kind === 'gate-broken')).toBe(true)
  })

  it('★ 点名端点：反引号里首段小写的 `/xxx` 都算（大写开头的绝对路径不算）', () => {
    expect(点名端点('已有：`/sessions/rename`·`/queue`')).toEqual(['/sessions/rename', '/queue'])
    expect(点名端点('已有：`/Users/me/x`'), '大写开头在捕获阶段就进不来').toEqual([])
    // **已知边界**：`/tmp/x` 与 `/sessions/x` 词法上一样 —— 约定是反引号里只包真端点。
    expect(点名端点('见 `/tmp/x`')).toEqual(['/tmp/x'])
  })

  it('★ 真仓 ⇒ exit 0；`--fault` ⇒ exit 1；根不对 ⇒ exit 2', () => {
    const 跑 = (args: string[], cwd: string): number => {
      try {
        execFileSync('node', [join(process.cwd(), 'scripts/check-desktop-parity.ts'), ...args], { cwd, stdio: 'pipe' })
        return 0
      } catch (e) {
        return (e as { status?: number }).status ?? -1
      }
    }
    expect(跑([], process.cwd()), '★ 真仓清单必须达标').toBe(0)
    expect(跑(['--fault'], process.cwd()), '★ 注入后必须红，否则 G2 报 red-missing').toBe(1)
    expect(跑([], '/tmp'), '★ 读不到 spec ⇒ 闸门失效（2），不是抓住人').toBe(2)
  })
})
