# 参照实读：《Claude Reviews Claude》17 章（对标本地 claudecode 源码）

> 状态：**参照实读记档（2026-09-13）**。来源：`https://openedclaude.github.io/claude-reviews-claude/zh-CN/`（17 章）。
> **方法**：一章一个子代理读原文，再拿该章的吃重论断去本地 `D:\DesktopProjects\Nodejs\claudecode` **逐条核对**（本地是带 `feature()` 门控的真实 TS 源码，不是反编译产物）。
> 配套材料：12–17 章的逐条核对表在 `.scratch/cc-chapters/*.md`（01–11 章的核对结论已并入本文第一、二节）；第 08 章的 daluo 侧事实核对也在那里（`08-daluo-team-facts.md`）。

## 一、先说文档可信度（决定这份材料怎么用）

**结构类论断高度可信**：17 章抽查数百条，函数名、常量、阈值、字段名、门控名绝大多数**精确命中**（含 `BASE_DELAY_MS=500`、`maxDelayMs=32000`、`MAX_529_RETRIES=3`、`PERSISTENT_MAX_BACKOFF_MS=5min`、`HEARTBEAT_INTERVAL_MS=30_000`、`ESCALATED_MAX_TOKENS=64_000`、`MAX_STATUS_CHARS=2000`、`COMPACTABLE_TOOLS` 8 项、`AUTOCOMPACT_BUFFER_TOKENS=13_000`、`SPAWN_SESSIONS_DEFAULT=32`、`MAX_FOCUS_STACK=32`、`DATADOG_ALLOWED_EVENTS`、`SECURITY_STDIN_LINE_LIMIT=4096-64` 等）。

**但三类必须现查源码，不能直接引用**：

1. **行数系统性差 1**：几乎所有文件本地比文档少 1 行（`QueryEngine.ts` 1295 vs 1296、`query.ts` 1729 vs 1730、`hooks.ts` 5022 vs 5023、`state.ts` 1758 vs 1759…）。个别差得多：`postCompactCleanup` 100→77、`apiMicrocompact` 140→153、`ink/` 目录 48 文件/620KB → 实测 **96 文件/1.02MB**。
2. **把门控当默认（最危险）**：文档多处把「Ant 内部 / 实验开关」描述成通用行为 —— 90 秒流看门狗受 `CLAUDE_ENABLE_STREAM_WATCHDOG` 门控默认关（`claude.ts:1874-1899`）；持久重试受 `feature('UNATTENDED_RETRY')` 门控且注释标 ant-only（`withRetry.ts:91-104`）；时间触发微压缩 `enabled:false` + `tengu_slate_heron`（`timeBasedMCConfig.ts:32-33`）；缓存微压缩受 `CACHED_MICROCOMPACT`（`microCompact.ts:52-56`）；`auto` 权限模式是 **ant-only**、被排除在外部模式外（`PermissionMode.ts:95,104`）。
3. **个别硬错**：
   - 数值：GrepTool 结果上限文档写 100K，实际 **20_000**（`GrepTool.ts:164`；Bash 30K / Edit 100K / Glob 100K / Read ∞ 都对）。
   - 字段名：插件清单写 `outputStyle`，实际 `outputStyles`（`schemas.ts:509`）——照文档写会被 Zod 静默忽略。
   - 路径：`pluginInstallationManager.ts` 在 `src/services/plugins/`（非 `utils/plugins/`）；`bashProvider.ts` 在 `src/utils/shell/`（非 `tools/BashTool/`）。
   - 开关数：Hook 事件文档写 20 种，实际 **27 种**（`coreSchemas.ts:355-383`，多出 `PostToolUseFailure`/`StopFailure`/`PermissionDenied`/`TeammateIdle`/`TaskCreated`/`CachedChanged`… 等）；hook 类型文档含 `function`，实际只有 **command / prompt / agent / http**。
4. **文档未涉及但值钱的实现细节**：`PERSISTENT_RESET_CAP_MS=6h`（`withRetry.ts:97`）、`MAX_MEMORY_CHARACTER_COUNT=40000` 与 `AUTO_MODE` 附件配置（`attachments.ts`）、`toolLimits.ts` 的 `DEFAULT_MAX_RESULT_SIZE_CHARS=50_000` / `MAX_TOOL_RESULTS_PER_MESSAGE_CHARS=200_000`。
5. 一处「本地找不到」：隐私章第一层「构建时扫描器」依赖的 `scripts/excluded-strings.txt` 不存在（本地 `scripts/` 为空）。

## 二、17 章要点

**01 查询引擎**：两层结构 —— `QueryEngine`（会话级：历史/用量/预算）与 `query()`（回合级 `while(true)` 异步生成器）。`submitMessage()` 三阶段（输入处理 → 上下文组装 → 循环）。循环体顺序：snip → microcompact → context collapse → autocompact → 流式调用 → 执行工具。五级压缩流水线；`withRetry`（429 指数退避基数 500ms/上限 32s；529 连续 3 次触发模型降级；401 刷新 OAuth；`ECONNRESET` 禁用长连接）；流式用**原始 SSE** 而非 `BetaMessageStream`（后者每 delta 重建消息，O(n²)）；**不可变消息快照**（跨轮字节一致才不破 prompt cache）；thinking block 三条规则（`max_thinking_length>0`、不能是末尾 block、跨 tool_use 保持）。信条是「**愚钝的脚手架，聪明的模型**」。

**02 工具系统**：`Tool<Input,Output,Progress>` + `buildTool()`（缺省 `isConcurrencySafe=false`、`isReadOnly=false`）；`getAllBaseTools()` → `assembleToolPool()`（内置按名排序 + MCP 按名排序 + `uniqBy(name)`，含 cache breakpoint 注释）；`filterToolsByDenyRules` 预过滤；`shouldDefer`/`alwaysLoad`/`searchHint` 字段；`runToolUse` 是 `AsyncGenerator`；`contextModifier` 仅对非并发安全工具生效。门控大量存在（`PROACTIVE`/`KAIROS`/`AGENT_TRIGGERS`/`COORDINATOR_MODE`/`WEB_BROWSER_TOOL`/`USER_TYPE==='ant'`→REPLTool）。

**03 协调器**：`COORDINATOR_MODE` **双重门控**（构建期 `feature()` AND 运行时 `CLAUDE_CODE_COORDINATOR_MODE`）。协调器只调度不干活，Worker 零上下文隔离，结果以 **user-role XML** 回流（含 `<summary>/<status>/<result>/<usage: total_tokens/tool_uses/duration_ms>`）。四阶段 **研究（并行）→ 综合（协调器）→ 实现（按文件集串行）→ 验证（并行）**；原则原文：**不做「based on your findings」式委派**（协调器必须理解并重述）、并行是超能力、读写隔离。工具白名单实际 **4 项**（文档少算 `SyntheticOutputTool`），`TeamCreate/Delete` 不属协调器白名单而属 `INTERNAL_WORKER_TOOLS`。Fork 是**另一个开关** `FORK_SUBAGENT`（省略 `subagent_type` 隐式触发，子级须字节相同以共享 prompt cache，`isInForkChild` 防递归）。

**04 插件系统**：`LoadedFrom` 六源（`commands_DEPRECATED/skills/plugin/managed/bundled/mcp`）；MCP 六传输（`stdio/sse/sse-ide/http/ws/sdk`）；MCP 工具名 `mcp__{server}__{tool}`；清单 `.claude-plugin/plugin.json`（另有 legacy 根 `plugin.json`）；`O_NOFOLLOW|O_EXCL` 防符号链接；内置插件三件套 API（`isAvailable`/`getBuiltinPluginSkillCommands`/`skillDefinitionToCommand`）。

**05 钩子系统**：`hooks.ts` 5022 行是主体。**事件 27 种**（`coreSchemas.ts:355-383`）；类型 **command / prompt / agent / http**；退出码 `2` 触发阻塞通知、其余非零记为 `hook_non_blocking_error`；信任门控 `shouldSkipHookDueToTrust()`；`asyncRewake` 与 task-notification 联动。注意：`src/hooks/` 是 React hooks，与钩子系统无关。

**06 bash 引擎**：`PROGRESS_THRESHOLD_MS=2000`、`ASSISTANT_BLOCKING_BUDGET_MS=15_000`、`DISALLOWED_AUTO_BACKGROUND_COMMANDS=['sleep']`；大小看门狗每 **5s** 检查，超限 `SIGKILL`（137）+ `treeKill`；等 `'exit'` 而非 `'close'`；shell 发现顺序 `CLAUDE_CODE_SHELL` → `$SHELL`（仅 bash/zsh）→ `which` → 固定路径表；每次命令禁用 extglob；沙箱适配 `macOS/Linux/WSL2+`（WSL1 直接拒），**无条件拒写** `.claude/settings.json|settings.local.json`，并清 bare-git 文件。

**07 权限流水线**：`hasPermissionsToUseToolInner()` 有序短路 1a–1g（工具拒绝/询问/sandbox 自动允许/`checkPermissions`/deny/`requiresUserInteraction`/内容级 ask 规则/`safetyCheck`）→ 2a bypass → 2b `toolAlwaysAllowedRule` → 3 passthrough→ask。熔断 `maxConsecutive:3` / `maxTotal:20`（`denialTracking.ts:12-14`）；分类器两阶段 `max_tokens` 64 → 4096；**iron gate** `tengu_iron_gate_closed` 默认关 + 每 30 分钟刷新；`autoAllowBashIfSandboxed` 默认 true。

**08 Swarm 智能体**：见下方专项（第四节）。

**09 会话持久化**：append-only JSONL + `parentUuid` 链；路径 `~/.claude/projects/<sanitize(cwd)>`（`sanitizePath` 非字母数字→`-`，`MAX_SANITIZED_LENGTH=200`，超长切 200 再拼哈希）；轻量读窗口 `LITE_READ_BUF_SIZE=65536`（读头+尾）；写队列 `FLUSH_INTERVAL_MS=100`、`MAX_CHUNK_BYTES=100MB`、`mode:0o600`；UUID 去重；条目类型十几种（`last-prompt`/`file-history-snapshot`/`worktree-state`/`content-replacement`/`queue-operation`…）；子代理嵌在 `<sessionId>/subagents/agent-*.jsonl`；恢复用 `buildConversationChain()` + `checkResumeConsistency()` 比对 messageCount。**该章与本地源码几乎逐条吻合，未发现明显不符。**

**10 上下文装配**：`SYSTEM_PROMPT_DYNAMIC_BOUNDARY` 标记 + `shouldUseGlobalCacheScope()` 时才插；附件注入超时 1s；`MAX_INCLUDE_DEPTH=5`（防环用 processedPaths+depth）；提醒配置 TODO 10/10、PLAN 5/5、**AUTO 5/5（文档漏）**；记忆 `MAX_MEMORY_LINES=200`、`MAX_MEMORY_BYTES=4096`（注释 5×4KB=20KB/轮）、`MAX_SESSION_BYTES=60KB`；`invokedSkills` 键 `${agentId}:${skillName}`；有效提示词优先级 override > coordinator > agent > custom > default。文档「Ant ≤25 词」**本地查无**。

**11 压缩系统**：三层（微压缩 → 会话记忆 → LLM 全量摘要）。`COMPACTABLE_TOOLS` 恰 8 项；`AUTOCOMPACT_BUFFER_TOKENS=13_000`、`WARNING=ERROR=20_000`、`MANUAL=3_000`、连续失败熔断 3；会话记忆 `minTokens 10_000 / minTextBlockMessages 5 / maxTokens 40_000`；有效窗口 `= contextWindow − min(maxOutput, 20_000)`（200K 模型 → 阈值≈167K）；恢复预算 5 文件/50K/每文件 5K、技能 25K/5K；PTL `MAX_PTL_RETRIES=3` + 回退 20%；摘要 9 段；`<analysis>` 由 `formatCompactSummary` 剥离。**数字保真度极高。**

**12 启动引导**：12+ 快速路径（`feature()` 门控 + 动态 `await import()`），`--version` 零导入直接打印 `MACRO.VERSION`；`init.ts` 13 步顺序核对通过（memoize 包裹）；`apiPreconnect` 用 HEAD + 10s 超时；`main.tsx` 4683 行；启动剖析 `PHASE_DEFINITIONS` 四键；采样率**同文件三处不一致**（0.5% 与 0.1% 并存，`startupProfiler.ts:6/28/127`）。路径应为 `src/entrypoints/{cli,init}.ts`（文档写根级）。

**13 桥接系统**：`SPAWN_SESSIONS_DEFAULT=32` + `tengu_ccr_bridge_multi_session`；`DEFAULT_BACKOFF` 六项；`TOKEN_REFRESH_BUFFER_MS=5min`；**心跳实际是 `POST /sessions/{id}/worker/heartbeat`（timeout 5s）**，非文档说的 `PUT /worker`/20 秒；`tengu_bridge_repl_v2` 管的是「无环境无轮询」而非传输版本。目录在 `src/bridge/`（31 文件/536K，非 450K）。

**14 UI 状态管理**：`ink/` 是自研协调器 —— `createReconciler`（React 19）、位打包样式（`STYLE_SHIFT=17`/`HYPERLINK_SHIFT=2`/`WIDTH_MASK=3`）、`FRAME_INTERVAL_MS=16`、双缓冲 + `prevFrameContaminated`、`MAX_FOCUS_STACK=32`、优先级映射与 react-dom 一致。文档逐文件字节数**精确命中**（`store.ts` 836B、`screen.ts` 49323B、`REPL.tsx` 895850B），但目录汇总偏小（实测 96 文件/1.02MB）。「REPL.tsx 编译输出 12000 行」本地无对应（源文件 5005 行）。

**15 services/API 层**：`queryModel`/`withRetry`/`getCacheControl`/`should1hCacheTTL`/`getAssistantMessageFromError`/`getFeatureValue_CACHED_MAY_BE_STALE` 等行号**精确命中**；`TransportSchema` 是 `lazySchema(...)` 且成员顺序与文档不同；`GrowthBookUserAttributes` 另含 `deviceID` 等 6 字段；看门狗与持久重试的**门控**见第一节。

**16 基础设施与配置**：`SETTING_SOURCES` 五源顺序；四个 latch 字段 `boolean|null`；`switchSession` 与 `MAX_ENTRYPOINT_LINES=200`/`MAX_ENTRYPOINT_BYTES=25_000`（按换行边界切）命中；OTel 约 400KB、`@grpc/grpc-js` 约 700KB 的注释确实存在。**文档称 `bootstrap/state.ts` 只导入类型** —— 实测有两处运行时导入（`settingsCache`/`signal`），且源码自述 ESLint 的 bootstrap-isolation 规则**只查 `./` 与 `/` 前缀，路径别名可绕过**（这是文档说「隔离」而实现有洞的典型）。

**17 遥测/隐私/运维**：多层净化（构建时扫描器 → 运行时白名单 → 事件采样）。`firstPartyEventLogger` 上限 10000/200/8192；`remoteManagedSettings` 10000/5/3600000；**Datadog 白名单实际 44 条**（文档写 64）；采样 `shouldSampleEvent`；仓库指纹用 SHA256 截 16 字符；Buddy 18 物种 + 稀有度权重 60/25/10/4/1 + `shiny<0.01`。

## 三、横向：可迁移 / 已在案 / 明确不抄

| 机制 | claudecode 做法 | daluo 现状 | 结论 |
|---|---|---|---|
| 五级压缩 + 阈值常量 | 13K/20K/3K/40K、失败熔断 3、PTL 回退 20% | 有压缩（`compactSession`/`contextThresholdTokens`）+ 溢出 step | **可对齐阈值口径**（尤其「有效窗口 = ctx − min(maxOutput, 20K)」） |
| 不可变消息快照（保 prompt cache） | 跨轮字节一致 | 无 prompt cache（A5 在案） | 记档：做 cache 时**必须**先有这条 |
| 异步生成器作协议 | 背压 + `.return()` 完美取消 | 用 AbortSignal + steps | 各有所长，**不抄**（daluo 的 steps 是声明式取舍） |
| 门控即「默认关」的诚实标注 | 多处 ant-only/实验 | — | **抄习惯**：daluo 的 spec 已要求「不把实验项写成默认」 |
| Bash 大小看门狗 + treeKill | 5s 检查、SIGKILL(137) | bash 有超时与后台任务 | 可对照（daluo 的 `BackgroundTask` 状态联合是 `running/completed/stopped/error`） |
| 权限流水线有序短路 | 1a–1g + 熔断 3/20 | policy 单点 + 三档 profile + DSL | daluo 更简单；**熔断（连续/累计拒绝上限）值得补** |
| Hook 事件 27 种 | 27 事件 × 4 类型 | 5 个决策点 | daluo 明确「Hook 14 事件表」排低，**维持**（27 种是产品级 hook 面，不是 agent 内核） |
| `bootstrap-isolation` 有洞 | 只查 `./` 前缀 | — | 记档：**「声明式约束必须有对应检查」**的反面教材 |
| DreamTask（整理记忆 + 回滚锁） | `priorMtime` 当回滚锁 | 记忆是 append-only 日志 | **不抄**（哲学不同：daluo 的日志无可回滚的「整理」） |
| UDS 跨会话邮箱 | `UDS_INBOX` 特性 | 明确 Out of Scope | **维持不做**（daluo 只做进程内 + 项目分桶） |
| 统一后台任务状态联合 | 7 变体 `TaskState` | **四套各自独立**（bash/subagent/workflow/member） | **值得抄**：统一状态面能少一处漂移（见第五节候选） |

## 四、第 08 章专项：claudecode Swarm vs daluo team（两边都经源码核实）

| # | 机制 | claudecode Swarm | daluo（`packages/core/src/agent/team/`） |
|---|---|---|---|
| 1 | 状态落点 | `~/.claude/teams/<team>/{config.json,inboxes/*.json}` + 锁文件 | **Root 会话事件日志**（`service.ts:8-9`），无独立文件 |
| 2 | 邮箱 | 每成员一个 JSON 收件箱文件 | `team/message/queued → delivered` 事件（`schema.ts:247-264`） |
| 3 | 消息类型 | **9 种带类型控制消息**（`permission_request`/`shutdown_request`/`plan_approval_request`…） | 只有一种内容消息，**无类型子枚举**（`schema.ts:234-241`） |
| 4 | 已读/并发 | 锁文件指数退避（10 次重试 5–100ms） | 无游标（`queued − delivered` 差集，`service.ts:945-980`）+ `serialize()` 串行互斥 |
| 5 | 执行后端 | tmux / iTerm2 / 进程内三后端 + 检测优先级 | **仅进程内**（`runner.ts:374-391` 递归 run） |
| 6 | 权限委托 | 工人**无终端** → `permission_request` → 领导代问用户 → 回执 | peer **直接继承 Lead 的 `askUser`/`askQuestion`**（`runner.ts:398-402`）；无「经 Lead 二次转呈」层；无通道时 `ask_user_question` 不注册、ask 只能失败 |
| 7 | 计划审批 | `plan_mode_required` + 领导批准 + 批准后继承权限模式 | **无**（plan 工具对所有 run 无条件注册，`runner.ts:488-490`） |
| 8 | 解散 | `shutdown_request` ↔ `approved/rejected`（**成员可拒绝并给理由**） | `dismiss_member`（仅 Lead）→ `released` 墓碑；**运行中直接拒**（`TEAM_MEMBER_RUNNING`，须先 `interrupt_agent`，`service.ts:910-912`）；**无拒绝通道** |
| 9 | 任务板 | 任务目录 + 重置编号 | `Task`（owner/blockedBy/writeScopes/obligations/revision）+ 回执 `TeamTaskResult` + **义务核验**（command+exitCode=0 逐字比对，`service.ts:331-335`）；`TEAM_TASK_RESULT_REQUIRED`（`service.ts:1487`） |
| 10 | 完成通知 | `<task-notification>` 注入 user 消息（task-id/status/result/usage） | **无推送事件**；同步路径直接返回，后台靠 Lead 轮询 `member_result`/`wait_agent`（`tools.ts:635-683`） |
| 11 | 编制与额度 | 一领导一团队；成员由 leader 生成 | `maxMembers:8` / `councilSeats:8` / `maxTasks:256` / 每成员待收 64（`service.ts:45-51`）；席位列 `.daluo/seats/`、临时成员 tmpdir 按项目哈希分桶 |
| 12 | 记忆/DreamTask | 后台整理 + `priorMtime` 回滚锁 | **无**（只有记忆来源标签含 `'dream'`，`memory.ts:20-22`） |
| 13 | 跨会话 | UDS `UDS_INBOX` | **无**（`peer.ts:24-28` 明写 Out of Scope） |

**结论**：daluo 在「可审计性（事件溯源）、任务回执与义务核验、额度/席位分离」上更强；claudecode 在「多后端执行、权限委托的类型化往返、成员侧的协商（拒绝解散/计划审批）、统一任务状态」上更成体系。第 4、6、8、13 条是两边的真实差异，不是优劣。

## 五、附：搜索能力横向实读（8 家）与 daluo 的实测结论

| 产品 | 有内置搜索 | 谁执行 | 用户是否要另有 key |
|---|---|---|---|
| claudecode | `WebSearchTool` | Anthropic 服务端内建 `web_search_20250305` | 不要新 key，但**按次计你的账**：`webSearchRequests: 0.01`（`modelCost.ts:41`），上限 8 次/调用，**仅美国**，Bedrock 不支持 |
| codex | 有，**默认开**（`cached` 档） | OpenAI Responses 内建 `web_search` | 不要新 key（复用 provider auth）；四档 disabled/cached/indexed/live；provider 能力门控；**与审批档联动**（read-only→cached、danger-full→live） |
| MiMo-Code | `websearch` | provider 自己的 `/v1/chat/completions` 读 `annotations` | 不要新 key；**免费额度 + 超量充值**（`QUOTA_EXCEEDED` 原文） |
| dsh | 有，三家 provider 可插 | deepseek 走自家服务端；exa/perplexity 走第三方 | deepseek 路复用 `DEEPSEEK_API_KEY`；exa/perplexity **要 `EXA_API_KEY`/`PERPLEXITY_API_KEY`，空则该 provider 不可用** |
| sirius | `websearch` | 默认内置 provider；Exa 走 `SIRIUS_ENABLE_EXA` | 默认不要；开 Exa 才要。不可用时回文案让模型改用 webfetch |
| wave-agent | **无内置**（只有 `webFetchTool`） | 仅一个 Tavily MCP 示例 | 要（自己配） |
| pi | 未找到 | — | — |
| **daluo** | **无** | — | — |

**daluo 的实测（决定性）**：当前 LLM endpoint（`ai.yunxinapi.com/hub/v1`）`/models` 无任何 search/plugin 条目；带 `tools:[{type:'web_search'}]` 请求被**静默忽略**（响应无 `annotations`/`web_search`/`citations`）。即**模式 2（复用已有 key、零新增依赖）在它上面不成立**——要做得 BYO 第三方 key，而真实使用证据为零（300 次真实调用里「搜索类需求」只有 registry 查询，且已用 `web_fetch` 解决）。

**结论**：维持「不做」；若将来要上，按「搜索只回 URL+片段、读取仍走 `web_fetch` 那条 SSRF 闸门、结果在完成契约里显式标为**非证据**、配了才注册（`EXA_API_KEY`/`TAVILY_API_KEY` 式）、真机用例进 `test:smoke`」的形态做。

## 六、这份材料反过来教了 daluo 什么

1. **「门控当默认」是文档最常见的失真**，而 daluo 的 spec 已经要求「不把实验项写成默认」——这条纪律要保住（本轮 17 章里至少 5 处栽在这里）。
2. **声明式约束必须有对应检查**：claudecode 的 `bootstrap-isolation` ESLint 规则自述只查 `./` 前缀，于是 `state.ts` 里两处运行时导入长期逃过检查。daluo 的同类闸（`check:erasable`、`api-surface` 快照、`sdk-surface` 结构门）已经比它严——**这是验证「门必须能失败」的又一个理由**。
3. **统一任务状态面**（claudecode 七变体 vs daluo 四套独立）是一个真实的结构差异，见第七节候选。
