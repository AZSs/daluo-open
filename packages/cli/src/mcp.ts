/**
 * `daluo mcp` —— 把 daluo 的工具面作为 **MCP server**（stdio）暴露出去，让别的 agent 消费
 * （能力差距审计 B2）。与 `ls`/`config` 同列：**不需要 LLM 凭证**（这是工具服务，不是 agent 会话）。
 *
 * **暴露面同源**：直接用 `assembleTools()` 的产物——即 agent 实际拿到的那份工具面，
 * 不另列清单（否则「MCP 声称有 X，agent 拿不到 X」就是谎报，且两处维护必然漂移）。
 *
 * **默认只读收窄**：只暴露 `readOnly` 工具。外部 agent 不该一上来就能在本机跑 bash / 改文件；
 * 放开要显式 `daluo mcp --all-tools`。
 *
 * **执行走同一条 dispatch**：`executeCall` 是 agent 循环用的那一个（policy / 文件门 / 去重 /
 * 结果预算全在链上），所以暴露出去的调用**绕不过策略**。
 *
 * **会话态跨调用保持**：`readSet`/`fileState` 在服务生命周期内共用一份——否则「先 read 再
 * write」的 read-first 门对外部客户端永远不可能通过（每次调用都当新会话就永远是首次读）。
 */
import { Context } from '@daluo/cordis'
import { ToolRegistry, assembleDecisionContext, executeCall, mergeTools, serveMcpStdio } from '@daluo/core'
import type { ToolOutcome } from '@daluo/core'
import { assembleProductTools, parseProfileEnv, restoreMemoryStores } from './cli-shared.ts'
import { 收尾后台任务 } from './background-teardown.ts'
import { 无会话暴露面, 解析工具组 } from '@daluo/core/internal'
// computer use 能力包（2026-11-05 拆出 core）：**暴露面同源**不变式要求 MCP 面与 agent 面一致——
// agent（CLI setupSession）装配了 CUA，这里同样装配（env 门在能力包里，缺省 off）。
import { createComputerUseForWorkspace } from '@daluo/computer-use'
import { createTerminalTool } from '@daluo/terminal'
import { forgetTool, recallTool, rememberTool } from '@daluo/memory'
import { RUN_AGENT, createRunAgentTool } from './mcp-agent.ts'
import { cliVersion } from './version.ts'

export interface McpCommandInput {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** `--all-tools`：放开只读收窄（暴露全部装配面）。 */
  allTools?: boolean
  /** 测试可注入 IO；缺省 stdin/stdout。 */
  input?: NodeJS.ReadableStream
  output?: NodeJS.WritableStream
}

export async function runMcpCommand(cmd: McpCommandInput): Promise<void> {
  const memory = await restoreMemoryStores(cmd.cwd)
  const [内核assembly, cua] = await Promise.all([
    // 产品装配（第 6 刀）：LSP 注入在这里收口——MCP 暴露面与 agent 面同源（缺它就反向违背「暴露面同源」）
    assembleProductTools({ cwd: cmd.cwd, env: cmd.env }),
    createComputerUseForWorkspace({ cwd: cmd.cwd, env: cmd.env }),
  ])
  // terminal 工具与 CUA 同款道理（暴露面同源）：agent 面常驻 terminal，MCP 面就也得有——
  // 否则「MCP 声称有 X，agent 拿不到 X」反向成了「agent 有 X，MCP 缺 X」。
  // memory（第 5 刀拆出 core）：三工具与 terminal 同款就地扩层——暴露面同源（agent 面有 memory
  // 工具，MCP 面就也有）。
  const assembly = {
    ...内核assembly,
    tools: [
      ...内核assembly.tools,
      rememberTool(memory), recallTool(memory), forgetTool(memory),
      createTerminalTool({ cwd: cmd.cwd }),
      ...(cua?.tools ?? []),
    ],
  }
  // 决策点装配（spec/plugin-system.md 决策 6）：与 CLI/server **同一份**（MCP 无 LLM/无 LSP ⇒
  // 只出 policy 一条；用户插件在这里同样生效）。
  const plugins = await assembleDecisionContext({
    cwd: cmd.cwd,
    env: cmd.env,
    // R24：内置工具表交进来，合并（内置 + 插件）在 core 里做一次
    builtinTools: assembly.tools,
    policy: { profile: parseProfileEnv(cmd.env) },
  })
  const decision = plugins.ctx
  /**
   * **工具组**（`V-07` 审查 P1-3 的决定）：MCP 服务**没有会话**、没有 `load_tools` 的激活通道
   * ⇒ 配置了分组时**不暴露分组内工具**（暴露 = 永远不可用，是谎报）。未分组工具照常暴露。
   * 组声明也挂到 registry：客户端若硬调一个没暴露的分组工具，`executeCall` 的组门同样拒绝。
   */
  const 工具组 = 解析工具组(cmd.env.DALUO_TOOL_GROUPS)
  const 暴露工具 = 无会话暴露面(assembly.tools, 工具组)
  const registry = new ToolRegistry()
  registry.toolGroups = 工具组
  // 工具面：**已经是内置 + 插件的合并结果**（R24；撞名判定只有一份，见 mergeTools）
  registry.registerMany(plugins.tools)
  // 服务生命周期内共用（见文件头：否则 read-first 门对外部客户端不可通过）
  const readSet = new Set<string>()
  const fileState = new Map<string, import('@daluo/core/internal').FileStamp>()
  let seq = 0

  /** `ToolOutcome` → MCP `{content, isError}`（两条执行路径共用同一渲染）。 */
  const render = (outcome: ToolOutcome): { content: string; isError: boolean } => {
    if (outcome.kind === 'error') return { content: outcome.message, isError: true }
    const text = typeof outcome.output === 'string' ? outcome.output : JSON.stringify(outcome.output)
    return { content: text.length > 0 ? text : '(无输出)', isError: false }
  }

  try {
    await serveMcpStdio(
      {
        // run_agent **无条件入册**：它 `readOnly: false`，默认只读收窄自动把它挡在外面，
        // `--all-tools` 才暴露——边界复用既有语义，不新增开关，也不让清单两处维护。
        tools: [...暴露工具, createRunAgentTool({ cwd: cmd.cwd, env: cmd.env, tools: assembly.tools, decision, memory })],
        callTool: async (name, args, ctx) => {
          if (name === RUN_AGENT) {
            // run_agent 不在 registry 里（也不该走 policy 路径门——它自己要跑完整会话）；
            // 按次构造以带上本次 ctx（进度通知 + 取消信号）。
            const tool = createRunAgentTool({ cwd: cmd.cwd, env: cmd.env, tools: assembly.tools, decision, memory, ctx })
            return render(await tool.run(args, ctx.signal))
          }
          seq += 1
          const { output } = await executeCall(
            decision, registry,
            { toolCallId: `mcp-${seq}`, toolName: name, input: args },
            readSet, fileState,
          )
          const isError = typeof output === 'object' && output !== null && 'error' in output
          const text = typeof output === 'string' ? output : JSON.stringify(output)
          return { content: text.length > 0 ? text : '(无输出)', isError }
        },
        serverInfo: { name: 'daluo', version: cliVersion() },
        ...(cmd.allTools === true ? { readOnlyOnly: false } : {}),
      },
      cmd.input ?? process.stdin,
      cmd.output ?? process.stdout,
    )
  } finally {
    // `--all-tools` 下工具面含 `bash run_in_background`：客户端断开后进程不该被那条命令吊住（issue #48）
    收尾后台任务()
    // 关外部资源（LSP server / MCP client / 检索索引 / CUA）——不关会留下孤儿子进程
    registry.disposeAll()
    await assembly.close()
    await cua?.close()
  }
}
