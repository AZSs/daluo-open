import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DOC_EXTENSIONS,
  DOC_IGNORE_DIRS,
  DocIndex,
  docIndexFileOf,
  命中路径前缀,
  解析路径前缀,
  文档指纹,
  扫描目录,
  搜索文档,
} from '../../src/docs/doc-index.ts'

/** 文档检索（spec/doc-retrieval.md）：扫描 → 指纹增量 → DerivedIndex（FTS）召回，索引是派生物。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-docs-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

describe('文档索引：扫描与增量', () => {
  it('[AC-1] ★ 三份 md 首次检索：命中带相对路径与行号，索引库落盘', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '# 甲\n这里写了部署流程\n')
    await writeFile(join(dir, 'b.md'), '无关内容\n')
    await mkdir(join(dir, 'sub'))
    await writeFile(join(dir, 'sub', 'c.md'), '部署流程见 sub\n')

    const index = new DocIndex(docIndexFileOf(dir))
    try {
      const 结果 = await 搜索文档(dir, '部署流程', 10, index)
      expect(结果.via).toBe('index')
      expect(结果.filesScanned).toBe(3)
      expect(结果.hits.map((h) => `${h.path}:${String(h.line)}`)).toContain('a.md:2')
      expect(结果.hits.map((h) => `${h.path}:${String(h.line)}`)).toContain('sub/c.md:1')
      expect(existsSync(docIndexFileOf(dir))).toBe(true)
    } finally {
      index.close()
    }
  })

  it('[AC-2] ★ 只改了其中一份：它按新内容命中、旧词不再命中，另一份不受影响', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '部署流程\n')
    await writeFile(join(dir, 'b.md'), '餐饮菜单\n')
    const index = new DocIndex(docIndexFileOf(dir))
    try {
      expect((await 搜索文档(dir, '部署流程', 5, index)).hits.map((h) => h.path)).toEqual(['a.md'])

      await writeFile(join(dir, 'a.md'), '回滚预案\n')
      const 后 = await 搜索文档(dir, '部署流程', 5, index)
      expect(后.hits).toHaveLength(0)
      expect((await 搜索文档(dir, '回滚预案', 5, index)).hits.map((h) => h.path)).toEqual(['a.md'])
      expect((await 搜索文档(dir, '餐饮菜单', 5, index)).hits.map((h) => h.path)).toEqual(['b.md'])
    } finally {
      index.close()
    }
  })

  it('[AC-3] ★ 删除文件后它的行从索引消失', async () => {
    const dir = await tempDir()
    // 两份文件不共享词元：打分口径是「任一 term 命中」，共享 bigram 会互相召回
    await writeFile(join(dir, 'a.md'), '部署流程\n')
    await writeFile(join(dir, 'b.md'), '餐饮菜单\n')
    const index = new DocIndex(docIndexFileOf(dir))
    try {
      expect((await 搜索文档(dir, '部署流程', 5, index)).hits).toHaveLength(1)
      await rm(join(dir, 'a.md'))
      expect((await 搜索文档(dir, '部署流程', 5, index)).hits).toHaveLength(0)
    } finally {
      index.close()
    }
  })

  it('[AC-4] ★ 删掉索引库后重建，命中集合与删除前一致', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '部署流程\n')
    await writeFile(join(dir, 'b.md'), '部署流程补充说明\n')
    const 文件 = docIndexFileOf(dir)

    const 一 = new DocIndex(文件)
    const 前 = await 搜索文档(dir, '部署流程', 10, 一)
    一.close()
    for (const 后缀 of ['', '-wal', '-shm']) await rm(文件 + 后缀, { force: true })

    const 二 = new DocIndex(文件)
    const 后 = await 搜索文档(dir, '部署流程', 10, 二)
    二.close()
    const 无索引 = await 搜索文档(dir, '部署流程', 10)
    expect(前.via).toBe('index')
    expect(后.via).toBe('index')
    expect(后.hits).toEqual(前.hits)
    // C1：重建结果必须等于「全量重放」（这里用无索引的扫描作等价物）
    expect(后.hits).toEqual(无索引.hits)
  })

  it('[AC-6] ★ 超预算的文件被跳过并计入 skipped，检索本身不失败', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'big.md'), 'x'.repeat(400))
    await writeFile(join(dir, 'ok.md'), '关键词在这里\n')

    const 按大小 = await 扫描目录(dir, { 单文件上限: 100 })
    expect(按大小.skipped.some((s) => s.startsWith('big.md'))).toBe(true)
    expect(按大小.entries.map((e) => e.path)).toEqual(['ok.md'])

    const 按数量 = await 扫描目录(dir, { 最多文件: 1 })
    expect(按数量.truncated).toBe(true)
    expect(按数量.filesScanned).toBe(1)
  })

  it('[AC-7] ★ 只认 DOC_EXTENSIONS：忽略目录与二进制不进索引', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'node_modules'))
    await writeFile(join(dir, 'node_modules', 'x.md'), '不该扫到\n')
    await mkdir(join(dir, '.git'))
    await writeFile(join(dir, '.git', 'y.md'), '也不该\n')
    await writeFile(join(dir, 'pic.png'), 'png')
    await writeFile(join(dir, 'real.md'), '真的\n')

    // 嵌套仓库/worktree：子目录里有 .git 就整棵不进（里面是整份仓库副本）
    await mkdir(join(dir, 'other-worktree'))
    await mkdir(join(dir, 'other-worktree', '.git'))
    await writeFile(join(dir, 'other-worktree', 'z.md'), '副本里的文档\n')

    const 结果 = await 扫描目录(dir)
    expect(结果.entries.map((e) => e.path)).toEqual(['real.md'])
    expect(结果.skipped.some((s) => s.startsWith('other-worktree') && s.includes('worktree'))).toBe(true)
    expect(DOC_EXTENSIONS.length).toBeGreaterThan(0)
    expect(DOC_IGNORE_DIRS).toContain('.git')
  })

  it('[AC-10] ★ 中文查询走 bigram（索引路径）也能命中', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '上下文压缩的窗口改由客户声明\n')
    const index = new DocIndex(docIndexFileOf(dir))
    try {
      const 结果 = await 搜索文档(dir, '上下文压缩', 5, index)
      expect(结果.via).toBe('index')
      expect(结果.hits).toHaveLength(1)
      expect(结果.hits[0]!.path).toBe('a.md')
    } finally {
      index.close()
    }
  })

  it('[AC-13] ★ 非 UTF-8 文件被跳过并说明，不把乱码索引进去', async () => {
    const dir = await tempDir()
    // GBK 编码的「部署流程」：UTF-8 严格解码必然失败
    await writeFile(join(dir, 'gbk.md'), Buffer.from([0xb2, 0xbf, 0xca, 0xf0, 0xc1, 0xf7, 0xb3, 0xcc, 0x0a]))
    await writeFile(join(dir, 'ok.md'), '部署流程\n')
    const 结果 = await 扫描目录(dir)
    expect(结果.entries.map((e) => e.path)).toEqual(['ok.md'])
    expect(结果.skipped.some((s) => s.startsWith('gbk.md') && s.includes('UTF-8'))).toBe(true)
  })

  it('[AC-15] ★ path 前缀按目录语义过滤（查询期过滤，不是索引期）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'spec'))
    await writeFile(join(dir, 'spec', 'agent.md'), '部署流程\n')
    await writeFile(join(dir, 'spec-other.md'), '部署流程\n')
    const index = new DocIndex(docIndexFileOf(dir))
    try {
      const 全部 = await 搜索文档(dir, '部署流程', 10, index)
      expect(全部.hits.map((h) => h.path).sort()).toEqual(['spec-other.md', 'spec/agent.md'])
      const 只看spec = await 搜索文档(dir, '部署流程', 10, index, { 路径前缀: 'spec' })
      expect(只看spec.hits.map((h) => h.path)).toEqual(['spec/agent.md'])
      // C2：过滤只发生在查询期——**直接读库**证明非 spec 行仍在索引里
      // （不靠「换回无前缀再搜一次」：那会先全量 sync 自愈，区分不了「真没写进去」与「写进去了但被覆盖」）
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(docIndexFileOf(dir))
      try {
        const 行 = db.prepare('SELECT COUNT(*) AS n FROM docs WHERE source = ?').get('spec-other.md') as { n: number }
        expect(行.n).toBeGreaterThan(0)
      } finally {
        db.close()
      }
      // 换回无前缀照样能看到两份（同一份索引，没有重建）
      expect((await 搜索文档(dir, '部署流程', 10, index)).hits).toHaveLength(2)
    } finally {
      index.close()
    }
    // core 层也归一（直接调 API 传 `./spec` 不该静默零命中）
    expect(命中路径前缀('spec/agent.md', './spec')).toBe(true)
    expect(命中路径前缀('spec/agent.md', 'spec//agent')).toBe(false)
    expect(命中路径前缀('spec//agent.md', 'spec')).toBe(true)
    // 前缀可以是**具体文件**（等于它的那一行）
    expect(命中路径前缀('spec/agent.md', 'spec/agent.md')).toBe(true)
    // 非法前缀在纯函数层一律不匹配（error 由工具层报）
    expect(解析路径前缀('/etc')).toMatchObject({ 错误: expect.stringContaining('绝对路径') })
    expect(命中路径前缀('spec/agent.md', '../spec')).toBe(false)
    // 目录语义：spec 不匹配 spec-other.md、也不匹配 spec/agent-runner.md
    expect(命中路径前缀('spec/agent.md', 'spec')).toBe(true)
    expect(命中路径前缀('spec-other.md', 'spec')).toBe(false)
    expect(命中路径前缀('spec/agent-runner.md', 'spec/agent')).toBe(false)
    expect(命中路径前缀('spec/agent/x.md', 'spec/agent')).toBe(true)
  })

  it('[AC-11] ★ 索引路径的检索是只读派生：不创建也不写入会话事件目录', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '关键词\n')
    const index = new DocIndex(docIndexFileOf(dir))
    try {
      expect((await 搜索文档(dir, '关键词', 5, index)).via).toBe('index')
    } finally {
      index.close()
    }
    await expect(readdir(join(dir, '.daluo', 'sessions'))).rejects.toThrow()
  })

  it('[AC-14] ★ 纳秒级差异进入指纹：同一毫秒的两次改写不会被当成同一份', () => {
    // 1ns 与 2ns 落在同一毫秒内：mtimeMs 相同，纳秒不同 ⇒ 指纹必须不同，否则索引漏更新
    expect(文档指纹({ mtimeNs: 1n, size: 5n, ino: 7n })).not.toBe(文档指纹({ mtimeNs: 2n, size: 5n, ino: 7n }))
    // inode 也参与：原子替换（rename）后 mtime/size 可能完全相同
    expect(文档指纹({ mtimeNs: 1n, size: 5n, ino: 7n })).not.toBe(文档指纹({ mtimeNs: 1n, size: 5n, ino: 8n }))
  })
})
