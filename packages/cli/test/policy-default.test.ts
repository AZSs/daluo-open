import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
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
    : n === 'read'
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
  const 工作区 = resolve('/ws')
  const asm = await assembleDecisionContext({ builtinTools: [], cwd: 工作区, env: {}, home, quiet: true })
  assemblies.push(asm)
  return asm
}

describe('assembleDecisionContext（三入口共用的默认安全装配）', () => {
  it('挂上后 bash 凭据读（~/.ssh/id_rsa）→ deny 拒绝', async () => {
    const { ctx } = await assemble()
    // 内置危险命令硬墙 2026-12-04 已删（对表 DSH）；默认装配里仍会拒的是凭据与逃逸这两道。
    const out = await dispatchPreExecute(ctx, { toolCallId: 'c', toolName: 'bash', input: { command: 'cat /home/u/.ssh/id_rsa' }, meta: metaOf('bash') })
    expect(out.kind).toBe('deny')
  })

  it('bash 逃逸 cwd（cd /）→ 拒绝；正常命令 → 注入 cwd + sandbox.workspace（OS 沙箱）', async () => {
    const { ctx } = await assemble()

    const escape = await dispatchPreExecute(ctx, { toolCallId: 'e', toolName: 'bash', input: { command: 'cd / && ls' }, meta: metaOf('bash') })
    expect(escape.kind).toBe('deny')

    const ok = await dispatchPreExecute(ctx, { toolCallId: 'o', toolName: 'bash', input: { command: 'echo hi' }, meta: metaOf('bash') })
    const input = (ok.kind === 'allow' ? ok.input : {}) as { cwd?: string; sandbox?: { workspace?: string } }
    expect(input.cwd).toBe(resolve('/ws'))
    expect(input.sandbox).toEqual({ workspace: resolve('/ws') }) // darwin sandbox-exec 激活键
  })

  it('read 逃逸 cwd 外 → 问（刀60：读跨根改成问一句；无通道的入口仍 fail-safe 拒）', async () => {
    const { ctx } = await assemble()
    const out = await dispatchPreExecute(ctx, { toolCallId: 'r', toolName: 'read', input: { path: '/etc/passwd' }, meta: metaOf('read') })
    // 这条守的是「决策点认路径、不一声不响偷读」——`/etc/passwd` 不是凭据类，故从硬拒降成问；
    // 若这条路自己没接确认通道，`resolvePermissionAsk` 的 fail-safe 会把 ask 落成拒（那条判据在 core）。
    expect(out.kind).toBe('ask')
  })

  it('条目面如实：注册表在最先、policy 随后、没给 llm/probe 就不挂 guardian/diag、没有配置文件就没有用户插件', async () => {
    const asm = await assemble()
    // 顺序是语义：注册表最早（插件 inject 它）、policy 在用户插件之后（waterfall 短路，见 spec/plugin-system.md 决策 8）。
    // `doom-loop`（刀63）不需要 LLM 也不需要 probe ⇒ 缺省就挂（循环与风险无关，只读工具的重复也要拦）
    expect(asm.entries.map((e) => e.id)).toEqual(['plugin-ui', 'plugin-tools', 'plugin-page', 'policy', 'doom-loop'])
    expect(asm.audit).toEqual([
      { id: 'plugin-ui', source: '(inline)', state: 'active' },
      { id: 'plugin-tools', source: '(inline)', state: 'active' },
      { id: 'plugin-page', source: '(inline)', state: 'active' },
      { id: 'policy', source: '(inline)', state: 'active' },
      { id: 'doom-loop', source: '(inline)', state: 'active' },
    ])
    expect(asm.sources).toEqual([]) // HOME 里没有 plugins.ts、/ws 里没有 daluo.plugins.ts
  })
})
