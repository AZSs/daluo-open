import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

import { checkChapterTeaching, checkChapterTeachingPage, MIN_QUIZ_ITEMS, MIN_TAKEAWAY_ITEMS } from '../../../../scripts/docs-site-chapters.ts'

/**
 * **章节教学闭环闸**（`P1-p`，spec/docs-site.md 演进）：每章 ≥1「带走要点」块（≥3 条）+
 * ≥3 道折叠自测题（`<details>` 带 `<summary>` 与参考答案）；`check:site` 断言 5/5 通过。
 */

const 仓根 = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const 清理: string[] = []
afterAll(() => {
  for (const d of 清理) rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
})

const 合格 = `<html><body><section class="repro"><code>git cat-file -t 82cdc53</code><code>ls</code><code>npm run check:site</code></section><section class="takeaways" id="takeaways">
  <h2>带走要点与自测</h2>
  <ul><li>a</li><li>b</li><li>c</li></ul>
  <details class="quiz"><summary>q1</summary><p>a1</p></details>
  <details class="quiz"><summary>q2</summary><p>a2</p></details>
  <details class="quiz"><summary>q3</summary><p>a3</p></details>
</section></body></html>`

describe('checkChapterTeachingPage（纯函数）', () => {
  it('★ 合格章节通过；缺要点 / 要点太少 / 题不足 / 缺问题 / 缺答案 各自点名', () => {
    const 页 = (html: string) => ({ file: 'docs/chapters/x.html', html })
    expect(checkChapterTeachingPage(页(合格))).toEqual([])
    expect(checkChapterTeachingPage(页('<p>无</p>')).map((p) => p.kind)).toContain('章节缺带走要点')
    expect(checkChapterTeachingPage(页(合格.replace('<li>b</li><li>c</li>', ''))).map((p) => p.kind)).toContain('带走要点太少')
    const 少题 = 合格.replace('<details class="quiz"><summary>q3</summary><p>a3</p></details>', '')
    expect(checkChapterTeachingPage(页(少题)).map((p) => p.kind)).toContain('自测题不足')
    expect(checkChapterTeachingPage(页(合格.replace('<summary>q1</summary>', ''))).map((p) => p.kind)).toContain('自测题缺问题')
    expect(checkChapterTeachingPage(页(合格.replace('<summary>q1</summary><p>a1</p>', '<summary>q1</summary>'))).map((p) => p.kind)).toContain('自测题缺参考答案')
  })
})

describe('真仓 5 章都过闸（5/5）', () => {
  it('★ 每章 ≥1 带走要点（≥3 条）+ ≥3 折叠自测题（带 summary/答案）', () => {
    const 目录 = join(仓根, 'docs', 'chapters')
    const 章js = readdirSync(目录).filter((n) => n.endsWith('.html')).sort()
    expect(章js.length, '五章都应在').toBe(5)
    const pages = 章js.map((n) => ({ file: `docs/chapters/${n}`, html: readFileSync(join(目录, n), 'utf8') }))
    expect(checkChapterTeaching(pages), '每章都要过（5/5）').toEqual([])
    for (const p of pages) {
      const 块 = /<section[^>]*class="[^"]*takeaways[^"]*"[\s\S]*?<\/section>/.exec(p.html)?.[0] ?? ''
      expect((块.match(/<li\b/g) ?? []).length, `${p.file} 要点数`).toBeGreaterThanOrEqual(MIN_TAKEAWAY_ITEMS)
      expect((块.match(/<details\b/g) ?? []).length, `${p.file} 自测题数`).toBeGreaterThanOrEqual(MIN_QUIZ_ITEMS)
    }
  })
})

describe('check:site 真红（删掉一章的带走要点 ⇒ exit 1）', () => {
  it('★ 夹具站点：删掉第 1 章的 takeaways 段 ⇒ 闸报「章节缺带走要点」并 exit 1', () => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-docs-'))
    清理.push(根)
    cpSync(join(仓根, 'docs'), join(根, 'docs'), { recursive: true })
    cpSync(join(仓根, 'spec'), join(根, 'spec'), { recursive: true })
    const 章 = join(根, 'docs', 'chapters', '01-event-log-fold.html')
    writeFileSync(章, readFileSync(章, 'utf8').replace(/<section[^>]*class="[^"]*takeaways[^"]*"[\s\S]*?<\/section>/, ''))
    try {
      execFileSync(process.execPath, [join(仓根, 'scripts', 'check-docs-site.ts'), `--root=${join(根, 'docs')}`], { cwd: 仓根, stdio: 'pipe' })
      throw new Error('应当失败却通过了')
    } catch (error) {
      const e = error as { status?: number; stderr?: string; stdout?: string }
      const 输出 = `${e.stdout ?? ''}${e.stderr ?? ''}`
      expect(e.status).toBe(1)
      expect(输出).toContain('章节缺带走要点')
    }
  })
})
