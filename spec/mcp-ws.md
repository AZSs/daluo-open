# MCP WebSocket transport

> 状态：已落地（2026-12-03）。只做 **MCP WebSocket JSON-RPC**；SDK（in-process）没有标准形态，继续不支持。

## 用户故事

- 作为要接一个只暴露 `ws(s)://` 的 MCP server 的人，我要在 `DALUO_MCP_SERVERS` / 插件 `.mcp.json`
  声明 `transport:"ws"`，以便它的工具像 stdio/http/sse 一样进工具面。
- 作为维护者，我要 WS 复用 `McpRpcClient` seam，以便不复制工具包装、结果文本化与图片落盘。

## 配置

```json
{ "name": "demo", "transport": "ws", "url": "wss://host/mcp", "timeoutMs": 15000 }
```

- `url` 必填 `ws(s)://`；`headers` 不支持（浏览器 WebSocket API 不能设 header）——给了就 issue，不静默忽略。
- `effects`/`serverName`/`timeoutMs` 同其它 transport；`sdk` 仍逐条 issue。

## 协议

1. 建 WebSocket，等 `open`。
2. 发 `initialize` 等响应；发 `notifications/initialized`；随后 `tools/list`、`tools/call` 按 id 配对。
3. server→client request 回 JSON-RPC `-32601`；通知（无 id）忽略。
4. 超时/关闭：单条 pending reject、清计时器；close 关 socket、拒绝所有 pending；不重连（v1 fail loud）。

## 验收场景

- AC-1：假设 env 一条 `transport:"ws"` + `ws(s)://` url，当解析，则得到 ws 配置；http url/缺 url/给 headers 逐条 issue。
- AC-2：假设插件 `.mcp.json` 用 `type:"ws"` 或 `transport:"ws"`，当 `pluginMcpServers`，则映射为 ws；`sdk` 仍 issue。
- AC-3：假设 mock WebSocket 回 initialize/tools/list/tools/call，当 `McpWsClient` open/list/call，则拿到声明与结果文本。
- AC-4：假设并发 call、单条超时、server request，则按 id 配对、超时只失败该条、server request 回 -32601。
- AC-5：假设 open 后 close，则 socket 关闭、pending 拒绝、后续调用报已关闭；stdio/http/sse 零回归。
- AC-6：假设连接 error / open 前 close / 连接超时 / initialize 失败，当 open，则拒绝并关闭 socket；后续调用 fail-fast 报已关闭。
