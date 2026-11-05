# sirius × daluo 能力对照（施工清单）

> 状态：**active（2026-09-09 实读本地 sirius/sirius-base 能力文档建立，非概括）**。作为「照着 sirius 一个一个干」的施工依据——替换 roadmap 阶段 C 的概括性 C1–C4 为真实清单驱动的队列。来源：子代理实读 `~/Documents/myproject/sirius`（README/CLAUDE/specs/*/docs/use/*）+ `sirius-base`（spec/*）。daluo 只做**能力语义对齐**，不复刻实现。
>
> **复核记录**：2026-09-11 逐项对照源码修正 A/D/H 面滞后条目（表格曾与实际分叉）。修正项：multiedit、plan 工具对、session_search（含 FTS 索引）、bash-background、actor 异步、memory scope 三级、secret 脱敏、question 原语——这些**均已实现**，表格却仍标「计划中/❌/缺口」。教训：批量完成后须回头同步表格，仅更新 TODO 不够。

## 对照口径（防走偏）
- sirius 是宿主产品（工具/session/TUI/server/provider 全有，内部走 SDK/engine 契约）；sirius-base 是事件溯源内核重构版（很多项 ⚠️ 简化 / ❌ 缺失）。
- daluo 对齐 = 产品能力面为目录、base 的 seam 架构为分桶参考；**区分三种状态**：①「已实现未接线」（SDK 工具未注册产品）；②「**优先级排低**」（不是不做——先做成完整 agent，之后再补：TUI 完整面板、Desktop/VS Code/ACP、plugin 体系、Telemetry/Eval、cron、web_search、formatter/codemap、OpenAPI/SSE、run_code）；③「**最低优先级**」（不排除；有设计理由 + 触发条件：voice/realtime/code_mode/coordinator/github-pr、PTY/terminal 六件、apply_patch/notebook、codesearch——各在对应 spec 记了理由）。**textLoop 已于 2026-09-14 从 ③ 移出并落地**（原理由「依赖多段生成、与单轮即停冲突」被 completion-guard 证伪，见 `spec/scheduler.md` §3.1）。**不得把 ② 记成 ③**（曾经记错，2026-09-11 已纠）；**② 的理由「先做成完整 agent」已于 2026-10-14 复核到期**——`spec/agent-complete.md` 状态为 `closed`（8 项缺口全闭合，2026-09-11），故 ② 一族**不再挂在一句已兑现的理由上**，改为**逐条可证伪触发条件**（见 `TODO.md` 各条目；首轮落地 = Telemetry/Eval 一族 `G8-01/02/03/06/12/13/14/15/16/18/19`）；**且 ③ 自身也只是「最低优先级」、不是「不做」**（2026-09-21 口径，见 `spec/web-desktop.md` 三态登记 §③）。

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
| webfetch/websearch/codesearch | ◐ web_fetch ✅（批2 `4d980bf`，含 SSRF 防护）；web_search **不引第三方 provider**（切官方模型后按模式 2 接，见 spec/web-fetch.md 决策 1）；codesearch 不做 |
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
| 沙箱 OS 级（seatbelt/landlock/bwrap）+ 三态探测 + escalation 审批 | ◐ seatbelt/darwin 真跑 + **linux bwrap 计划器 ✅（C4 `f3337a0`，spec/sandbox.md 演进）**；escalation 审批 ✅（`agent/escalation.ts`：ProfileEscalation + escalate 工具 + policy getProfile，低档起步运行时升级）。**缺口**：win32 → `none`（静默降级 policy-only）——属**排低**而非做不到（dsh 有 `sandbox-windows-acl` 受限令牌方案，见 spec/sandbox.md） | |
| Safe Zone / protected-paths / dangerous-commands | ◐ DEFAULT_FORBIDDEN 近似 |
| webfetch SSRF 防护 | ✅（批2 `4d980bf`：私网/元数据/IPv6 内嵌 v4/pin 直连防 rebinding） | |
| memory secret 脱敏 | ✅ 有（`211673b` Phase 4/5：`memory/scrub.ts` regex 脱敏 api_key/secret/password/token/auth） |
| Guardian LLM 兜底审批 | ✅ 有（`agent/guardian.ts`，对齐 codex guardian：高风险工具 edit/write/multiedit/bash 执行前只读 LLM 审查，三态 approve/deny/review + 断路器 fail-closed） | escalation 审批后续 |

## E. Provider
- ✅ 单 provider OpenAI 兼容自研 transport（fetch+SSE）。sirius 50+ provider 元信息来自 models.dev（repo 无逐名清单）。
- ◐ model/small_model 分级 **②排低**；**retry/退避/jitter/Retry-After/模型 fallback 已做**（`3409a23` 回炉1）；多 provider 按需。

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
- ⏸ Telemetry/OTel、Eval（SWE-bench）、cron/jobs 均**排低**（非不做；排低的理由「先做成完整 agent」**已于 2026-10-14 复核到期**——`spec/agent-complete.md` 已 `closed`，⇒ 这一族改为**逐条触发条件**，Telemetry/Eval 十一条的触发条件见 `TODO.md` 的 `G8-01/02/03/06/12/13/14/15/16/18/19`）；**失败样本语料属 Eval 的输入，同档**（脱敏能力已在：`agent/env-scrub.ts` + `memory/scrub.ts`；见 `TODO.md` 的 `G8-19`）；Guard ◐（overflow 真恢复已接 `595c374`；textLoop **2026-09-14 已接真实主链**——原「依赖多段生成」的判断被 completion-guard 证伪，见 `spec/scheduler.md` §3.1）；DB/双存储 **明确不做**（daluo JSONL 唯一真相纪律）。

## 施工队列（daluo 判断优先级，逐个完成即从清单移除）
1. ~~**C1 权限 ask-user**~~ **✅ 完成**（`605367a`，`spec/c1-permission-ask.md`）——allow/ask/deny 三态：PolicyAsk 哨兵 + ask 规则（paths/commands，deny 硬规则优先）+ executeCall 确认（askUser allow 执行/deny 拒/无通道 fail-safe deny）+ chat confirm 通道。align sirius Action 三态 + question 通道拆开（question 工具另立）。D 面「ask 三态」缺口闭合；session allow 记忆/HTTP permission 通道留触发场景。
2. ~~**C2 MCP 客户端**~~ **✅ 完成**（`9b9f08e` stdio，`595c374`+remote 演进见 spec/mcp-client.md）——自研最小 local stdio（JSON-RPC 2.0 over stdio + 握手 + tools/list + tools/call）+ **remote streamable-http**（`mcp/http.ts`）+ **产品多 server 装配**（DALUO_MCP_SERVERS，`mcp__<server>__<tool>`）；stdio 5 用例 + remote 13 用例全绿。OAuth/PKCE 留触发场景（config 静态 headers 覆盖 v1）。
3. ~~**Guard：doom_loop 真实接入**~~ **✅ 完成**（`agent/repeat-reminder.ts`，spec/repeat-reminder.md）——对齐 **dsh `dsh-repeat-tool-reminder`**（sirius-base 为二次对齐）：连续相同工具调用（同工具 + 规范化同参数）在阈值 `[3,5,8]` 处逐级提醒（gentle→detailed），advisory 只提醒不否决。**注：是工具调用重复检测，非文本重复（text-loop）**——后者依赖多段生成，与「单轮即停」设计取舍冲突，不接（sirius `refactor-loop-text-loop.md` 对应能力）。
4. ~~**bash_rules DSL / Profile 三档**~~ **✅ 完成**（`a359db7`，spec/policy.md 演进）——DEFAULT_FORBIDDEN 拆分为 program 规则（token 前缀防参数重排）+ 字符串兜底，规则恒生效 deny 优先；workspace 文件写降 ask。
5. ~~**LSP 最小（C3）**~~ **✅ 完成**（`d56c9f4` + 演进2 `741a2f1`/`ba05e29`，`spec/c3-lsp.md`）——lsp 单工具 4 操作 + Content-Length 分帧自研客户端 + 自带 didOpen 状态；write/edit 后置诊断注入；**演进2：`lsp` 工具接产品 + 单 manager 收敛（工具与诊断 probe 共享 server 进程）**。IDE bridge/callHierarchy/workspaceSymbol/自动装 server Out of Scope。
6. ~~**工具对齐批1-9**~~ **✅ 全部完成**——批1 基础工具、批2 进度+交互+网络、批3 编辑+会话检索、批4 计划模式+目标、批5 后台任务、批6 workflow、批7-9 subagent 异步编排；另有回炉1-5（llm/工具语义/compaction/policy/memory recall）+ 记忆完整对齐 + Guardian + escalation + repeat-reminder + **派生索引**（`d8fefb4`）。
7. **当前总优先级：先把 daluo 做成一个「完整的 agent」**（用户 2026-09-11 明确）——即 agent 能力闭环完整、能真正日常使用。**2026-10-14 复核：该目标已达成**（`spec/agent-complete.md` = `closed`，8 项缺口全闭合）⇒ 下述「排低」一族的原理由到期，**此后按逐条触发条件排序**（Telemetry/Eval 十一条见 `TODO.md`）。
   - **排低（不是不做）**，待完整 agent 达成后再补：cron/schedule、web_search（需 provider）、Telemetry/Eval、plugin 体系、formatter/codemap、run_code、Safe Zone 完整化、Hook 14 事件表、TUI 完整面板/OpenAPI/Desktop/VS Code/ACP、**worktree 隔离工作区**（`git worktree` 已可由 bash 表达，无新权限面）、**ToolSearch 工具面搜索**（触发条件：工具面显著增大或出现「选错工具」；claudecode 有 `ToolSearchTool`）。
   - **最低优先级**（各有设计理由 + 触发条件，见对应 spec）：PTY/terminal 六件、apply_patch/notebook、codesearch、voice/realtime/code_mode/coordinator/github-pr、DB/双存储。（textLoop 原在此列，**2026-09-14 已落地**。）
   - 「完整 agent」的缺口清单见 `spec/agent-complete.md`（2026-09-11 实审产出）。

### B1 工具面缺项复核（2026-09-13，按真实使用频率，附可复现证据）

**审计 B1 的建议原文就是「按真实使用频率排序补，不必对齐全表」**——所以判据必须是频率证据，否则「不补」是不可证伪的。证据源是会话日志本身（append-only JSONL = 唯一真相），用 `node scripts/tool-usage.ts --sessions <dir>` 统计。

样本：**4 会话 / 4 条用户消息 / 300 次工具调用**（双仓选型 + daluo 自审，均为**只读分析型**任务；样本构成要一起读——它只能证「没用到」，不能单独证「以后用不到」）。

| 工具调用 | 次数 | 占比 |
|---|---|---|
| bash | 130 | 43% |
| read_file | 56 | 19% |
| glob | 45 | 15% |
| grep | 34 | 11% |
| task_output | 10 | 3% |
| goal / todo_write / web_fetch / workflow / write_file / multiedit / recall / edit / remember | 25 | 9% |

**审计六项逐条对账**：

| 缺项 | 处置 | 依据 |
|---|---|---|
| `web_search` | 维持不做（第三方 provider 路线） | spec/web-fetch.md 决策 1：**无 key 时建了只能自证是壳**。信号：裸 HTTP（curl/wget）**0** 次，包检索仅 2 次（`npm view`）→ 无需求证据。**决定（2026-09-13）**：后续切官方模型（服务端自带搜索）时按**模式 2**接（复用已有 key、零新增依赖） |
| `notebook` | 维持最低优先级 | 在册（与 apply_patch 同类） |
| `schedule/cron` | 维持排低 | 在册；且它是**产品壳**能力，不是会话内工具 |
| `REPL / run_code` | 维持排低 | 在册；bash 已能跑内联解释器，实测仅 1 次 → 无需求证据 |
| `worktree` | **补入册**（排低） | 两份清单此前都没收它；`git worktree` 已可由 bash 表达，无新权限面 |
| `ToolSearch` | **补入册**（排低） | 同上；触发条件：工具面显著增大或出现误选——实测 300 次调用、40+ 工具，**0 次选错工具** |

**结论：六项里没有一项有真实使用证据 → 本轮不新增任何工具**；真正被证据指出的是别的东西（见下）。另外把 `worktree`/`ToolSearch` 补进③上方的排低清单——此前两份清单都没收它们，留着就是下次审计再拎出来当「未登记缺项」。

**证据反而指出两处真实缺口（都已处理/记档）**：

1. **`glob` 无法表达排除项**（已修，见 spec/grep-glob.md）：模型 4 次绕开 glob 去 bash 手搓 `rg --files --glob **/* --glob !**/node_modules/**`，全部失败（`rg` 不在 bash 的 PATH 上——工具内部自解析，bash 里没有）。已加 `exclude` 参数（多项），带 3 条真实 rg 用例 + 变异验证。
2. **policy 对绝对路径 bash 的拒绝过粗**（记档，未改）：错误分类里 `权限拒绝：bash 命令试图逃逸工作目录（cd / 或绝对路径）` 出现 **6 次**，实际命令是 `cd /d/DesktopProjects/Nodejs && ls -la` 这类**合法**侦察（cwd 已在信任根内，只是写法是绝对路径）。模型自己改写成相对路径绕过了，故未升级为阻塞项——但「合法绝对路径被拒」是真实摩擦，改它要动 policy 的逃逸判据（需单独设计 + 用例），不在 B1 范围。
3. 顺带记档：`bash` 里 83/130 是**多命令检索流水线**（`echo` 标签 + `find|wc` + `git log` + `diff <(...)`），不是 grep/glob 能表达的单次检索——所以 bash 占 43% 是任务形态使然，**不是工具缺项**（这条能挡住「看到 bash 占比高就以为该补工具」的误判）。

判据工具已入库（`scripts/tool-usage.ts`，只读、`--json` 可取机器可读），下次复核直接重跑即可，不必重新发明口径。

> 每项：spec 先行（带 sirius 出处锚点 + 判据 + 自审）→ tdd → 真跑 → 从本清单移除。

---

## 演进：Telemetry/Eval 九条 + 降级项七条（`G8-01`…`G8-19`、`G9-12`/`13`/`32`/`33`/`34`/`35`/`39`，2026-10-14 第 124 批）

这一族在 `spec/compat-sirius.md` 的排低清单里登记已久（`G10-09` 那批也复核过）；本片把它们**逐条写清**
「为什么现在不做 + 等什么信号」，避免它们继续以「待办」的样子挂在账上。

### Telemetry（`G8-01`/`02`/`03`/`06`/`12`）

**共同裁定：不做（排低）** —— 本仓**没有遥测出口**（没有 OTLP client、没有 span、没有指标名），
而它要的全部是「**上游有、我们还没有**」的东西：OTLP 出口 + PII 分档 + 增量上报 + sha256 去重、
span 层级（run → step → generation → llm → tool）+ ALS 传播 + GenAI 语义约定、指标名/阈值/采样/导出格式/
查看位置、以及「默认关闭 + 隐私档位 + 企业保留控制」。**为什么现在不做**：①本仓的**可观测性已经在事件
日志里**（append-only JSONL = 唯一真相，`daluo log`/`/events`/轨迹视图都从它派生）——加一套遥测等于
**第二个真相源**，要连「两边不一致时信谁」一起设计；②遥测的价值在企业侧（跨机器、跨用户聚合），
而本仓今天的形态是**单机单操作员**。**触发条件**：真出现「要把多次 run 的耗时/失败率按天按模型汇总」
且**事件日志答不了**的实例 ⇒ 那时做**导出**（把事件日志转成 OTLP，单向、不引入第二真相），
并且**默认关闭 + PII 分档**必须同时落地（`G8-12` 的纪律在那时生效）。
**如实记**：`G8-12` 的「默认关闭」在今天**事实上成立**（没有遥测可开），但那是**偶然**不是设计 ——
真引入遥测时必须显式 default-off。

### Eval / Benchmark（`G8-14`/`15`/`18`/`19`）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G8-14` SWE-bench 评测工具链（脚本/worker 已入库，但无落盘结果） | **形态不同（本仓的评测骨架已在）**：`spec/eval-harness.md` + `packages/core/test/scripts/eval-harness.test.ts`（**内置用例集真跑会话**：transcript + usage + 落盘文件 + 越界被拒）—— 我们有「可跑、可断言、会红」的骨架，**没有** SWE-bench 那种大语料与容器 worker（语料不进仓、要真跑要下载镜像）。**触发条件**：真需要「与外部榜单可比」时 ⇒ 先定「语料从哪来、跑在哪、结果存哪」，再谈工具链 |
| `G8-15` benchmark 基建（executor/report/task-suite，仅 2 个冒烟任务集） | **形态不同**：同 `G8-14`（骨架在、语料与规模不在）。**触发条件**：同 `G8-14` |
| `G8-18` 标注即测试集（同一批标注既当 few-shot 也当 test case，产出 pass_rate） | **同 `G4-44`（同一件事的第二次记录）**：不做 —— 那是「标注 → prompt → 回归测试」三合一的产品工作流。**触发条件**：真出现「用户愿意手工标几十条来校准」的实例 |
| `G8-19` 失败样本落盘（7 文件 + 密钥脱敏；但语料本身不进公开仓） | **不做（语料不进仓是既定纪律）**：失败样本属于**用户数据**；本仓的对应物是**会话日志**（用户自己的机器上，天然带脱敏口径 `env-scrub`/`scrub`）。**触发条件**：真做评测产品时 ⇒ 那时定「样本从用户机器收集要不要显式同意」（不能默认上传） |

### 降级项七条（`G9-12`/`13`/`32`/`33`/`34`/`35`/`39`）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G9-12` IDE 契约层（app-server / ACP / bridge，含协议 crate 与生成式客户端） | **故意降级（P1）**：本仓的集成面是 **CLI + HTTP/SSE + MCP**（`G9-11` 已把 agent 当 MCP server 暴露）—— 要接 IDE 用 MCP 就够，不需要再造一套协议 + 生成式客户端。**触发条件**：真出现「IDE 需要 MCP 表达不了的能力（例如细粒度 diff 应用与光标上下文）」的实例 ⇒ 那时先看 MCP 的扩展点，再谈新协议 |
| `G9-13` IDE 插件本体（VS Code / JetBrains / Cursor / 专用插件） | **故意降级（P1）**：同 `G9-12`（协议面先行，插件是它的消费者）。**触发条件**：同上 |
| `G9-32` 定时任务 / connectors（消息平台）/ kanban 等外围产品面 | **排低（不做）**：cron/schedule 在排低清单里；connectors 要**平台 SDK + 凭证托管 + 事件循环**（另一条产品线）；kanban 是**视图**（本仓有任务板事件面，视图谁做都行）。**触发条件**：真出现「要让 agent 定时干活」或「在 IM 里对话」的实例 ⇒ 前者用系统 cron + `daluo run`（今天就能做，不需要内建调度器） |
| `G9-33` 沙箱即服务（agent 会话跑远端进程，客户端只拿事件流） | **故意降级（P2）**：整体属**新架构**（远端执行 + 事件流 + 生命周期），与 `G5-14`（远端执行）同源。**触发条件**：同 `G5-14` —— 真要把一次 run 放到别的机器上，先定凭证/日志归属/沙箱边界三件 |
| `G9-34` 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流 + 后端只监听内部端口） | **故意降级（P2）**：本仓的 serve 是**本机 loopback + launch token**（信任围栏就在这一层），没有「对外暴露」这个形态 —— 反代与边缘鉴权是为**多用户托管**准备的。**触发条件**：真做托管/多租户（与 `G9-43` 同源）⇒ 那时一起做（反代 + 口令通道 + 后端只听内网 + 多租户 token） |
| `G9-35` 「以后端自报端口为准」的反代（上游会静默换端口） | **故意降级（P2）**：同 `G9-34`（本仓端口由调用方显式给，`DALUO_PORT` / `serve` 的返回值可读，**没有**「后端自己换端口客户端不知道」这个形态）。**触发条件**：同上 |
| `G9-39` 沙箱创建 / 复用 / 就绪三态状态机（30s 超时、5 次重连） | **故意降级（P2）**：本仓的「沙箱」**不是一个远端服务**（是进程内的 seatbelt/unshare/bwrap 包裹 + 探针），没有「创建/复用/就绪」三态要管。**触发条件**：真做「沙箱即服务」（`G9-33`）⇒ 那时才需要这套状态机 |

