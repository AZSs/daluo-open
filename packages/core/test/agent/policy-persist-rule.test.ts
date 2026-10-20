import { describe, expect, it } from 'vitest'

import { createPolicy, type PolicyConfig } from '../../src/agent/policy.ts'
import type { PermissionOption } from '../../src/agent/permission-options.ts'
import type { ToolPreExecution } from '../../src/hooks/decision-points.ts'
import type { ToolMetadata } from '../../src/agent/tool.ts'

/**
 * 「总是允许（写进设置）」那条**规则**由 policy 算（`spec/permission-response.md` 演进「刀67b」）。
 *
 * 这一层要锁死两件事：
 * ① **规则的范围就是用户点的那件事**：bash 是**整条命令**的 token 前缀（不是首词 program——
 *    按首词写等于顺手放开整个解释器/包管理器），跨根读是**该文件所在目录**（不是单文件——
 *    模型读兄弟仓从来不止一份文件，按文件写等于「每份批一次」，按钮里的「总是」就是假的）；
 * ② **能落盘才给这一档**：`可持久化规则` 是**装配声明**（`server` 那条路不声明 ⇒ 屏幕上一个
 *    点了没用的按钮都不会出现）。
 */

const cwd = '/home/user/work'

const metaOf: Record<string, ToolMetadata> = {
  read_file: { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } },
  write_file: { readOnly: false, pathScoped: true, fileAccess: { op: 'write' } },
  bash: { readOnly: false, shell: true },
}

function call(toolName: string, input: Record<string, unknown>): ToolPreExecution {
  return { toolCallId: 'c1', toolName, input, meta: metaOf[toolName] }
}

const 政策 = (extra: Partial<PolicyConfig> = {}) =>
  // `read-only` 档：bash 的非白名单命令一律 ask（判据要的就是那条 ask 上的选项表）
  createPolicy({ cwd, enableBashSandbox: false, profile: 'read-only', ...extra })

/** 从 ask 结果里取选项（非 ask ⇒ 空数组，判据里自己断言 kind）。 */
function 选项(out: ReturnType<ReturnType<typeof 政策>>): readonly PermissionOption[] {
  return out.kind === 'ask' ? out.options ?? [] : []
}

function 持久档(out: ReturnType<ReturnType<typeof 政策>>) {
  return 选项(out).find((o) => o.optionId === 'allow-persist')
}

describe('allow-persist 的规则：bash 用整条命令、跨根读用目录', () => {
  it('★ bash 档位 ask ⇒ 规则 = 整条命令的 token 前缀（不是首词 program）', () => {
    const 命令 = 'npm test -- --watch'
    const 结果 = 政策({ 可持久化规则: true })(call('bash', { command: 命令 }))
    expect(结果.kind).toBe('ask')
    const 档 = 持久档(结果)
    expect(档, '这一档要在屏上').toBeDefined()
    expect(档?.effect).toEqual({ kind: 'allow-persist', rule: { action: 'allow', tool: 'bash', prefix: 命令 } })
  })

  it('★ 同一 program 的另一条命令**不是**同一条规则（`npm install` 不该被 `npm test` 那次批准带过）', () => {
    const a = 持久档(政策({ 可持久化规则: true })(call('bash', { command: 'npm test' })))
    const b = 持久档(政策({ 可持久化规则: true })(call('bash', { command: 'npm install left-pad' })))
    expect(a?.effect.kind === 'allow-persist' && a.effect.rule.prefix).toBe('npm test')
    expect(b?.effect.kind === 'allow-persist' && b.effect.rule.prefix).toBe('npm install left-pad')
  })

  it('★ 跨根读 ⇒ 规则 = 该文件**所在目录**（不是这个文件本身）', () => {
    const 结果 = 政策({ 可持久化规则: true })(call('read_file', { path: '/home/user/other-repo/src/a.ts' }))
    expect(结果.kind).toBe('ask')
    expect(持久档(结果)?.effect).toEqual({
      kind: 'allow-persist',
      rule: { action: 'allow', tool: 'read_file', prefix: '/home/user/other-repo/src' },
    })
  })

  it('★ 不声明 `可持久化规则` ⇒ 这一档**不出现**（没地方落盘就不给这个按钮）', () => {
    const 结果 = 政策()(call('bash', { command: 'npm test' }))
    expect(结果.kind).toBe('ask')
    expect(持久档(结果)).toBeUndefined()
    // 「本会话总是允许」照常在——被声明卡住的只有持久那一档
    expect(选项(结果).some((o) => o.optionId === 'allow-session')).toBe(true)
  })

  it('★ 声明了但它**没有可表达的规则**时也不出现：plan 只读约束（不可会话记忆）', () => {
    const 结果 = 政策({ 可持久化规则: true, profile: 'danger-full' })(
      call('bash', { command: 'rm -rf build' }),
    )
    // danger-full 下这条被禁命令规则拒了（硬墙），根本没有 ask——顺带钉住「拒上不能有按钮」
    expect(结果.kind).toBe('deny')
    expect(选项(结果)).toEqual([])
  })

  it('deny 硬墙（跨根写）照样没有选项可谈', () => {
    const 结果 = 政策({ 可持久化规则: true })(call('write_file', { path: '/etc/passwd', content: 'x' }))
    expect(结果.kind).toBe('deny')
    expect(选项(结果)).toEqual([])
  })
})
