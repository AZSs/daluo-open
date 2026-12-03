/** CLI `--agent` 的加载与错误映射（run/chat/tui 共用；加载失败统一 exit 42）。 */
import { agentProfileRoots, listAgentProfileNames, loadAgentProfile, type AgentProfile } from '@daluo/core'

import { CliUsageError } from './errors.ts'
import { userConfigDir } from './user-config.ts'

export function loadCliAgentProfile(
  name: string,
  input: { cwd: string; env: Record<string, string | undefined>; configHome?: string },
): AgentProfile {
  const 根 = agentProfileRoots(input.cwd, input.configHome ?? userConfigDir(), input.env)
  try {
    return loadAgentProfile(name, 根)
  } catch (error) {
    const 可用 = listAgentProfileNames(根)
    throw new CliUsageError(
      `--agent ${name} 加载失败：${error instanceof Error ? error.message : String(error)}` +
        (可用.length > 0 ? `（可用：${可用.join('、')}）` : '（当前没有可用 agent 档）'),
    )
  }
}
