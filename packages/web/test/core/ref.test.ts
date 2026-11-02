import { describe, expect, it } from 'vitest'

import { activeAtToken, formatMention as formatMentionRaw } from '../../src/core/ref.ts'

// 测试侧类型桥：抽出的模块保持原样（preserveQuote 无默认值）。
const formatMention = formatMentionRaw as (cand: { path: string; kind: string }, preserveQuote?: boolean) => string | undefined

/**
 * `@` 提及的光标语法（spec/file-reference.md 决策 2）：判据直接 import 页面用的同一份模块
 * （迁移自 `packages/server/test/ui-refs.test.ts`；旧判据按 `ref-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 * 语义对照上游 dsh `packages/context/file-reference/src/grammar.ts`。
 */
describe('`@` 提及语法（spec/file-reference.md 决策 2）', () => {
  it('★ 触发条件：`@` 必须在**行首或空白之后**——邮箱里的 @ 不是补全触发点', () => {
    expect(activeAtToken('@src', 4)).toEqual({ prefix: '@src', query: 'src', quoted: false })
    expect(activeAtToken('看看 @src', 8)).toEqual({ prefix: '@src', query: 'src', quoted: false })
    // 上游原话：An `@` inside another token, such as an email address, is not a completion trigger
    expect(activeAtToken('mail me at a@b.com', 18)).toBeUndefined()
    expect(activeAtToken('a@b.com', 7)).toBeUndefined()
    // 光标不在 @ 段里（后面还有非空白字符）→ 不是「当前 token」
    expect(activeAtToken('@src 后面还有字', 10)).toBeUndefined()
    expect(activeAtToken('没有 at 号', 5)).toBeUndefined()
  })

  it('★ 引号形式：`@"含空格` 能继续补全（未闭合也算 token）', () => {
    expect(activeAtToken('@"my file', 9)).toEqual({ prefix: '@"my file', query: 'my file', quoted: true })
    // 已闭合的引号不算「光标还在 token 里」（补全该收了）
    expect(activeAtToken('@"my file" 之后', 13)).toBeUndefined()
    // 路径里的斜杠属于 query（补全要进子目录）
    expect(activeAtToken('@src/deep/pa', 12)).toEqual({ prefix: '@src/deep/pa', query: 'src/deep/pa', quoted: false })
  })

  it('★ 插入文本：无空格不加引号、有空格加引号、**目录留开引号**（好继续往里补）', () => {
    expect(formatMention({ path: 'README.md', kind: 'file' })).toBe('@README.md')
    expect(formatMention({ path: 'src/a.ts', kind: 'file' })).toBe('@src/a.ts')
    expect(formatMention({ path: 'my file.md', kind: 'file' })).toBe('@"my file.md"')
    expect(formatMention({ path: 'my dir', kind: 'directory' })).toBe('@"my dir/')
    expect(formatMention({ path: 'src', kind: 'directory' })).toBe('@src/')
    // preserveQuote：用户自己开的引号，即便不需要也保留（行为可预期）
    expect(formatMention({ path: 'plain.md', kind: 'file' }, true)).toBe('@"plain.md"')
  })

  it('★ 语法表示不了就**不插入**（控制字符/引号）：宁可不补全，也不写出一个读不回的提及', () => {
    expect(formatMention({ path: 'a' + String.fromCharCode(1) + 'b', kind: 'file' })).toBeUndefined()
    expect(formatMention({ path: 'a"b', kind: 'file' })).toBeUndefined()
    expect(formatMention({ path: 'ok.md', kind: 'file' })).toBe('@ok.md') // 阳性对照：正常路径照常
  })
})
