import { describe, expect, it } from 'vitest'

import { 有可用POSIX壳 } from '../helpers/posix-shell.ts'

import { Context } from '@daluo/cordis'
import { createPolicy } from '../../src/agent/policy.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import type { PermissionAnswer, PermissionRequest } from '../../src/session/ask-channel.ts'

/**
 * 改后批准（`modify`）——`spec/permission-response.md` 决策 2。
 *
 * 真跑 `executeCall` + `bash`（**不由人驱动**，所以每条都在判「机械性质」）。
 * 三条要害，每条一条判据：①改写后的输入**必须重过 policy**；②重检**仍是 ask ⇒ 再问**；
 * ③改写输入**先过 schema**；另加「有界」（我们比参考多的一条，见 spec 的差异说明）。
 */

/** 与实现同值：`MAX_MODIFY_ROUNDS`（判据要能钉住它——改这个数就该有判据红）。 */
const MAX_MODIFY_ROUNDS = 3

/** 记录每轮请求的应答桩：`应答` 按轮次给答案。 */
function 通道(应答: (req: PermissionRequest, 轮: number) => PermissionAnswer): {
  问到: PermissionRequest[]
  fn: (req: PermissionRequest) => Promise<PermissionAnswer>
} {
  const 问到: PermissionRequest[] = []
  return {
    问到,
    fn: async (req) => {
      问到.push(req)
      return 应答(req, 问到.length - 1)
    },
  }
}

/** 真跑一次 bash 调用（policy 用缺省的封禁规则 + 给定的 ask 命令）。 */
async function 跑(
  command: string,
  通道fn: (req: PermissionRequest) => Promise<PermissionAnswer>,
  askCommands: string[],
): Promise<{ out: unknown; 问到: PermissionRequest[] }> {
  const 问到: PermissionRequest[] = []
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({
    cwd: process.cwd(),
    enableBashSandbox: false,
    ask: { commands: askCommands },
  }))
  const registry = new ToolRegistry()
  registry.register(bashTool)
  const out = await executeCall(
    decision, registry,
    { toolCallId: 'c1', toolName: 'bash', input: { command } },
    new Set(), new Map(),
    undefined, // askUser（布尔旧路）——本组判据走结构化通道
    false, undefined, undefined, undefined, undefined,
    async (req) => { 问到.push(req); return 通道fn(req) },
  )
  return { out: out.output, 问到 }
}

describe('改后批准（modify）：吃透「改写后的输入」这条边界', () => {
  it('★ 改写后的输入**必须重过 policy**：改成命中封禁规则 ⇒ 拒，且不执行', async () => {
    // 样本用**凭据短名单**（`~/.ssh/id_rsa` 一类）：它是删掉内置危险命令硬墙之后仍在的 deny，
    // 且万一「重过 policy」坏了也不会真删东西（旧样本 `rm -rf /` 在硬墙删除后会**真执行**）。
    const c = 通道(() => ({ kind: 'modify', input: { command: 'cat /home/u/.ssh/id_rsa' } }))
    const { out } = await 跑('echo alpha', c.fn, ['echo alpha'])
    // 参考 `permission-flow.ts:240-255` 的原文：「修改后的输入不能沿用修改前的权限结果」——
    // 用户一次「批准」不许把自己/agent 送过封禁规则。
    expect(JSON.stringify(out)).toContain('改后的输入命中策略拒绝')
    expect(JSON.stringify(out)).toContain('凭据')
  })

  it.skipIf(!有可用POSIX壳()) ('★ 重检**仍是 ask** ⇒ 再问一轮（不是「改了就放」）；最终用**改写后的命令**真执行', async () => {
    const c = 通道((_, 轮) => (轮 === 0
      ? { kind: 'modify', input: { command: 'echo 第二' } } // 改写后仍命中 ask（两条都在 ask.commands 里）
      : { kind: 'allow' }))
    const { out, 问到 } = await 跑('echo alpha', c.fn, ['echo alpha', 'echo 第二'])
    expect(问到.length).toBe(2) // 两轮：改完还得再问
    expect(问到[1]!.question).toContain('echo 第二') // 第二轮的提问针对**改写后**的命令
    expect(JSON.stringify(out)).toContain('第二') // 真跑的是改写后的那条
  })

  it('★ 改写输入**先过 schema**：不合 schema ⇒ 拒，且与「模型参数错」可区分', async () => {
    const c = 通道(() => ({ kind: 'modify', input: 'not-an-object' }))
    const { out } = await 跑('echo alpha', c.fn, ['echo alpha'])
    expect(JSON.stringify(out)).toContain('改后批准的输入不合法')
  })

  it('★ 有界：连续改写最多 MAX_MODIFY_ROUNDS 轮，到顶即拒（不无限问、也不放行）', async () => {
    const c = 通道(() => ({ kind: 'modify', input: { command: 'echo 第二' } }))
    const { out, 问到 } = await 跑('echo alpha', c.fn, ['echo alpha', 'echo 第二'])
    expect(JSON.stringify(out)).toContain(`超过上限（${MAX_MODIFY_ROUNDS}）`)
    expect(问到.length).toBe(MAX_MODIFY_ROUNDS) // 上限判在问之前：不白问一次注定失败的确认
  })

  it('拒绝（deny）与「无通道 fail-safe」两条路照旧（不因新增了 modify 而松动）', async () => {
    const c = 通道(() => ({ kind: 'deny' }))
    const { out } = await 跑('echo alpha', c.fn, ['echo alpha'])
    expect(JSON.stringify(out)).toContain('用户拒绝')

    // 两条通道都不给 ⇒ fail-safe deny（既有判据的性质，这里用结构化这一侧再钉一次）
    const decision = new Context()
    decision.on('tools/pre-execute', createPolicy({ cwd: process.cwd(), ask: { commands: ['echo alpha'] } }))
    const registry = new ToolRegistry()
    registry.register(bashTool)
    const 无通道 = await executeCall(
      decision, registry,
      { toolCallId: 'c1', toolName: 'bash', input: { command: 'echo alpha' } },
      new Set(), new Map(),
    )
    expect(JSON.stringify(无通道.output)).toContain('无交互通道')
  })

  it('★ 请求方给的选项真的传到了通道（选项由请求方给出，不由呈现方猜）', async () => {
    const c = 通道(() => ({ kind: 'deny' }))
    const { 问到 } = await 跑('echo alpha', c.fn, ['echo alpha'])
    const ids = 问到[0]!.options.map((o) => o.optionId)
    expect(ids).toEqual(['allow-once', 'allow-session', 'modify', 'deny']) // bash 是 shell 工具 ⇒ 允许改写
    expect(问到[0]!.toolName).toBe('bash') // 会话授予要按工具名记账，所以它必须真的传过去
  })
})
