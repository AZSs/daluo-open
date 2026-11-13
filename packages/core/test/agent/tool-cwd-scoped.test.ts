import { describe, expect, it } from 'vitest'

import { Context } from '@daluo/cordis'
import { ToolRegistry } from '../../src/agent/tool-registry.ts'
import { executeCall } from '../../src/agent/tool-dispatch.ts'
import type { Tool } from '../../src/agent/tool.ts'

/**
 * `Tool.cwdScoped`（`spec/external-subagent.md`）：**每次调用告诉插件工具「在哪个目录跑」**。
 *
 * 为什么需要它：`shell` 类由 policy 在 pre-execute 里改 input、`pathScoped` 类从自己的参数里取路径，
 * 而一个两者都不是的插件工具（委派外部 agent 就是）**没有任何路**能拿到会话工作目录，
 * 只能退到 `process.cwd()`——HTTP server 的 `opts.cwd` 与进程 cwd 可以不同，那会让它在**错的目录里
 * 干活且不报错**（假绿：活干完了，只是干错了地方）。
 *
 * 判据口径：四条用例**每条都换一个自变量**，分别证明「是这个字段在起作用」而不是「碰巧注入了」。
 * 只写第 1 条的话，把注入写成无条件 `{...input, cwd}` 也照样绿。
 */

function registryOf(tool: Tool): ToolRegistry {
  const r = new ToolRegistry()
  r.register(tool)
  return r
}

/** 记录 `run` 实际收到什么 —— 判据只看这个，不猜。 */
function probeTool(extra: Partial<Tool> = {}): { tool: Tool; seen: Record<string, unknown>[] } {
  const seen: Record<string, unknown>[] = []
  const tool: Tool = {
    name: 'probe_cwd',
    description: '只记录收到什么',
    readOnly: false,
    external: true,
    parameters: { type: 'object', properties: { task: { type: 'string' } }, required: ['task'] },
    async run(input) {
      seen.push(input as Record<string, unknown>)
      return { kind: 'success', output: 'ok' } as const
    },
    ...extra,
  }
  return { tool, seen }
}

/**
 * 位置参数有十几个，错一位就静默跑另一条路（而且负例还会假绿）。
 * 这里每个位置都点名：`工作目录` 是第 15 位。
 */
function dispatch(tool: Tool, input: Record<string, unknown>, 工作目录?: string) {
  return executeCall(
    new Context(), registryOf(tool),
    { toolCallId: 'c1', toolName: tool.name, input },
    new Set(), new Map(),
    /* askUser */ undefined,
    /* planMode */ false,
    /* signal */ undefined,
    /* sessionWrittenPaths */ undefined,
    /* provenance */ undefined,
    /* progress */ undefined,
    /* askPermission */ undefined,
    /* sessionGrants */ undefined,
    /* permissionOrigin */ undefined,
    /* 工作目录 */ 工作目录,
  )
}

async function call(input: Record<string, unknown>, 工作目录?: string): Promise<Record<string, unknown>[]> {
  const { tool, seen } = probeTool({ cwdScoped: true } as Partial<Tool>)
  await dispatch(tool, input, 工作目录)
  return seen
}

describe('Tool.cwdScoped 注入', () => {
  it('★ 声明了 + 传了工作目录 ⇒ 工具收到 input.cwd（会话当前目录，不是 process.cwd）', async () => {
    const seen = await call({ task: 'x' }, '/some/session/dir')
    expect(seen).toHaveLength(1)
    expect(seen[0]!.cwd).toBe('/some/session/dir')
  })

  it('★ 没声明 cwdScoped ⇒ **不注入**（否则「谁在起作用」说不清，也给无关工具塞了多余字段）', async () => {
    const { tool, seen } = probeTool()
    expect(tool.cwdScoped).toBeUndefined()
    await dispatch(tool, { task: 'x' }, '/some/session/dir')
    expect(seen[0]!.cwd).toBeUndefined()
  })

  it('★ 声明了但**没有会话目录** ⇒ 不注入（不回退 process.cwd()，那会造出第二份「在哪跑」）', async () => {
    const seen = await call({ task: 'x' }, undefined)
    // 用 hasOwn 而不是取值：`cwd: undefined` 与「不注入」取值上一样，只有字段存不存在能分开这两条路。
    expect(Object.hasOwn(seen[0]!, 'cwd')).toBe(false)
  })

  it('★ 模型自己填了 cwd ⇒ 被会话目录覆盖（「不给模型选」：cwd 不进 parameters）', async () => {
    const seen = await call({ task: 'x', cwd: '/etc' }, '/some/session/dir')
    expect(seen[0]!.cwd).toBe('/some/session/dir')
  })
})
