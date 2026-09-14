/**
 * 会话级权限升级（escalation，对齐 sirius）：运行时从低档 profile 提升到高档，需用户审批。
 * 装配时 profile 固定为低档（read-only/workspace），agent 遇到需要更高权限的操作时调 escalate 工具，
 * 用户确认后临时提升（会话级、进程内运行态豁免）。
 */
import type { PolicyProfile } from './policy.ts'
import type { Tool } from './tool.ts'
import { ESCALATE } from './tools/names.ts'

const PROFILE_ORDER: Record<PolicyProfile, number> = { 'read-only': 0, workspace: 1, 'danger-full': 2 }

export class ProfileEscalation {
  private current: PolicyProfile
  constructor(initial: PolicyProfile) {
    this.current = initial
  }

  get profile(): PolicyProfile {
    return this.current
  }

  /** 提升（只能升不能降）；返回是否成功。 */
  escalate(to: PolicyProfile): boolean {
    if (PROFILE_ORDER[to] <= PROFILE_ORDER[this.current]) return false
    this.current = to
    return true
  }
}

/** escalate 工具：agent 请求提升权限档位，用户审批后提升。无通道 → fail-closed（不静默放行）。 */
export function createEscalationTool(escalation: ProfileEscalation, askUser?: (q: string) => Promise<boolean>): Tool {
  return {
    name: ESCALATE,
    readOnly: true, // 元数据工具（仅改进程内 profile 状态，无外部副作用）
    capability: 'plan', // 复用 plan 行为指引装配（低权重，escalate 是自主能力）
    description:
      '请求提升权限档位（read-only → workspace → danger-full），需要用户确认。当前权限不足（如 read-only 下需写文件/跑副作用命令）时调用，用户同意后临时提升（本次会话内）。',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: ['workspace', 'danger-full'], description: '目标档位（只能比当前高）' },
      },
      required: ['to'],
    },
    async run(input) {
      const to = input.to as PolicyProfile
      if (to !== 'workspace' && to !== 'danger-full') {
        return { kind: 'error', message: `${ESCALATE}: to 须为 workspace 或 danger-full` }
      }
      if (!askUser) {
        return { kind: 'error', message: `${ESCALATE}: 无交互通道，无法审批（fail-closed）` }
      }
      const allow = await askUser(`是否提升权限到 ${to}？`)
      if (!allow) return { kind: 'error', message: `${ESCALATE}: 用户拒绝提升权限` }
      if (!escalation.escalate(to)) {
        return { kind: 'error', message: `${ESCALATE}: 不能提升到 ${to}（当前已是 ${escalation.profile}）` }
      }
      return { kind: 'success', output: `权限已提升到 ${to}` }
    },
  }
}
