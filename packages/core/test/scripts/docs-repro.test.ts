import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { MIN_REPRO_COMMANDS, checkReproCommands, 可复现命令 } from '../../../../scripts/docs-site-chapters.ts'

/**
 * **每章可复现命令**（`P2`，spec/docs-site.md 演进「可复现命令替代源码快照」）。
 *
 * 判据：①5 章各有 `<section class="repro">` 且 ≥3 条命令；②命令只允许只读程序、禁写/删/装/联网；
 * ③**抽 5 条（每章一条）真跑**：退出码 0（读者照抄能复算）；④夹具删到不足下限 ⇒ check:site 红。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 闸 = join(仓根, 'scripts', 'check-docs-site.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})
function 章s(): { file: string; html: string }[] {
  const dir = join(仓根, 'docs', 'chapters')
  return readdirSync(dir).filter((n) => n.endsWith('.html')).sort().map((n) => ({ file: `docs/chapters/${n}`, html: readFileSync(join(dir, n), 'utf8') }))
}

describe('checkReproCommands（纯函数）', () => {
  it('★ 3 条只读命令 ⇒ 通过；不足/危险/缺段各自点名', () => {
    const 好 = '<section class="repro"><code>git log --oneline -1</code><code>ls</code><code>npm run check:site</code></section>'
    expect(checkReproCommands(好)).toEqual([])
    expect(checkReproCommands('<p>无</p>').map((p) => p.kind)).toContain('章节缺可复现命令')
    expect(checkReproCommands('<section class="repro"><code>git log</code><code>ls</code></section>').map((p) => p.kind)).toContain('可复现命令不足')
    expect(checkReproCommands('<section class="repro"><code>git log</code><code>ls</code><code>rm -rf /</code></section>').map((p) => p.kind)).toContain('可复现命令不安全')
    expect(checkReproCommands('<section class="repro"><code>git log</code><code>ls</code><code>curl x</code></section>').map((p) => p.kind)).toContain('可复现命令不合法')
    expect(可复现命令(好)).toHaveLength(3)
  })
})

describe('真仓 5 章 + 抽 5 条真跑', () => {
  it('★ 每章 ≥3 条且全是只读安全命令', () => {
    const 章s_ = 章s()
    expect(章s_.length).toBe(5)
    for (const 章 of 章s_) {
      expect(checkReproCommands(章.html), 章.file).toEqual([])
      expect(可复现命令(章.html).length, `${章.file} 命令数`).toBeGreaterThanOrEqual(MIN_REPRO_COMMANDS)
    }
  })

  it('★ 每章抽 1 条（共 5 条）在本仓真跑 ⇒ 退出码 0', () => {
    const 章s_ = 章s()
    // 每章取一条（避开重复的 git cat-file：按章内序号各取不同位）
    const 抽 = [0, 1, 2, 1, 1].map((i, n) => 可复现命令(章s_[n]!.html)[i]!)
    expect(抽).toHaveLength(5)
    for (const 命令 of 抽) {
      const out = execFileSync('bash', ['-lc', 命令], { cwd: 仓根, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 })
      expect(typeof out, `「${命令}」应有输出`).toBe('string')
    }
  }, 180_000)
})

describe('check:site 真红', () => {
  it('★ 夹具把一章的命令删到 2 条 ⇒ exit 1 并报「可复现命令不足」', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-repro-'))
    清理.push(根)
    cpSync(join(仓根, 'docs'), join(根, 'docs'), { recursive: true })
    cpSync(join(仓根, 'spec'), join(根, 'spec'), { recursive: true })
    const 章 = join(根, 'docs', 'chapters', '03-tools-decision-points.html')
    const html = readFileSync(章, 'utf8')
    writeFileSync(章, html.replace(/<li><code>[^<]*<\/code> —— [^<]*<\/li>/, ''))
    try {
      execFileSync(process.execPath, [闸, `--root=${join(根, 'docs')}`], { cwd: 仓根, stdio: 'pipe' })
      throw new Error('应当失败却通过了')
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string }
      expect(e.status).toBe(1)
      expect(`${e.stdout ?? ''}${e.stderr ?? ''}`).toContain('可复现命令不足')
    }
  })
})
