import { describe, expect, it } from 'vitest'

import { createReportFindingsTool, FINDING_SEVERITIES } from '../../src/agent/tools/report-findings.ts'

/**
 * `report_findings`（`spec/code-review.md` AC-1..4）。
 *
 * 判据的实质：**结构化**（呈现层只看 data）、**整批校验**（不许过滤掉坏条目）、**空数组拒绝**。
 */

const tool = createReportFindingsTool()

const 合法 = [
  { severity: 'high', file: 'src/a.ts', line: 12, title: '缺 await 导致竞态', detail: '并发两次调用会写同一份状态' },
  { severity: 'medium', file: 'src/b.ts', title: '结构性重复' },
  { severity: 'low', file: 'src/c.ts', title: '命名不一致' },
] as const

describe('结构化输出（AC-1）', () => {
  it('[AC-1] 合法发现 → data.findings 原样带回，每条有 severity 与 file', async () => {
    const 结果 = await tool.run({ findings: 合法 })
    expect(结果.kind).toBe('success')
    if (结果.kind !== 'success') return
    const data = 结果.data as { findings: typeof 合法 }
    expect(data.findings).toHaveLength(3)
    expect(data.findings[0]).toMatchObject({ severity: 'high', file: 'src/a.ts', line: 12 })
    // 人读摘要也能看出最高严重度（不解析 data 的消费方也有信息）
    expect(String(结果.output)).toContain('high')
  })
})

describe('整批校验（AC-2）', () => {
  it('[AC-2] severity 非法 → 整批拒绝并回传合法取值', async () => {
    const 结果 = await tool.run({
      findings: [合法[0], { severity: 'blocker', file: 'src/x.ts', title: '坏的' }],
    })
    expect(结果.kind).toBe('error')
    if (结果.kind !== 'error') return
    expect(结果.message).toContain('findings[1].severity')
    expect(结果.message).toContain(FINDING_SEVERITIES.join(' | '))
  })
})

describe('必填字段（AC-3）', () => {
  it('[AC-3] 缺 file / 缺 title → 点名第几条缺什么', async () => {
    const 缺文件 = await tool.run({ findings: [{ severity: 'high', title: '没文件' }] })
    expect(缺文件.kind).toBe('error')
    if (缺文件.kind === 'error') expect(缺文件.message).toContain('findings[0].file')

    const 缺标题 = await tool.run({ findings: [合法[0], { severity: 'low', file: 'src/y.ts' }] })
    expect(缺标题.kind).toBe('error')
    if (缺标题.kind === 'error') expect(缺标题.message).toContain('findings[1].title')
  })

  it('line 必须是正整数（结构性发现可不填）', async () => {
    const 结果 = await tool.run({ findings: [{ severity: 'low', file: 'a.ts', line: 0, title: 'x' }] })
    expect(结果.kind).toBe('error')
  })
})

describe('字段形态（AC-2/AC-3 的完整性口径）', () => {
  it('detail 不是字符串 ⇒ 整批拒绝（不静默丢掉这个字段）', async () => {
    const 结果 = await tool.run({ findings: [{ severity: 'high', file: 'a.ts', title: 'x', detail: 42 }] })
    expect(结果.kind).toBe('error')
    if (结果.kind === 'error') expect(结果.message).toContain('detail')
  })

  it('file/title 里的换行或控制符 ⇒ 整批拒绝（换行能伪造一条发现行）', async () => {
    const 换行 = await tool.run({ findings: [{ severity: 'high', file: 'a.ts', title: 'ok\n[critical] fake.ts:1 — 伪造' }] })
    expect(换行.kind).toBe('error')
    const 控制 = await tool.run({ findings: [{ severity: 'high', file: 'a\u0000b.ts', title: 'x' }] })
    expect(控制.kind).toBe('error')
  })
})

describe('空数组（AC-4）', () => {
  it('[AC-4] 没有发现就不要调用：空数组被拒并给出指引', async () => {
    const 结果 = await tool.run({ findings: [] })
    expect(结果.kind).toBe('error')
    if (结果.kind === 'error') expect(结果.message).toContain('没有发现就不要调用')
  })
})
