/**
 * 采纳教训的**块算法**（刀77，`spec/tui.md` 第 77 条）：`写入教训()` 是纯函数，这里把它的每条分支
 * 钉死——尤其那条最要紧的不变量：**块外一个字节都不动**。
 *
 * 为什么这条要单独测：写的是 `CLAUDE.md` 这类**每轮整份注入模型视野**的文件。写坏了不是「少一条教训」，
 * 是让 daluo 之后每一轮都按一份残破的规范干活。所以判据不只测「有没有多出那条」，还要测
 * 「把 start…end 那段删掉，剩下的与写之前**逐字节相同**」。
 */
import { describe, expect, it } from 'vitest'
import { 块首, 块尾, 小节标题, 单条上限, 写入教训, 教训条 } from '../src/tui/lessons-doc.ts'
import type { LessonCandidate } from '@daluo/core/internal'

function 候选(覆盖: Partial<LessonCandidate> = {}): LessonCandidate {
  return {
    cue: '要 edit 一个没读过的文件',
    lesson: '先 `read_file` 它再 edit——工具拒绝对没读过的文件动手',
    count: 12,
    sessions: 2,
    kind: 'order',
    signature: 'edit 需先 read_file：<路径>',
    evidence: [
      { file: 's-1.jsonl', seq: 170, tool: 'edit', error: 'edit 需先 read_file：/p/a.ts' },
      { file: 's-1.jsonl', seq: 360, tool: 'edit', error: 'edit 需先 read_file：/p/b.ts' },
    ],
    ...覆盖,
  }
}

/** 把 start…end 那段（含两头标记）整段删掉——「回滚」的字面动作。 */
function 删掉块(文本: string): string {
  const 首 = 文本.indexOf(块首)
  const 尾 = 文本.indexOf(块尾)
  if (首 === -1 || 尾 === -1) return 文本
  // 块自带的收尾换行也算块的一部分（`写入教训` 写进去的就是 `块尾 + '\n'`）
  const 切 = 尾 + 块尾.length + (文本[尾 + 块尾.length] === '\n' ? 1 : 0)
  return 文本.slice(0, 首) + 文本.slice(切)
}

describe('教训条：一条 bullet 要带齐 cue / lesson / 次数 / 证据', () => {
  it('★ 三段都上：`- **cue**：lesson。\\`/lessons\\` 里 N 次 / M 会话，证据 …`', () => {
    expect(教训条(候选())).toBe(
      '- **要 edit 一个没读过的文件**：先 `read_file` 它再 edit——工具拒绝对没读过的文件动手。'
      + '`/lessons` 里 12 次 / 2 会话，证据 `.daluo/sessions/s-1.jsonl#170 s-1.jsonl#360`。',
    )
  })

  it('证据按「文件名#seq」逐条列（与面板同一形状——两处说法一致才不让人怀疑）', () => {
    const 条 = 教训条(候选({ evidence: [{ file: 'x.jsonl', seq: 3, error: 'x' }], count: 2, sessions: 2 }))
    expect(条).toContain('证据 `.daluo/sessions/x.jsonl#3`')
  })
})

describe('新建块：文件里还没有块', () => {
  it('★ 空文件 ⇒ 只有块（标题在标记**之间**，删掉标记即完全回滚）', () => {
    const r = 写入教训('', 候选())
    expect(r).toMatchObject({ ok: true, 动作: '新建' })
    if (!r.ok) return
    expect(r.content.startsWith(块首)).toBe(true)
    expect(r.content).toContain(小节标题)
    expect(r.content.trimEnd().endsWith(块尾)).toBe(true)
    // 标题必须在两个标记之间：整段删掉才干净（留在外面 = 回滚后还留一个空标题）
    expect(r.content.indexOf(小节标题)).toBeGreaterThan(r.content.indexOf(块首))
    expect(r.content.indexOf(小节标题)).toBeLessThan(r.content.indexOf(块尾))
  })

  it('★ 已有别的规范 ⇒ 挂在末尾，且**块外一个字节都不动**（删掉那段就是原文）', () => {
    const 原文 = '# CLAUDE.md\n\n## 三原则\n\n1. 会话真相 = 事件日志\n'
    const r = 写入教训(原文, 候选())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.content.startsWith(原文), '★ 原文被改写了').toBe(true)
    expect(删掉块(r.content)).toBe(原文) // 字面回滚：不含任何我们自己造的空行
  })

  it('原文末尾没有换行 ⇒ 只补一个 `\\n`（标记必须能贴到行首），不多加空行', () => {
    const r = 写入教训('没有换行结尾', 候选())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.content.startsWith(`没有换行结尾\n${块首}`)).toBe(true)
    // 补的那个换行是唯一例外：没有它 `块首` 就贴不到行首，那一段也就没法整段选中删掉
    expect(删掉块(r.content)).toBe('没有换行结尾\n')
  })

  it('回执要能定位：给的是 bullet 那一行的行号（不是 0、也不是块的行号）', () => {
    const r = 写入教训('# A\n\n# B\n', 候选())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const 行们 = r.content.split('\n')
    expect(行们[r.行 - 1]).toBe(教训条(候选()))
  })
})

describe('追加：块已经在（第二次采纳）', () => {
  const 原文 = `# CLAUDE.md\n\n${块首}\n${小节标题}\n\n${教训条(候选())}\n${块尾}\n`

  it('★ 另一条插在块尾标记**之前**（不是文件末尾——否则块会越来越长、标记跑到中间）', () => {
    const 另一 = 候选({ cue: '接活后想直接改文件', lesson: '先 create 目标', signature: 'no goal', count: 4, sessions: 4 })
    const r = 写入教训(原文, 另一)
    expect(r).toMatchObject({ ok: true, 动作: '追加' })
    if (!r.ok) return
    expect(r.content.indexOf(教训条(另一))).toBeLessThan(r.content.indexOf(块尾))
    expect(r.content.trimEnd().endsWith(块尾)).toBe(true)
    expect(删掉块(r.content)).toBe('# CLAUDE.md\n\n') // 块外的部分没变
  })

  it('★ 同一条（按 cue 认）不重复写：内容原样返回、动作 `已在`、给原来那行的行号', () => {
    const r = 写入教训(原文, 候选())
    expect(r).toMatchObject({ ok: true, 动作: '已在' })
    if (!r.ok) return
    expect(r.content, '★ 重复采纳把文件写第二遍').toBe(原文)
    expect(r.content.split('\n')[r.行 - 1]).toContain('**要 edit 一个没读过的文件**')
  })

  it('计数变了（4 次 → 5 次）仍算「已在」——身份是 cue，不是那条文案', () => {
    const r = 写入教训(原文, 候选({ count: 99, sessions: 9 }))
    expect(r).toMatchObject({ 动作: '已在' })
  })
})

describe('坏块：只报错、不动文件（不猜位置）', () => {
  it('有头无尾 ⇒ 报错并指名缺哪个标记', () => {
    const r = 写入教训(`# A\n${块首}\n- 老的\n`, 候选())
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('有开始标记、没有结束标记')
    expect(r.error).toContain(块尾)
  })

  it('有尾无头 ⇒ 报错', () => {
    const r = 写入教训(`# A\n- 老的\n${块尾}\n`, 候选())
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('有结束标记、没有开始标记')
  })

  it('结束标记在开始标记之前 ⇒ 报错（顺序反了同样是坏块）', () => {
    const r = 写入教训(`${块尾}\n中间\n${块首}\n`, 候选())
    expect(r.ok).toBe(false)
  })
})

describe('单条上限：超了就报错，不替人截断', () => {
  it(`★ ${单条上限} 字以内照收；超了报「多少字 / 上限多少」，一个字节都不返回`, () => {
    const 短 = 写入教训('', 候选())
    expect(短.ok).toBe(true)

    const 长 = 写入教训('', 候选({ lesson: '长'.repeat(单条上限) }))
    expect(长.ok).toBe(false)
    if (长.ok) return
    expect(长.error).toContain(`超过单条上限 ${单条上限} 字`)
    // 报错里要带实际字数（否则人不知道要砍多少）
    expect(长.error).toMatch(/\d+ 字，超过/)
  })
})
