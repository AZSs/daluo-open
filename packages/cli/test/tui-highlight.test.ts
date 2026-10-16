import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import chalk from 'chalk'
import { afterEach, describe, expect, it } from 'vitest'

import { highlightToAnsi } from '../src/tui/markdown.ts'

/**
 * highlight.js 的**类型替身契约**（`src/tui/highlight-core.d.ts` / `highlight-language.d.ts`）。
 *
 * 替身的存在理由：官方 d.ts 里那条 `/// <reference lib="dom" />` 会把 DOM 灌进整个仓的类型程序。
 * 代价是「官方签名变了替身不会自己跟」——所以这里在**运行时**把替身声明的四样各真跑一遍，
 * 并看住 `tsconfig.json` 的那段 `paths`（被人顺手删掉 ⇒ DOM 会**安静地**回来，只在
 * `packages/protocol` / `packages/server` 报一堆看不懂的错）。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..')

/** chalk 在非 TTY 下自动关色；本组要断言「颜色真的打出来了」，所以显式开。 */
const 原级别 = chalk.level
afterEach(() => {
  chalk.level = 原级别
})

const 剥色 = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')

describe('highlight.js 类型替身（spec/tui.md 刀2 的配套契约）', () => {
  it('tsconfig 的 paths 仍指向替身，且替身文件真的在（删了 = DOM 会安静回来）', () => {
    const tsconfig = JSON.parse(readFileSync(join(仓根, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { paths?: Record<string, string[]> }
    }
    const paths = tsconfig.compilerOptions?.paths ?? {}
    expect(paths['highlight.js'], 'highlight.js 的类型入口必须被换成替身').toEqual(['./packages/cli/src/tui/highlight-core.ts'])
    expect(paths['highlight.js/lib/core']).toEqual(['./packages/cli/src/tui/highlight-core.ts'])
    // 通配一条盖住全部语言模块（它们运行时同形：默认导出一个 LanguageFn）
    expect(paths['highlight.js/lib/languages/*']).toEqual(['./packages/cli/src/tui/highlight-language.ts'])
    for (const 相对 of Object.values(paths).flat()) {
      expect(() => readFileSync(join(仓根, 相对), 'utf8'), `${相对} 不存在`).not.toThrow()
    }
  })

  it('`registerLanguage` + `highlight`（指定语言）：真出 ANSI，且剥色后就是原文', () => {
    chalk.level = 1
    const out = highlightToAnsi('const a = 1', 'javascript')
    expect(out, '注册过的语言必须真的着色（否则 registerLanguage 那条链断了）').toContain('\x1b[')
    expect(剥色(out)).toBe('const a = 1')
  })

  it('`highlightAuto`（不给语言）：也能着色——`highlightToAnsi` 的第二条路径', () => {
    chalk.level = 1
    const out = highlightToAnsi('const a = 1\n')
    expect(out).toContain('\x1b[')
    expect(剥色(out)).toBe('const a = 1\n')
  })

  it('`getLanguage`：没注册过的语言原样返回，不抛、不打日志', () => {
    chalk.level = 1
    expect(highlightToAnsi('+++.--', 'brainfuck')).toBe('+++.--')
    expect(highlightToAnsi('', 'javascript')).toBe('')
  })
})
