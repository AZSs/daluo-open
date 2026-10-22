/**
 * `/permissions`（刀69，`spec/permission-response.md` 演进「刀69」）：**看当下生效的权限规则，并撤掉一条**。
 *
 * 为什么要单独钉这些：刀67b 让规则**能写进去**（确认条上点一下），但写进去之后在终端里看不见、也删不掉
 * ——想反悔只能去开编辑器找设置文件。「只能加不能减的权限表」迟早会变成「上次点错了，现在一直不问」。
 *
 * 这一层判的是**壳**：摆什么、序号怎么换算、回执怎么说（尤其**放宽与收紧要说反**这件事：删 `allow`
 * 是收紧、删 `deny` 是放宽，同一句「已删掉」在两种方向下后果相反）。
 * 真正动内存数组与设置文件的是装配层（`cli-shared.ts` 的 `removePermissionRule`，判据在
 * `session-setup.test.ts`）；真帧与流程在 `tui-interactive-e2e.test.ts`。
 */
import { describe, expect, it } from 'vitest'

import type { AuthorizationRow, PermissionRule, SessionGrants, 规则自证, 遮蔽 } from '@daluo/core/internal'
import { panelActions, type PanelActionDeps } from '../src/tui/panels.ts'
import { 遮蔽提示, 权限总览 } from '../src/tui/permission-panel.ts'

/** 摆几条规则（`permissionRules()` 的返回值形状）。 */
const 规则 = (): PermissionRule[] => [
  { action: 'allow', tool: 'bash', prefix: 'npm test' },
  { action: 'deny', tool: 'bash', prefix: 'rm -rf' },
  { action: 'allow', tool: 'read_file', prefix: '/Users/me/src/other' },
]

/** 一条账本行（`SessionGrants.list()` 的形状；只填本命令用得到的字段）。 */
function 授予行(工具: string, at: string): AuthorizationRow {
  return {
    key: `tool:${工具}`, target: { kind: 'tool', name: 工具 }, description: `本会话内 ${工具} 的权限确认`,
    allowed: true, basis: 'allow', scope: 'session', at, from: 'ledger',
  }
}

/**
 * 只喂 `/permissions` 用得到的那几个依赖，其余给空壳（`panelActions` 只定义闭包，不立即调用它们）。
 * 这样这一层不必为了测一条命令去造一整份会话装配。
 */
function 造面板(输入: {
  规则?: PermissionRule[]
  自证?: 规则自证[]
  遮蔽?: 遮蔽[]
  授予?: AuthorizationRow[]
  删?: (序号: number) => Promise<{ 移除: PermissionRule; 文件: string }>
  撤?: (工具: string) => boolean
} = {}) {
  const 吐字: string[] = []
  const 删过: number[] = []
  const 撤过: string[] = []
  const 规则表 = 输入.规则 ?? 规则()
  const 自证表 = 输入.自证 ?? []
  const 授予表 = 输入.授予 ?? []
  const 面板 = panelActions({
    pour: (text: string) => 吐字.push(text),
    permissionRules: () => 规则表,
    // 自证（P1-04）：壳只负责把它逐条附在规则后面，判定在 core。缺了这一项 `/permissions` 直接抛
    //（`as unknown as` 那道强转挡不住运行时——所以这里**必须显式给**，不能靠类型兜住）
    permissionProofs: () => 自证表,
    permissionShadows: () => 输入.遮蔽 ?? [],
    removePermissionRule: 输入.删 ?? (async (序号: number) => {
      删过.push(序号)
      return { 移除: 规则表[序号]!, 文件: '/home/me/.config/daluo/settings.json' }
    }),
    sessionGrants: {
      revoke: (工具: string) => { 撤过.push(工具); return 输入.撤?.(工具) ?? true },
      // 账本那一面本命令不用（只读 `list`），给个最小实现即可
      list: () => 授予表,
    } as unknown as SessionGrants,
  } as unknown as PanelActionDeps<{ logFile: string; title: string }>)
  return { 面板, 吐字, 删过, 撤过, 文字: () => 吐字.join('\n') }
}

describe('/permissions（刀69）：看现在什么不被问', () => {
  it('★ 不带参数：设置里的规则逐条编号 + 本会话授予（含时刻），两组的寿命分开说', () => {
    const { 面板, 文字 } = 造面板({ 授予: [授予行('read_file', '2026-10-20T09:31:02.000Z')] })
    面板.permissions('')
    const 屏 = 文字()
    expect(屏, '★ 跨会话那一组：编号 + `规则描述` 的形状').toContain('1. allow bash ← npm test')
    expect(屏).toContain('2. deny bash ← rm -rf')
    expect(屏, '三档都在（不截断）').toContain('3. allow read_file ← /Users/me/src/other')
    expect(屏, '★ 删的用法就在这一组标题上（不必去查帮助）').toContain('/permissions rm <序号>')
    expect(屏, '★ 本会话那一组：工具名 + 批的时刻').toContain('read_file（09:31:02 批的）')
    expect(屏, '两组寿命不同，必须分开写').toContain('重启即消失')
    expect(屏, '可读根不是「什么不问」，别混进来').toContain('/allow-dir')
  })

  it('★ 规则被别的规则覆盖 ⇒ 逐条带序号摆出来（此前「我写了 allow 为什么还问」没人回答）', () => {
    const { 面板, 文字 } = 造面板({
      遮蔽: [
        {
          rule: { action: 'allow', tool: 'bash', prefix: 'rm -rf' },
          序号: 3,
          by: { action: 'deny', tool: 'bash', prefix: 'rm' },
          by序号: 2,
          完全: true,
          说明: '被 #2（deny bash ← rm）整个覆盖 —— deny 优先（与书写顺序无关），这条永远不会生效',
        },
        {
          rule: { action: 'allow', tool: 'write_file' },
          序号: 4,
          by: { action: 'deny', tool: 'write_file', prefix: '/etc' },
          by序号: 1,
          完全: false,
          说明: '只在 #1（deny write_file ← /etc）之外生效 —— 那一段永远走拒绝',
        },
      ],
    })
    面板.permissions('')
    const 屏 = 文字()
    expect(屏, '★ 先说清有几条（不是一条一句流水账）').toContain('⚠ 2 条规则被别的规则覆盖')
    expect(屏, '★ 逐条：序号 + 规则本身 + 被谁覆盖').toContain('#3 allow bash ← rm -rf：被 #2（deny bash ← rm）整个覆盖')
    expect(屏, '部分遮蔽也要说（「这个工具没全免问」）').toContain('#4 allow write_file：只在 #1')
    expect(屏, '序号与 `rm <序号>` 同一套编号，照着就能删').toContain('/permissions rm <序号>')
  })

  it('没有遮蔽 ⇒ 一个字都不多说（不摆一个空的 ⚠ 段）', () => {
    const { 面板, 文字 } = 造面板()
    面板.permissions('')
    expect(文字()).not.toContain('被别的规则覆盖')
  })

  it('★ 起手提示只报**完全遮蔽**：部分遮蔽进面板看，不该每次启动都拦一句', () => {
    const 完全: import('@daluo/core/internal').遮蔽 = {
      rule: { action: 'allow', tool: 'bash', prefix: 'rm -rf' }, 序号: 2,
      by: { action: 'deny', tool: 'bash', prefix: 'rm' }, by序号: 1, 完全: true,
      说明: '被 #1（deny bash ← rm）整个覆盖 —— deny 优先（与书写顺序无关），这条永远不会生效',
    }
    const 部分 = { ...完全, 序号: 3, 完全: false, 说明: '只在 #1（deny bash ← rm）之外生效 —— 那一段永远走拒绝' }
    const 句 = 遮蔽提示([完全])
    expect(句, '★ 说清「永远不会生效」并指路').toContain('1 条永远不会生效')
    expect(句).toContain('/permissions')
    expect(遮蔽提示([部分]), '只有部分遮蔽 ⇒ 不起手提示').toBeUndefined()
    expect(遮蔽提示([])).toBeUndefined()
    // 多条时只说第一条 + 余量（起手一句话，不是清单）
    const 句2 = 遮蔽提示([完全, { ...完全, 序号: 4, by序号: 2 }])
    expect(句2).toContain('2 条永远不会生效')
    expect(句2).toContain('还有 1 条')
  })

  it('空态说清「没有额外放行」并给出加/删两条路（一片空白看起来像没查到）', () => {
    const { 面板, 文字 } = 造面板({ 规则: [], 授予: [] })
    面板.permissions('')
    expect(文字()).toContain('没有任何额外放行')
    expect(文字(), '★ 要告诉用户怎么加一条').toContain('总是允许（写进设置）')
    expect(文字()).toContain('/permissions rm <序号>')
  })

  it('★ `rm 2`：换算成下标 1 交给装配层，回执说清删了哪条', async () => {
    const { 面板, 文字, 删过 } = 造面板()
    面板.permissions('rm 2')
    expect(删过, '用户看到的是 1-based 号，装配层收的是下标').toEqual([1])
    await new Promise((r) => setTimeout(r, 0))
    expect(文字()).toContain('已删掉第 2 条：deny bash ← rm -rf')
  })

  it('★ 删的是 allow ⇒ 回执说「之后会重新问你」并给出设置落点', async () => {
    const { 面板, 文字 } = 造面板()
    面板.permissions('rm 3')
    await new Promise((r) => setTimeout(r, 0))
    const 屏 = 文字()
    expect(屏, '★ allow 被删 = 收紧').toContain('之后这类调用会重新问你')
    expect(屏, '落点要可追溯').toContain('settings.json')
  })

  it('★ 删的是 deny ⇒ 回执必须说「放宽」（同一句「已删掉」在两种方向下后果相反）', async () => {
    const { 面板, 吐字 } = 造面板()
    面板.permissions('rm 2')
    await new Promise((r) => setTimeout(r, 0))
    const 屏 = 吐字.join('\n')
    expect(屏, '★ deny 一删就是放宽').toContain('⚠ 删掉的是一条 deny（放宽）')
    expect(屏).toContain('走到确认')
  })

  it('序号越界 / 不是数字：不调装配层，回一句带范围的用法', () => {
    const 越界 = 造面板()
    越界.面板.permissions('rm 9')
    expect(越界.删过, '越界不许动装配层').toEqual([])
    expect(越界.文字()).toContain('1–3')

    const 非数字 = 造面板()
    非数字.面板.permissions('rm abc')
    expect(非数字.删过).toEqual([])
    expect(非数字.文字()).toContain('用法：/permissions rm <序号>')

    const 零 = 造面板()
    零.面板.permissions('rm 0')
    expect(零.删过, '序号从 1 起').toEqual([])
  })

  it('被删的规则本来就没有（空表）时说「没有可删的」，不说「越界」', () => {
    const { 面板, 文字 } = 造面板({ 规则: [] })
    面板.permissions('rm 1')
    expect(文字()).toContain('没有设置里的权限规则可删')
  })

  it('★ 删失败：回执带错误原文并**明说那条仍在生效**（不是静默当成功）', async () => {
    const { 面板, 吐字 } = 造面板({
      删: async () => { throw new Error('EACCES: permission denied') },
    })
    面板.permissions('rm 1')
    await new Promise((r) => setTimeout(r, 0))
    const 屏 = 吐字.join('\n')
    expect(屏).toContain('没删成')
    expect(屏, '错误原文要转述').toContain('EACCES')
    expect(屏, '★ 用户必须知道它还在生效').toContain('仍在生效')
  })

  it('★ `revoke <工具>`：撤本会话授予，回执说下一次会重新问、设置里的规则不受影响', () => {
    const { 面板, 文字, 撤过 } = 造面板({ 授予: [授予行('read_file', '2026-10-20T09:31:02.000Z')] })
    面板.permissions('revoke read_file')
    expect(撤过).toEqual(['read_file'])
    expect(文字()).toContain('已撤销本会话对 read_file 的授予')
    expect(文字(), '★ 会话授予与持久规则是两件事，别让用户以为删了设置').toContain('设置里的规则不受影响')
  })

  it('撤一个没授予过的 ⇒ 如实说「没有授予过」，不假装撤掉了', () => {
    const { 面板, 文字 } = 造面板({ 撤: () => false })
    面板.permissions('revoke bash')
    expect(文字()).toContain('本会话没有授予过 bash')
  })

  it('缺参数 / 认不出的子命令 ⇒ 回用法（不打进消息区当成功）', () => {
    const 缺工具 = 造面板()
    缺工具.面板.permissions('revoke')
    expect(缺工具.文字()).toContain('用法：/permissions revoke <工具名>')

    const 乱打 = 造面板()
    乱打.面板.permissions('blah')
    expect(乱打.文字()).toContain('用法：/permissions | /permissions rm <序号>')
  })
})

/**
 * 规则自证（`P1-04`）：`/permissions` 要把每条规则的样例结论**摆在规则那一行上**。
 *
 * 为什么摆在总览里而不是只在 spec 里：样例是用户自己写进设置的意图声明，
 * 它有没有被规则行为满足，只有在这个「我现在的权限长什么样」的屏上才看得见。
 */
describe('/permissions 的规则自证（P1-04）', () => {
  /** 直接造自证结果（判定本身在 core 判据里钉，这里只钉壳怎么摆）。 */
  const 证 = (rule: PermissionRule, 应当命中: boolean, 实际命中: boolean): 规则自证 => ({
    rule,
    results: [{ sample: 'npm publish', 应当命中, 实际命中 }],
  })

  it('★ 写了 examples 的规则逐行附结论；没写的那条不附（别把有信息的行埋掉）', () => {
    const 带样例: PermissionRule = {
      action: 'allow', tool: 'bash', prefix: 'npm test',
      examples: { match: ['npm test'], notMatch: ['npm publish'] },
    }
    const 无样例: PermissionRule = { action: 'deny', tool: 'web_fetch' }
    const { 面板, 文字 } = 造面板({
      规则: [带样例, 无样例],
      自证: [证(带样例, false, false), 证(无样例, false, false)],
    })
    面板.permissions('')
    const 屏 = 文字()
    expect(屏, '★ 结论就挂在规则那一行上').toContain('1. allow bash ← npm test · 自证 1/1')
    expect(屏, '★ 没写样例的规则不附注（否则真正要看的那行被噪声埋掉）').not.toContain('deny web_fetch ·')
  })

  it('★ 自证失败：既在行上点名哪条样例，也在末尾给一行汇总', () => {
    const 宽了: PermissionRule = {
      action: 'allow', tool: 'bash', prefix: 'npm',
      examples: { match: ['npm test'], notMatch: ['npm publish'] },
    }
    const { 面板, 文字 } = 造面板({ 规则: [宽了], 自证: [证(宽了, false, true)] })
    面板.permissions('')
    const 屏 = 文字()
    expect(屏).toContain('· 自证失败：反例「npm publish」被命中')
    expect(屏, '★ 汇总行要说清两种可能：规则写宽了，或样例写错了').toContain('1 条规则自证失败')
  })

  it('全部通过 ⇔ 不出现失败汇总（正控：否则「永远报失败」也算绿）', () => {
    const 好: PermissionRule = {
      action: 'allow', tool: 'bash', prefix: 'npm test',
      examples: { match: ['npm test'], notMatch: ['npm publish'] },
    }
    const { 面板, 文字 } = 造面板({ 规则: [好], 自证: [证(好, false, false)] })
    面板.permissions('')
    expect(文字()).not.toContain('自证失败')
  })
})
