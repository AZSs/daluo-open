import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { checkStaleBaselineDisclaimer } from '../../../../scripts/docs-site-chapters.ts'

/**
 * **页脚基准 commit 可核 + 自述不过期**（`P2`，spec/docs-site.md 演进「页脚基准 commit 可核」）。
 *
 * 判据：①5 章页脚声明的 commit 在**本仓历史里真存在**（`git cat-file -e`）；
 * ②当站点闸已能核对基准时，页面不得再写「本副本没有 .git / 无法核对」（过期自述 ⇒ 红）；
 * ③副本真没有 git 时该自述不算错（`baselineVerified=false` 不判）。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 闸 = join(仓根, 'scripts', 'check-docs-site.ts')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})
function 章节们(): { file: string; html: string }[] {
  const dir = join(仓根, 'docs', 'chapters')
  return readdirSync(dir).filter((n) => n.endsWith('.html')).map((n) => ({ file: `docs/chapters/${n}`, html: readFileSync(join(dir, n), 'utf8') }))
}

describe('checkStaleBaselineDisclaimer（纯函数）', () => {
  it('★ 已核对基准 + 页面仍写「没有 .git / 无法核对」⇒ 报过期；写核对结论 ⇒ 不报；无 git 时不判', () => {
    const 过期 = '<p>本副本没有 <code>.git</code> 目录，未能本地核对</p>'
    expect(checkStaleBaselineDisclaimer(过期, { baselineVerified: true }).map((p) => p.kind)).toEqual(['页脚基准自述过期'])
    const 新 = '<p>本仓有 <code>.git</code>：该 commit 存在，正文引用位置由 <code>npm run check:site</code> 对着它核对</p>'
    expect(checkStaleBaselineDisclaimer(新, { baselineVerified: true })).toEqual([])
    expect(checkStaleBaselineDisclaimer(过期, { baselineVerified: false }), '副本真没 git 时自述是诚实的').toEqual([])
  })
})

describe('真仓 5 章的基准 commit 可核', () => {
  it('★ 每章页脚声明的 commit 在历史里真存在（不是假基准）', () => {
    const 章s = 章节们()
    expect(章s.length).toBe(5)
    for (const 章 of 章s) {
      const m = /本次解读基于 commit <code>([0-9a-f]{7,40})<\/code>/.exec(章.html)
      expect(m, `${章.file} 页脚没写基准 commit`).not.toBeNull()
      // 真核：git 认得这个对象（与站点闸 readAtCommit 同一判据的独立复核）
      expect(() => execFileSync('git', ['cat-file', '-e', `${m![1]}^{commit}`], { cwd: 仓根, stdio: 'ignore' }), `${章.file} 的基准 ${m![1]} 在历史里不存在`).not.toThrow()
    }
  })

  it('★ 夹具把一章的旧自述写回去 ⇒ check:site exit 1 并报「页脚基准自述过期」', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-baseline-'))
    清理.push(根)
    cpSync(join(仓根, 'docs'), join(根, 'docs'), { recursive: true })
    cpSync(join(仓根, 'spec'), join(根, 'spec'), { recursive: true })
    const 章 = join(根, 'docs', 'chapters', '02-scheduler-steps.html')
    写旧自述(章)
    try {
      execFileSync(process.execPath, [闸, `--root=${join(根, 'docs')}`], { cwd: 仓根, stdio: 'pipe' })
      throw new Error('应当失败却通过了')
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string }
      expect(e.status).toBe(1)
      expect(`${e.stdout ?? ''}${e.stderr ?? ''}`).toContain('页脚基准自述过期')
    }
  })
})

function 写旧自述(文件: string): void {
  const html = readFileSync(文件, 'utf8')
  // 在第 1 个 <p> 后插一句旧自述（模拟"页面没随仓库有 .git 更新"）
  writeFileSync(文件, html.replace('</body>', '<p>本副本没有 <code>.git</code> 目录，无法本地核对。</p>\n</body>'))
}
