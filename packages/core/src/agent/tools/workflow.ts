/**
 * workflow 工具（spec/workflow.md）：声明式 DAG 编排——确定性调度并行 fan-out + 依赖 join + 失败传播。
 * 依赖注入（对齐 subagent 工具 deps seam）：runSubagent + annotate + subagentTools。
 * node 执行复用 subagent（独立 session + runSubagent），subagentId = `${workflowId}/${nodeId}` 规范名寻址关联。
 * 事件溯源：workflow/start（DAG 定义）→ 每 node subagent/start|report → workflow/end（结果含 skipped）——可回放重建执行轨迹。
 * **交付证据门**（spec/workflow.md 演进节）：node 的 `completed` 不再是「子 run 没抛错」的同义词——
 * 主控从子会话日志机械核验交付证据（`workflow/evidence-gate.ts`），缺证据判 failed + 下游级联 skipped。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Tool } from '../tool.ts'
import type { EventBody } from './subagent.ts'
import type { RunOutput } from '../runner.ts'
import { SUBAGENTS_DIR } from '../async-agent.ts'
import { validateWorkflow, runWorkflow, type WorkflowSpec, type WorkflowResults } from '../workflow/orchestrator.ts'
import { inspectNodeEvidence, nodeDeliveryVerdict } from '../workflow/evidence-gate.ts'
import { EventLog } from '../../session/event-log.ts'
import { WORKFLOW } from './names.ts'

export interface WorkflowDeps {
  runSubagent: (input: { prompt: string; logFile: string; tools?: readonly Tool[]; sessionId?: string }) => Promise<RunOutput>
  annotate: (event: EventBody) => Promise<void>
  subagentTools?: readonly Tool[]
}

/** 从工具 input 解析 WorkflowSpec（dispatch 层 schema 已校验结构，这里做语义校验）。 */
function parseSpec(input: Record<string, unknown>): WorkflowSpec | { error: string } {
  const rawNodes = input.nodes
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return { error: 'workflow: nodes 须为非空数组' }
  const nodes: WorkflowSpec['nodes'] = []
  for (const item of rawNodes) {
    const n = item as Record<string, unknown>
    const id = typeof n?.id === 'string' ? n.id.trim() : ''
    const task = typeof n?.task === 'string' ? n.task.trim() : ''
    if (!id) return { error: 'workflow: 每个 node 须有非空 id' }
    if (!task) return { error: `workflow: node '${id}' 须有非空 task` }
    const tools = Array.isArray(n?.tools) ? n.tools.filter((t): t is string => typeof t === 'string') : undefined
    nodes.push({ id, task, ...(tools && tools.length > 0 ? { tools } : {}) })
  }
  const rawDependsOn = input.dependsOn
  const dependsOn: Record<string, string[]> = {}
  if (rawDependsOn !== undefined) {
    if (typeof rawDependsOn !== 'object' || rawDependsOn === null || Array.isArray(rawDependsOn)) {
      return { error: 'workflow: dependsOn 须为对象 { nodeId: [依赖 nodeId...] }' }
    }
    for (const [id, deps] of Object.entries(rawDependsOn as Record<string, unknown>)) {
      if (!Array.isArray(deps)) return { error: `workflow: dependsOn['${id}'] 须为数组` }
      const filtered: string[] = []
      for (const d of deps) {
        if (typeof d !== 'string') return { error: `workflow: dependsOn['${id}'] 含非字符串依赖（应填 nodeId）` }
        filtered.push(d)
      }
      dependsOn[id] = filtered
    }
  }
  return { nodes, dependsOn }
}

/** 汇总结果渲染（agent 看到的回显）。 */
function renderResults(results: WorkflowResults): string {
  const mark: Record<string, string> = { completed: '✓', failed: '✗', skipped: '⏭' }
  const lines = Object.entries(results).map(([id, r]) => {
    const head = `${mark[r.status] ?? '?'} ${id} [${r.status}]`
    return r.result ? `${head}: ${r.result.slice(0, 500)}` : head
  })
  return lines.join('\n') || '(空 workflow)'
}

export function createWorkflowTool(deps: WorkflowDeps): Tool {
  return {
    name: WORKFLOW,
    readOnly: false,
    capability: 'workflow', // 装配 workflow 行为指引（WORKFLOW_PROMPT，spec/workflow.md 主动引导）
    description:
      '声明式 DAG 编排：并行跑多个子代理任务（node），支持依赖边（dependsOn）与失败传播（上游失败 → 下游跳过）。适合「多个独立探索 + 依赖汇总」的任务，比逐个调 subagent 更确定、更省往返。',
    parameters: {
      type: 'object',
      properties: {
        nodes: {
          type: 'array',
          description: 'DAG 节点（每个 node = 一个子代理任务，独立 session 并行执行）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '节点 ID（workflow 内唯一）' },
              task: { type: 'string', description: '节点任务描述' },
              tools: { type: 'array', items: { type: 'string' }, description: '该节点可用工具名子集（缺省继承全部）' },
            },
            required: ['id', 'task'],
          },
        },
        dependsOn: {
          type: 'object',
          description: '依赖边：{ nodeId: [依赖的 nodeId...] }。依赖全部完成（completed）该 node 才跑；依赖失败 → 该 node 跳过（skipped）',
          additionalProperties: { type: 'array', items: { type: 'string' } },
        },
      },
      required: ['nodes'],
    },
    async run(input) {
      const parsed = parseSpec(input)
      if ('error' in parsed) return { kind: 'error', message: parsed.error }
      const validation = validateWorkflow(parsed)
      if (!validation.ok) return { kind: 'error', message: validation.error }

      const workflowId = `wf-${randomUUID().slice(0, 8)}`
      await deps.annotate({ type: 'workflow/start', workflowId, nodes: parsed.nodes, dependsOn: parsed.dependsOn })

      const results = await runWorkflow(parsed, async (node) => {
        const subagentId = `${workflowId}/${node.id}`
        await deps.annotate({ type: 'subagent/start', subagentId, task: node.task })
        // 持久 session（对齐 subagent）：子会话真相保留可审计；subagentId 含 / 需 sanitize 成文件名
        mkdirSync(SUBAGENTS_DIR, { recursive: true })
        const logFile = join(SUBAGENTS_DIR, `${subagentId.replace(/[^a-zA-Z0-9._-]/g, '_')}.jsonl`)
        const named = node.tools ?? []
        const tools =
          named.length > 0 && deps.subagentTools ? deps.subagentTools.filter((t) => named.includes(t.name)) : deps.subagentTools
        try {
          const result = await deps.runSubagent({ prompt: node.task, logFile, tools, sessionId: subagentId })
          // 交付证据门（spec/workflow.md 演进节，G5-47）：worker 的「干完了」**不能只凭「那次 run 没抛错」**。
          // 主控手里就有子日志路径（上面 logFile 那行）——读完子会话事件，用完成门**同一张表**
          // 机械提取证据（evidence-gate.ts）。缺证据 ⇒ 本 node failed，**下游 node 自动级联 skipped**
          // （既有传播机制，见 orchestrator 的 markSkipped），不静默放行。
          const 证据 = inspectNodeEvidence((await EventLog.restore(logFile)).snapshot())
          const 裁决 = nodeDeliveryVerdict(证据)
          if (裁决.status === 'failed') {
            // 与旁边既有的 `__subagent_error__:` 同形：标记可机械识别，回放看得出「为什么这是 failed」。
            // 此处**不做修复**（有界重派是另一片）：failed 交给主控，由它决定重派还是改计划。
            await deps.annotate({ type: 'subagent/report', subagentId, result: `__evidence_missing__: ${裁决.reason}` })
            return { status: 'failed' as const, result: 裁决.reason }
          }
          await deps.annotate({ type: 'subagent/report', subagentId, result: result.reply })
          return { status: 'completed' as const, result: result.reply }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          await deps.annotate({ type: 'subagent/report', subagentId, result: `__subagent_error__: ${message}` })
          return { status: 'failed' as const, result: message }
        }
      })

      // results 按 nodeId 规范序（防子代理完成时序导致重放 diff 不稳）
      const resultsSorted = Object.entries(results)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([nodeId, r]) => ({ nodeId, status: r.status, ...(r.result ? { result: r.result } : {}) }))
      try {
        await deps.annotate({ type: 'workflow/end', workflowId, results: resultsSorted })
      } catch (error) {
        // workflow/end annotate 失败不崩整个 run——结果已在 subagent/report 可回放，降级 error result
        return { kind: 'error', message: `workflow: 落 workflow/end 失败（${error instanceof Error ? error.message : String(error)}）` }
      }

      return { kind: 'success', output: renderResults(results) }
    },
  }
}
