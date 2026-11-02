/**
 * 事件字段的**安全读数**（`/events` 的载荷类型是 `Ev`：`type`/`seq`/`ts` + 未知索引）。
 *
 * 为什么单独一层：事件契约在 `packages/core/src/session/event/schema.ts`，页面拿到的只是
 * JSON 镜像（`Ev` 的最小公共面）。渲染层要按字段名读值，而字段名写错**不会有任何类型错误**
 * （`Ev` 有索引签名）——旧页面就栽过：`subagent/start` 读 `ev.description`，而契约字段叫
 * `task`（`schema.ts:336`），于是那一行永远是空的，判据却全绿（见 `event-render.ts` 的映射表）。
 * 所以这里把「读一个字符串/数字/对象」收成显式函数，取值口径只有一处。
 */
import type { Ev } from '../lib/types.ts'

/** 字符串字段；不是字符串（缺失/类型漂移）就给空串——不把 `undefined` 印到界面上。 */
export function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** 数字字段；不是有限数字就给 0（只用于计数/展示，不参与判定）。 */
export function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 对象字段（嵌套载荷，如 `team/task` 的 `task`）；不是对象就给空对象。 */
export function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/** 数组字段；不是数组就给空数组（渲染循环不会因为载荷漂移炸掉）。 */
export function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
