/**
 * @daluo/team —— Agent Teams + 议会引擎（内核边界收敛第 7 刀，2026-11-05 拆出 core）。
 *
 * **形态**：能力包（同②③⑤⑥）。**留在 core 的四样**（拆分线，用户拍板）：
 * - `team/*` 事件 schema —— 词汇表已冻结（④），是 fold 投影的输入契约；
 * - fold 的 `state.team` 投影 —— 会话检索的一部分（/team 面板的读数来源）；
 * - `team-write-scope` —— fold 的低层依赖（放本包就层序倒挂）；
 * - 路径约定（`core/src/session/team-paths.ts`）—— 磁盘布局契约，内核（verifyPromptPersisted）、
 *   服务端（/team 面板）与本包（peer 执行器）三方消费，不跟引擎走。
 *
 * **接缝**（同⑤⑥的形状）：内核 runner 只认 `TeamAssembly` 注入面——何时挂工具面、
 * `taskSources.members` 怎么回填、peer 的嵌套 run（this.run + 装配继承）全在内核；
 * 本包的 `createTeamAssembly` 产出该注入面——TeamService 构造、六 team 工具、三议会工具。
 *
 * **council 长在 team 之上**（席位即成员，`council-tools` 直接 import TeamService），故同包。
 */
import type { TeamAssembly, TeamAssemblyContext } from '@daluo/core/internal'
import type { Tool } from '@daluo/core'

import { CONVENE_COUNCIL } from './council-names.ts'
import {
  createCouncilCompileTool,
  createCouncilReconveneTool,
  createCouncilTool,
  type CouncilVerdict,
} from './council-tools.ts'
import { createRunPeer } from './peer.ts'
import { TeamService, type TeamConfig } from './service.ts'
import { createTeamTools } from './tools.ts'

// ── 契约跟搬（原 `@daluo/core/internal` 的团队协作态导出面整体迁来，不留垫片）──
// 服务端 /team 端点要读花名册/任务板、/team/claim 要复用同一套 CAS 语义（spec/agent-team.md）。
export { LEAD_ID, LEAD_NAME, TEAM_DEFAULTS, TeamError, TeamService } from './service.ts'
export type {
  MemberLifecycleStatus,
  MemberView,
  TaskQuery,
  TaskQueryResult,
  TaskView,
  TeamServiceOptions,
  WriteScopeWarning,
} from './service.ts'
export { TEAM_MAX_DEPTH, canSpawnTeam } from './peer.ts'
export { createTeamTools } from './tools.ts'
export { createCouncilTool, createCouncilReconveneTool, createCouncilCompileTool } from './council-tools.ts'
export type { CouncilPillar, CouncilSeatSpec, CouncilVerdict } from './council-tools.ts'
export { CONVENE_COUNCIL } from './council-names.ts'

/** `createTeamAssembly` 的入参（对齐旧 RunInput 的 `teamConfig` / `teamService` / `onTeamService`）。 */
export interface CreateTeamAssemblyOptions {
  /** 团队配置（旧 `teamConfig`——成员上限 / 收件箱上限 / 成员预算等，缺省 TEAM_DEFAULTS）。 */
  config?: Partial<TeamConfig>
  /** 复用的团队服务（旧 `teamService`——peer 场景由 Root 注入；不传 = Root 自建）。 */
  service?: TeamService
  /**
   * Root 自建服务后回调一次（旧 `onTeamService`——peer 复用注入实例，不回调）：
   * `/team` 面板的「运行中」只能来自它。回调发生在 createFor 构造处（对齐拆前语义）。
   */
  onService?: (service: TeamService) => void
}

/**
 * 造团队装配（载体在 run 外调一次，产出递给 `RunInput.teamAssembly`）。
 *
 * `service` 是惰性槽：TeamService 的构造需要 run 级事实（本 run 的 EventLog、runPeer 闭包、
 * 路径解析器），这些在 createFor 时才齐——故 Root 场景在 createFor 里构造；peer 场景
 * 整个 assembly 对象被复用（`bound` 已有值），同一实例 → 同一 Root 日志（共享花名册/任务板）。
 */
export function createTeamAssembly(options: CreateTeamAssemblyOptions = {}): TeamAssembly {
  let bound = options.service
  return {
    get service() {
      return bound
    },
    createFor: (ctx: TeamAssemblyContext): Tool[] => {
      if (!bound) {
        // 旧 runner 的装配段逐字搬来：runPeer 闭包（内核的 this.run 薄包装）+ 串行注记器 +
        // 落 active 前的落盘门禁，三样都是 createFor 的入参（内核递进来的 run 级事实）。
        const runPeer = createRunPeer({
          depth: ctx.depth,
          seatLogFile: ctx.seatLogFile,
          tempLogFile: ctx.tempLogFile,
          run: (input) => ctx.runPeer(input),
        })
        bound = new TeamService(ctx.log, {
          ...options.config,
          spawnPeer: runPeer,
          appendEvent: ctx.appendEvent,
          verifyPromptPersisted: ctx.verifyPromptPersisted,
        })
        options.onService?.(bound)
      }
      // 议会裁决 → 任务板（spec/council.md 决策 12）：裁决从**会话日志**读（它就是
      // convene_council 的 tool/result 输出）——不为已记录的事实再造事件。
      const lastVerdict = (): CouncilVerdict | undefined => {
        const calls = [...ctx.log.state.toolCalls.values()]
        for (let i = calls.length - 1; i >= 0; i -= 1) {
          const c = calls[i]!
          if (c.toolName !== CONVENE_COUNCIL) continue
          const out = c.output as { verdict?: CouncilVerdict } | undefined
          if (out !== undefined && out !== null && typeof out === 'object' && out.verdict !== undefined) return out.verdict
        }
        return undefined
      }
      // 六 team 工具 + 三议会工具（议会**长在 team 之上**：席位就是成员，故仅在有团队装配时挂）。
      return [
        ...createTeamTools({ service: bound, caller: ctx.caller, depth: ctx.depth }),
        createCouncilTool({ service: bound, caller: ctx.caller, seatLogFile: ctx.seatLogFile }),
        createCouncilReconveneTool({ service: bound, caller: ctx.caller, seatLogFile: ctx.seatLogFile }),
        createCouncilCompileTool({ service: bound, caller: ctx.caller, lastVerdict }),
      ]
    },
  }
}
