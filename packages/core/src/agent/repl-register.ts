/**
 * **REPL 的装配**（`R-01`，`spec/repl-tool.md`）：**缺省关**，`DALUO_REPL=1` 才注册。
 *
 * 为什么单独成模块：`runner.ts` 顶着源码预算棘轮（1336 行），而「什么时候给这个工具」是一条独立策略
 * （与 `web_search` 的「端点配了才给」同一类），搬出来既能保住预算也让策略可直测。
 */
import type { ToolRegistry } from './tool-registry.ts'
import { createReplTool } from './tools/repl.ts'

/** 开关是否打开（`DALUO_REPL=1`；其它值/未设 ⇒ 关）。 */
export function replEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.DALUO_REPL ?? '').trim() === '1'
}

/**
 * 条件注册。`declared` 取**注册表当时的工具名**（≈本轮发出去的集合：
 * 装配完成后再收窄的只有 plan 的 kick 白名单，那一层由 policy 的只读护栏兜）。
 */
/** 整脚本墙钟（`DALUO_REPL_TIMEOUT_MS`；坏值/未设 ⇒ 缺省 30s，**不 fail loud**——它只是个时长）。 */
export function replWallMs(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const 原 = (env.DALUO_REPL_TIMEOUT_MS ?? '').trim()
  if (原 === '') return undefined
  const n = Number(原)
  return Number.isFinite(n) && n >= 100 ? n : undefined
}

export function maybeRegisterRepl(
  registry: ToolRegistry,
  opts: {
    sessionId: () => string
    signal: () => AbortSignal | undefined
    env?: NodeJS.ProcessEnv
    /**
     * 当前权限档（缺省 `danger-full`）：**第一道**，非全权档压根不给这个工具。
     *
     * **如实记**：runner 拿不到运行时的档（档位由宿主 `getProfile()` 持有，可以中途切），所以这一道只能读
     * **启动时**的档；**权威判定在 `policy.ts` 的 `pre-execute`**（那里读的是运行时档）。两道不是冗余，
     * 是第一道省掉「模型看得见但一调就被拒」的噪声。
     */
    profile?: () => 'read-only' | 'workspace' | 'danger-full'
  },
): boolean {
  if (!replEnabled(opts.env)) return false
  if ((opts.profile?.() ?? 'danger-full') !== 'danger-full') return false
  registry.register(createReplTool({
    declared: () => registry.list().map((t) => t.name),
    executor: () => undefined, // 真正的执行器由 dispatch 注入（`replScoped`）
    sessionId: opts.sessionId,
    signal: opts.signal,
    ...(replWallMs(opts.env) !== undefined ? { wallMs: replWallMs(opts.env)! } : {}),
  }))
  return true
}
