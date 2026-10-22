import { describe, expect, it } from 'vitest'

import { 遮蔽检测, type PermissionRule } from '../../src/agent/permission-rules.ts'
import { toolMetaOf } from '../../src/agent/tool-dispatch.ts'
import { bashTool, readFileTool, writeFileTool } from '../../src/agent/tools/index.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/**
 * 规则遮蔽检测（`P1-08` 的前半）。
 *
 * 治的是这一句话：**「你写的这条 allow 永远不会生效」现在无人告诉你**。手写规则表里
 * `deny bash ← rm` + `allow bash ← rm -rf` 并存时，四条规则里有一条是死的，屏上任何地方都不说。
 */

/**
 * **用真实的工具声明**，不手造 `{shell: true}`：遮蔽判定要读 `shell` / `pathScoped` 两个维度，
 * 手造的假声明会让判据与产品那份声明脱钩（`ToolMetadata` 还有 `readOnly` 等必填项，手造也造不像）。
 */
const 表 = new Map<string, ToolMetadata>(
  [bashTool, writeFileTool, readFileTool]
    .map((t) => [t.name, toolMetaOf(t)!] as const)
    .filter(([, meta]) => meta !== undefined),
)
const metaOf = (名: string): ToolMetadata | undefined => 表.get(名)
const 基点 = '/tmp/work'

const 规则 = (action: 'allow' | 'deny', tool: string, prefix?: string): PermissionRule =>
  ({ action, tool, ...(prefix !== undefined ? { prefix } : {}) })

const 检 = (rules: PermissionRule[]): ReturnType<typeof 遮蔽检测> => 遮蔽检测(rules, metaOf, 基点)

describe('遮蔽检测：完全遮蔽（永远不会生效）', () => {
  it('★ allow 被 deny 覆盖 ⇒ 死（**deny 在后也算**：deny 优先与书写顺序无关）', () => {
    const 先deny后allow = 检([规则('deny', 'bash', 'rm'), 规则('allow', 'bash', 'rm -rf')])
    expect(先deny后allow).toHaveLength(1)
    expect(先deny后allow[0]).toMatchObject({ 序号: 2, by序号: 1, 完全: true })
    expect(先deny后allow[0]!.说明, '要说清为什么，别只说「被遮蔽」').toContain('deny 优先')

    // 反过来写（allow 在前、deny 在后）：结论必须一致 —— 书写顺序不该决定安全语义
    const 先allow后deny = 检([规则('allow', 'bash', 'rm -rf'), 规则('deny', 'bash', 'rm')])
    expect(先allow后deny.map((x) => [x.序号, x.by序号, x.完全])).toEqual([[1, 2, true]])
  })

  it('★ allow 被**更早的 allow** 覆盖 ⇒ 死（同态先命中）；写在后面的那条轮不到', () => {
    const r = 检([规则('allow', 'bash'), 规则('allow', 'bash', 'npm test')])
    expect(r.map((x) => [x.序号, x.by序号, x.完全])).toEqual([[2, 1, true]])
    expect(r[0]!.说明).toContain('同态先命中')
    // 顺序反过来（窄的在前面）⇒ 都不死：后面那条整工具 allow 覆盖的是「窄集合之外」，不是空
    expect(检([规则('allow', 'bash', 'npm test'), 规则('allow', 'bash')])).toEqual([])
  })

  it('★ 前缀不包含就不许报（`npm` 不吃 `pnpm test`；路径同理）', () => {
    expect(检([规则('deny', 'bash', 'npm'), 规则('allow', 'bash', 'pnpm test')]), '不是前缀关系').toEqual([])
    expect(检([规则('deny', 'write_file', 'src/'), 规则('allow', 'write_file', 'src/gen/')]).map((x) => x.完全))
      .toEqual([true])
    expect(检([规则('deny', 'write_file', 'src/gen/'), 规则('allow', 'write_file', 'src/')]), '更宽的 allow 不死').toEqual([])
  })

  it('★ 工具不同 ⇒ 互不遮蔽；通配 deny 吃掉具体工具', () => {
    expect(检([规则('deny', 'bash', 'rm'), 规则('allow', 'write_file', 'src/')])).toEqual([])
    const 通吃 = 检([规则('deny', '*'), 规则('allow', 'bash', 'npm test')])
    expect(通吃.map((x) => [x.序号, x.by序号, x.完全])).toEqual([[2, 1, true]])
  })

  it('★ **deny 不会被 allow 遮蔽**（这条反向报错会让人去删一条还在生效的规则）', () => {
    // 注意：这组会产出**一条关于 allow 的部分遮蔽**（allow bash 被 deny bash←rm 挖掉一块），
    // 那是另一件事、也该报；要钉的是「deny 自己没被报成被遮蔽」。
    const r = 检([规则('allow', 'bash'), 规则('deny', 'bash', 'rm')])
    expect(r.filter((x) => x.rule.action === 'deny'), 'deny 永远赢 ⇒ 它不可能被 allow 遮蔽').toEqual([])
    expect(检([规则('allow', '*'), 规则('deny', 'bash')]).filter((x) => x.rule.action === 'deny'),
      '通配 allow 也不遮蔽具体 deny').toEqual([])
  })

  it('★ 判不了的**不报**（工具不在装配里 / 通配 + prefix 没有匹配维度）', () => {
    expect(检([规则('deny', 'not_loaded', 'x'), 规则('allow', 'not_loaded', 'x/y')]), '工具不在装配里').toEqual([])
    expect(检([规则('deny', '*', 'rm'), 规则('allow', 'bash', 'rm -rf')]), '通配 + prefix：判不了').toEqual([])
    // 主路径不受影响：仍然能报出真正的那条
    expect(检([规则('deny', 'bash'), 规则('allow', 'bash', 'x')]).map((x) => x.完全)).toEqual([true])
  })
})

describe('遮蔽检测：部分遮蔽（被挖掉一块）', () => {
  it('★ 无前缀 allow + 同工具带前缀 deny ⇒ 报「只在……之外生效」，且**不是**完全遮蔽', () => {
    const r = 检([规则('allow', 'bash'), 规则('deny', 'bash', 'rm')])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ 序号: 1, by序号: 2, 完全: false })
    expect(r[0]!.说明, '用户会以为整个工具免问了，实际还有一段永远拒绝').toContain('并没有全免问')
  })

  it('★ 没有 deny 的裸 allow ⇒ 不报；deny 无前缀（整工具）⇒ 那是完全遮蔽不是部分', () => {
    expect(检([规则('allow', 'bash')])).toEqual([])
    expect(检([规则('allow', 'bash'), 规则('deny', 'bash')]).map((x) => x.完全)).toEqual([true])
  })
})
