import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { writeFileSync } from 'node:fs'
import { 基线路径, 孤儿账本路径 } from '@daluo/core/internal'
import type { 监听项 } from '@daluo/core/internal'
import { runPortsCommand } from '../src/ports.ts'

/**
 * `daluo ports`（`spec/ports.md`，`G2-45`）：本机监听端口 + 哪些属于本工作区。
 *
 * 判据钉呈现与三条口径：本仓的排在最前并标「新出现」/ `--set-baseline` 是**唯一**写盘动作且写得对 /
 * **采不到就如实说**（非零退出码 + 说清原因，绝不假装「没有监听」）。
 */

const dirs: string[] = []
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'daluo-ports-cli-'))
  dirs.push(d)
  mkdirSync(join(d, '.daluo'), { recursive: true })
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs.length = 0
})

function 收集(): { 行s: string[]; out: (l: string) => void } {
  const 行s: string[] = []
  return { 行s, out: (l: string) => 行s.push(l) }
}

const 样例项: 监听项[] = [
  { 命令: 'rapportd', pid: 982, 地址: '*', 端口: 60674 },
  { 命令: 'node', pid: process.pid, 地址: '127.0.0.1', 端口: 5173 },
]

describe('daluo ports', () => {
  it('★ 本仓的排最前并标「新出现」；没基线时明确说「全算新」', async () => {
    const cwd = tempDir()
    // 把**本进程的 pid** 记进孤儿账本 ⇒ 样例里那条 5173 就是「我们起的」
    writeFileSync(
      孤儿账本路径(cwd),
      `${JSON.stringify({ pid: process.pid, command: 'node …', cwd, startedAt: new Date().toISOString() })}\n`,
      'utf8',
    )
    const { 行s, out } = 收集()
    const code = await runPortsCommand([], { out, err: () => {} }, { cwd, 采: () => ({ 项s: 样例项 }) })
    expect(code).toBe(0)
    const 正文 = 行s.join('\n')
    expect(行s[0], '没基线时头一句就得说清「全算新」').toContain('还没有基线')
    // 本仓那一段：5173 在里面；别处（rapportd 60674）不在那一段
    const 本仓段 = 正文.slice(正文.indexOf('属于这个工作区的监听端口'), 正文.indexOf('基线之外'))
    expect(本仓段, '账本记过的 pid ⇒ 本仓').toContain('5173')
    expect(本仓段, '没记过的 ⇒ 不在本仓那一段').not.toContain('60674')
  })

  it('★ `--set-baseline` 写基线（唯一写盘动作）；写完再跑一次 ⇒ 什么都不算「新出现」', async () => {
    const cwd = tempDir()
    const 采 = (): { 项s: 监听项[] } => ({ 项s: 样例项 })
    const 一 = 收集()
    expect(await runPortsCommand(['--set-baseline'], { out: 一.out, err: () => {} }, { cwd, 采 })).toBe(0)
    expect(一.行s.join()).toContain('定为基线')
    const 基线 = JSON.parse(readFileSync(基线路径(cwd), 'utf8')) as { 项s: { 端口: number }[] }
    expect(基线.项s.map((x) => x.端口).sort()).toEqual([5173, 60674])
    const 二 = 收集()
    expect(await runPortsCommand([], { out: 二.out, err: () => {} }, { cwd, 采 })).toBe(0)
    expect(二.行s.join('\n'), '基线里全都有 ⇒ 没有「新出现」那一段').not.toContain('新出现')
  })

  it('★ `--json`：机器可读（本仓 / 新出现 / 基线状态三个键）', async () => {
    const cwd = tempDir()
    const { 行s, out } = 收集()
    expect(await runPortsCommand(['--json'], { out, err: () => {} }, { cwd, 采: () => ({ 项s: 样例项 }) })).toBe(0)
    const 报告 = JSON.parse(行s.join('\n')) as { 本仓: unknown[]; 新出现: unknown[]; 基线: string }
    expect(Array.isArray(报告.本仓)).toBe(true)
    expect(Array.isArray(报告.新出现)).toBe(true)
    expect(报告.基线).toContain('还没有基线')
  })

  it('★ 采不到 ⇒ 非零退出码 + 说清原因（不是「没有监听」）', async () => {
    const cwd = tempDir()
    const 错s: string[] = []
    const code = await runPortsCommand([], { out: () => {}, err: (l) => 错s.push(l) }, {
      cwd,
      采: () => ({ 不可用: 'lsof 跑不起来' }),
    })
    expect(code).toBe(1)
    expect(错s.join()).toContain('lsof 跑不起来')
  })
})
