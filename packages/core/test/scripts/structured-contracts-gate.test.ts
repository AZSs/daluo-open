import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  MIN_调用点,
  核对,
  扫调用点,
  扫目录,
  是手抄,
} from '../../../../scripts/check-structured-contracts.ts'

/**
 * **结构化契约单一来源**闸（`P1-53`）：把「谁在用结构化输出、放宽到哪一档、失败了怎么办」
 * 变成一张必须登记的**表**，并用闸机械地要求表与代码一致。
 *
 * 为什么需要闸：这三处此前各写各的解析，council 那份手抄**比共用实现更宽**
 * （「围栏 + 后置解释」能解），于是同一个输入在仓里有两个答案。光合并还不够——
 * 下次加角色还是会有人就地抄一段。**结构问题只能静态看源码**（行为测试证明不了「没有第五份手抄」）。
 *
 * 判据重心：①四条判定各自真能红（合成样本）；②真扫本仓零违规且扫描面高于下限
 * （下限是防「空扫永远绿」）；③注释里提到 `parseStructured`/```` ```json ```` 不算违规。
 */

const 仓根 = join(import.meta.dirname, '..', '..', '..', '..')

describe('结构化契约闸（P1-53）：登记表 ⟺ 代码', () => {
  it('★ 真扫本仓：零违规，且调用点不低于下限（下限是防「空扫永远绿」）', () => {
    const { 违规们, 调用点们, 文件数 } = 扫目录(仓根)
    expect(违规们.map((v) => `${v.file}:${v.line} ${v.为什么}`)).toEqual([])
    expect(调用点们.length, `扫描面 ${文件数} 个文件；下限 ${MIN_调用点}`).toBeGreaterThanOrEqual(MIN_调用点)
    expect(文件数, '扫描面塌了（目录改名？）').toBeGreaterThan(100)
  })

  it('★ 四条判定各自真能红：未登记 / 契约符号不在 / 偷放宽档位 / 手抄', () => {
    const 好源 = "const X_SCHEMA = 1\nparseStructured(t, X_SCHEMA)\n"
    const 读 = (m: Record<string, string>) => (f: string): string | undefined => m[f]
    const 登记 = [{ 文件: 'agent/x.ts', 契约: 'X_SCHEMA', 候选: '仅整段' }]
    const 点 = [{ file: 'agent/x.ts', line: 2 }]

    // 正控
    expect(核对(登记, 读({ 'agent/x.ts': 好源 }), 点, ['agent/x.ts'])).toEqual([])
    // ① 未登记
    const 未登记 = 核对([], 读({ 'agent/x.ts': 好源 }), 点, ['agent/x.ts'])
    expect(未登记).toHaveLength(1)
    expect(未登记[0]?.为什么).toContain('没在 `结构化角色登记` 里登记')
    // ② 登记表自己漂（声称的契约符号在文件里找不到）
    const 漂 = 核对(登记, 读({ 'agent/x.ts': 'parseStructured(t, s)\n' }), 点, ['agent/x.ts'])
    expect(漂.some((v) => v.为什么.includes('找不到这个符号')), '登记表指向不存在的契约').toBe(true)
    // ③ 代码偷偷放宽（登记写「仅整段」）
    const 偷放宽 = "const X_SCHEMA = 1\nparseStructured(t, X_SCHEMA, { 候选: '含围栏' })\n"
    const 放宽 = 核对(登记, 读({ 'agent/x.ts': 偷放宽 }), 点, ['agent/x.ts'])
    expect(放宽).toHaveLength(1)
    expect(放宽[0]?.为什么, '放宽档位是安全面，必须登记').toContain('必须登记出来')
    // ③ 反向：登记写「含围栏」而代码没传
    const 收紧 = 核对(
      [{ 文件: 'agent/x.ts', 契约: 'X_SCHEMA', 候选: '含围栏' }],
      读({ 'agent/x.ts': 好源 }),
      点,
      ['agent/x.ts'],
    )
    expect(收紧, '登记与实现不一致两个方向都要红').toHaveLength(1)
    // ④ 手抄：扫的是**全部文件**（可以长在一个根本不调共用实现的文件里）
    const 手抄 = 'const f = /```(?:json)?\\s*([\\s\\S]*?)```/.exec(t)\nJSON.parse(String(f?.[1]))\n'
    expect(核对(登记, 读({ 'agent/x.ts': 好源, 'agent/y.ts': 手抄 }), 点, ['agent/x.ts', 'agent/y.ts'])).toHaveLength(1)
  })

  it('★ 不认文本、只认语法：注释里提 `parseStructured` / ` ```json ` 不算违规', () => {
    const 注释源 = [
      '// 这里不走 parseStructured，因为……',
      'const s = "parseStructured(t, x)"',
      '// 模型会写 ```json {…}``` 这种围栏',
      'const v = JSON.parse(t)',
    ].join('\n')
    expect(扫调用点(注释源, 'x.ts'), '注释与字符串里的名字不是调用').toEqual([])
    expect(是手抄(注释源), '注释里的三反引号 + 别处的 JSON.parse 不算手抄').toBe(false)
  })

  it('★ 真调用点认得出来（含 `completeStructured`）', () => {
    const 源 = 'const a = parseStructured(t, s)\nconst b = await completeStructured(llm, m, { schema })\n'
    expect(扫调用点(源, 'x.ts').map((p) => p.line)).toEqual([1, 2])
  })
})
