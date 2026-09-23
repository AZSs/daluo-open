/**
 * 会话级权限升级（escalation，对齐 sirius）：运行时从低档 profile 提升到高档，需用户审批。
 * 装配时 profile 固定为低档（read-only/workspace），agent 遇到需要更高权限的操作时调 escalate 工具，
 * 用户确认后临时提升（会话级、进程内运行态豁免）。
 *
 * **2026-09-22（S-01，`spec/authorization.md`）起它是一条授权对象**：每次提升在会话账本里落一条
 * `profile:<档>` 的**会话作用域**决定（带来源与时刻 ⇒ 可枚举「谁在什么时候批准了哪一档」），
 * 并新增 **`revoke`：撤销即回落**——此前提升过就**只能等进程结束**（「撤不掉」正是 S-01 的缺口之一）。
 * 账本条目一律 `scope: 'session'`：`persistedLedger()` 为空是「**不落盘**」的机械保证。
 */
import { authorizationKey, authorizationView, authorize, evaluateAuthorization, type AuthorizationLedger, type AuthorizationView } from '../authorization/ledger.ts'
import type { PolicyProfile } from './policy.ts'
import type { Tool } from './tool.ts'
import { ESCALATE } from './tools/names.ts'

const PROFILE_ORDER: Record<PolicyProfile, number> = { 'read-only': 0, workspace: 1, 'danger-full': 2 }

/** 可被提升到的档（read-only 是下限，不是目标）。 */
export type EscalatableProfile = 'workspace' | 'danger-full'

export interface EscalationMeta {
  /** 决定时刻（缺省 now；判据注入固定值）。 */
  at?: string
  /** 来源补充（谁批的：工具名/通道名）。 */
  detail?: string
}

export class ProfileEscalation {
  private readonly initial: PolicyProfile
  private ledger: AuthorizationLedger = {}

  constructor(initial: PolicyProfile) {
    this.initial = initial
  }

  /** 装配时定下的档位（回落的下限——撤销不会撤到比它更低）。 */
  get baseProfile(): PolicyProfile {
    return this.initial
  }

  /**
   * 当前档位 = 初始档与**本会话内已批准的提升**中的最高档。
   * 逐次从账本算（不是存一个可变字段）：撤销后**自然回落**，不存在「账本说撤了、内存说还高」的第二种真相。
   */
  get profile(): PolicyProfile {
    let 最高 = this.initial
    for (const key of Object.keys(this.ledger)) {
      if (!key.startsWith('profile:')) continue
      const to = key.slice('profile:'.length) as EscalatableProfile
      if (to !== 'workspace' && to !== 'danger-full') continue
      if (!evaluateAuthorization({ persistent: this.ledger }, { kind: 'profile', to }).allowed) continue
      if (PROFILE_ORDER[to] > PROFILE_ORDER[最高]) 最高 = to
    }
    return 最高
  }

  /** 提升（只能升不能降）；成功则**在账本里留一条会话级授权**。 */
  escalate(to: PolicyProfile, meta: EscalationMeta = {}): boolean {
    if (to !== 'workspace' && to !== 'danger-full') return false
    if (PROFILE_ORDER[to] <= PROFILE_ORDER[this.profile]) return false
    this.ledger = authorize(this.ledger, { kind: 'profile', to }, 'allow', {
      at: meta.at ?? new Date().toISOString(),
      scope: 'session',
      source: { kind: 'runtime', ...(meta.detail !== undefined ? { detail: meta.detail } : {}) },
    }).ledger
    return true
  }

  /**
   * **撤销一次会话内提升**（S-01 新增）：撤销即回落（账本里记一条 `null` 清除 —— 留痕但不参与判定）。
   * **不需要审批**：撤销是**收紧**权限的方向（要用户确认一次「收紧」是反的）。
   * 返回是否真的撤掉了（没提升过 / 撤到比初始档更低 ⇒ false，不记账）。
   */
  revoke(to: EscalatableProfile, meta: EscalationMeta = {}): boolean {
    const key = authorizationKey({ kind: 'profile', to })
    const 条目 = this.ledger[key]
    if (条目 === undefined || 条目.decision !== 'allow') return false
    if (PROFILE_ORDER[to] <= PROFILE_ORDER[this.initial]) return false
    this.ledger = authorize(this.ledger, { kind: 'profile', to }, null, {
      at: meta.at ?? new Date().toISOString(),
      scope: 'session',
      source: { kind: 'runtime', ...(meta.detail !== undefined ? { detail: meta.detail } : {}) },
      reason: '撤销会话内提升',
    }).ledger
    return true
  }

  /** **枚举**：本会话的档位授权（谁在什么时候批准/撤销了哪一档）。 */
  get authorizations(): AuthorizationView {
    return authorizationView({}, this.ledger)
  }

  /** 本会话账本的快照（判据与宿主用；`persistedLedger` 对它恒为空 = 不落盘）。 */
  get ledgerSnapshot(): AuthorizationLedger {
    return { ...this.ledger }
  }
}

/** escalate 工具：agent 请求提升权限档位，用户审批后提升。无通道 → fail-closed（不静默放行）。 */
export function createEscalationTool(escalation: ProfileEscalation, askUser?: (q: string) => Promise<boolean>): Tool {
  return {
    name: ESCALATE,
    readOnly: true, // 元数据工具（仅改进程内 profile 状态，无外部副作用）
    capability: 'plan', // 复用 plan 行为指引装配（低权重，escalate 是自主能力）
    description:
      '请求提升权限档位（read-only → workspace → danger-full），需要用户确认。当前权限不足（如 read-only 下需写文件/跑副作用命令）时调用，用户同意后临时提升（本次会话内）。'
      + '另可 `action: "revoke"` **撤销**本次会话里已获得的提升（回落，不需要确认）——不再需要高权限时用它把权限收回去。',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', enum: ['workspace', 'danger-full'], description: '目标档位（提升时只能比当前高；撤销时说撤销哪一档）' },
        action: { type: 'string', enum: ['grant', 'revoke'], description: '缺省 grant（提升，需用户确认）；revoke = 撤销该档提升（回落，无需确认）' },
      },
      required: ['to'],
    },
    async run(input) {
      const to = input.to as PolicyProfile
      if (to !== 'workspace' && to !== 'danger-full') {
        return { kind: 'error', message: `${ESCALATE}: to 须为 workspace 或 danger-full` }
      }
      // 动作用词刻意**不叫工具名**：结构门（`tool-names.test.ts`）禁止在工具名位置出现字面量，
      // 「提升」这个动作叫 `grant`（缺省），撤销叫 `revoke`——两者都不是工具名。
      const 撤销动作 = input.action === 'revoke'
      if (撤销动作) {
        // **撤销不需要审批**：它只把权限收回（安全方向）。此前提升过就只能等进程结束。
        const ok = escalation.revoke(to, { detail: `${ESCALATE} 工具（撤销）` })
        return ok
          ? { kind: 'success', output: `已撤销 ${to} 的会话内提升，当前档位 ${escalation.profile}` }
          : { kind: 'error', message: `${ESCALATE}: ${to} 当前没有可撤销的提升（当前档位 ${escalation.profile}）` }
      }
      if (!askUser) {
        return { kind: 'error', message: `${ESCALATE}: 无交互通道，无法审批（fail-closed）` }
      }
      const allow = await askUser(`是否提升权限到 ${to}？`)
      if (!allow) return { kind: 'error', message: `${ESCALATE}: 用户拒绝提升权限` }
      if (!escalation.escalate(to, { detail: `${ESCALATE} 工具（用户批准）` })) {
        return { kind: 'error', message: `${ESCALATE}: 不能提升到 ${to}（当前已是 ${escalation.profile}）` }
      }
      return { kind: 'success', output: `权限已提升到 ${to}` }
    },
  }
}
