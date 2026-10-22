/**
 * 事件契约的**公共骨架**（2026-10-22 从 `schema.ts` 拆出）。
 *
 * 为什么拆：`schema.ts` 顶在源码预算棘轮上（只降不升），而账本里连着两条 note 都写着
 * 「下次再动它之前先做拆分子 schema 模块」。本次（`context/report`）触到了 ceiling，于是照办。
 * 拆法遵循**单向依赖**：本文件只依赖 zod，谁都能 import 它；`schema.ts` 仍是 `SessionEvent` 联合的
 * **唯一**登记处（对外导出面一个字不变）。
 */
import { z } from 'zod'

/** 公共骨架：扁平内联到每个事件，seq 正整数从 1 起，ts 为 ISO 8601。 */
export const BaseEventSchema = z.object({
  sessionId: z.string(),
  seq: z.number().int().positive(),
  ts: z.string().datetime(),
  /**
   * **未知本类型的读者可以安全跳过它**（演进，`spec/session-lifecycle.md` 演进：P0-6）。
   *
   * 为什么需要它：事件日志是本仓**唯一真相**，而「读到的日志比代码新」此前只有一条粗口径——
   * 文件级版本头（`{ $daluoFormat: N }`）超版就整份拒读。于是**加一个新事件类型就必须抬版本头**，
   * 而抬了版本头**旧版连能读的部分也读不了**。
   * `ignorable` 给出第三条路：写得它的新事件**不必抬版本头**——旧版遇到它会**跳过 + 如实报告**，
   * 其余部分照读（对齐 dsh 的 `SessionEvent.ignorable` 信封契约，`session-persistence/src/storage-contract.ts:66-78`）。
   *
   * **什么时候才该标 true**：该事件的缺失**不会让投影折出错的东西**（如纯遥测/展示用事件）。
   * 任何参与 fold 语义的事件都**不能**标——「静默跳过一条必需事件会重构出一个错的会话」。
   * 可选字段 ⇒ 既有事件零迁移（缺省 = false = 必需）。
   */
  ignorable: z.boolean().optional(),
})
