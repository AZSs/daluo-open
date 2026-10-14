import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createLspAssembly } from '../../src/lsp/manager.ts'
import { DEMO_LSP_SERVER } from './demo-server.ts'

/**
 * 操作面扩展：`callHierarchy` / `codeAction`（`G2-57`，spec/c3-lsp.md 演进）。
 *
 * 判据钉三句：①**调用层级与「引用」不是一回事** —— `findReferences` 给的是「这个名字被提到的所有
 * 地方」（类型引用、注释、同名属性都算），而「谁真的调用了它」是改签名之前最该知道的那件事；
 * 两问两答，方向参数真的换请求（`incomingCalls` / `outgoingCalls`）；②**codeAction 只读** ——
 * 拿到的是「服务端建议了什么」，输出里**明说**改不改由模型自己决定（应用 WorkspaceEdit 是写路径的事）；
 * ③空结果**如实说空**（不编一个「没有调用者」的假结论，也不回一个空串）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lspnav-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

function 装配(dir: string) {
  const 服务 = join(dir, 'demo.cjs')
  writeFileSync(服务, DEMO_LSP_SERVER, 'utf8')
  return createLspAssembly([{ command: process.execPath, args: [服务], extensions: ['.ts'] }], { timeoutMs: 2000 })!
}

describe('callHierarchy（G2-57）', () => {
  it('★ 缺省问「谁调它」：出调用者（名字 + 路径:行:列）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'function demoFn() {}\n', 'utf8')
    const assembly = 装配(dir)
    try {
      const 果 = await assembly.tool.run({ operation: 'callHierarchy', path: 文件, line: 1, character: 1 })
      expect(果.kind).toBe('success')
      const 正文 = String((果 as { output?: unknown }).output)
      expect(正文).toContain('调用了 demoFn 的')
      expect(正文).toContain('callerA')
      expect(正文).toContain('caller-a.ts:5:3')
    } finally { await assembly.close() }
  }, 30_000)

  it('★ `direction=callees` 真的换请求：出来的是它调用的那些（不是同一份结果换个标题）', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'function demoFn() {}\n', 'utf8')
    const assembly = 装配(dir)
    try {
      const 果 = await assembly.tool.run({ operation: 'callHierarchy', path: 文件, line: 1, character: 1, direction: 'callees' })
      const 正文 = String((果 as { output?: unknown }).output)
      expect(正文).toContain('demoFn 调用了')
      expect(正文).toContain('calleeB')
      expect(正文, '方向换了就不该再出现调用者').not.toContain('callerA')
    } finally { await assembly.close() }
  }, 30_000)
})

describe('codeAction（G2-57）：只读地看服务端建议什么', () => {
  it('★ 出建议清单（标题 + kind + 首选），并**明说**本工具只读', async () => {
    const dir = tempDir()
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'const x = 1;\n', 'utf8')
    const assembly = 装配(dir)
    try {
      const 果 = await assembly.tool.run({ operation: 'codeAction', path: 文件, line: 1 })
      expect(果.kind).toBe('success')
      const 正文 = String((果 as { output?: unknown }).output)
      expect(正文).toContain('demo 快速修复')
      expect(正文).toContain('quickfix')
      expect(正文).toContain('★首选')
      expect(正文, '要让模型知道这不会动文件').toContain('只读')
    } finally { await assembly.close() }
  }, 30_000)

  it('★ 服务端没给动作 ⇒ **如实说空**（不是空串、不编结论）', async () => {
    const dir = tempDir()
    const 服务 = join(dir, 'empty.cjs')
    // 一个把 codeAction 回成空数组的 server（用 demo 的源码换掉那一条分支）
    writeFileSync(服务, DEMO_LSP_SERVER.replace("case 'textDocument/codeAction': reply([{ title: 'demo 快速修复', kind: 'quickfix', isPreferred: true }]); break;", "case 'textDocument/codeAction': reply([]); break;"), 'utf8')
    const 文件 = join(dir, 'a.ts')
    writeFileSync(文件, 'const x = 1;\n', 'utf8')
    const assembly = createLspAssembly([{ command: process.execPath, args: [服务], extensions: ['.ts'] }], { timeoutMs: 2000 })!
    try {
      const 果 = await assembly.tool.run({ operation: 'codeAction', path: 文件, line: 1 })
      expect(String((果 as { output?: unknown }).output)).toBe('(语言服务器没有给出可用的代码动作)')
    } finally { await assembly.close() }
  }, 30_000)
})
