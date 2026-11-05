import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { 有POSIX权限位 } from '../helpers/posix-shell.ts'

import { 合并lsp配置, 命令在路径, 探测lsp服务 } from '../../src/lsp/detect.ts'
import { lspDetectEnabled } from '../../src/lsp/env.ts'

/**
 * LSP 自动探测（`G2-59`，spec/c3-lsp.md 演进）。
 *
 * 判据钉三句：①**探测不是猜** —— 标记文件有、但那个二进制不在 PATH 上 ⇒ **不登记**
 * （「配了但永远注不上线」比没配更坏）；②登记出来的配置带 `cwd`（服务端据此拿到项目根 —— `G2-68`）；
 * ③**显式优先**：用户说出口的意图压过探测，冲突时探测项被**丢掉**而不是两份都留
 * （两份都留 = `pick` 的顺序决定用谁 = 随机行为）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-lspdetect-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

describe('命令在路径', () => {
  it.skipIf(!有POSIX权限位) ('★ 只看**可执行**的文件：一个 644 的同名文件不是能跑的 server', () => {
    const bin = tempDir()
    writeFileSync(join(bin, 'my-server'), '#!/bin/sh\n', 'utf8')
    chmodSync(join(bin, 'my-server'), 0o755)
    writeFileSync(join(bin, 'not-exec'), '#!/bin/sh\n', 'utf8') // 缺可执行位
    writeFileSync(join(bin, 'a-dir'), '', 'utf8')
    mkdirSync(join(bin, 'dir-shaped'))
    const env = { PATH: bin }
    expect(命令在路径('my-server', env)).toBe(join(bin, 'my-server'))
    expect(命令在路径('not-exec', env), '没有可执行位 ⇒ 不算装好').toBeUndefined()
    expect(命令在路径('dir-shaped', env), '目录同名不算').toBeUndefined()
    expect(命令在路径('没见过', env)).toBeUndefined()
    expect(命令在路径('my-server', { PATH: '' })).toBeUndefined()
    // 绝对路径的命令（显式配置里很常见）⇒ 直接看它，别拼到 PATH 项后面去
    expect(命令在路径(join(bin, 'my-server'), env)).toBe(join(bin, 'my-server'))
    expect(命令在路径(join(bin, 'not-exec'), env)).toBeUndefined()
    expect(命令在路径(join(bin, '没见过'), env)).toBeUndefined()
  })
})

describe('探测lsp服务', () => {
  it('★ 标记文件 + 二进制都在 ⇒ 登记一条，且带上工作区根当 cwd', () => {
    const root = tempDir()
    const 配置 = 探测lsp服务({
      cwd: root,
      env: {},
      有文件: (p) => p === join(root, 'tsconfig.json'),
      找命令: (命令) => (命令 === 'typescript-language-server' ? '/usr/local/bin/typescript-language-server' : undefined),
    })
    expect(配置).toHaveLength(1)
    expect(配置[0]!.command).toBe('/usr/local/bin/typescript-language-server')
    expect(配置[0]!.args).toEqual(['--stdio'])
    expect(配置[0]!.extensions).toContain('.ts')
    expect(配置[0]!.cwd, '服务端要靠它拿到项目根（G2-68）').toBe(root)
  })

  it('★ **没装就不登记**（标记文件在也没用）：配了也注不上线比没配更坏', () => {
    const root = tempDir()
    expect(探测lsp服务({ cwd: root, env: {}, 有文件: (p) => p === join(root, 'tsconfig.json'), 找命令: () => undefined })).toEqual([])
    expect(探测lsp服务({ cwd: root, env: {}, 有文件: () => false, 找命令: () => '/x' }), '没有标记文件 ⇒ 不猜').toEqual([])
  })

  it('★ 同一个命令被两条规则命中（tsconfig + jsconfig）⇒ 只登记**一次**，扩展名取并集', () => {
    const root = tempDir()
    const 配置 = 探测lsp服务({
      cwd: root,
      env: {},
      有文件: (p) => p === join(root, 'tsconfig.json') || p === join(root, 'jsconfig.json'),
      找命令: () => '/x/tsserver',
    })
    expect(配置).toHaveLength(1)
    expect(配置[0]!.extensions).toEqual(expect.arrayContaining(['.ts', '.js', '.mjs']))
  })
})

describe('合并lsp配置：显式优先', () => {
  const 显式 = [{ command: '/mine/ts', extensions: ['.ts', '.tsx'] }]
  const 探测 = [
    { command: '/usr/bin/typescript-language-server', extensions: ['.ts', '.js'], cwd: '/w' },
    { command: '/usr/bin/gopls', extensions: ['.go'], cwd: '/w' },
  ]

  it('★ 扩展名**全**被显式覆盖的探测项整条丢掉；**部分**覆盖的留下补别的扩展名，且显式在前', () => {
    const 合 = 合并lsp配置(显式, 探测)
    expect(合.map((c) => c.command), '显式排第一（pick 取首匹配 ⇒ 重叠的 .ts 归显式）').toEqual([
      '/mine/ts',
      '/usr/bin/typescript-language-server',
      '/usr/bin/gopls',
    ])
    // 全被覆盖的那条要丢：换一份「扩展名完全重合」的探测结果
    const 全重合 = [{ command: '/usr/bin/typescript-language-server', extensions: ['.ts'], cwd: '/w' }]
    expect(合并lsp配置(显式, 全重合).map((c) => c.command)).toEqual(['/mine/ts'])
  })

  it('★ 没显式配时探测项照收；显式的排前面（pick 的顺序由此确定）', () => {
    expect(合并lsp配置([], 探测).map((c) => c.command)).toEqual(['/usr/bin/typescript-language-server', '/usr/bin/gopls'])
    expect(合并lsp配置(显式, []).map((c) => c.command)).toEqual(['/mine/ts'])
  })
})

describe('探测开关', () => {
  it('★ 缺省开；`DALUO_LSP_DETECT=0` 关（那时只认显式配置）', () => {
    expect(lspDetectEnabled({})).toBe(true)
    expect(lspDetectEnabled({ DALUO_LSP_DETECT: '1' })).toBe(true)
    expect(lspDetectEnabled({ DALUO_LSP_DETECT: '0' })).toBe(false)
  })
})
