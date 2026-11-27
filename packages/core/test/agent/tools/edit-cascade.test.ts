import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { applyEdits, 找最像的段 } from '../../../src/agent/tools/edit-core.ts'
import { editTool } from '../../../src/agent/tools/edit.ts'
import { multieditTool } from '../../../src/agent/tools/multiedit.ts'
import { writeFileTool } from '../../../src/agent/tools/write-file.ts'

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

/**
 * **`edit` 对抗性测试挖出的 6 条**（`U-11`，2026-11-27）。两条 P0 都是**静默数据丢失**：
 * 判据 31 条全绿时它们照样存在，只有「拿真文件真跑」才现形。
 */
describe('[AC-21] 降级匹配 + old 尾换行：不许吞掉下一行（P0）', () => {
  const 填 = (body: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-p0-'))
    const f = join(dir, 'a.txt')
    writeFileSync(f, body, 'utf8')
    return f
  }

  it('★ 单行整行匹配（old 带尾换行）⇒ 后面的行不许消失', () => {
    const f = 填('foo  \nNEXT_LINE\ntail\n')
    const r = applyEdits(readFileSync(f, 'utf8'), [{ old_string: 'foo\n', new_string: 'X' }])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text, '★ 第一版会把 NEXT_LINE 吞掉').toContain('NEXT_LINE')
    expect(r.text.split('\n').length, '行数只该少 0（只改一行）').toBe(4)
  })

  it('★ `replace_all` + 尾换行：每处都不许吞下一行', () => {
    const r = applyEdits('foo  \nA\nmid\nfoo  \nB\nend\n', [{ old_string: 'foo\n', new_string: 'X', replace_all: true }])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text).toContain('A')
    expect(r.text).toContain('B')
  })

  it('★ 多行降级（行尾空白）也不吞行', () => {
    const r = applyEdits('head\nfoo\nBAR  \nbaz\ntail\n', [{ old_string: 'foo\nBAR\n', new_string: 'X\nY' }])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text.split('\n')).toEqual(['head', 'X', 'Y', 'baz', 'tail', ''])
  })
})

describe('[AC-22] `new_string` 按字面量插入（P0：`$` 替换模式）', () => {
  it('★ 美元符 $& / $$ / 单引号 / 反引号 都按字面量写进去（不许被展开）', () => {
    for (const 新 of ['$&0', '$$', "$'", '$`']) {
      const r = applyEdits('A = 1\n', [{ old_string: '1', new_string: 新 }])
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.text, `★ new_string=${新} 被当成替换模式展开了`).toBe(`A = ${新}\n`)
    }
  })

  it('★ 单点与 replace_all 的 `$` 语义必须一致（原来一条字面量、一条模式）', () => {
    const 单 = applyEdits('x\n', [{ old_string: 'x', new_string: '$$' }])
    const 全 = applyEdits('x\n', [{ old_string: 'x', new_string: '$$', replace_all: true }])
    if (单.ok && 全.ok) expect(全.text, '★ 两条路结果要一样').toBe(单.text)
  })
})

describe('[AC-23] 缩进归一不许丢缩进（P1：Python/Makefile）', () => {
  it('★ `old_string` 没写缩进也能对上，但**文件里原有的缩进要保留**', () => {
    const r = applyEdits('def f():\n    x = 1\n    y = 2\n', [{ old_string: 'x = 1\ny = 2', new_string: 'x = 10\ny = 20' }])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.text, '★ 缩进丢了就是改坏 Python').toBe('def f():\n    x = 10\n    y = 20\n')
  })

  it('对照组：`new_string` 自己带了缩进 ⇒ 不叠加（走**降级**那条路才谈得上叠加）', () => {
    // 注意 `old_string` 必须**不是**子串，否则走的是「精确」那条路（`x = 1` 是 `    x = 1` 的子串），
    // 与降级无关；这里用一个带制表符的形态逼它落进 `缩进归一`。
    const r = applyEdits('def f():\n    x = 1\n', [{ old_string: '\tx = 1', new_string: '    x = 99' }])
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.text, '★ 已经有缩进就别再补一层').toBe('def f():\n    x = 99\n')
  })
})

describe('[AC-24] 空 `old_string` 必须拒（P2）', () => {
  it('★ 空串 + replace_all 不许把文件变成 `a-b-c-`', () => {
    const r = applyEdits('abc\n', [{ old_string: '', new_string: '-', replace_all: true }])
    expect(r.ok, '★ 空串在精确替换里没有合法含义').toBe(false)
    if (!r.ok) expect(r.message).toContain('不能为空')
  })
})

/**
 * **二轮审查补的判据**（`U-11` 二轮）：这三条修复当时**完全没有测试**（改坏也不红），
 * 而它们恰好是「静默改坏用户文件」那一类——不可证就等于没修。
 */
describe('[AC-25] 字符集：认不出的编码必须**一个字节都不动**（P0）', () => {
  const 建 = (body: Buffer, name = 'a.txt'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-enc-'))
    const f = join(dir, name)
    writeFileSync(f, body)
    return f
  }

  it('★ 无声明 charset 的 GBK 文件 ⇒ fail loud，且**文件字节不变**', async () => {
    // 「中文」的 GBK 字节 D6 D0 CE C4 —— 不是合法 UTF-8
    const f = 建(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]))
    const 之前 = readFileSync(f)
    const r = await editTool.run({ path: f, old_string: 'plain', new_string: 'P' })
    expect(r.kind, '★ 认不出编码就不许写').toBe('error')
    expect(readFileSync(f).equals(之前), '★ 一个字节都不许动').toBe(true)
  })

  it('★ UTF-16LE + BOM ⇒ 写回仍是 UTF-16LE 且 BOM 还在', async () => {
    const f = 建(Buffer.from('\uFEFFhello world\n', 'utf16le'), 'u16.txt')
    const r = await editTool.run({ path: f, old_string: 'hello', new_string: 'HI' })
    expect(r.kind).toBe('success')
    const 后 = readFileSync(f)
    expect([后[0], 后[1]], '★ BOM 丢了文件就成二进制').toEqual([0xff, 0xfe])
    expect(后.toString('utf16le').replace(/^\uFEFF/u, '')).toBe('HI world\n')
  })

  it('★ UTF-8 + BOM ⇒ 写回后 BOM 还在（`TextDecoder` 会吃掉它）', async () => {
    const f = 建(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\n', 'utf8')]), 'bom.txt')
    const r = await editTool.run({ path: f, old_string: 'hello', new_string: 'HI' })
    expect(r.kind).toBe('success')
    expect([...readFileSync(f).subarray(0, 3)], '★ UTF-8 BOM 也要补回').toEqual([0xef, 0xbb, 0xbf])
  })
})

describe('[AC-26] 符号链接：改的是**真身**，链接仍是链接（P1）', () => {
  it('★ edit 一个软链 ⇒ link 还是 link，target 内容变了', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-link-'))
    const target = join(dir, 'target.txt')
    const link = join(dir, 'link.txt')
    writeFileSync(target, 'real\n', 'utf8')
    symlinkSync(target, link)
    const r = await editTool.run({ path: link, old_string: 'real', new_string: 'changed' })
    expect(r.kind).toBe('success')
    expect(lstatSync(link).isSymbolicLink(), '★ 第一版把链接换成了普通文件').toBe(true)
    expect(readFileSync(target, 'utf8'), '★ 真身要真的改了').toBe('changed\n')
  })
})

describe('[AC-27] multiedit 读-改-写整段在同一个锁里（P1）', () => {
  it('★ 单文件 multiedit 与 edit 并发 ⇒ 两次改动都要在（不许 lost update）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-lock-'))
    const f = join(dir, 'a.txt')
    writeFileSync(f, 'AAA\nBBB\nCCC\n', 'utf8')
    // 同时发起：一个 multiedit 改 A/B，一个 edit 改 C —— 若读在锁外，后写的会把前写的吞掉
    const [m] = await Promise.all([
      multieditTool.run({
        edits: [
          { path: f, old_string: 'AAA', new_string: 'aaa' },
          { path: f, old_string: 'BBB', new_string: 'bbb' },
        ],
      }),
      editTool.run({ path: f, old_string: 'CCC', new_string: 'ccc' }),
    ])
    expect(m.kind).toBe('success')
    const 终 = readFileSync(f, 'utf8')
    expect(终, '★ 两边的改动都要在').toContain('aaa')
    expect(终, '★ 两边的改动都要在').toContain('bbb')
    expect(终, '★ edit 那次不许被吞').toContain('ccc')
  })
})

/** **二轮审查余下的判据缺口**（`U-11`）：每条都对应一个「改坏也不红」的修复。 */
describe('[AC-28] 二轮补漏（U-11）', () => {
  const 建 = (body: Buffer | string, name = 'a.txt'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-r2-'))
    const f = join(dir, name)
    writeFileSync(f, body as never)
    return f
  }

  it('★ 认不出编码、但 old_string **能**在乱码里命中 ⇒ 仍必须拒（不许写坏）', async () => {
    // GBK「中文」+ ASCII 的 plain —— 按 utf-8 解出来是替换符 + plain，`plain` 能命中
    const f = 建(Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\nplain\n', 'utf8')]))
    const 之前 = readFileSync(f)
    const r = await editTool.run({ path: f, old_string: 'plain', new_string: 'P' })
    expect(r.kind, '★ 能命中也不许写（写回去就是破坏 GBK 部分）').toBe('error')
    expect(readFileSync(f).equals(之前), '★ 字节不许变').toBe(true)
  })

  it('★ 精确路：old 带尾换行、new 不带 ⇒ 行边界要保住（不许把下一行粘上来）', () => {
    const r = applyEdits('foo\nNEXT_LINE\ntail\n', [{ old_string: 'foo\n', new_string: 'X' }])
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.text, '★ 不许变成 XNEXT_LINE').toBe('X\nNEXT_LINE\ntail\n')
  })

  it('★ 缩进补回在「行尾空白」这一级也生效（不只缩进归一）', () => {
    // `old` 的**尾随空白与文件不同**（3 空格 vs 2）⇒ 精确子串失败，落进「行尾空白」级；new 没带缩进。
    // （若 old 是 `'    x = 1'` 不带尾随空白，它就是文件行的子串 ⇒ 走**精确**路，与降级无关。）
    const r = applyEdits('def f():\n    x = 1  \n', [{ old_string: '    x = 1   ', new_string: 'x = 2' }])
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.text, '★ 缩进丢了就是改坏 Python').toBe('def f():\n    x = 2\n')
  })

  it('★ multiedit 也按原编码写回（UTF-16LE + BOM）', async () => {
    const f = 建(Buffer.from('\uFEFFhello world\n', 'utf16le'), 'u16.txt')
    const r = await multieditTool.run({ edits: [{ path: f, old_string: 'hello', new_string: 'HI' }] })
    expect(r.kind).toBe('success')
    const 后 = readFileSync(f)
    expect([后[0], 后[1]], '★ multiedit 不许把 UTF-16 写成 UTF-8').toEqual([0xff, 0xfe])
    expect(后.toString('utf16le').replace(/^\uFEFF/u, '')).toBe('HI world\n')
  })
})

// **`U-29` 跨工具契约冲突**（四核心工具全量回归对抗抓到的 3 条）。
// 共同点：`read_file`（认编码）/ `write_file`（曾不认）/ `edit`（认）对同一份文件的**编码与行尾**
// 口径不一致 —— 模型照着「读到的」原样写回，磁盘就变了。
describe('[AC-48] 编码与行尾：三方口径必须一致（U-29）', () => {
  const 建 = (字节: Buffer, name = 'a.txt'): string => {
    const dir = mkdtempSync(join(tmpdir(), 'daluo-u29-'))
    const f = join(dir, name)
    writeFileSync(f, 字节)
    return f
  }

  it('★ GBK 文件：`write_file` 必须**拒绝**且一字节不动（原来静默写成 UTF-8）', async () => {
    const 原 = Buffer.concat([Buffer.from('<meta charset="gbk">', 'utf8'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n')])
    const f = 建(原)
    const r = await writeFileTool.run({ path: f, content: '新内容\n' })
    expect(r.kind, '★ 第一版直接按 UTF-8 写，造出 meta 与字节自相矛盾的文件').toBe('error')
    expect(readFileSync(f).equals(原), '★ 一个字节都不许动').toBe(true)
  })

  it('★ UTF-16LE + BOM：按原编码写回，BOM 还在', async () => {
    const f = 建(Buffer.from('\uFEFFhi 中文\n', 'utf16le'), 'u16.txt')
    const r = await writeFileTool.run({ path: f, content: 'HI 中文\n' })
    expect(r.kind).toBe('success')
    const 后 = readFileSync(f)
    expect([后[0], 后[1]], '★ BOM 丢了文件就成二进制').toEqual([0xff, 0xfe])
    expect(后.toString('utf16le').replace(/^\uFEFF/u, '')).toBe('HI 中文\n')
  })

  it('★ UTF-8 + BOM：BOM 保留；新建文件：UTF-8 无 BOM', async () => {
    const f = 建(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hi\n', 'utf8')]), 'bom.txt')
    expect((await writeFileTool.run({ path: f, content: 'HI\n' })).kind).toBe('success')
    expect([...readFileSync(f).subarray(0, 3)], '★ UTF-8 BOM 也要补回').toEqual([0xef, 0xbb, 0xbf])
    const 新 = 建(Buffer.from(''), 'new.txt')
    await writeFileTool.run({ path: 新, content: '全新\n' })
    expect(readFileSync(新)[0], '新建不该凭空多一个 BOM').not.toBe(0xef)
  })

  it('★ 含 NUL 的 content ⇒ 拒绝（写进去 read_file 读不回来，往返不可逆）', async () => {
    const f = 建(Buffer.from(''))
    const r = await writeFileTool.run({ path: f, content: 'a\u0000b' })
    expect(r.kind).toBe('error')
    if (r.kind === 'error') expect(r.message).toContain('NUL')
  })

  it('★ CRLF 文件上 `edit` 不许产出**混合行尾**（两种触发形态都钉）', () => {
    // 形态 B：old 带 CRLF、new 不带 ⇒ 该行原本会丢 \r
    const r1 = applyEdits('a\r\nalpha\r\nz\r\n', [{ old_string: 'alpha\r\n', new_string: 'BETA' }])
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      expect(r1.text, '★ 第一版给 "a\\r\\nBETA\\nz\\r\\n"（混合行尾）').toBe('a\r\nBETA\r\nz\r\n')
      expect(/[^\r]\n/u.test(r1.text), '★ 不许出现裸 LF').toBe(false)
    }
    // 形态 A：分段读给的正文是 LF 归一化的 ⇒ 模型照抄它做 old，落行级降级
    const r2 = applyEdits('a\r\nalpha\r\nbeta\r\nz\r\n', [{ old_string: 'alpha\nbeta\n', new_string: 'ALPHA\nBETA\n' }])
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      expect(r2.text).toBe('a\r\nALPHA\r\nBETA\r\nz\r\n')
      expect(/[^\r]\n/u.test(r2.text), '★ 降级路也要用文件的行尾').toBe(false)
    }
    // 形态 C：`new_string` **内含多行 LF** ⇒ 精确路也必须全部转成文件的行尾
    // （形态 B 靠「补尾换行」就过了，这条才真正需要 `转EOL`）
    const r4 = applyEdits('a\r\nalpha\r\nz\r\n', [{ old_string: 'alpha\r\n', new_string: 'A\nB\n' }])
    expect(r4.ok).toBe(true)
    if (r4.ok) {
      expect(r4.text, '★ 内层 LF 不转 ⇒ 混合行尾').toBe('a\r\nA\r\nB\r\nz\r\n')
      expect(/[^\r]\n/u.test(r4.text), '★ 不许出现裸 LF').toBe(false)
    }
    // 对照组：LF 文件不受影响
    const r3 = applyEdits('a\nalpha\nz\n', [{ old_string: 'alpha\n', new_string: 'BETA' }])
    expect(r3.ok && r3.text).toBe('a\nBETA\nz\n')
  })
})
