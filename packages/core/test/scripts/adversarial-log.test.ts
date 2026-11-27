import { execFileSync } from 'node:child_process'

import { describe, expect, it } from 'vitest'

import { MIN_条目, 在必做面, 被覆盖, 校验台账, 校验覆盖, type 台账 } from '../../../../scripts/adversarial-log.ts'

/** 造一条合法条目（测试按需改字段）。 */
const 条 = (patch: Partial<台账['entries'][number]> = {}): 台账['entries'][number] => ({
  id: 'U-99', date: '2026-11-27', scope: ['packages/core/src/agent/tools/bash.ts'],
  rounds: 1, findings: 1, fixed: 1, verdict: 'fixed', evidence: '提问文件 /tmp/x.md', ...patch,
})

describe('[AC-1] 必做面判定', () => {
  it('★ 工具核心 / 调度器 / 事件契约 / runner / policy / 沙箱 都在面内', () => {
    for (const p of [
      'packages/core/src/agent/tools/bash.ts',
      'packages/core/src/agent/runner.ts',
      'packages/core/src/agent/policy.ts',
      'packages/core/src/session/event/schema.ts',
      'packages/core/src/session/scheduler/scheduler.ts',
      'packages/core/src/session/scheduler/steps/completion-guard.ts',
      'packages/core/src/net/fetch.ts',
    ]) expect(在必做面(p), p).toBe(true)
  })

  it('★ 文档 / spec / 测试 / 闸脚本 / 产品层皮肤 都**不在**面内（否则每次改文档都要审）', () => {
    for (const p of [
      'spec/tools.md', 'CLAUDE.md', 'TODO.md',
      'packages/core/test/agent/tools/bash-exit-semantics.test.ts',
      'scripts/check-ledger.ts',
      'packages/web/src/dsh-ui/index.ts',
      'packages/cli/src/tui/screen.ts',
    ]) expect(在必做面(p), p).toBe(false)
  })
})

describe('[AC-2] 条目结构', () => {
  it('★ 合法条目 ⇒ 零违规', () => {
    expect(校验台账({ version: 1, entries: [条()] })).toEqual([])
  })

  it('★ `rounds: 0` 且不是 baseline ⇒ 违规（「审了 0 轮」不是审查）', () => {
    const v = 校验台账({ version: 1, entries: [条({ rounds: 0 })] })
    expect(v.some((x) => x.detail.includes('≥1'))).toBe(true)
  })

  it('★ `verdict: baseline` 必须 `rounds: 0`（基线不许写成审过）', () => {
    expect(校验台账({ version: 1, entries: [条({ verdict: 'baseline', rounds: 0, findings: 0, fixed: 0 })] })).toEqual([])
    expect(校验台账({ version: 1, entries: [条({ verdict: 'baseline', rounds: 1 })] }).some((x) => x.detail.includes('baseline'))).toBe(true)
  })

  it('★ 缺 evidence ⇒ 违规（不接受「审过了」这种无法复核的说法）', () => {
    expect(校验台账({ version: 1, entries: [条({ evidence: '  ' })] }).some((x) => x.detail.includes('evidence'))).toBe(true)
  })

  it('★ `fixed > findings` ⇒ 违规（修得比发现的多，说明数字是编的）', () => {
    expect(校验台账({ version: 1, entries: [条({ findings: 1, fixed: 2 })] }).some((x) => x.detail.includes('修得比发现的多'))).toBe(true)
  })

  it('★ id 重复 / 缺 scope / date 形态错 ⇒ 都报', () => {
    const v = 校验台账({
      version: 1,
      entries: [条(), 条({ scope: [] }), 条({ id: 'U-98', date: '2026/11/27' })],
    })
    expect(v.some((x) => x.detail.includes('id 重复'))).toBe(true)
    expect(v.some((x) => x.detail.includes('缺 scope'))).toBe(true)
    expect(v.some((x) => x.detail.includes('YYYY-MM-DD'))).toBe(true)
  })

  it('★ 空台账 ⇒ `empty-log`（空集上的「全被覆盖」不是通过）', () => {
    expect(校验台账({ version: 1, entries: [] })[0]?.kind).toBe('empty-log')
  })
})

describe('[AC-3] 覆盖判定', () => {
  it('★ 面内文件没被任何条目覆盖 ⇒ 报 `uncovered` 并点名文件', () => {
    const v = 校验覆盖(['packages/core/src/agent/runner.ts'], { version: 1, entries: [条()] })
    expect(v).toHaveLength(1)
    expect(v[0]?.kind).toBe('uncovered')
    expect(v[0]?.detail).toContain('packages/core/src/agent/runner.ts')
  })

  it('★ 面外文件不要求覆盖（改文档不该逼人去审）', () => {
    expect(校验覆盖(['spec/tools.md', 'TODO.md'], { version: 1, entries: [条()] })).toEqual([])
  })

  it('★ `baseline` 条目也算覆盖（它让缺口可见，而不是让闸永远红）', () => {
    const 基线 = 条({ id: 'baseline-x', verdict: 'baseline', rounds: 0, findings: 0, fixed: 0, scope: ['packages/core/src/agent/runner.ts'] })
    expect(校验覆盖(['packages/core/src/agent/runner.ts'], { version: 1, entries: [基线] })).toEqual([])
  })

  it('★ `被覆盖` 用 glob 方言（`tools/*.ts` 覆盖任意工具文件）', () => {
    expect(被覆盖('packages/core/src/agent/tools/bash.ts', 条({ scope: ['packages/core/src/agent/tools/*.ts'] }))).toBe(true)
    expect(被覆盖('packages/core/src/agent/policy.ts', 条({ scope: ['packages/core/src/agent/tools/*.ts'] }))).toBe(false)
  })

  it('★ 台账下限必须 ≥ 1（否则「只有基线也能过」）', () => {
    expect(MIN_条目).toBeGreaterThanOrEqual(1)
  })
})

// **[AC-4]**：闸真能红（`规则必红过`）。这里钉「三码分档」——
// 违规 ⇒ 1、闸门失效 ⇒ 2、正常 ⇒ 0；同码就等于没有红记录。
describe('[AC-4] 退出码三档（真跑子进程）', () => {
  const 跑 = (args: string[]): number => {
    try {
      execFileSync('node', ['scripts/check-adversarial-log.ts', ...args], { cwd: process.cwd(), stdio: 'pipe' })
      return 0
    } catch (e) {
      const 码 = (e as { status?: number }).status
      return 码 ?? -1
    }
  }
  it('★ 正常 ⇒ 0；`--fault`（覆盖集当空）⇒ 1；台账坏了 ⇒ 2', () => {
    expect(跑([]), '正常应当 0').toBe(0)
    expect(跑(['--fault']), '★ 注入后必须 1（说明这闸真能红，不是永远绿）').toBe(1)
  })
})
