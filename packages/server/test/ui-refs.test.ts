import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * `@` 提及的**结构门**（spec/file-reference.md 决策 2）。纯函数判据（`activeAtToken` /
 * `formatMention`）已迁到直接 import 模块单测：`packages/web/test/core/ref.test.ts`。
 * 这里只留「整份发出去的 `/ui.js`」层面的断言——它们判的是页面接线，不是纯函数行为。
 */
describe('`@` 提及语法（spec/file-reference.md 决策 2）', () => {
  it('★ 结构门：整份 /ui.js 仍无 innerHTML、无外部地址，且页面真接了 `/refs`', () => {
    expect(UI_JS).not.toContain('innerHTML')
    expect(UI_JS).not.toMatch(/https?:\/\//)
    expect(UI_JS).toContain("fetch('/refs?query='")
    expect(UI_JS).toContain('function scheduleRefs')
    expect(UI_JS).toContain('function acceptRef')
    // **弹层开着时 Enter 是「选中」而不是「发送」**：两条 return 的先后就是这条语义
    expect(UI_JS).toContain("var open = !$('refs').hidden && refList.length > 0")
    const acceptAt = UI_JS.indexOf('return acceptRef(refIndex)')
    // 发送那一条的写法随输入法保护改成了 `if (act === 'send') send(e)`（act 由纯函数算），
    // 但**不变量没变**：选中分支必须排在发送之前，否则刚打完 @path 一回车就把半截路径发出去了。
    const sendAt = UI_JS.indexOf("if (act === 'send') send(e)")
    expect(acceptAt).toBeGreaterThan(0)
    expect(sendAt).toBeGreaterThan(0)
    expect(acceptAt, '选中必须排在发送之前（否则刚打完 @path 一回车就把半截路径发出去了）').toBeLessThan(sendAt)
  })
})
