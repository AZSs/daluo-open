import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { dispatchPreExecute } from '../../src/hooks/decision-points.ts'
import { assembleDecisionContext } from '../../src/plugin/assembly.ts'
import type { DecisionAssembly } from '../../src/plugin/assembly.ts'

/**
 * **装配顺序的语义**（`spec/plugin-system.md` 决策 8）：waterfall 是**短路**链，
 * 谁先注册谁先跑，且**直接 `return` 就停链**（`packages/cordis/src/events.ts:238-246`）。
 *
 * 这组判据来自一次**真跑翻车**：2026-09-16 带插件真跑 CLI，审计明明打了「guard 已装载」，
 * bash 却照常执行——因为 policy 直接 return，注册在它之后的监听器**根本收不到事件**
 * （最小实验的证据：`被调用的 listener` 只有 `["policy"]`）。
 * 所以顺序不是风格而是语义，判据把它钉住，免得下次有人"顺手"把内置条目挪回前面。
 */

const homes: string[] = []
const assemblies: DecisionAssembly[] = []
afterEach(async () => {
  await Promise.all(assemblies.splice(0).map((a) => a.dispose()))
  while (homes.length > 0) await rm(homes.pop()!, { recursive: true, force: true })
})

const META_BASH = { readOnly: false, shell: true } as const

/**
 * 装一份**带用户插件**的决策点面：插件文件与配置文件都写在 tmp（**仓库之外**），
 * 条目里给**绝对路径** + `config`——与真跑走的是同一条路（不是进程内 `plugin` 捷径）。
 */
async function assembleWithGuard(deny: string): Promise<DecisionAssembly> {
  const dir = await mkdtemp(join(tmpdir(), 'daluo-plugin-order-'))
  homes.push(dir)
  const plugin = join(dir, 'guard.ts')
  await writeFile(
    plugin,
    `export default function (ctx, config) {
      ctx.on('tools/pre-execute', (exec, next) => {
        if (exec.toolName === config.deny) return { kind: 'deny', reason: 'plugin 拒了 ' + config.deny }
        return next()   // **放行必须 next()**：直接 return 会让 policy 收不到这次调用
      })
    }
`,
  )
  const configFile = join(dir, 'plugins.ts')
  await writeFile(configFile, `export default [{ id: 'guard', name: ${JSON.stringify(plugin)}, config: { deny: ${JSON.stringify(deny)} } }]\n`)

  const asm = await assembleDecisionContext({
    builtinTools: [],
    cwd: resolve('/ws'),
    env: { DALUO_PLUGINS_FILE: configFile },
    home: dir,
    quiet: true,
  })
  assemblies.push(asm)
  return asm
}

describe('装配层暴露的 policy（技能插值执行器的唯一判据来源）', () => {
  it('policy 可独立判定：凭据读 deny、普通命令 allow（与插件链同一份配置）', async () => {
    const asm = await assembleWithGuard('write') // 不拦 bash
    const 危 = asm.policy({ toolCallId: 'c', toolName: 'bash', input: { command: 'cat /home/u/.ssh/id_rsa' }, meta: META_BASH, 工作目录: '/' })
    expect(危.kind).toBe('deny')
    const 好 = asm.policy({ toolCallId: 'c2', toolName: 'bash', input: { command: 'git diff --stat' }, meta: META_BASH, 工作目录: '/ws' })
    expect(好.kind).toBe('allow')
  })
})

describe('装配顺序 = 语义（waterfall 短路）', () => {
  it('★ 用户插件在 policy 之前：它的 deny 生效（真跑翻车的那条）', async () => {
    const asm = await assembleWithGuard('bash')
    expect(asm.entries.map((e) => e.id)).toEqual(['plugin-ui', 'plugin-tools', 'plugin-page', 'guard', 'policy', 'doom-loop']) // 顺序本身也钉住（两个注册表最先）
    const out = await dispatchPreExecute(asm.ctx, { toolCallId: 'c', toolName: 'bash', input: { command: 'echo x' }, meta: META_BASH })
    expect(out).toMatchObject({ kind: 'deny' })
  })

  it('★ 用户插件放行（next()）时 policy 照样收紧：逃逸仍被拒、正常命令拿到 cwd 注入', async () => {
    const asm = await assembleWithGuard('write') // 不拦 bash
    const escape = await dispatchPreExecute(asm.ctx, { toolCallId: 'e', toolName: 'bash', input: { command: 'cd / && ls' }, meta: META_BASH })
    expect(escape.kind).toBe('deny') // policy 仍在链上（next() 把链交给了它）
    const ok = await dispatchPreExecute(asm.ctx, { toolCallId: 'o', toolName: 'bash', input: { command: 'echo hi' }, meta: META_BASH })
    expect(ok).toMatchObject({ kind: 'allow' })
    expect((ok as { input: { cwd?: string } }).input.cwd).toBe(resolve('/ws'))
  })

  it('已知语义（钉子）：注册在「直接 return」的 listener **之后**的监听器收不到事件', async () => {
    const ctx = new Context()
    const seen: string[] = []
    ctx.on('tools/pre-execute', () => {
      seen.push('decider')
      return { kind: 'allow', input: {} } // 直接 return ⇒ 停链（createPolicy 的形状）
    })
    ctx.on('tools/pre-execute', () => {
      seen.push('after')
      return { kind: 'deny', reason: '不该被调用' }
    })
    await dispatchPreExecute(ctx, { toolCallId: 'x', toolName: 'bash', input: {} })
    expect(seen).toEqual(['decider'])
  })
})
