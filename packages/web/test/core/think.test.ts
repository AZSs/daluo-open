import { describe, expect, it } from 'vitest'

import { reasoningSummary, shortTail as shortTailRaw, summaryCompletedLine, summaryFirstLine } from '../../src/core/think.ts'

// 测试侧类型桥：抽出的模块保持原样（第二参无默认值）。
const shortTail = shortTailRaw as (t: string, m?: number) => string

/**
 * 推理行折叠摘要的**纯函数判据**（`shortTail`）：直接 import 页面用的同一份模块（迁移自
 * `packages/server/test/ui-dsh-metrics.test.ts`；旧判据按 `think-core` 标记切 `page.js` 源码再
 * `new Function` 求值——断言与输入一字未改）。
 *
 * 钉两条：①折叠态摘要取**尾部**（dsh `.summary[data-follow-end]` 同义：人看的是「现在想到
 * 哪儿了」）；②摘要起点对齐**词边界**（英文退到词首；中文与超长词仍按字切，不无限退）。
 */
describe('推理行（ReasoningRow）：折叠态摘要', () => {
  it('★ 折叠态摘要取**尾部**（dsh .summary[data-follow-end] 同义）', () => {
    expect(shortTail('  多   空格\n换行  ')).toBe('多 空格 换行')
    expect(shortTail('一二三四五', 3)).toBe('…三四五')
    expect(shortTail('短', 60)).toBe('短')
    expect(shortTail('', 10)).toBe('')
  })

  /**
   * 起点对齐词边界（2026-09-19 用户实测驱动）：按字符数硬切会切在词中间——英文里 `here.` 被切成
   * `ere.`，那行读起来像**坏字**（"省略了开头"的信号被读成"文字坏了"）。三条边界都要钉住：
   * 英文退到词首、中文（无空格）照旧按字切、超长词退无可退时也照旧按字切（**不能无限退**）。
   */
  it('★ 摘要起点对齐**词边界**（英文退到词首；中文与超长词仍按字切，不无限退）', () => {
    // 硬切会落在 "delta" 中间（`…elta epsilon`）；退到词首 ⇒ 从 delta 起
    expect(shortTail('alpha beta gamma delta epsilon', 12), '退到词首').toBe('…delta epsilon')
    // 用户现场那句的真实形态：原样喂进去，起点必须是 `here.` 而不是 `ere.`
    const 现场 =
      'The user said "说一句话" (say a sentence) and then "1". This is just a simple request to say something. There\'s no task here. I should just respond with a sentence. No tools needed.'
    const 摘要 = shortTail(现场)
    expect(摘要.startsWith('…here.'), `起点该是词首，实际 ${JSON.stringify(摘要)}`).toBe(true)
    expect(摘要, '绝不留下被切坏的残词').not.toContain('…ere.')
    // 中文没空格 ⇒ 照旧按字切（那本来就是中文的正常形态，不是残缺）
    expect(shortTail('一二三四五六七八九十', 4)).toBe('…七八九十')
    // 超长词（16 字内没有空白）⇒ 也照旧按字切（**不能无限往后退**，否则摘要长度失控）
    expect(shortTail('x'.repeat(40) + ' ' + 'y'.repeat(30), 10)).toBe('…' + 'y'.repeat(10))
  })
})

/**
 * dsh `ReasoningRow` 的摘要口径（2026-11-03 复刻后）：非流式取**第一行**、流式取
 * 「最近完成段落的第一行」（正在写的那行不算），并去掉 `**` 标记。三个纯函数逐字移植自
 * dsh @ dsh-v0.2.1-rc.5 的 `ui-chat/src/client/chat/ReasoningRow.tsx`。
 */
describe('思考行摘要（dsh ReasoningRow 口径）', () => {
  it('非流式：取第一行（不再做尾部截断）', () => {
    expect(summaryFirstLine('第一行\n第二行')).toBe('第一行')
    expect(summaryFirstLine('只有一行')).toBe('只有一行')
    expect(reasoningSummary('第一行\n第二行', false)).toBe('第一行')
  })

  it('流式：取最近完成行的第一行，正在写的那行不进摘要', () => {
    expect(summaryCompletedLine('一段第一行\n一段第二行\n\n二段第一行\n还在写')).toBe('二段第一行')
    expect(summaryCompletedLine('一段第一行\n还在写')).toBe('一段第一行')
    // 完全没有换行（还在写第一行）⇒ 没有可用的完成行
    expect(summaryCompletedLine('还在写')).toBe('')
    expect(reasoningSummary('还在写', true)).toBe('')
  })

  it('去掉 markdown 的 ** 标记（dsh 同款）', () => {
    expect(reasoningSummary('**粗体**开头\n第二行', false)).toBe('粗体开头')
  })
})
