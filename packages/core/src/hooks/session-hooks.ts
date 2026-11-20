/**
 * **会话起止 hook + 幂等回执桥**（`P1-j`，spec/external-hooks.md 演进）。
 *
 * 两件事：
 * 1. **会话事件面**：`SessionStart` / `SessionEnd` 挂在 run 的起止上（daluo 的「会话」在外部 hook
 *    语义里就是「一次 run 的生命周期」；`SessionStart` 以 **sessionId** 为身份 ⇒ 一个会话只发生一次，
 *    恢复后不重放）。
 * 2. **回执桥**：把事件日志（`hook/exec`）适配成 `HookReceipts`——查历史三态、跑完追加回执。
 *    这样**同一 run 恢复/重检**时外部副作用只发生一次（判定在 `external.ts`，真值在事件日志）。
 *
 * **为什么回执要落事件日志而不是进程内 Map**：外部副作用不可撤销，而进程会死。事件日志是唯一
 * 「跨进程仍然成立」的真相（原则①）；进程内 Map 只能防同一次 dispatch 里的重复，挡不住重放。
 */
import type { EventLog } from '../session/event-log.ts'
import type { EventBody } from '../agent/tools/subagent.ts'
import { EXTERNAL_HOOKS_SERVICE, runSessionHooks, type ExternalHookConfig, type HookReceipts } from './external.ts'

/** 从事件日志造回执面（读侧扫 `hook/exec`；写侧经装配方的 annotator 串行 append）。 */
export function hookReceiptsFor(
  log: EventLog,
  annotate: ((event: EventBody) => Promise<void>) | undefined,
): HookReceipts {
  const 状态 = new Map<string, 'done' | 'intent'>()
  for (const e of log.snapshot()) {
    if (e.type === 'hook/exec') 状态.set(e.hookId, e.phase)
  }
  return {
    查: (hookId) => 状态.get(hookId),
    记: async (hookId, phase, info) => {
      const 事件 = {
        type: 'hook/exec' as const,
        hookId,
        hookEvent: info.事件,
        phase,
        ...(info.digest !== undefined ? { digest: info.digest } : {}),
      }
      if (annotate !== undefined) await annotate(事件)
      else await log.append({ sessionId: log.state.sessionId ?? '', seq: log.nextSeq(), ts: new Date().toISOString(), ignorable: true, ...事件 } as never)
      状态.set(hookId, phase)
    },
  }
}

export interface SessionHookContext {
  log: EventLog
  sessionId: string
  cwd: string
  configs: readonly ExternalHookConfig[] | undefined
  annotate?: (event: EventBody) => Promise<void>
}

/**
 * `SessionStart`：**每个会话只发生一次**（回执 done ⇒ 跳过；恢复后续跑不会重放）。
 * 返回 `additionalContext`（装配方负责注入为模型可见的 context 块）。
 */
export async function beginSessionHooks(ctx: SessionHookContext): Promise<string | undefined> {
  if (ctx.configs === undefined || ctx.configs.every((c) => c.事件 !== 'SessionStart')) return undefined
  const 结果 = await runSessionHooks(ctx.configs, 'SessionStart', {
    cwd: ctx.cwd,
    sessionId: ctx.sessionId,
    receipts: hookReceiptsFor(ctx.log, ctx.annotate),
  })
  return 结果.additionalContext
}

/**
 * `Stop`（2026-11-20 补，P1-70）：**每次 run 收尾**发生一次（幂等按 run seed；续跑/重试不重复）。
 * 语义与 claudecode 的 Stop 同位置：一次回答/一轮 run 结束时触发，观察型——不注入上下文、不影响收尾。
 */
export async function stopHooks(ctx: SessionHookContext & { seed?: string }): Promise<void> {
  if (ctx.configs === undefined || ctx.configs.every((c) => c.事件 !== 'Stop')) return
  await runSessionHooks(ctx.configs, 'Stop', {
    cwd: ctx.cwd,
    sessionId: ctx.sessionId,
    receipts: hookReceiptsFor(ctx.log, ctx.annotate),
    ...(ctx.seed !== undefined ? { seed: ctx.seed } : {}),
  }).catch(() => undefined)
}

/** `SessionEnd`：一次 run 收尾时发生一次（幂等按 sessionId + run seed）。失败**不抛**（收尾不阻断）。 */
export async function endSessionHooks(ctx: SessionHookContext & { seed?: string }): Promise<void> {
  if (ctx.configs === undefined || ctx.configs.every((c) => c.事件 !== 'SessionEnd')) return
  await runSessionHooks(ctx.configs, 'SessionEnd', {
    cwd: ctx.cwd,
    sessionId: ctx.sessionId,
    receipts: hookReceiptsFor(ctx.log, ctx.annotate),
    ...(ctx.seed !== undefined ? { seed: ctx.seed } : {}),
  }).catch(() => undefined)
}

/**
 * **run 接缝**（`P1-j`）：runner 只调这一处——返回一个 `end()`（run 收尾时调）。
 * 会话钩子失败**不阻断 run**（外部脚本不该成为会话的故障点）；`additional_context` 注入成
 * `context/injected`（模型可见、落日志，与既有动态块同一通道）。
 */
export async function 启动会话钩子接线(input: {
  log: EventLog
  sessionId: string
  cwd: string
  decision: { get(名: string): unknown }
  annotate?: (event: EventBody) => Promise<void>
  /** `SessionEnd` 的幂等种子（`P1-j`）：同一次 run 重试/恢复只发生一次；缺省 = 整个会话一次。 */
  seed?: string
}): Promise<() => Promise<void>> {
  const configs = input.decision.get(EXTERNAL_HOOKS_SERVICE) as readonly ExternalHookConfig[] | undefined
  const ctx: SessionHookContext = {
    log: input.log, sessionId: input.sessionId, cwd: input.cwd, configs,
    ...(input.annotate !== undefined ? { annotate: input.annotate } : {}),
  }
  try {
    const 上下文 = await beginSessionHooks(ctx)
    if (上下文 !== undefined && 上下文.trim() !== '') {
      const 事件 = { type: 'context/injected' as const, content: `[外部 hook:SessionStart]\n${上下文}` }
      if (input.annotate !== undefined) await input.annotate(事件)
      else await input.log.append({ sessionId: input.sessionId, seq: input.log.nextSeq(), ts: new Date().toISOString(), ...事件 } as never)
    }
  } catch {
    /* 会话开始钩子失败不阻断 run（外部脚本不是会话的故障点） */
  }
  return async () => {
    // 顺序：Stop（每次 run）→ SessionEnd（会话收尾）。都是观察型，失败不阻断。
    await stopHooks({ ...ctx, ...(input.seed !== undefined ? { seed: input.seed } : {}) })
    await endSessionHooks({ ...ctx, ...(input.seed !== undefined ? { seed: input.seed } : {}) })
  }
}
