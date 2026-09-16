import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * `@` 提及的光标语法（spec/file-reference.md 决策 2）：**判据跑的就是发出去的那段源码**——
 * 从 `UI_JS`（`/ui.js` 逐字吐出的那份字符串）按 `ref-core` 标记切出纯函数，喂真输入。
 * 语义对照上游 dsh `packages/context/file-reference/src/grammar.ts`。
 */
interface Token { prefix: string; query: string; quoted: boolean }
interface Core {
  activeAtToken: (line: string, cursorCol: number) => Token | undefined
  formatMention: (cand: { path: string; kind: string }, preserveQuote?: boolean) => string | undefined
}

function loadCore(): Core {
  const mark = ['/* ref-core:start', '/* ref-core:end */'] as const
  for (const m of mark) {
    expect(UI_JS.indexOf(m), `${m} 必须存在且恰好一处`).toBe(UI_JS.lastIndexOf(m))
    expect(UI_JS.indexOf(m)).toBeGreaterThan(0)
  }
  const start = UI_JS.indexOf(mark[0])
  const end = UI_JS.indexOf(mark[1])
  const src = UI_JS.slice(start, end)
  // 阳性对照：切出来的是真源码（不是空串/半截），且**不碰 DOM**（否则 Node 里根本装不起来）
  expect(src.length).toBeGreaterThan(500)
  expect(src).toContain('function activeAtToken')
  expect(src).not.toContain('document')
  return new Function(`${src}\nreturn { activeAtToken: activeAtToken, formatMention: formatMention }`)() as Core
}

const core = loadCore()

describe('`@` 提及语法（spec/file-reference.md 决策 2）', () => {
  it('★ 触发条件：`@` 必须在**行首或空白之后**——邮箱里的 @ 不是补全触发点', () => {
    expect(core.activeAtToken('@src', 4)).toEqual({ prefix: '@src', query: 'src', quoted: false })
    expect(core.activeAtToken('看看 @src', 8)).toEqual({ prefix: '@src', query: 'src', quoted: false })
    // 上游原话：An `@` inside another token, such as an email address, is not a completion trigger
    expect(core.activeAtToken('mail me at a@b.com', 18)).toBeUndefined()
    expect(core.activeAtToken('a@b.com', 7)).toBeUndefined()
    // 光标不在 @ 段里（后面还有非空白字符）→ 不是「当前 token」
    expect(core.activeAtToken('@src 后面还有字', 10)).toBeUndefined()
    expect(core.activeAtToken('没有 at 号', 5)).toBeUndefined()
  })

  it('★ 引号形式：`@"含空格` 能继续补全（未闭合也算 token）', () => {
    expect(core.activeAtToken('@"my file', 9)).toEqual({ prefix: '@"my file', query: 'my file', quoted: true })
    // 已闭合的引号不算「光标还在 token 里」（补全该收了）
    expect(core.activeAtToken('@"my file" 之后', 13)).toBeUndefined()
    // 路径里的斜杠属于 query（补全要进子目录）
    expect(core.activeAtToken('@src/deep/pa', 12)).toEqual({ prefix: '@src/deep/pa', query: 'src/deep/pa', quoted: false })
  })

  it('★ 插入文本：无空格不加引号、有空格加引号、**目录留开引号**（好继续往里补）', () => {
    expect(core.formatMention({ path: 'README.md', kind: 'file' })).toBe('@README.md')
    expect(core.formatMention({ path: 'src/a.ts', kind: 'file' })).toBe('@src/a.ts')
    expect(core.formatMention({ path: 'my file.md', kind: 'file' })).toBe('@"my file.md"')
    expect(core.formatMention({ path: 'my dir', kind: 'directory' })).toBe('@"my dir/')
    expect(core.formatMention({ path: 'src', kind: 'directory' })).toBe('@src/')
    // preserveQuote：用户自己开的引号，即便不需要也保留（行为可预期）
    expect(core.formatMention({ path: 'plain.md', kind: 'file' }, true)).toBe('@"plain.md"')
  })

  it('★ 语法表示不了就**不插入**（控制字符/引号）：宁可不补全，也不写出一个读不回的提及', () => {
    expect(core.formatMention({ path: 'a' + String.fromCharCode(1) + 'b', kind: 'file' })).toBeUndefined()
    expect(core.formatMention({ path: 'a"b', kind: 'file' })).toBeUndefined()
    expect(core.formatMention({ path: 'ok.md', kind: 'file' })).toBe('@ok.md') // 阳性对照：正常路径照常
  })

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
