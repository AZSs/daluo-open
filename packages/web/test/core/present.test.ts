import { describe, expect, it } from 'vitest'

import { cardKind, cardTitle } from '../../src/core/present.ts'

/**
 * 工具卡标题/类型的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 21；旧判据在页面源码上把 `tool-core` 与 `present-core`
 * 两段拼起来再 `new Function` 求值，因为 present 里用到 toolSummary——迁移后这条依赖是模块
 * `import`（最小修正见报告）——断言与输入一字未改）。
 *
 * 口径：工具自带人话标题优先，没给才回退到「从参数猜」；没有 kind 就不显示（不拿工具名冒充类型）。
 */
describe('工具卡：人话标题优先（present-core）', () => {
  it('★ 工具卡优先用**工具自带**的人话标题，没给才回退到「从参数猜」', () => {
    const 参数 = { command: 'npm test' }
    expect(cardTitle({ title: '运行命令：npm test', kind: 'shell' }, 参数), '工具有话说 → 听工具的').toBe('运行命令：npm test')
    expect(cardTitle(undefined, 参数), '工具没给 → 回退到从参数猜（老行为）').toBe('$ npm test')
    expect(cardTitle({ title: '' }, 参数), '空标题不算「有话说」').toBe('$ npm test')
    expect(cardKind({ kind: 'shell' })).toBe('shell')
    expect(cardKind(undefined)).toBe('')
    expect(cardKind({ kind: '' }), '没有 kind 就不显示（不拿工具名冒充类型）').toBe('')
  })
})
