# 13 桥接系统

范围/源码坐标：
- 文档范围：`bridge/` 目录，称「31 个文件，约 450KB」，核心 bridgeMain.ts / replBridge.ts / remoteBridgeCore.ts / replBridgeTransport.ts / sessionRunner.ts / types.ts。
- 本地实际目录：`D:\DesktopProjects\Nodejs\claudecode\src\bridge\`（注意是 `src/bridge/`，仓库根只有 `README.md` 和 `src/`，没有顶层 `bridge/`）。
- 实际 31 个文件（与文档一致），总大小 `du -sh` = 536K（文档称 ~450KB，偏小）。
- 实测行数（wc -l）：bridgeMain.ts 2999、replBridge.ts 2406、remoteBridgeCore.ts 1008、replBridgeTransport.ts 370、sessionRunner.ts 550、types.ts 262 —— 六项均比文档各少 1 行（与「带 feature() 门控、行数可能差 1 行」的说明吻合，属正常）。

一句话概括：
Bridge 是 Claude Code 的远程控制线路——一个轮询-分发-心跳循环，让用户在 claude.ai 上输入、本地机器执行代码，支持两代（v1 WebSocket/POST、v2 SSE/CCRClient）与 v3 无环境 OAuth→worker_jwt 直连、崩溃恢复指针、JWT 刷新调度和默认 32 会话容量管理。经核对，主要架构、常量与文件名均能在本地源码中找到，仅少数表述（心跳 HTTP 方法、体量数字、目录层级、v2 vs env-less 命名）与源码不符。

## 机制（逐条，带数字与标识符）

- 独立桥接入口：`bridgeMain.ts`（本地 2999 行），长期运行的服务器模式，流程为 `registerBridgeEnvironment()` → 轮询 → 生成子进程 `claude --print --sdk-url ...` → NDJSON 流式转发 → `stopWork()` 归档。
- 多会话容量：`const SPAWN_SESSIONS_DEFAULT = 32`，位于 `src/bridge/bridgeMain.ts:83`；由 GrowthBook 门控 `tengu_ccr_bridge_multi_session`（`bridgeMain.ts:97`，注释说明其为 `tengu_ccr_bridge_multi_environment` 的姊妹 gate，按 ants→外部灰度）。文档说法与源码一致。
- 退避配置 `DEFAULT_BACKOFF`（`bridgeMain.ts:72-79`）实测值完全一致：`connInitialMs: 2_000`、`connCapMs: 120_000`（注释 2 minutes）、`connGiveUpMs: 600_000`（注释 10 minutes）、`generalInitialMs: 500`、`generalCapMs: 30_000`、`generalGiveUpMs: 600_000`（10 minutes）。另有两个文档未提的字段：`shutdownGraceMs`（默认 30s，SIGTERM→SIGKILL 宽限）、`stopWorkBaseDelayMs`（默认 1000ms，1s/2s/4s 退避）。
- 轮询休眠中断：`createCapacityWake` 在 `capacityWake.ts`，`capacityWake.wake()` 于 `bridgeMain.ts:467`，`.signal()` 在 673/723/734/766/814/1221 多处使用；replBridge 侧在 `replBridge.ts:569-571`。文档「capacityWake.wake() 中断轮询休眠」属实。
- 子进程生成命令（`sessionRunner.ts:287-304`）实测与文档一致：`--print`、`--sdk-url <sdkUrl>`、`--session-id <id>`、`--input-format stream-json`、`--output-format stream-json`、`--replay-user-messages`；额外还有 `--verbose`、`--debug-file`、`--permission-mode`（文档未列）。
- v1/v2 传输切换靠环境变量（`sessionRunner.ts:306-323`）：v1 设 `CLAUDE_CODE_POST_FOR_SESSION_INGRESS_V2=1`；v2 设 `CLAUDE_CODE_USE_CCR_V2=1` 与 `CLAUDE_CODE_WORKER_EPOCH`。子进程还剥离 `CLAUDE_CODE_OAUTH_TOKEN`（置 undefined）、设 `CLAUDE_CODE_ENVIRONMENT_KIND='bridge'`、`CLAUDE_CODE_SESSION_ACCESS_TOKEN`。
- 活动跟踪 `TOOL_VERBS`（`sessionRunner.ts:70-89`）：文档列的 Read/Write/Edit/Bash/Glob/WebFetch 映射均存在，但只是子集；源码还含 `MultiEdit/'Editing'`、`Grep/'Searching'`、`WebSearch/'Searching'`、`Task/'Running task'`、`FileReadTool/FileWriteTool/FileEditTool/GlobTool/GrepTool/BashTool`、`NotebookEditTool/'Editing notebook'`、`LSP/'LSP'`。
- Stdin 刷新令牌（`sessionRunner.ts:530-535`）：发送 `{ type: 'update_environment_variables', ... }`，注释确认 StructuredIO 处理该消息类型；文档一致。
- JWT 刷新缓冲：`TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000`（`jwtUtils.ts:52`），`createTokenRefreshScheduler` 默认 `refreshBufferMs` 取该值（`jwtUtils.ts:76`）。另有 `FALLBACK_REFRESH_INTERVAL_MS = 30 * 60 * 1000`、`MAX_REFRESH_FAILURES = 3`、`REFRESH_RETRY_DELAY_MS = 60_000`（文档未提）。
- 投递/状态上报：接口 `reportState(state: SessionState)`、`reportDelivery(eventId, status: 'processing' | 'processed')` 定义于 `replBridgeTransport.ts:56/64`，实现转发给 CCRClient（324-331）；`'received'` 作为内部调用存在（234/250）。`reportState` 取值 `'running'|'idle'|'requires_action'` 在 `remoteBridgeCore.ts:433/677/833` 等命中。
- v3 无环境桥接（`remoteBridgeCore.ts:14-17` 注释，`codeSessionApi.ts`）：`POST /v1/code/sessions`（`codeSessionApi.ts:33`）→ session.id，`POST /v1/code/sessions/{id}/bridge`（`:100`）→ `{worker_jwt, expires_in, api_base_url, worker_epoch}`（`:90/141/144`）；「每次 /bridge 调用 bump worker_epoch，它就是 register，无独立 /worker/register」与文档一致。
- 崩溃恢复：`writeBridgePointer` 定义 `bridgePointer.ts:62`，调用 `bridgeMain.ts:2714-2722`（动态 import）；`reuseEnvironmentId` 在 `bridgeMain.ts:2362/2412/2430/2474/2481`，env 不匹配时回退新会话。文档策略描述与源码吻合。
- 环境注册/重连 API（`bridgeApi.ts`）：`POST /v1/environments/bridge`（142-190，支持 `reuseEnvironmentId` → `environment_id`）、`DELETE /v1/environments/bridge/{id}`（304）、`POST /v1/environments/{environmentId}/bridge/reconnect`（366-384）、归档 409 幂等（344-347）。
- v2 SSE（`replBridgeTransport.ts:191`）：`sseUrl.pathname + '/worker/events/stream'`；写路径 `POST /worker/events`（`ccrClient.ts:371`），批量为 `/worker/events/delivery`（`ccrClient.ts:419`、`replBridgeTransport.ts:60`）。JWT 校验 session_id claim（`replBridgeTransport.ts:109` 注释、`replBridge.ts:1149/1223`）。

## 失败模式与风险（逐条，尽量保留原文措辞）

- 「v2 中每次 /bridge 调用都会递增服务器端 epoch。仅交换 JWT 会导致旧 CCRClient 使用过期 epoch 心跳（→ 20 秒内 409），因此必须重建整个传输层。」——epoch 递增属实（`codeSessionApi.ts:84` 注释「Each /bridge call bumps worker_epoch server-side (it IS the register)」），但「20 秒内 409」的 20 秒心跳周期本地未核对到。
- 「基于 Epoch 的冲突解决：旧 epoch 返回 409 → 关闭传输，重新轮询」——本地可见 409 主要用于 archive 幂等（`bridgeApi.ts:344-347`）与 archiveSession（`createSession.ts:255`、`bridgeMain.ts:1424`）；未在 bridge/ 内直接定位到「409 触发传输拆除并重新轮询」的代码路径，属部分印证。
- 「v2 心跳：PUT /worker（CCRClient 内置，默认 20 秒）」——方法/路径与源码不符：本地为 `POST /sessions/{id}/worker/heartbeat`（`ccrClient.ts:705-716`，`request('post', '/worker/heartbeat', { session_id, worker_epoch }, { timeout: 5_000 })`）。20 秒默认周期未见常量。
- 连接错误 vs 一般错误分别退避：`BackoffConfig` 确有两组 conn/general 字段（`bridgeMain.ts:60-78`），另有 sleep/wake 检测阈值 `backoff.connCapMs * 2`（`bridgeMain.ts:107-109`），文档未提。
- 「v2 新增：Worker 注册 registerWorker() → 服务器分配 epoch 号」——`registerWorker` 在 `bridgeMain.ts:55` import、`:923` 调用、`:936/945` 处理失败重试；属实。

## 结论与建议（逐条）

- 架构级描述（两种桥接模式、v1/v2/v3 分层、轮询-分发循环、容量/退避/刷新/恢复）在本地源码中整体成立，可作为可靠导读。
- 引用具体行数时以本地为准：六份核心文件各比文档少 1 行（2999/2406/1008/370/550/262），系门控裁剪所致，非错误。
- 修正文档三处：目录应为 `src/bridge/`（非顶层 `bridge/`）；v2 心跳是 `POST .../worker/heartbeat`（非 `PUT /worker`）；总代码量数字对不上（六份核心文件合计 7,595 行，整个 bridge 目录 12,613 行，均非文档所说「约 11,700 行」）。
- v2 与 env-less 的命名需澄清：源码注释明说 `tengu_bridge_repl_v2` 门控的是 env-less（无轮询），不是传输版本（`initReplBridge.ts:405`）。文档把 v3 称为由该 gate 门控属实，但「v2」一词在文档中同时指传输层与 gate，易混淆。

## 核对表

| # | 原文说法 | 源码实际（文件:行号 + 摘录） | 结论 |
|---|---|---|---|
| 1 | bridge/ 目录 31 个文件，约 450KB | `src/bridge/` 31 个文件；`du -sh` = 536K | 文件数一致；路径层级与体量不符 |
| 2 | bridgeMain.ts 3,000 / replBridge.ts 2,407 / remoteBridgeCore.ts 1,009 / replBridgeTransport.ts 371 / sessionRunner.ts 551 / types.ts 263 | 实测 2999 / 2406 / 1008 / 370 / 550 / 262（wc -l） | 各少 1 行（门控差异，符合说明） |
| 3 | SPAWN_SESSIONS_DEFAULT = 32，tengu_ccr_bridge_multi_session 门控 | `bridgeMain.ts:83 const SPAWN_SESSIONS_DEFAULT = 32`；`:97 checkGate_CACHED_OR_BLOCKING('tengu_ccr_bridge_multi_session')` | 一致 |
| 4 | DEFAULT_BACKOFF: connInitialMs 2_000 / connCapMs 120_000 / connGiveUpMs 600_000 / generalInitialMs 500 / generalCapMs 30_000 / generalGiveUpMs 600_000 | `bridgeMain.ts:72-79` 完全一致；另有 shutdownGraceMs(30s)、stopWorkBaseDelayMs(1000ms) | 一致（文档漏 2 字段） |
| 5 | v2 心跳 PUT /worker，默认 20 秒 | `ccrClient.ts:705-716` `request('post', '/worker/heartbeat', {session_id, worker_epoch}, {timeout: 5_000})` | 不符：方法为 POST，路径为 /sessions/{id}/worker/heartbeat；20s 常量本地找不到 |
| 6 | v2 读 GET /worker/events/stream | `replBridgeTransport.ts:191` `+ '/worker/events/stream'`；`transportUtils.ts:25/33` 同 | 一致 |
| 7 | v2 写 POST /worker/events (SerialBatchEventUploader) | `ccrClient.ts:371 '/worker/events'`；批量 `:419 '/worker/events/delivery'` | 路径一致；SerialBatchEventUploader 类名本地未定位 |
| 8 | v3: POST /v1/code/sessions；POST /v1/code/sessions/{id}/bridge → worker_jwt, expires_in, worker_epoch；无 register/poll/ack | `codeSessionApi.ts:33/100`；`:90/141/144`（含 api_base_url）；`remoteBridgeCore.ts:14-17` 注释 | 一致（响应字段文档漏 api_base_url） |
| 9 | 令牌刷新 refreshBufferMs = 5 * 60_000 | `jwtUtils.ts:52 TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000`；`:76` 默认注入 | 一致 |
| 10 | 子进程命令 --print --sdk-url --session-id --input/output-format stream-json --replay-user-messages | `sessionRunner.ts:287-304` 全部命中 | 一致 |
| 11 | TOOL_VERBS 中 Read/Write/Edit/Bash/Glob/WebFetch 映射 | `sessionRunner.ts:70-89` 命中且更全（MultiEdit/Grep/WebSearch/Task/Tool 变体/LSP） | 一致（文档为子集） |
| 12 | stdin 发 update_environment_variables 设 token | `sessionRunner.ts:530-535` | 一致 |
| 13 | 崩溃恢复 writeBridgePointer(dir, {sessionId, environmentId, source:'repl'}) | `bridgePointer.ts:62`；调用 `bridgeMain.ts:2714-2722` | 函数与调用存在；指针 payload 字段未逐字段核对 |
| 14 | reportDelivery('received'|'processing'|'processed')、reportState('running'|'idle'|'requires_action') | `replBridgeTransport.ts:64` 签名仅 'processing'|'processed'，'received' 为内部调用（:234/250）；`remoteBridgeCore.ts:433/677/833` 三态命中 | 基本一致（'received' 不在公开签名） |
| 15 | capacityWake.wake() 中断轮询休眠 | `bridgeMain.ts:467`；`replBridge.ts:570`；`capacityWake.ts` 导出 | 一致 |
| 16 | registerWorker() 分配 epoch | `bridgeMain.ts:55/923/936/945` | 一致 |
| 17 | 桥接系统总计约 11,700 行 | 六份核心文件合计 7,595 行；整个 `src/bridge/` 合计 12,613 行 | 数字对不上 |

## 结构性差异 / 找不到的条目

- 目录层级差异：文档写「bridge/ 目录」（暗示顶层），本地为 `src/bridge/`。
- `tengu_ccr_bridge_multi_session` 门控 `--spawn`/`--capacity`/`--create-session-in-dir` 多会话模式（`bridgeMain.ts:85-97` 注释），与文档一致；但文档称「最多 32 个并发会话由该 gate 门控」——32 是默认值常量，是否硬上限未在本地核实。
- 「409 在 v2 基于 epoch 触发传输拆除并重新轮询」：搜索 `409` 在 `bridge/` 的命中主要是 archive 幂等（bridgeApi.ts:344、bridgeMain.ts:1424、createSession.ts:255），未见明确的 epoch 409 → 拆除重轮询分支。属部分印证。
- v2 心跳「默认 20 秒」：搜索 `20_000`/`heartbeatInterval`/`HEARTBEAT` 于 `bridge/` 无命中；未能定位 20s 默认值（ccrClient 心跳方法已见，调度间隔未读）。
- `SerialBatchEventUploader` 类名：本地 `grep` 未定位，仅见 `/worker/events` 与 `/worker/events/delivery` 批量端点。
- 指针 payload 的 `source: 'repl'` / `environmentId` 字段：仅确认 `writeBridgePointer` 存在与调用点，未逐字段读 payload（bridgeMain.ts:2714-2722 附近）。
- 搜索关键词记录：`bridgeMain`、`replBridge`、`remoteBridgeCore`、`sessionRunner`、`SPAWN_SESSIONS_DEFAULT`、`tengu_ccr_bridge_multi_session`、`DEFAULT_BACKOFF`、`TOOL_VERBS`、`refreshBufferMs`、`reportDelivery`、`reportState`、`capacityWake`、`worker/events`、`/bridge`、`code/sessions`、`worker_epoch`、`writeBridgePointer`、`reuseEnvironmentId`、`registerWorker`、`TOKEN_REFRESH_BUFFER_MS`、`sdk-url`、`replay-user-messages`、`update_environment_variables`、`tengu_bridge_repl_v2`、`heartbeat`、`20_000`、`SerialBatchEventUploader`。
