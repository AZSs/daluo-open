import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { ToolOutcome } from '../../../src/agent/tool.ts'
import { createDocsSearchTool } from '../../../src/agent/tools/docs-search.ts'
import { DocIndex, docIndexFileOf, 搜索文档 } from '../../../src/docs/doc-index.ts'

/** docs_search 工具（spec/doc-retrieval.md）：命中给 path:line、坏索引如实回落、空结果不编造。 */

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-docs-tool-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
  dirs.length = 0
})

const 输出 = (r: ToolOutcome): string => (r.kind === 'success' ? String(r.output) : `[error] ${r.message}`)

describe('docs_search 工具', () => {
  it('[AC-5] ★ 索引路径的命中给的 path:line 能直接打开，那一行含关键词', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '第一行\n部署流程写在第二行\n')
    const index = new DocIndex(docIndexFileOf(dir))
    const tool = createDocsSearchTool(dir, { index })
    const 结果 = await tool.run({ query: '部署流程' })
    index.close()
    expect(结果.kind).toBe('success')
    const 文本 = 输出(结果)
    const 匹配 = /(\S+\.md):(\d+)/.exec(文本)
    expect(匹配, 文本).not.toBeNull()
    const 行号 = Number(匹配![2])
    const 该行 = (await readFile(join(dir, 匹配![1]!), 'utf8')).split('\n')[行号 - 1]
    expect(该行).toContain('部署流程')
  })

  it('[AC-8] ★ 索引库损坏：明确报告索引不可用并回落扫描，结果不丢', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '关键词在这里\n')
    const 文件 = docIndexFileOf(dir)
    await mkdir(dirname(文件), { recursive: true })
    // 伪造一个「别人的库」：application_id 不是 DerivedIndex 的，C4 要求先拒后写
    const { DatabaseSync } = await import('node:sqlite')
    const 伪库 = new DatabaseSync(文件)
    伪库.exec('PRAGMA application_id = 12345')
    伪库.exec('CREATE TABLE 别人的表(a TEXT)')
    伪库.close()

    const index = new DocIndex(文件)
    try {
      const 结果 = await 搜索文档(dir, '关键词', 5, index)
      expect(结果.via).toBe('scan')
      expect(结果.indexError ?? '').toMatch(/another application|belongs to/)
      expect(结果.hits).toHaveLength(1)

      const 工具输出 = 输出(await createDocsSearchTool(dir, { index }).run({ query: '关键词' }))
      expect(工具输出).toContain('索引说明')
      expect(工具输出).toContain('关键词')
    } finally {
      index.close()
    }
  })

  it('[AC-9] ★ 没命中就说「没找到」并报扫描了多少份，不编造', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '餐饮菜单\n')
    const tool = createDocsSearchTool(dir)
    // 走索引：索引已同步 ⇒ 零召回就是真的没有，不许说「可能落后」
    const index = new DocIndex(docIndexFileOf(dir))
    const 文本 = 输出(await createDocsSearchTool(dir, { index }).run({ query: '量子纠缠xyz' }))
    index.close()
    expect(文本).toContain('没找到')
    expect(文本).toContain('扫了 1 份')
    expect(文本).not.toContain('可能落后')
    expect(文本).not.toContain('条命中')
  })

  it('[AC-15] ★ path 缩小范围；绝对路径 / `..` 报错（不静默当整仓）', async () => {
    const dir = await tempDir()
    await mkdir(join(dir, 'spec'))
    await writeFile(join(dir, 'spec', 'agent.md'), '部署流程\n')
    await writeFile(join(dir, 'spec-other.md'), '部署流程\n')
    const tool = createDocsSearchTool(dir)

    const 限定 = 输出(await tool.run({ query: '部署流程', path: 'spec' }))
    expect(限定).toContain('spec/agent.md')
    expect(限定).not.toContain('spec-other.md')

    for (const 坏 of ['/etc', '../x', 'a/../b']) {
      const 结果 = await tool.run({ query: '部署流程', path: 坏 })
      expect(结果.kind).toBe('error')
      expect(输出(结果)).toContain('path')
    }

    // 等价的写法要归一：`./spec/`、`spec//`、`spec/./` 都等于 `spec`
    for (const 等价 of ['./spec/', 'spec//', 'spec/./', ' spec ']) {
      const 文本 = 输出(await tool.run({ query: '部署流程', path: 等价 }))
      expect(文本, 等价).toContain('spec/agent.md')
      expect(文本, 等价).not.toContain('spec-other.md')
    }

    // `.` / `./` 等于「不限定范围」（不是「只匹配 . 开头的路径」）
    for (const 全仓 of ['.', './']) {
      const 文本 = 输出(await tool.run({ query: '部署流程', path: 全仓 }))
      expect(文本, 全仓).toContain('spec/agent.md')
      expect(文本, 全仓).toContain('spec-other.md')
    }
  })

  it('[AC-16] ★ path 指向不存在的目录 ⇒ 报错（拼错前缀不算「没找到」）', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '部署流程\n')
    const tool = createDocsSearchTool(dir)
    const 结果 = await tool.run({ query: '部署流程', path: 'spec' })
    expect(结果.kind).toBe('error')
    expect(输出(结果)).toContain('不存在')
  })

  it('[AC-12] ★ limit 为 0 / 负数 / 非数时报错，不静默回落缺省', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'a.md'), '关键词\n')
    const tool = createDocsSearchTool(dir)
    for (const 坏 of [0, -3, Number.NaN]) {
      const 结果 = await tool.run({ query: '关键词', limit: 坏 })
      expect(结果.kind).toBe('error')
      expect(输出(结果)).toContain('limit 必须是 ≥1 的整数')
    }
    // 空 query 同一档：拒，不把空串当「匹配一切」
    const 空 = await tool.run({ query: '   ' })
    expect(空.kind).toBe('error')
  })
})
