import { describe, expect, it } from 'vitest'

import { classifyIcon as classifyIconRaw } from '../../src/core/classify.ts'

// 测试侧类型桥：抽出的模块保持原样（@ts-nocheck，第二参无默认值）；调用形状与旧判据一致（一参）。
const classifyIcon = classifyIconRaw as (name: string, isDir?: boolean) => string

/**
 * 文件类型判定的**纯函数判据**（2026-09-17 翻面：classifyIcon 的按语言分类接管粗分档）：
 * 直接 import 页面用的同一份模块（迁移自 `packages/server/test/ui-dsh-metrics.test.ts`；
 * 旧判据把 `icons-core` + `classify-core` + `tree-core` 三段一起切出来再 `new Function` 求值
 * ——断言与输入一字未改）。
 *
 * 依赖关系：分类表在 `icons.ts`（`CODE_*` / `TRAD_*`），本模块通过 import 取同一份表
 * （最小修正见报告；表只许有一份）。
 */
describe('片④续：文件类型判定（dsh classifyFileType 的四级优先级）', () => {
  it('★ 类型判定是纯函数（2026-09-17 翻面：classifyIcon 的按语言分类接管粗分档）', () => {
    // 语言档（dsh code-file-types 的四级优先级各验一条）
    expect(classifyIcon('a.ts')).toBe('code:typescript')
    expect(classifyIcon('app.tsx')).toBe('code:react')
    expect(classifyIcon('package.json'), '名字精确规则').toBe('code:node')
    expect(classifyIcon('Dockerfile'), '大小写不敏感 + 名字规则').toBe('code:docker')
    expect(classifyIcon('.gitignore')).toBe('code:git')
    expect(classifyIcon('.env.local'), '前缀规则').toBe('code:env')
    expect(classifyIcon('tab.component.ts'), '后缀规则').toBe('code:angular')
    expect(classifyIcon('main.rs')).toBe('code:rust')
    // 传统档（dsh FileTypeIcon 的 EXTENSION_TYPES / NAME_TYPES）
    expect(classifyIcon('README.MD'), '大小写不敏感').toBe('markdown')
    expect(classifyIcon('index.htm')).toBe('html')
    expect(classifyIcon('logo.svg')).toBe('image')
    expect(classifyIcon('book.xlsx')).toBe('excel')
    expect(classifyIcon('v.mp4')).toBe('video')
    expect(classifyIcon('paper.pdf')).toBe('pdf')
    expect(classifyIcon('deck.pptx')).toBe('ppt')
    expect(classifyIcon('memo.docx')).toBe('word')
    expect(classifyIcon('sheet.scss'), 'scss 是传统 code 档（不是语言图标）').toBe('code')
    // 兜底与优先级
    expect(classifyIcon('LICENSE'), '无扩展名 ≠ 代码').toBe('other')
    expect(classifyIcon('anydir', true), '目录优先于名字').toBe('dir')
  })
})
