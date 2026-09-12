/**
 * goal 工具（spec/goal.md）：单工具 operation 判别（get/create/update）——会话目标（唯一，回答「为什么做」）。
 * 依赖注入（append goal/set 事件 + 读当前 goal，runner 装配）。
 * 不是驱动器：不跑 round-driver/CAS（不推翻 A2）；但**有一个 step 读它**——
 * `completion-guard` 以 status 判「完成是否已显式表态」（spec/a2-plan-goal.md A2b）。
 */
import type { Tool } from '../tool.ts'
import { GOAL } from './names.ts'
import type { Goal } from '../../session/event/schema.ts'

export function createGoalTool(
  annotate: (event: { type: 'goal/set'; goalId: string; objective: string; status: Goal['status']; criteria?: string }) => Promise<void>,
  getGoal: () => Goal | undefined,
): Tool {
  return {
    name: GOAL,
    readOnly: true, // 会话元数据写（仅 append 事件，无外部副作用）——plan 模式只读护栏放行（spec/plan-mode.md）
    capability: 'goal', // 装配 goal 行为指引（GOAL_PROMPT，spec/goal.md 主动引导）
    description:
      '管理当前会话目标（唯一，回答「为什么做」——区别于 todo 的步骤清单「怎么做」）。operation: get（查当前）/ create（建目标）/ update（改状态 active/completed/blocked）。',
    parameters: {
      type: 'object',
      properties: {
        operation: { type: 'string', enum: ['get', 'create', 'update'], description: '操作' },
        objective: { type: 'string', description: '目标描述（create/update 用）' },
        status: { type: 'string', enum: ['active', 'completed', 'blocked'], description: '状态（update 用）' },
        criteria: { type: 'string', description: '完成判据（可选）' },
      },
      required: ['operation'],
    },
    async run(input) {
      const operation = input.operation as 'get' | 'create' | 'update'
      if (operation !== 'get' && operation !== 'create' && operation !== 'update') {
        return { kind: 'error', message: `goal: 非法 operation '${String(operation)}'（get/create/update）` }
      }
      if (operation === 'get') {
        const g = getGoal()
        if (!g) return { kind: 'success', output: '(未设定目标)' }
        return { kind: 'success', output: `[${g.status}] ${g.objective}${g.criteria ? `（判据：${g.criteria}）` : ''}` }
      }
      const objective = typeof input.objective === 'string' ? input.objective.trim() : ''
      const status = (input.status as Goal['status'] | undefined) ?? 'active'
      if (status !== 'active' && status !== 'completed' && status !== 'blocked') {
        return { kind: 'error', message: `goal: 非法 status '${String(status)}'` }
      }
      if (operation === 'create') {
        if (!objective) return { kind: 'error', message: 'goal: create 需 objective' }
        const goalId = `g-${Date.now().toString(36)}`
        const criteria = typeof input.criteria === 'string' ? input.criteria : undefined
        await annotate({ type: 'goal/set', goalId, objective, status, ...(criteria ? { criteria } : {}) })
        return { kind: 'success', output: `已设定目标：${objective}` }
      }
      // update：沿用当前 goalId（单目标语义）
      const current = getGoal()
      if (!current) return { kind: 'error', message: 'goal: 尚未设定目标，先 create' }
      const nextObjective = objective || current.objective
      const criteria = typeof input.criteria === 'string' ? input.criteria : current.criteria
      await annotate({ type: 'goal/set', goalId: current.goalId, objective: nextObjective, status, ...(criteria ? { criteria } : {}) })
      return { kind: 'success', output: `已更新目标状态：${status}` }
    },
  }
}
