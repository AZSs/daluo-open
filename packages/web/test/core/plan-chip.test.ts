import { describe, expect, it } from 'vitest'

import { SessionEvent } from '@daluo/core'

import { planChipNext } from '../../src/core/plan-chip.ts'

/**
 * 会话头「计划模式」指示的**纯函数判据**（真状态，不是 dsh 那枚预设名芯片）：直接 import 页面用的
 * 同一份模块（迁移自 `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `plan-chip-core`
 * 标记切 `page.js` 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 2026-09-17 的教训（本判据的由来）：旧代码在 `policy/profile` 分支里读 `ev.planMode`（字段名
 * 是错的，契约是 `{ active }`），于是芯片永远不亮、`metaOf` 永远报「关」，而 139 条判据全绿。
 * 现在改成：**用 core 自己的 `SessionEvent` 解析出真事件对象**，喂进纯函数，断言显示态。
 * 字段名一旦对不上（改回 `planMode`、或上游把 `active` 改名），这里立刻红。
 */
describe('会话头：计划模式指示（真状态，不是 dsh 那枚预设名芯片）', () => {
  it('★ 判据 13：用 core 的 SessionEvent 真事件回放——开着亮、关掉灭、last-wins、无关事件不动', () => {
    // 事件从 **core 的契约**造（不是手写对象）：`active` 一旦改名，这里构造就失败 ⇒ 红
    const evOf = (o: Record<string, unknown>) => SessionEvent.parse({
      sessionId: 's1', seq: 1, ts: '2026-09-18T00:00:00.000Z', type: 'plan/mode', ...o,
    })
    const on = evOf({ active: true })
    const off = evOf({ active: false })
    expect((on as { active?: unknown }).active, '自检：真解析出的字段就叫 active').toBe(true)

    expect(planChipNext(false, on), '进计划模式 ⇒ 亮').toBe(true)
    expect(planChipNext(true, off), '交出计划（退出）⇒ 灭').toBe(false)
    expect(planChipNext(true, { type: 'todo/update', todos: [] }), '无关事件不改显示态（last-wins，只有 plan/mode 说了算）').toBe(true)
    expect(planChipNext(false, undefined), '没有事件时不亮').toBe(false)
    // **阳性对照**：这条断言必须能红——真事件开着时若结果还是 false，说明在读别的字段
    expect(planChipNext(false, on)).not.toBe(false)
  })
})
