# H · pi / wave-agent / spica / vega 调研：可迁移到通用 agent 产品的机制与细节

> 调研范围：本机只读源码 4 个仓库 + 1 个空壳确认。对照组 daluo。
> 方法：`rg` / `find` / `sed -n`（只读，未修改任何仓库）。
> 结论组织：先给每个仓库定位与模块地图，再给按「对通用 agent 产品的价值」排序的机制清单，最后给细节样本。

---

## 0. 一页速览

| 仓库 | 一句话定位 | 代码规模（口径见各节） | 对通用 agent 的价值 |
|---|---|---|---|
| **pi** (`pi-monorepo` 0.0.3) | 自扩展的编码 agent harness：把 LLM 接入、agent 运行时、CLI、TUI、传输协议拆成 10 个 npm 包，核心主张是「扩展即一等公民」+「会话是有 id/parentId 的树」 | 10 包 / 1,083 TS 文件（不含 node_modules/dist）/ ~257k 行 | **高**：扩展/hook 生命周期面、会话树+分支摘要、compaction 切点算法、eval harness、传输抽象 |
| **wave-agent** (`wave-workspace` 1.0.4) | 网易 LCAP 的 agent 工具链全家桶（CLI + VSCode/JetBrains/Electron + Agent SDK），生产级宿主集成 + 企业特性（SSO/服务端配置下发/用量回调） | 7 包 / 934 文件 / ~251k 行（其中 agent-sdk 457 文件 139,656 行） | **高**：自动记忆子系统（完美 fork 提取）、system prompt 静态/动态分块缓存、workflow journal 续跑、文件快照回滚、权限 safe zone |
| **spica** (0.0.0) | 基于 sirius SDK 的 AI 网文写作多 Agent 流水线，目标只有一个：**500+ 章不崩** | `src/` 54 文件 / 5,427 行 + `schemas/` 13 文件（最小但最浓缩） | **最高**：跨章/跨会话长期一致性的完整工程解法（角色档案、伏笔状态机、文风指纹、确定性 host 校验、单轮 Arbiter） |
| **vega** (0.0.0) | 长文本 → 知识图谱的通用引擎（「读层」），内核领域中立 + 领域插件可插拔 | `src/vega` 3,448 行 Python + 611 行测试 | **高**：溯源防幻觉（Mention）、名归一、插件注册表（entry points）、contextual embedding、标注即 few-shot 即测试集 |
| **mastra** | **空目录，无源码**，跳过 | 0 文件 | 无 |

**最重要的判断**：spica / vega 是「非 coding agent」赛道里对通用 agent **最有增量**的两个。它们被迫解决的问题——**跨几十上百轮之后，事实不能漂、风格不能漂、承诺（伏笔）不能丢**——恰好是通用 agent 最弱、也最少被系统性解决的一环。daluo 的跨会话记忆 / session_search 是「检索式记忆」，spica/vega 走的是**「结构化事实层 + 确定性校验 + 溯源」**，两者互补而非重复。

---

## 1. mastra：确认是空壳（证据）

```
$ find /Users/zhangzhi/Documents/myproject/mastra -mindepth 1
/Users/zhangzhi/Documents/myproject/mastra/.codemaker
/Users/zhangzhi/Documents/myproject/mastra/.codemaker/codemap
$ find ... -type f | wc -l
0
$ git log
fatal: not a git repository (or any of the parent directories): .git
```

只有两层空目录（`.codemaker/codemap`，其中无任何文件），**不是 git 仓库**，没有 `package.json` / README / 任何源码。判断：这是一个被创建过但从未落内容的占位目录（大概率是 codemap 工具初始化时建的）。**跳过，无需进一步分析。**

---

## 2. 逐仓库：定位、模块地图、最有价值的机制

### 2.1 pi —— 自扩展的编码 agent harness

**定位与目标用户**：面向开发者的 CLI 编码 agent（二进制 `pi`），同时把中间层全部开源成可嵌入的 npm 包，供第三方构建自己的 agent UI / 流水线。发行方式明确：`@earendil-works/pi-coding-agent` 提供 bin + SDK，其余是内部依赖包。

**模块地图**（`package.json:5-16` workspaces + 各包 README）：

```
packages/
├── telemetry/      384 行   vendor-neutral 遥测契约（Span/Attribute 类型 + noop 实现）
├── ai/          57,938 行   统一多 provider LLM API（OpenAI/Anthropic/Google/...）、模型目录生成、图像模型
├── agent/       20,110 行   agent 运行时：agent-loop、harness（session/compaction/tools/skills）
│   ├── agent-loop.ts (792)          工具调用主循环（顺序/并行批、terminate 语义）
│   └── harness/
│       ├── agent-harness.ts (525)   durable harness：lane、operation log、crash 恢复（设计文档 harness-v2.md）
│       ├── compaction/ (1260)       compaction + branch summarization
│       └── session/                 session 抽象 + jsonl 后端 + search + conformance 测试
├── coding-agent/ 122,443 行 CLI + SDK 主体（core/ 40+ 文件：session-manager、extensions、skills、
│                            trust-manager、output-guard、resource-loader、model-registry…）
├── tui/         31,813 行   差分渲染 TUI 库（含 darwin/win32 原生模块）
├── protocol/     1,926 行   CBOR 分帧协议（远程会话）
├── client/       2,447 行   传输无关的远程会话客户端
├── server/       3,732 行   实验性 server
├── session-backends/sqlite-node/   SQLite session 后端
└── evals/        1,774 行   基于 vitest-evals 的 agent eval harness
```

**最有价值的 5 个机制**

1. **扩展是一等公民，且有完整生命周期面。** `packages/coding-agent/docs/extensions.md:1-30`：扩展可注册自定义工具、拦截/阻断 tool call、注入上下文、替换 compaction、注册命令、自定义 TUI 组件、跨重启持久化状态（`pi.appendEntry()`）。实现面在 `packages/coding-agent/src/core/extensions/runner.ts:268`（`ExtensionRunner`，1236 行）+ `types.ts`（1720 行事件类型）。`/reload` 支持热重载（`extensions.md:5`）。
2. **会话是「追加式 + 树」，分支不用新文件。** `packages/coding-agent/src/core/session-manager.ts:855` class、`:1360` `branch()`、`:1381` `branchWithSummary()`、`:1210` `getChildren()`；格式见 `docs/session-format.md:1-20`（v1 线性 → v2 加 `id/parentId` 树 → v3 统一 custom role，加载时自动迁移）。
3. **compaction 的切点算法与增量摘要。** `packages/agent/src/harness/compaction/compaction.ts:247` `shouldCompact`、`:374` `findCutPoint`（按 `keepRecentTokens` 从最新往回累积，正常在 turn 边界切；单 turn 超预算时**允许切在 turn 中间**即 split turn，见 `docs/compaction.md:96+`）、`:424` `SUMMARIZATION_SYSTEM_PROMPT`、`:707` `compact`。关键细节：重复 compaction 时**上次的 kept 边界也会被重新纳入摘要**，`tokensBefore` 在写入前按重建后的上下文重算（`docs/compaction.md:88`）。
4. **文件写入串行化 + 输出通道接管。** `packages/agent/src/harness/tools/file-mutation-queue.ts:29` `withFileMutationQueue`：以「环境 + canonical path」为 key 把并发写同一文件排队（防并行 tool call 互相覆盖）；`packages/coding-agent/src/core/output-guard.ts:45` `takeOverStdout`：把 `process.stdout` 重定向到 stderr，把真正的 stdout 留给机器可读输出。
5. **eval 是一等包，跑真实会话并断言 transcript/usage。** `packages/evals/scripts/run-evals.mjs`、`packages/evals/src/pi-harness.ts`（把 `AgentSession` 的 messages 转成 `TranscriptEvent[]` 供断言）、`packages/evals/src/smoke.eval.ts:7`（`describeEval` + `expect(result.usage.provider)`）。

**其他值得一提**：`packages/agent/docs/harness-v2.md:1-15` 是一份罕见的「设计决策记录」——直接写明选定了「直式 async + 受控效果边界」并**说明了为什么否决了竞品方案**（同步状态机），还给了兼容性策略「唯一向后兼容要求是 v3 JSONL 能打开」。`packages/coding-agent/src/core/skills.ts:168/:335/:387` 是带 gitignore 语义 + 规范长度校验的 skill 发现（`skills.ts:11-12`）。**注意：pi 明确不做权限系统**（`README.md` 的 "Permissions & Containerization" 节：默认以启动用户权限运行，需要边界就上容器/micro-VM）。

---

### 2.2 wave-agent —— 生产级宿主集成的 agent 工具链

**定位与目标用户**：网易 LCAP 团队自用/开源的编码 agent，形态比 pi 更「企业全家桶」：CLI（`packages/code`，React+Ink TUI，201 文件 46,952 行）、Agent SDK（`packages/agent-sdk`，457 文件 139,656 行）、VSCode 扩展（`packages/vsce`）、JetBrains 插件（`packages/jetbrains`，Gradle/Java）、Electron 桌面（`packages/desktop`）、共享 webview（`packages/webview`）。文档站规模罕见：`docs/specs/` 下按 core / multi-agent / ecosystem / automation / enterprise / ui 六类，**每个 spec 都写成带验收场景的规格说明书**（含「2026-01-27 会议」这样的澄清记录）。

**模块地图**（`packages/agent-sdk/src`）：

```
agent.ts (1271)          门面：create/sendMessage/destroy、restoreSession、compact、truncateHistory、权限模式
core/                    session.ts、plugin.ts
managers/ (22 个)        aiManager、messageManager、toolManager、permissionManager(1140)、
                         subagentManager(915)、forkedAgentManager、workflowManager、reversionManager、
                         backgroundTaskManager、cronManager、planManager、skillManager、mcpManager、
                         lspManager、hookManager、MemoryRuleManager、liveConfigManager…
services/ (19 个)        autoMemoryService(280)、memory、reversionService、session(917)、jsonlHandler、
                         GitService、MarketplaceService、pluginLoader、taskManager、fileWatcher…
workflow/ (9 个)         scriptRuntime、workflowApis(410)、journal、budgetTracker、concurrencyLimiter、
                         progressReporter、structuredOutput、runState、types
tools/ (23 个)           bash/read/write/edit/glob/grep/lsp/webfetch/agent/skill/workflow/cron/task…
prompts/                 index.ts（system prompt 分块）、autoMemory、autoMemoryExtraction、planModeReminders
```

**最有价值的 5 个机制**

1. **自动记忆子系统：后台「完美 fork」提取。** `docs/specs/core/memory-management.md:78-100` 把设计意图讲得极清楚：提取子代理**必须与主会话的同 system prompt / 同工具集 / 同模型 / 同消息前缀**，这样提取请求能命中主会话的 prompt 缓存（模型本身是 cache key 的一部分）。代码：`services/autoMemoryService.ts:62` `onTurnEnd`（节流 frequency + 手动写入互斥 + 并发保护 + 触发时机推进 lastMemoryMessageId）、`:179` `runExtraction`（`maxTurns: 5` 防验证兔子洞）。
2. **记忆的两层结构与写入安全区。** `MEMORY.md` 是**索引不是记忆**：每条一行 <150 字符 `- [Title](file.md) — hook`，前 200 行注入 system prompt，正文写独立主题文件（`prompts/autoMemoryExtraction.ts:99` 的 howToSave 段；读取在 `services/memory.ts:80`）。提取 fork 的工具闸门：Read/Grep/Glob 放行，Write/Edit 仅限记忆目录内，Bash 仅限只读命令（`autoMemoryService.ts:227` `isAllowedForkTool`、`:259` `isReadOnlyBashCommand`），越界调用**不崩**而是回灌一段拒绝说明让模型继续（`:29` `DENIED_TOOL_MESSAGE`）。
3. **system prompt 静态/动态分块以保 prompt cache。** `prompts/index.ts:188` `SystemPromptBlock { text, cacheable }`、`:419` 静态块（base prompt + 各 policy 段）`cacheable: true`、`:502` 动态块（语言/环境/权限模式/MEMORY.md）`cacheable: false`；`services/aiService.ts:294-310` 在支持缓存的模型上把 cacheable 块映射成带 `cache_control: {type:"ephemeral"}` 的 content part，非 Claude 模型则直接 join 成字符串。配套：plan mode 指令**不写进 system prompt** 而是包成 `<system-reminder>` 的 user 消息（`prompts/planModeReminders.ts:13`），避免每次模式切换失效整个缓存（`docs/specs/core/prompt-cache-control.md:71-80`）。
4. **workflow = 确定性多子 agent 编排 + journal 续跑。** 宿主脚本只注入 5 个 API（`agent/parallel/pipeline/phase/log`，`workflow/workflowApis.ts:83`）；`workflow/journal.ts:18/:29` 把每个 agent 的 prompt+opts+result 追加进 JSONL，resume 时 `getCachedResult(agentIndex)` 直接返回缓存 → 已完成的 agent 不重跑（`docs/specs/multi-agent/workflow.md:44-52` 用「10 个 agent 停了 5 个 → 0-4 立即返回缓存」当验收场景）。配套还有预算闸 `budgetTracker.ts:15`（超限抛 `Workflow token budget exceeded`）与限流器 `concurrencyLimiter.ts`。
5. **逐文件版本链回滚。** `services/reversionService.ts:49` `saveSnapshot`：文件名 = `sha256(absPath)[:16]@v<序号>`，按目录扫最大版本号自增，`create` 操作不写内容文件（**文件不存在本身即语义：「回滚时应删除」**），另有 `cleanupOldSessions(days)` 跳过当前会话。类型见 `types/reversion.ts:1-30`（`FileSnapshot`/`Checkpoint`）。

**其他值得一提**：`managers/permissionManager.ts:453` `checkPermission`（deny 规则优先于一切 → worktree 安全检查**不受权限模式影响** → 后续规则匹配）、`:374` `isPathInSafeZone` / `:381` `isInsideSafeZone`（workdir + additional + instance + system 四级目录）、`:921` `isAutoAllowedPart`（只读 bash 判定）、`:1095` `addPermissionRule`。`services/session.ts:890-893` 的注释点破了一个真实取舍：**压缩是追加式的，但 rewind 需要压缩点之前的完整历史**，所以单文件保留全部消息。`managers/skillManager.ts:208/:227` 的 skill 发现 + `:548` 插件注册 skill。

---

### 2.3 spica —— 长篇连续性工程（最有增量）

**定位与目标用户**：中文网文作者的辅助写作流水线，作者而非程序员是终端用户。README 第一句就是问题陈述：「AI 写长篇越写越崩——角色失忆 / 伏笔断线 / 文风突变 / 节奏拖沓」。基于 `@littletree/sirius-agent-core-sdk`，**自己不写 agent 运行时，只写网文领域逻辑**。

**模块地图**（严格分层，`CLAUDE.md:4.1-4.5` 是硬约束：单文件软上限 300 行、目录间只通过 `index.ts` 交互、依赖方向 `engine → workflow/truth/arbiter → infra` 不可反向）：

```
schemas/ (13)          truth file 的唯一契约源（zod）：story_bible / book_rules / world_state /
                       character_matrix / resource_ledger / hook_ledger / arc_plan / arc_summary /
                       style_fingerprint / arc-plan / chapter-outline / chapter-settlement / agent-output
src/engine/ (14)       编排层：multi-chapter(450)、revise-arc、workflow-scripts(274)、outline-flow、
                       arc-flow、arc-summary、chapter-truth、chapter-io、journal、prompt-budget、
                       vega-client、runner、engine-harness
src/workflow/ (14)     领域纯逻辑：foreshadow-machine、character-graph、style-fingerprint、
                       recall-merge、retrieval、vector-retrieval、outline-validation、settlement-validation、
                       truth-validation、text-validation、sensitive-words、arc-plan、writing-engine
src/arbiter/ (8)       单轮 LLM 裁定：consistency、outline-audit、extract-foreshadow、extract-settlement、
                       audit-schema、persist、llm
src/truth/ (4)         truth store 领域服务：truth-store（schema 静态绑定）、truth-files、snapshot
src/infra/ (5)         基础设施：tools（角色工具白名单）、vector-store、embedding、harness/
                       （run-wrapper、tool-guard、tool-tracer、result-validator、retry）
src/agents/ (2)        AgentRegistry + ConfigLoader wiring（热插拔）
```

**最有价值的 5 个机制**

1. **伏笔账本状态机（纯函数，返回 `{ state, ops }`）。** `src/workflow/foreshadow-machine.ts:40` `advanceForeshadow`：三种动作 `plant` / `resolve` / `checkBroken`；`:31` 断线阈值默认 50 章；`:86` `checkBroken` 对超阈值未回收的 pending 伏笔标 `broken` 并**产出 `warn_broken` op**，副作用交由编排层决定（`:27-28` 注释明确这是对齐后端 `step_machine` 的 `apply_*` 模式）。幂等性体现在 `:58`（同 id 不覆盖）与 `:82`（不存在的 id 无副作用）。
2. **host 侧确定性校验 + registrar 兜底闭环。** `src/engine/chapter-truth.ts:30` `checkAndBackfillTruth`：先校验 writer 是否更新了 `character_matrix` / 登记了 `hook_ledger`；**没更新就派 registrar 单轮 LLM 提取兜底**（`:41-56`，伏笔 id 由 host 重编成 `f{chapter}-{i}` 避免跨章撞车），再补角色出场 / 退场 / 持有物 / 关系变更（`:58-84`），最后**重跑校验形成闭环**（`:85`）。返回的 notes 字符串（`:93-101`）会作为附注喂给 Arbiter。设计哲学写在文件头：「对齐 .husky/pre-push harness 哲学，**不靠 writer 自觉**」。
3. **文风指纹：把主观的「文风突变」变成可计算的漂移度。** `src/workflow/style-fingerprint.ts:32` `extractStyleFeatures` 零 LLM 提取 6 个稳定特征（平均句长、短句占比、对话密度、平均段长、9 种标点每千字频次、叙事视角）；`:93` `featureVector` 按经验上界归一化到 13 维（注释解释了为什么必须归一化：各维量纲差异大，不归一化大值维度会淹没小值维度）；`:121` `computeStyleDrift` = 1 − 余弦相似度；`:129` `driftNote` 超 0.25 返回 `[critical][style] 文风漂移度0.31超阈值…` 注入 Arbiter notes。schema `schemas/style-fingerprint.ts:18`，**明确不存高频词**（注释：跨章词表不稳，漂移不可靠）。
4. **阶段间契约 = 单一 zod schema 源 + harness 双层校验。** `schemas/agent-output.ts:30` `OUTPUT_SCHEMA_BY_ROLE` 给每个角色定返回契约（Writer 的 refine 里甚至写明「正文不应含代码块标记」，`:14`）；`src/infra/harness/result-validator.ts:35` `validateResult` 做「直接 parse → extractText + JSON.parse → 当字符串 parse」三层降级尝试，失败返回 `{ok:false, error, rawPreview}` **不静默吞**；`src/infra/harness/run-wrapper.ts:56` `harnessRunWorkflow` 把「入参 guard → 注入 onToolCall/onToolResult → 执行 → 出参 schema 校验 → 返回 `RunEnvelope{status: ok|degraded, spans}`」封成一条流水线；`src/infra/harness/retry.ts:18` 默认策略 `maxAttempts: 2, onExhausted: "degrade"`，`:28` 明确**校验错误不重试**（「失败原因在调用方，重试无意义」）。
5. **单轮 Arbiter + 审计落盘（横切关注点隔离）。** `src/arbiter/consistency.ts:40` `judgeConsistency`：事实进（Editor 审计 + 章节正文，各截断 2000 字）、结构化决策出（`pass|rewrite|skip` + issues + rewriteHint）；`:68-70` 解析失败时**标 `severity: "error"` 而不是混同于真 pass**（注释：「可审计，真 pass 与解析失败不混淆」）；`:73-82` 每次决策落盘。`src/arbiter/persist.ts:35` 写 **独立的 `arbiter.db`**（不混故事数据 `truth.db`），失败只 log 不抛（「审计是辅助，不能让落盘失败阻断流水线」）。

**另外两个特别值得单独看**（放在机制清单里）：

- **卷弧双层滚动规划 + 全局重梳理。** `src/engine/workflow-scripts.ts:93` `makeArcPlanScript`：前 2 卷共 8 弧，第 1 弧 `detailed` 其余 `skeleton`，**章范围由公式算不由 LLM 定**（`:99`）；`:108` `makeArcExpandScript` 弧末把 skeleton 展开；`:120` `makeGlobalRefreshScript` 每 N 章（默认 50，`multi-chapter.ts:118`）重新规划**未来** skeleton 弧——这是「长篇整体漂移」的对策。
- **多路召回合并 rerank。** `src/workflow/recall-merge.ts:41` `mergeRecall`：四路来源（structured / summary / vector / timeline）→ 按章分组 → 同章多源合并（source 用 `;` 拼、text 去重拼接、score 取 max）→ 按 score 降序（同分按章号升序，**远章稳定优先**）→ 限流 5 章（`:31`）；`:83` `formatRecallContext` 单片段截断 800 字。`:8` 注释说明动机：「降 token 提相关性」。

**评测/回归怎么做的**：没有 deepeval/LLM-judge 式评测，而是**把「越写越崩」拆成可测的不变量**：(a) 37 个测试文件（`test/`）用中文 `describe/it` 表达业务规约（`CLAUDE.md:32` 「中文测试名即业务规约，替代 Gherkin」）；(b) 纯函数先 TDD（`CLAUDE.md:4.5` 决策与执行分离）；(c) 运行时把质量变成**可累计的数值/notes**：文风漂移度、伏笔断线数、truth 校验 issues、文本校验 issues——`src/engine/multi-chapter.ts:352-356` 每章算 `styleFeatures` 与 `driftNote`，`:320` 取 `truthNotesStr`，`:363` 起进入 rewrite 闭环。真实验证记录在 `docs/roadmap.md`（vega 侧）与 `.spica/` 下的 journal/prompts/harness 痕迹。

**一个有意思的工程文化细节**：`docs/execution-layer-decision.md` 是一份**自我纠错文档**——开头写「Phase 2 时我做了一个架构决策：弃用 runWorkflow，理由是 X」，然后「核实结论：**之前的理由错了**」，逐行引用 sirius 源码证明理由不成立，最后给出纠正。

---

### 2.4 vega —— 长文本 → 知识图谱（读层通用引擎）

**定位与目标用户**：通用知识引擎，作者是潜在消费端（如 spica 写同人）。起因写得很直接（`docs/roadmap.md`）：spica 写同人时没读原作，把「黄豆豆（人族）」错写成「灵豆化形」——**LLM 幻觉**。vega 的解法是「结构化画像 + 每字段挂原文出处」。

**模块地图**（`src/vega`，3,448 行 Python，mypy strict）：

```
schemas/          entity.py(Mention/AttributeValue/Entity/Relation)、profile.py(EntityProfile)、
                  document.py(Document/Segment)  ← 内核契约，禁止出现任何领域词
core/             segment(切段)、chunk(子切块)、embed(contextual embedding + Ollama)、ingest(断点续跑)、
                  extract(实体关系抽取)、normalize(名归一纯逻辑)、profile(画像合成)、verify(标注验证)、
                  retry、cost(成本追踪)、config、llm、lightrag_engine(可选底座)、summarize(RAPTOR 占位)
store/            vector_store(sqlite-vec 文档隔离)、kg(KnowledgeStore)
plugins/          base.py(DomainPlugin 抽象)、registry.py(entry points + 配置 + 热重载)、
                  annotation.py(标注驱动 prompt)、novel/(首个领域插件：分章 + 修仙画像)
api.py(416)       FastAPI：/plugins /entities /profile /retrieve + 上传/进度/写作 SSE
cli.py(325)       ingest / extract / profile / query / serve / plugins / verify
web-ui/           React+Vite 工作台
```

**最有价值的 5 个机制**

1. **溯源防幻觉：`Mention` 作为一等公民。** `schemas/entity.py:15` `Mention(doc_id, segment_id, char_start, char_end, text)` 且 `frozen=True`；`:28` `AttributeValue` 每个值自带 `mentions[] + confidence`；`schemas/profile.py:23` `EntityProfile` 的 attributes/relations/events/provenance **全部挂 Mention**。纪律写在 `README.md` 核心纪律第 2 条：「画像每个属性字段挂原文出处，**无溯源的字段不上画像**」。实测记录（`docs/roadmap.md`）：不朽仙子画像 race=人族（1830 条溯源）、575 条关系、2098 mentions。
2. **名归一：权重驱动的正名选择 + 拒绝 LLM 噪声别名。** `core/normalize.py:74` `merge_aliases`（别名相交则合并，纯逻辑零 LLM 零 IO）+ `:100` `_merge_two`（同 key 属性追加 mentions、保留首个非空 value）。`core/profile.py:114` `build_profile_from_kg` 的注释写出了踩坑结论：「**只按 name 精确匹配用户别名集，不认 LLM 抽的 aliases，防噪声错并**」——因为「不朽仙人」被 LLM 标成「不朽仙子」的别名，实际是另一个人。正名取 mentions 最多者（`:137-140`，注释：「防低频噪声盖正名」）。
3. **领域插件注册表：内置 < entry points < 配置，且可热重载。** `plugins/base.py:24` `DomainPlugin` 抽象出 8 个领域点（实体/关系词表、属性 schema、抽取 prompt、别名归一、分段策略、画像字段/prompt/schema、focus 关键词、标注示例）；`plugins/registry.py:36` `discover_plugins` 合并三个来源（后者覆盖前者），`:70` `watch_plugins` 监听目录变更 → `reload_plugins()` → 下个请求拿新插件。`pyproject.toml` 里 `[project.entry-points."vega.plugins"]` 让第三方 `pip install vega-legal-plugin` 即自动发现。**内核领域中立**是硬纪律：`schemas/entity.py:3` 注释「本文件不得出现任何领域词（角色/伏笔/修为/功法/章节…）」。
4. **标注即 few-shot、标注即测试集。** `plugins/annotation.py:12` `Annotation(chunk, facts, note)`；`:21` `build_prompt_from_annotations` 从 schema + 标注自动拼 system prompt——「**用户不写 prompt 字符串，只标注 5-10 个 chunk 的正确属性**」。同一批标注被 `core/verify.py:20` `verify_annotations` 当 test case 跑：逐字段对比、`:91` `_fuzzy_match` 双向包含匹配、产出 `{total, passed, failed, pass_rate, details}`。注释点题：「这是 prompt 质量的客观度量，不靠人看画像『觉得准不准』」。
5. **contextual embedding + 文档级隔离 + 断点续跑。** `core/embed.py:18` `annotate_context_prefix`（LLM 生成 20-40 字上下文前缀，失败降级空串）、`:36` `embed_segments` 用 `prefix + "\n" + text` 做 embedding（借鉴 Anthropic Contextual Retrieval）；`store/vector_store.py:23` 每文档一个 `vectors.sqlite`（sqlite-vec 虚拟表 + 旁边 texts 表存 `segment_id→text` 供回查）；`core/ingest.py:57` 读 `manifest.json` 的 `done` 段号实现 `--resume`，`:94-96` 每 50 段落盘一次进度，`:85` embedding 失败时**优雅中断并提示可 resume** 而不是抛崩。另 `core/cost.py:38` `CostTracker` 按 role 记 token/费用并出报告（`PRICE_INPUT/OUTPUT` 常量 + Ollama 免费分支）。

**跨语言契约**：`docs/contract.md` 定义了 vega(Python) → spica(TS) 的产物契约——`<workdir>/<doc_id>/{store.sqlite, profiles/<entity_id>.json, manifest.json}`；**批处理走文件契约，写作期实时查询走 HTTP**（`/plugins /entities /profile /retrieve`），"spica 永不 import vega，靠 HTTP + JSON schema 契约"。契约演进规则也写明：「字段新增只加不删，消费端 optional 消费；manifest 记 schema 版本」。

---

## 3. 可迁移机制清单（按对通用 agent 产品的价值排序）

> 每条 = 机制名 / 解决什么问题 / 文件:行 / 为什么值得迁移。

### A. 长期任务的记忆与一致性（最高价值区）

**1. 「索引 + 主题文件」两层长期记忆，并严格约束注入预算**
- 解决：把全部记忆塞进上下文会爆；只存摘要又会丢细节。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/prompts/autoMemoryExtraction.ts:99`（`MEMORY.md` 只放一行 <150 字符的指针，正文写独立主题文件；前 200 行注入）、`.../services/memory.ts:80`（读前 200 行，带缓存）、`.../prompts/autoMemory.ts:1`。
- 为什么值得迁移：daluo 的跨会话记忆若只有单一记忆文件，会随时间线性膨胀并被截断。这个「索引 + 分文件 + 硬预算」结构让记忆可无限增长而注入成本恒定，且**语义组织（按主题不按时间）**比时间线更适合 agent 检索。

**2. 记忆提取走「完美 fork」以复用 prompt 缓存**
- 解决：后台记忆提取/summarize 用独立小 prompt，每次都重新处理全量历史，贵且慢。
- 路径：`.../services/autoMemoryService.ts:179`（`runExtraction` 用与主循环一致的 system prompt / 工具集 / 模型 / 消息前缀，把提取指令追加在末尾）、`:62` `onTurnEnd`（节流 + 手动写入互斥 + 并发保护 + 触发时即推进窗口游标）；设计意图见 `docs/specs/core/memory-management.md:78-100`。
- 为什么值得迁移：这是「**用结构换成本**」的巧妙做法——为了缓存命中，宁可继承完整工具集（哪怕大部分用不上）。daluo 的 compaction/记忆提取若也走主前缀 fork，长会话成本可显著下降。附带经验：`maxTurns: 5` 防「验证兔子洞」（`:215`）。

**3. 记忆/内部写入的「安全区」+ 越界拒绝回灌（而非报错中断）**
- 解决：后台子 agent 需要写权限，但绝不能写外部文件。
- 路径：`.../services/autoMemoryService.ts:227`（`isAllowedForkTool`：读工具放行、写仅限记忆目录、Bash 仅只读）、`:259`（`isReadOnlyBashCommand` 复检写重定向 / 命令替换 / `sed -i` / 危险 find）、`:29`（拒绝消息文本）。
- 为什么值得迁移：**「拒绝但不崩，把拒绝理由回灌让模型继续」**是子 agent 设计里最实用的模式之一，配合目录级 safe zone，比全局权限开关精细得多。

**4. 跨章/跨会话的「角色状态」由 host 主动喂给 agent，而不是让 agent 自己读**
- 解决：agent 会忘记谁已退场，写出「死人复活」。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/workflow/character-graph.ts:98`（`graphToAgentBrief` 产出**退场名单 + 在场 + 关系摘要**）、`:36`（从 `character_matrix` 按状态分桶构图的纯逻辑）；落盘给人看的 mermaid 在 `src/engine/chapter-truth.ts:105`；文件头注释直说：「**不只是给人看，更是给 agent 看**……对齐 harness 哲学：host 主动把角色状态喂给 agent，不靠 writer 自读」。
- 为什么值得迁移：通用 agent 的「世界状态」同样需要主动注入而非按需检索。这个模式的要点是**同一份结构化数据同时服务人（可视化）和 agent（摘要 prompt）**。

**5. 未兑现承诺的账本与断线检测（给「长期任务」一个可检查的借贷表）**
- 解决：长任务里的 TODO/承诺/未闭环事项随时间被遗忘。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/workflow/foreshadow-machine.ts:40`（状态机）、`:31`（阈值 50）、`:86`（`checkBroken` 产出 `warn_broken` op）、`/Users/zhangzhi/Documents/myproject/spica/schemas/hook-ledger.ts:13`（`pending|resolved|broken` + 埋设/回收章号）。
- 为什么值得迁移：把「伏笔」抽象掉就是「**任何被承诺但未完成的事**」——agent 自己在对话里许下的承诺、留下的 TODO、未验证的假设。一个带阈值告警的 ledger 可以直接变成通用 agent 的「承诺不遗忘」组件。

**6. 把主观质量变成可计算的漂移指标（文风指纹）**
- 解决：「输出风格前后不一致」只能靠人感觉，无法回归、无法告警。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/workflow/style-fingerprint.ts:32`（零 LLM 特征提取）、`:93`（归一化到 13 维并解释为什么必须归一化）、`:121`（1 − 余弦相似度）、`:129`（超 0.25 产 critical note）。
- 为什么值得迁移：这是**「把 LLM-judge 的主观判断替换为确定性指标」**的范式样本。通用 agent 可以把「回复长度分布 / 工具使用分布 / 格式遵循率」等做成同类指纹，用于跨会话一致性告警与回归测试。

**7. 事实/偏好写入的「溯源即准入」**
- 解决：长期记忆里混入幻觉或过期信息，且无法判断可信度。
- 路径：`/Users/zhangzhi/Documents/myproject/vega/src/vega/schemas/entity.py:15`（`Mention` 冻结模型）、`:28`（`AttributeValue` = value + mentions + confidence）、`/Users/zhangzhi/Documents/myproject/vega/src/vega/schemas/profile.py:23`、`/Users/zhangzhi/Documents/myproject/vega/README.md`（「无溯源的字段不上画像」）。
- 为什么值得迁移：直接对应 daluo 的跨会话记忆——**每条记忆挂来源（会话 id + 消息 id + 时间）**，无源不写入，冲突时按来源新旧/置信度裁决。这比「记忆就是一个 markdown 文件」强一个量级。

**8. 记忆的「该记什么 / 不该记什么」负面清单 + 反直觉追问**
- 解决：agent 会把可从代码/历史中推导出的信息当记忆存，污染记忆库。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/prompts/autoMemoryExtraction.ts:72`（不存：代码模式/架构/文件路径、git 历史、调试配方、CLAUDE.md 已有内容、临时任务细节；并明确「**即使用户明确要求保存也要拒绝，改为反问『其中哪一点是反直觉的』**」）、`:4`（四类记忆：user / feedback / project / reference）、`:84`（frontmatter + 「rule → **Why:** → **How to apply:**」体例）。
- 为什么值得迁移：「feedback 既要记纠正也要记**确认**」这一条尤其关键——只记纠正会导致 agent 越来越保守。这是很少见的、针对记忆系统的**行为学设计**。

### B. 结构化知识抽取与图谱（vega 主场）

**9. 内核领域中立 + 领域插件注册表（entry points + 配置文件 + 热重载）**
- 解决：一个抽取引擎要同时服务小说/法律/技术文档，改领域就得改内核。
- 路径：`/Users/zhangzhi/Documents/myproject/vega/src/vega/plugins/base.py:24`（8 个领域切点）、`/Users/zhangzhi/Documents/myproject/vega/src/vega/plugins/registry.py:36`（三源合并优先级）、`:70`（变更监听 → reload）。
- 为什么值得迁移：daluo 的 skills 是「给 agent 的说明书」，这里是「给内核的接口实现」，粒度更粗但**可编程**（注册的是类而不是文本）。另外「内核文件禁止出现领域词」这条纪律可以直接搬到 daluo 的 core 包治理上。

**10. 标注驱动：用户标 5-10 个样例，同时当 few-shot 与测试集**
- 解决：领域 prompt 难写、难评、改一次不知道变好还是变坏。
- 路径：`/Users/zhangzhi/Documents/myproject/vega/src/vega/plugins/annotation.py:12`、`:21`；`/Users/zhangzhi/Documents/myproject/vega/src/vega/core/verify.py:20`（跑抽取 → 逐字段对比 → pass/fail 报告）、`:91`（模糊匹配策略）。
- 为什么值得迁移：**「标注一次，两处受益」**是低成本建立评测集的最佳路径。对 daluo 而言，用户标注可以是「这段输入的正确工具序列 / 正确最终答案」，直接生成 eval 用例。

**11. contextual embedding（先让 LLM 给片段写上下文前缀再 embed）**
- 解决：切碎后的片段脱离上下文后向量检索失准。
- 路径：`/Users/zhangzhi/Documents/myproject/vega/src/vega/core/embed.py:18`、`:36`；落库在 `/Users/zhangzhi/Documents/myproject/vega/src/vega/core/ingest.py:78-81`。
- 为什么值得迁移：daluo 的 `session_search` 若从关键词升级到向量检索，这个「先补上下文再 embed」的技巧能显著降低「召回正确但语义错位」的失败。

**12. 长输入的断点续跑（manifest + 细粒度进度 + 失败优雅中断）**
- 解决：百万字 / 上千文件的批处理中途失败要从头再来。
- 路径：`/Users/zhangzhi/Documents/myproject/vega/src/vega/core/ingest.py:57`（读 `done`）、`:94-96`（每 50 段落盘）、`:85`（失败中断 + 提示可 resume）；对照 spica `/Users/zhangzhi/Documents/myproject/spica/src/engine/journal.ts:20`（append JSONL checkpoint）、`:28`（逐行解析，**损坏行跳过 + 告警不崩**，注释：「写入中断，已恢复」）。
- 为什么值得迁移：两者解法一致——**追加式 JSONL + 容忍尾部损坏行**是 agent 长任务 checkpoint 的最稳形态（id 幂等 + 跳过损坏 + 单调游标）。

### C. 多 Agent 流水线编排的具体形态

**13. 阶段间契约：单一 schema 源 + 每个角色一个输出契约 + 三层降级解析**
- 解决：多阶段流水线中「上一阶段输出格式不对」导致下游全崩。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/schemas/agent-output.ts:30`（`OUTPUT_SCHEMA_BY_ROLE`，含 Writer 的 `refine(s => !s.includes("```"))`）、`/Users/zhangzhi/Documents/myproject/spica/src/infra/harness/result-validator.ts:35`（三层尝试 + 失败带 `rawPreview`）、`/Users/zhangzhi/Documents/myproject/spica/src/infra/harness/run-wrapper.ts:56`（`RunEnvelope{status: ok|degraded}`）。
- 为什么值得迁移：**「degraded 而不是 throw」**是流水线能跑完 500 章的关键。daluo 的 subagent/workflow 若引入 `status: ok|degraded + rawPreview` 的信封，可观测性和鲁棒性都会提升一档。

**14. 工具调用级 guard（按角色白名单 + zod 入参校验 + 自定义规则）**
- 解决：给不同角色/子 agent 精细的工具约束，而不是全局开关。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/infra/harness/tool-guard.ts:32`（`createToolGuard` 规则链，首条拒绝即返回 `{allow:false, reason}`）、`:67`（`createRoleGuard`：writer 禁写空内容、revisor 禁路径穿越）。
- 为什么值得迁移：比「允许/禁止某工具」更细——能表达「**同一个工具，参数违规就拦**」。daluo 的权限三档是粗粒度模式，这个 guard 链是正交的补充层。

**15. 确定性 host 校验 + LLM 兜底提取 + 重校验闭环**
- 解决：LLM 阶段输出「看起来对」但漏掉了关键副作用（没更新状态、没登记事项）。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/engine/chapter-truth.ts:30`（校验 → 兜底 → 重校验）、`:41-56`（registrar 兜底 + host 重编 id）、`/Users/zhangzhi/Documents/myproject/spica/src/engine/outline-flow.ts:112`（`validateOutline` 抓硬矛盾）与 `:181`（`judgeOutline` LLM 审衔接）。
- 为什么值得迁移：**双层校验各有分工**——纯逻辑抓「死角色出场 / 重复回收伏笔 / 凭空物品」这类硬矛盾（零成本、零幻觉），LLM 只负责软判断（节奏/衔接）。这个分工比「全部交给 LLM 审」便宜一个数量级且更可靠。

**16. 单轮 Arbiter：事实进、结构化决策出、每次落盘、可审计且错误可辨**
- 解决：编排层需要「每步之后谁说了算」的统一裁定点，且事后要能复盘。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/arbiter/consistency.ts:40`、`:68-70`（解析失败标 `severity: "error"`，不与真 pass 混淆）、`/Users/zhangzhi/Documents/myproject/spica/src/arbiter/persist.ts:35`（独立 `arbiter.db`，失败仅 log）、`/Users/zhangzhi/Documents/myproject/spica/src/arbiter/audit-schema.ts`。
- 为什么值得迁移：**「不进循环、不多轮 tool_calls」**是刻意约束（`arbiter/index.ts:5`），保证裁定点便宜且可预测。daluo 的 council 是多轮讨论，两者可并存：council 出方案、Arbiter 做单轮裁定。

**17. workflow 子 agent 的结果日志（journal）→ 精确 resume，已完成的 agent 不重跑**
- 解决：长 workflow 中断后重跑几十个子 agent 浪费巨大。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/workflow/journal.ts:29`（`getCachedResult(agentIndex)`，且明确「**标记为 failed 的 agent 不返回缓存**」）、`:18`；编排 API 在 `.../workflow/workflowApis.ts:83`（只暴露 `agent/parallel/pipeline/phase/log` 五个 API，宿主脚本无法调到 host 函数）。
- 为什么值得迁移：daluo 的 workflow DAG 若能按「节点索引 + 输入指纹」缓存结果并区分「失败节点不缓存」，可把中断成本从「全部重跑」降到「只跑剩余」。

**18. 结构化输出用「必须调用工具」而非解析文本**
- 解决：多阶段管道的阶段间数据用文本解析太脆。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/workflow/structuredOutput.ts:15`（`createStructuredOutputTool`）、`:9`（prompt 里强制「MUST call the StructuredOutput tool…exactly once」）、`:43`（`extractStructuredResult` 反向扫消息找工具调用，兜底才尝试 ```json 块和裸 JSON）。
- 为什么值得迁移：**「工具调用即结构化输出」**天然带 id、可校验、可重试。daluo 的 subagent 返回结构化结果时值得采用同一约定。

**19. 预算闸与并发闸作为编排的一等参数**
- 解决：并行 fan-out 失控烧钱 / 打爆限流。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/workflow/budgetTracker.ts:15`（`isExceeded`，超限抛错终止）、`.../workflow/concurrencyLimiter.ts`（`acquire/release` + `drain()` 等待在途）；`/Users/zhangzhi/Documents/myproject/spica/src/workflow/vector-retrieval.ts`、`/Users/zhangzhi/Documents/myproject/vega/src/vega/core/cost.py:38`（按 role 记 token/费用出报告）。
- 为什么值得迁移：daluo 有 workflow DAG + Agent Team，但「预算超限即中止」和「并发上限 + 优雅 drain」应当成为编排器的内置参数而非外部约定。

### D. 上下文 / 提示词工程的特殊做法

**20. system prompt 静态/动态分块，动态部分不失效静态缓存**
- 解决：环境信息、记忆内容、权限模式每轮都变，导致整个 system prompt 缓存失效。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/prompts/index.ts:188`（`SystemPromptBlock`）、`:419`（静态块 `cacheable: true`）、`:502`（动态块）、`.../services/aiService.ts:294-310`（映射成 `cache_control` content part，非缓存模型则 join）。
- 为什么值得迁移：**零成本、立竿见影**的省钱改动。daluo 的 system prompt 若含日期/工作目录/记忆，应立刻分块。

**21. 模式/状态指令走消息通道而非 system prompt**
- 解决：切换模式（plan mode 等）会改 system prompt → 缓存全失效。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/prompts/planModeReminders.ts:13`（`wrapInSystemReminder` → `<system-reminder>` user 消息）、`:18`（plan mode 提醒文本）；验收标准见 `docs/specs/core/prompt-cache-control.md:71-80`。
- 为什么值得迁移：与 daluo 的 plan mode 直接对应。收益是缓存命中率，代价只是把指令挪到 user 消息里。

**22. compaction 也走 fork，并做工具调用拒绝 + 标签剥离 + 失败熔断**
- 解决：压缩请求本身很贵；弱模型可能在「只输出文本」的压缩里混入 tool_calls 语法。
- 路径：`/Users/zhangzhi/Documents/myproject/wave-agent/docs/specs/core/message-compact.md`（fork 用主模型/同 system prompt/同工具集/同生成参数；**协议层拒绝一切工具调用并回灌拒绝结果**；`<analysis>` 剥离只留 `<summary>`；连续 3 次失败熔断跳过）、prompt 文本在 `.../prompts/index.ts:197`（`COMPACT_NO_TOOLS_PREAMBLE`）、`:309`。
- 为什么值得迁移：「**拒绝工具调用并继续循环直到有文本**」比「prompt 里求它别用工具」可靠得多；「压缩失败熔断」避免在不可恢复状态上反复烧钱。daluo 已有 compaction，这两点可直接加。

**23. prompt 预算按部分配额 + 超限定向截断（而非整体砍断）**
- 解决：长连载的 prompt 会膨胀到爆，简单截断会砍掉最关键的部分。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/engine/prompt-budget.ts:32`（`enforceBudget`）、`:55`（画像超 1000 token → 去掉最长的 personality 字段）、`:61`（检索超 3000 → 每段 800→500 字）、`:69`（角色状态超 2000 → 只保留在场/退场行，取前 10）、`:9-11`（预算分配表：画像 1000 / 角色 2000 / 大纲 1500 / 检索 3000 / 前章摘要 500 / 正文要求 500）。
- 为什么值得迁移：**「哪部分超了砍哪部分、且砍的顺序有优先级」**比「超过就 compaction」精细。daluo 的 compaction 是全局的，缺这种分项配额。

**24. 负面清单式风格约束（禁用词表 + 「不许太圆满」）**
- 解决：模型输出有稳定的「AI 味」，正面描述「要自然」无效。
- 路径：`/Users/zhangzhi/Documents/myproject/spica/src/workflow/writing-engine.ts:7`（禁用词表「伞、湿肩、眸色一暗、空气凝固……」标注「出现即失败」）、`:22-26`（「留漏洞，别太圆满——太顺、太圆满 = AI 味。真实的人逻辑是带毛刺的」）。
- 为什么值得迁移：**「可判定的负面约束」比「正面形容词」有效得多**。daluo 给子 agent 写风格/输出约束时可直接用这个形式（禁用词表 + 反模式清单 + 明确「违反即失败」）。

### E. 评测 / 回归

**25. 把「不变量」跑成测试，而不是评「写得好不好」**
- 路径：`/Users/zhangzhi/Documents/myproject/spica/CLAUDE.md:29-38`（BDD 中文测试名即业务规约；纯函数先 TDD；`:36` **避免 mock，truth store 用 `:memory:` SQLite**）、`/Users/zhangzhi/Documents/myproject/spica/CLAUDE.md:69-76`（决策与执行分离 = 纯逻辑可测）、`test/` 37 个文件。
- 为什么值得迁移：**「能被断言的东西才是被工程化的东西」**。spica 把「伏笔不断线 / 角色不复活 / 文风不漂移 / schema 不破」全部变成可跑测试的不变量——这正是通用 agent 的「长期一致性」最缺的评测形态。

**26. eval harness 跑真实 agent 会话并断言 transcript + usage**
- 路径：`/Users/zhangzhi/Documents/myproject/pi/packages/evals/src/pi-harness.ts`（session messages → `TranscriptEvent[]`）、`/Users/zhangzhi/Documents/myproject/pi/packages/evals/src/smoke.eval.ts:7`（`describeEval` + 断言 `result.usage.provider/model`）、`packages/evals/scripts/run-evals.mjs`（artifact 目录 + provider/model 选择校验）。
- 为什么值得迁移：断言**工具调用序列**（transcript）而不只是最终文本，能抓住「答对了但过程错」这类回归。daluo 有 test 基础设施，值得补一层这种 transcript 级 eval。

### F. SDK / 嵌入形态

**27. 分层包 + 传输抽象，让同一 agent 内核同时服务 CLI / IDE / 桌面 / 服务端**
- 路径：`/Users/zhangzhi/Documents/myproject/pi/packages/protocol`（CBOR 分帧，1926 行）、`packages/client`（"Transport-neutral client for remote pi sessions over framed CBOR bytes"）、`packages/server`；`/Users/zhangzhi/Documents/myproject/wave-agent/packages/`（code / vsce / jetbrains / desktop / webview / agent-sdk）。
- 为什么值得迁移：daluo 已有 TUI + web server。若要更进一步，**「agent 内核不感知 UI，UI 通过分帧协议订阅事件」**是唯一能同时养住多端又不重复实现的架构。

**28. SDK 工厂 + 内存 session + 事件订阅（可嵌入的最小面）**
- 路径：`/Users/zhangzhi/Documents/myproject/pi/packages/coding-agent/src/core/sdk.ts:31`（`CreateAgentSessionOptions`，含 cwd / agentDir / modelRuntime / tools allowlist / noTools 模式）、`packages/coding-agent/docs/sdk.md:28-42`（`createAgentSession` + `SessionManager.inMemory()` + `session.subscribe(...)` 三行跑起来）。
- 为什么值得迁移：**「in-memory session」是测试与嵌入式用的关键开关**——让它成为工厂的一等选项而非 hack。

**29. 会话树 + 分支 + 分支摘要**
- 路径：`/Users/zhangzhi/Documents/myproject/pi/packages/coding-agent/src/core/session-manager.ts:1360`（`branch`）、`:1381`（`branchWithSummary`）、`:1210`（`getChildren`）、`packages/agent/src/harness/compaction/branch-summarization.ts:82/:208`（切分支时对「被放弃的路径」生成摘要，使新分支仍知道发生过什么）；daluo 已有事件溯源 JSONL + fold，树结构可直接叠加。
- 为什么值得迁移：**「回退不是删除」**——分支摘要让用户探索性回退后不丢上下文，是比「撤销」更强的交互原语。

**30. 扩展/hook 面（事件只读观察 vs hook 可改执行）的显式二分**
- 路径：`/Users/zhangzhi/Documents/myproject/pi/packages/agent/docs/harness-v2.md:26`（"Events observe execution and cannot change it. Hooks intercept execution and can change it"）、`packages/coding-agent/src/core/extensions/runner.ts:268`、`docs/extensions.md:20-30`。
- 为什么值得迁移：把「观察」和「干预」分成两套 API 是**避免扩展能力失控**的关键设计，同时让扩展能替换 compaction、阻断 tool call、注入上下文。daluo 的 skills 偏静态，这个 hook 面是明显的增量。

---

## 4. 「细节做到位」样本（12 处）

1. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/services/autoMemoryService.ts:143-166`** —— 「手动写过记忆就跳过本轮提取」这条互斥，**只把成功的写入算作手动写入**（`b.success !== false`），因为「被拒绝或失败的写入没有真正更新记忆，提取 fork 仍需运行，否则信息丢失」。
2. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/services/autoMemoryService.ts:122-129`** —— 并发保护时**刻意不重置 `turnsSinceLastExtraction`**（`return` 时不归零），所以「被跳过的那次机会不会丢，下一轮合格时机仍会触发」。
3. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/services/memory.ts:37-46`** —— 记忆目录 key 用 **git common dir** 而不是 workdir：「该仓库的所有工作树必须共享同一个自动记忆目录」（`docs/specs/core/memory-management.md:88` 的验收项）。
4. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/workflow/journal.ts:33-40`** —— resume 查缓存时**先查该 agent 是否被标记 `agent_failed`，失败节点一律返回 undefined**（不返回可能存在的部分结果），避免把半成品当成功。
5. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/services/reversionService.ts:62-70`** —— `create` 操作**不写快照文件**，注释点明「快照文件不存在本身就表示回滚时应删除该文件」——用文件系统的存在性编码语义，省掉一个字段。
6. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/services/session.ts:890-893`** —— 明确写出取舍：压缩是追加式的，但 **rewind 需要压缩点之前的完整历史**，所以单文件保留全部消息、只在读取时从最后一个 compact 边界起算（`:227`）。
7. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/managers/permissionManager.ts:483-521`** —— worktree 安全检查**不受权限模式影响**（「unconditional safety check, applied regardless of permission mode」），但**显式放行 plan 文件**这一个例外。
8. **`/Users/zhangzhi/Documents/myproject/wave-agent/packages/agent-sdk/src/prompts/autoMemoryExtraction.ts:109`** —— 给提取子 agent 的指令里直接教它**省 turn 的策略**：「turn 1 并行发出所有 Read；turn 2 并行发出所有 Write/Edit；不要跨多轮交错读写」（因为 Edit 要求先 Read 同一文件）。
9. **`/Users/zhangzhi/Documents/myproject/spica/src/workflow/foreshadow-machine.ts:27-28 / 43`** —— 纯函数返回 `{ state, ops }`，`:27` 注释写明 ops 是「待编排层执行的副作用（对齐 `step_machine` 的 ops 元组）」——**决策与执行分离到返回值层面**，副作用永远不在纯函数里发生。
10. **`/Users/zhangzhi/Documents/myproject/spica/src/arbiter/consistency.ts:67-70`** —— 解析失败时 `severity: "error"`，注释：「可审计，『真 pass』与『解析失败』不混淆」——**给失败单独一个状态，而不是让它伪装成成功**。
11. **`/Users/zhangzhi/Documents/myproject/spica/src/infra/harness/retry.ts:28`** —— `isRetryable` 里校验错误直接 `return false`，注释：「失败原因在调用方，重试无意义」——**区分「可恢复错误」与「调用方 bug」**，避免无意义重试放大成本。
12. **`/Users/zhangzhi/Documents/myproject/spica/src/engine/journal.ts:34-43`** —— 逐行 `JSON.parse` 时**损坏行跳过 + 计数 + 明确告警**（`跳过 N 行损坏数据（写入中断，已恢复）`），而不是整文件解析失败。
13. **`/Users/zhangzhi/Documents/myproject/vega/src/vega/core/profile.py:114-140`** —— 名归一注释里记着真实踩坑：「**只按 name 精确匹配用户别名集，不认 LLM 抽的 aliases，防噪声错并**（如『不朽仙人』被标 alias 不朽仙子，实为另一人）」，正名取 mentions 最多者以防低频噪声盖正名。（`docs/roadmap.md` 实测：不朽仙子 2058 mentions 为正名，不朽仙人独立。）
14. **`/Users/zhangzhi/Documents/myproject/vega/src/vega/store/vector_store.py:38-46`** —— 向量表（sqlite-vec 虚拟表）+ 旁路 `texts` 表用同一个 `rowid` 对齐，使「命中向量」能立刻回查原文——**为溯源服务的存储设计**。
15. **`/Users/zhangzhi/Documents/myproject/pi/packages/agent/src/harness/tools/file-mutation-queue.ts:20-27`** —— 队列 key 用 **canonical path（解析符号链接后）而非字面路径**，`not_found` / `not_supported` 时降级回绝对路径——避免两个软链指向同一文件时排队失效。
16. **`/Users/zhangzhi/Documents/myproject/pi/packages/agent/docs/harness-v2.md:3`** —— 设计文档开头是一段**决策记录**：写明选定方案、**列出被否决的竞争方案及否决理由**、指出「生成器方案的唯一真优势（编译期证明动作间无 I/O）由 `Effects` 接口覆盖」，以及「若真需要状态机，它作为第 15 节的局部替换插入」。同类还有 `/Users/zhangzhi/Documents/myproject/spica/docs/execution-layer-decision.md`（自我纠错：先写「我当初的理由」再写「核实结论：理由错了」）。

---

## 5. 与 daluo 对照：真正的增量在哪

| 领域 | daluo 现状 | 本批调研的增量 |
|---|---|---|
| 跨会话记忆 | 跨会话记忆 + `session_search`（检索式） | **结构化事实层 + 溯源准入 + 索引/主题文件两层 + 后台提取 fork**（wave-agent，机制 1/2/3/7/8） |
| 长期一致性 | compaction + goal | **不变量账本 + 确定性漂移指标 + host 主动注入世界状态**（spica，机制 4/5/6/15） |
| 多 agent | subagent / Agent Team / council / workflow DAG | **阶段契约 + degraded 信封 + 单轮 Arbiter + journal 精确 resume + 预算/并发闸**（spica + wave-agent，机制 13/16/17/19） |
| 上下文工程 | compaction | **静态/动态分块缓存 + 模式指令走消息通道 + 压缩 fork/熔断 + 分项预算**（wave-agent + spica，机制 20/21/22/23） |
| 评测 | test 套件 | **不变量即测试 + 标注即评测 + transcript 级 eval**（spica + vega + pi，机制 10/25/26） |
| 专业知识 | skills（文本说明书） | **可编程领域插件 + entry points 注册 + 热重载**（vega，机制 9） |
| 权限 | 三档 + OS 沙箱 + Guardian | **目录级 safe zone + 工具参数级 guard 链 + 越界拒绝回灌**（wave-agent + spica，机制 3/14） |
| 嵌入形态 | TUI + web server | **传输抽象分层（CBOR framed）+ in-memory session 工厂 + 会话树分支摘要 + hook 面**（pi，机制 27/28/29/30） |

**优先级建议（若只做三件）**：
1. **system prompt 静态/动态分块 + 模式指令挪到消息通道**（机制 20/21）——改动小、收益确定（缓存命中率）。
2. **记忆的「索引 + 主题文件 + 溯源」重构**（机制 1/7/8）——直接解决 daluo 跨会话记忆的膨胀与可信度问题。
3. **承诺/待办 ledger + 漂移指标**（机制 5/6）——把「长期任务不跑偏」从主观观察变成可告警的数值。

---

## 附：证据索引（本报告引用的关键文件）

- pi：`packages/{telemetry,ai,agent,coding-agent,tui,protocol,client,server,evals}`、`packages/agent/src/agent-loop.ts`、`packages/agent/src/harness/{agent-harness.ts,compaction/*,session/*,tools/file-mutation-queue.ts,skills.ts}`、`packages/coding-agent/src/core/{session-manager.ts,extensions/runner.ts,skills.ts,system-prompt.ts,trust-manager.ts,project-trust.ts,output-guard.ts,sdk.ts}`、`packages/coding-agent/docs/{compaction,session-format,sessions,extensions,sdk,security}.md`、`packages/agent/docs/harness-v2.md`、`packages/evals/*`
- wave-agent：`packages/agent-sdk/src/{agent.ts,managers/*,services/*,workflow/*,tools/*,prompts/*,types/*}`、`docs/specs/{core/memory-management.md,core/prompt-cache-control.md,core/message-compact.md,multi-agent/workflow.md}`、`packages/{code,vsce,jetbrains,desktop,webview}`、`.wave/{rules,skills}`
- spica：`schemas/*`、`src/{engine,workflow,arbiter,truth,infra,agents}/*`、`test/**`（37 文件）、`docs/{novel-tool-design.md,execution-layer-decision.md,next-session-outline-rag.md,next-session-settlement.md,next-session-seven-dim-review.md,roadmap.md}`、`CLAUDE.md`
- vega：`src/vega/{schemas,core,store,plugins}/*`、`src/vega/{api.py,cli.py}`、`tests/*`（10 文件）、`docs/{architecture.md,contract.md,roadmap.md,references.md,stability-todo.md}`、`pyproject.toml`、`web-ui/`
- mastra：仅 `.codemaker/codemap/`（空），非 git 仓库，0 文件
