/**
 * 大罗内核入口。
 *
 * 已实现能力：
 * - re-export @daluo/cordis 的 Context/Service（vendor 改名后跨包引用基座，smoke 验证）。
 * - 事件契约 SessionEvent v1（spec/session-event.md，zod 单一来源，schema 单测全绿）。
 * - 会话真相投影 fold v1（spec/fold.md，确定性纯函数，8 用例全绿）。
 *
 * 待长出（见 spec/ 与 TODO.md）：steps 声明式调度器、JSONL 持久化。
 */
export { Context, Service } from '@daluo/cordis'

export * from './session/event/schema.ts'
export * from './session/fold.ts'
