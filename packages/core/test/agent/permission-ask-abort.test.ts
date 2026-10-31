import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { createPolicy } from '../../src/agent/policy.ts'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { bashTool } from '../../src/agent/tools/bash.ts'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import type { PermissionAnswer, PermissionRequest } from '../../src/session/ask-channel.ts'

/**
 * ask 等待绑定 **run 生命周期**（2026-10-31，上游复盘 codex `a4b4082b5f`；spec/ask-channel.md 演进节）。
 *
 * 改前：`executeCall` 的 `signal` 只交给工具执行（`runToolWithDeadline`），**没进 ask 收口** ⇒
 * 程序化中止后这次确认仍挂在通道里等满 5 分钟（UI 卡片不消失、run 拿不到收口）。
 *
 * 这里钉 dispatch 侧的两条机械性质（通道侧的真相写入在 `session/ask-channel.test.ts`）：
 * ①`signal` **原样进每一次** `askPermission` 请求（宿主据此提前收口）；
 * ②dispatch **自己**与 abort 赛跑（宿主不认这个字段时也不能拖住 run）——abort 胜出 ⇒ fail-safe deny；
 * ③已 aborted ⇒ 直接 deny，**不发起询问**（询问没发生就别写一条）。
 */

async function 跑(
  command: string,
  signal: AbortSignal | undefined,
  askPermission: (req: PermissionRequest) => Promise<PermissionAnswer>,
): Promise<{ out: unknown; 问到: PermissionRequest[] }> {
  const 问到: PermissionRequest[] = []
  const decision = new Context()
  decision.on('tools/pre-execute', createPolicy({
    cwd: process.cwd(),
    enableBashSandbox: false,
    ask: { commands: [command] },
  }))
  const registry = new ToolRegistry()
  registry.register(bashTool)
  const out = await executeCall(
    decision, registry,
    { toolCallId: 'c1', toolName: 'bash', input: { command } },
    new Set(), new Map(),
    undefined, // askUser（布尔旧路）
    false,
    signal,
    undefined, undefined, undefined,
    async (req) => { 问到.push(req); return askPermission(req) }, // 12th: askPermission
  )
  return { out: out.output, 问到 }
}

describe('★ ask 收口绑定 run 中止信号（spec/ask-channel.md 演进 2026-10-31）', () => {
  it('signal 原样进每一轮 askPermission 请求（宿主可据此提前收口）', async () => {
    const ac = new AbortController()
    const { 问到 } = await 跑('echo hi', ac.signal, async () => ({ kind: 'allow' }))
    expect(问到).toHaveLength(1)
    expect(问到[0]!.signal, '请求要带 signal').toBe(ac.signal)
  })

  it('★ 等待中被中止 ⇒ dispatch 自己收口为 deny（不靠通道），且文案点名「中止」', async () => {
    const ac = new AbortController()
    // 宿主通道**故意不认 signal**（第三方实现 / TUI 自绘）：dispatch 仍不能被拖住
    let 问到了 = false
    const 等 = 跑('echo hi', ac.signal, () => {
      问到了 = true
      return new Promise<PermissionAnswer>(() => {})
    })
    for (let i = 0; i < 200 && !问到了; i += 1) await new Promise((r) => setTimeout(r, 5))
    expect(问到了, '询问要先发出来').toBe(true)
    const 起 = Date.now()
    ac.abort()
    const { out } = await 等
    expect(Date.now() - 起, '不许等满 5 分钟').toBeLessThan(1_000)
    const text = JSON.stringify(out)
    expect(text).toContain('权限拒绝')
    expect(text).toMatch(/中止|abort/iu)
  })

  it('★ 已 aborted ⇒ 不发起询问（askPermission 0 次），直接 deny', async () => {
    const ac = new AbortController()
    ac.abort()
    let 次 = 0
    const { out, 问到 } = await 跑('echo hi', ac.signal, async () => { 次 += 1; return { kind: 'allow' } })
    expect(次, '已中止就别问').toBe(0)
    expect(问到).toHaveLength(0)
    expect(JSON.stringify(out)).toContain('权限拒绝')
    expect(JSON.stringify(out)).toMatch(/中止|abort/iu)
  })
})
