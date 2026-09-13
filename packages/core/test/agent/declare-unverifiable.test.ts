import { describe, expect, it } from 'vitest'

import {
  createDeclareUnverifiableTool,
  normalizeDeclaration,
  renderDeclaration,
  UNVERIFIABLE_CATEGORIES,
} from '../../src/agent/tools/declare-unverifiable.ts'

/**
 * declare_unverifiable（spec/a2-plan-goal.md A2b-4 补充）：**结构化豁免通道**。
 *
 * 要锁死的性质：①四要素缺一不可（what / category / why / attempted），理由太短不算
 * ——「没法验证」四个字过不了；②分类是**枚举**（可审计可统计）；③工具与 guard 共用
 * `normalizeDeclaration`，避免「工具放行但守卫不认」。
 */

const valid = {
  what: 'A 仓的 build 与真机端到端',
  category: 'environment' as const,
  why: '本机没有该仓的 node_modules 且纪律禁止 install，无法执行构建命令。',
  attempted: '读过 package.json 与 task.md 的构建记录，未执行 pnpm build。',
}

describe('normalizeDeclaration（四要素校验，工具与 guard 共用）', () => {
  it('合法声明被归一化（trim 后返回）', () => {
    const r = normalizeDeclaration({ ...valid, what: `  ${valid.what}  ` })
    expect(r).toMatchObject({ declaration: { what: valid.what, category: 'environment' } })
  })

  it('★ 缺任何一项都拒绝（含「理由太短」这种敷衍）', () => {
    expect(normalizeDeclaration({ ...valid, what: '' })).toMatchObject({ error: expect.stringContaining('what') })
    expect(normalizeDeclaration({ ...valid, why: '没法验证' })).toMatchObject({ error: expect.stringContaining('why 太短') })
    expect(normalizeDeclaration({ ...valid, attempted: '没试' })).toMatchObject({ error: expect.stringContaining('attempted 太短') })
    expect(normalizeDeclaration({ ...valid, category: 'whatever' })).toMatchObject({ error: expect.stringContaining('category') })
    expect(normalizeDeclaration(undefined)).toMatchObject({ error: expect.any(String) })
  })

  it('分类必须是枚举值（可审计）', () => {
    for (const c of UNVERIFIABLE_CATEGORIES) {
      expect(normalizeDeclaration({ ...valid, category: c })).toMatchObject({ declaration: { category: c } })
    }
  })

  it('超长文本被拒（防灌爆日志）', () => {
    expect(normalizeDeclaration({ ...valid, why: '为'.repeat(2001) })).toMatchObject({ error: expect.stringContaining('过长') })
    expect(normalizeDeclaration({ ...valid, what: 'w'.repeat(201) })).toMatchObject({ error: expect.stringContaining('过长') })
  })
})

describe('createDeclareUnverifiableTool', () => {
  it('工具声明：readOnly=true（只落会话元数据）+ 必填四参数', () => {
    const tool = createDeclareUnverifiableTool()
    expect(tool.name).toBe('declare_unverifiable')
    expect(tool.readOnly).toBe(true)
    expect(tool.parameters.required).toEqual(['what', 'category', 'why', 'attempted'])
  })

  it('★ 合法输入 → 结构化 output（harness 读字段，不解析文本）', async () => {
    const out = await createDeclareUnverifiableTool().run(valid)
    expect(out.kind).toBe('success')
    const output = out.kind === 'success' ? (out.output as { declared: unknown; rendered: string }) : undefined
    expect(output?.declared).toEqual(valid)
    expect(output?.rendered).toContain('已登记不可验证声明（environment）')
  })

  it('非法输入 → error 结果（不落结构化声明，故不产生豁免）', async () => {
    const out = await createDeclareUnverifiableTool().run({ ...valid, why: '短' })
    expect(out.kind).toBe('error')
    expect(out.kind === 'error' ? out.message : '').toContain('declare_unverifiable')
  })
})

describe('renderDeclaration', () => {
  it('渲染含分类/是什么/原因/已尝试（人可核对）', () => {
    const text = renderDeclaration(valid)
    expect(text).toContain(valid.what)
    expect(text).toContain(valid.why)
    expect(text).toContain(valid.attempted)
  })
})
