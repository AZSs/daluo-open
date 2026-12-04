import { afterEach, describe, expect, it } from 'vitest'

import { createPolicy, type PolicyConfig } from '../../src/agent/policy.ts'
import { 解析权限规则, type PermissionRule } from '../../src/agent/permission-rules.ts'
import { setSandboxProbe } from '../../src/agent/tools/sandbox.ts'
import type { ToolPreExecution, PreExecuteOutcome } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/**
 * 用户权限规则表**接进 policy 之后**的两条位置纪律（`spec/permission-response.md` 演进「刀66」）。
 *
 * 纯函数的匹配语义在 `permission-rules.test.ts` 判完了。这里判的是**它插在哪**——也就是
 * 「用户规则能不能撬开硬墙」这个安全问题的答案：
 * ① `deny` 在函数最前面 ⇒ 比任何自动放行都严（含 plan 模式的只读放行）；
 * ② `allow` 只在 `问()` 收口上 ⇒ **撬不动任何 `return { kind: 'deny' }`**
 *    （禁命令 / 逃逸 / 跨根写 / 凭据短名单的拒都在 `问()` 之前 return 掉了），
 *    且声明「不可记忆」的 ask（plan 只读约束、交互式终端）机械地不受它影响。
 */

const cwd = '/home/user/work'

function metaOf(toolName: string): ToolMetadata | undefined {
  const map: Record<string, ToolMetadata> = {
    read: { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } },
    write: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } },
    bash: { readOnly: false, shell: true },
    terminal: { readOnly: false, interactiveShell: true },
    web_fetch: { readOnly: true, external: true },
  }
  return map[toolName]
}

function call(partial: Partial<ToolPreExecution> & { toolName: string }): ToolPreExecution {
  return { toolCallId: 'c1', input: {}, ...partial, meta: partial.meta ?? metaOf(partial.toolName) }
}

const 政策 = (rules: readonly PermissionRule[], extra: Partial<PolicyConfig> = {}) =>
  // `forbiddenCommands` 不传 ⇒ 空（内置子串表 2026-12-04 已删；要墙的判据自己写进 extra）
  createPolicy({ cwd, enableBashSandbox: false, profile: 'workspace', rules, ...extra })

afterEach(() => { setSandboxProbe(undefined) })

describe('deny 一侧：在最前面，比任何自动放行都严', () => {
  it('★ 命中 deny 规则 ⇒ 直接拒（理由点出是哪一条规则）', () => {
    const out = 政策([{ action: 'deny', tool: 'write' }])(call({ toolName: 'write', input: { path: `${cwd}/a.txt` } }))
    expect(out.kind).toBe('deny')
    expect(out.kind === 'deny' ? out.reason : '').toContain('命中你的权限规则')
    expect(out.kind === 'deny' ? out.reason : '').toContain('deny write')
  })

  it('★ danger-full（平时全自动）也拦得住：deny 不是「只在要问的地方生效」', () => {
    const out = 政策([{ action: 'deny', tool: 'write' }], { profile: 'danger-full' })(
      call({ toolName: 'write', input: { path: `${cwd}/a.txt` } }),
    )
    expect(out.kind).toBe('deny')
  })

  it('★ plan 模式的只读放行也被 deny 规则收紧（用户的边界比「这一轮只读」更严，没有理由放开）', () => {
    const out = 政策([{ action: 'deny', tool: 'read' }])(call({ toolName: 'read', input: { path: `${cwd}/a.txt` }, mode: 'plan' }))
    expect(out.kind).toBe('deny')
  })

  it('deny 优先级高于 allow（同一条命令两规则都命中）', () => {
    const out = 政策([
      { action: 'allow', tool: 'bash', prefix: 'npm test' },
      { action: 'deny', tool: 'bash', prefix: 'npm' },
    ])(call({ toolName: 'bash', input: { command: 'npm test' } }))
    expect(out.kind).toBe('deny')
  })
})

describe('allow 一侧：只在 `问()` 收口上，撬不动硬墙', () => {
  const 放行写 = [{ action: 'allow', tool: 'write', prefix: cwd }] as const

  it('★ 本来要问的（workspace 档的文件写）⇒ 命中规则后直接放行', () => {
    const 无 = 政策([])(call({ toolName: 'write', input: { path: `${cwd}/a.txt` } }))
    expect(无.kind, '对照：没有规则时这一档是 ask').toBe('ask')
    const out = 政策(放行写)(call({ toolName: 'write', input: { path: `${cwd}/a.txt` } }))
    expect(out.kind).toBe('allow')
  })

  it('★ 前缀粒度：规则只批 `npm test`，`npm run build` 照样问（这是「允许这一类」而不是「整个工具免问」）', () => {
    const p = 政策([{ action: 'allow', tool: 'bash', prefix: 'npm test' }])
    expect(p(call({ toolName: 'bash', input: { command: 'npm test' } })).kind).toBe('allow')
    expect(p(call({ toolName: 'bash', input: { command: 'npm run build' } })).kind).toBe('ask')
  })

  it('★ 跨根写是硬墙：allow 规则（连 prefix 都不写）撬不开它', () => {
    const out = 政策([{ action: 'allow', tool: 'write' }])(call({ toolName: 'write', input: { path: '/etc/passwd' } }))
    expect(out.kind).toBe('deny')
  })

  it('★ 禁命令是硬墙：allow 规则撬不开它（墙 = 用户配置的 forbiddenCommands）', () => {
    // 内置子串表 2026-12-04 已删；这道墙现在只能由用户自己配（`forbiddenCommands`），
    // 但它一旦存在，同样是「allow 规则撬不开」的 deny。
    const out = 政策([{ action: 'allow', tool: 'bash', prefix: 'mkfs.ext4' }], { forbiddenCommands: ['mkfs'] })(
      call({ toolName: 'bash', input: { command: 'mkfs.ext4 /dev/sda' } }))
    expect(out.kind).toBe('deny')
  })

  it('★ plan 只读约束是硬墙：plan 的 ask 声明「不可记忆」⇒ allow 规则机械地不生效', () => {
    setSandboxProbe(() => false) // 无 OS 后端 ⇒ plan 的 bash 落到 ask（而不是「放行但只读档」）
    const out = 政策([{ action: 'allow', tool: 'bash' }], { profile: 'workspace' })(
      call({ toolName: 'bash', input: { command: 'npm run build' }, mode: 'plan' }),
    )
    expect(out.kind, 'plan 只读比一条用户规则更强：这一轮用户明确要只读').toBe('ask')
  })

  it('交互式终端同理（它的 ask 也声明不可记忆：每次调用都是不同代码）', () => {
    const out = 政策([{ action: 'allow', tool: 'terminal' }])(call({ toolName: 'terminal', input: {} }))
    expect(out.kind).toBe('ask')
  })

  it('allow 规则不改写 input（与「用户点了允许一次」等价：执行侧拿到的是原样的那份）', () => {
    const 原 = { command: 'npm test' }
    const out = 政策([{ action: 'allow', tool: 'bash', prefix: 'npm test' }])(call({ toolName: 'bash', input: 原 }))
    expect(out.kind === 'allow' ? out.input : undefined).toMatchObject(原)
  })
})

describe('设置来路：脏值丢掉之后规则照常生效（fail-safe 不放大）', () => {
  it('★ 坏项丢掉、好项生效', () => {
    const rules = 解析权限规则([
      { action: 'permit', tool: 'bash' }, // 坏：action 不认识
      { action: 'allow', tool: 'bash', prefix: 'npm test' },
    ])
    const p: (e: ToolPreExecution) => PreExecuteOutcome = 政策(rules)
    expect(p(call({ toolName: 'bash', input: { command: 'npm test' } })).kind).toBe('allow')
    expect(p(call({ toolName: 'bash', input: { command: 'npm publish' } })).kind).toBe('ask')
  })

  it('整份值不是数组 ⇒ 空表（恢复缺省行为，不炸）', () => {
    const p = 政策(解析权限规则('oops'))
    expect(p(call({ toolName: 'write', input: { path: `${cwd}/a.txt` } })).kind).toBe('ask')
  })
})
