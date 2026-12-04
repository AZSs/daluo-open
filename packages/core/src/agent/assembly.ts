/**
 * 工具装配（**唯一入口**）：daluoTools + LSP（注入面，引擎在 @daluo/lsp——2026-11-05 第 6 刀拆出）
 * + MCP（`DALUO_MCP_SERVERS`）+ 会话检索索引。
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
import { createPowershellTool, resolvePowershell } from './tools/powershell.ts'
import type { SessionIndex } from '../session/search-index.ts'
import { mcpAssemblyFromEnv, mcpTrustAnnotations } from '../mcp/assembly.ts'
import type { McpEnvServer } from '../mcp/env.ts'
import { 校验工具组目录 } from './tool-groups.ts'
import { createSessionSearchTool } from './tools/session-search.ts'
import { createSessionReadTool } from './tools/session-read.ts'
import { createDocsSearchTool } from './tools/docs-search.ts'
import { createGitCommitTool } from './tools/git-commit.ts'
// computer use 已拆出 core（2026-11-05 内核边界收敛第 2 刀，@daluo/computer-use 能力包）：
// core 不再装配它——CLI（setupSession）/ server（buildTools）/ MCP（runMcpCommand）三个载体各自
// 调 createComputerUseForWorkspace 接线（env 门 / 目录约定在能力包里，行为与拆前逐字一致）。
import { createRepoGraphTool } from './tools/repo-graph.ts'
import { createWorktreeTool } from './tools/worktree.ts'
import { createNotifyTool } from './tools/notify.ts'
import { createReportFindingsTool } from './tools/report-findings.ts'
import { createWebVerifyTool } from './tools/web-verify.ts'
import { createDesktopVerifyTool } from './tools/desktop-verify.ts'
import { createMonitorTool } from './tools/monitor.ts'
import { resolveSessionIndex, sessionsDirOf, toolResultsDirOf } from '../session/project-paths.ts'
import { resolveDocIndex } from '../docs/doc-index.ts'
import { installEnvPassthroughFromSettings } from '../authorization/env-passthrough.ts'
import type { DiagnosticsProbeFn } from '../plugin/post-edit-diag.ts'
import { createWebSearchTool } from './tools/web-search.ts'

export interface ToolAssembly {
  tools: Tool[]
  // memory（projects + global 记忆 store）**已随引擎拆出 core**（2026-11-05 第 5 刀）：三工具与
  // restoreMemoryStores 在 @daluo/memory，载体（cli/server/mcp）自己装配——内核不再恢复记忆。
  /** write/edit 后置诊断 probe（未配 LSP → undefined）。 */
  probe?: DiagnosticsProbeFn
  /**
   * 会话检索索引（spec/derived-index.md 第一实例）；`DALUO_SEARCH_INDEX=off` 时为 undefined。
   * **为什么把它露出来**：索引是**有状态派生件**（一个库句柄 + 同步状态），宿主面（如 server 的 `/search`）
   * 该复用它，而不是各开一个句柄、各同步一遍。
   */
  sessionIndex?: SessionIndex
  /** 关全部外部资源（LSP server + MCP server + 检索索引；幂等）。 */
  close(): Promise<void>
}

export interface AssembleToolsInput {
  cwd: string
  env: NodeJS.ProcessEnv | Record<string, string | undefined>
  /**
   * **平台**（缺省 `process.platform`）：目前只影响「要不要挂 `powershell`」。
   * 注入它是为了让**工具表闸**平台稳定——闸在一个固定平台上跑，不该因为开发者用的是 Windows 而恒红
   * （`T-03` 第二轮审查 P1）。
   */
  platform?: NodeJS.Platform
  /**
   * LSP 装配（**注入面**，2026-11-05 第 6 刀拆出 core——引擎在 @daluo/lsp 能力包）。
   * 内核管「怎么合并」：tool 进 tools、probe 透出给宿主面、close 纳入收口；引擎管「怎么起」
   * （env 解析 + 探测 + 单 manager）。缺省不挂（LSP 是可选能力，删了照样跑完一轮）。
   * 载体用 `createLspAssemblyForEnv(cwd, env)`（@daluo/lsp）产出后注入——env 门在能力包里。
   */
  lsp?: LspAssemblyInput
  /** 是否按 env 挂 MCP 工具（缺省 true）。 */
  enableMcp?: boolean
  /** 插件包声明的 MCP server（显式 env 同名时 env 胜）。 */
  mcpServers?: readonly McpEnvServer[]
  /** 是否挂会话检索索引（缺省 true；`DALUO_SEARCH_INDEX=off` 亦关闭）。 */
  enableSessionIndex?: boolean
  /** 是否挂文档检索索引（缺省 true；`DALUO_DOC_INDEX=off` 亦关闭）。工具本身始终注册。 */
  enableDocIndex?: boolean
}

/** LSP 注入面形状（@daluo/lsp 的 `LspAssembly` 结构同构——内核只认这份合同，不 import 引擎）。 */
export interface LspAssemblyInput {
  tool: Tool
  probe: DiagnosticsProbeFn
  close(): Promise<void>
}

/**
 * 搜索端点（`DALUO_WEB_SEARCH_URL` + 可选 `DALUO_WEB_SEARCH_KEY`）的一次性校验。
 *
 * 空串视作没配；非 http(s) 视为配错（抛，不静默降级）；**给了 key 就必须 https**（明文发 Bearer 不允许）。
 * **必须在任何会起外部资源的装配之前调用**：坏值若在 `mcpAssemblyFromEnv` 之后抛，调用方拿不到
 * `ToolAssembly` ⇒ `mcp.close()` 永不执行，MCP 子进程成孤儿（2026-11-25 两轮独立审查各抓到一半）。
 */
function 输入搜索端点(env: AssembleToolsInput['env']): string | undefined {
  const raw = env.DALUO_WEB_SEARCH_URL?.trim()
  if (raw === undefined || raw === '') return undefined
  if (!/^https?:\/\//i.test(raw)) {
    throw new Error(`DALUO_WEB_SEARCH_URL 必须是 http(s) 的完整 URL（收到 ${JSON.stringify(raw)}）——配错了就别猜`)
  }
  const key = env.DALUO_WEB_SEARCH_KEY?.trim()
  if (key !== undefined && key !== '' && !/^https:\/\//i.test(raw)) {
    throw new Error('DALUO_WEB_SEARCH_KEY 只允许配在 https 端点上——明文 http 会把 Bearer 发上网')
  }
  return raw
}

export async function assembleTools(input: AssembleToolsInput): Promise<ToolAssembly> {
  const { cwd, env } = input

  // 授权面（S-01，spec/authorization.md）：把「被显式放行的敏感环境变量」接到子进程环境那条路上。
  // **单点装配**：所有产品入口（CLI run/chat、MCP、HTTP 服务、库调用）都经过本函数；不在这里装，
  // 账本上写着「已放行」而子进程仍读不到——那就是装饰（判据真跑子进程看得到/看不到）。
  installEnvPassthroughFromSettings()

  // LSP（第 6 刀拆出 core）：引擎在 @daluo/lsp，env 解析 + 探测 + 单 manager 都在能力包；
  // 内核只认注入面（tool / probe / close）。`enableLsp` 老开关随引擎走了——不注入就是不挂，
  // 行为与「env 没配 ⇒ 不挂」一致。
  const lsp = input.lsp

  /**
   * 搜索端点（没配 ⇒ 不挂 `web_search`）。**必须在任何会起外部资源的装配之前**校验：
   * 坏值当场抛；如果抛在 `mcpAssemblyFromEnv` **之后**，调用方拿不到 `ToolAssembly` ⇒ `mcp.close()` 永远不被
   * 调用，MCP 子进程就成了孤儿（2026-11-25 第一轮独立审查指出的真 bug）。
   */
  const 搜索端点 = 输入搜索端点(env)

  // MCP 多 server（spec/mcp-client.md 演进）
  // 截图这类非文本块的落盘目录：`<cwd>/.daluo/tool-results/mcp-images`（spec/mcp-client.md 决策 6 演进）
  /**
   * MCP 全局信任开关（`DALUO_MCP_TRUST_ANNOTATIONS`，缺省关）。**参数先于连接求值**：坏值在这里
   * fail loud，不会先起 server 再抛（见本函数头「必须在任何会起外部资源的装配之前」那条纪律）。
   */
  const mcp = (input.enableMcp ?? true)
    ? await mcpAssemblyFromEnv(env, {
        artifactDir: join(toolResultsDirOf(cwd), 'mcp-images'),
        trustAnnotations: mcpTrustAnnotations(env),
        ...(input.mcpServers === undefined ? {} : { extraServers: input.mcpServers }),
      })
    : undefined

  // 会话检索索引（spec/derived-index.md 第一实例）：DALUO_SEARCH_INDEX=off 关闭，缺省开启
  const sessionIndex = (input.enableSessionIndex ?? true) ? resolveSessionIndex(cwd, env) : undefined
  // 文档检索索引（spec/doc-retrieval.md）：与会话索引不同库（C4 独立故障边界）
  const docIndex = (input.enableDocIndex ?? true) ? resolveDocIndex(cwd, env) : undefined

  /**
   * **Windows 的命令面**（`T-03`）：只在真有 PowerShell 的 win32 上挂（或显式 `DALUO_POWERSHELL`）。
   * 判据（`check:tools-table`）跑固定 env 且不在 win32 ⇒ 它**不进表**，与 `web_search` 同一条口径
   * （条件注册的工具写进表里恒红）。
   */
  const powershell = resolvePowershell({ env, ...(input.platform === undefined ? {} : { platform: input.platform }) })

  const tools: Tool[] = [
    ...daluoTools,
    ...(powershell === undefined ? [] : [createPowershellTool({ resolve: () => powershell })]),
    ...(lsp ? [lsp.tool] : []),
    ...(mcp?.tools ?? []),
    // 跨会话检索（只读派生，目录注入；有索引走索引，不可用自动回落扫描）
    createSessionSearchTool(sessionsDirOf(cwd), sessionIndex ? { index: sessionIndex } : {}),
    // 文档检索（只读派生）：索引不可用时回落扫描，输出里如实标出走的哪条路
    createDocsSearchTool(cwd, docIndex ? { index: docIndex } : {}),
    // 原文回查（P0-5）：按 seq 读回会话原始事件（无当前会话上下文 ⇒ 需显式 session=文件名）
    createSessionReadTool(sessionsDirOf(cwd)),
    // 终端工具已拆出 core（2026-11-05，第 3 刀）：@daluo/terminal 的 createTerminalTool
    // 由三载体（cli setupSession / cli mcp / server buildTools）自己接线，内核不再装配它。
    // 提交工具（spec/web-git.md 演进节）：按会话归属收窄的**唯一** git 写动作（没有 push）
    createGitCommitTool({ cwd }),
    // 代码结构图（spec/code-graph.md）：只读派生索引查询。始终注册——索引缺失时返回**可行动的错误**
    // （告诉模型怎么建索引），而不是把工具藏起来（藏起来等于「结构性问题只能 grep」）
    createRepoGraphTool(cwd),
    // 编排类（`P2`，spec/tools.md 演进「编排类工具面」）：并行隔离 / 提醒人 / 等产物变化
    createWorktreeTool({ cwd }),
    createNotifyTool(),
    // 结构化评审发现（`spec/code-review.md`）：只读工具，任何会话都能用；呈现层消费它的 `data.findings`。
    createReportFindingsTool(),
    // 网页验证驱动（`spec/verify.md` §3）：Playwright 按需加载，没装就给可行动的安装提示
    createWebVerifyTool(),
    // 桌面端验证（`spec/verify.md` §3）：Playwright `_electron`，同样按需加载
    createDesktopVerifyTool(),
    createMonitorTool({ cwd }),
    /**
     * 联网搜索（`T-01`，`spec/web-fetch.md` 演进节）。**只在配了端点时注册**：没配就等于模型看不到这个工具
     * （而不是看到一个每次都说「未配置」的空壳——那是自证是壳）。
     */
    ...(搜索端点 === undefined ? [] : [createWebSearchTool({ url: 搜索端点, ...(env.DALUO_WEB_SEARCH_KEY?.trim() ? { key: env.DALUO_WEB_SEARCH_KEY.trim() } : {}) })]),
  ]
  /**
   * 收口：装配出来的资源只在这里关一次（成功路径由调用方 `close()`，失败路径由下面的 catch）。
   *
   * **每个资源各 try 一次**（`2026-12-04` 第三轮对抗）：第一版是顺序 `await`，`lsp.close()` 一抛，
   * 后面的 MCP 子进程与两个索引**全都不关**——而本函数存在的理由恰恰是「别漏关」。而且它会把
   * 那个 close 的错误冒出去，把调用方真正关心的原始错误（比如「工具组写了不存在的工具名」）盖掉。
   * 现在：全都试一遍，正常路径抛第一个错；失败路径把 close 的错误整个吞掉（原始错误更重要）。
   */
  const 收口 = async (吞错 = false): Promise<void> => {
    let 首个错: unknown
    for (const 关 of [async () => lsp?.close(), () => mcp?.close(), () => sessionIndex?.close(), () => docIndex?.close()]) {
      try {
        await 关()
      } catch (错误) {
        首个错 ??= 错误
      }
    }
    if (!吞错 && 首个错 !== undefined) throw 首个错
  }
  /**
   * 工具组声明**只在全量装配目录校验一次**（`V-07` P0）：组值里写了不存在的工具名在启动时 fail loud；
   * 子会话（验证者/子代理/角色/workflow node）的工具面是收窄子集，**不再重复校验**。
   *
   * **必须在 try 里**（2026-12-04 外部审计 `session-runtime.md`）：这道校验只能排在 MCP 工具并进来
   * **之后**（组值可以写 MCP 工具名，提前校验会把它们误判成不存在），而那时 MCP 子进程、会话索引、
   * 文档索引都已经起来了。裸抛 ⇒ 调用方拿不到 `ToolAssembly` ⇒ `close()` 永不可达，MCP 子进程成孤儿、
   * 索引句柄泄漏。所以抛之前先把已起的收掉再原样 rethrow（与本函数头 `搜索端点` 那条纪律同一目的：
   * 那一条能提前就提前，这一条提前不了就兜住）。
   */
  try {
    校验工具组目录(env.DALUO_TOOL_GROUPS, tools.map((t) => t.name))
  } catch (错误) {
    await 收口(true) // 收口自己的错误吞掉：原始错误（工具组配错）才是调用方要知道的
    throw 错误
  }
  return {
    tools,
    ...(lsp ? { probe: lsp.probe } : {}),
    ...(sessionIndex ? { sessionIndex } : {}),
    close: () => 收口(),
  }
}
