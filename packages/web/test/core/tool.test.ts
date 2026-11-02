import { describe, expect, it } from 'vitest'

import { isErrOutput, outputText, toolSummary } from '../../src/core/tool.ts'

/**
 * 对话区：工具卡片（判据 5 的第二条——工具降级为次要呈现）。迁移自
 * `packages/server/test/ui-markdown.test.ts`（旧判据按 `tool-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 */
describe('对话区：工具卡片（判据 5 的第二条——工具降级为次要呈现）', () => {
  it('★ 一行摘要优先取「人一眼认出在干什么」的字段；取不到才退化成 JSON', () => {
    expect(toolSummary({ command: 'npm test\n--watch' })).toBe('$ npm test') // 只取首行
    expect(toolSummary({ file_path: 'packages/server/src/ui.ts' })).toBe('packages/server/src/ui.ts')
    expect(toolSummary({ pattern: 'TODO' })).toBe('TODO')
    expect(toolSummary({ weird: { nested: true } })).toContain('nested') // 兜底：不隐瞒参数
    expect(toolSummary('裸字符串\n第二行')).toBe('裸字符串')
    expect(toolSummary(null)).toBe('')
    // 空值不算「取到了」⇒ 落到 JSON 兜底（照样把入参摊开，绝不隐瞒）
    expect(toolSummary({ command: '' })).toBe('{"command":""}')
    expect(toolSummary({})).toBe('{}')
  })

  it('★ 失败判据与 dispatch 同源：只有含 error 字符串的对象才算失败', () => {
    expect(isErrOutput({ error: '策略拒绝：越界' })).toBe(true)
    expect(isErrOutput('普通输出')).toBe(false)
    expect(isErrOutput({})).toBe(false)
    expect(isErrOutput({ error: 42 })).toBe(false) // 非字符串不算（防误判）
    expect(isErrOutput(null)).toBe(false)
    expect(isErrOutput(undefined)).toBe(false)
  })

  it('★ 结果正文：字符串原样、对象缩进 JSON、空值空串（渲染端不出现 "undefined"）', () => {
    expect(outputText('done\n')).toBe('done\n')
    expect(outputText({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(outputText(undefined)).toBe('')
  })
})
