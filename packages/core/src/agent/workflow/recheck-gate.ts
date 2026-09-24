/**
 * node 交付复现门（spec/workflow.md 演进「node 交付复现门」，G5-47 第三件）：
 * **worker 自报的通过，主控在自己这侧再跑一遍**。
 *
 * **缺口**：证据门（`evidence-gate.ts`）判的是「worker **自己**在日志里跑过并通过了真验证」——
 * 但它取出的 `verifiedBy` 此前**只用于判定**：那条通过**是不是可复现的**，没人核。上游的原话
 * （`Tianshu-harness/src/agent/worker-write-gate.ts:5-12`）：worker 自报 `verification` 元数据、
 * 转录审计也查过，但**主控侧没有任何东西对着 worker 的树真跑一遍验证**。
 *
 * **同时补一个覆盖洞**：波间门只在**非末波**的波边界评估（`agent/workflow/orchestrator.ts:145`
 * 的条件是「还有 node 没结果」）⇒ **单 node 工作流（只有一个波、也就是末波）永不触发门**，
 * 即使 node 声明了 `verify` 也没有任何主控侧执行。本门挂在 **node 粒度**（不是波粒度），
 * 因此**自然覆盖末波**。
 *
 * **与已落两门的三轴差**（本门存在的唯一理由）：
 *
 * | 轴 | 证据门 | 波间门 | 本门 |
 * |---|---|---|---|
 * | 跑不跑命令 | **不跑**（只读 worker 日志） | 跑 | 跑 |
 * | 跑哪条 | — | **主控事前声明**的 `node.verify` | **worker 自报**的那条（`verifiedBy`） |
 * | 粒度 / 覆盖 | 每个 node | **每波**，且**只非末波** | **每个 node**（**含末波**） |
 *
 * **判定与波间门同源**：直接复用 `wave-gate.ts` 的 `verdictOf`——那条岔裁决（未跑完/超时 ⇒ failed、
 * 假绿 ⇒ 拦、否定退出码 ⇒ failed、其余未通过）**不复制成第二份**（复制即漂移源）。为此本片对
 * `wave-gate.ts` 的唯一改动是给 `verdictOf` **加一个 `export` 关键字**（零位移）；「为什么导出」
 * 写在本文件（消费方）而不是那边——那个文件被 spec 与站点用 `file:line` 指着，加注释会连带作废。
 *
 * **为什么不需要形状闸**：`verifiedBy` 由 `successfulVerifications`（`completion-guard.ts:192`）产出，
 * 它**已经用** `isVerificationCommand` 过滤过 ⇒ 取出来天然是验证形状。再判一遍是重复判据（判据 ④ 钉住这条前提）。
 */
import { verdictOf, type RunWaveCommand } from './wave-gate.ts'
import type { NodeEvidence } from './evidence-gate.ts'

/**
 * 复现裁决：三态。
 *
 * `not-run` 同时覆盖两种「门不该跑」——**性质不适用**（只读 node）与**没装配执行器**（逃生阀）。
 * 调用方对两者的处置相同（不拦、不必留痕），差别在 `reason` 里如实写明，故不拆成两个状态。
 */
export type RecheckVerdict =
  | { status: 'reproduced'; command: string }
  | { status: 'failed'; command: string; reason: string }
  | { status: 'not-run'; reason: string }

/**
 * 把 **worker 自报的那条验证命令**在主控侧真跑一遍。
 *
 * 数据零新增：命令与「该不该跑」都来自证据门已经算好的 `NodeEvidence`；
 * 执行器是**既有 bash 工具**的那一份（`RunWaveCommand`，与波间门**同一份注入**，不新造命令策略）。
 */
export async function recheckNodeDelivery(input: {
  evidence: NodeEvidence
  runCommand?: RunWaveCommand
}): Promise<RecheckVerdict> {
  const { verifiedBy } = input.evidence
  if (verifiedBy === undefined) {
    // 只读 node（没改过需验证的文件）⇒ 不适用码门（对齐上游 worker-write-gate.ts:71-74）
    return { status: 'not-run', reason: '没改过需验证的文件 —— 复现门不适用（只读 node）' }
  }
  if (input.runCommand === undefined) {
    // 逃生阀：与波间门同一份注入。没给执行器 = 本门压根不装——**不是静默放行**（没装门，也就无所谓放行）。
    return { status: 'not-run', reason: '未装配命令执行器 —— 复现门不跑' }
  }
  const 裁决 = verdictOf(await input.runCommand(verifiedBy))
  if (裁决.status === 'passed') return { status: 'reproduced', command: verifiedBy }
  return {
    status: 'failed',
    command: verifiedBy,
    reason: `worker 自报的验证命令不可复现：${verifiedBy}${裁决.detail ? ` — ${裁决.detail}` : ''}`,
  }
}

/** 一条复现核验结果（进工具汇总的「复现记录」一节）。 */
export interface RecheckRecord {
  nodeId: string
  command: string
  ok: boolean
  detail?: string
}

/** 渲染复现记录（工具汇总用）。**调用方负责排序**——并行完成时序不同会让重放 diff 不稳。 */
export function formatRechecks(records: readonly RecheckRecord[]): string[] {
  const lines = ['复现记录:']
  for (const r of records) {
    lines.push(`  ${r.ok ? '✅' : '❌'} ${r.nodeId}: ${r.command}${r.detail ? ` — ${r.detail}` : ''}`)
  }
  return lines
}
