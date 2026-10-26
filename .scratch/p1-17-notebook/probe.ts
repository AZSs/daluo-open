/**
 * P1-17 取证探针（2026-10-23）：**今天想改一份 `.ipynb` 的一格代码，`edit` 这条路到底通不通？**
 *
 * 为什么要在「判做不做」之前先跑这个：`TODO.md` 的 P1-17 写着「非纯文本文件只能整文件覆盖」，
 * 而 roadmap 把它列进「部分实现」，缺口是「notebook 与 str-replace-editor」。
 * 判据不该取自这句话本身——先用**仓库里真的** `applyEdits` 试三种模型最可能写出来的 old_string 形态，
 * 再谈要不要新写一个 cell 级工具。
 *
 * 跑法（不需要装任何东西；不写仓库、只写临时目录）：
 *   node .scratch/p1-17-notebook/probe.ts
 *
 * 结论于 2026-10-23 实测（见 spec/edit-tool.md 的演进节）：
 *   A  自然 Python 多行            ✗ old_string not found（报错还说「文件可能已变」，其实一个字节没变）
 *   A2 单行自然代码                ✓ 干净命中（代码文本在 JSON 字符串里逐字存在）
 *   B  照抄盘上的 JSON 行（含 \n） ✓ 命中，产物可被 JSON.parse
 *   C  格尾插一行（B 形态）        ✓ 命中
 *   往返：Jupyter 写出的 notebook 用 `JSON.stringify(nb, null, 1) + '\n'` 逐字节还原。
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { applyEdits } from '../../packages/core/src/agent/tools/edit-core.ts'

const 目录 = mkdtempSync(join(tmpdir(), 'p1-17-'))

/** 一份 Jupyter 自己写出来的形状：1 空格缩进、key 顺序、source 是「一行一项」。 */
const 笔记本 = {
  cells: [
    { cell_type: 'markdown', id: 'a1', metadata: {}, source: ['# 分析\n', '这一格是说明文字。\n'] },
    {
      cell_type: 'code',
      execution_count: 1,
      id: 'b2',
      metadata: {},
      outputs: [{ data: { 'text/plain': ['6'] }, execution_count: 1, metadata: {}, output_type: 'execute_result' }],
      source: ['x = 1\n', 'y = 2\n', 'print(x + y)\n'],
    },
    { cell_type: 'code', execution_count: null, id: 'c3', metadata: {}, outputs: [], source: [] },
  ],
  metadata: {
    kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
    language_info: { name: 'python', version: '3.12.0' },
  },
  nbformat: 4,
  nbformat_minor: 5,
}

const 路径 = join(目录, 'sample.ipynb')
writeFileSync(路径, JSON.stringify(笔记本, null, 1) + '\n')
const 原文 = readFileSync(路径, 'utf8')

// ── ① 往返是否无损（决定「将来接 cell 级工具时要不要写 span 解析器」） ──
const 往返 = JSON.stringify(JSON.parse(原文) as unknown, null, 1) + '\n'
console.log(`① 往返逐字节一致: ${String(往返 === 原文)}（${String(原文.length)} 字符）`)

// ── ② 四种 old_string 形态 ──
function 试(名: string, old_string: string, new_string: string): void {
  const r = applyEdits(原文, [{ old_string, new_string }])
  if (!r.ok) {
    console.log(`${名}: ✗ ${r.message.split('\n')[0] ?? ''}`)
    return
  }
  writeFileSync(join(目录, `${名}.ipynb`), r.text)
  let 可解析 = 'n/a'
  try {
    const nb = JSON.parse(readFileSync(join(目录, `${名}.ipynb`), 'utf8')) as { cells: { source: string[] }[] }
    可解析 = JSON.stringify(nb.cells[1]?.source)
  } catch (e) {
    可解析 = `解析失败：${e instanceof Error ? e.message : String(e)}`
  }
  console.log(`${名}: ✓ count=${String(r.count)} 降级=${JSON.stringify(r.降级 ?? [])} 产物 source=${可解析}`)
}

试('A-自然多行', 'y = 2\nprint(x + y)', 'y = 2\nprint(x + y + 1)')
试('A2-单行自然', 'y = 2', 'y = 3')
试('B-照抄JSON', '    "y = 2\\n",\n    "print(x + y)\\n"', '    "y = 3\\n",\n    "print(x + y + 1)\\n"')
试('C-插一行', '"print(x + y)\\n"\n   ]', '"print(x + y)\\n",\n    "print(1 + 1)\\n"\n   ]')

// ── ③ A 形态失败时，模型**实际**看到的整句（判断「误导」是不是真的） ──
const rA = applyEdits(原文, [{ old_string: 'y = 2\nprint(x + y)', new_string: 'y = 2\nprint(x + y + 1)' }])
console.log(`③ A 的完整报错: ${rA.ok ? '(ok)' : rA.message}`)
console.log(`产物目录: ${目录}`)
