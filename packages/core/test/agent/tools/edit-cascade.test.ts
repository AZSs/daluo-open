import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { applyEdits, 找最像的段 } from '../../../src/agent/tools/edit-core.ts'
import { editTool } from '../../../src/agent/tools/edit.ts'

/**
 * 编辑的多级降级寻址 + 相似度指路（`G2-07`/`G2-08`，spec/edit-tool.md 演进）。
 *
 * 缺口：编辑引擎只认**逐字精确**匹配 —— 文件里有行尾空白、缩进对不齐、或用了弯引号，模型的 edit
 * 就一路「not found」，而它**看不出差在哪**（那是它最常卡住的一步）。本片加两级能力：
 * ①**降级寻址**（精确 → 行尾空白 → 两侧空白 → 标点归一）：只放宽「**对不齐**」，不放宽「**改哪儿**」
 * ——每一级都必须在文件里唯一命中才用，用过的级别**如实报**给模型；②**指路**：全都对不上时，
 * 点名「最像的是第 N-M 行（相似度 x）」，把第一处差异摆出来。
 *
 * **不做**的（`G2-08` 的另一半，如实记）：上游在 0.65 阈值处**直接应用**模糊匹配；本仓取同一个阈值
 * 但**只用来指路** —— 差一个字符的两段代码可能是两个完全不同的分支，静默改错位置是编辑工具最坏的
 * 失效模式。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-editcasc-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

const 一 = (content: string, old_string: string, new_string: string, replace_all = false) =>
  applyEdits(content, [{ old_string, new_string, replace_all }])

describe('降级寻址（G2-07）：只放宽对不齐，不放宽改哪儿', () => {
  it('★ 精确命中时**不许**降级（负控：能用最严的那一级就用它）', () => {
    const r = 一('const a = 1\n', 'const a = 1', 'const a = 2')
    expect(r).toEqual({ ok: true, text: 'const a = 2\n', count: 1 })
    expect('降级' in r).toBe(false)
  })

  it('★ 行尾空白：文件里有 `;   `、old_string 里没有 ⇒ 降级命中且**如实报级别**', () => {
    const r = 一('const a = 1;   \nconst b = 2;\n', 'const a = 1;\nconst b = 2;', 'const a = 9;\nconst b = 9;')
    expect(r.ok && r.text).toBe('const a = 9;\nconst b = 9;\n')
    expect(r.ok && r.降级).toEqual(['行尾空白'])
  })

  it('★ 两侧空白：**整段首行**多带了缩进（其余行一致）⇒ 命中', () => {
    const r = 一('  const x = 1;\n  const y = 2;\n', '    const x = 1;\n  const y = 2;\n', '  const x = 3;\n  const y = 3;\n')
    expect(r.ok && r.text).toBe('  const x = 3;\n  const y = 3;\n')
    expect(r.ok && r.降级).toEqual(['两侧空白'])
  })

  it('★ 缩进归一（**本仓比上游多的一级**）：每一行缩进都对不齐 ⇒ 命中', () => {
    const r = 一('  const x = 1;\n  const y = 2;\n', '    const x = 1;\n    const y = 2;\n', '  const x = 3;\n  const y = 3;\n')
    expect(r.ok && r.text).toBe('  const x = 3;\n  const y = 3;\n')
    expect(r.ok && r.降级).toEqual(['缩进归一'])
  })

  it('★ 标点归一：文件用弯引号、old_string 用直引号 ⇒ 命中（替换进文件的是 new_string 原文）', () => {
    const r = 一('const s = \u201Chello\u201D;\n', 'const s = "hello";', 'const s = "world";')
    expect(r.ok && r.text).toBe('const s = "world";\n')
    expect(r.ok && r.降级, '标点差异要走到最松的那一级').toEqual(['标点归一'])
  })

  it('★ 只动命中的那几行：文件其余部分**逐字节不变**', () => {
    const 前 = 'line1\nline2\n'
    const 后 = 'tail1\n\ntail2\n'
    // 用**多行** old_string（单行的「行尾空白差异」会被精确的子串匹配先接住 —— 那时只换掉子串，
    // 行尾那点空白留着，是更小的改动，也更好）
    const r = 一(`${前}const a = 1;   \nconst b = 2;\n${后}`, 'const a = 1;\nconst b = 2;', 'const a = 2;\nconst b = 2;')
    expect(r.ok && r.text).toBe(`${前}const a = 2;\nconst b = 2;\n${后}`)
    expect(r.ok && r.降级).toEqual(['行尾空白'])
  })

  it('★ 单行的「行尾空白差异」由**精确子串**先接住（更小的改动：只换那一段，行尾空白留着）', () => {
    const r = 一('const a = 1;   \n', 'const a = 1;', 'const a = 2;')
    expect(r.ok && r.text).toBe('const a = 2;   \n')
    expect(r.ok && '降级' in r).toBe(false)
  })

  it('★ 同一级上多命中 ⇒ **拒**（ambiguity 不因降级而放宽），且点名是哪一级', () => {
    const r = 一('  a();\n  a();\n', '    a();\n', 'b();')
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.message).toContain('ambiguous')
    expect(r.ok === false && r.message, '要说清是在**哪一级**上撞的').toMatch(/行尾空白|两侧空白|缩进归一/)
  })

  it('★ 歧义时**点名位置**（哪几行），模型下一步才有落点（`G2-13` 的顺手改进）', () => {
    const r = 一('a();\nb();\na();\nc();\na();\n', 'a();', 'b();')
    expect(r.ok).toBe(false)
    const msg = r.ok === false ? r.message : ''
    expect(msg).toContain('出现 3 次')
    expect(msg, '要列出那几行').toContain('第 1 行、第 3 行、第 5 行')
    // 降级那一路上的歧义也点位置
    const r2 = 一('  a();\n  a();\n', '    a();\n', 'b();')
    expect(r2.ok === false && r2.message).toContain('第 1 行、第 2 行')
  })

  it('★ 命中太多时不把消息灌爆（列前 10 处 + 说清总数）', () => {
    const r = 一(Array.from({ length: 14 }, () => 'x();').join('\n') + '\n', 'x();', 'y();')
    expect(r.ok).toBe(false)
    const msg = r.ok === false ? r.message : ''
    expect(msg).toContain('出现 14 次')
    expect(msg).toContain('等 14 处')
  })

  it('★ `replace_all` 在降级那一路也认：同级的全部命中一起换', () => {
    const r = 一('p();   \nq();\nr();\np();   \nq();\n', 'p();\nq();', 'P();\nQ();', true)
    expect(r.ok && r.text).toBe('P();\nQ();\nr();\nP();\nQ();\n')
    expect(r.ok && r.count).toBe(2)
    expect(r.ok && r.降级).toEqual(['行尾空白'])
  })
})

describe('相似度指路（G2-08）：只指路，不替模型改', () => {
  it('★ 找不到时点名「最像的是第 N-M 行」+ 相似度 + 第一处差异', () => {
    const content = 'line1\nfunction target(a) {\n  return a + 1;\n}\nline5\n'
    const r = 一(content, 'function target(a) {\n  return a + 2;\n}', '...')
    expect(r.ok).toBe(false)
    const msg = r.ok === false ? r.message : ''
    expect(msg).toContain('最像的是第 2-4 行')
    expect(msg).toMatch(/相似度 [0-9.]+/)
    expect(msg, '要说清差在**第几行**（不是永远只说首行）').toContain('差在第 3 行')
    expect(msg).toContain('期望')
    expect(msg).toContain('实际')
    expect(msg).toContain('a + 2')
    expect(msg, '**明说**为什么不替它改').toContain('相似度再高也不替你改')
  })

  it('★ **多数行都只差一个字符**时也要指路（这一条钉「相似度得逐字符算」）', () => {
    // 4 行里 2 行逐字不同 ⇒ 「行级命中比例」只有 0.5（低于阈值，指不出来），
    // 而逐字符相似度接近 0.9 ⇒ 该指出来。差一个字符是最常见的现场，不能漏。
    const content = 'function f(a) {\n  return a + 1;\n  log(b);\n}\n'
    const r = 一(content, 'function f(a) {\n  return a + 2;\n  log(a);\n}', '...')
    expect(r.ok).toBe(false)
    const msg = r.ok === false ? r.message : ''
    expect(msg).toContain('最像的是第 1-4 行')
    expect(msg, '差在第二行（`a + 1` vs `a + 2`）').toContain('差在第 2 行')
  })

  it('★ 差得太远（相似度低于阈值）⇒ 不指路（不乱点名一个「像」的地方）', () => {
    const content = Array.from({ length: 10 }, (_, i) => `line${i}`).join('\n')
    const r = 一(content, 'const x = 1;\nconst y = 2;', '...')
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.message).not.toContain('最像的是')
  })

  it('★ 纯函数自证：一模一样的窗口相似度 1；毫不相干的窗口在阈值下返回 undefined', () => {
    expect(找最像的段('a\nb\n', 'a\nb\n')).toEqual({ 起始行: 1, 结束行: 2, 相似度: 1 })
    expect(找最像的段('a\nb\n', 'x\ny\n'), '低于阈值就不点名（阈值是 0.65）').toBeUndefined()
    // 只差一个字符：相似度接近 1（逐字符算才有的形状；「行级命中比例」这种算法给不出）
    expect(找最像的段('  return a + 1;\n', '  return a + 2;\n')?.相似度).toBeGreaterThan(0.9)
  })
})

describe('未命中的**假故障**（2026-10-23）：JSON 文件里「换行被转义」不是「文件变了」', () => {
  /** Jupyter 自己写出来的形状：1 空格缩进、`source` 是「一行一项」。 */
  const 笔记本 = JSON.stringify(
    { cells: [{ cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: ['x = 1\n', 'print(x + y)\n'] }], nbformat: 4 },
    null,
    1,
  ) + '\n'

  it('★ `.ipynb` 形态：按屏上写的多行 old_string ⇒ 不许说「文件可能已变」，要说清转义与两条改法', () => {
    const r = 一(笔记本, 'x = 1\nprint(x + y)', 'x = 1\nprint(x + y + 1)')
    expect(r.ok).toBe(false)
    const 话 = r.ok ? '' : r.message
    // 病根：旧文案断言「文件可能已变」，而一个字节都没变 —— 模型会去重读、再用同一个形状重试
    expect(话, '不许把形状问题说成并发/竞态').not.toContain('文件可能已变')
    expect(话).toContain('JSON')
    expect(话, '点名「换行被转义成 \\n」').toContain('\\n')
    expect(话, '给出能走通的那条路：单行片段逐字存在').toContain('单行')
  })

  it('阴性：普通文本文件同样的多行未命中 ⇒ 仍是原来那句（没被泛化掉）', () => {
    const r = 一('a\nb\nc\n', 'a\nx\nc', '...')
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.message).toContain('文件可能已变')
    expect(r.ok === false && r.message).not.toContain('这个文件是 JSON')
  })

  it('阴性：JSON 文件但 old_string 是单行 ⇒ 不给这段（单行本来就逐字存在，不是形状问题）', () => {
    const r = 一(笔记本, 'print(x - y)', 'print(x + y)')
    expect(r.ok).toBe(false)
    expect(r.ok === false && r.message).not.toContain('这个文件是 JSON')
  })

  it('★ 真文件往返：照抄盘上 JSON 形态 ⇒ 改成功，产物仍是合法 JSON（`.ipynb` 今天就能改）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ipynb')
    writeFileSync(文件, 笔记本, 'utf8')
    const 果 = await editTool.run({
      path: 文件,
      old_string: '    "print(x + y)\\n"\n   ]',
      new_string: '    "print(x + y)\\n",\n    "print(1 + 1)\\n"\n   ]',
    })
    expect(果.kind).toBe('success')
    const nb = JSON.parse(readFileSync(文件, 'utf8')) as { cells: { source: string[] }[] }
    expect(nb.cells[0]?.source).toEqual(['x = 1\n', 'print(x + y)\n', 'print(1 + 1)\n'])
  }, 30_000)
})

describe('经由 edit 工具：降级要说给模型听', () => {
  it('★ 模型的 old_string 与文件差在行尾空白 ⇒ 改成功，且正文里**明说用了降级匹配**', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'const a = 1;   \nconst b = 2;\n', 'utf8')
    const 果 = await editTool.run({ path: 文件, old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 9;\nconst b = 9;' })
    expect(果.kind).toBe('success')
    const 正文 = String((果 as { output?: unknown }).output)
    expect(正文).toContain('已替换')
    expect(正文, '模型要知道「它不是逐字对上的」').toContain('降级匹配')
    expect(正文).toContain('行尾空白')
    expect(readFileSync(文件, 'utf8')).toBe('const a = 9;\nconst b = 9;\n')
  }, 30_000)
})
