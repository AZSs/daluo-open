import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { DerivedIndex, DerivedIndexBoundaryError, APPLICATION_ID } from '../../src/search/derived-index.ts'
import type { DocRow, SourceEntry } from '../../src/search/derived-index.ts'

/**
 * 通用派生索引（spec/derived-index.md C1–C6）：可丢弃、可重建、只落后不超前、独立边界。
 * 用真实临时文件不 mock fs（同 event-log 测试体例）。
 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-idx-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

/** 造一条文档行。 */
function row(source: string, key: string, text: string, role = 'user', ts = '2026-09-10T01:00:00.000Z'): DocRow {
  return { source, docKey: key, role, ts, sessionId: 's1', text }
}

/** 造一个源文件条目。 */
function src(path: string, fingerprint: string, docs: DocRow[]): SourceEntry {
  return { path, fingerprint, docs }
}

describe('DerivedIndex 基础（建库/写/查/关）', () => {
  it('sync 后 query 命中；UNINDEXED 列能读回原始元数据', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '怎么测试登录功能')])])

    const hits = idx.query(['测试'])
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({ source: 'a.jsonl', docKey: '2', role: 'user', text: '怎么测试登录功能' })
    idx.close()
  })

  it('latin 子串召回（unicode61 本身做不到，n-gram 短语补上）', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '用 vitest 测试')])])

    expect(idx.query(['test'])).toHaveLength(1) // vitest 内含 test
    expect(idx.query(['nope'])).toHaveLength(0)
    idx.close()
  })

  it('无可检索 gram → 空结果（不抛 FTS 语法错）', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容')])])
    expect(idx.query(['!!!'])).toEqual([])
    idx.close()
  })

  it('CJK 单字可召回（索引侧收单字；单字只以二元组一部分出现时否则漏召回）', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '新内容丙'), row('a.jsonl', '3', '旧内容甲')])])

    expect(idx.query(['丙'])).toHaveLength(1) // run 尾字：仅作为 bigram 尾部出现
    expect(idx.query(['甲'])).toHaveLength(1)
    expect(idx.query(['内'])).toHaveLength(2) // 中间字
    expect(idx.query(['无此字'])).toHaveLength(0)
    idx.close()
  })

  it('多 term OR 召回：任一 term 命中即候选（不禁为整串短语）', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([
      src('a.jsonl', 'f1', [row('a.jsonl', '2', '只有登录相关'), row('a.jsonl', '3', '只有测试相关'), row('a.jsonl', '4', '部署方案')]),
    ])

    // 查询「测试 登录」整串短语会命中 0 条；OR 口径应召回两条
    const hits = idx.query(['测试', '登录'])
    expect(hits).toHaveLength(2)
    expect(hits.map((h) => h.docKey).sort()).toEqual(['2', '3'])
    idx.close()
  })

  it('close 幂等；未 close 前重复 sync 不重复插入', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    const entries = [src('a.jsonl', 'f1', [row('a.jsonl', '2', '目标词')])]
    await idx.sync(entries)
    await idx.sync(entries) // 指纹未变 → 跳过
    expect(idx.query(['目标词'])).toHaveLength(1)
    idx.close()
    idx.close() // 幂等
  })
})

describe('DerivedIndex 重建语义（C1 可丢弃 / C2 全量替换）', () => {
  it('指纹变 → 该源整体替换，无残留旧行', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '旧内容甲'), row('a.jsonl', '3', '旧内容乙')])])
    await idx.sync([src('a.jsonl', 'f2', [row('a.jsonl', '2', '新内容丙')])])

    expect(idx.query(['甲'])).toHaveLength(0) // 旧行已清
    expect(idx.query(['乙'])).toHaveLength(0)
    expect(idx.query(['丙'])).toHaveLength(1)
    idx.close()
  })

  it('源消失 → 其 docs 清除（不留幽灵命中）', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '来自甲文件')])])
    await idx.sync([]) // a.jsonl 已删除

    expect(idx.query(['甲文件'])).toHaveLength(0)
    idx.close()
  })

  it('删掉库文件后重建 → 结果不变（C1 可丢弃）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'i.sqlite')
    const entries = [src('a.jsonl', 'f1', [row('a.jsonl', '2', '可重建内容')])]

    const first = new DerivedIndex(file)
    await first.sync(entries)
    const before = first.query(['可重建'])
    first.close()
    await rm(file, { force: true })

    const second = new DerivedIndex(file)
    await second.sync(entries)
    expect(second.query(['可重建'])).toEqual(before)
    second.close()
  })
})

describe('DerivedIndex 独立边界（C4）', () => {
  it('版本不符 → DROP 重建（旧 schema 不残留）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'i.sqlite')
    const idx = new DerivedIndex(file)
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容甲')])])
    idx.close()

    // 模拟旧版本库：改 user_version
    const db = new DatabaseSync(file)
    db.exec('PRAGMA user_version = 999')
    db.close()

    const again = new DerivedIndex(file)
    await again.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容乙')])])
    expect(again.query(['甲'])).toHaveLength(0) // 旧数据已随 schema 重建丢弃
    expect(again.query(['乙'])).toHaveLength(1)
    again.close()
  })

  it('异 application_id 的库 → 拒绝且不改动', async () => {
    const dir = await tempDir()
    const file = join(dir, 'foreign.sqlite')
    const db = new DatabaseSync(file)
    db.exec('PRAGMA application_id = 0x12345678')
    db.exec('CREATE TABLE someone_elses(a TEXT)')
    db.exec("INSERT INTO someone_elses VALUES ('别动我')")
    db.close()

    const idx = new DerivedIndex(file)
    await expect(idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '我的内容')])])).rejects.toBeInstanceOf(
      DerivedIndexBoundaryError,
    )
    idx.close()

    // 原库未被改动
    const check = new DatabaseSync(file)
    const rows = check.prepare('SELECT a FROM someone_elses').all() as { a: string }[]
    expect(rows).toEqual([{ a: '别动我' }])
    check.close()
  })

  it('非空但无 application_id 的库 → 拒绝（防误改规范库）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'unmarked.sqlite')
    const db = new DatabaseSync(file)
    db.exec('CREATE TABLE t(a TEXT)') // 有表但 application_id = 0
    db.close()

    const idx = new DerivedIndex(file)
    await expect(idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容')])])).rejects.toBeInstanceOf(
      DerivedIndexBoundaryError,
    )
    idx.close()
  })

  it('自建库写入正确的 application_id 与 user_version', async () => {
    const dir = await tempDir()
    const file = join(dir, 'i.sqlite')
    const idx = new DerivedIndex(file)
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容')])])
    idx.close()

    const db = new DatabaseSync(file)
    expect((db.prepare('PRAGMA application_id').get() as { application_id: number }).application_id).toBe(APPLICATION_ID)
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1)
    db.close()
  })

  it('建库目录不存在 → 自动创建父目录', async () => {
    const dir = await tempDir()
    const file = join(dir, 'nested', 'deep', 'i.sqlite')
    const idx = new DerivedIndex(file)
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '深层目录')])])
    expect(idx.query(['深层'])).toHaveLength(1)
    idx.close()
  })
})

describe('DerivedIndex fail-soft（不可用 → ensure 返回 false）', () => {
  it('路径不可写（父目录是文件）→ ensure false，不抛', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'x', 'utf8') // 用文件占住路径 → 无法在其下建目录
    const idx = new DerivedIndex(join(blocker, 'sub', 'i.sqlite'))
    expect(await idx.ensure()).toBe(false)
    idx.close()
  })

  it('ensure 失败后 sync 不抛、但**返回 false**（调用方据此回落，不再靠 query 空结果猜）', async () => {
    const dir = await tempDir()
    const blocker = join(dir, 'blocker')
    await writeFile(blocker, 'x', 'utf8')
    const idx = new DerivedIndex(join(blocker, 'sub', 'i.sqlite'))
    // 静默降级的前提变了：不抛，但必须把「没写成」告诉调用方——否则「索引是旧的」会被读成「没有」
    await expect(idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容')])])).resolves.toBe(false)
    expect(idx.query(['内容'])).toEqual([])
    expect(idx.最近错误()).toBeTruthy()
    idx.close()
  })
})

describe('DerivedIndex 增量（C3 只落后不超前）', () => {
  it('多源混合：未变的源不动，变的源替换，消失的源清除', async () => {
    const dir = await tempDir()
    const idx = new DerivedIndex(join(dir, 'i.sqlite'))
    await idx.sync([
      src('keep.jsonl', 'k1', [row('keep.jsonl', '2', '保留的内容')]),
      src('edit.jsonl', 'e1', [row('edit.jsonl', '2', '修改前')]),
      src('gone.jsonl', 'g1', [row('gone.jsonl', '2', '将被删除')]),
    ])

    await idx.sync([
      src('keep.jsonl', 'k1', [row('keep.jsonl', '2', '保留的内容')]), // 指纹未变
      src('edit.jsonl', 'e2', [row('edit.jsonl', '2', '修改后')]), // 指纹变
      // gone.jsonl 消失
    ])

    expect(idx.query(['保留'])).toHaveLength(1)
    expect(idx.query(['修改前'])).toHaveLength(0)
    expect(idx.query(['修改后'])).toHaveLength(1)
    expect(idx.query(['将被删除'])).toHaveLength(0)
    idx.close()
  })

  it('库文件是合法 SQLite 且可被外部打开（非裸文件）', async () => {
    const dir = await tempDir()
    const file = join(dir, 'i.sqlite')
    const idx = new DerivedIndex(file)
    await idx.sync([src('a.jsonl', 'f1', [row('a.jsonl', '2', '内容')])])
    idx.close()

    const head = await readFile(file)
    expect(head.subarray(0, 15).toString('utf8')).toBe('SQLite format 3')
  })
})
