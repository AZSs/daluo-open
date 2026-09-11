# sirius × daluo 能力对照（施工清单）

> 状态：**active（2026-09-09 实读本地 sirius/sirius-base 能力文档建立，非概括）**。作为「照着 sirius 一个一个干」的施工依据——替换 roadmap 阶段 C 的概括性 C1–C4 为真实清单驱动的队列。来源：子代理实读 `~/Documents/myproject/sirius`（README/CLAUDE/specs/*/docs/use/*）+ `sirius-base`（spec/*）。daluo 只做**能力语义对齐**，不复刻实现。
>
> **复核记录**：2026-09-11 逐项对照源码修正 A/D/H 面滞后条目（表格曾与实际分叉）。修正项：multiedit、plan 工具对、session_search（含 FTS 索引）、bash-background、actor 异步、memory scope 三级、secret 脱敏、question 原语——这些**均已实现**，表格却仍标「计划中/❌/缺口」。教训：批量完成后须回头同步表格，仅更新 TODO 不够。

## 对照口径（防走偏）
- sirius 是宿主产品（工具/session/TUI/server/provider 全有，内部走 SDK/engine 契约）；sirius-base 是事件溯源内核重构版（很多项 ⚠️ 简化 / ❌ 缺失）。
- daluo 对齐 = 产品能力面为目录、base 的 seam 架构为分桶参考；**区分三种状态**：①「已实现未接线」（SDK 工具未注册产品）；②「**优先级排低**」（不是不做——先做成完整 agent，之后再补：TUI 完整面板、Desktop/VS Code/ACP、plugin 体系、Telemetry/Eval、cron、web_search、formatter/codemap、OpenAPI/SSE、run_code）；③「明确决策不做」（有设计理由：voice/realtime/code_mode/coordinator/github-pr、textLoop、PTY/terminal 六件、apply_patch/notebook、codesearch——各在对应 spec 记了理由）。**不得把 ② 记成 ③**（曾经记错，2026-09-11 已纠）。

## A. 工具面（sirius 产品 36+ 内置，含 sdk 39 工厂）
| sirius 项 | daluo 状态 | 备注 |
|---|---|---|
| read/write/edit/grep/glob/bash | ✅ 有（read-first 门/edit 唯一匹配对齐） | bash 无 sandbox 装配（见 D） |
| multiedit / apply_patch / notebook | ✅ multiedit（批3 `73d783c`） | apply_patch/notebook 不做（claudecode 亦无 MultiEdit，Edit replace_all 覆盖） |
| tool_search（延迟工具 schema） | 缺口 | daluo 工具少，暂不需 deferred |
| task（生命周期+progress.md） | ◐ todo_write（批2 `34d6ac5`，todo/update 事件）+ goal（批4 `720f857`） | progress.md 不做 |
| actor（subagent run/spawn/status/…） | ✅ subagent_run 同步 + **异步 spawn/query/stop/send**（批7-9 `b34f554` 等，`spec/async-subagent.md`） | 见 C 面 |
| workflow（脚本并行 fan-out） | ✅ 有（批6，`spec/workflow.md`） | **声明式 DAG + 确定性调度 + 事件溯源**（对齐 dsh agent-team，非脚本 fan-out——脚本违反三原则③） |
| plan_enter/plan_exit | ✅ enter_plan_mode/exit_plan_mode（批4 `720f857`，工具对 + 只读策略门） | goal 驱动循环仍不做（A2 保持） |
| question / ask_user_question | ✅ ask_user_question（批2 `f2588f5`，askQuestion 通道 + chat readline） | tui/server 通道留 Out of Scope |
| memory search（四 scope） | ◐ remember/recall（scope 三级 project/global/session，`128f77e`） | cc scope + 巩固缺口（分层栈演进路径已记 spec/a4） |
| cron / schedule | ❌ 无 | 定时后台，产品壳阶段再说 |
| skill 工具 + `/name` 斜杠 | ✅ skill 三层可插拔（`spec/skill.md`）——Provider 契约 / Registry / fs-provider + skill 工具；`/name` 斜杠留后续 | 前版记「宿主侧已有，内核无需」是**误判**（daluo 是独立产品，无「宿主」） |
| webfetch/websearch/codesearch | ◐ web_fetch ✅（批2 `4d980bf`，含 SSRF 防护）；web_search 待 provider；codesearch 不做 |
| history / session-query（FTS 会话检索） | ✅ session_search（批3 `af135a6`）+ **FTS5 派生索引**（`d8fefb4`，`spec/derived-index.md` 首个实例） | n-gram 短语查询解中文分词（严格强于 dsh unicode61），默认开启 + fail-soft |
| lsp 工具 / read 等触发 diagnostics | ✅ 有（`lsp` 工具 4 操作 + write/edit 后置诊断，均已接产品） | C3 完成 + 演进2 接产品 |
| bash-background / PTY / terminal 六件 | ◐ bash run_in_background + task_output/task_stop（批5 `82da0a1`，进程内 registry 豁免） | PTY/terminal 六件不做 |
| run_code（PTC 隔离） | ❌ 无 | 沙箱内的代码执行，另行 |

## B. 记忆 / 上下文
- ✅ 单层项目记忆（memory log append-only + fold，原则① 自洽延伸）≈ sirius project scope 简化。
- ✅ compaction（LLM 摘要 + shadowed tool 清理）≈ sirius autoCompact/reactive。
- ✅ **完整对齐记忆体系**（`2c9a03e`+`128f77e`+`43f657c`+`211673b`+`40a7c06`）：type 四类（claudecode）+ scope 三级（sirius）+ 有效性窗口/confidence/source（Tianshu）+ confidence 加权 + secret 脱敏 + turn-end 自动提取（auto_memory）。**仍缺**：BM25（daluo 用词元重叠 + confidence；不引 SQLite FTS 是**实现选择，非红线**——红线禁的是「当真相」，见 `spec/derived-index.md`）、memory-rules glob 条件规则、semantic retrieval、dream/distill 巩固、max_per_type 截断。

## C. 多 agent / 编排
- ✅ subagent（独立 session/AgentRunner，A3）≈ actor run 同步 + task-bound。
- ✅ workflow 声明式 DAG 编排（批6 `spec/workflow.md`）——并行 fan-out + 依赖 join + 失败传播 + 事件溯源 fold 回放。
- ✅ actor spawn 异步 + interrupt 真 abort + resume 续写（批7-9 `spec/async-subagent.md`）——run_in_background + query/stop/send（持久 session 上下文保留）+ AbortSignal 贯穿。
- ✅ resume 运行中续写（消息邮箱，`e0dc68c`）——subagent_send 对运行中子代理投递，request step 每轮取消息 append user（中途改方向，非阻塞）。
- ❌ goal-round-driver（A2 否掉：goal 驱动循环 = 过度架构，见 `spec/a2-plan-goal.md`）。
- 并行多 subagent 编排（LLM 自主）✅ 天然支持（executeCall Promise.all，A3）。
- daluo 判据已过（真 LLM 自主调 subagent）；异步编排（spawn 异步 / 可恢复 jobs）是产品增长点。

## D. 权限与安全（daluo 最真实缺口面）
| sirius 项 | daluo 状态 |
|---|---|
| Action 三态 **allow/ask/deny** | ✅ 三态（`605367a` C1：PolicyAsk 哨兵 + chat confirm 通道 + 无通道 fail-safe deny）；session allow 记忆/HTTP permission 通道留触发场景 |
| Profile 三档（read-only/workspace/danger-full） | ✅ 三档（`1aedcb3` 回炉4：profile gate + bash_rules DSL） |
| bash_rules DSL（program/args first-match） | ✅ 有（`1aedcb3` 回炉4：token 前缀 first-match DSL） |
| question 交互原语 + PermissionAsk hook | ✅ 权限 ask 通道（C1 `605367a`）+ 通用 question 原语（批2 `f2588f5`） |
| 沙箱 OS 级（seatbelt/landlock/bwrap）+ 三态探测 + escalation 审批 | ◐ seatbelt/darwin 真跑 + **linux bwrap 计划器 ✅（C4 `f3337a0`，spec/sandbox.md 演进）**；escalation 审批 ✅（`agent/escalation.ts`：ProfileEscalation + escalate 工具 + policy getProfile，低档起步运行时升级） | |
| Safe Zone / protected-paths / dangerous-commands | ◐ DEFAULT_FORBIDDEN 近似 |
| webfetch SSRF 防护 | ✅（批2 `4d980bf`：私网/元数据/IPv6 内嵌 v4/pin 直连防 rebinding） | |
| memory secret 脱敏 | ✅ 有（`211673b` Phase 4/5：`memory/scrub.ts` regex 脱敏 api_key/secret/password/token/auth） |
| Guardian LLM 兜底审批 | ✅ 有（`agent/guardian.ts`，对齐 codex guardian：高风险工具 edit/write/multiedit/bash 执行前只读 LLM 审查，三态 approve/deny/review + 断路器 fail-closed） | escalation 审批后续 |

## E. Provider
- ✅ 单 provider OpenAI 兼容自研 transport（fetch+SSE）。sirius 50+ provider 元信息来自 models.dev（repo 无逐名清单）。
- ◐ model/small_model 分级留后续；**retry/退避/jitter/Retry-After/模型 fallback 已做**（`3409a23` 回炉1）；多 provider 按需。

## F. 产品壳（**整体排低优先级——先做成完整 agent，不是不做**）
- ✅ CLI（run/chat/ls 会话管理）；✅ server 最小 HTTP 壳（B3，≈ sirius serve 简化：/health + 会话）。
- ⏸ **排低**（非不做）：TUI 完整面板（B2 ink 最小面板已交付 `0a338c1`）；OpenAPI/SSE over HTTP/permission reply over HTTP；Desktop/VS Code/ACP。
- sirius serve 有 Basic Auth + permission reply 通道——daluo server 鉴权按需。

## G. 生态（MCP / plugin）
- ✅ MCP 客户端（local stdio + remote **streamable-http**，工具 `mcp__<server>__<tool>`）——C2 stdio ✅ + remote ✅（2026-09-09，spec/mcp-client.md 演进）；OAuth/PKCE 出范围（config 静态 headers/Bearer 覆盖）。
- ⏸ plugin 体系**排低**（非不做；daluo 决策点/hook 已等价「挂 ctx」；本地工具三来源待）。
- memory-rules 宿主侧已有；skill 已实现（`spec/skill.md`，2026-09-11）。

## H. 代码理解
- ◐ LSP 工具 + diagnostics 已接产品（C3 + 演进2，2026-09-10）；session FTS 检索 ✅（`d8fefb4`）；**缺**：formatter、codemap 语义图。

## I. 其他
- 事件溯源内核 ✅（daluo 三原则 = sirius-base 同源）。
- Hook 生命周期 ◐（daluo decision-points 等价；14 事件表/exit2 阻断/Stop hook 语义待对齐）。
- Skill 一等公民 ✅（`spec/skill.md`：三层可插拔 + 两阶段披露，2026-09-11）。
- ⏸ Telemetry/OTel、Eval（SWE-bench）、cron/jobs 均**排低**（非不做）；Guard ◐（overflow 真恢复已接 `595c374`；textLoop **明确不做**——依赖多段生成，与「单轮即停」设计取舍冲突）；DB/双存储 **明确不做**（daluo JSONL 唯一真相纪律）。

## 施工队列（daluo 判断优先级，逐个完成即从清单移除）
1. ~~**C1 权限 ask-user**~~ **✅ 完成**（`605367a`，`spec/c1-permission-ask.md`）——allow/ask/deny 三态：PolicyAsk 哨兵 + ask 规则（paths/commands，deny 硬规则优先）+ executeCall 确认（askUser allow 执行/deny 拒/无通道 fail-safe deny）+ chat confirm 通道。align sirius Action 三态 + question 通道拆开（question 工具另立）。D 面「ask 三态」缺口闭合；session allow 记忆/HTTP permission 通道留触发场景。
2. ~~**C2 MCP 客户端**~~ **✅ 完成**（`9b9f08e` stdio，`595c374`+remote 演进见 spec/mcp-client.md）——自研最小 local stdio（JSON-RPC 2.0 over stdio + 握手 + tools/list + tools/call）+ **remote streamable-http**（`mcp/http.ts`）+ **产品多 server 装配**（DALUO_MCP_SERVERS，`mcp__<server>__<tool>`）；stdio 5 用例 + remote 13 用例全绿。OAuth/PKCE 留触发场景（config 静态 headers 覆盖 v1）。
3. ~~**Guard：doom_loop 真实接入**~~ **✅ 完成**（`agent/repeat-reminder.ts`，spec/repeat-reminder.md）——对齐 **dsh `dsh-repeat-tool-reminder`**（sirius-base 为二次对齐）：连续相同工具调用（同工具 + 规范化同参数）在阈值 `[3,5,8]` 处逐级提醒（gentle→detailed），advisory 只提醒不否决。**注：是工具调用重复检测，非文本重复（text-loop）**——后者依赖多段生成，与「单轮即停」设计取舍冲突，不接（sirius `refactor-loop-text-loop.md` 对应能力）。
4. ~~**bash_rules DSL / Profile 三档**~~ **✅ 完成**（`a359db7`，spec/policy.md 演进）——DEFAULT_FORBIDDEN 拆分为 program 规则（token 前缀防参数重排）+ 字符串兜底，规则恒生效 deny 优先；workspace 文件写降 ask。
5. ~~**LSP 最小（C3）**~~ **✅ 完成**（`d56c9f4` + 演进2 `741a2f1`/`ba05e29`，`spec/c3-lsp.md`）——lsp 单工具 4 操作 + Content-Length 分帧自研客户端 + 自带 didOpen 状态；write/edit 后置诊断注入；**演进2：`lsp` 工具接产品 + 单 manager 收敛（工具与诊断 probe 共享 server 进程）**。IDE bridge/callHierarchy/workspaceSymbol/自动装 server Out of Scope。
6. ~~**工具对齐批1-9**~~ **✅ 全部完成**——批1 基础工具、批2 进度+交互+网络、批3 编辑+会话检索、批4 计划模式+目标、批5 后台任务、批6 workflow、批7-9 subagent 异步编排；另有回炉1-5（llm/工具语义/compaction/policy/memory recall）+ 记忆完整对齐 + Guardian + escalation + repeat-reminder + **派生索引**（`d8fefb4`）。
7. **当前总优先级：先把 daluo 做成一个「完整的 agent」**（用户 2026-09-11 明确）——即 agent 能力闭环完整、能真正日常使用。
   - **排低（不是不做）**，待完整 agent 达成后再补：cron/schedule、web_search（需 provider）、Telemetry/Eval、plugin 体系、formatter/codemap、run_code、Safe Zone 完整化、Hook 14 事件表、TUI 完整面板/OpenAPI/Desktop/VS Code/ACP。
   - **明确不做**（各有设计理由，见对应 spec）：textLoop、PTY/terminal 六件、apply_patch/notebook、codesearch、voice/realtime/code_mode/coordinator/github-pr、DB/双存储。
   - 「完整 agent」的缺口清单见 `spec/agent-complete.md`（2026-09-11 实审产出）。

> 每项：spec 先行（带 sirius 出处锚点 + 判据 + 自审）→ tdd → 真跑 → 从本清单移除。
