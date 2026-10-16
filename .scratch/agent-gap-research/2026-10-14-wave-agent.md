# 上游深读：wave-agent（`wave-workspace`，HEAD `a7dce16a`，2026-10-13）

> 旧审计篇：`.scratch/agent-gap-research/H-pi-wave-spica-vega.md`（§2.2 + 机制 1/2/3/7/8/13/16/17/19/20/21/22/23，基于 `wave-workspace 1.0.4`，2026-09-21）
> 读法：本仓 `scripts/code-graph.ts` 索引（993 文件 / 1825 符号 / 5117 边 / 314k 行）+ 直接读 `packages/agent-sdk/src`、`docs/specs/**`。codemap MCP 本会话不可用。

## 1. 更新量盘点

- **窗口**：`git log --since='2026-09-21 13:39'`（旧审计篇提交时刻）⇒ **93 提交**（BRIEF 记 116，口径略宽，含 bump/docs）；HEAD 停在 `a7dce16a`。
- **主要 scope**（窗口内提交数）：`feat/fix(agent-sdk)` **20**、`webview` **12**、`desktop` **10**、`plugin` 2、`artifact` 2、`docs(specs)` 4、`compact/session/host/logs/code/ci` 各 1–3。
- **内核面（本轮长出来的）**：① **外部 hook 机制对齐 CC**（`asyncRewake` 回灌唤醒 + `hookSpecificOutput.additionalContext` 正交通道 + 退出码表 + WorktreeCreate/Remove hook，`d40ca71d`）+ 注入命令权限门（`bashCommandGate.ts`）；② **Workflow 运行态收敛**（turn 预算账本、结构化输出工具、沙箱自省、规模预警，`8a834f31`+`11c918b3`）；③ **出站头由命令动态提供 + monitoring 接进配置合并**（`1db0f874`）；④ **记忆索引容量治理**（`352ca663`）；⑤ **插件市场对齐 CC + 服务端托管插件下发**（`5ca41f55`+`8bb2395f`）；⑥ **流式断连降级非流式重发**（`968a7997`）；⑦ **Edit/Write 先读后写守卫删除**（`4d2f2797`）；⑧ **会话稳定根**（项目级配置/元信息锚回 initialize cwd，`af6d1d2f`+`19a98603`）。
- **与 H 篇的差异**：H 篇覆盖的记忆/压缩/权限/宿主集成机制**全部仍成立**（本轮未推翻），但**新增了一整条 hook 子系统**（H 篇未覆盖，因当时 wave 无异步回灌与结构化通道）与 **Workflow 运行态半**（H 篇只记 journal/budget，本轮把脚本运行时/结构化输出/预算账本做实）。宿主传输层（stdio JSON-RPC）在 H 篇仅一句带过 ⇒ 本次按 BRIEF 专属线索深读。

## 2. 形态与分工（专属线索：编辑器/桌面集成契约）

单仓 7 包：`agent-sdk`（内核，237 文件 / 67.5k 行）+ 四宿主 `code`(CLI, React/Ink) / `vscode` / `jetbrains`(Kotlin) / `desktop`(Electron) + 两共享件 `webview`(React IIFE) / `webview-fixtures`(宿主→webview 消息契约 fixture)。**宿主不在自己的进程里跑 Agent**，一律 spawn `wave --stdio` 子进程用 **JSON-RPC 2.0（每行一个 JSON）**通信（`docs/specs/ui/stdio-transport.md`、`packages/code/src/stdio/protocol.ts`）。

**与 daluo 的对照**：daluo 的进程外消费走 **HTTP/CLI**（`G9-02`/`G9-03`/`G9-06`/`G9-10`），进程内消费走 **SDK 工厂**（`spec/embedding-sdk.md`）；跨载体传输已立 `spec/framed-transport.md`（**4 字节大端长度前缀** + 传输中立 `ByteTransport`，来源 **pi**），另一条线是 SSE（`spec/web-transport.md`，单行 JSON + `Last-Event-ID` 重放）。wave 走的是 daluo `framed-transport` **明确否掉**的「换行划界」一路线——但 wave 是 stdio 文本场景（JSON 自带转义），daluo 的判据针对二进制/载荷内换行，两者不冲突（见 §4）。

## 3. 发现表（`| 发现 | 上游证据 | daluo 现状（实测） | 判决 | 建议 |`）

| 发现 | 上游证据 | daluo 现状（实测） | 判决 | 建议 |
|---|---|---|---|---|
| **hook 子系统：`asyncRewake` 回灌唤醒**（后台跑、退出码 2 时经 task-notification 队列唤醒模型；不阻塞本轮回复） | `packages/agent-sdk/src/managers/hookManager.ts:248,307`（`rewakeOnBlockingError`）；`docs/specs/automation/hooks.md`「异步 Hook 回灌唤醒」 | **无外部 hook**（`TODO.md:1086` `P0-20`、`:1171` `P1-70`、`:1624` `G6-73`；daluo 的 hook = 进程内 cordis 决策点，`spec/extension-surface.md:11,39`） | **真缺口（已登记，本轮补证据）** | 增强 `P0-20`/`P1-70`：把「异步 hook 结果经通知队列回灌唤醒 = 唯一不阻塞回复的复核通道」写进验收面 |
| **hook 结构化输出通道 `hookSpecificOutput.additionalContext`**（与退出码**正交**：JSON stdout 无论退出码都注入；`Stop`/`SubagentStop` 刻意不支持） | `hookManager.ts:603,622`（`ADDITIONAL_CONTEXT_EVENTS`、`injectAdditionalContext`）；`hooks.md`「结构化方式：JSON 输出」 | 无外部 hook（同上） | **真缺口（同源）** | 并入 `P0-20` 验收面：区分「报错档（exit 2 + stderr）」与「上下文档（additionalContext）」两种语义 |
| **注入命令权限门**（技能/命令正文里的 `!`cmd`` 执行前按 Bash 工具**同一套** `PermissionManager` 判，未覆盖即中止整次调用） | `packages/agent-sdk/src/utils/bashCommandGate.ts:25-55`（`createBashCommandGate`）；`d40ca71d` 提交说明 | **有意不做**：`spec/skill.md`「内联 shell 执行…daluo v1 不做」 | **不适用（daluo 无该通道）** | 不改；若将来开 `!`cmd`` 通道，**必须**沿用本门的「同一套规则、无回调即拒」形态 |
| **Workflow turn 预算账本**（主循环与**同一 turn 的所有 workflow** 共享一份输出 token 账；`+250000` 目标只在 >1 万时采信） | `packages/agent-sdk/src/managers/turnBudgetLedger.ts:23-80`（`TurnBudgetLedger.beginTurn/getTurnSpent`）；`docs/specs/multi-agent/workflow.md`「预算与规模硬上限」 | `spec/budget.md` 有 **run 级**三维预算（`maxTurns/maxTokens/maxDurationMs`），**无 turn 级共享账本**；`rg -n 'turnBudget\|token target' spec packages/*/src` **零命中** | **真缺口（能力级，中）** | 见 §4-②：加「turn 级共享输出账」——跨主会话 + 子代理/工作流 |
| **Workflow 结构化输出**（`agent({schema})` 注册 `StructuredOutput` 工具 + prompt 约定 + 会话内 nudge，**不用 forced tool_choice**，因为强选 tool 会破坏思考模型） | `packages/agent-sdk/src/workflow/structuredOutput.ts:25,28,44,55`（`MAX_STRUCTURED_OUTPUT_RETRIES=5`、`NUDGE_MARKER`、`createStructuredOutputTool`） | `spec/a3-subagent.md` 子代理只回文本 report，**无 schema 约束**；脚本式 workflow 本仓**有意不做**（`spec/workflow.md` 决策 1 = 纯数据 DAG） | **部分真缺口（子代理结果 schema）/ 编排形态有意分叉** | 见 §4-③：只借「schema 化子代理返回」，不借脚本编排 |
| **流式正文中途断连 ⇒ 降级非流式重发一次 + 按 id 定向丢弃半截助手消息**（新增 `assistantMessageDiscarded` 通知，而非补错误块） | `968a7997` 提交说明 + `packages/agent-sdk/src/services/aiService.ts`/`messageManager.ts`；`docs/specs/core/ai-error-handling.md` | `spec/llm-errors.md`「边界 3」**明文**：`LlmStreamError`/`LlmTimeoutError` 的**不可重试语义不变** ⇒ 中途断连停在半截 + 错误块 | **真缺口（传输鲁棒性）** | 见 §4-①：mid-stream 断连的兜底路径 |
| **Edit/Write 先读后写守卫**（wave **删除**：CC 2.1.285 实测该守卫对非老模型等价于不存在；陈旧读取能唯一匹配则放行 + 前置提示，`Write` 保留硬拒绝） | `4d2f2797` 提交说明 + `packages/agent-sdk/src/tools/editTool.ts` | daluo **有** read-first 只读门（`spec/edit-tool.md:18,60-65`：dispatch 维护 `readSet`，edit 需先 read_file），G2-09 于 2026-10-13 刚落 | **有意分叉（方向相反，见 §6）** | 记一条：wave 证据是「守卫对默认 auto-allow Read 的模型是空转」；daluo 需正面回答自己为什么留 |
| **出站头由命令动态提供**（OTLP 头由配置的命令 stdout 给出，29 分钟 TTL 刷新，凭据可轮换而无需重启宿主；失败沿用上次成功的头、按失败种类限流告警；stdout 即凭据，绝不进日志/审计/span 属性） | `packages/agent-sdk/src/telemetry/headersHelper.ts:24,31,34`（`HEADERS_HELPER_TIMEOUT_MS`/`REFRESH_MS=1_740_000`）；`1db0f874` 提交说明；`docs/specs/enterprise/opentelemetry.md` | daluo **无 OTel/遥测**（`spec/compat-sirius.md` 明文「Telemetry 排低」；`rg -rln 'opentelemetry\|OTel' spec packages/*/src` 无实现）；`spec/agent-parity.md` 的 P0-1/P1-2 只谈缓存标记 | **未核实/暂不适用（daluo 无遥测面）** | 不立项；记「凭据轮换走命令而非静态串」这一条（若将来接 OTel 再借） |
| **记忆索引容量治理**（MEMORY.md 入口有行数/字符上限，加载期点名超限 + 写入侧闸 + 回填；主题文件 200 上限、128 字符描述上限） | `packages/agent-sdk/src/utils/memoryIndex.ts:22,143`、`packages/agent-sdk/src/utils/memoryCapNotices.ts:84,128`、`packages/agent-sdk/src/constants/memory.ts`；`352ca663` 提交说明；`docs/specs/core/memory-management.md` | daluo 记忆是 **JSONL append-only + fold**，明文**不引 .md 文件形态**（`spec/a4-memory.md:99`）；有 recall 预算滤噪（`:212`） | **有意分叉（形态不同）** | 不改；但「**索引容量上限 + 加载期点名 + 写入侧闸**」三件套的不变量值得记（见 §6） |
| **插件市场对齐 Claude Code 生态 + 服务端托管插件下发**（`.claude-plugin` 市场清单/来源解析 `pluginSource.ts`；`enabledPlugins`/`marketplaces` 由服务端托管配置下发并热重载） | `5ca41f55`、`8bb2395f` 提交说明 + `packages/agent-sdk/src/utils/pluginSource.ts`、`services/MarketplaceService.ts`；`docs/specs/ecosystem/plugin.md`、`docs/specs/enterprise/server-managed-config.md` | daluo 插件是 **本地 TS 模块配置驱动**（`spec/plugin-system.md` 决策 2：不用 YAML、**Out of Scope 含插件市场**）；`G4-46`（`TODO.md:1486`）验收面已含「安装与来源」 | **真缺口（已登记 G4-46，本轮补来源形态）** | 给 `G4-46` 补证：CC 生态兼容的市场清单解析 + 服务端托管 enabledPlugins 热重载 |
| **stdio JSON-RPC 宿主契约**（单子进程多会话，信封带 `sessionId` 路由；server→client 逐状态通知；daemon 走 unix socket + `ssh -L` 支持远端会话的 detach/attach 状态重同步 + `listPendingPermissions` 重连后再现待批准） | `packages/code/src/stdio/protocol.ts:17,36,49,142`（`RequestMethod`/`ServerNotificationMethod`）；`packages/code/src/stdio/daemonServer.ts:1-20`；`docs/specs/ui/stdio-transport.md`、`docs/specs/ui/ide-plugin.md` | daluo 无 IDE 插件（`G9-13`，`TODO.md:1734`，降 P1）；进程外走 HTTP/CLI；断线重连 = **fold 重放**（`spec/b3-server.md`、`spec/web-transport.md`，`Last-Event-ID`）；`spec/permission-response.md`「fold 的 AskRequest（重放不丢档）」 | **真缺口（宿主集成契约，G9-13 前置）/ 重连机制已覆盖（形态不同）** | 见 §4-④：`G9-13` 落地时的宿主契约原型 |
| **会话稳定根**（区分 **session root = initialize 时的 cwd** 与 **workingDirectory = 被会话内 bash `cd` 漂移的目录**：项目级配置/会话元信息/项目根一律锚 session root；「用户正在看的目录」仍跟 workingDirectory） | `af6d1d2f`、`19a98603` 提交说明；`docs/specs/desktop/desktop-account-and-settings.md` 场景 16 | daluo 的 cwd 在 run 起点固定（`packages/core/src/agent/runner.ts` 用 `input.env.cwd`；bash 工具的 `cwd` 是显式入参，**无 shell `cd` 持久化漂移**）；`rg '稳定根\|cwd 漂移' spec packages/*/src` 零命中 | **不适用（daluo 结构上无漂移）** | 不改；但「两个 cwd 语义分离」的判据若将来加持久 shell，需照抄 |
| **Artifact 工具**（发布本地 .html/.md 为默认私有网页 + `list`/`assets` 五动作；客户端担语义：扩展名→MIME 白名单、单资源上限、`realpath` 后校验可读区 + 读写前后复核 inode/size/mtime；写动作首次确认后同会话自动允许、**确认框隐藏「始终允许」**） | `594dbc7a`、`89118a93` 提交说明；`docs/specs/core/artifact-tool.md` | daluo **无 artifact**（`rg -rln 'artifact' spec packages/*/src` 无实现） | **真缺口（产品能力，中低）** | 见 §6「值得借」：**写动作确认框不给「始终允许」** 与 **读资源用短期 assetToken 而非会话 Bearer** 两条安全切法 |
| **宿主内置 CLI 三件套 + 运行依赖按需自装 + 优雅降级**（VSCE 内置 CLI 用宿主 Node 跑；JB 借用系统 Node≥22；rg/sharp 由 CLI 启动期从 npmmirror 自装进 `~/.wave/cli/node_modules/` 共享，**下载失败不阻断启动**、下次重试） | `docs/specs/ui/stdio-transport.md`「CLI 交付方式」/「初始化失败诊断」；`packages/code` | daluo 有 rg 依赖的**纯 Node 兜底**（`spec/grep-glob.md`「rg 缺席兜底」，2026-09-20 翻面）与**sandbox 后端显式安装**（`spec/tech-stack.md`） | **已覆盖（形态不同）** | 不改；daluo 的「缺失即降级 + 如实报能力不可用」与 wave「下载失败不挡启动」同源 |


## 4. 真缺口建议（≤5，按价值排序；编号待 `TODO.md` 族计数器分配）

> 每条给「可直接贴进 `TODO.md` 的一句话条目」（含**现状 + 来源**）。**已登记的老条目**不重复立项，只补验收面。

### ① mid-stream 断连兜底：[llm transport 鲁棒性]

> - [ ] **G7-xx 流式正文中途断连 ⇒ 降级非流式重发一次 + 定向丢弃半截消息** —— 现状：**无**；`spec/llm-errors.md`「边界 3」明文 `LlmStreamError`/`LlmTimeoutError` 不可重试 ⇒ 响应头到达后的正文断连（休眠 / 网络切换 / 代理重置）**没有任何兜底**，轮次停在半截内容 + 错误块。上游对标 wave-agent `968a7997`：失败（非用户中止）时以 `stream:false` **重发一次**，并把失败尝试已流出的助手消息**按 id 丢弃**（新增 `assistantMessageDiscarded` 通知，CLI/桌面/IDE/webview 全链贯通），而不是补错误块；工具调用无需特判（工具在返回后才执行，半截消息作废即随之消失）。来源：wave-agent `968a7997`、`packages/agent-sdk/src/services/aiService.ts`。落地：`packages/core/src/llm` + `core/session`（丢弃需一条可重放的 `message/assistant.discarded` 语义事件，**不得**破坏 append-only）。判据必须含：断连 ⇒ fetch 被调 **2 次**（流 + 非流）且最终投影**不含**半截消息。

### ② turn 级共享预算账本：[预算/编排]

> - [ ] **G5-xx turn 级共享输出 token 账（主循环 + 同一 turn 的所有子代理/工作流共用一份）** —— 现状：`spec/budget.md` 有 **run 级** 三维预算（`maxTurns/maxTokens/maxDurationMs`），**无 turn 级共享账**；`rg -n 'turnBudget\|token target' spec packages/*/src` **零命中**。上游对标 wave-agent `TurnBudgetLedger`（`turnBudgetLedger.ts:23-80`）：`spent() = 累计输出 token − 本轮起点基线`，**只记 `completion_tokens`**（`total_tokens` 会把 cache 读写折进 prompt 侧，重复计费），主循环与每个工作流共享同一账、子代理 turn 嵌在父 turn 内**不重新置基线**。来源：wave-agent `turnBudgetLedger.ts`、`docs/specs/multi-agent/workflow.md`「预算与规模硬上限」。落地：`core/agent`（账本）+ 预算决策点消费。

### ③ 子代理结果 schema 化：[编排交付]

> - [ ] **G5-xx 子代理/工作流节点可声明结果 schema，返回前做一次工具化校验** —— 现状：`spec/a3-subagent.md` 子代理只回**文本 report**，无 schema 约束。上游对标 wave-agent `createStructuredOutputTool`（`structuredOutput.ts:25,55`）：注册一个 `StructuredOutput` 工具（input schema = 调用方 schema）+ prompt 约定 + 会话内 nudge（`MAX_STRUCTURED_OUTPUT_RETRIES=5`），**刻意不用 forced `tool_choice`**——强选工具会破坏思考模型（wave 在 `aiService` 请求层对此有降级）。来源：wave-agent `structuredOutput.ts`、`docs/specs/multi-agent/workflow.md`「来自 agent 的结构化输出」。**注意**：本仓 `spec/workflow.md` 决策 1 已明文否掉「模型写 JS 脚本编排」⇒ **只借 schema 化返回，不借脚本运行时**。落地：`core/agent`（子代理返回契约）+ `spec/a3-subagent.md` 演进。

### ④ 宿主集成契约原型（`G9-13` 前置）：

> - [ ] **G9-13（补注）IDE 插件落地前先定宿主↔agent 的 JSON-RPC 契约** —— 现状：`G9-13`（`TODO.md:1734`）只有「IDE 插件本体（VS Code/JetBrains/Cursor/专用插件）」一行，**没有宿主传输契约条目**。上游对标 wave-agent `docs/specs/ui/stdio-transport.md`：宿主 spawn 单个 `wave --stdio` 子进程，JSON-RPC 2.0 每行一 JSON，**信封带 `sessionId` 做多会话路由**，server→client 逐状态通知（`assistantContentUpdated`/`toolBlockUpdated`/`compactBlockAdded`/`contextUsage` 等，`packages/code/src/stdio/protocol.ts:142`）、client→server 的权限应答 `permissionResponse`；daemon 走 unix socket + `ssh -L` 支持远端会话 detach/attach 后**状态重同步**。来源：wave-agent `stdio-transport.md`、`daemonServer.ts`。**与 daluo 已立契约的关系**：daluo 已选 `framed-transport`（长度前缀、载体中立）⇒ 本条**不是**换回换行划界，而是把「多会话路由 / 通知面 / 重连重同步 / 待批准再现」四张脸补进 `G9-13` 的验收面。

### ⑤ 外部 hook 体系（增强 `P0-20`，不新立项）：

> - [ ] **P0-20（补注）外部 hook 的验收面须含「异步回灌唤醒」与「结构化上下文通道」两种形态** —— 现状：`P0-20`（`TODO.md:1086`）只写「第三方脚本可改写入参 / 阻止 / 追加上下文」。上游对标 wave-agent `d40ca71d`：① `asyncRewake`（后台跑、退出码 2 时经 **task-notification 队列**回灌并唤醒模型，本轮回复不被阻塞）；② `hookSpecificOutput.additionalContext`（与退出码**正交**：合法 JSON stdout 无论退出码都注入，`Stop`/`SubagentStop` 刻意不支持——要它们继续干活仍用 exit 2）；③ 完整退出码表（0/2/其他）× 每事件行为。来源：wave-agent `hookManager.ts:248,307,603,622`、`docs/specs/automation/hooks.md`。落地：`core/agent` 决策点 + `protocol`（若回灌走 wire）。

## 5. 查了但不是缺口（防下次重复劳动）

| 上游件 | 为什么不是缺口 |
|---|---|
| 注入命令权限门 `bashCommandGate.ts` | daluo **没有** `!`cmd`` 这个通道（`spec/skill.md` 明文「daluo v1 不做」）⇒ 无「同一套规则」可接。**若将来开**该通道，本门是必须照抄的前提（fail-closed：无回调即拒）。 |
| 会话稳定根（session root vs workingDirectory） | daluo cwd 在 run 起点固定、无 shell `cd` 持久化漂移（`runner.ts` 用 `input.env.cwd`），结构上不存在「漂移后写错项目目录」这个 bug。**只有**将来引入持久 shell 才需要。 |
| 记忆索引容量治理（MEMORY.md 上限 + 点名 + 写入侧闸 + 回填） | daluo 记忆是 JSONL append-only + fold，**明文不引 .md 文件形态**（`spec/a4-memory.md:99`），已有 recall 预算滤噪（`:212`）。能力位是另一种实现，不是缺口。 |
| 断线重连「状态重同步 + `listPendingPermissions`」 | daluo 的重连 = **fold 重放**（`spec/web-transport.md`、`spec/b3-server.md` 的 `Last-Event-ID`），`spec/permission-response.md` 明确「fold 的 `AskRequest`（重放不丢档）」⇒ 待批准 naturally 由重放再现，无需独立的 `listPendingPermissions` RPC。 |
| 宿主内置 CLI 三件套 + rg/sharp 按需自装 + 下载失败不挡启动 | daluo 已有 **rg 缺席纯 Node 兜底**（`spec/grep-glob.md`）与 **sandbox 后端显式安装**（`spec/tech-stack.md`）；「能力缺失 ⇒ 降级 + 如实报」的口径一致。 |
| 脚本式 workflow（`scriptRuntime.ts` 881 行 + `metaLiteral.ts` 白名单 + 沙箱自省 + 规模预警） | 本仓 `spec/workflow.md` 决策 1 **明文否掉**「模型写 JS 脚本编排」（对齐三原则③声明式），改走纯数据 DAG + 波间门（`G5-47`）。形态分叉是**有意的**；只在 §4-②/③ 借其中的预算与 schema 两个子机制。 |
| 遥测出站头 `headersHelper` + monitoring 配置合并 | daluo **无 OTel/遥测面**（`spec/compat-sirius.md` 明文排低）⇒ 无消费方，暂**不适用**（凭据纪律一条见 §6）。 |
| webview 单 React 源 + 双宿主构建 + `webview-fixtures` 跨宿主消息契约 fixture | daluo **无 webview 层**、无 IDE 插件（`G9-13` 未做）⇒ 不适用；其「用共享 fixture 包把 N 个宿主的消息契约钉在一起」的做法在 `G9-13` 落地时可借（见 §4-④）。 |

## 6. 值得借的设计（哪怕不立项，也要记下）

1. **回灌走既有队列，绝不新造通道**：`asyncRewake` 复用 task-notification 队列（空闲会话起新 turn / 忙会话把文本注入当前 turn）；**唤醒条件严格 = exit 2**，其他退出码 / 超时 / spawn 失败**绝不唤醒模型**（`hookManager.ts:307`）——区分「跑完没人看」与「噪声唤醒」。与 daluo `P0-22`（定时自唤醒）同源，值得抄这个「条件收窄」。
2. **「送到」与「用什么档位送」正交**：exit 2 + stderr = **报错档**（`PreToolUse` 变失败工具结果 / `Stop` 阻止停止）；`hookSpecificOutput.additionalContext` = **上下文档**（`<system-reminder>` 包裹的 `isMeta` user 消息，不进对话 UI）。同一通道、两种语义，比「非黑即白」更贴模型的需要。
3. **fail-closed 的注入门**：注入命令在模型介入前运行、**没有 tool call 可挂交互提示** ⇒ 未覆盖即**拒**（`bashCommandGate.ts:41-55`）。与 daluo 全线 fail-closed 纪律同源，是本仓将来开任何「无交互上下文」通道的模板。
4. **预算只记输出 token**：`TurnBudgetLedger` 只吃 `completion_tokens`，注释点明「`total_tokens` 已把 cache 读写折进 prompt 侧，计它会每请求重复算整段上下文」（`turnBudgetLedger.ts:19-20`）；子代理 turn 嵌父 turn 内**不重新置基线**。daluo 的 `G7-20` token-meter 是同一纪律的另一实现，可互校。
5. **schema 化返回用「工具 + prompt + nudge」而非 forced `tool_choice`**：强选工具会破坏思考模型；wave 用工具自身校验参数（失败作为工具结果回给模型，让它在同一 turn 内重试）+ 最多 5 次 nudge（`structuredOutput.ts`）。
6. **半截消息「定向丢弃」而非补错误块**：`discardAssistantMessage` **拒绝丢弃已落盘条目**（否则 `saveSession` 的 slice 会漏消息）。对 daluo 的 append-only JSONL 是硬约束——丢弃必须表达为一条**可重放**的语义事件，不能物理抹除。
7. **两个 cwd 语义分离**：session root（initialize cwd，供项目级配置/元信息/项目根）vs workingDirectory（被 `cd` 漂移，供「用户正在看的目录」）。每处用途各取所需，一个概念不留两套取值。
8. **凭据纪律**：`headersHelper` 的 stdout **即凭据** ⇒ 绝不进日志 / 审计 / span 属性 / 错误消息；失败日志只带失败**种类 + 退出码**。daluo 有 `env-scrub`/`memory/scrub`，可对齐这条「凭据只出现一次、且不落任何观测面」。
9. **写动作确认框隐藏「始终允许」**（Artifact）：可撤销的窄授权不该给「永久」按钮；**读资源用短期 `assetToken`**（TTL 1h、非会话 JWT）而非会话 Bearer。与 daluo `S-01/S-02`（授权对象化 + 改后批准）同族。
10. **凭据轮换无需重启宿主**：出站头按 29 分钟 TTL 刷新，让宿主进程（桌面/IDE，长生命周期）不必重启即可拿到新 token（`headersHelper.ts:31-34`）。这是「长生命周期宿主」这一形态特有的要求。

## 7. 边界（未核实 / 缺账）

- **H 篇旧结论**：本次只做「变了什么/还成不成立」的抽查（hook 子系统、工作流运行态、宿主传输、会话根、Edit 守卫、流式降级），**未逐条重跑** H 篇的记忆/压缩/权限机制 ⇒ 那批结论标注为「本轮未推翻，按 H 篇为准」。
- **Artifact 服务端契约**：只读了客户端规格（`docs/specs/core/artifact-tool.md`），**未实测** codechat 服务端端点；判决按「客户端能力」给。
- **`ZCode`/`Tianshu`/`pi`**：本轮不负责，未读。
- **`code-graph.ts` 聚合**：本仓产物 993 文件 / 1825 符号，与 H 篇记的 934 文件同量级（本轮窗口新增主要是测试与 `webview`）。
