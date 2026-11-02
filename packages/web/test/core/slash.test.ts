import { describe, expect, it } from 'vitest'

import { activeCmdName, commandLineOf } from '../../src/core/slash.ts'

/**
 * 命令行识别的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui.test.ts` 的命令行识别那一条；旧判据按 `slash-core` 标记切 `page.js`
 * 源码再 `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：行首 `/` + 名字形态才走命令（**绝对路径不是命令**）；菜单 token 只在「还在写名字」时给
 * 候选（出现空白 = 已在写参数 ⇒ 收起）。
 */
describe('命令行识别：slash-core', () => {
  it('★ 命令行识别：行首 / + 名字形态才走命令；**路径不被误当命令**（真输入，不是字符串比对）', () => {
    // 正例：命令 + 参数、光杆命令
    expect(commandLineOf('/title 新名字')?.name).toBe('title')
    expect(commandLineOf('/help')?.name).toBe('help')
    expect(commandLineOf('/archive')).toMatchObject({ name: 'archive' })
    // **反例（承重）：绝对路径不是命令**——名字规则是小写字母开头，大写字母天然排除
    expect(commandLineOf('/Users/zhangzhi/Documents/x.md')).toBe(null)
    expect(commandLineOf('/tmp/a.txt 读一下')).toBe(null)
    // 不在行首都不是命令；中文/空也不是
    expect(commandLineOf('你好 /help')).toBe(null)
    expect(commandLineOf('/')).toBe(null)
    expect(commandLineOf('/UPPER')).toBe(null)
    // 菜单 token：只在「还在写名字」时给候选（出现空白 = 已在写参数 ⇒ 收起）
    expect(activeCmdName('/ti')).toBe('ti')
    expect(activeCmdName('/')).toBe('')
    expect(activeCmdName('/title 新名')).toBe(null)
    expect(activeCmdName('看 /ti')).toBe(null)
    expect(activeCmdName('/Users'), '菜单 token 也要挡大写（否则 /Users 一路列出候选）').toBe(null)
  })
})
