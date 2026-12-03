# MCP SSE transport（legacy HTTP+SSE）

> 状态：设计稿（2026-12-03）。只做 **2024-11-05 legacy HTTP+SSE**；streamable-http 已有
> `McpHttpClient`，WS/SDK 不在本 slice（无真实消费方）。

## 用户故事

- 作为要接一个**只提供 SSE endpoint** 的 MCP server 的人，我要在 `DALUO_MCP_SERVERS` 和插件 `.mcp.json`
  声明 `transport: "sse"`，以便它的工具像 stdio/http 一样出现在工具面，而不是被“不支持”挡在门外。
- 作为维护者，我要 SSE 复用现有 `McpRpcClient` seam，以便不复制 tools/list、tools/call、结果文本化与图片落盘。

## 配置

```json
{ "name": "demo", "transport": "sse", "url": "https://host/sse", "headers": { "Authorization": "Bearer …" } }
```

- `url` 必填 http(s)；`headers` 可选（key 须 HTTP token、value 不得含 CR/LF/C0/C1/DEL，解析期逐条 issue）；`timeoutMs`、`effects`、`serverName` 与 http 同义。
- 插件 `.mcp.json`：`type: "sse"` 或 `transport: "sse"` 映射为同一配置；`sse-ide` 先按 sse 处理。
- 不给 `transport` 仍是 stdio；`command+url` 互斥；未知 transport 逐条 issue。

## 协议

1. `GET url`，`Accept: text/event-stream`，保持长连。
2. 读 SSE：`event: endpoint` + `data: <POST url>`（可相对，按 GET url resolve）；`event: message` + `data: <JSON-RPC>`。
3. 收到 endpoint 后对其 `POST` JSON-RPC（`Content-Type: application/json`）；响应从 SSE 的 `message` 回来。
4. `initialize` 等响应、发 `notifications/initialized`；随后 `tools/list`、`tools/call` 按 id 配对。
5. 超时/关闭：GET/POST 都 abort；pending 全部拒绝；关闭后调用报错，不留计时器/连接。

## 非目标

- 不做 SSE 重连/Last-Event-ID 补发（v1 失败 fail loud）。
- 不做 server 发起的 sampling/roots 请求（收到请求回 JSON-RPC error，不静默）。
- 不做 WS/SDK；不引第三方 MCP SDK。

## 验收场景

- AC-1：假设 `DALUO_MCP_SERVERS` 一条 `transport:"sse"` + http url + headers，当解析，则得到 sse 配置；缺 url/非 http(s)/command 同给逐条 issue。
- AC-2：假设插件 `.mcp.json` 用 `type:"sse"` 或 `transport:"sse"`，当 `pluginMcpServers`，则映射为 sse 配置；sse-ide 同 sse；不再报“不支持”。
- AC-3：假设本地 SSE mock 返回 endpoint 并回 initialize/tools/list/tools/call，当 `McpSseClient` open/list/call，则拿到工具声明与结果文本（isError/图片的文本化复用 `mcpTextOfResult`，不重复实现）。
- AC-4：假设两个并发 call 与一个永不回的 call，当超时/并发，则各自按 id 配对、超时只失败该条，不串结果。
- AC-5：假设 open 后 close，当关闭，则 GET/POST 被 abort、pending 拒绝、后续调用报“已关闭”，不留活跃 socket。
- AC-6：假设不声明 sse（stdio/http 旧配置），当装配，则工具面与改动前逐字一致；WS/SDK 仍逐条 issue，不静默降级。

## 测试绑定（实现时）

- `packages/core/test/mcp/sse.test.ts`（本地 http mock）
- `packages/core/test/mcp/env.test.ts` / `plugin-agents-mcp.test.ts`（配置映射）
- `connectMcpServer` 的 sse 分支由 `sse.test.ts` 的装配用例覆盖（不另造 assembly.test.ts）
