import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { 自检, 检查spec, 检查清单, 标题行s, 必需场景的spec, MIN_ACCEPTANCE, MIN_SPECS } from '../../../../scripts/check-spec-scenarios.ts'

/**
 * **spec 验收场景闸**（`D-01`）：用户故事 + 连续编号 AC + 每条都能追到测试。
 *
 * 判据分两层：①纯判定函数对各种坏样本**真的会红**（这是闸能信的前提）；②受检清单不塌陷。
 */
const 好文本 = '## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n- AC-1：假设 X，当 Y，则 Z\n- AC-2：假设 P，当 Q，则 R\n'
const 好测试 = 'it("[AC-1] x")\nit("[AC-2] y")'

describe('spec 场景闸：判定', () => {
  it('★ 合法样本 ⇒ 零违规（正控；否则闸只会制造噪声）', () => {
    expect(检查spec({ file: 'x.md', 文本: 好文本, 测试文本: 好测试 })).toEqual([])
  })

  it('★ 缺用户故事一节 ⇒ 红', () => {
    const v = 检查spec({ file: 'x.md', 文本: '## 验收场景\n\n- AC-1：假设 X，当 Y，则 Z\n- AC-2：假设 P，当 Q，则 R\n', 测试文本: 好测试 })
    expect(v.some((x: { why: string }) => x.why.includes('用户故事'))).toBe(true)
  })

  it('★ 故事写成散文（没有「作为/我要/以便」三段）⇒ 红', () => {
    const v = 检查spec({ file: 'x.md', 文本: 好文本.replace('- 作为 A，我要 B，以便 C', '- 用户想要一个 REPL'), 测试文本: 好测试 })
    expect(v.some((x: { why: string }) => x.why.includes('用户故事至少要'))).toBe(true)
  })

  it('★ 编号断号 / 重复 ⇒ 红（并点名该是几号）', () => {
    const 断 = 检查spec({ file: 'x.md', 文本: 好文本.replace('- AC-2：假设 P，当 Q，则 R', '- AC-3：假设 P，当 Q，则 R'), 测试文本: '[AC-1] [AC-3]' })
    expect(断.some((x: { why: string }) => x.why.includes('连续'))).toBe(true)
    const 重 = 检查spec({ file: 'x.md', 文本: 好文本.replace('- AC-2：假设 P，当 Q，则 R', '- AC-1：假设 P，当 Q，则 R'), 测试文本: '[AC-1]' })
    expect(重.some((x: { why: string }) => x.why.includes('重复'))).toBe(true)
  })

  it('★ 场景写在「验收场景」节之外 ⇒ 不认（防止正文里随手一写就算数）', () => {
    const 文本 = '## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n- AC-1：a\n- AC-2：b\n'
    const v = 检查spec({ file: 'x.md', 文本, 测试文本: 好测试 })
    expect(v.some((x: { why: string }) => x.why.includes('验收场景'))).toBe(true)
  })

  it('★ 验收场景只有 1 条 ⇒ 红（少于两条不叫「场景」）', () => {
    const v = 检查spec({ file: 'x.md', 文本: 好文本.replace('- AC-2：假设 P，当 Q，则 R\n', ''), 测试文本: 好测试 })
    expect(v.some((x: { why: string }) => x.why.includes('至少要'))).toBe(true)
  })

  it('★ 代码围栏里的 AC 行不算真场景（示例代码不许冒充验收）', () => {
    const 文本 = `${好文本}\n\`\`\`markdown\n- AC-3：假设 S，当 T，则 U（示例）\n\`\`\`\n`
    expect(检查spec({ file: 'x.md', 文本, 测试文本: 好测试 }), '围栏内的 AC-3 不该被收进场景表').toEqual([])
  })

  it('★ [D-02] AC 必须写成「假设/当 … 则 …」：缺前提或缺结论都要红（一行式是倒退）', () => {
    // 缺前提（有「则」但没有「假设/当」）——正是本仓一行式 AC 的形态
    const 缺前提 = 检查spec({ file: 'x.md', 文本: 好文本.replace('- AC-2：假设 P，当 Q，则 R', '- AC-2：覆盖判定要点名文件'), 测试文本: '[AC-1] [AC-2]' })
    expect(缺前提.some((v) => v.why.includes('缺「假设」或「当」')), '★ 一行式 AC 必须被抓：它省掉前提').toBe(true)
    // 缺结论（有前提但没有「则」）
    const 缺结论 = 检查spec({ file: 'x.md', 文本: 好文本.replace('- AC-2：假设 P，当 Q，则 R', '- AC-2：假设 P，当 Q'), 测试文本: '[AC-1] [AC-2]' })
    expect(缺结论.some((v) => v.why.includes('缺「则」')), '★ 没有「则」就不是可观测结果，只是叙述').toBe(true)
  })

  it('★ 格式不达标的 AC 行 **fail loud**（`* AC-3：` 之类不许静默跳过）', () => {
    const 文本 = 好文本.replace('- AC-2：假设 P，当 Q，则 R', 'AC-2 b（没有冒号）')
    const v = 检查spec({ file: 'x.md', 文本, 测试文本: 好测试 })
    expect(v.some((x: { why: string }) => x.why.includes('格式不达标'))).toBe(true)
  })

  it('★ 某条 AC 没有测试引用 ⇒ 红（点名是哪条）', () => {
    const v = 检查spec({ file: 'x.md', 文本: 好文本, 测试文本: 'it("[AC-1] x")' })
    expect(v.some((x: { why: string }) => x.why.includes('AC-2') && x.why.includes('没有任何测试引用'))).toBe(true)
  })
})

describe('spec 场景闸：闸自身', () => {
  it('★ 自检：四种坏样本各自被判出来（自检不过 ⇒ 退出码 2）', () => {
    expect(自检()).toBe(true)
  })

  it('★ 自检**不是恒真**：塞一个「永远无违规」的判定 ⇒ 自检必须失败', () => {
    // 这条是给「自检本身被改坏」兜底的：第一版自检恒真，把判定改成 `return true` 也全绿
    expect(自检((() => []) as unknown as typeof 检查spec)).toBe(false)
  })

  it('★ 受检清单不塌陷（下限）', () => {
    expect(必需场景的spec.length).toBeGreaterThanOrEqual(MIN_SPECS)
    expect(MIN_ACCEPTANCE).toBeGreaterThanOrEqual(2)
  })
})


/** 第一轮审查的 P1：**逐项存在性**与**只认标题行**——这两条不修，闸在退化/扩展场景下会假绿。 */
describe('第一轮审查 P1', () => {
  it('★ 清单里缺任何一项 ⇒ 缺项点名（不是「扫到 ≥ 下限」就放过）', () => {
    const r = 检查清单({
      必需: [{ spec: 'spec/a.md', 测试: ['t/a.test.ts'] }, { spec: 'spec/b.md', 测试: ['t/b.test.ts'] }],
      读: (f) => (f === 'spec/a.md' ? 好文本 : f === 't/a.test.ts' ? 好测试 : undefined),
    })
    expect(r.缺项, '缺的是那份 spec（缺它就不会去看它的测试）').toEqual(['spec/b.md'])
    expect(r.违规, 'a 自己是干净的').toEqual([])
  })

  it('★ spec 在、**它绑定的测试文件缺** ⇒ 也算缺项（否则引用搜索退化成空语料）', () => {
    const r = 检查清单({ 必需: [{ spec: 'spec/a.md', 测试: ['t/a.test.ts'] }], 读: (f) => (f === 'spec/a.md' ? 好文本 : undefined) })
    expect(r.缺项).toEqual(['t/a.test.ts'])
  })

  it('★ AC 只被**注释**引用 ⇒ 不算（模板写的是「写在注释里等于没有」）', () => {
    const 测试 = '// 见 [AC-1] 与 [AC-2]\nconst x = 1\n'
    const v = 检查spec({ file: 'x.md', 文本: 好文本, 测试文本: 测试 })
    expect(v.filter((x) => x.why.includes('没有任何测试引用'))).toHaveLength(2)
  })

  it('★ 标题行提取：只留 `it(` / `test(` / `describe(` 那几行', () => {
    const 行s = 标题行s('// [AC-1]\nit("[AC-2] x")\nconst y = 1\ndescribe("[AC-3]")\n')
    expect(行s).toHaveLength(2)
    expect(行s.join('')).not.toContain('[AC-1]')
    // 注释掉的 `it(` 也不能算标题（本次对抗测试抓到的假绿）
    expect(标题行s("// it('[AC-9] x')\n")).toEqual([])
  })

  it('★ 下限不是恒真式：`MIN_SPECS` 必须 ≥1 且清单里每一项都要存在', () => {
    expect(MIN_SPECS).toBeGreaterThanOrEqual(1)
    const 全缺 = 检查清单({ 必需: 必需场景的spec, 读: () => undefined })
    expect(全缺.缺项).toEqual(必需场景的spec.map((x) => x.spec))
  })
})


/**
 * **真跑 CLI 的两态**（第一轮审查 P1-3）：退出码 2 此前只有「声明值」，没有一次真跑记录。
 * 判据自己造夹具、自己起子进程——与 `gate-red-proof` 同一手法，但这里钉的是**本闸**的 0/1/2 三态。
 */
describe('真跑：退出码三态（0 / 1 / 2）', () => {
  const 脚本 = join(process.cwd(), 'scripts', 'check-spec-scenarios.ts')
  const 造 = (铺spec: boolean): string => {
    const 根 = mkdtempSync(join(tmpdir(), 'daluo-spec-ac-'))
    if (铺spec) {
      for (const 项 of 必需场景的spec) {
        mkdirSync(join(根, 项.spec, '..'), { recursive: true })
        writeFileSync(join(根, 项.spec), '## 用户故事\n\n- 作为 A，我要 B，以便 C\n\n## 验收场景\n\n- AC-1：假设 X，当 Y，则 Z\n- AC-2：假设 P，当 Q，则 R\n')
        for (const f of 项.测试) {
          mkdirSync(join(根, f, '..'), { recursive: true })
          writeFileSync(join(根, f), 'it("[AC-1] a")\nit("[AC-2] b")\n')
        }
      }
    }
    return 根
  }
  const 跑 = (根: string): number => {
    try {
      execFileSync('node', [脚本], { cwd: 根, stdio: 'pipe' })
      return 0
    } catch (error) {
      return (error as { status?: number }).status ?? -1
    }
  }

  it('★ 合法夹具 ⇒ 0；**清单项不存在 ⇒ 2**（清单与磁盘不一致是闸失效，不是违规）', () => {
    const 好 = 造(true)
    const 缺 = 造(false)
    try {
      expect(跑(好)).toBe(0)
      expect(跑(缺), '缺少清单里的 spec ⇒ 闸失效（2），不是「违规」（1）').toBe(2)
    } finally {
      rmSync(好, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
      rmSync(缺, { recursive: true, force: true, maxRetries: 8, retryDelay: 25 })
    }
  }, 30_000)
})
