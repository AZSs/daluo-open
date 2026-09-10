/**
 * plan 模式工具对（spec/plan-mode.md）：enter_plan_mode / exit_plan_mode。
 * 依赖注入（append plan/mode 事件需主会话 EventLog，runner 装配）。
 * 计划模式 = 只读护栏（policy 在 plan/mode 活跃时 deny 写类工具），非安全边界。
 */
import type { Tool } from '../tool.ts'
import { ENTER_PLAN_MODE, EXIT_PLAN_MODE } from './names.ts'

export function createEnterPlanModeTool(annotate: (event: { type: 'plan/mode'; active: boolean }) => Promise<void>): Tool {
  return {
    name: ENTER_PLAN_MODE,
    readOnly: true,
    capability: 'plan', // 装配 plan 行为指引（PLAN_PROMPT，spec/plan-mode.md 主动引导）
    description: '进入计划模式：此后只做只读探索（read/grep/glob/lsp），不写文件、不改代码，先制定计划。退出用 exit_plan_mode。',
    parameters: { type: 'object', properties: {} },
    async run() {
      await annotate({ type: 'plan/mode', active: true })
      return { kind: 'success', output: '已进入计划模式（只读探索，制定计划后 exit_plan_mode 提交）' }
    },
  }
}

export function createExitPlanModeTool(annotate: (event: { type: 'plan/mode'; active: boolean }) => Promise<void>): Tool {
  return {
    name: EXIT_PLAN_MODE,
    readOnly: true,
    capability: 'plan', // 装配 plan 行为指引（PLAN_PROMPT，spec/plan-mode.md 主动引导）
    description: '退出计划模式并提交计划（plan 文本）。退出后恢复正常的读写能力。',
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '计划内容（要做什么、怎么做、验证方式）' },
      },
      required: ['plan'],
    },
    async run(input) {
      const plan = typeof input.plan === 'string' ? input.plan.trim() : ''
      await annotate({ type: 'plan/mode', active: false })
      return { kind: 'success', output: plan || '已退出计划模式' }
    },
  }
}
