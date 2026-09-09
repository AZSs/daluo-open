# MCP 客户端 v1（local stdio，roadmap C2）

> 状态：**accepted（已实现，typecheck 0 错 + 真 stdio 子进程 5 用例全绿）**。引外部工具进 daluo 的主通道：MCP（Model Context Protocol）local stdio server。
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

## Out of Scope
- remote http/SSE/OAuth transport、tools/list 的 schema 复杂类型完整映射、server→client 主动 request、streamable 结果、多 server 装配进产品 CLI（v1 提供能力 + 注册接口；CLI 配置挂载留触发场景）。
- daluo Tool 的 `maxResultSizeChars`：MCP 大结果走 dispatch 结果预算默认（50k）落盘 stub，无需 server 声明。

## Further Notes
- 对齐 claudecode/sirius 命名（`mcp__<server>__<tool>`）留待产品装配时定；本 spec 取最小 serverName 单 server 语义。
- 引用：MCP spec（stdio transport / initialize / tools）。
