/**
 * workflow 事件契约（`spec/workflow.md`）：声明式 DAG 编排的 node / start / end。
 *
 * 为什么拆出 `schema.ts`（2026-11-29）：S3/D4 给 node 加 `model`/`writes`/`retries` 时撞上
 * 源码预算 ceiling（`schema.ts` 1079 行），按账本里反复交代的「下次动它前先拆子 schema 模块」照办。
 * 本文件只依赖 `z` 与 `BaseEventSchema`（单向：schema-base ← schema-workflow ← schema.ts）；
 * `schema.ts` 仍是 `SessionEvent` 联合的唯一登记处，并原样 re-export ⇒ 对外导出面一个字不变。
 */
import { z } from 'zod'

import { BaseEventSchema } from './schema-base.ts'

/**
 * workflow 节点（声明式 DAG 的 node——纯数据，非脚本）。tools 可选工具子集（缺省继承）。
 * `verify` 可选：该 node 的**验证命令**（spec/workflow.md 演进「波间门」）——波边界上由**主控自己**跑
 * （不是 worker 自报），不过就拦住下一波。缺省不声明 ⇒ 该波不跑门。
 * 类型单一来源：orchestrator 的 WorkflowSpec 复用本 schema 的 z.infer。
 */
export const WorkflowNodeSchema = z.object({
  id: z.string(),
  task: z.string(),
  /** 工具名子集：缺省继承全部；显式 `[]` = 零工具（合法，S3/D4）。 */
  tools: z.array(z.string()).optional(),
  verify: z.string().optional(),
  /** node 级模型（透传子 run 的 `roleModel`，S3/D4）。 */
  model: z.string().optional(),
  /** 该 node 会改的路径 / 目录 glob（S3 解析、S7 算写集冲突边）。 */
  writes: z.array(z.string()).optional(),
  /** 失败重试次数（S3 解析、S8 消费）：只重试 failed，不重试 skipped。 */
  retries: z.number().int().nonnegative().optional(),
})

/**
 * workflow/start（演进加入，spec/workflow.md）：声明式 DAG 编排发起。
 * DAG 完整定义进日志——可回放重建编排结构（对齐 dsh agent-team「声明式任务 DAG + fold 回放」）。
 */
export const WorkflowStartSchema = BaseEventSchema.extend({
  type: z.literal('workflow/start'),
  workflowId: z.string(),
  nodes: z.array(WorkflowNodeSchema),
  dependsOn: z.record(z.string(), z.array(z.string())),
  /** 调度波次（S12）：按**最终图**（含写集自动边）与并发上限算出的计划分母；老日志缺省。 */
  waves: z.array(z.array(z.string())).optional(),
})

/** workflow/end（演进加入，spec/workflow.md）：完整执行结果（含 skipped 的 node）。 */
export const WorkflowEndSchema = BaseEventSchema.extend({
  type: z.literal('workflow/end'),
  workflowId: z.string(),
  results: z.array(z.object({
    nodeId: z.string(),
    status: z.enum(['completed', 'failed', 'skipped', 'unverified']),
    result: z.string().optional(),
  })),
})
