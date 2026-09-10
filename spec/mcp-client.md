# MCP 客户端 v1（local stdio，roadmap C2）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio 子进程 5 用例全绿）**。引外部工具进 daluo 的主通道：MCP（Model Context Protocol）local stdio server。**演进（2026-09-09）：remote streamable-http + 产品多 server 装配已接**（见「演进」节）。
> 自研最小实现，不引重型 SDK——JSON-RPC 2.0 over stdio（newline-delimited JSON）+ 工具注册进 daluo Tool。
> 对照 compat-sirius G 面「MCP 客户端 C2」；sirius/claudecode 有完整 MCP 体系，daluo 取最小闭环：能连一个真实 stdio server 并调它的工具。

## Problem Statement

daluo 内置工具集外，需要接入外部工具（编译器/lint/db/内部服务…）。MCP 是标准通道。v1 范围 = **local stdio**（子进程 + stdin/stdout JSON-RPC），覆盖最常见的本地 server；remote http/OAuth、SSE、OAuth 留后续（触发场景再长）。

## Solution

### 领域语言
- **JSON-RPC 2.0 over stdio**：每请求 `{jsonrpc:'2.0',id,method,params}`，stdout 逐行（newline-delimited JSON）；stderr 供日志。
- **initialize**：启动握手（protocolVersion/capabilities/clientInfo）；随后发 `notifications/initialized`。
- **tools/list**：拉 server 声明工具（name/description/inputSchema）。
- **tools/call**：执行 {name, arguments} → `result.content`（text blocks）+ `isError`。
- **daluo Tool 包装**：每个 MCP tool → 一个 daluo `Tool`（parameters=inputSchema；run → callTool）。

### 关键决策
1. `McpStdioClient`：spawn 子进程、逐行解析 stdout、按 id 配对 pending 请求（Map）、单写口（顺序写 stdin）、请求超时（默认 15s）。
2. `connectMcpServer(config)`：open（握手）→ listTools → 返回 `{ tools: Tool[], close() }`。
3. **工具名 = server 声明的 name**（两 server 同名冲突由装配方避免/将来 namespace `mcp__<server>__<tool>`）。parameters 直接用 MCP `inputSchema`（我们 dispatch 的 parametersToZod 兼容 JSON-schema 子集）。
4. 错误语义对齐 daluo：协议错/子进程退出/超时 → 对应工具 `{kind:'error',message}` 回 LLM；连接失败 fail loud（装配期就应暴露）。
5. 生命周期：`open()` 一次复用（进程常驻）；会话结束 `close()` kill。未 open 自动 open（首次 call 前）。
6. 结果：`content` 仅取 `type:'text'` 拼接（image/其它 → 忽略并注明）；`isError:true` → error result。

## Testing Decisions
- **真 stdio 真跑**：测试里写一个内联 demo MCP server（`node` 子进程，处理 initialize/tools/list/tools/call：echo/add），spawn 真实进程验证——非 mock。
- **好测试**：① 握手 + listTools 返回声明（echo/add）；② callTool echo/add 返回正确文本；③ server 声明的 error 工具 → isError → error result；④ MCP tool 注册成 daluo Tool 后 run 可调（含 dispatch schema 校验兼容）；⑤ 连接/超时失败 → 清晰 error。
- **判据**：真实 stdio server 全链路（连接→列出→调用）跑通 + typecheck 0 + 全量绿。

## Out of Scope（演进后）

- OAuth/PKCE 流程（RFC8414 需真 IdP——config 静态 headers/Bearer 覆盖 v1，401 给清晰错不崩）。
- tools/list 的 schema 复杂类型完整映射（array/enum/嵌套 object 超集 v1 未映射——inputSchema 子集被 parametersToZod 宽松兼容）；server→client 主动 request；notifications（无 id POST）v1 不做；旧版 HTTP+SSE（GET /sse + POST /messages，已被 streamable-http 取代）。
- daluo Tool 的 `maxResultSizeChars`：MCP 大结果走 dispatch 结果预算默认（50k）落盘 stub，无需 server 声明。
- 远端 MCP 工具副作用不过 OS 沙箱 **也不经权限 ask/deny gate**（policy 只管 bash/文件路径工具；MCP 工具调用原样放行）——副作用发生在远端 server，信任完全由**装配方承担**（用户显式配该 server 即意图信任）；后续可做 per-server 信任档。

## 演进：remote Streamable HTTP + 产品多 server 装配（2026-09-09）

> 目的：C2 local stdio 之外补 remote 通道 + 多 server 产品装配，外部工具接入补全。用户定案：传输 = MCP streamable-http（2025-03-26，单 POST endpoint，JSON 或 SSE 响应）；OAuth 出范围。

- **transport 抽象 seam**：`McpRpcClient` 接口（open/listTools/callTool/close）——`McpStdioClient` 与新的 `McpHttpClient`（`mcp/http.ts`）各自实现。`connectMcpServer(config)` 判别（`transport:'http'` 走 http；缺省 = stdio，向后兼容 C2）。`mcpTool(client: McpRpcClient, decl, serverName?)`。
- **工具名**：`name = serverName ? 'mcp__<serverName>__<tool>' : decl.name`——**命名空间只在显式 serverName 时生效**（单 server 直连保 raw，C2 兼容）；产品多 server 装配由 env 的 name 传 serverName（决策 3 更新）。
- **McpHttpClient**：POST url；headers Content-Type: application/json + Accept: application/json, text/event-stream + cfg.headers（Bearer 等）+（有则）Mcp-Session-Id（initialize 响应头捕获回显）。响应分发按 content-type：JSON → 单响应；text/event-stream → 扫 `data:` 行按 id 匹配（[DONE]/[heartbeat]/注释忽略）。**initialize 后发 notifications/initialized（best-effort）进入正常阶段**（严格状态机 server 依赖）；**SSE 匹配到即 cancel reader**（server 可保持流开放推 server→client 消息，防每次调用挂一条连接泄漏）。非 2xx → `MCP HTTP <status>: <body前200>`；202/空 body → 清晰错不静默成功；AbortController 超时（缺省 15s，盖含 SSE 流）；fetch 注入。initialize protocolVersion '2025-03-26'，server 返回版本接受不硬拒。
- **DALUO_MCP_SERVERS**（`mcp/env.ts parseMcpServersEnv`）：JSON 数组 stdio+http 混合；item {name 必填 ^[A-Za-z0-9_-]{1,32}$, transport? 缺省 stdio, stdio→command, http→url(http(s)), headers?, timeoutMs?}。**逐条跳过坏 entry + issues，不做整段放弃**——多 server 一条坏不杀全（与 lsp/env 单需求整段放弃有意识区分）；name 在**完整校验通过后才占位**（坏项不遮蔽同名好项）；env 缺省/坏 JSON/非数组 → undefined 特性关。
- **产品装配**（cli-shared `mcpAssemblyFromEnv`）：parse → 逐 server 并发 connect（Promise.all + 各条 try/catch warn 跳过，按原序归并保确定性）→ 成功 tools 扁平合并（`mcp__<server>__<tool>`）；零成功 → undefined。某 server down → chat/tui 仍起（warn + 只缺该 server 工具）。生命周期 chat/tui 会话级、run 单发。server 包零改动（tools 注入数组，宿主自组）。
- **判据**：真 demo remote HTTP MCP server（node:http 真 spawn，JSON + SSE 双变体）全链路（握手/listTools/callTool echo/add/isError/命名空间）；fetch mock 边界（401 结构化错/超时/202/空 body）；AgentRunner mock LLM 触发 `mcp__demo__echo` → tool/result 正确；env 逐条跳过；C2 老 5 用例语义保持。

## Further Notes
- 产品装配命名 `mcp__<server>__<tool>` 已落地（serverName 缺省保 raw）；`.env` 里 DALUO_MCP_SERVERS 需单行 JSON（loadDotEnv 逐行匹配）。
- 引用：MCP spec（stdio transport / streamable-http transport / initialize / tools）。
