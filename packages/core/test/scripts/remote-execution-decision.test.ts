/**
 * `spec/remote-execution.md` 的文档判据（`V-06`）：决策文档最怕的不是写错，是**留空**——
 * 「待定 / 后续再定」读起来像已经想过，实际没人拍板。这里把四类空话钉成可失败的断言：
 *
 * - `[AC-1]` 三前置（凭证/日志/沙箱）逐条有结论，且该节不含「待定」；
 * - `[AC-2]` 被选形态与被拒形态都有触发条件（被拒形态要写「什么信号才重开」）；
 * - `[AC-3]` 现状对照引用到既有实现（`D-19` / `web-transport §8`），不是自说自话；
 * - `[AC-4]` 云端缺口每一项都有前置与落点，不是「以后再说」。
 *
 * 这四条只证明**文档结构完整**，证明不了决策正确——正确性由 Claude Code 的敌对审查负责
 * （见 `spec/adversarial-log.json` 的 `V-06` 条）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const 根 = join(import.meta.dirname, '..', '..', '..', '..')
const 文档 = readFileSync(join(根, 'spec', 'remote-execution.md'), 'utf8')

/** 取某个 `## ` 二级节的正文（到下一个 `## ` 为止）。 */
function 节(标题: string): string {
  const 起 = 文档.indexOf(`## ${标题}`)
  expect(起, `缺少「## ${标题}」节`).toBeGreaterThanOrEqual(0)
  const 余 = 文档.slice(起 + 3)
  const 下 = 余.indexOf('\n## ')
  return 下 === -1 ? 余 : 余.slice(0, 下)
}

describe('远端执行形态决策（V-06）的文档判据', () => {
  it('[AC-1] 三前置逐条有结论，且该节没有「待定」', () => {
    const 正文 = 节('三前置（`G5-14` 的三问，逐条定死）')
    expect(正文).toContain('凭证归谁')
    expect(正文).toContain('日志归谁')
    expect(正文).toContain('沙箱边界在哪')
    // 三条各自给出「远端宿主」的结论，而不是把问题再问一遍
    expect(正文.match(/远端宿主/g)?.length ?? 0).toBeGreaterThanOrEqual(3)
    expect(正文).not.toMatch(/待定|后续再定|再议/)
  })

  it('[AC-2] 被选形态与被拒形态都有触发条件', () => {
    const 正文 = 节('形态选择')
    expect(正文).toContain('选 A')
    expect(正文).toContain('拒绝 B')
    expect(正文).toContain('重开条件')
    // 被拒形态必须写「什么信号才重开」：至少三条具名信号
    const 信号 = 正文.split('\n').filter((行) => /^\d\.\s/u.test(行))
    expect(信号.length).toBeGreaterThanOrEqual(3)
  })

  it('[AC-3] 现状对照引用到既有实现（D-19 / web-transport §8）', () => {
    const 正文 = 节('现状对照')
    expect(正文).toContain('D-19')
    expect(正文).toContain('web-transport.md §8')
    // 引用要落到具体文件，不能只有一个编号
    expect(正文).toContain('packages/desktop/src/remote-host.ts')
    expect(正文).toContain('packages/cli/src/serve.ts')
  })

  it('[AC-4] 云端缺口每项都有前置与落点', () => {
    const 正文 = 节('云端缺口')
    const 行 = 正文.split('\n').filter((l) => l.startsWith('|') && !l.includes('---') && !l.includes('缺口'))
    expect(行.length, '云端缺口表至少一行').toBeGreaterThan(0)
    for (const l of 行) {
      const 列 = l.split('|').map((c) => c.trim())
      // | 缺口 | 前置 | 落点 | ⇒ split 后首尾为空串，实际三列在 1..3
      expect(列[1]?.length ?? 0, `缺口行缺内容：${l}`).toBeGreaterThan(0)
      expect(列[2]?.length ?? 0, `缺口行缺前置：${l}`).toBeGreaterThan(0)
      expect(列[3]?.length ?? 0, `缺口行缺落点：${l}`).toBeGreaterThan(0)
    }
  })
})
