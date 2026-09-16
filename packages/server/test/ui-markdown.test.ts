import { describe, expect, it } from 'vitest'

import { UI_JS } from '../src/ui.ts'

/**
 * 对话区呈现（spec/web-ui.md 决策 5）：assistant 文本走 Markdown 子集、工具调用降级为**次要卡片**。
 *
 * **判据跑的就是发出去的那段源码**：从 `UI_JS`（`/ui.js` 逐字吐出的那份字符串）里按标记切出
 * 纯函数区段，`new Function` 装出来喂真输入。于是「页面上的解析行为」与「这里断言的行为」
 * 是同一份字节——不靠「另写一份等价实现」来自证（那种自证会漂移）。
 */
interface Seg {
  t: string
  v: string
  href?: string
}
interface Block {
  kind: string
  level?: number
  lang?: string
  text?: string
  inline?: Seg[]
  items?: Seg[][]
}
interface Core {
  mdParse: (t: string) => Block[]
  mdInline: (t: string) => Seg[]
  toolSummary: (i: unknown) => string
  isErrOutput: (o: unknown) => boolean
  outputText: (o: unknown) => string
}

function loadCore(): Core {
  const mdStart = UI_JS.indexOf('/* md-core:start')
  const mdEnd = UI_JS.indexOf('/* md-core:end */')
  const tStart = UI_JS.indexOf('/* tool-core:start')
  const tEnd = UI_JS.indexOf('/* tool-core:end */')
  // 标记必须**各只一处**：切片靠 indexOf，多一处就会切错（阳性对照的意义所在）
  for (const [what, mark] of [
    ['md-core:start', '/* md-core:start'],
    ['md-core:end', '/* md-core:end */'],
    ['tool-core:start', '/* tool-core:start'],
    ['tool-core:end', '/* tool-core:end */'],
  ] as const) {
    expect(UI_JS.indexOf(mark), `${what} 必须恰好一处`).toBe(UI_JS.lastIndexOf(mark))
    expect(UI_JS.indexOf(mark), `${what} 必须存在`).toBeGreaterThan(0)
  }
  expect(mdStart).toBeLessThan(mdEnd)
  const mdSrc = UI_JS.slice(mdStart, mdEnd)
  const src = UI_JS.slice(tStart, tEnd)
  // 阳性对照：切出来的是**真源码**（不是空串/半截），且 md 区段确实落在工具区段里
  expect(mdSrc.length).toBeGreaterThan(2000)
  expect(src.length).toBeGreaterThan(mdSrc.length)
  expect(src).toContain('function mdParse')
  expect(src).toContain('function toolSummary')
  // 纯函数区段的**结构前提**：不得碰 DOM／不得读全局——否则 Node 里根本装不起来
  expect(mdSrc).not.toContain('document')
  expect(mdSrc).not.toContain('createElement')
  expect(mdSrc).not.toContain('innerHTML')
  return new Function(
    `${src}\nreturn { mdParse: mdParse, mdInline: mdInline, toolSummary: toolSummary, isErrOutput: isErrOutput, outputText: outputText }`,
  )() as Core
}

const core = loadCore()

describe('对话区：Markdown 子集（spec/web-ui.md 决策 5）', () => {
  it('★ 块级：标题按层级、列表分有序无序、引用/分隔线成块', () => {
    const blocks = core.mdParse(
      ['# 一级', '#### 四级', '', '- 甲', '- 乙', '', '1. 第一步', '2. 第二步', '', '> 引用一句', '', '---'].join('\n'),
    )
    expect(blocks.map((b) => b.kind)).toEqual(['h', 'h', 'ul', 'ol', 'quote', 'hr'])
    expect(blocks[0]).toMatchObject({ kind: 'h', level: 1 })
    expect(blocks[1]).toMatchObject({ kind: 'h', level: 4 })
    expect(blocks[2]!.items!.length).toBe(2)
    expect(blocks[3]!.items!.length).toBe(2)
    // 井号后面没空格不算标题（`#hashtag` 是正文）
    expect(core.mdParse('#hashtag')[0]).toMatchObject({ kind: 'p' })
  })

  it('★ 围栏代码：带语言标签，且**块内不解析行内**（代码就是代码）', () => {
    const blocks = core.mdParse(['```ts', 'const a = **不是粗体**', '```'].join('\n'))
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toMatchObject({ kind: 'code', lang: 'ts', text: 'const a = **不是粗体**' })
    expect(blocks[0]!.inline).toBeUndefined()
  })

  it('★ 未闭合的围栏吃到结尾——**不丢内容**（模型流式输出经常来不及收尾）', () => {
    const blocks = core.mdParse(['说明：', '', '```', 'line1', 'line2'].join('\n'))
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'code'])
    expect(blocks[1]!.text).toBe('line1\nline2')
  })

  it('★ 行内：代码 / 粗体 / 斜体；相邻纯文本合并成一段（DOM 节点不碎成一地）', () => {
    expect(core.mdInline('a **b** c')).toEqual([
      { t: 'text', v: 'a ' },
      { t: 'b', v: 'b' },
      { t: 'text', v: ' c' },
    ])
    expect(core.mdInline('混合 **粗** 与 *斜* 与 `码`')).toEqual([
      { t: 'text', v: '混合 ' },
      { t: 'b', v: '粗' },
      { t: 'text', v: ' 与 ' },
      { t: 'i', v: '斜' },
      { t: 'text', v: ' 与 ' },
      { t: 'code', v: '码' },
    ])
  })

  it('★ 落单的反引号当普通字符：不能吃掉后面一整段（旧实现在这里会吞内容）', () => {
    expect(core.mdInline('cost is 5` here')).toEqual([{ t: 'text', v: 'cost is 5` here' }])
  })

  it('★ 链接只认 http/https：javascript:/data: **不生成 href**，但目标原样留在文本里', () => {
    expect(core.mdInline('[站点](https://example.com/a)')).toEqual([
      { t: 'a', v: '站点', href: 'https://example.com/a' },
    ])
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', './rel.md']) {
      const segs = core.mdInline(`[点我](${bad})`)
      expect(segs.some((s) => s.href !== undefined), `${bad} 不得产出 href`).toBe(false)
      // 内容不丢：目标作为纯文本可见（不给出站面，也不偷偷吞掉）
      expect(segs.map((s) => s.v).join('')).toContain('点我')
    }
  })

  it('★ 空白/纯空白 → 零块（页面据此不留空气泡）', () => {
    expect(core.mdParse('')).toEqual([])
    expect(core.mdParse('   \n\n  \n')).toEqual([])
  })

  it('★ 结构门：标记成对、纯函数区段不碰 DOM、整份 /ui.js 无 innerHTML 无外部地址', () => {
    expect((UI_JS.match(/md-core:start/g) ?? []).length).toBe(1)
    expect((UI_JS.match(/tool-core:start/g) ?? []).length).toBe(1)
    expect(UI_JS).not.toContain('innerHTML')
    expect(UI_JS).not.toMatch(/https?:\/\//) // 源码里连字面量都不许有（safeHref 用拼接绕开）
  })
})

describe('对话区：工具卡片（判据 5 的第二条——工具降级为次要呈现）', () => {
  it('★ 一行摘要优先取「人一眼认出在干什么」的字段；取不到才退化成 JSON', () => {
    expect(core.toolSummary({ command: 'npm test\n--watch' })).toBe('$ npm test') // 只取首行
    expect(core.toolSummary({ file_path: 'packages/server/src/ui.ts' })).toBe('packages/server/src/ui.ts')
    expect(core.toolSummary({ pattern: 'TODO' })).toBe('TODO')
    expect(core.toolSummary({ weird: { nested: true } })).toContain('nested') // 兜底：不隐瞒参数
    expect(core.toolSummary('裸字符串\n第二行')).toBe('裸字符串')
    expect(core.toolSummary(null)).toBe('')
    // 空值不算「取到了」⇒ 落到 JSON 兜底（照样把入参摊开，绝不隐瞒）
    expect(core.toolSummary({ command: '' })).toBe('{"command":""}')
    expect(core.toolSummary({})).toBe('{}')
  })

  it('★ 失败判据与 dispatch 同源：只有含 error 字符串的对象才算失败', () => {
    expect(core.isErrOutput({ error: '策略拒绝：越界' })).toBe(true)
    expect(core.isErrOutput('普通输出')).toBe(false)
    expect(core.isErrOutput({})).toBe(false)
    expect(core.isErrOutput({ error: 42 })).toBe(false) // 非字符串不算（防误判）
    expect(core.isErrOutput(null)).toBe(false)
    expect(core.isErrOutput(undefined)).toBe(false)
  })

  it('★ 结果正文：字符串原样、对象缩进 JSON、空值空串（渲染端不出现 "undefined"）', () => {
    expect(core.outputText('done\n')).toBe('done\n')
    expect(core.outputText({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(core.outputText(undefined)).toBe('')
  })
})
