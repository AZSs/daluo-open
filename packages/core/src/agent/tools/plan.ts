/**
 * plan 模式工具对（spec/plan-mode.md）：enter_plan_mode / exit_plan_mode。
 * 依赖注入（append plan/mode 事件需主会话 EventLog，runner 装配）。
 * 计划模式 = 只读护栏（policy 在 plan/mode 活跃时 deny 写类工具），非安全边界。
 */
import type { Tool } from '../tool.ts'
import { ENTER_PLAN_MODE, EXIT_PLAN_MODE, GLOB, GREP, LSP, READ_FILE } from './names.ts'

export function createEnterPlanModeTool(annotate: (event: { type: 'plan/mode'; active: boolean }) => Promise<void>): Tool {
  return {
    name: ENTER_PLAN_MODE,
    readOnly: true,
    capability: 'plan', // 装配 plan 行为指引（PLAN_PROMPT，spec/plan-mode.md 主动引导）
    description: `进入计划模式：此后只做只读探索（${READ_FILE}/${GREP}/${GLOB}/${LSP}）——除计划文件外不写文件、不改代码；先制定计划（增量写进计划文件）。信息够支撑计划（通常几轮）就用 ${EXIT_PLAN_MODE} 提交——不要为完备无限探索，超轮数上限会被停掉且拿不到计划。`,
    parameters: { type: 'object', properties: {} },
    async run() {
      await annotate({ type: 'plan/mode', active: true })
      return { kind: 'success', output: `已进入计划模式（只读探索，制定计划后 ${EXIT_PLAN_MODE} 提交）` }
    },
  }
}

export function createExitPlanModeTool(annotate: (event: { type: 'plan/mode'; active: boolean }) => Promise<void>): Tool {
  return {
    name: EXIT_PLAN_MODE,
    readOnly: true,
    // 交计划即结束本回合（spec/plan-mode.md 决策 3 改判 + spec/tool-registry.md 演进节）：
    // 原设计只 append 事件 + 返回 tool_result，回合照跑 ⇒ 交计划在协议上没有任何后果（实测 18 次零提交）。
    concludesTurn: true,
    capability: 'plan', // 装配 plan 行为指引（PLAN_PROMPT，spec/plan-mode.md 主动引导）
    description: '退出计划模式并提交计划（plan 文本）。退出后恢复正常的读写能力。',
    parameters: {
      type: 'object',
      properties: {
        plan: { type: 'string', description: '计划内容——须含：改哪些文件、分几步、每步怎么验证、风险。（给你自己执行用：具体到文件与命令，别写空话）' },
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
