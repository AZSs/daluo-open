import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * 对话区呈现（spec/web-ui.md 决策 5）：assistant 文本走 Markdown 子集、工具调用降级为**次要卡片**。
 *
 * 纯函数判据（`mdParse` / `mdInline` / `toolSummary` / `isErrOutput` / `outputText`）已迁到直接
 * import 模块单测：`packages/web/test/core/md.test.ts` 与 `packages/web/test/core/tool.test.ts`。
 * 这里只留「整份发出去的 `/ui.js`」层面的结构门——它判的是页面源码形态，不是纯函数行为。
 */
describe('对话区：结构门（判据 5 的源码形态）', () => {
  it('★ 结构门：标记成对、纯函数区段不碰 DOM、整份 /ui.js 无 innerHTML 无外部地址', () => {
    expect((UI_JS.match(/md-core:start/g) ?? []).length).toBe(1)
    expect((UI_JS.match(/tool-core:start/g) ?? []).length).toBe(1)
    expect(UI_JS).not.toContain('innerHTML')
    expect(UI_JS).not.toMatch(/https?:\/\//) // 源码里连字面量都不许有（safeHref 用拼接绕开）
  })
})
