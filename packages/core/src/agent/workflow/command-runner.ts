/**
 * workflow 波间门的命令执行器（`V-07` 审查 P1-3）：门由**主控自己**跑命令——若 `bash` 被工具组
 * 分组且尚未激活，不能借「门」绕过组门，明确拒绝（门因此判定不通过），不静默放行。
 *
 * 抽成独立模块：`runner.ts` 顶在源码预算 ceiling 上；这段是自包含的「门 → 命令」适配。
 */
import type { Tool, ToolOutcome } from '../tool.ts'
import type { ToolGroupsConfig } from '../tool-groups.ts'
import { BASH, LOAD_TOOLS } from '../tools/names.ts'

export function 波间命令运行器(input: {
  bash: Tool
  工具组: ToolGroupsConfig | undefined
  /** 会话激活态（来自 fold：`log.state.activatedToolGroups`）。 */
  activated: () => readonly string[]
}): (command: string) => Promise<ToolOutcome> {
  return (command) => {
    const 激活 = new Set(input.activated())
    if (input.工具组 !== undefined && !input.工具组.可见(BASH, 激活)) {
      return Promise.resolve({
        kind: 'error' as const,
        message: `bash 属于工具组 ${input.工具组.组们(BASH).join(' / ')}，尚未激活：先调用 ${LOAD_TOOLS} 激活（波间门不执行命令）。`,
      })
    }
    return input.bash.run({ command })
  }
}
