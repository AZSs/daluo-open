import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { assembleDecisionContext, dispatchPreExecute, type DecisionAssembly, type ToolMetadata } from '@daluo/core'

/**
 * 默认安全装配（spec/policy.md + sandbox.md）**经同源入口**（spec/plugin-system.md 决策 6）。
 *
 * 这个文件原来是 `applyDefaultPolicy`（cli-shared 里的手写挂载）的判据；收编之后
 * **判据不变、入口变了**——它现在跑的就是 CLI / server / MCP 三处共用的 `assembleDecisionContext`，
 * 所以它同时充当「三入口同源」的**行为**证据（结构面另由 `packages/core/test/plugin/wiring.test.ts` 钉住）。
 */

const metaOf = (n: string): ToolMetadata | undefined =>
  n === 'bash'
    ? { readOnly: false, shell: true }
    : n === 'read_file'
      ? { readOnly: true, pathScoped: true, fileAccess: { op: 'read' } }
      : undefined

const homes: string[] = []
const assemblies: DecisionAssembly[] = []
afterEach(async () => {
  await Promise.all(assemblies.splice(0).map((a) => a.dispose()))
  while (homes.length > 0) await rm(homes.pop()!, { recursive: true, force: true })
})

/** 装一份决策点面：cwd 用 `/ws`（假路径，策略只做字符串判定），HOME 隔离（不碰用户真实配置）。 */
async function assemble(): Promise<DecisionAssembly> {
  const home = await mkdtemp(join(tmpdir(), 'daluo-cli-plugins-'))
  homes.push(home)
  const asm = await assembleDecisionContext({ builtinTools: [], cwd: '/ws', env: {}, home, quiet: true })
  assemblies.push(asm)
  return asm
}

describe('assembleDecisionContext（三入口共用的默认安全装配）', () => {
  it('挂上后 bash 危险命令（rm -rf /）→ deny 拒绝', async () => {
    const { ctx } = await assemble()
    const out = dispatchPreExecute(ctx, { toolCallId: 'c', toolName: 'bash', input: { command: 'rm -rf /' }, meta: metaOf('bash') })
    expect(out.kind).toBe('deny')
  })

  it('bash 逃逸 cwd（cd /）→ 拒绝；正常命令 → 注入 cwd + sandbox.workspace（OS 沙箱）', async () => {
    const { ctx } = await assemble()

    const escape = dispatchPreExecute(ctx, { toolCallId: 'e', toolName: 'bash', input: { command: 'cd / && ls' }, meta: metaOf('bash') })
    expect(escape.kind).toBe('deny')

    const ok = dispatchPreExecute(ctx, { toolCallId: 'o', toolName: 'bash', input: { command: 'echo hi' }, meta: metaOf('bash') })
    const input = (ok.kind === 'allow' ? ok.input : {}) as { cwd?: string; sandbox?: { workspace?: string } }
    expect(input.cwd).toBe('/ws')
    expect(input.sandbox).toEqual({ workspace: '/ws' }) // darwin sandbox-exec 激活键
  })

  it('read_file 逃逸 cwd 外 → 拒绝（白名单生效）', async () => {
    const { ctx } = await assemble()
    const out = dispatchPreExecute(ctx, { toolCallId: 'r', toolName: 'read_file', input: { path: '/etc/passwd' }, meta: metaOf('read_file') })
    expect(out.kind).toBe('deny')
  })

  it('条目面如实：注册表在最先、policy 随后、没给 llm/probe 就不挂 guardian/diag、没有配置文件就没有用户插件', async () => {
    const asm = await assemble()
    // 顺序是语义：注册表最早（插件 inject 它）、policy 在用户插件之后（waterfall 短路，见 spec/plugin-system.md 决策 8）
    expect(asm.entries.map((e) => e.id)).toEqual(['plugin-ui', 'plugin-tools', 'policy'])
    expect(asm.audit).toEqual([
      { id: 'plugin-ui', source: '(inline)', state: 'active' },
      { id: 'plugin-tools', source: '(inline)', state: 'active' },
      { id: 'policy', source: '(inline)', state: 'active' },
    ])
    expect(asm.sources).toEqual([]) // HOME 里没有 plugins.ts、/ws 里没有 daluo.plugins.ts
  })
})
