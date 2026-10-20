/**
 * 工具装配（**唯一入口**）：daluoTools + LSP（`DALUO_LSP_SERVERS`）+ MCP（`DALUO_MCP_SERVERS`）
 * + 记忆工具 + 会话检索索引。
 *
 * **为什么在 core**：CLI（run/chat/tui）、HTTP server、MCP server 三处都要「同一份装配」——
 * 各写一份必然漂移，而漂移已经真实发生过（server 的手写版缺 LSP/MCP 工具、不认
 * `DALUO_SEARCH_INDEX` 开关、记忆只 restore `projects` 漏了 `global`，见 spec/tech-stack.md）。
 * 放在 core 后：**装配面同源**，「HTTP 与 CLI 共享同一份项目记忆」「MCP 暴露的就是 agent 拿到的那份」
 * 这些承诺才有结构保证。
 *
 * 未配 env → 对应能力不挂（零回归）。生命周期归调用方（run 单发 finally close、chat/tui 会话级、
 * MCP server 退出时 close）。
 */
import { join } from 'node:path'

import type { Tool } from './tool.ts'
import { daluoTools } from './tools/index.ts'
import { forgetTool, recallTool, rememberTool, type MemoryStores } from './tools/memory.ts'
import { createLspAssembly } from '../lsp/manager.ts'
import { lspDetectEnabled, parseLspServersEnv } from '../lsp/env.ts'
import { 合并lsp配置, 探测lsp服务 } from '../lsp/detect.ts'
import type { DiagnosticsProbeFn } from '../lsp/diagnostics.ts'
import type { SessionIndex } from '../session/search-index.ts'
import { mcpAssemblyFromEnv } from '../mcp/assembly.ts'
import { createSessionSearchTool } from './tools/session-search.ts'
import { createTerminalTool } from './tools/terminal.ts'
import { createGitCommitTool } from './tools/git-commit.ts'
import { CUA_APPS_FILE, createComputerUseAssembly, type CuaConsent } from '../computer-use/cua-driver.ts'
import type { AskQuestion } from './tools/ask-user-question.ts'
import { createRepoGraphTool } from './tools/repo-graph.ts'
import { resolveSessionIndex, restoreMemoryStores, sessionsDirOf, toolResultsDirOf } from '../session/project-paths.ts'
import { installEnvPassthroughFromSettings } from '../authorization/env-passthrough.ts'

export interface ToolAssembly {
  tools: Tool[]
  /** 记忆 store（projects + global）；`enableMemory: false` 时 undefined。调用方还要拿它做 autoRecall。 */
  memory?: MemoryStores
  /** write/edit 后置诊断 probe（未配 LSP → undefined）。 */
  probe?: DiagnosticsProbeFn
  /**
   * 会话检索索引（spec/derived-index.md 第一实例）；`DALUO_SEARCH_INDEX=off` 时为 undefined。
   * **为什么把它露出来**：索引是**有状态派生件**（一个库句柄 + 同步状态），宿主面（如 server 的 `/search`）
   * 该复用它，而不是各开一个句柄、各同步一遍。
   */
  sessionIndex?: SessionIndex
  /** computer use 的应用同意状态（装配方在运行前可用 `setAsk` 接上问答通道）。 */
  cuaConsent?: CuaConsent
  /** 关全部外部资源（LSP server + MCP server + 检索索引；幂等）。 */
  close(): Promise<void>
}

export interface AssembleToolsInput {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  /** 记忆 store；缺省按项目约定 restore（projects + global）。 */
  memory?: MemoryStores
  /** 是否挂记忆工具（缺省 true）。false → 不挂、`memory` 返回 undefined。 */
  enableMemory?: boolean
  /** 是否按 env 挂 LSP 工具（缺省 true——env 没配就自然不挂）。 */
  enableLsp?: boolean
  /** 是否按 env 挂 MCP 工具（缺省 true）。 */
  enableMcp?: boolean
  /** 是否挂会话检索索引（缺省 true；`DALUO_SEARCH_INDEX=off` 亦关闭）。 */
  enableSessionIndex?: boolean
  /** computer use 的应用同意问答通道（CLI chat/TUI 有；无交互入口不传 ⇒ 只剩允许列表）。 */
  cuaAsk?: AskQuestion
}

export async function assembleTools(input: AssembleToolsInput): Promise<ToolAssembly> {
  const { cwd, env } = input
  const enableMemory = input.enableMemory ?? true
  // 记忆（spec/a4-memory.md）：projects + global 两个 scope——**别只 restore projects**
  // （HTTP 入口曾漏 global，导致那边 recall 少一半）
  const memory = enableMemory ? input.memory ?? (await restoreMemoryStores(cwd)) : undefined

  // 授权面（S-01，spec/authorization.md）：把「被显式放行的敏感环境变量」接到子进程环境那条路上。
  // **单点装配**：所有产品入口（CLI run/chat、MCP、HTTP 服务、库调用）都经过本函数；不在这里装，
  // 账本上写着「已放行」而子进程仍读不到——那就是装饰（判据真跑子进程看得到/看不到）。
  installEnvPassthroughFromSettings()

  // LSP（spec/c3-lsp.md 演进）：工具 + 后置诊断 probe 共用一个 manager（同 config 不双 spawn）
  const lsp开关 = input.enableLsp ?? true
  const 显式lsp = lsp开关 ? parseLspServersEnv(env) : undefined
  if (lsp开关 && !显式lsp && env.DALUO_LSP_SERVERS) {
    console.warn('DALUO_LSP_SERVERS 无效，LSP 工具与后置诊断关闭')
  }
  /**
   * **自动探测兜底**（`G2-59`）：显式配置仍是主角（用户说出口的意图优先），探测只补它没覆盖的扩展名。
   * `DALUO_LSP_DETECT=0` 关掉探测（那时行为与加这条之前逐字相同）。探测**不 spawn**任何东西 ——
   * 登记的是配置，真正的进程还是懒起（`LspServer.ensure`）。
   */
  const lspConfigs = lsp开关
    ? 合并lsp配置(显式lsp ?? [], lspDetectEnabled(env) ? 探测lsp服务({ cwd, env }) : [])
    : undefined
  const lsp = lspConfigs && lspConfigs.length > 0 ? createLspAssembly(lspConfigs) : undefined

  // MCP 多 server（spec/mcp-client.md 演进）
  // 截图这类非文本块的落盘目录：`<cwd>/.daluo/tool-results/mcp-images`（spec/mcp-client.md 决策 6 演进）
  const mcp = (input.enableMcp ?? true)
    ? await mcpAssemblyFromEnv(env, { artifactDir: join(toolResultsDirOf(cwd), 'mcp-images') })
    : undefined

  // computer use（spec/mcp-client.md 演进节 + TODO.md 取源）：**缺省 off**，`DALUO_COMPUTER_USE=cua-driver` 才挂。
  // 工具的声明一律 external ⇒ 受限档 ask、plan deny（policy 那条既有门，不新开一套）；截图与 MCP 同处置。
  const computerUse = await createComputerUseAssembly({ env, artifactDir: join(toolResultsDirOf(cwd), 'cua-images'), allowedAppsFile: join(cwd, '.daluo', CUA_APPS_FILE), ...(input.cuaAsk === undefined ? {} : { ask: input.cuaAsk }) })

  // 会话检索索引（spec/derived-index.md 第一实例）：DALUO_SEARCH_INDEX=off 关闭，缺省开启
  const sessionIndex = (input.enableSessionIndex ?? true) ? resolveSessionIndex(cwd, env) : undefined

  const tools: Tool[] = [
    ...daluoTools,
    ...(lsp ? [lsp.tool] : []),
    ...(mcp?.tools ?? []),
    ...(memory ? [rememberTool(memory), recallTool(memory), forgetTool(memory)] : []),
    // 跨会话检索（只读派生，目录注入；有索引走索引，不可用自动回落扫描）
    createSessionSearchTool(sessionsDirOf(cwd), sessionIndex ? { index: sessionIndex } : {}),
    // 终端工具（spec/policy.md 演进节）：常驻交互式 shell。**cwd 在这里注入**（同 session-search 的做法）；
    // 权限与围栏不在这里判——policy 注入 `sandbox`/`shellTier`，工具只按注入的那份执行（见该文件头）。
    createTerminalTool({ cwd }),
    // 提交工具（spec/web-git.md 演进节）：按会话归属收窄的**唯一** git 写动作（没有 push）
    createGitCommitTool({ cwd }),
    ...(computerUse?.tools ?? []),
    // 代码结构图（spec/code-graph.md）：只读派生索引查询。始终注册——索引缺失时返回**可行动的错误**
    // （告诉模型怎么建索引），而不是把工具藏起来（藏起来等于「结构性问题只能 grep」）
    createRepoGraphTool(cwd),
  ]
  return {
    tools,
    ...(memory ? { memory } : {}),
    ...(lsp ? { probe: lsp.probe } : {}),
    ...(sessionIndex ? { sessionIndex } : {}),
    ...(computerUse ? { cuaConsent: computerUse.consent } : {}),
    close: async () => {
      await lsp?.close()
      mcp?.close()
      await computerUse?.close()
      sessionIndex?.close()
    },
  }
}
