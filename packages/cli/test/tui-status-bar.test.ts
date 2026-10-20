import { describe, expect, it } from 'vitest'
import stringWidth from 'string-width'

import { formatDuration, formatPercent, formatTokens, runningToolSegment, scrollSegment, statusLine, type StatusInput } from '../src/tui/status-bar.ts'

/**
 * 状态栏（spec/tui.md 刀14）的**纯函数**判据。
 *
 * 三件事只有在这里才判得动（`app.ts` 那边是 React 状态，量不到）：
 * ① 数字口径（水位/耗时/百分比的折法——`999_999` 别写成 `1000k`、超窗要如实报 >100%）；
 * ② **按显示列**裁剪（中日韩各占两列 ⇒ 按 `.length` 算会宽出一倍，80 列终端里当场折行）；
 * ③ 装不下时**丢谁**：优先级表是显式的，不是「谁在右边谁先死」。
 */
describe('刀14 状态栏（纯函数）', () => {
  const 全素材: StatusInput = {
    model: 'm',
    plan: 'off',
    busy: false,
    interrupted: false,
    context: { used: 12_300, window: 128_000 },
    tokens: { prompt: 12_300, completion: 456 },
    lastMs: 3400,
    branch: { name: 'main', changed: 2, detached: false },
    cost: { total: 0.0123, currency: 'USD' },
  }

  it('数字口径：千位折 k/M，999_999 进位成 1.0M（不是 1000k）', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(1000)).toBe('1.0k')
    expect(formatTokens(12_345)).toBe('12k')
    expect(formatTokens(999_999)).toBe('1.0M')
  })

  it('耗时口径：`850ms` / `3.4s` / `1m20s`', () => {
    expect(formatDuration(850)).toBe('850ms')
    expect(formatDuration(3400)).toBe('3.4s')
    expect(formatDuration(80_000)).toBe('1m20s')
  })

  it('百分比：窗口是 0（没声明）⇒ 不给百分比；**超窗如实报 >100%**', () => {
    expect(formatPercent(100, 0)).toBeUndefined()
    expect(formatPercent(128_000, 128_000)).toBe('100%')
    expect(formatPercent(134_400, 128_000)).toBe('105%')
  })

  it('★ 全素材：段序 + 水位是「上一轮 promptTokens/窗口」而不是累计', () => {
    const 行 = statusLine(全素材)
    expect(行).toBe('m · 空闲 · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123')
  })

  it('没量到的段**不出现**（不是显示 0 / 未知）', () => {
    const 行 = statusLine({ model: 'm', plan: 'off', busy: false, interrupted: false, tokens: { prompt: 0, completion: 0 } })
    expect(行).toBe('m · 空闲 · plan off · ↑0 ↓0 tok')
  })

  it('★ vim 模式（刀24）：开着时**最前面**多一段模式字样，且进必留（窄终端也不许把它丢掉）', () => {
    expect(statusLine({ ...全素材, vim: 'normal' })).toBe(
      '-- 普通 -- · m · 空闲 · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123',
    )
    expect(statusLine({ ...全素材, vim: 'insert' })).toContain('-- 插入 --')
    // 窄到只放得下「模式 + 模型 + 忙闲」：可选段全丢光，模式字样仍在（否则用户会以为键盘坏了）
    const 窄 = stringWidth('-- 普通 -- · m · 空闲')
    expect(statusLine({ ...全素材, vim: 'normal' }, 窄)).toBe('-- 普通 -- · m · 空闲')
    expect(statusLine({ ...全素材, vim: undefined }), '关着就一段都不多').not.toContain('--')
  })

  it('★ 危险模式（刀62）：开着时进必留、摆在最前面，窄终端也不许丢掉；关着不占一个字', () => {
    expect(statusLine({ ...全素材, danger: true })).toBe(
      '⚠ 危险 · m · 空闲 · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123',
    )
    // 与 vim 模式字样同时开着：危险更靠前（审查被绕过比「现在敲字是命令」更该先看见）
    expect(statusLine({ ...全素材, danger: true, vim: 'normal' })).toMatch(/^⚠ 危险 · -- 普通 -- · m · 空闲/)
    // 窄到只放得下「记号 + 模型 + 忙闲」：可选段全丢光，记号仍在
    const 窄 = stringWidth('⚠ 危险 · m · 空闲')
    expect(statusLine({ ...全素材, danger: true }, 窄)).toBe('⚠ 危险 · m · 空闲')
    expect(statusLine(全素材), '关着就一段都不多').not.toContain('危险')
  })

  it('忙碌/中断：中断态写在忙闲段里（刀8 的那句提示不能丢），且**收尾之后仍留着**（刀62）', () => {
    expect(statusLine({ ...全素材, busy: true })).toContain('运行中')
    expect(statusLine({ ...全素材, busy: true, interrupted: true })).toContain('已中断（再按 Ctrl+C 退出）')
    // 收尾之后还在（`已中断`）：只写在收尾那几帧里等于看不见——中断与收尾常常只隔几毫秒
    expect(statusLine({ ...全素材, busy: false, interrupted: true })).toContain('已中断')
    expect(statusLine({ ...全素材, busy: false, interrupted: true }), '空闲态不该再说「再按 Ctrl+C 退出」').not.toContain('再按')
  })

  it('游离 HEAD / 无改动 / 非 USD：三种分支与币种都如实', () => {
    const 游离 = statusLine({ ...全素材, branch: { name: 'main', changed: 0, detached: true } })
    expect(游离).toContain('⎇ （游离 HEAD）')
    expect(游离, '零改动不挂 ±0').not.toContain('±')
    expect(statusLine({ ...全素材, cost: { total: 1.5, currency: 'CNY' } })).toContain('CNY 1.5')
  })

  it('★ 装不下按优先级从尾丢：先丢成本，再耗时，再分支……**模型与忙闲一个都不丢**', () => {
    const 宽 = stringWidth(statusLine(全素材))
    expect(statusLine(全素材, 宽), '宽度正好 ⇒ 全给').toBe(statusLine(全素材))
    const 丢一个 = statusLine(全素材, 宽 - 1)
    expect(丢一个, '先丢最低优先级的成本').not.toContain('$')
    expect(丢一个, '其余仍在').toContain('⎇ main ±2')
    const 丢两个 = statusLine(全素材, 宽 - stringWidth(' · $0.0123') - stringWidth(' · 上轮 3.4s'))
    expect(丢两个).not.toContain('上轮')
    expect(丢两个, '模型与忙闲（必留）永远在').toContain('m · 空闲')
  })

  it('连必留都装不下 ⇒ 按**显示列**截断加省略号，绝不溢出（ink 会硬折行把输入区挤下去）', () => {
    const 行 = statusLine({ model: 'm'.repeat(30), plan: 'off', busy: true, interrupted: false, tokens: { prompt: 0, completion: 0 } }, 24)
    expect(行.endsWith('…')).toBe(true)
    expect(stringWidth(行)).toBeLessThanOrEqual(24)
    // 「运行中」是 6 列（3 个 CJK 字），按 `.length` 算会以为只占 3 列而裁短
    expect(stringWidth(行)).toBeGreaterThan(18)
  })

  /**
   * **滚动读数**（刀80）：alt screen 没有 scrollback，滚过之后屏上原本一个字都不说自己在哪。
   * 这几条判的是「哪几帧该出现」「数字对不对得上」「窄屏先丢谁」——它们都只有纯函数才判得动
   * （真帧只覆盖「按 PgUp 之后它确实出现」那一步，见 e2e）。
   */
  describe('滚动位置读数（刀80）', () => {
    it('★ 给了就报「第几到第几行 / 共几行」，且**行号从 1 起**（`top` 是 0 基的内部坐标）', () => {
      expect(scrollSegment({ top: 0, height: 29, total: 128 })).toBe('↕ 1–29/128')
      expect(scrollSegment({ top: 11, height: 22, total: 128 })).toBe('↕ 12–33/128')
    })

    it('在底部（调用方不给这一段）⇒ 屏上**一个字都不多**', () => {
      expect(statusLine(全素材)).not.toContain('↕')
      // 给了才出现，且排在 ctx 之前（滚过之后「我在哪」比水位更该先说）
      const 行 = statusLine({ ...全素材, scroll: { top: 11, height: 22, total: 128 } })
      expect(行).toBe('m · 空闲 · ↕ 12–33/128 · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123')
    })

    it('★ 窄屏先丢别的段，滚动读数留住（它只在滚动那一刻存在，丢了就白算）', () => {
      const 素材: StatusInput = { ...全素材, scroll: { top: 11, height: 22, total: 128 } }
      const 宽 = stringWidth('m · 空闲 · ↕ 12–33/128')
      expect(statusLine(素材, 宽), '刚好放得下必留段 + 滚动读数').toBe('m · 空闲 · ↕ 12–33/128')
      expect(statusLine(素材, 宽), 'ctx/plan/token/分支/耗时/成本全都让位').not.toContain('ctx')
    })

    it('数字口径：可见行数与总行数如实（不做四舍五入、不折成百分比）', () => {
      expect(scrollSegment({ top: 0, height: 29, total: 128 })).toContain('/128')
      expect(scrollSegment({ top: 0, height: 29, total: 128 }), '不许出现百分比').not.toContain('%')
    })
  })

  /**
   * **走开之后又长出来多少行**（刀84）：翻在历史里时模型还在说话，`↕` 的分母会涨，但没人盯着
   * 数字变——这一格补的就是「下面又多了 N 行」。三条：真有了才说、`新 0` 不说、窄屏先丢它。
   */
  describe('「走开之后新来多少行」（刀84）', () => {
    it('★ 有新行才缀上去，文案带单位', () => {
      expect(scrollSegment({ top: 11, height: 22, total: 128, 新: 9 })).toBe('↕ 12–33/128 · 新 9 行')
    })

    it('`新: 0` / 没给 ⇒ 与刀80 一字不差（这一格不是常驻读数）', () => {
      const 底 = '↕ 12–33/128'
      expect(scrollSegment({ top: 11, height: 22, total: 128, 新: 0 })).toBe(底)
      expect(scrollSegment({ top: 11, height: 22, total: 128 })).toBe(底)
    })

    it('★ 窄屏：`新 N 行` 从尾部先丢，`↕` 那三个数必须留住', () => {
      const 素材: StatusInput = { ...全素材, scroll: { top: 11, height: 22, total: 128, 新: 9 } }
      const 宽 = stringWidth('m · 空闲 · ↕ 12–33/128')
      expect(statusLine(素材, 宽), '刚好只放得下三个数').toBe('m · 空闲 · ↕ 12–33/128')
      expect(statusLine(素材, 宽), '不许为了「新 9 行」把行号挤掉').not.toContain('新')
    })
  })

  /**
   * **正在跑的工具**（刀85）：工具执行期间屏上完全静止（正文不流、字形是静态 `◌`），
   * 一个跑了两分钟的 `npm test` 和卡死的调用看起来一样。这一格是「它还活着」的证据。
   */
  describe('运行中工具的耗时（刀85）', () => {
    it('★ 文案：工具名 + 已跑多久，时间与「上轮」用同一个印法', () => {
      expect(runningToolSegment({ name: 'bash', ms: 3400, count: 1 })).toBe('⏱ bash 3.4s')
      expect(runningToolSegment({ name: 'bash', ms: 340, count: 1 })).toBe('⏱ bash 340ms')
      expect(runningToolSegment({ name: 'bash', ms: 75_000, count: 1 })).toBe('⏱ bash 1m15s')
    })

    it('长工具名裁到 16 列（`mcp__x__y` 那种会把整行吃掉，而这段不是必留项）', () => {
      const 段 = runningToolSegment({ name: 'mcp__a-very-long-server__some_tool', ms: 1000, count: 1 })
      expect(stringWidth(段)).toBeLessThanOrEqual(stringWidth('⏱ ') + 16 + 1 + stringWidth('1.0s'))
      expect(段.endsWith('… 1.0s')).toBe(true)
    })

    /**
     * **刀89**：core 的工具当前全并行 ⇒「三个一起跑」是常态。只印一个名字时，
     * 「1 个跑 9 秒」与「3 个一起跑」在屏上是同一句 `⏱ bash 9.0s`——个数得说出来。
     */
    it('★ 多个并行时先说个数（耗时是最久的那个）：`⏱ 3 个 · bash 12.0s`', () => {
      expect(runningToolSegment({ name: 'bash', ms: 12_000, count: 3 })).toBe('⏱ 3 个 · bash 12.0s')
      expect(runningToolSegment({ name: 'bash', ms: 900, count: 2 })).toBe('⏱ 2 个 · bash 900ms')
      // 单个**不加**「1 个」：老文案不为「只有一个」多印两个字（那是最常见的情形）
      expect(runningToolSegment({ name: 'bash', ms: 3400, count: 1 })).toBe('⏱ bash 3.4s')
    })

    it('★ 位置：排在 `↕` 之后、后台之前（都是「此刻」的事实）；窄屏时比 ctx/plan/token 更晚被丢', () => {
      const 素材: StatusInput = { ...全素材, scroll: { top: 11, height: 22, total: 128 }, running: { name: 'bash', ms: 3400, count: 1 } }
      expect(statusLine(素材)).toBe('m · 空闲 · ↕ 12–33/128 · ⏱ bash 3.4s · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123')
      // 宽度只够「必留 + ↕」时：running 与 ctx/plan/token 一起被丢，但**不许**把 ↕ 挤掉
      const 窄 = stringWidth('m · 空闲 · ↕ 12–33/128')
      expect(statusLine(素材, 窄)).toBe('m · 空闲 · ↕ 12–33/128')
    })
  })

  /**
   * **本轮已跑多久**（刀86）：等模型首 token、等下一轮、重试——这三段屏上没有任何别的动静。
   * 它拼在「运行中」后面、**进必留段**：可选段会被丢，而这一格的全部意义就是「一直都在」。
   */
  describe('本轮的实时耗时（刀86）', () => {
    it('★ 忙时报「运行中 12.0s」（与「上轮 3.4s」同一印法）', () => {
      expect(statusLine({ ...全素材, busy: true, elapsed: 12_000 })).toBe('m · 运行中 12.0s · ctx 12k/128k (10%) · plan off · ↑12k ↓456 tok · ⎇ main ±2 · 上轮 3.4s · $0.0123')
    })

    it('没给 elapsed（或不在忙）⇒ 还是原来那个「运行中」/「空闲」，一个字不多', () => {
      expect(statusLine({ ...全素材, busy: true })).toContain('m · 运行中 ·')
      expect(statusLine({ ...全素材, busy: false, elapsed: 12_000 }), '闲下来就不该再报它').toContain('m · 空闲 ·')
    })

    it('★ 中断态优先：要说的是「再按一次退出」，不是「跑了 42 秒」', () => {
      const 行 = statusLine({ ...全素材, busy: true, interrupted: true, elapsed: 42_000 })
      expect(行).toContain('已中断（再按 Ctrl+C 退出）')
      expect(行, '中断时不该还挂着耗时').not.toContain('42.0s')
    })

    it('★ 必留段：窄到只剩「模型 + 忙闲」时，这个数仍然在（这就是它不进可选段的原因）', () => {
      expect(statusLine({ ...全素材, busy: true, elapsed: 12_000 }, stringWidth('m · 运行中 12.0s'))).toBe('m · 运行中 12.0s')
    })
  })

  it('宽度为 0/1：给空串（放不下任何东西时别硬塞一个省略号）', () => {
    expect(statusLine(全素材, 0)).toBe('')
    expect(statusLine(全素材, 1)).toBe('')
  })
})
