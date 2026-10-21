/**
 * 议会的**预算闸与并发闸**（`P1-50` 的议会半边；`spec/council.md` 演进节）。
 *
 * **缺口**：`seats` 是**模型自填**的入参（`convene_council` / `council_reconvene`），
 * 而每个席位都是一次**完整 LLM 会话**（team 成员的 session）。此前既没有席位数上限、
 * 也没有并发上限 —— 模型一次入参就能扇出 N 席全并发，等于把预算闸交给被审对象。
 * 上游 `H#19` 点的正是这一条（council 一次 = N 席 × 多轮，无预算上限）。
 *
 * **超上限就抛错、不截断**：截断会悄悄削弱评审，而裁决语义（法定人数 ⌈2/3⌉、冲突、否决）
 * 全是建立在这张席位表上的。
 *
 * **并发闸 = 席位数上限本身**（不另加池）：r1/r2 是**全并行**扇出，这是有判据钉住的设计
 * （「5 席议会不该是 5 倍墙钟时间」——`council-tools.test.ts` 用确定性屏障判「执行区间重叠」）。
 * 加了池就等于用一个没量过的收益（限流风险）去换一个量得到的代价（墙钟）。上限 9 已经把
 * 并发钉在 ≤9，与 dispatch 的 10、后台子代理的 20 同档。**重估条件**：真出现「9 席并发
 * 打爆端点/本地资源」的现场，再按那次的实测数字定池的大小。
 */
import { TeamError } from '../team/service.ts'

/**
 * 取本轮席位表（含上限闸）。`input` 是模型给的 `seats`（非数组 ⇒ 用 `fallback` 缺省席位）；
 * `capacity` 是**实例的真实席位配额**（`TeamService.seatCapacity()`）。
 *
 * 超限 ⇒ 抛 `TeamError`（调用方已有 `instanceof TeamError` 分支，会转成 error 结果）。
 * 上限**只认一个来源**：装配方把 `councilSeats` 调小，议会这边跟着变小——不会出现
 * 「council 说有 9 席、team 只让起 8 个」这种两处各说各话（那会让第 9 席在 spawn 层被拒，
 * 模型看到的是「法定人数不足」而不是「席位过多」）。
 */
export function resolveCouncilSeats(
  input: unknown,
  fallback: readonly unknown[],
  capacity: number,
): readonly unknown[] {
  const seats = Array.isArray(input) ? (input as readonly unknown[]) : fallback
  if (seats.length > capacity) {
    throw new TeamError(
      `席位过多（${seats.length} 席 > 上限 ${capacity}）——每个席位是一次**完整 LLM 会话**，`
        + `一次扇出这么多会烧掉大量预算。请减少席位（缺省 ${fallback.length} 席）或分批评审`,
      'COUNCIL_SEATS_EXCEEDED',
    )
  }
  return seats
}
