# B3 server（最小 HTTP 壳——产品壳可被外部调）

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 B B3——server/API 是 product-v1 换壳生长点
> （sirius 有 CLI/TUI/server 壳；daluo 做最小 HTTP 壳，agent 核心已完备，壳只做消费）。完成判据：**server 可被外部调**（真跑验收 2026-09-09：测试起真 http ephemeral 端口 fetch 全通过）。

## Problem Statement

核心 + CLI 已完备（阶段 A + B1）。要把 daluo 的 agent 能力变成「可被外部程序调用的 API」——其他工具/进程通过 HTTP 跑一次 agent 会话拿回复与日志。锚点语义（sirius server/API）：外部可调。

## Solution

**新包 `packages/server`（@daluo/server）消费 core**（product-v1「新界面=新包」生长点，非另起炉灶）。

**原生 `node:http`，不引 HTTP 框架**——tech-stack 无 server 依赖（少依赖纪律：核心/CLI/server 三层，server 只是薄壳路由，无框架必要）。

```
GET  /health          → { ok: true }                      （存活探针）
POST /chat            body { prompt, sessionId?, logFile? } → { reply, logFile }   （跑一次 AgentRunner）
GET  /sessions        → 复用会话列表（同 B1 daluo ls 语义）
```

- **/chat**：`AgentRunner.run`——session 落 `cwd/.daluo/sessions/s-<ts>.jsonl`（同 CLI 约定）；不带 logFile → 新会话；带 logFile → 续跑（restore 历史）。**`logFile` 只接受会话目录下的 `.jsonl` 文件名**（与 `/events` 的 `session` 同走 `resolveSessionFile` 三道门：basename / isWithinDir / realpath 后判包含；越界、含路径分隔符或非 `.jsonl` 一律 **400**，错误信息透出——不静默回落）。响应里的 `logFile` 字段返回**会话文件名**（basename），续跑把它原样传回即可。tools 缺省 daluoTools。真 LLM 从注入的 LlmClient 来（服务方装配，可注入 mock 测路由）。
- **会话目录 / llm / decision 注入**：`createDaluoServer(opts)` 收 `{ llm, cwd?, decision?, tools? }`——纯路由壳，不碰进程全局（可测）；llm/decision 生命周期由装配方（bin）管。
- 错误：body 非法 / prompt 非空缺失 → 400 JSON `{ error }`；内部错 → 500。**headers 已发出后出错：不补 500，destroy 连接**（此时再 `writeHead` 会抛 `ERR_HTTP_HEADERS_SENT` 变成 unhandled rejection；流式响应的中途错误只能拆连接让客户端看到异常结束）。分类沿用 cli 语义（config 在装配侧）。
- **装配（bin）**：读 env/.env → LlmClient → decision → createDaluoServer → listen(port)。端口 env `DALUO_PORT` 缺省 3000。

## Testing Decisions

- `packages/server/test/server.test.ts`（5 用例，全绿）：ephemeral 端口起真 http server + fetch——/health 200；/chat mock llm → 200 reply + logFile 落 `.daluo/sessions`（EventLog.restore 重放 created/user/assistant）；/chat 带 logFile 续跑（第二条 user 追加 + 首轮历史喂 LLM）；缺 prompt / body 非 JSON → 400；/sessions 列会话 + 404。
- 真跑 smoke（skipIf !key）：POST /chat 真 LLM 一次 → reply 非空（`server.smoke.test.ts`）。
- **seam**：createDaluoServer 收注入（llm/cwd/tools），不碰 process——路由纯逻辑可测；decision 每请求自建并 dispose。
- 自审：真消费核心（AgentRunner/EventLog/会话目录同 CLI），非空壳 mock 数据接口。

## 演进（2026-09-15）：认证与载体移进 `spec/web-transport.md`

b3-server 的 Out of Scope 原列「认证/限流/TLS/WebSocket/流式 SSE over HTTP」。本轮 M1-1 把其中
**认证 + 信任围栏 + 载体 seam** 落进新 spec `spec/web-transport.md`（并补上本文缺的那件：
**根本没有 bin**——`createDaluoServer` 此前无任何调用方，`daluo serve` 是本次新增的入口）：

- 路由实现搬到载体无关的 seam（`createDaluoFetch`：`Request → Response`），`createDaluoServer` 降为
  node:http 适配器；本文的 3 个端点语义不变（`/health` 现在免认证但仍过围栏、`/chat` 与 `/sessions` 要 cookie）。
- 新增：只绑 loopback、信任围栏（Host/Origin/Sec-Fetch-Site）、launch token → 签名 cookie、
  请求体 1 MiB（按字节）上限。
- 仍留 Out of Scope：TLS、多用户/配额、WebSocket、**SSE（紧接的下一块）**、桌面帧管道。

## Out of Scope

- 限流/TLS/WebSocket/流式 SSE over HTTP（认证与围栏已移入 `spec/web-transport.md`；SSE 是下一块）。
- 多用户/并发配额（v1 单进程串行，Node 天然并发即可）。
- TUI（B2 暂缓）。完整框架化（Express/Fastify——无必要）。

## Further Notes

- 与 B1 同目录约定：`.daluo/sessions` 会话日志唯一真相——server 与 CLI 共享同一批会话，可互操作（server 跑的会话 `daluo ls` 可见、`chat --resume` 可续）。
- 新包不铺空壳：只有上述三个端点，每个真消费 core。
