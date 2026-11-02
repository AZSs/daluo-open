import { describe, expect, it } from 'vitest'

import { CODE_ART, CODE_EXT, CODE_NAME, GLYPH, TRAD_EXT, TRAD_NAME } from '../../src/core/icons.ts'

/**
 * 语言图标冻结表的**纯函数判据**：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts` 的「冻结表完整性」那一条；旧判据把 `icons-core`
 * 区段切出来再 `new Function` 求值——断言与输入一字未改）。
 *
 * 这张表是**喂 DOMParser 的唯一输入**：静态标记不许夹脚本/事件属性，也不许出现反引号
 * （它会提前闭合页面模板里的字符串）。
 */
describe('按语言的图标字形：冻结表完整性（icons-core）', () => {
  it('★ 冻结表完整性：CODE_ART 48 键、分类表 28/107/49/3；artwork 不含脚本与事件属性', () => {
    expect(Object.keys(CODE_ART).length, '语言 logo（dsh CODE_FILE_TYPES 全集）').toBe(48)
    expect(Object.keys(CODE_NAME).length).toBe(28)
    expect(Object.keys(CODE_EXT).length).toBe(107)
    expect(Object.keys(TRAD_EXT).length).toBe(49)
    expect(Object.keys(TRAD_NAME).length).toBe(3)
    expect(Object.keys(GLYPH.marks).sort()).toEqual(['code', 'excel', 'html', 'image', 'markdown', 'pdf', 'ppt', 'video', 'word'])
    expect(GLYPH.folder.length, '目录形不是空串').toBeGreaterThan(500)
    // 喂 DOMParser 的只有这张冻结表：静态标记不许夹脚本/事件属性（dsh 包测同款检查）
    for (const v of Object.values(CODE_ART)) {
      expect(v).not.toMatch(/<script/i)
      expect(v).not.toMatch(/\son\w+=/)
      expect(v).not.toContain('`')
    }
  })
})
