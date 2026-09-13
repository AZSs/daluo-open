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
import { readFileSync } from 'node:fs'
import { Context } from '@daluo/cordis'
import { ToolRegistry, executeCall, serveMcpStdio } from '@daluo/core'
import { assembleTools, applyDefaultPolicy, parseProfileEnv, restoreMemoryStores } from './cli-shared.ts'

/** 版本单一来源：读本包 package.json（源码直跑与 bundle 产物都能对上）。 */
function cliVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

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
  const assembly = await assembleTools({ cwd: cmd.cwd, env: cmd.env, memory })
  const decision = new Context()
  applyDefaultPolicy(decision, cmd.cwd, { profile: parseProfileEnv(cmd.env) })
  const registry = new ToolRegistry()
  registry.registerMany(assembly.tools)
  // 服务生命周期内共用（见文件头：否则 read-first 门对外部客户端不可通过）
  const readSet = new Set<string>()
  const fileState = new Map<string, import('@daluo/core').FileStamp>()
  let seq = 0

  try {
    await serveMcpStdio(
      {
        tools: assembly.tools,
        callTool: async (name, args) => {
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
    // 关外部资源（LSP server / MCP client / 检索索引）——不关会留下孤儿子进程
    registry.disposeAll()
    await assembly.close()
  }
}
