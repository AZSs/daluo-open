/**
 * 运行生命周期事件（`D-24` 终止态）：`run/aborted`。
 *
 * 拆独立模块（见 `scripts/source-budget.json`）：`schema.ts` 只做联合登记与 re-export ——
 * 它已经当了 1080 行的联合登记处，新事件带自己的契约与判据注释时该有自己的文件。
 * 词汇表判据与 spec 出处见 `spec/session-event.md`「演进加入：run/aborted」。
 */
import { z } from 'zod'

import { BaseEventSchema } from './schema-base.ts'

/**
 * run/aborted（演进加入，`D-24` / `spec/web-desktop-shell.md` 的终止态）：**应用退出时**，
 * 为仍在跑的那个 run 补一条终止记录。
 *
 * 用户口径（2026-11-28，选 A）：**只标终止**——不续跑、不改写结局。它解决的是「界面在下次启动后
 * 把这一轮当成还在跑」：进程被杀时既没有 `tool/result`，也没有任何后缀；有了这条，读侧能如实说
 * 「已终止 · 应用退出」，而不是靠「悬挂 intent + 无运行态」去猜（崩溃场景仍然只能那样推断）。
 *
 * **判据（为什么它进词汇表）**：删掉它，fold 还能不能算对会话当前态？不能——「这一轮是被应用退出
 * 终止的」是一个跨进程仍成立的事实，进程内的 run 注册表死了就没了；它是终止原因的唯一真相。
 */
export const RunAbortedSchema = BaseEventSchema.extend({
  type: z.literal('run/aborted'),
  /** 终止原因（闭集；`app-exit` = 应用主动关闭时补记。崩溃写不了日志，只能靠悬挂 intent 推断）。 */
  reason: z.enum(['app-exit']),
})

export type RunAborted = z.infer<typeof RunAbortedSchema>
