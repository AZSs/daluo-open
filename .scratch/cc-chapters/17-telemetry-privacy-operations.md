# 17 遥测、隐私与运维

范围/源码坐标：
- `src/services/analytics/`（9 个文件：config.ts、datadog.ts、firstPartyEventLogger.ts、firstPartyEventLoggingExporter.ts、growthbook.ts、index.ts、metadata.ts、sink.ts、sinkKillswitch.ts）
- `src/utils/undercover.ts`、`src/utils/attribution.ts`、`src/utils/commitAttribution.ts`、`src/utils/fastMode.ts`
- `src/services/remoteManagedSettings/`（5 个文件：index.ts、securityCheck.tsx、syncCache.ts、syncCacheState.ts、types.ts）
- `src/constants/prompts.ts`、`src/buddy/`、`src/voice/`、`src/tasks/DreamTask/`

一句话概括：文档描述 Claude Code 的"生产暗面"——第一方（1P）+ Datadog 双通道遥测、用户无法关闭的数据采集、动物代号隐匿体系、三层 feature 门控、卧底模式、远程托管设置与紧急开关，以及编译时门控后的未来功能；本地源码大体印证了这些机制与关键常量，但存在若干数字/文件/位置偏差。

## 机制（逐条，带数字与标识符）

1. **通道 A：第一方直连**。`src/services/analytics/firstPartyEventLogger.ts:300-302` 三个常量与文档完全一致：
   - `DEFAULT_LOGS_EXPORT_INTERVAL_MS = 10000`（10 秒批量刷新）
   - `DEFAULT_MAX_EXPORT_BATCH_SIZE = 200`（每批最多 200 事件）
   - `DEFAULT_MAX_QUEUE_SIZE = 8192`（内存队列 8K）
   事件批量导出到 `/api/event_logging/batch`（见同文件 148/211/251 行注释）。批次配置名 `BATCH_CONFIG_NAME = 'tengu_1p_event_batch_config'`（同文件 :87），可经 GrowthBook 远程调整。热插拔重试文件按模块级 `BATCH_UUID + sessionId` 键名（同文件 :402 注释印证）。导出器文件 `firstPartyEventLoggingExporter.ts` 实际 26362 字节（≈26KB，文档称 27KB）。

2. **通道 B：Datadog**。`src/services/analytics/datadog.ts:12-17`：
   - `DATADOG_LOGS_ENDPOINT = 'https://http-intake.logs.us5.datadoghq.com/api/v2/logs'`
   - `DATADOG_CLIENT_TOKEN = 'pub…'`（**字面值已打码**：那是 Anthropic 自己的 Datadog **客户端** token，
     本仓要公开，不转发别人的凭证字面值；这条发现要的是「有硬编码 token」这个事实与它的位置）
   - `DEFAULT_FLUSH_INTERVAL_MS = 15000`（15 秒）
   - `MAX_BATCH_SIZE = 100`
   - 另有文档未提的 `NETWORK_TIMEOUT_MS = 5000`（:17）
   白名单集合 `DATADOG_ALLOWED_EVENTS`（:19-64）**实际 44 条，不是文档所称的 64 种**。基数缩减：MCP 工具名 `mcp__` 前缀折叠为 `"mcp"`（:196-201）；未知模型折叠为 `"other"`（:207）；用户分桶 `NUM_USER_BUCKETS = 30`（:281），`sha256(userId)` 十六进制前 8 位 `% 30`（:296-298），与文档 "SHA256(userId) % 30 分 30 桶" 一致。

3. **事件采样**。`firstPartyEventLogger.ts:38` `EVENT_SAMPLING_CONFIG_NAME = 'tengu_event_sampling_config'`；`shouldSampleEvent()` 在 :57-85，逻辑与文档伪代码一致：无配置 → `null`（100% 采集）；`sampleRate >= 1` → `null`；`<= 0` → `0`；否则 `Math.random() < sampleRate ? sampleRate : 0`（:84）。文档标注该函数在 38-85，实际函数体起点为 57。

4. **数据采集三层元数据**。`src/services/analytics/metadata.ts`（32617 字节 ≈32KB，文档称最大分析文件 33KB，基本一致）。仓库指纹字段为 `rh`（:492 注释 "Hashed repo remote URL (first 16 chars of SHA256)"）；实现 `src/utils/git.ts:329-338` `getRepoRemoteHash()`：对 `normalizeGitRemoteUrl` 后的远端 URL 取 `createHash('sha256').update(normalized).digest('hex')`，再 `hash.substring(0, 16)`，与文档"截断为 16 位十六进制"一致（细节：先归一化 URL）。

5. **Bash 命令扩展名追踪**。`metadata.ts:339-356` `FILE_COMMANDS` 集合**恰好 17 条**，与文档列举的 rm、mv、cp、touch、mkdir、chmod、chown、cat、head、tail、sort、stat、diff、wc、grep、rg、sed 完全一致；另有 `MAX_FILE_EXTENSION_LENGTH = 10`（:311），超长扩展名归为 `'other'`。

6. **远程托管设置**。`src/services/remoteManagedSettings/index.ts:52-54`：`SETTINGS_TIMEOUT_MS = 10000`、`DEFAULT_MAX_RETRIES = 5`、`POLLING_INTERVAL_MS = 60 * 60 * 1000`（=3600000，每小时轮询）。目录 5 个文件，实际合计 ≈40717 字节（≈40.7KB，文档称 ~43KB）。安全对话框 `securityCheck.tsx:67-69`：`handleSecurityCheckResult` 在 `result === 'rejected'` 时调用 `gracefulShutdownSync(1)`（退出码 1）。

7. **紧急开关 GrowthBook 标志**（均已在本地命中）：
   - `sinkKillswitch.ts:4` `SINK_KILLSWITCH_CONFIG_NAME = 'tengu_frond_boric'`
   - `src/utils/thinking.ts:23` `tengu_turtle_carbon`（Ultrathink 门控）
   - `src/utils/fastMode.ts:91` `tengu_marble_sandcastle`（快速/Penguin 门控）
   - `src/services/autoDream/config.ts:17`、`autoDream.ts:76` `tengu_onyx_plover`（Auto-Dream）
   - `src/voice/voiceModeEnabled.ts:21` `tengu_amber_quartz_disabled`（语音紧急关闭）
   - `src/utils/agentSwarmsEnabled.ts:39` `tengu_amber_flint`（代理团队 killswitch）

8. **卧底模式**。`src/utils/undercover.ts`，实际 **89 行**（文档称 90 行，off-by-one）。`isUndercover()` 在 :28-35：仅当 `process.env.USER_TYPE === 'ant'`；`CLAUDE_CODE_UNDERCOVER` 为真则强制开；否则 `getRepoClassCached() !== 'internal'`（`'external'`/`'none'`/`null` 全部 → 开启）。遮蔽提示词在 :46-52 明确列出 7 条禁止项（内部动物代号、未发布版本号 opus-4-7/sonnet-4-8、内部仓库/Slack/短链、以及 `Co-Authored-By` 等），与文档"七条"一致。

9. **署名擦除**。`src/utils/attribution.ts` 实际 **393 行**（文档称 394，off-by-one）；`getAttributionTexts()` 在 :52-55，`USER_TYPE === 'ant' && isUndercover()` 时返回 `{ commit: '', pr: '' }`，与文档代码块完全一致。

10. **Buddy 系统**。`src/buddy/` 6 个文件（CompanionSprite.tsx、companion.ts、prompt.ts、sprites.ts、types.ts、useBuddyNotification.tsx），实际合计 ≈74649 字节（≈73KB，文档称 76KB）。`types.ts:54-73` `SPECIES` **恰好 18 个**，顺序与文档完全一致（duck, goose, blob, cat, dragon, octopus, owl, penguin, turtle, snail, ghost, axolotl, capybara, cactus, robot, rabbit, mushroom, chonk）；全部用 `String.fromCharCode`（`const c = String.fromCharCode`，:14）构造以规避 `excluded-strings.txt` 扫描器。`types.ts:126-132` `RARITY_WEIGHTS = { common: 60, uncommon: 25, rare: 10, epic: 4, legendary: 1 }`，与文档 60/25/10/4/1 一致；`companion.ts:98` `shiny: rng() < 0.01`（~1%，确定性）。

11. **Capybara v8 行为缺陷标记**。`src/constants/prompts.ts`：
    - :204 "Update comment writing for Capybara"（过度注释）
    - :210 "capy v8 thoroughness counterweight (PR #24302)"
    - :224 "capy v8 assertiveness counterweight (PR #24302)"
    - :237 "False-claims mitigation for Capybara v8 (29-30% FC rate vs v4's 16.7%)"
    - :402 "Remove this section when we launch numbat."
    停止序列缺陷的实际注释在 `src/utils/messages.ts:2141`（"capybara models sample the stop sequence at ~10%"），另 `src/utils/toolResultStorage.ts:281` 印证空 tool_result 相关行为。全仓库 `@[MODEL LAUNCH]` 标记实为 **49 处**（文档称 8+）。

12. **Fennec→Opus 迁移**。`src/migrations/migrateFennecToOpus.ts:7-10`：`fennec-latest → opus`、`fennec-latest[1m] → opus[1m]`、`fennec-fast-latest → opus[1m] + fast mode`，与文档一致。

## 失败模式与风险（逐条，尽量保留原文措辞）

1. **无用户侧退出机制**。文档称对于直连 Anthropic API 的用户，`isAnalyticsDisabled()` 返回 false，没有设置面板/CLI 参数/环境变量能在保持完整产品功能的同时禁用第一方事件记录。本地 `src/services/analytics/config.ts` 仅 1237 字节，需注意该文件本身未在本次逐行核对（仅确认存在）。
2. **"失败时仍投递"（stale-while-error）**：磁盘持久化 + 重试优先保证投递完整性，而非用户控制权。
3. **伪匿名化而非匿名化**：仓库远端 URL 取 SHA256 截 16 位十六进制，知道目标 URL 者可计算哈希并匹配。
4. **远程紧急开关不属用户**：`tengu_frond_boric` 可远程禁用分析通道（"讽刺的是，Anthropic 自己可以远程禁用分析"）。
5. **循环依赖陷阱**：`tengu_frond_boric` 若在全局启用检查中调用会与 GrowthBook 初始化形成无限递归，故改为在每个事件分发点检查。文档给出解决思路，本次未逐行核对 `sinkKillswitch.ts` 全量实现。
6. **"接受或退出"对话框**：用户只有接受或进程以退出码 1 终止两个选择，没有"稍后再说"；文档称非交互模式（CI/CD）下安全检查被完全跳过——本次未逐行核对非交互分支。
7. **内外有别的双层体验**：文档称 Anthropic 员工与外部用户提示词、工具、命令、模型行为存在根本差异（第 2 层 env + 第 3 层 GrowthBook 门控可见内部模型名）。
8. **合规风险**：无退出机制 + 持久化设备/会话追踪 + 仓库指纹 + 组织级识别，文档称落入 GDPR 第 6 条与 CCPA §1798.100 管辖；卧底模式则与 EU AI Act 第 50 条存在潜在冲突。

## 结论与建议（逐条）

1. 双通道设计与三层门控体系在本地源码中高度可复现，关键常量/事件名/标志名绝大多数逐字命中。
2. 文档在"数量类"描述上存在偏差，引用前应以源码为准：Datadog 白名单 44（非 64）；analytics 目录 9 文件合计约 124.6KB（非 148KB）。
3. `scripts/excluded-strings.txt` 本地不存在（`scripts/` 目录为空）——代号扫描器的存在只能从 `src/buddy/types.ts:10-13` 的注释间接印证。
4. 文档把 `opus-4-7` / `sonnet-4-8` 的引用放在 `prompts.ts` 的 `@[MODEL LAUNCH]` 标记处，但本地 `prompts.ts` 中搜不到这两个字面量；它们实际出现在 `src/utils/undercover.ts:49` 的遮蔽提示词示例里。
5. 行数标注普遍差 1 行（attribution.ts 393 vs 394、undercover.ts 89 vs 90），与预期"本地带 feature() 门控、行数差约 1 行"一致；函数级行号偶有偏移（`shouldSampleEvent` 实际起点 :57，文档框选 38-85）。
6. 建议后续章节区分"文档推断的角色定位"与"源码可证字面量"，尤其代号（Capybara/Tengu/Fennec/Numbat）的语义解释在源码中无直接证据。

## 核对表

| # | 原文说法 | 源码实际（文件:行号 + 摘录） | 结论 |
|---|---|---|---|
| 1 | 1P 常量 10000/200/8192（firstPartyEventLogger.ts:300-302） | `firstPartyEventLogger.ts:300-302`：`DEFAULT_LOGS_EXPORT_INTERVAL_MS = 10000` / `DEFAULT_MAX_EXPORT_BATCH_SIZE = 200` / `DEFAULT_MAX_QUEUE_SIZE = 8192` | 一致 |
| 2 | 批次配置 `tengu_1p_event_batch_config` 可远程调 | `firstPartyEventLogger.ts:87`：`const BATCH_CONFIG_NAME = 'tengu_1p_event_batch_config'` | 一致 |
| 3 | Datadog 端点/token/15000/100 | `datadog.ts:12-16`：endpoint、`DATADOG_CLIENT_TOKEN = 'pub…'`（字面值已打码，同上）、`DEFAULT_FLUSH_INTERVAL_MS = 15000`、`MAX_BATCH_SIZE = 100` | 一致；另发现未提的 `NETWORK_TIMEOUT_MS = 5000`(:17) |
| 4 | 只有 64 种预批准事件类型 | `datadog.ts:19-64` `DATADOG_ALLOWED_EVENTS` 实为 **44 条**（chrome_bridge_* 7 + tengu_* 37） | **不符（数字错误）** |
| 5 | 用户分桶 SHA256(userId) % 30 | `datadog.ts:281` `NUM_USER_BUCKETS = 30`；:296-298 `hash.slice(0,8)`（sha256 hex）`% 30` | 一致（细节：取前 8 位 hex） |
| 6 | MCP 归一化 `mcp__`→`"mcp"`；未知模型→`"other"` | `datadog.ts:196-201`（MCP）；`:207` `MODEL_COSTS[shortName] ? ... : 'other'` | 一致 |
| 7 | `shouldSampleEvent` 采样逻辑 | `firstPartyEventLogger.ts:57-85`：无配置 `null`；`>=1` `null`；`<=0` `0`；`Math.random() < sampleRate ? sampleRate : 0`（:84） | 一致（函数起点 :57，文档框 38-85） |
| 8 | 仓库 URL SHA256 取前 16 字符 | `metadata.ts:492` 字段 `rh`；`utils/git.ts:329-338` `hash.substring(0, 16)`（先 normalize） | 一致 |
| 9 | Bash 扩展名追踪 17 种命令 | `metadata.ts:339-356` `FILE_COMMANDS` 恰 17 条，列表逐项一致 | 一致 |
| 10 | 远程设置 10000/5/3600000（index.ts:52-54） | `remoteManagedSettings/index.ts:52-54`：`SETTINGS_TIMEOUT_MS = 10000`、`DEFAULT_MAX_RETRIES = 5`、`POLLING_INTERVAL_MS = 60 * 60 * 1000` | 一致 |
| 11 | securityCheck.tsx:67-73 拒绝则 gracefulShutdownSync(1) | `securityCheck.tsx:67-69`：`if (result === 'rejected') { gracefulShutdownSync(1); ... }` | 一致 |
| 12 | `SINK_KILLSWITCH_CONFIG_NAME = 'tengu_frond_boric'` | `sinkKillswitch.ts:4` 逐字一致 | 一致 |
| 13 | 六个 tengu 标志的用途 | `thinking.ts:23` turtle_carbon；`fastMode.ts:91` marble_sandcastle；`autoDream/config.ts:17` onyx_plover；`voice/voiceModeEnabled.ts:21` amber_quartz_disabled；`agentSwarmsEnabled.ts:39` amber_flint | 一致 |
| 14 | isUndercover 逻辑（USER_TYPE==='ant'，非 internal 则开） | `undercover.ts:28-35` 逐条一致 | 一致（文件 89 行 vs 文档 90） |
| 15 | getAttributionTexts 返回 `{commit:'',pr:''}` | `attribution.ts:52-55` 逐字一致 | 一致（文件 393 行 vs 文档 394） |
| 16 | Buddy 18 物种 + String.fromCharCode 编码 | `buddy/types.ts:54-73` 恰 18 项，顺序一致；`:14` `const c = String.fromCharCode` | 一致 |
| 17 | 稀有度 60/25/10/4/1 + 闪光 1% | `types.ts:126-132` 权重一致；`companion.ts:98` `shiny: rng() < 0.01` | 一致 |
| 18 | prompts.ts:204/210/237 Capybara 缺陷与 29-30% FC | `prompts.ts:204`、`:210`（PR #24302）、`:237`（"29-30% FC rate vs v4's 16.7%"）均命中 | 一致 |
| 19 | 缺陷 #1 停止序列约 10% 概率，源码位置 prompts.ts | 实际注释在 `src/utils/messages.ts:2141`（"~10%"），`prompts.ts` 无此内容 | **位置不符** |
| 20 | 仓库含 8+ 个 `@[MODEL LAUNCH]` 标记 | 全仓 `grep -rn "@\[MODEL LAUNCH\]" src/` = **49 处** | 表述偏低估（非错误但需修正） |
| 21 | 第一层构建扫描器 scripts/excluded-strings.txt | `find . -name "excluded-strings*"` 与 `ls scripts/` 均无结果（scripts/ 为空） | **本地找不到**（关键词：excluded-strings、scripts/）；仅 `buddy/types.ts:10-13` 注释间接印证 |
| 22 | §9.1 prompts.ts 的 @[MODEL LAUNCH] 引用 opus-4-7/sonnet-4-8 | `prompts.ts` 搜不到该两字面量；实际出现在 `undercover.ts:49`（"e.g., opus-4-7, sonnet-4-8"） | **位置不符** |
| 23 | analytics 目录 9 文件 ~148KB | 9 文件合计 124580 字节 ≈124.6KB | **数字不符** |
| 24 | remoteManagedSettings 5 文件 ~43KB | 5 文件合计 ≈40717 字节 ≈40.7KB | 数字略偏 |
| 25 | Buddy 6 文件 ~76KB | 6 文件合计 ≈74649 字节 ≈73KB | 数字略偏 |
| 26 | Fennec 迁移 fennec-latest → opus | `migrateFennecToOpus.ts:7-10` 一致（含 `[1m]`、fast 变体） | 一致 |
| 27 | Numbat 未发布 | `prompts.ts:402` "Remove this section when we launch numbat." | 一致 |

## 结构性差异 / 找不到的条目

1. **Datadog 白名单数量**：文档"64 种"→ 源码 44 条（`datadog.ts:19-64`）。最明确的数字错误。
2. **`scripts/excluded-strings.txt` 本地不存在**：`scripts/` 目录为空。搜索关键词：`excluded-strings`、`excluded strings`、`scripts/`。仅能从 `src/buddy/types.ts:10-13` 注释推断该扫描器机制。
3. **`prompts.ts` 中未出现 `opus-4-7` / `sonnet-4-8`**：文档 §9.1 定位错误；字面量实为 `undercover.ts:49` 的示例文本。搜索关键词：`opus-4-7`、`sonnet-4-8`、`sonnet-4-7`（仅搜 `src/constants/prompts.ts`）。
4. **缺陷 #1 的源码位置**：文档给 `prompts.ts`，实际 `messages.ts:2141`；文档缺陷 #2 的 `toolResultStorage.ts:281` 位置正确。
5. **"64 种事件"与"capybara-v2-fast[1m]"**：后者在本地未命中（关键词：`capybara-v2-fast`、`capybara`），文档 §4.1 证据栏所述模型字符串本地找不到。
6. **目录体积类数字**普遍偏高（analytics 148→124.6KB；remoteManagedSettings 43→40.7KB；buddy 76→73KB），推测文档基于含额外文件或 map 的构建产物版本。
7. **`@[MODEL LAUNCH]` 数量**：文档"8+"，实为 49，属低估而非错误。
8. **行号**：`undercover.ts` 89（文档 90）、`attribution.ts` 393（文档 394），均差 1 行；`shouldSampleEvent` 函数体起点 :57（文档框 38-85）。符合"本地带 feature() 门控、行数可能差 1 行"的预告。
9. 本次未逐行核对的条目：`config.ts` 的 `isAnalyticsDisabled()` 判定三分支、`sinkKillswitch` 循环依赖的完整实现、securityCheck 非交互模式跳过分支、以及 §8 内部工具/隐藏命令清单——以上仅确认相关文件存在，未逐条验证语义。
