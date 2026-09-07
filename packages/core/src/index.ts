/**
 * 大罗内核入口。
 *
 * 已实现能力：
 * - re-export @daluo/cordis 的 Context/Service（vendor 改名后跨包引用基座，smoke 验证）。
 * - 事件契约 SessionEvent v1（spec/session-event.md，zod 单一来源，schema 单测全绿）。
 *
 * 待长出（见 spec/ 与 TODO.md）：fold 重放、steps 声明式调度器、JSONL 持久化。
 */
export { Context, Service } from '@daluo/cordis'

export * from './session/event/schema.ts'
