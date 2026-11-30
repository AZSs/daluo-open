import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { executeCall, mod工具拒绝 } from '../../src/agent/tool-dispatch.ts'
import { MODS_SERVICE } from '../../src/mods/manager.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * **mods `tool.call` 钩子**（`X-03`，spec 决策 10 / AC-16）：在执行前观察，只允许 `deny`（更严格），
 * 不允许改 input / 替策略放行。
 */
function registryOf(...tools: Tool[]): ToolRegistry {
  const r = new ToolRegistry()
  for (const t of tools) r.register(t)
  return r
}

function 回显(执行: () => void): Tool {
  return {
    name: 'echo',
    readOnly: true,
    description: 'echo',
    parameters: { type: 'object', properties: {}, required: [] },
    run: async (input) => { 执行(); return { kind: 'success', output: input } },
  }
}

describe('mods tool.call', () => {
  it('[AC-16] ★ 钩子收到 toolName/input；返回 {deny} 时工具不执行', async () => {
    const 调用: { 名: string; payload: unknown }[] = []
    const decision = new Context()
    decision.provide(MODS_SERVICE, {
      钩子: (名: string, payload?: unknown) => {
        调用.push({ 名, payload })
        return [{ id: 'm', 结果s: [{ deny: '这个工具今天不许用' }] }]
      },
    })
    let 跑了 = false
    const out = await executeCall(
      decision, registryOf(回显(() => { 跑了 = true })),
      { toolCallId: 'c1', toolName: 'echo', input: { x: 1 } }, new Set(), new Map(),
    )
    expect(跑了, 'deny 之后不该执行').toBe(false)
    expect(JSON.stringify(out.output)).toContain('这个工具今天不许用')
    expect(调用[0]?.名).toBe('tool.call')
    expect(调用[0]?.payload).toMatchObject({ toolName: 'echo', input: { x: 1 } })
  })

  it('[AC-16] ★ 没有 deny 时正常执行（观察不改行为）', async () => {
    const decision = new Context()
    decision.provide(MODS_SERVICE, { 钩子: () => [{ id: 'm', 结果s: [{}] }] })
    let 跑了 = false
    const out = await executeCall(
      decision, registryOf(回显(() => { 跑了 = true })),
      { toolCallId: 'c1', toolName: 'echo', input: { x: 1 } }, new Set(), new Map(),
    )
    expect(跑了).toBe(true)
    expect(JSON.stringify(out.output)).not.toContain('不许用')
  })

  it('★ 钩子列表里只有带 deny 的对象才算拒绝', () => {
    expect(mod工具拒绝([{ 结果s: [{}] }, { 结果s: [{ deny: 'x' }] }])).toBe('x')
    expect(mod工具拒绝([{ 结果s: [] }, { 错误: '坏了' }])).toBeUndefined()
  })
})
