# 15 services / API 层

范围/源码坐标：
- 章节源 txt：`C:/Users/admin/AppData/Local/Temp/cc-15-services-api-layer.txt`（18,316 chars）
- 核对源码根：`D:\DesktopProjects\Nodejs\claudecode`
- 涉及文件（实测行数 / 文档声称行数）：
  - `src/services/api/claude.ts` 3419 / 3420
  - `src/services/api/client.ts` 389 / 390
  - `src/services/api/withRetry.ts` 822 / 823
  - `src/services/api/errors.ts` 1207 / 1208
  - `src/services/analytics/growthbook.ts` 1155 / 1156
  - `src/services/lsp/LSPServerManager.ts` 420 / 421
  - `src/services/lsp/manager.ts` 289 / 290
  - `src/services/mcp/types.ts`（未给行数）
- 注：本地为带 `feature()` 门控的真实源码；上述行数**全部比文档少 1 行**，呈系统性偏差（极可能是文档把结尾换行/分块计数方式多算 1），非结构性差异。

一句话概括：服务层是一个多提供商 Anthropic 客户端工厂 + 一个 AsyncGenerator 流式查询引擎 + 一套按错误类型分类的重试矩阵 + GrowthBook 特性开关 + MCP/LSP 集成；文档的核心结构与本地源码高度吻合，但若干"无条件"表述在本地被 env / feature 门控收窄。

## 机制（逐条，带数字与标识符）

1. 客户端工厂 `getAnthropicClient()`，`src/services/api/client.ts:88`（文档称 88-100，签名**精确命中** 88-100，但文档 snippet 里的 `defaultHeaders`/`checkAndRefreshOAuthTokenIfNeeded` 实际位于 105-137，snippet 为示意性简化）。返回 `Promise<Anthropic>`。
2. 默认 headers：`'x-app': 'cli'`、`'User-Agent': getUserAgent()`、`'X-Claude-Code-Session-Id': getSessionId()`（client.ts:105-116，实测；另有 container/remote/client-app 等附加 header，文档 snippet 未列）。
3. 提供商分发链（client.ts:153 / 191 / 221）：
   - `CLAUDE_CODE_USE_BEDROCK` → `await import('@anthropic-ai/bedrock-sdk')`（153-154）
   - `CLAUDE_CODE_USE_FOUNDRY` → `await import('@anthropic-ai/foundry-sdk')`（191-192）
   - `CLAUDE_CODE_USE_VERTEX` → `import('@anthropic-ai/vertex-sdk')`（228-229）
   - 默认 → `new Anthropic(clientConfig)`（315）
4. 类型谎言：三处分支均有注释 `// we have always been lying about the return type - this doesn't support batching or models`，返回 `as unknown as Anthropic`（client.ts:188-189、218-219、296-297）。文档引述的 "we have always been lying about the return type." 属实。
5. Bedrock 小模型区域覆盖：`model === getSmallFastModel() && process.env.ANTHROPIC_SMALL_FAST_MODEL_AWS_REGION`，否则回退 `getAWSRegion()`（client.ts:156-160）。文档称在 153-189，实测该分支 153-190。
6. `AWS_BEARER_TOKEN_BEDROCK` 走 Bearer；否则 `refreshAndGetAwsCredentials()` 填 awsAccessKey/Secret/SessionToken（client.ts:172-187）。文档 §Bedrock 描述属实。
7. `buildFetch`（client.ts:358-389，**行号精确命中**）注入 `CLIENT_REQUEST_ID_HEADER = 'x-client-request-id'`（356 行定义），条件 `getAPIProvider() === 'firstParty' && isFirstPartyAnthropicBaseUrl()`，用 `randomUUID()`，并附带 `source` 调试日志（379-383）。文档描述属实。
8. 超时默认 600s：`timeout: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10)`（client.ts:144）。
9. `queryModel` 定义在 `src/services/api/claude.ts:1017`，签名 `async function* queryModel(...): AsyncGenerator<StreamEvent | AssistantMessage | SystemAPIErrorMessage, void>`（1017-1027）。**文档 "L1017" 精确命中**。
10. 熔断开关：`!isClaudeAISubscriber() && isNonCustomOpusModel(options.model) && (await getDynamicConfig_BLOCKS_ON_INIT<{activated:boolean}>('tengu-off-switch',{activated:false})).activated`，命中则 `yield getAssistantMessageFromError(new Error(CUSTOM_OFF_SWITCH_MESSAGE), options.model); return`，并 `logEvent('tengu_off_switch_query', {})`（claude.ts:1031-1049）。文档称 1028-1049，条件实际起于 1031（文档 snippet 亦未含 logEvent 行）。开关名 `tengu-off-switch` 精确命中；`CUSTOM_OFF_SWITCH_MESSAGE` 定义于 `errors.ts:167`。
11. 工具搜索过滤（claude.ts:1128-1172，**行号基本精确命中**）：`deferredToolNames` 预计算；`useToolSearch && size===0 && !options.hasPendingMcpServers` 时关闭；`filteredTools` 保留非 deferred 工具、`TOOL_SEARCH_TOOL_NAME`、以及 `extractDiscoveredToolNames(messages)` 命中的工具。文档 `tool_reference` 块发现机制属实。
12. `paramsFromContext` 闭包首行 `const paramsFromContext = (retryContext: RetryContext) => {` 在 claude.ts:1538（**文档 1538-1729 起点精确命中**）；内部 `[...betas]`、Sonnet 1M beta 动态追加、Bedrock betas/extraBodyParams、configureEffortParams / configureTaskBudgetParams。注释确认其被多次调用（logging、retries）（1528-1530 注释）。
13. 重试引擎 `export async function* withRetry<T>(...)` 定义于 `withRetry.ts:170`（**文档 L170 精确命中**），返回 `AsyncGenerator<SystemAPIErrorMessage, T>`。
14. 前台 529 白名单 `FOREGROUND_529_RETRY_SOURCES`（withRetry.ts:62-82，**行号精确命中**），包含 `'repl_main_thread'`、`'sdk'`、`'agent:custom'`、`'agent:default'`、`'compact'`、`'hook_agent'`、`'auto_mode'`，并额外含 outputStyle 变体、`'agent:builtin'`、`'hook_prompt'`、`'verification_agent'`、`'side_question'` 等；末尾 `...(feature('BASH_CLASSIFIER') ? (['bash_classifier'] as const) : [])`（81 行）。`shouldRetry529` 中 undefined 源默认重试（84-89）。`BASE_DELAY_MS = 500`（55 行）。
15. 持久重试常量（withRetry.ts:96-98，**行号精确命中**）：`PERSISTENT_MAX_BACKOFF_MS = 5 * 60 * 1000`、`PERSISTENT_RESET_CAP_MS = 6 * 60 * 60 * 1000`、`HEARTBEAT_INTERVAL_MS = 30_000`。
16. 流空闲看门狗（claude.ts:1868-1929，文档称 1874-1928）：`STREAM_IDLE_TIMEOUT_MS = parseInt(process.env.CLAUDE_STREAM_IDLE_TIMEOUT_MS || '', 10) || 90_000`，`STREAM_IDLE_WARNING_MS = STREAM_IDLE_TIMEOUT_MS / 2`（=45s），超时 `releaseStreamResources()` 并 `logEvent('tengu_streaming_idle_timeout', ...)`。数字 90_000 / 45s 与文档一致。
17. 缓存控制 `getCacheControl()` claude.ts:358-374（**精确命中**），返回 `{ type:'ephemeral', ...(should1hCacheTTL&&{ttl:'1h'}), ...(scope==='global'&&{scope}) }`。`should1hCacheTTL()` claude.ts:393-434（**精确命中**）：资格锁存 `getPromptCache1hEligible()/setPromptCache1hEligible()`，条件 `process.env.USER_TYPE === 'ant' || (isClaudeAISubscriber() && !currentLimits.isUsingOverage)`；白名单锁存 `getFeatureValue_CACHED_MAY_BE_STALE('tengu_prompt_cache_1h_config', {})`；`pattern.endsWith('*')` 前缀匹配。注释明确 "~20K tokens per flip"。
18. 错误分类：`parsePromptTooLongTokenCounts` errors.ts:85-96（**精确命中**），正则 `/prompt is too long[^0-9]*(\d+)\s*tokens?\s*>\s*(\d+)/i`，`parseInt(match[1],10)` / `match[2]`。`getAssistantMessageFromError` errors.ts:425（**精确命中**）。
19. GrowthBook：`getFeatureValue_CACHED_MAY_BE_STALE<T>` growthbook.ts:734（**精确命中**）；`GrowthBookUserAttributes` growthbook.ts:32-47（**精确命中**）。
20. LSP 闭包工厂：`createLSPServerManager(): LSPServerManager` LSPServerManager.ts:59（**精确命中**）。
21. MCP 传输类型：`TransportSchema` 在 `src/services/mcp/types.ts:23`，实际为 `lazySchema(() => z.enum(['stdio', 'sse', 'sse-ide', 'http', 'ws', 'sdk']))`（23-25）。

## 失败模式与风险（逐条，尽量保留原文措辞）

1. 「流空闲看门狗」被文档描述为无条件生效，但本地由 `streamWatchdogEnabled = isEnvTruthy(process.env.CLAUDE_ENABLE_STREAM_WATCHDOG)` 门控；`resetStreamIdleTimer()` 在 `!streamWatchdogEnabled` 时直接 `return`（claude.ts:1874-1899）。即**默认环境下看门狗不启动**，只有显式开启 env 才生效——文档对"没有这个，挂起的流会无限期阻塞会话"的风险描述在默认配置下仍然成立。
2. 「持久重试模式」文档称无人值守 CI/CD 会话（`CLAUDE_CODE_UNATTENDED_RETRY`）无限重试；本地 `isPersistentRetryEnabled()` 为 `feature('UNATTENDED_RETRY') ? isEnvTruthy(process.env.CLAUDE_CODE_UNATTENDED_RETRY) : false`，且注释写明 "ant-only"（withRetry.ts:91-104）。外部构建/非 ant 环境下该路径被 feature 门控直接关闭，文档未提这一层门控。
3. 529 后台查询立即放弃（文档）：`shouldRetry529` 中 `undefined → retry（conservative for untagged call paths）`（withRetry.ts:84-89），即未打标的调用默认会重试，而非全部放弃——文档"后台查询遇到 529 时立即放弃"是设计意图，但存在"未打标源默认重试"的保守缺口（源码注释自述 conservative）。
4. `GrowthBookUserAttributes` 文档字段清单不完整：实际类型还含 `deviceID`、`apiBaseUrlHost`、`accountUUID`、`firstTokenTime`、`email`、`github?: GitHubActionsMetadata`（growthbook.ts:32-47）。且文档注释把 `id` 标注为"设备 ID（跨会话稳定）"，但类型中另有独立的 `deviceID` 字段，`id` 语义被文档误标。
5. `TransportSchema` 文档写法为直接 `z.enum([...])`，本地包了一层 `lazySchema(() => z.enum([...]))`；枚举顺序亦不同（本地 `stdio, sse, sse-ide, http, ws, sdk`，文档 `stdio, sse, http, ws, sdk, sse-ide`）。六个成员集合一致。
6. `should1hCacheTTL` 文档未提 Bedrock 3P 分支：`getAPIProvider()==='bedrock' && isEnvTruthy(ENABLE_PROMPT_CACHING_1H_BEDROCK)` 直接返回 true（claude.ts:394-401）。本地存在文档未覆盖的第三条资格路径。
7. 文档 `getCacheControl` 无 bedrock 说明、`1h TTL` 表格称资格为「订阅者 + GrowthBook 白名单匹配」，本地还包含 `USER_TYPE==='ant'` 与上述 Bedrock env 两条额外路径。

## 结论与建议（逐条）

1. 第 15 集的架构骨架（客户端工厂、queryModel 位置、withRetry AsyncGenerator、前台 529 白名单、持久重试常量、缓存锁存、闭包工厂、MCP 传输集合）在本地源码中**均有精确落点**，行号命中率异常高（1017、170、62-82、96-98、358、393、425、734、59、88、358 等）。
2. 行数可信度：所有文件行数**一致地比文档少 1**，建议记档统一采用"本地实测行数"，并把文档行数视为 `+1` 偏移。
3. 风险表述需修正：把"看门狗无条件运行"改为"由 `CLAUDE_ENABLE_STREAM_WATCHDOG` 门控"；把"CI/CD 无限重试"改为"feature('UNATTENDED_RETRY') 且 ant-only 时由 `CLAUDE_CODE_UNATTENDED_RETRY` 触发"。
4. 建议补充的三条本地事实：Bedrock `ENABLE_PROMPT_CACHING_1H_BEDROCK` 1h TTL 分支、`shouldRetry529` 对 undefined 源默认重试、`GrowthBookUserAttributes` 的完整字段集。
5. 文档中 `claude.ts:1642-1689` 的 fast_mode/afk_mode beta header 锁存、`claude.ts:1818-1836` 的 "raw SSE 避免 O(n²) partial JSON" 注释、`errors.ts` 的 PDF/组织禁用等分类分支、`manager.ts:32-36` 代际计数器片段，本次未逐字读取核验（见下），其余断言已核对。

## 核对表

| # | 原文说法 | 源码实际（文件:行号 + 摘录） | 结论 |
|---|---|---|---|
| 1 | claude.ts 3,420 行 | `wc -l` = 3419 | 差 1（系统性） |
| 2 | client.ts 390 / withRetry.ts 823 / errors.ts 1,208 / growthbook.ts 1,156 / LSPServerManager.ts 421 / manager.ts 290 | 依次 389 / 822 / 1207 / 1155 / 420 / 289 | 全部差 1 |
| 3 | `getAnthropicClient()` client.ts:88-100 | client.ts:88-100 `export async function getAnthropicClient({...}): Promise<Anthropic>` | 命中 |
| 4 | `CLAUDE_CODE_USE_BEDROCK=1 → import('@anthropic-ai/bedrock-sdk')` | client.ts:153-154 `isEnvTruthy(process.env.CLAUDE_CODE_USE_BEDROCK)` → `await import('@anthropic-ai/bedrock-sdk')` | 命中 |
| 5 | FOUNDRY → foundry-sdk；VERTEX → vertex-sdk | client.ts:191-192 / 228-229，环境变量名 `CLAUDE_CODE_USE_FOUNDRY` / `CLAUDE_CODE_USE_VERTEX` | 命中 |
| 6 | "we have always been lying about the return type" | client.ts:188 / 218 / 296 三处相同注释，`as unknown as Anthropic` | 命中 |
| 7 | `buildFetch` client.ts:358-389 | client.ts:358-389 `function buildFetch(...)`，`CLIENT_REQUEST_ID_HEADER='x-client-request-id'`（356） | 命中 |
| 8 | 超时 600s 默认值 | client.ts:144 `timeout: parseInt(process.env.API_TIMEOUT_MS || String(600 * 1000), 10)` | 命中 |
| 9 | `queryModel()` L1017，~700 行 | claude.ts:1017 `async function* queryModel(...)` | 命中（700 行为估计，未整函数计数） |
| 10 | 熔断 `tengu-off-switch` claude.ts:1028-1049 | claude.ts:1031-1049，开关名/门控/`CUSTOM_OFF_SWITCH_MESSAGE` 均命中；条件起于 1031，另有 `logEvent('tengu_off_switch_query')` | 基本命中（起点差 3 行） |
| 11 | 工具搜索过滤 claude.ts:1128-1172 | claude.ts:1128-1172，`deferredToolNames`/`TOOL_SEARCH_TOOL_NAME`/`extractDiscoveredToolNames` | 命中 |
| 12 | `paramsFromContext` claude.ts:1538-1729，~190 行 | claude.ts:1538 定义起，闭包实现 | 起点命中；终点/190 行未逐行核 |
| 13 | `withRetry` L170 | withRetry.ts:170 `export async function* withRetry<T>(...)` | 命中 |
| 14 | `FOREGROUND_529_RETRY_SOURCES` withRetry.ts:62-82 | withRetry.ts:62-82，含文档所列全部成员 + outputStyle/agent:builtin/hook_prompt/verification_agent/side_question | 命中（文档列举为省略式） |
| 15 | `PERSISTENT_MAX_BACKOFF_MS=5*60*1000`、`PERSISTENT_RESET_CAP_MS=6*60*60*1000`、`HEARTBEAT_INTERVAL_MS=30_000` withRetry.ts:96-98 | withRetry.ts:96-98 逐字命中 | 命中 |
| 16 | 看门狗默认 90 秒、45 秒警告，claude.ts:1874-1928 | claude.ts:1874-1929，`90_000`、`/2`；**但由 `CLAUDE_ENABLE_STREAM_WATCHDOG` 门控** | 数字命中；前置条件文档缺失 |
| 17 | `getCacheControl` claude.ts:358-374 | claude.ts:358-374 逐字命中 | 命中 |
| 18 | `should1hCacheTTL` claude.ts:393-434，锁存资格与白名单 | claude.ts:393-434 逐字命中；另有 394-401 Bedrock env 分支 | 命中 + 文档遗漏分支 |
| 19 | `parsePromptTooLongTokenCounts` errors.ts:85-96，正则 | errors.ts:85-96 正则逐字命中 | 命中 |
| 20 | `getAssistantMessageFromError() L425` | errors.ts:425 | 命中 |
| 21 | `getFeatureValue_CACHED_MAY_BE_STALE() L734`；growthbook.ts 1,156 行 | growthbook.ts:734（行数 1155） | 命中（行数差 1） |
| 22 | `GrowthBookUserAttributes` growthbook.ts:32-47 | growthbook.ts:32-47；字段集比文档多 deviceID/apiBaseUrlHost/accountUUID/firstTokenTime/email/github | 部分不符（字段清单不完整、`id` 注释误标） |
| 23 | `createLSPServerManager()` LSPServerManager.ts:59-65，421 行 | LSPServerManager.ts:59 命中（行数 420） | 命中（行数差 1） |
| 24 | `TransportSchema = z.enum(['stdio','sse','http','ws','sdk','sse-ide'])` | mcp/types.ts:23-25 `lazySchema(() => z.enum(['stdio','sse','sse-ide','http','ws','sdk']))` | 写法/顺序不符，成员集合一致 |
| 25 | 持久重试用于无人值守 CI/CD（`CLAUDE_CODE_UNATTENDED_RETRY`） | withRetry.ts:91-104，`feature('UNATTENDED_RETRY')` 门控且注释 "ant-only" | 不符（缺 feature 门控说明） |

## 结构性差异 / 找不到的条目

1. **行数系统性 -1**：7 个文件全部比文档少 1 行，判定为计数口径差异，非源码缺失。
2. **看门狗门控**：`CLAUDE_ENABLE_STREAM_WATCHDOG` 是文档完全未提的开关；默认关闭。搜过的关键词：`STREAM_IDLE`、`IDLE_TIMEOUT`、`idleTimeout`、`streamWatchdogEnabled`、`CLAUDE_ENABLE_STREAM_WATCHDOG`。
3. **UNATTENDED_RETRY feature 门控**：文档未提 `feature('UNATTENDED_RETRY')` 与 ant-only 限制（`isPersistentRetryEnabled()`）。
4. **TransportSchema 外层 lazySchema**：文档的 `z.enum` 直写与本地不符（本地为懒加载 schema）。
5. **GrowthBookUserAttributes 字段不全 / `id` 语义**：实测含独立 `deviceID`，文档把 `id` 称为"设备 ID（跨会话稳定）"。
6. **未逐字核验的原文块**（本次预算内未读取，非"找不到"）：
   - `claude.ts:1642-1689` fast_mode/afk_mode/cache_editing beta header 锁存片段（`FAST_MODE_BETA_HEADER` 等）；
   - `claude.ts:1818-1836` "使用原始流代替 BetaMessageStream 以避免 O(n²) 的部分 JSON 解析" 注释；
   - `claude.ts:358-374` 已在 #17 核对；`queryModel` 内 Beta header 锁存整体逻辑只核到 1538-1571；
   - `errors.ts` 的 PDF 错误 / tool_use-tool_result 不匹配 / 组织禁用等分支（未逐条读 425 之后正文）；
   - `manager.ts:32-36` 代际计数器片段：grep 命中 `let initializationGeneration = 0` 在 manager.ts:35、`initializationGeneration++` 在 :52，与文档内联 `++initializationGeneration` 的结构不完全一致，未展开核对；
   - 重试决策矩阵中 401/403/400 上下文溢出/ECONNRESET 的具体处理语句未逐条定位（仅确认真实存在 `handleOAuth401Error` 相关调用路径未单独验证）。
7. **本地找不到的条目**：无整条断言在本地完全缺失；文档提到的关键标识符（`tengu-off-switch`、`tengu_prompt_cache_1h_config`、`FOREGROUND_529_RETRY_SOURCES`、`PERSISTENT_*`、`CLIENT_REQUEST_ID_HEADER`、`TransportSchema`、`createLSPServerManager`、`GrowthBookUserAttributes`、`parsePromptTooLongTokenCounts`、`getFeatureValue_CACHED_MAY_BE_STALE`）均在本地命中。
