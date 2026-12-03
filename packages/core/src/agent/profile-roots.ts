/**
 * **档目录的组成**（`spec/agent-profiles.md`）：用户级 `<configDir>/agents` 要不要读。
 *
 * 为什么需要一个旋钮（这是本文件存在的唯一理由）：默认口径是「用户级覆盖项目级」（与人格一致），
 * 于是 `~/.config/daluo/agents/bug-fix.md` 存在时，项目里的 `bug-fix.md` **静默失效**。
 * 对通用产品这是对的；但对「档内容归项目、跟仓库版本化」的部署，它等于项目定义被家目录悄悄劫持：
 * 开发者本机能跑（家目录塞了份调试档）、容器里同一请求是另一套工具面/模型/提示词，
 * 而 `feature-phase-name` 之类的成本归因跟着漂，没有一处会说「我用了哪一份」。
 *
 * 所以把它做成**部署可声明**的：`DALUO_AGENT_PROFILE_USER=0` ⇒ 只读项目级。
 * 它管的是「读不读那一层目录」，**不碰档内容**（档内容仍然只能是项目里的文件）。
 *
 * 坏值 fail loud（与 `DALUO_MEMORY` 同形状）：写成 `abc` 若当「开」，运维会以为已经项目独占，
 * 实际家目录里的调试档还在生效——那正是本仓反复记的「写了却不生效」。
 */
import { join } from 'node:path'

import { pluginAgentProfileRoots as 插件档目录s } from './plugin-agents.ts'

/** 旋钮名（`scripts/config-registry.ts` 登记同一份，闸双向穷尽校验）。 */
export const 用户级档目录旋钮 = 'DALUO_AGENT_PROFILE_USER'

/** 用户级档目录读不读（缺省读，与改动前逐字一致）。 */
export function 用户级档目录开着(env: Record<string, string | undefined>): boolean {
  const raw = (env[用户级档目录旋钮] ?? '').trim().toLowerCase()
  if (raw === '' || raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false
  throw new Error(`${用户级档目录旋钮}=${raw} 不认识：写 1/0（true/false、on/off 也认；不设 = 读用户级）`)
}

/**
 * 一个档目录 + 它属于哪一级。
 *
 * **`scope` 必须由这里给出，不能事后从路径反推**：曾用
 * `dirname(profile.source) === join(configDir, 'agents')` 判「用户级还是项目级」，那依赖三个没写进
 * 任何契约的前提（`agentProfileDirs` 的拼接结果与 `configDir` 逐字相同、没有尾斜杠差异、没有
 * symlink / 大小写差异）。任一处不成立就静默判成 `project`——而「project」正是看起来正常的那个值，
 * 判错了没人会发现。命中的是第几个目录，`loadAgentProfile` 在循环里**本来就知道**。
 */
export interface AgentProfileRoot {
  dir: string
  scope: 'user' | 'project' | 'plugin'
  /** 插件来源（scope=plugin 时由 pluginAgentProfileRoots 填）。 */
  plugin?: string
  /**
   * 安全文件映射（插件根用）：命名空间名 → 已校验的绝对路径。
   * 普通 user/project 根不填，仍按 `<dir>/<name>.md` 读。
   */
  files?: ReadonlyMap<string, string>
}

/**
 * 这一轮该去哪几个目录找档（**顺序即优先级，先者胜**）。
 *
 * 判定只有这一处：装配点各写一遍「要不要加用户级目录」迟早漂（一处读了、一处没读，
 * 同一台机器上两个入口的装配就是两件事）。`scope` 也在这里定，顺着同一个顺序传下去。
 */
export function agentProfileRoots(
  projectRoot: string,
  configDir: string,
  env: Record<string, string | undefined>,
): AgentProfileRoot[] {
  const 项目级: AgentProfileRoot = { dir: join(projectRoot, '.daluo', 'agents'), scope: 'project' }
  return [
    ...(用户级档目录开着(env) ? [{ dir: join(configDir, 'agents'), scope: 'user' as const }] : []),
    项目级,
    ...插件档目录s(configDir),
  ]
}
