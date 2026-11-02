import { describe, expect, it } from 'vitest'

import { queueLabel, queueRowText } from '../../src/core/queue.ts'

/**
 * 输入队列面板文案的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 16；旧判据按 `queue-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * **两档必须分得清**：措辞含糊会让人以为「排队」也能立刻生效。
 */
describe('输入队列面板：两档文案（queue-core）', () => {
  it('★ 排队 / 插话两档文案与行文', () => {
    expect(queueLabel('queued')).toBe('排队')
    expect(queueLabel('steering')).toBe('插话')
    expect(queueLabel('steering')).not.toBe(queueLabel('queued'))
    expect(queueRowText({ placement: 'steering', content: '记得看第二行' })).toBe('插话：记得看第二行')
  })
})
