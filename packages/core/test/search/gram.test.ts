import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'

import { grams, gramMatchExpr } from '../../src/search/gram.ts'

/**
 * n-gram 分词（spec/derived-index.md C7 的解法）：把文本切成相邻二元组，使 FTS5 短语查询
 * 等价于子串匹配——绕开 `unicode61` 把连续中文视作单 token 的限制（dsh 已知缺陷），
 * 同时保住 latin 子串语义（`test` 命中 `vitest`，dsh 的 unicode61 做不到）。
 */

describe('grams 切分', () => {
  it('latin run → 相邻二元组；单字符 run 保留自身', () => {
    expect(grams('vitest')).toEqual(['vi', 'it', 'te', 'es', 'st'])
    expect(grams('a')).toEqual(['a'])
    expect(grams('ab')).toEqual(['ab'])
  })

  it('CJK run → 相邻二元组', () => {
    expect(grams('会话搜索')).toEqual(['会话', '话搜', '搜索'])
    expect(grams('搜索')).toEqual(['搜索'])
  })

  it('混合文本按 run 分别切分，大小写不敏感', () => {
    expect(grams('Vitest 测试')).toEqual(['vi', 'it', 'te', 'es', 'st', '测试'])
  })

  it('标点/空白分隔，不产生跨 run 的二元组', () => {
    expect(grams('a-b')).toEqual(['a', 'b'])
    expect(grams('登录 测试')).toEqual(['登录', '测试'])
  })

  it('无可检索内容 → 空数组', () => {
    expect(grams('')).toEqual([])
    expect(grams('   ')).toEqual([])
    expect(grams('!@#$%')).toEqual([])
  })
})

describe('gramMatchExpr 短语查询', () => {
  it('相邻二元组按序拼成单个 FTS5 短语', () => {
    expect(gramMatchExpr('vitest')).toBe('"vi it te es st"')
    expect(gramMatchExpr('搜索')).toBe('"搜索"')
  })

  it('无可检索 gram → undefined（调用方据此跳过 FTS 查询）', () => {
    expect(gramMatchExpr('')).toBeUndefined()
    expect(gramMatchExpr('!!!')).toBeUndefined()
  })

  it('FTS5 运算符落在引号内成为数据 —— OR 不被解释为语法', () => {
    const d = new DatabaseSync(':memory:')
    try {
      d.exec("CREATE VIRTUAL TABLE docs USING fts5(grams, tokenize='unicode61')")
      const ins = d.prepare('INSERT INTO docs(grams) VALUES (?)')
      ins.run(grams('alpha or beta').join(' ')) // 含字面 "or"
      ins.run(grams('alpha beta').join(' ')) // 不含

      const expr = gramMatchExpr('alpha or beta')!
      // alpha → al lp ph ha；or → or（单 run 无相邻对，原样）；beta → be et ta
      expect(expr).toBe('"al lp ph ha or be et ta"')
      const rows = d.prepare('SELECT rowid FROM docs WHERE docs MATCH ?').all(expr) as { rowid: number }[]
      expect(rows.map((r) => r.rowid)).toEqual([1]) // 只命中字面含 or 的那篇
    } finally {
      d.close()
    }
  })
})

describe('短语查询 == 子串匹配（C7 锁定，防回归）', () => {
  const docs = ['vitest 测试框架', 'abcdef 字符串', '会话搜索功能', '登录测试怎么写', '部署方案讨论']
  let db: DatabaseSync | undefined

  afterEach(() => {
    db?.close()
    db = undefined
  })

  /** 建内存索引：每篇文档的 grams 拼成空格分隔的 token 串。 */
  function build(): DatabaseSync {
    const d = new DatabaseSync(':memory:')
    d.exec("CREATE VIRTUAL TABLE docs USING fts5(grams, tokenize='unicode61')")
    const ins = d.prepare('INSERT INTO docs(grams) VALUES (?)')
    for (const doc of docs) ins.run(grams(doc).join(' '))
    return d
  }

  /** FTS5 召回（rowid → 文档原文）。 */
  function indexed(d: DatabaseSync, query: string): string[] {
    const expr = gramMatchExpr(query)
    if (expr === undefined) return []
    const rows = d.prepare('SELECT rowid FROM docs WHERE docs MATCH ?').all(expr) as { rowid: number }[]
    return rows.map((r) => docs[r.rowid - 1]!).sort()
  }

  /** 朴素子串匹配（现有内存扫描的召回语义）。 */
  function substring(query: string): string[] {
    const q = query.toLowerCase()
    return docs.filter((d) => d.toLowerCase().includes(q)).sort()
  }

  // 覆盖：latin 整词 / latin 子串（dsh unicode61 做不到）/ CJK 子串 / CJK 跨词 / 无命中
  it.each(['test', 'vitest', 'cde', '搜索', '索功', '会话搜索', '会话搜索功能', '登录', '部署', '不存在词'])(
    '查询「%s」两条路径召回一致',
    (query) => {
      const d = build()
      db = d
      expect(indexed(d, query)).toEqual(substring(query))
    },
  )
})
