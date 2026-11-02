import { describe, expect, it } from 'vitest'

import { hlLangOf, highlight } from '../../src/core/hl.ts'

/**
 * 自写高亮词法的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 判据 35；旧判据按 `hl-core` 标记切 `page.js` 源码再
 * `new Function('NL', …)` 把页面级换行常量喂进去——迁移后 `NL` 是模块 `import`
 * （最小修正见报告）——断言与输入一字未改）。
 *
 * 口径：零外部依赖、按行切、**不许吃掉字符**（着色是"换个画法"，不是重写内容）；认不出的语言
 * 返回 null（不假装会高亮）；`#` 在 bash 是注释、在 ts 不是。
 */
type Tok = { t: string; v: string }

describe('语法高亮：自写词法（hl-core）', () => {
  it('★ 自写词法：ts 四类 token / bash 的 # / 转义引号 / 语言别名与认不出', () => {
    const kinds = (line: Tok[]): string[] => line.map((x) => x.t)
    const textOf = (line: Tok[]): string => line.map((x) => x.v).join('')

    // ts：关键字 / 数字 / 注释 / 字符串四类都命中
    const ts = highlight('const n = 42 // 说明\nconst s = "hi"', 'ts')! as Tok[][]
    expect(ts.length, '按行切').toBe(2)
    expect(textOf(ts[0]!), '**不许吃掉字符**（着色是"换个画法"，不是重写内容）').toBe('const n = 42 // 说明')
    // 相邻的 plain 会**合并**成一个 token（与 mdInline 同款）——断言带上值，把这层行为也钉住
    expect(ts[0]!.map((x) => x.t + ':' + x.v)).toEqual(['kw:const', 'plain: n = ', 'num:42', 'plain: ', 'com:// 说明'])
    expect(kinds(ts[1]!).filter((k) => k !== 'plain'), '字符串要着色').toContain('str')

    // bash：`#` 是注释（不是 ts 的 `//`）——同一段文本换个语言结论就该变
    expect(kinds(highlight('# 注释', 'bash')![0]! as Tok[])).toEqual(['com'])
    expect(kinds(highlight('# 注释', 'ts')![0]! as Tok[]), 'ts 里 # 不是注释').not.toEqual(['com'])

    // 转义引号不许把字符串截断（只看前一个字符是不是反斜杠）
    const esc = highlight('const s = "a\\"b"', 'ts')![0]! as Tok[]
    expect(textOf(esc)).toBe('const s = "a\\"b"')
    expect(esc.filter((x) => x.t === 'str').length, '转义引号仍属于同一个字符串 token').toBe(1)

    // 语言别名归一 + **认不出返回 null**（阳性对照：不许假装会高亮）
    expect(hlLangOf('TS')).toBe('ts')
    expect(hlLangOf('py')).toBe('python')
    expect(hlLangOf('yml')).toBe('yaml')
    expect(hlLangOf('brainfuck')).toBe(null)
    expect(highlight('SELECT 1', 'brainfuck')).toBe(null)
    expect(highlight('SELECT 1', '')).toBe(null)
  })
})
