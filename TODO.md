# 大罗 TODO

> **本文件只放活跃项**（2026-09-23 重排：此前 7339 行里约 5200 行是带日期的落地记录，检索成本高）。
> 历史落地/回绿记录 —— 包括每片的「做了什么 / 判据 / 变异 / 边界」——**按月归档**在
> [`TODO-archive/2026-09.md`](TODO-archive/2026-09.md)；`已完成（commit 索引）` 在
> [`TODO-archive/completed-index.md`](TODO-archive/completed-index.md)。
> **新落一片的记录写进 `TODO-archive/<当月>.md`**，不再往本文件尾巴堆（本文件是待办，不是决策日志）。
> 找「某件事当初为什么这么做」→ 按主题 grep `spec/`，或按日期 grep 归档。

**本文件的活跃区**：

- `## 待办（新功能）` —— 产品/agent 能力缺口（含 Agent Teams / Council / 工具对齐等）
- `## 待办（重构欠账）` · `## 待办（回炉工程）` · `## 待办（LLM transport 缺口）` —— 工程收敛
- `## 待办（对齐 dsh 的未闭环项）` —— 从已归档的「对齐 dsh Web 端」规划里抽出的 5 条仍未闭环项
- `## 安全边界横向实读（2026-09-22）` · `## 自审追加差距（2026-09-21）` —— 两处**仍开着**的差距清单
  （S 批 / G1-04 自审后续，已在 `spec/agent-parity-roadmap.md` 登记）
- `## 对标其它 agent 产品：全量差距与待办（485 条）` —— 路线图的**底层清单**（G1–G10 主题视图 + 优先级视图）
- `## 开发纪律备忘`

## 待办（新功能）

### 若存（RuoCun）对比吸收（2026-11-19，研究见 `.scratch/ruocun-research/README.md`）

> 口径：只吸收**设计取舍与判据**，不搬运若存（Python）代码；每项按 `CLAUDE.md`「spec 先行 + TDD + TODO 即更新」独立 commit。
> 勾选时回填 commit + 验收结论（写本条内联或 `TODO-archive/done-evidence.md`）。**本清单按执行顺序排**（编号沿用研究 README §4，便于回溯），自上而下做，P0 做完再动 P1。
> 研究里另有「大罗不该学」的口径（SQLite 当真相 / while 分支 / 外部 hook 第二套 DI / 复制源码快照等），执行时不得越线。

#### 已就地处理（2026-11-19）

- [x] **吸收-0 文档漂移三处** —— `spec/tools.md` 沙箱状态行（「真实执行不沙箱」已过时）、`spec/agent-runner.md` 多轮编排指针（v1 语态）、`vitest.config.ts` 测试文件计数注释（478 已漂成 585 ⇒ 不写数字）。commit `1875400f`。

#### P0（10 条，按执行顺序）

- [x] **吸收-P0-8 危险命令模式表**（S / 安全，最便宜的一块）—— 2026-11-19 落地
  - 学：若存 20 条带中文理由的危险命令模式（`RuoCun src/ruocun/permissions/bash_safety.py:21-79`）；本仓按「结构能判走 argv、结构判不了走原文」重写，**处置分 ask/deny**（ask 不可会话记忆 + critical 档）。
  - 落点：新增 `packages/core/src/agent/danger-patterns.ts`（19 条模式表 + 纯函数）；`policy.ts` 在 DSL deny 之后、其余处置之前接线；`DEFAULT_FORBIDDEN_RULES` 补 `chown -R` 硬拒 + 三条规则补 `reason`（`BashRule.reason` 可选字段，零迁移）；`spec/policy.md` 演进节。
  - 验证：`packages/core/test/agent/danger-patterns.test.ts` 29 例（表双向穷尽 / 每条 1 正例 1 反例 / 包装链·`bash -c`·`$( )`·引号不误伤）、`policy.test.ts` 89 例（含「allow 规则撬不动危险模式」与 critical 选项断言）全绿；`spec/policy.md` 已同 commit 同步。

- [x] **吸收-P0-9 装包 e2e + 证据凭证探针** —— 2026-11-19 落地
  - 学：若存测「装出来的 wheel」，且工程命令输出出现父进程凭证即 exit 90 且不落盘（`RuoCun docs/development.md:23-30`、`tools/run.py:68-87`）。
  - 落点：`scripts/verify-install.ts` 加 `--smoke`（`--version` 对 tarball 版本 / 隔离 HOME 下 `doctor` / 脚本化会话：真 CLI + mock LLM 独立进程 + 断言日志含 `message/user|assistant`）；`verify:install` 传 `--smoke`（`release:verify` 已串）；新增 `scripts/check-evidence-secrets.ts`（扫 TODO/归档/postmortem/.scratch 的凭证，含环境真实 key 逐字匹配、输出打码、exit 0/1/2），注册进 `gate-registry` + `check` 链（`MIN_注册表` 14→15）；新增 `release-verify-chain.test.ts` 钉链。
  - 验证：`node scripts/verify-install.ts --smoke` 真跑通过（打包→仓库外装→版本/doctor/脚本化会话/日志落盘）；新增闸红/绿/失效三档实测 1/0/2；`check:gates` 已核 15 个闸（新闸夹具注入违规 ⇒ 1、不注入 ⇒ 0）；`release-verify-chain.test.ts` 3 例绿；`spec/engineering-skeleton.md` + `spec/gate-red-proof.md` 同 commit 同步。
  - 顺带修：`check:completeness` 的 TS scanner 在模板字面量 `${…}` 后失步（闭合反引号被当新模板 ⇒ 后面整段源码被吞、注释扫描失效）；补 `reScanTemplateToken` + 两条自检，红证明见 commit。

- [x] **吸收-P0-10 文档可发现性 + 引用闸** —— 2026-11-19 落地
  - 学：若存 README 首屏 7 徽章全链口径；大罗自查 README 0 次提 docs、docs↔spec 零链接（`.scratch/ruocun-research/06-course-docs.md`）。
  - 落点：`README.md` 新增「源码解读（docs/）」段（站点入口 + 5 章 + `spec/` + 闸承诺）；`docs/index.html` 与 5 个章节页把所有 `spec/*.md` 从纯文本包成 `<a>`（占位示例 `spec/xxx.md` 豁免）；`scripts/check-docs-site.ts` 加第 7 类（`checkSpecLinks`）与第 8 类（`checkReadmeLinked`）+ 自检两条；`check:site` 夹具补拷 `spec/`（让 `../spec/…` 在夹具里可解析）；新增 `spec/docs-site.md` 记站点契约与发布边界。
  - 判据：删任一 spec ⇒ 第 3 类「链接不存在」红；README 去掉 `docs/index.html` ⇒ 第 8 类红；裸 `<code>spec/x.md</code>` ⇒ 第 7 类红。

- [x] **吸收-P0-1 副作用前落 `tool/intent` 事件，恢复时分两码**（M / **契约变更**）—— 2026-11-19 落地
  - 学：若存副作用工具先写 intent（脱敏参数摘要 + 审批引用 + policy 版本）再调 handler，恢复时 intent 有无即「未执行 / 已部分执行」——`RuoCun src/ruocun/tools/tool_batch.py:226`、`src/ruocun/session/recovery.py:66-70`。
  - 落点：`ToolIntentSchema`（定义在 `session/event/schema-assistant.ts`，`schema.ts` 联合登记 + re-export；词汇表冻结 45→46）；`agent/tool-dispatch.ts` 的 `executeCall` 加 `onIntent`，在 pre-execute/权限/文件门之后、`tool.run` 之前写（与工具 annotate **共用同一条串行链**，防 seq 撞号）；`session/fold.ts` 投影 `toolCalls.get(id).intent`；`session/recovery.ts` 分 `tool-outcome-unknown` / `tool-not-started` 两码，报告与中断提示按两码分组；`spec/session-event.md` + `spec/session-lifecycle.md` 同 commit 同步。
  - 验证：`recovery.test.ts` 13 例（无意图/有意图/混合/幂等/重放同态）+ `tool-loop.test.ts`「意图先于批边界与结果、摘要 = sha256、不落原参数」+ 词汇表冻结 46 例 + core 3687 例全绿；`plan.test.ts` 24 例（同批 goal+todo 并发 annotate 不撞 seq）；cli+server 2026 例全绿。

- [x] **吸收-P0-2 未知副作用未处置前拒推进**（M / 依赖 P0-1）—— 2026-11-19 落地
  - 学：若存结果未确认让会话 `blocked`，拒提交新上下文 / 拒新工具意图，把「要不要重试」交给人——`RuoCun src/ruocun/session/conversation.py:447-448`。
  - 落点：`session/recovery.ts` 新增纯读 `pendingUnknownOutcomes`（悬空 + 有 `tool/intent`）+ `unknownOutcomeRefusal` 指引；`agent/runner.ts` 在 `closeInterruptedTurn` **之前**设推进闸（非空且 `RunInput.resolveUnknownOutcome !== true` ⇒ 一个事件都不写、返回 `stopReason:'unknown-outcome'`）；`run-output.ts` 加该 stopReason、`cli/errors.ts` 穷尽表补 `EXIT.error`；`--resolve-unknown` 接通 run/chat/tui（chat 走 `ChatLoopOptions`、tui 走 `Session.resolveUnknownOutcome`）；spec/session-lifecycle.md + spec/b1-cli.md + README 同步。
  - 验证：core `interrupted-resume.test.ts` 5 例（拒绝时日志零新增 / 确认后闭合为 `tool-outcome-unknown` 并跑完 / 无意图不受影响）；CLI e2e 2 例真子进程（默认 exit 1 + 指引 + **日志字节不变**；`--resolve-unknown` exit 0 且日志出现结果 code）；core 全量 + cli 全量绿、typecheck 0 错。

- [x] **吸收-P0-4 分级回收：先裁历史工具结果再摘要** —— 2026-11-19 落地
  - 学：若存 >8k 字符 tool result 留头 4k + 尾 1k + 归档指针，裁完低于阈值就不发摘要——`RuoCun src/ruocun/agent/compact.py:127-176`、`:201`、`:217-218`。
  - 落点：新事件 `compaction/prune`（schema-assistant + 联合 + 词汇表 46→47）；`session/prune-tools.ts`（候选/保护最近一轮/`reclaim-gate` 地板/`force`）；`session/fold-prune.ts` 投影挂 `clipped`；`agent/to-llm.ts` `clipToolResultText`（头+尾+标记，原文不动）；`compactSession` 先裁剪、提交即本轮不摘要；`contextAnchorTokens` 遇 prune 作废锚点；spec/compaction.md + spec/session-event.md 同步。
  - 判据：30k 旧 tool result ⇒ summarize **零调用**、投影 token 显著降、reclaim 闸仍过；裁剪拒绝（回收 < 地板）**零事件**；旧日志零迁移（无 prune ⇒ 投影逐字不变）。

- [x] **吸收-P0-3 自动压缩缺省走语义摘要**（规则摘要退为降级）—— 2026-11-19 落地
  - 学：若存缺省 LLM 摘要（`RuoCun src/ruocun/agent/context_runtime.py` 的 `_summarize`）；大罗原先缺省 800 字规则、要 env 才开 LLM。
  - 落点：`session/context-budget.ts` 的 `llmSummaryFromEnv` 缺省 true + 注释改判（三条依据：质量 / `compaction/summary.usage` 已进 side-call 账 / `MAX_COMPACTIONS`+reclaim 闸给频率上界）；`settings-schema.ts` 说明 + `schema/settings.schema.json` 重生成；`settings.ts`、`scripts/config-registry.ts`（去掉「默认关的子系统」标记）、`scripts/optin-registry.ts`（销账）同步；降级路径保持（失败/空/放不下 ⇒ `rule-degraded` + `[压缩] 摘要降级` 出声）；opt-out = `DALUO_SESSION_LLM_SUMMARY=0` 或设置 `compaction.llmSummary: off`；`spec/compaction.md` 演进节 + `spec/context-recall-benchmark.md` 行列同步。
  - 验证：`context-budget.test.ts`（缺省开 / `=0` 退开 / 非法 fail loud）；`continue.test.ts`「摘要来源跟着产品旋钮走」真跑两遍（缺省 ⇒ `compaction/summary.summarySource='llm'`，`=0` ⇒ `rule`）；`session-setup`/`serve`/`mcp-agent`/`compact-settings` 各入口默认值逐字段钉住（全改判）；TUI `/context` 面板缺省显示「LLM 摘要」；core+cli+server+team+memory **6254** 例全绿；check:config / schema 生成物一致。

- [x] **吸收-P0-5 折叠区间可寻址回查** —— 2026-11-19 落地
  - 学：若存摘要/裁剪消息内嵌归档 ID，可按 ID 分页取回原文——`RuoCun src/ruocun/session/archive.py:344-400`、`src/ruocun/tools/archive_read.py:13-37`。本仓按事件日志模型重写为「检索拿 file#seq → 按 seq 读回原文」。
  - 落点：`session/search.ts` 的 `extractDocs` 收 **tool/result 正文**（`SEARCH_TOOL_RESULT_MAX_CHARS` 与单条结果预算同量级，中段证据不被头截断搜丢）+ `Doc.role` 增 `'tool'`；新增 `agent/tools/session-read.ts`（`session_read`：按 from_seq/to_seq 读原始事件，目录构造注入 + 只收文件名，分页/预算/单条超预算如实截断，末行残行告知）；`names.ts` + assembly + runner 注册（runner 注入 currentFile=本会话）；`summary-mark.foldedNote` 与 `to-llm.clipToolResultText` 都点名 SESSION_SEARCH → SESSION_READ（把「原文还在」变成可执行）；corruption-policy 注册表登记新读点（37→38）；`spec/session-search.md` + `spec/compaction.md` + `spec/eval-harness.md` 基线同步。
  - 验证：`compaction-recall.test.ts` 4 例（裁掉 → 搜不到暗号 → `session_search` 命中 role=tool/seq → `session_read` 取回事件与日志真相**深比较相等**；工具描述/边界行指路；真压缩边界行含 session_read）；`session-read.test.ts` 7 例（逐字相同 / 路径穿越拒 / 空区间 / 续读点 / 单条超预算截断 / 非法参数）；`search.test.ts` +3 例（工具输出可检索、两条召回路径一致、工具输出带 file#seq）；server `/search` 旧口径判据改判（工具输出参与、思维链仍不参与）；core 3715 + cli/server/team/memory 2546 例全绿；eval 提示规模 2250→2300（工具面 +1 定义，实测 2270）、corruption 注册表 38 条。

- [x] **吸收-P0-6 记忆维护：合并 + 留存 GC**（大罗现为零）—— 2026-11-19 落地
  - 学：若存按域阈值合并、留存分 + superseded 过期 + provisional 清理（`RuoCun src/ruocun/memory/consolidate.py`、`gc.py`）。本仓不请模型，用确定性规则做同一件事。
  - 落点：新增 `packages/memory/src/maintenance.ts`（纯规划 `planMemoryMaintenance` + 应用 `applyMemoryMaintenance`）：合并 = 同命名空间（key 第一段）的**机器记忆**折叠到语义时间最新一条（`forget(reason:'consolidated', supersededBy)`）；留存 GC = 机器记忆里「age ≥ 90 天 **且** confidence ≤ 0.5」（双门槛；留存分只解释不判阈）；**人工记忆永不被自动合并/清退**、只封口不删正文；契约 `MemoryInvalidationReason` 增 `consolidated`/`retention`（旧日志零迁移）。CLI 新 `daluo memory maintain [--apply] [--global|--project] [--min-age-days] [--max-confidence] [--json]`（缺省干跑）；`daluo gc` 只**报告**维护计划并指路（不借 `--apply` 改记忆）；`spec/a4-memory.md` + `spec/session-gc.md` + README 命令块同步。
  - 验证：memory `maintenance.test.ts` 13 例（命名空间/人工豁免/双判据/策略覆盖/确定性/幂等/重放同态/失败逐条收集）；CLI `memory-maintain.test.ts` 6 例（干跑**零字节写入** / `--apply` 只追加 2 条 invalidate 且正文可历史回看、重规划为空 / `--json` / 用法错 / `gc --apply` 不改记忆）；memory+cli+core 4529 例全绿；typecheck 0 错。

- [x] **吸收-P0-7 自动沉淀加证据结构 + 引用校验** —— 2026-11-19 落地
  - 学：若存每条经验必须给「适用条件 / 做法 / 证据」、quote 必须是证据原文连续子串（`RuoCun src/ruocun/agent/controlled_learning.py:306-357`）；写前绑定源码版本哈希**本片不做**（边界与触发条件写进 spec）。
  - 落点：新增 `packages/memory/src/evidence.ts`（`buildEvidencePack` 编号证据 = 用户原话 + 工具输出，排除动态上下文块/助手发言；`verifyEvidence` 逐字连续子串 + 8–240 字 + ≤3 条 + user/feedback 必须引用户）；`auto-memory.ts` prompt 给证据包并要求 `condition`+`evidence`，写前校验、不合格摘掉并进 `memory/extract.rejected`；`essence-gate.ts` 结构硬闸补 condition/证据；`memory/write` + `MemoryFact` 增可选 `condition/evidence`（零迁移）并经 boundary 入库；spec/a4-memory.md 演进节同步。
  - 判据：伪造 quote 被拒且 reject reason 落 `memory/extract`；无 condition 的 admit 降级 reject；用户类只引工具输出被拒；condition/evidence 随记忆入库且 restore 同态；既有记忆测试零回归（fixture 全部改判为带结构字段）。

#### P1（17 项，按维度；P0 全部完成后动）

- [x] **吸收 P1-a 副作用串行 + 前批失败即跳过后续副作用**（01 维）—— 2026-11-19 落地：只读仍有界并行；副作用（写/编辑/命令）按 `calls` 顺序串行；本批任一 **shell** 失败 ⇒ 后续副作用回 `{code:'skipped-prior-failure'}` 不执行（写/编辑失败不连坐）；`tool/batch` 增可选 `skipped`。验证：parallel-tools 三例（只读峰值>1 / 副作用峰值=1 且顺序 / `[bash(失败),write_file]` ⇒ skipped + 文件未生成 + batch.skipped=1 / 写失败不连坐）、limits 测试改用只读工具、TUI 真 pty 串行硬证据 ≥7s。
- [x] **吸收 P1-b 子代理「前台→后台」交接**（01 维）—— 2026-11-19 落地：前台子代理信号链改为「看门狗 + 交接控制器」（不再合并父信号）；父级中断 ⇒ `AsyncAgentRegistry.adoptInFlight` 接管在飞 run，返回 `已转后台 task=subagent:<id>`，之后 task_list 可查最终 reply / stop 可停；交接受后台并发上限约束（满了真中止并如实说）；交接不写 `subagent/report`（跨 run 写日志会撞 seq）。验证：`subagent-handoff.test.ts` 7 例（adopt 完成/stop/容量/重复 id；工具路径中断 ⇒ agentId + 子信号未被 abort + 完成可查 + 只写 start；满槽 ⇒ 真中止；无中断行为不变）。
- [x] **吸收 P1-c 子代理续跑前校验身份摘要**（01 维）—— 2026-11-19 落地：新增 `agent/subagent-identity.ts`（cwd + 工具面排序的 sha256 摘要）；`subagent/start` 增可选 `identity`（审计/回放，旧日志零迁移）+ 后台任务记身份；`subagent_send` 续跑前比对装配方给的当前身份，不一致 ⇒ 结构化拒绝（直说 cwd/工具面变化）且**在 runSubagent 之前返回**（子日志零新增事件）；旧任务无身份跳过比对。边界：角色/隔离 worktree 子代理续跑会被如实拒绝（不重建角色/工作树）。验证：`subagent-identity.test.ts` 8 例（摘要确定性/顺序无关/cwd 归一；契约带身份与旧形态均可 parse、坏 digest 拒；spawn 落身份到事件+任务；一致续跑；cwd 变拒且 runSubagent 未调用；工具面变拒；旧任务跳过）。
- [x] **吸收 P1-d 压缩阈值纳入静态 system + 工具面开销**（02 维）—— 2026-11-19 落地：`ContextAccount` 增 `overheadTokens` + `promptTokens`（= 历史 + 静态 system + 工具定义估算，同一估算器）；`request-step` 的压缩触发与临界预警改比 `promptTokens`（`context/report.historyTokens` 仍是历史口径，issue #43 不受影响）。代价（写进 spec）：工具面大的会话更早触发压缩，reclaim 闸 + 冷却继续兜底。验证：`context-budget.test.ts` 单测（promptTokens 恒等于 tokens+overhead、开销变大只推高 promptTokens）；`compact-overhead.test.ts` 三例（大 coreSystem ⇒ 真压缩；同历史 + 小开销 ⇒ 不压缩；大工具 schema ⇒ 压缩）；prefix-cache 阈值算式按新口径重定。
- [x] **吸收 P1-e 保留窗口内超长 tool result 也做头尾裁剪**（02 维）—— 2026-11-19 落地：`pruneCandidates` 增 `protectLatest`（缺省 true 保持 P0-4 语义；false 连最近一条 assistant 的调用一起进候选）；`compactSession` 两阶段——第一阶段保护当前这一步，没提交就再来一轮 `protectLatest:false` 把保留窗口里的超长结果裁成头 4k+尾 1k+可回查标记（tool-call/result 配对不变 ⇒ 协议自证仍过；细节走 `session_read`）；够用就不摘要、reclaim 闸照旧。验证：`compaction-prune.test.ts` 新增 2 例（protectLatest 两档隔离；40k 在当前这一步 ⇒ 第二阶段提交、投影降 ≥30k、summarize 零调用、配对完整）＋真跑一轮（AgentRunner 协议自证过且 context/report 在）；G1-53 E2E 改用 8k（<裁剪地板）隔离 keepTokens 逻辑；core+cli+server 5781 例全绿。
- [x] **吸收 P1-f 沉淀前的成本闸 + 每进程分析上限**（03 维）—— 2026-11-19 落地：新增 `packages/memory/src/learning-signal.ts`（确定性证据预判：用户纠错/偏好线索、`verify/verdict`、工具失败；动态上下文块与助手发言不算；固定优先级）；`boundary.ts` 先判证据再决定发不发、零成本跳过写 `memory/extract.gate=no-evidence`；每进程分析上限缺省 6（闭包内计数器，只计真发 LLM 的分析，超限写 `gate=analysis-limit`）。契约：`memory/extract` 增可选 `gate` 字段（旧日志零迁移）。验证：`learning-gate.test.ts` 9 例（纯函数五面 + 边界：无证据 0 次调用/纠错放行/工具失败与验证放行/上限 2 ⇒ 第 3 次拒绝且 detail 带上限/跳过不占额度/缺省 6）；既有 auto-memory、用户依据、授权、心跳、TUI 判据 fixture 补「记住：」线索以继续覆盖真发提取路径；memory+core+cli+server 5985 例全绿。
- [x] **吸收 P1-g 召回命中计数与时间衰减进排序**（03 维，双方都缺）—— 2026-11-19 落地：记忆日志增 `memory/hit` 事件（`{keys[], hitAt?}`，批量去重 ≤64）+ `MemoryFact` 增可选 `hits/lastHitAt`（fold 对幽灵 key 跳过；旧日志零迁移）；`MemoryLog.recordHits` 走既有 chain+锁；写入口两条——`recall` 工具（模型真看到的）与自动召回注入面（`recordMemoryHits`，只记 fresh 注入、跨轮不重复、装配闭包吞错）；排序 `base × confidence × (1 + log1p(hits)×0.5 + exp(-ln2·距今/45))`，`base=0` 不进结果，`{now}` 可注入。验证：`hits.test.ts` 7 例（重放同值/幽灵 key 跳过/零迁移/判据「30 天未命中+低置信排在 7 天内命中后」/衰减单调与半衰期/recall 记账）；`memory-hits-injection.test.ts` 5 例（注入即记账/去重/记账炸了不影响注入/装配转发与吞错/旧装配零回归）；memory+core+cli+server 5997 例全绿。另：memory.ts 顶 800 行红线 ⇒ 召回/排序拆 `recall.ts`（含 boost/isCurrentFact/personaVisible）、来源/准入闸拆 `admission.ts`，均从 memory.ts re-export 保持 API 不变。
- [x] **吸收 P1-h win32 沙箱缺口运行时可见 + REQUIRE 判据**（04 维）—— 2026-11-19 落地：win32 的 `sandboxAvailability()` 说明点明「无 OS 隔离」；`bareRunCaveat`（policy ask 文案）在无后端时原样带「无 OS 隔离（仅 policy 层约束）」+ 平台 detail + 「无约束方式执行」，且 `availability` 可注入（判据直接喂 win32 形状）；bash 结果三支共用 `[未在 OS 沙箱内执行——…]`（已有，本轮确证）；doctor sandbox 项 none ⇒ warn 引用同一句；`DALUO_REQUIRE_SANDBOX=1` fail-closed 门（bash/terminal 拒绝 + 出口）沿用既有实现与判据。边界：**不实现 Windows 后端**（平台约束，受限令牌需提权/AppContainer 跑不了用户工具链），只做可见性与判据；不学若存「固定版本外部 CLI + SHA256 当沙箱底座」（参考不是依赖）。验证：`sandbox-availability.test.ts` win32 断言含「无 OS 隔离」；`policy.test.ts` 新增 win32 字面判据（ask 文案三要素 + 未请求沙箱不打扰）；`sandbox-cloud.test.ts` REQUIRE 六例、`doctor.test.ts` warn 例全绿；core+cli 相关套件 123 例绿。
- [x] **吸收 P1-i 过宽 allow 规则降 ask**（04 维）—— 2026-11-19 落地：`permission-rules.ts` 增 `过宽放行原因`（shell/终端/写工具无 prefix ⇒ 整个工具免问；shell prefix 只有程序名且属解释器/shell/包管理器/提权包装/构建工具清单 ⇒ 一切用法；`<pm> run/exec/dlx` ⇒ 任意脚本；解释器带 `-c/-e` 类选项 ⇒ 任意代码）；`policy.ts` 的 `问()` 放行分支改为「命中 allow 但过宽 ⇒ 降 ask」，问题里写清过宽原因与怎么改窄；deny 不判宽度、只读工具无 prefix 不判。边界（写进 spec）：名单保守、漏判危险方向、误判只多问一句。验证：`permission-rules.test.ts` 过宽识别 4 例 + `policy.test.ts` 降 ask 3 例（无 prefix ⇒ ask 且文案含过宽/改窄；`prefix:'npm'` ⇒ ask；`prefix:'npm test'` ⇒ 真放行；deny 仍拒）；core+cli+server 5794 例全绿。
- [x] **吸收 P1-j Hook 加 SessionStart/End 与幂等回执**（04 维）—— 2026-11-19 落地：事件面扩到 4 类（Pre/PostToolUse + SessionStart/SessionEnd；SessionStart 每会话一次、恢复不重放；SessionEnd 按 run seed 幂等；SessionStart 的 additional_context 注入 context/injected）；幂等回执落新会话事件 `hook/exec`（intent→done+digest，ignorable 不进投影），hookId = sha256(sessionId+事件+命令指纹+工具身份+seed)，三态：done 跳过、intent（结果未知）**不重跑**（open 放过/closed 拦下）、undefined 正常跑；回执桥从事件日志扫（跨进程/恢复成立），tool-dispatch 每批共享经 `ToolPreExecution.receipts` 传递。契约：词汇表 47→48 + 变更账；`spec/external-hooks.md`/`spec/session-event.md` 演进节。验证：`session-hooks.test.ts` 7 例（hookId 确定性；Pre 首次副作用 1 次 + intent/done+digest、重跑仍 1 次；restore 后仍认得出；只有 intent ⇒ 不重跑 open/closed 两路；SessionStart 每会话一次 + 契约枚举同集；SessionEnd 按 seed；runner 真跑两轮 SessionStart 1 次/SessionEnd 每 run 各一次）；core hooks+agent+session 2871 例全绿。
- [x] **吸收 P1-k bash 破坏性操作执行前快照/备份**（04 维）—— 2026-11-19 落地：新增 `workspace/bash-backup.ts`（`命令里的数据库文件` 词法提取 `.sqlite/.sqlite3/.db/.duckdb`；`backupBeforeBash` 只备份工作区内已存在的普通文件到 `<file>.daluo-backup`，旧备份不覆盖、超 256MB 跳过、失败/超限**出声不阻断**）；`bashTool` 在 spawn 前接线，说明行追加进成功/否定退出码/失败/超时转后台四支与后台任务回执；新增 `spec/tool-backup.md`（契约 + 边界：词法提取非 shell 解析、快照在沙箱外、无新旋钮）。验证：`bash-backup.test.ts` 7 例（词法提取/备份内容逐字相同且点名路径/旧备份不覆盖/工作区外与不存在不备份/不可写目录失败出声/真跑 `sqlite3 app.db "delete …"` ⇒ 快照存在且结果点名路径（sqlite3 缺失也不丢快照）/无 db 文件不加噪声）；core workspace 套件全绿。
- [x] **吸收 P1-l 权限裁决统计（询问率排序）**（04 维）—— 2026-11-19 落地：新增 `session/permission-stats.ts`（纯派生 `permissionStats`：calls=tool-call 块数 / asks=kind=permission 且带 toolName / denies=allow:false·deny 按钮·timeout·abandoned / askRate=asks÷calls；排序询问率→询问数→工具名；`permissionSuggestion` 给可行动建议）+ `daluo auth stats [--limit N] [--project] [--json]`（扫最近 N 份会话日志聚合，只读派生、不写状态）；auth 帮助/README 同步。验证：`permission-stats.test.ts` 4 例（5 ask/1 deny ⇒ bash calls=6 asks=5 denies=1 askRate=83.3% 且排第一；deny 按钮/timeout/abandoned 都算拒绝；无 toolName 与 kind=question 不进统计；空流）+ `auth-stats.test.ts` 3 例（文本含询问率与建议 / --json 结构 / 坏参数 exit 42 与无日志如实说没有）；core+cli 相关套件全绿。
- [x] **吸收 P1-m 工程命令用合成 HOME 隔离用户配置**（05 维）—— 2026-11-19 落地：`scripts/npm-run.ts` 新增 `engineeringEnv`（cleanEnv 之上把 HOME/USERPROFILE/XDG_*/TMP 全部指向新建临时根，TMP 真建、不改 process.env）；`verify-install` 装包冒烟改用它；评测本地执行器的 `隔离用户配置` 从只设 XDG_CONFIG_HOME 升级为**完整合成 HOME**（凭证只读复制、写回只落合成目录、跑完整棵删除）；`--real` 前置判定保持「env 三键齐 或 真实 config 存在」⇒ 删掉真实配置后凭 env 仍能跑通。验证：`engineering-env.test.ts` 3 例（HOME/XDG/TMP 在临时根且不动 process.env；子进程写配置落合成目录、**真实 ~/.config/daluo mtime/存在性不变**；本地执行器隔离给完整合成 HOME 且清()删整棵树）；`spec/engineering-skeleton.md` 演进节 + `spec/eval-harness.md` 接口注释同步。
- [x] **吸收 P1-n lint / format 入闸**（05 维，大罗自认缺）—— 2026-11-19 落地：新增 `scripts/check-lint.ts`（TS AST + 文本六条规则：no-var / no-explicit-any / no-unused-local / 行尾空白 / tab 缩进 / 缺尾换行；受检面 packages/*/src + scripts，排除 vendored/web/generated/d.ts/test；MIN_文件=400；根=cwd 便于夹具注入）+ `scripts/lint-baseline.json` 基线棘轮（按 文件×规则 计数，只报新增；`--write-baseline` 收敛；退出码 0/1/2）；接进 `check` 链（check:lint，在 check:gates 前）并在 `gate-registry` 登记（MIN_注册表 15→16）；新增 `spec/lint-gate.md`。**红证明**：夹具 400 干净文件 + `var x: any`/`const unused = 1` ⇒ exit 1 且点名 bad.ts:1 no-var/no-explicit-any/no-unused-local、bad.ts:2 no-unused-local（check-gates 每次全量重跑合法/违规两侧）；合法样本 exit 0。验证：`lint-gate.test.ts` 6 例（AST 三规则 / format 三规则 / 基线只挡新增+过期提示 / 真跑 exit 1 点名 / 干净 exit 0 / 受检面不足 exit 2 + 基线写入后棘轮红）；`check:gates` 16 闸三向穷尽绿；`npm run check` 全绿。
- [x] **吸收 P1-o 外部 benchmark 结果仓内归档 + 口径字段**（05 维）—— 2026-11-19 落地：新增 `scripts/eval/archive.ts`（格式 `daluo-benchmark-v1`：format/suite/model/trials/timeoutMs/generatedAt + 逐题 case·ok·score；`archiveFieldProblems` 闸与读侧共用一份口径判据）+ `run-evals --archive/--trials/--timeout-ms/--model`（脚本模式强制 model=scripted；真模式缺模型拒绝写）+ `npm run eval:archive`（离线基线）+ `docs/benchmark/README.md`（字段表/复现命令/「自测≠官方榜」/现有归档表）+ 已提交 `docs/benchmark/results/core-scripted.json`；新增 `check:benchmark` 闸（缺 format/suite/model/trials/timeoutMs/generatedAt/逐题字段 ⇒ exit 1 点名；归档<1 或缺 README ⇒ exit 2），接进 check 链并在 gate-registry 登记（MIN_注册表 16→17）。验证：`benchmark-archive.test.ts` 4 例（buildArchive score 派生/口径逐字段点名/闸 0·1·2 三态/run-evals --archive 真接线脚本模式产出 model=scripted、trials=2、timeout=5000、逐题字段齐）；`spec/eval-harness.md` 演进节同步。
- [x] **吸收 P1-p 每章补「带走要点 + 3 道折叠自测题」**（06 维）—— 2026-11-19 落地：5 章各补 `<section class="takeaways">`（每章 4 条带走要点）+ 3 道 `<details class="quiz">` 折叠自测（summary 问题 + p 参考答案，零 JS）+ TOC 入口 + `docs/assets/style.css` 的 takeaways/quiz 样式；新增 `scripts/docs-site-chapters.ts`（每章 ≥3 要点、≥3 折叠题、每题须有 summary 与答案；纯函数 + 闸内自检），接为 `check:site` 第九类检查（`check-docs-site.ts` 顶 ceiling，实现在新文件、import 经 refs 合并，体积 828/831）；`spec/docs-site.md` 演进节。**红证明**：夹具站点删掉第 1 章 takeaways 段 ⇒ `check:site` exit 1 并报「章节缺带走要点」。验证：`docs-chapters.test.ts` 3 例（纯函数六形态 / 真仓 5 章逐章 ≥3 要点+≥3 题 5/5 通过 / 夹具删段 exit 1）。
- [x] **吸收 P1-q 数字必带口径锚点**（06 维）—— 2026-11-19 落地：新增 `scripts/check-readme-anchors.ts`（识别 README 带单位数字声明；同一行/紧邻非声明行内必须有五类锚点之一：`npm run`/`node`/裸文件/`文件:行`/shell；锚点目标真存在才绿；例外表 `scripts/readme-number-exceptions.json` 逐条带 reason；`--run` 对白名单脚本真跑；MIN_声明数=3）+ README「## 数字与口径」一节（主要锚点与复算命令，体积/章节数补复算方式）+ `check:readme` 进 check 链并登记 gate-registry（MIN_注册表 17→18）+ `spec/eval-harness.md` 演进节。**红证明**：夹具三条声明中最后一条去掉锚点 ⇒ exit 1 点名「没有口径锚点」；锚点文件不存在 ⇒ exit 1；声明数不足 ⇒ exit 2。**抽查 3 条**：`node scripts/check-readme-anchors.ts --run` 真跑 `npm run check:benchmark` 通过；`ls docs/chapters/*.html | wc -l` = 5；`vocabulary-freeze.test.ts:111` 含「48 type」。验证：`readme-anchors.test.ts` 6 例；check:gates 18 闸三向穷尽绿；npm run check 全绿。

#### P2（可选 / 待触发）

- [x] **回合让出 `waiting`（替代轮询）**（01 维）—— 2026-11-19 落地：新增 `task_wait` 工具（`createTaskWaitTool`：进程内阻塞等后台任务终态，25ms 轮询 registry、零 LLM/工具往返；等到直接带回摘要；超时带 `pending`+`daluoWait.yield`；`yield:false` 可关）+ `bash`/`async-agent` registry 的 `waitFor`（进程内运行态豁免）+ 新 `wait` step（`session/scheduler/steps/wait.ts`：本批结果有 yield 标记 ⇒ `ctx.waitStop` + `next:'end'`，否则回 repeat-guard）+ `RunStopReason:'waiting'`（有意收尾，退出码 0，与 plan-submitted 同侧）与 `describeWaitStop` 终止说明；`spec/scheduler.md` 演进节（含边界：v1 不自动续跑、registry 进程内）。验证：`task-wait.test.ts` 4 例（等到终态带回摘要 / 超时 yield 标记与 yield:false / 不存在与空跑 / **runner 接线：首轮 stopReason='waiting'，任务完成后再跑一轮能取到 WAITDOONE 且同会话两条 user 事件**）；相关套件 6052 例全绿；eval 提示规模基线按工具面变化重测上浮（2214/2100/2404，上界 2300/2200/2500）并同步 spec。
- [x] **`/lessons` 闭环进记忆库**（03 维）—— 2026-11-19 落地：新增 `tui/lessons-memory.ts`（`教训记忆Key` = `lesson-<sha256(signature)前12>`；`教训记忆载荷`：content=可执行做法、condition=触发场景、evidence=文件#seq 指针；`写入教训记忆`：`source:'consolidation'` + `origin.kind:'session'`、`memoryType:'feedback'`、confidence 0.8、人格沿用记忆库判据、**同 cue 不重复写**（同人格视图按 key 判当前叶子，不追加事件））+ `lessons-accept.ts` 新增可选 `记进记忆` 注入（两半回执合并；记忆失败如实说「规范已写、记忆没写成」；规范块已在时记忆那半仍执行，两半各自幂等）+ `tui.ts` 采纳时接 `s.memory.projects`（tui 顶 800 行 ceiling ⇒ 合并 3 处注释腾预算，未抬红线）；`spec/tui.md` 演进节。验证：`tui-lessons-memory.test.ts` 4 例（载荷/key、首次写入 source/origin/recall 可见、同 cue 不重复写、人格隔离）+ `tui-lessons-accept.test.ts` 增 4 例（两半回执/记忆失败如实/已在时记忆仍执行/**真 MemoryLog + `daluo memory show` 可见且再审不新增**）；相关套件全绿。
- [x] **对外缓存命中对标表**（02 维）—— 2026-11-19 落地：新增 `scripts/eval/cache-report.ts`（`用例缓存列`：复用 cache-observability 稳态口径——首冷排除、稳态轮≥2 才给率、缺账单列、不伪造 0；`汇总缓存`：Σcached/Σprompt 按 token 加权 + steadyCases/missingCases/coldOnlyCases + `缓存口径()` 口径句唯一来源）；eval 产物接线：`用例结果.cache` + `评测报告.缓存汇总`，run-evals 文本档每任务一行 cache + 末行汇总、`--json` 带结构、`--archive` 升级 **`daluo-benchmark-v2`**（每任务 cache 与顶层 cache 必填，缺了归档闸红）；`docs/benchmark/README.md` 加 v2 字段表 + 缓存口径与 jq 复算式；`spec/eval-harness.md` 演进节（边界：自测非榜单/脚本模式无账=null 不写 0）。验证：`cache-report.test.ts` 3 例（首冷排除/单轮不给率/缺账不写 0；加权汇总与口径句；无稳态 undefined）+ `benchmark-archive.test.ts` v2 断言（缺 cache 点名）+ 重新生成 `docs/benchmark/results/core-scripted.json`（v2，脚本模式 cached=null、missingCases=3）；归档闸通过。
- [x] **工具面补编排类（定时/工作树/通知/monitor）**（04 维）—— 2026-11-19 落地：新增 3 个装配级编排工具——`worktree`（list/add/remove，只允许 `<cwd>/.daluo/worktrees/` 下、不做 enter/exit、remove 不加 --force）+ `notify`（桌面通知，通道按平台探测、无通道报错不假装成功、注入面供宿主替换）+ `monitor`（等文件 mtime/size 变化，进程内 100ms 轮询、超时如实说没变、上限 10min），接进 `assembleTools`；`spec/tools.md` 新增「工具清单」对照表（16 行，含 name+readOnly）与演进节（含边界：**schedule 未做**——需宿主到点唤醒，同 waiting v1 不自动续跑；monitor 不看内容）；新增 `check:tools-table` 结构闸（解析表 vs assembleTools 最小配置实际集合逐行比对 name+readOnly；幽灵行/漏行/只读不符 ⇒ exit 1 点名；表缺/行数<10/装配抛错 ⇒ exit 2），进 check 链并登记 gate-registry（MIN_注册表 18→19）。**红证明**：夹具复制真表后追加 `ghost_tool` 行 ⇒ exit 1 点名 ghost_tool；删 monitor 行 ⇒ exit 1 点名 monitor；空表/少于下限 ⇒ exit 2（check-gates 每次全量重跑）。验证：`orchestration-tools.test.ts` 4 例（worktree 真建/列/删 + 越界分支与脏树拒绝；notify 注入通道成功/无通道 error/空 body error；monitor 变化/超时/不存在）+ `tools-table.test.ts` 3 例（解析、真仓绿与幽灵/漏行红、缺失 exit2）；check:gates 19 闸三向穷尽绿；全量 check 全绿。
- [x] **依赖锁走 `npm ci` 判据**（05 维）—— 2026-11-19 落地：`scripts/verify-install.ts` 的仓库外 consumer 从 `npm install --package-lock=false` 改为 **①`--package-lock-only` 生成发布物依赖闭包的锁 → ②哈希 → ③`npm ci --omit=optional`（lock/manifest 不同步会直接失败）→ ④再哈希必须一字不差**；新增 `scripts/install-lock.ts`（`文件指纹` + `锁未被改写`，空指纹也算红）；其余断言（tarball manifest/瘦装/.bin/--smoke）保持；`spec/tech-stack.md` 演进节（含边界：验的是 ci 不重解析、不是根锁完整性；不在 check 链、发版前跑）。**真实验收**：`node scripts/verify-install.ts --smoke` 真跑通过——`生成 consumer 锁/安装（npm ci）/容器形态真瘦+bin 真跑/冒烟 --version·doctor·脚本化会话都通过/✓ 装包验证通过 @daluo/cli@0.2.1`。验证：`install-lock.test.ts` 2 例（同内容通过；改写 ⇒ 报「不可复现」并给前后指纹；空指纹红）；typecheck/lint 绿。
- [x] **课程页脚基准 commit 可核或删**（06 维）—— 2026-11-19 落地：确认 5 章页脚声明的 commit（`82cdc53` / `3efdfa5`）在本仓 `.git` 历史里**真存在**（站点闸既有档 readAtCommit 已核，且新增测试用 `git cat-file -e` 独立复核）；新增 `checkStaleBaselineDisclaimer`（`docs-site-chapters.ts` 纯函数，接进 `check:site`）：基准已验证时页面不得再写「本副本无 .git / 无法本地核对 / not a git repository」等**过期自述** ⇒ 报「页脚基准自述过期」；副本真无 git（`baselineVerified=false`）时不判。5 章页脚与「未核实」callout 改写为核对结论（保留「本副本之外的事实仍不当作已核实」的诚实边界）。`spec/docs-site.md` 演进节（边界：hash 存在≠基于它审过全文——后者由既有摘录/引用对照判；历史改写/浅克隆 ⇒ 基准不可核就红）。**红证明**：夹具把旧自述写回第 2 章 ⇒ `check:site` exit 1 并报「页脚基准自述过期」。验证：`docs-baseline.test.ts` 3 例（纯函数三态 / 5 章 hash 用 git cat-file 独立复核 / 夹具红）；check:site 绿；check:gates 19 闸绿。
- [x] **课程源码快照改成「每章可复现命令」**（06 维）—— 2026-11-19 落地（**不复制快照**：那是第二真相源）：5 章各加 `<section class="repro">`「可复现命令」+ 每章 3 条只读命令（git cat-file / ls|wc / wc / npm run check:* 等，逐条说明验证什么）+ TOC 入口 + `.repro` 样式；新增 `checkReproCommands`（`docs-site-chapters.ts`，逐章）：缺段/不足 3 条/程序不合法/含写删装联网片段 ⇒ 错误，闸内自检覆盖四态，接进 `check:site`；`spec/docs-site.md` 演进节（边界：命令验的是「可按命令复算」不是「每句结论被该命令验证」；只读离线所以不复现真跑数字）。**真跑证据**：每章抽 1 条共 5 条在本仓真跑全部 exit 0（`git cat-file -t 82cdc53` / `ls steps/*.ts|wc -l` / `npm run check:tool-defs` / `wc -l compaction.ts` / `ls packages/team/src/*.ts|wc -l`，由 `docs-repro.test.ts` 每次重跑）；**红证明**：夹具把一章命令删到 2 条 ⇒ check:site exit 1 报「可复现命令不足」。验证：`docs-repro.test.ts` 4 例（纯函数四态/真仓 5 章≥3 条且安全/抽 5 条真跑/夹具红）；check:site 绿；check:gates 19 闸绿；全量 check 全绿。

### 长上下文 / 记忆（对标 `spec/context-recall-benchmark.md`，2026-11-03）

- ~~**G-1 压缩后「什么活、什么死」没有对外说法**~~ —— **已撤销（2026-11-03 独立核查）**：
  `spec/compaction.md` 演进「压缩后重注的**显式清单**」（2026-09-21）已逐项覆盖系统提示 / 规则文件 /
  自动记忆 / plan / 最近文件，`compaction.test.ts` 有覆盖重注的判据（该文件 24 passed）。原判定只看 `foldedNote`、
  漏了 spec 层清单 ⇒ 不是缺口。编号保留以免与文档引用错位。
- [x] **G-2 `ruleSummary` 没有主题级检索线索**（P1 / M，**行为变更**）—— 规则摘要把折叠消息拼成一段后
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「G-2 ruleSummary 没有主题级检索线索」
- [ ] **G-3 压缩阈值作用域 `total` / `body_after_prefix`**（P2 / S）—— Codex 的概念，针对反复压缩时阈值抖动。
  触发条件：真出现「压完立刻又超阈值」的实测，再引入；否则只是多一个旋钮。
- [ ] **G-4 比例阈值**（P2 / S）—— Gemini 用窗口百分比（默认 0.5）而非绝对 token。触发条件：接入 ≥3 个窗口
  差异显著的 provider。

### 核心补全

- [x] **人格核心可替换（人格 Agent）** —— 2026-11-01 落地（`feat/persona-core`，worktree `daluo-persona`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「人格核心可替换」

- [x] **人格记忆隔离** —— 2026-11-01 落地（与 `--persona` 同一支，`feat/persona-core`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「人格记忆隔离」

- [x] **默认人格文件（`agent.personaFile`）** —— 2026-11-01 落地（`feat/persona-core`，与 `--persona` 同一支）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「默认人格文件」

- [x] **人格预设管理（`daluo persona`）** —— 2026-11-01 落地（`feat/persona-core`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「人格预设管理」

- [x] **人格远程分发 + Web 人格页** —— 2026-11-01 落地（`feat/persona-core`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「人格远程分发 + Web 人格页」

- [x] **人格页新建 / 模板 /「让 Agent 帮我创建」+ 页脚版本** —— 2026-11-01 落地（`feat/persona-core`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「人格页新建 / 模板 /「让 Agent 帮我创建」+ 页脚版本」

- [x] **溢出压缩熔断改优雅停** —— **2026-09-14 用户拍板后落地**（阈值 2 → 3 + 优雅停）。详见上文「溢出压缩熔断改优雅停（阈值 2 → 3）」
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「溢出压缩熔断改优雅停」
- [x] **plan 只读门支持「只读管道/复合命令」** —— **2026-09-14 改判并落地**：不走「按 `|`/`&&` 分段判每段 program」的黑名单路线（仍要枚举命令形状），改为**整条交给 OS 只读档**；同时按本条列出的安全约束**把逃逸门接回 plan 分支**。详见「plan 只读门改判：命令字符串白名单 → OS 只读档（选项 D）」
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「plan 只读门支持「只读管道/复合命令」」

- [x] **usage 持久化**（dsh 对照产出，`spec/compat-guards.md` §5）—— **2026-09-14 已落地**，见上文「usage 持久化 + `daluo usage` 读侧」（`d4640a2`）与「缓存 / 思维 token 记账」（`087b8b5`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「usage 持久化」
- [x] **结构化人工反馈事件**（批阅产物落进会话真相；dsh `packages/feedback` 形态）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「结构化人工反馈事件」
- [x] **plan 提示词收敛引导**（探针 3 证据：两次 `[system 纠正]` 提醒都被忽略，模型始终不拿计划收尾）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「plan 提示词收敛引导」

- [x] **溢出压缩熔断改优雅停**（guard 实读产出，`spec/compat-guards.md` §4 第 4 条）—— **2026-09-14 已落地**，见上文同名条目
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「溢出压缩熔断改优雅停」
- [ ] **收益递减早停（软性无进展判据）** — *已决定不做（2026-10-23 取证，判据形态不对；理由与重估条件见下）*
  - claudecode `query/tokenBudget.ts:3-4`（`COMPLETION_THRESHOLD=0.9` / `DIMINISHING_THRESHOLD=500`）与 sirius `agent/token-budget.ts:17-19`（`USAGE_THRESHOLD=0.9` / `DIMINISHING_CONTINUATIONS=3` / `DIMINISHING_INCREMENT=500`）同源：**连续 3 次续跑且相邻增量 < 500 token → 判原地打转**
  - 为何仍值得做：这是唯一能抓「换工具、换参数、但都在磨洋工」的**软**信号，补上 `spec/repeat-reminder.md` Out of Scope 里承认的那块（class 档只覆盖同工具同类）
  - 前置：需要「续跑/增量」的记账口径（daluo 的 `RunBudget.maxTokens` 已记 usage，但无「相邻增量」概念）——先落 spec 再实现
  - **2026-10-23 取证后不做**：①「连续 ≥3 轮 `completionTokens < 500`」在 85 份真会话里命中 **37 份（43.5%）**、最长 39 轮，而**每轮都在调工具推进**（本仓是工具密集循环，长内容在 `tool/result`）⇒ 这条判据会把近一半正常会话判停；② 它依赖的「预算快用完 → 收尾 → 还在续跑」前置在本仓不跑：CLI/TUI **没有一处设 `maxTokens`**，`budget-tokens` 停因 85 份里只 1 次。候补信号（连续只读 + 重复 input）11 段里混着 `terminal`/`task_list` 的**正常等待轮询**。重估条件：出现「工作区零变化、工具结果各不相同但都没信息」的具体会话（先给「进展」可机检定义），或产品真开始卖 `maxTokens` 预算。详见 `spec/repeat-reminder.md` 的「收益递减早停」演进节

- [ ] **Web / 桌面端与 dsh 桌面版的功能对齐**（2026-09-15 用户目标：「dsh 桌面版有的功能，我们都有」）
  - 对齐清单已落 `spec/web-desktop.md`（**proposed，待拍板**）：逐条给 dsh 侧证据指针 + daluo 现状 + 归属（`呈现` / `宿主补能力` / `不做`）+ 完成判据；57 条带行号指针已机械复核（文件存在 + 行号不越界）
  - **核对结论**：dsh 桌面端 = Web 组合换载体（桌面 profile 内置 bundle 就是 `dsh-base` + `dsh-web-app`，桌面 patch 仅 34 行），桌面独有生产代码约 4.2k 行；而功能清单几乎每项都依赖宿主 `remote.*` ⇒  daluo 已能撑住 **12 组**（工具/审批/提问/plan-goal-todo/子代理/团队议会/技能/记忆/后台任务/用量/压缩/工作流），**缺 12 项宿主能力**（workspace 实体、会话 rename/fork/archive、输入队列与 steer、模型切换与目录、设置体系、凭证 API、附件、命令注册表、Agent 预设、消息反馈事件、i18n、流式与分页）
  - **待拍板 3 项**：①范围（全量对齐 vs `spec/web-desktop.md` **三态登记**的四类划分——**2026-09-16 更正**：原文写「采纳清单里的『明确不做』6 条」，那 6 条里只有 2 条真是 ③）②排序（是否接受**先宿主后 UI**，第一步只做 workspace 生命周期 / 会话生命周期 / 流式分页）③权限是否允许降档（daluo escalation 现为**只能升不能降**，而 dsh 的权限预设可切）
  - **边界已定**（2026-09-15 核对 dsh 源码）：开端口但**只绑 loopback**（`packages/bundle/web-app/src/startup.ts:74-75` 显式拒绝 `--host 0.0.0.0`，理由是会把 RCE 暴露到网络）+ 信任围栏（`packages/client/connection/src/api-request-trust.ts:1-16`）+ launch token 签名 Cookie（同目录 `browser-auth.ts:121`）+ SSE（非 WS 多路复用）+ **载体做成可替换 seam**
  - 连带缺口：`spec/b3-server.md:25` 只写了端口没写 host，而 `listen(port)` 不传 host 会绑全接口——实现 bin 时必须显式传 host

- [x] **compaction / 长会话上下文裁剪** — `spec/compaction.md`：契约加 compaction/summary 事件 + fold 折叠 + compactSession 触发原语
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「compaction / 长会话上下文裁剪」
- [x] **流式 SSE（completeStream）** — `spec/streaming.md`，commit `2940dcf`：手写 SSE 解析 + onDelta 回调 + 聚合返回
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「流式 SSE」
- [x] **并行工具执行** — `spec/parallel-tools.md`，commit `2fa4817`：tool-dispatch 执行并行（Promise.all）+ append 串行（seq 单调）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「并行工具执行」
- [x] **tool_calls 流式增量** — `spec/streaming.md`：completeStream 聚合流式 tool_calls（按 index 关联 + arguments 跨 chunk 拼接）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「tool_calls 流式增量」
- [x] **Sandbox v1**（macOS sandbox-exec 黑名单防破坏）— `spec/sandbox.md`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「Sandbox v1」
- [x] **overflow 真实恢复主链接入**（compat #3 Guard）——LLM context-length 400 → request 路由 detect-overflow → compact step 跑真 compactSession（保留窗口逐次减半 + 熔断 2 fail-loud）→ 回归 request 重发。真实触发源落地（此前超长会话 400 直接崩 run）；分类器 isContextOverflowError（400+context 文案保守判）。测试 +12（分类 5 / compact step 4+ / E2E 3）；契约零改动
- [x] **textLoop 接入真实主链**（2026-09-14，**决策改判：接**）— `spec/scheduler.md` §3.1
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「textLoop 接入真实主链」

### 阶段 A：agent 执行深度（roadmap spec/roadmap.md，wayfinder 图 .scratch/daluo-agent/）
- [x] **A1a edit 工具** — `spec/edit-tool.md`：简单精确替换（old_string 唯一/replace_all）+ read-first 只读门（dispatch 层）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A1a edit 工具」
- [x] **A1b grep/glob 工具** — `spec/grep-glob.md`：ripgrep 子进程（结构化 match / glob 文件列表），显式忽略 node_modules/.git
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A1b grep/glob 工具」
- [x] **A1c 真实代码库闭环（A1 验收）** — wayfinder ticket 04：agent 自主修复真实 bug（grep/read→edit→bash test，3 passed 0 failed，5 工具调用全真）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A1c 真实代码库闭环」
- [x] **A2 层1：系统指引（验证行为基线）** — `spec/a2-plan-goal.md`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A2 层1：系统指引」
- [x] **A2 层2 评估：不需要显式机制** — 真实功能任务（实现 divide 使测试过）agent 自主完成 + 验证，指引够用
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A2 层2 评估：不需要显式机制」
- [x] **A2b · 显式完成契约**（用户决策改判：指引不是硬保证）— ✅ 已实现（2026-09-12，spec/a2-plan-goal.md A2b 节）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A2b · 显式完成契约」
- [x] **B2 · MCP server 侧（把 daluo 的工具面暴露给别的 agent）** — ✅ 已实现（2026-09-13，spec/mcp-server.md）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「B2 · MCP server 侧」
- [x] **A4 · 补 CI（能力差距审计 A4）** — ✅ 已实现（2026-09-13，`.github/workflows/ci.yml`；**该工作流 2026-09-21 撤销、`.github/` 于 2026-11-10 整目录删除**）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A4 · 补 CI」
- [x] **B1 · 工具面缺项复核（能力差距审计 B1）** — ✅ 已复核（2026-09-13，**结论：六项均无真实使用证据，本轮不新增工具**；见 `spec/compat-sirius.md`「B1 工具面缺项复核」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「B1 · 工具面缺项复核」
- [x] **修 bash 逃逸判据（B1 复核发现的真实缺口，2026-09-13）** — ✅ 已实现（spec/policy.md「逃逸判定重写」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 bash 逃逸判据」
- [x] **A3 后半 · 公开面策展（收窄成稳定 SDK 面）** — ✅ 已实现（2026-09-13，`spec/sdk-surface.md`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A3 后半 · 公开面策展」
- [x] **真跑验收补记：拒绝熔断的提醒/触发路径原先走不到 → 已加固（2026-09-13，Run 4/5 证据 + 当日修复）**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「真跑验收补记：拒绝熔断的提醒/触发路径原先走不到 → 已加固」
- [x] **真跑验收（B/A 落地后的手感）：挖出两个真 bug** — 2026-09-13，真 endpoint（deepseek-flash）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「真跑验收：挖出两个真 bug」
- [x] **A · 归一查询入口：`task_list`（模型面）** — ✅ 已实现（2026-09-13，`agent/tools/task-list.ts`，spec/tool-registry.md「归一查询」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A · 归一查询入口：task_list」
- [x] **A · 统一任务状态面（结构统一，不改模型面）** — ✅ 已实现（2026-09-13，`agent/task-status.ts`，spec/tool-registry.md「统一执行态」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A · 统一任务状态面」
- [x] **C · 成员侧协商：记为「不做 + 理由」（2026-09-13 决策）** — 见 `spec/agent-team.md`「Out of Scope」
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C · 成员侧协商：记为「不做 + 理由」」
- [x] **B · policy 拒绝熔断（denial-loop）** — ✅ 已实现（2026-09-13，`agent/denial.ts` + 接进 `completion-guard`，spec/policy.md「拒绝熔断」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「B · policy 拒绝熔断」
- [x] **Windows 沙箱后端：定论「非提权下做不到」（平台约束，不是欠账）** — 2026-09-13 三次实测
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「Windows 沙箱后端：定论「非提权下做不到」」
- [x] **Linux bwrap 真跑用例（审计 B5 的实现部分）** — ✅ **已真跑并通过**（2026-09-13，CI run `34756451649` ubuntu job）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「Linux bwrap 真跑用例」
- [x] **沙箱可用性探针化 + 不再静默降级（实现）** — ✅ 已实现（2026-09-13，`sandbox.ts` + `policy.ts`，spec/sandbox.md「演进 2」）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「沙箱可用性探针化 + 不再静默降级」
- [x] **修正沙箱记档失真（审计 C3 把 v1 边界写成「不做」）** — ✅ 已完成（2026-09-13，`spec/sandbox.md`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修正沙箱记档失真」
- [x] **把参照实读学到的教训落成机制与纪律** — ✅ 已完成（2026-09-13，`CLAUDE.md` + `scripts/check-erasable.ts`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「把参照实读学到的教训落成机制与纪律」
- [x] **参照实读 ·《Claude Reviews Claude》17 章（对标本地 claudecode 源码）** — ✅ 已完成（2026-09-13，`spec/claude-reviews-claude.md`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「参照实读 ·《Claude Reviews Claude》17 章」
- [x] **A3 子代理（多 agent 并行探索）** — `spec/a3-subagent.md`，commit `96118db`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A3 子代理」
- [x] **A4 跨会话项目记忆** — `spec/a4-memory.md`，commit `863bf19`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A4 跨会话项目记忆」
- [x] **记忆完整对齐（codex + dsh + claudecode + sirius）** — `spec/a4-memory.md` 演进节，commit `2c9a03e`（P1）+ `128f77e`（P2）+ `43f657c`（P3）+ `211673b`（P4/5 脱敏）+ `40a7c06`（自动提取）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「记忆完整对齐」

- [x] **A5 workflow 声明式 DAG 编排** — `spec/workflow.md`，commit `dffb4db`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A5 workflow 声明式 DAG 编排」
- [x] **A6 subagent 异步 spawn** — `spec/async-subagent.md`，commit `b34f554`（异步）+ `7bcfd0b`（interrupt 真 abort）+ `090dbc4`（resume 续写）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「A6 subagent 异步 spawn」
- [x] **运行中续写（消息邮箱）** — `spec/async-subagent.md` 决策 7 演进，commit `e0dc68c`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「运行中续写」

### Agent Teams（对等多 agent 协作，spec/agent-team.md；T1–T5 面向上游 dsh/claudecode 实读切分）
- [x] **T1 事件契约 + fold 投影** — 三个 SessionEvent（`team/member`·`team/message`·`team/task`）+ foldTeam 投影，commit `867b79a`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「T1 事件契约 + fold 投影」
- [x] **T2 TeamService（roster/mailbox/taskboard 三件套纯逻辑）** — commit `e33c9b3`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「T2 TeamService」
- [x] **T3 peer 执行器 runPeer + teamDepth 防递归** — `agent/team/peer.ts`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「T3 peer 执行器 runPeer + teamDepth 防递归」
- [x] **T4 团队工具集（6 个）** — `agent/team/tools.ts` + `agent/team/names.ts`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「T4 团队工具集」
- [x] **T5 装配 + E2E** — `runner.ts` 装配 + CLI/server 接线 + `team-e2e.test.ts`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「T5 装配 + E2E」
- [x] **补齐团队闭环：成员产出回流 + 读收件箱**（真实组队审查暴露）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「补齐团队闭环：成员产出回流 + 读收件箱」
- [x] **修 Windows 无沙箱回落的 shell 硬编码**（`sandboxLaunch` none 分支 → `/bin/bash` ENOENT）— 2026-09-13
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 Windows 无沙箱回落的 shell 硬编码」
- [x] **修 PEERS_DIR ENOENT 脆弱点**（真实组队审查中 3 个成员全因此启动失败）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 PEERS_DIR ENOENT 脆弱点」
- [x] **落 active 前确认初始 prompt 已落盘**（对齐 dsh R7 `checkpointInitialPrompt`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「落 active 前确认初始 prompt 已落盘」
- [x] **修 seq 撞号：团队事件与主会话统一串行器**（真实组队审查第 2 次重跑暴露）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 seq 撞号：团队事件与主会话统一串行器」

### 真实组队审查暴露的运行时缺陷（2026-09-11 第 3 次重跑诊断）
- [x] **成员自跑测试 → 删掉自己的 peer 会话**（本次事故总根因，已修）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员自跑测试 → 删掉自己的 peer 会话」
- [x] **日志文件被外部删除 → 静默丢失历史 + 内存/磁盘分叉**（已修）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「日志文件被外部删除 → 静默丢失历史 + 内存/磁盘分叉」
- [x] **同步 spawn + 成员无预算 → Lead 可能无限阻塞**（第 4 次重跑实证，非推演）— ✅ 三块都已修
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「同步 spawn + 成员无预算 → Lead 可能无限阻塞」
- [x] **成员「卡住」的结论已修正**（我先前判断有误）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员「卡住」的结论已修正」

- [x] **修 B1–B5：team 写操作收敛到串行执行体（真 CAS）**（审计探针逐条实测复现）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 B1–B5：team 写操作收敛到串行执行体」
- [x] **修 B10：restore 校验 seq 单调**（审计探针实测）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 B10：restore 校验 seq 单调」

- [x] **成员独立模型（异构议事会，spec 决策 8）** —— 你的问题②
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员独立模型」

- [x] **字段改名 `provider` → `context`**（消除与「模型供应商」的撞义）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「字段改名 provider → context」

- [x] **修 A3：send_message 谎报成功 + getInbox 无已读游标**（审计实测）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 A3：send_message 谎报成功 + getInbox 无已」

- [x] **成员状态模型（durable phase + 派生 status）+ 唤醒（wake_member）** —— 你的判断
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员状态模型+ 唤醒」
- [x] **修我自己引入的回归：并发 spawn 被串行化**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修我自己引入的回归：并发 spawn 被串行化」

- [x] **修 A4：fold 层校验（投影可信化）**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 A4：fold 层校验」

- [x] **成员后台执行（A1 异步化，spec 决策 13）**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员后台执行」

- [x] **修 A6：peer 装配继承缺口**（成员能力应与 Lead 一致）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「修 A6：peer 装配继承缺口」

### 成员生命周期（临时 vs 常驻，2026-09-11 用户澄清）
- [x] **临时 team 成员 + released 墓碑**（契约 `phase` 第四态）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「临时 team 成员 + released 墓碑」
- [x] **议会席位常驻 + 场末压缩**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「议会席位常驻 + 场末压缩」
- [x] **两套配额**（用户定 A 方案）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「两套配额」
- [x] **`dismiss_member` 工具**（本轮语义的模型面出口）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「dismiss_member 工具」
- [x] **P2 · `kind` 的可观测暴露** — ✅ 已做（2026-09-12）：`MemberView.kind`（读时派生）+ `list_agents` 区分显示
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「P2 · kind 的可观测暴露」
- [x] **P3 · 席位跨会话持久性** — ✅ 已实现（2026-09-12，spec/agent-team.md 决策 28）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「P3 · 席位跨会话持久性」

### Council（议会审议，spec/council.md）
> 定位：**team 之上的编排策略**（席位=成员、辩论=mailbox、否决=任务板），不引入新原语。
- [x] **C1 裁决内核（纯函数）** — `agent/council/plan.ts`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C1 裁决内核」

- [x] **C2 两阶段扇出** — `agent/council/plan.ts`（同文件续）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C2 两阶段扇出」

- [x] **C3 blocking 否决状态机** —— ✅ 已实现（`9fc0772`）：`unresolvedBlockingConflicts` + 裁决渲染「⛔ 否决」段；收敛**顺序无关**（任一 concede/revise 即 resolved）
- [x] **C4 工具 `convene_council`** — `agent/council/tools.ts`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C4 工具 convene_council」

- [x] **议会自审修复**（用 daluo 自己的议会审查 council，产出 9 additions / 5 risks / 3 challenges）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「议会自审修复」

- [x] **C5 E2E** — `agent/council-e2e.test.ts` + runner 装配
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C5 E2E」
- [x] **C5.1 议会自审** — 用 daluo 自己的 `convene_council` 审查 council 实现（真跑，3 席位并行）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C5.1 议会自审」
- [x] **C7 议会成本/超时护栏** — ✅ 已实现（2026-09-12）：席位后台执行 + 单席位限时 + 超时**中断止损**
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C7 议会成本/超时护栏」
- [x] **C8 议会产出的结构化出口** — ✅ 已实现（2026-09-12）：`output = { rendered, verdict }`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「C8 议会产出的结构化出口」

### Agent Teams 对上游（dsh）差异待办
> 来源：真实组队审查产出 `.scratch/team-review/ref-dsh.md`（189 行，每条带 `文件:行号`）。
> **2026-09-11 核对**：逐条验证仍属实（`writeScope`/`wait_agent` grep=0、`team_task_list` 参数为空对象）。
>
> **优先级**（按「真实使用会不会踩」排）：
> - **P1 会踩**：~~`writeScopes`~~ **✅ 已做** · ~~`wait_agent`~~ **✅ 已做**（2026-09-12，两条 P1 清空）
> - **P2 体验**：~~身份靠名字~~ **✅ 已做** · ~~`task_list` 无过滤~~ **✅ 已做**（2026-09-12，两条 P2 清空）
> - **P3 增量**：~~动作面（`release`/`reopen`/`edit`）~~ **✅ 已做** · ~~`interrupt_agent`~~ **✅ 已做**（2026-09-12，P3 亦清空；仅剩 `provisioning 崩溃对账` 为下一期）
> - **已决定不做**：`provisioning 发消息约束`（理由见该条）
- [x] **成员 `description`（R2 的另一半）** — ✅ 已实现（2026-09-12，对齐 dsh `roster.ts:258`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员 description」
- [x] **任务 `revision` 起点对齐（create=1）** — ✅ 已实现（2026-09-12，对齐 dsh `task-board.ts:62` + `projection.ts:265-270`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「任务 revision 起点对齐」
- [x] **成员失败原因 `error?`（R2 的 error 部分）** — ✅ 已实现（2026-09-12，对齐 dsh `roster.ts:297,425`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员失败原因 error?」
- [x] **任务文本双段 `subject` + `description`（T7 另一半）** — ✅ 已实现（2026-09-12）：对齐 dsh `types.ts:78` + `task-board.ts:63,149-158`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「任务文本双段 subject + description」
- [x] **依赖图/作用域校验细节对齐 dsh**（2026-09-12，实读 `task-graph.ts` / `validation.ts`）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「依赖图/作用域校验细节对齐 dsh」
- [x] **投影层零校验（P5/V1）** — ✅ 已修 `6850809`：fold 层独立校验（revision 连续 / 环拒 / phase 跃迁 / 身份不可变 / 消息 id 唯一 / teamId 路由），违规**拒应用 + 记入 failures**（不 throw——保 `current===foldSession(events)` 恒成立）
- [x] **task id 复用风险（P10）+ 消息 id（M3）** — ✅ 已修：改「已有 id 的**最大编号** + 1」（单调不回收，对齐 dsh `nextTaskNumber`）；id 空间耗尽 fail loud
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「task id 复用风险+ 消息 id」
- [x] **CAS 并发保证弱（V2）** — ✅ 已修 `abee336`：`TeamService.serialize` 串行执行体（临界区在内、执行在外）；并发建任务撞 id / 同 revision 双成功 / 名额绕过 / 造环 全部修
- [x] **消息投递语义（M1/M2/M13）** — ✅ 已对齐（2026-09-12，spec 决策 27；`dfc8b90` 为前半程）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「消息投递语义」
- [x] **消息 id 派生自长度（M3）** — ✅ 已修（`929b246`）：改「已有 id 的最大编号 + 1」（单调不回收，对齐 dsh `nextTaskNumber`）；id 空间耗尽 fail loud
- [x] **成员身份靠名字（R1/M4/M5）** — ✅ 已实现（2026-09-12）：身份 id + 名字只是标签（spec 决策 20）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「成员身份靠名字」
- [x] **complete 状态前置（T12）** — ✅ 已修：须 `in_progress` 才可 complete（pending 无主任务不可直接完成——否则「谁做的」无从追溯）
- [x] **reassign 状态流转（T9/T10）** — ✅ 已修：指派即 `in_progress`；指派给空 = **解除指派回 pending**；已完成任务不可再改派（新增 `TEAM_TASK_INVALID_TRANSITION`）
- [x] **输入长度上限（V5/T7）** — ✅ 已修：`boundedStr` 校验（name ≤64 / subject ≤200 / prompt ≤16384 / 消息 ≤65536，对齐 dsh `requiredText` + `maxMessageBytes`）。**理由**：事件日志是唯一真相，一旦写入不可回收——超长文本无限写日志是真实风险
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「输入长度上限」
- [x] **消息大小限制（M7 部分）** — ✅ 已修：单条消息 ≤65536 字符。**未做**：per-member pending 队列上限（daluo 无 pending 队列概念——消息直接落日志）
- [ ] **provisioning 发消息约束（M10）** — *已决定不做（2026-09-11，理由如下；2026-09-14 复核仍维持）*
  - dsh 要求 target `phase === 'active'`；daluo `isMember` 只排除 `failed`/`released`（provisioning 中也能发）
  - **不做的理由**：daluo 的 provisioning 是**极短暂**的瞬时态（spawn 期间），且 `sendMessage` 现会**如实报告未投递**（决策 9）——谎报问题已解。收紧成「只准 active」反而会让「成员正在启动时给它发消息」变成**硬错误**，而那条消息本可滞留待读
  - **重新评估的触发条件**：若 dsh 侧出现依赖此约束的真实场景（或 provisioning 时长显著增加），再对齐
- [x] **动作面缺口（T5）** — ✅ 已实现（2026-09-12，**实读 dsh** `task-board.ts:126-192` + `types.ts:180-189` 后对齐）：动作集 = dsh 的 8 个
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「动作面缺口」
- [x] **`writeScopes` 缺失（T6）** — ✅ 已实现（2026-09-12）：任务级写作用域 + 归一化 + 重叠告警
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「writeScopes 缺失」
- [x] **task 列表无过滤/分页（T14）** — ✅ 已实现（2026-09-12）：`queryTaskBoard({status?, ownerName?, ready?, limit?, offset?})` + 工具同名参数
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「task 列表无过滤/分页」
- [x] **无 `wait_agent`（M11）** — ✅ 已实现（2026-09-12）：成员后台执行后的**等待**（对齐 dsh `TeamActivity` one-shot waiter）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「无 wait_agent」
- [x] **无 `interrupt_agent`（M12）** — ✅ 已实现（2026-09-12）：打断正在跑的成员（对齐 dsh `interrupt`，**保留 inbox**）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「无 interrupt_agent」
- [x] **配置边界校验（V4）** — ✅ 已修：`positiveLimit`（构造时 fail loud，测试遍历 `[0,-1,1.5,NaN,MAX_SAFE_INTEGER+1]`）。**理由**：`0` 不是 undefined，`?? 默认值` 兜不住——坏配置会静默生效成「任何操作都撞上限」

### CLI / 产品
- [x] **仓库体积治理：截图不入库**（2026-11-25，用户「清理吧」）—— **已落**：
  清掉 **150 张零引用验收截图（27.6 MB）**，tracked **70.61 → 43.01 MB**（2500 文件）；`.scratch` 分项上限
  **52 → 26 MB**（实测 24 MB，只降不升）；口径落 `spec/tracked-budget-scope.md`（位图证据不入库，过程截图放仓外，
  只留「被引用且写明证明什么」的例外）。零引用判据是**双向扫**（全仓文本 × 图片名）+ 逐目录人工核对。
- [x] **红线 800 → 1200**（2026-11-25，用户「现在有点过分拆分了」）—— **已落**：
  800 实测逼出的是**压行**而非模块化（`tui/app.ts`/`tui/tui.ts`/`cli-shared.ts` 都压到恰好 800；拆出过 15 行的
  `agent/tool-events.ts`）。改法：redline 1200（notes 留痕）+ 把 tool-events 并回 runner（ceiling 1297→1306）+ 把
  app.ts 两处「合到一行」拆回 + `cli-shared.ts` 移出账本（已低于新红线）+ `--tighten` 收紧三处。
  **闸的四条判定一条没松**（新文件超线红 / 超 ceiling 红 / 只降不升 / 可收紧提示）；理由与「何时重新评估」写进
  `spec/source-budget.md` 演进节。
- [x] **`BUILD-STAMP` 运行时自检**（2026-11-25，当天真事故：旧 dist 让 `daluo tools` exit 1 且一声不吭）—— **已落**：
  新 `packages/cli/src/build-stamp.ts`：跑构建产物时（旁边有 `BUILD-STAMP`）从 dist 向上找 `.git`、取 HEAD 比对，
  不一致往 stderr 提一句「是从旧提交构建的，跑 `npm run build`」；**判不了就静默**（源码直跑 / 全局安装无 `.git` /
  空戳）。`DALUO_NO_STAMP_CHECK=1` 可关（已进旋钮注册表 + knobs:export）。
  - 判据：`build-stamp.test.ts` 6 条（一致静默 / 不一致说清两边值 / 无戳 / 无 .git / 空戳 / 仓库根向上找）。
  - 真机：戳=HEAD 时 stderr 零行；伪造成全 0 后 `daluo --version` 打出提醒，恢复后静默。
- [x] **损坏会话：可见 / 可读 / 可归因**（2026-11-25，排查发现本机 15/144 份校验和不匹配）—— **已落**：
  - **绝对行号**：`readTailEvents` 报的「第 N 行」此前是**窗口内**行号（真机把第 84 行报成第 12 行）；
    现在错误路径上全量扫描定位首个坏行再抛（正常读零代价）。
  - **抢救读**：新 `session/storage/jsonl-salvage.ts` + `daluo log --salvage [--lines N]`——坏行跳过并逐条
    说明（校验和/JSON/非对象/陌生类型/schema），其余事件照常读，stderr 明说**没改盘**；与另三个出口互斥。
  - **归因**：`usage` 的 `[corrupt]` 变为 `[corrupt：校验和不匹配|格式版本比代码新|JSON/schema 校验失败]`，
    checksum 档附指路 `--salvage`。
  - 判据：salvage 6 条 + tail 1 条 + log 2 条 + usage 2 条；**真相读的 fail-loud 一条没松**（不带 `--salvage` 仍 exit 4）。
  - 边界：不重算校验和（不替篡改背书）、不承诺抢救结果可续写（seq 空洞仍在）。
- [x] **权限档 / 沙箱事实进动态上下文块**（2026-11-25，上一轮「有意没抄」里剩的那条）—— **已落**：
  新 `packages/core/src/agent/policy-facts.ts`（`PolicyFacts` + `computePolicyFacts` + `policyContextText`）；
  `assembleDecisionContext` 用装配层同一份 policy 配置 `provide(POLICY_FACTS_SERVICE)`，`request-step` 每轮读它
  拼 `[context:policy]` 块：档位 / 沙箱是否有 OS 隔离（无后端如实说「无 OS 隔离」）/ 会不会问你 /
  bypass 与 acceptEdits 的放宽（附「硬墙仍在」）/ 有没有确认通道。
  - 为什么不进静态 system：档位会会话内变（`/danger`、Web 权限档芯片落 `policy/profile`），写进前缀等于每次切档炸缓存。
  - 判据：`policy-facts.test.ts` 9 条（纯函数六种组合 + bypass 不自相矛盾 + 真 runner 两条：有 provide ⇒ 日志有块且
    **静态 system 不含「权限档：」**；无 provide ⇒ 零字节新增）。
  - 真机：`daluo run --trust` 在 workspace 与 bypassPermissions 两档各跑一次，日志分别读到对应两段；API 面已重生成
    （396 个导出）。
- [x] **提示词第二轮对齐（跨调用口径 + 外部 hook）**（2026-11-25，用户「还有没抄完的吗，全面看看」）—— **已落**：
  按「逐条读原文再改写」补了 8 处口径：系统注入块/压缩说明、被拒绝不原样重试、无依赖调用同轮并行、
  提交纪律（只在要求时提交/显式点名/不 amend/不跳钩子/不 push/交互式命令不进 bash）、安全边界
  （授权测试可帮；DoS/供应链/恶意规避拒）、TODO 纪律（3 步以上/做完立刻标/只一个 in_progress）、
  子代理派活写法（像交代新同事/不外包理解/写死长度/**别偷看**/别编结果）、新模块 `HOOKS_PROMPT`
  （配了 `hooks.commands` 才装配，接线从 decision 读 `EXTERNAL_HOOKS_SERVICE`）。
  - 判据：`prompt.test.ts` 新增 11 条（含 hook 接线形态那条）；CORE 现 5358 字符（≈2.7k tokens）。
  - **有意没抄**的 7 类逐条写了理由（上游工具级长描述/本仓没有的工具/CC 的 fork 语义/ant-only 段/
    codex 按模型提示/approval-sandbox 前置说明/final-answer 排版细则）——见 `spec/system-prompt.md` 演进节。
  - 遗留（未做，已记）：权限档/沙箱事实是否走**动态 context 块**告知模型（放静态 system 会让切档炸前缀缓存）。
- [x] **提示词按 claudecode + codex 重写 core**（2026-11-25，用户「可以直接复制改改，提示词不算抄」）—— **已落**：
  `CORE_SYSTEM` 从「执行纪律 + 安全与谨慎」两段重排成五节：**沟通与汇报 / 做事纪律 / 工作区纪律 /
  执行风险 / 验证与如实报告**。新增口径（逐条读过上游原文再改写，取源写进 spec）：
  - 沟通：工具调用前先说要做什么、长任务给阶段性进展、用户看不到命令输出要转述、路径:行号引用、
    默认简洁结论先行、不用 emoji、工具调用前不用冒号、不猜 URL；
  - 做事：不为不可能场景加防御、不加向后兼容垫片、安全（OWASP）、不给时间估计、野心与精准分场合、
    review 先给发现（按严重度 + 路径:行号）；
  - 工作区（codex 的脏工作树四条）：绝不还原没做的改动、不 amend、意外改动立刻停下问、破坏性 git 先确认。
  - 本仓硬契约原样保留（完成门 / declare_unverifiable / 如实报告 / 一次授权≠所有上下文授权 / 回复即交付）。
  - 判据：`prompt.test.ts` 新增 5 条（含「本仓特色不许被对齐冲掉」），既有 4 条按新节名微调；
    实测 4457 字符（≈2.2k tokens），与 claudecode core 同量级。
  - 连带：eval 三条脚本用例的「提示规模上限」整体上移（2300/2200/2500 → 3000/2900/3200，各留 ~15%），
    理由与边界写进 `spec/eval-harness.md` 演进节——**动基线必须留为什么**，否则就是绕过口。
- [x] **「回复即交付」：不许自作主张造文件**（2026-11-25，用户「我啥时候要他输出报告了」）—— **已落**：
  现场：用户只说「具体分析下这些项目」，助手自己写了 7 份 `.daluo/analysis/*.md`（148K），还因此连续触发
  「改过文件必须验证」（一条 558.8 秒的 verify.sh）+「必须独立验证」两道完成门。
  - 根因：`SUBAGENT_PROMPT`/`WORKFLOW_PROMPT` 的「多工件产出」是**无条件**引导（缺「工件必须是用户要的」前提）；
    `CORE_SYSTEM` 只有「不加超范围的改动」（针对代码），没有针对交付物的纪律。
  - 落法：`CORE_SYSTEM` 增「回复即交付」条（写明代价：写文件 = 改工作区 + 拖进验证流程）；
    两条多工件引导限缩成「用户明确要求的」。
  - 判据：`prompt.test.ts` 新增一组（含前提句、代价句、负向断言「旧说法不复存在」），旧判据同步改口径。
  - 边界：提示词层约束，无机械闸能证明模型遵守；真回归靠 `test:smoke`。
- [x] **TUI 消息区拖选复制**（2026-11-25，用户「tui 里的文字不支持选中呀」）—— **已落**（刀94，对齐 claudecode）：
  左键拖选（松手即写剪贴板 + 回执）、双击选整词；反色在 `chrome.bodyRows` 里按**绝对正文行号**上色，
  宽字符整格命中、区间内全重置补回反色。保留 Shift 原生选择与 `/copy` 两条逃生口。
  - 落点：新 `packages/cli/src/tui/selection.ts`（纯函数 + `use鼠标选中` hook，`写文本` 可注入以免测试写用户剪贴板）；
    `mouse.ts` 收走滚轮处置与消息区滚动（`app.ts` 已顶 800 红线）。
  - 判据：`tui-selection.test.ts` 17 条（坐标正规化/多行/按列切片含 CJK/去 SGR/反色宽字符与重置补回/
    双击选词/鼠标解析含 ink 切 ESC 的实测形态/`bodyRows` 接线与阴性对照）。
  - 真机：真 pty 拖选 ⇒「已复制 194 字（pbcopy）」；双击 ⇒「已复制 9 字」，`pbpaste` 得到整词。
    未进 CI 的理由（写真实剪贴板）与将来的注入点写在 spec 演进节。
- [x] **`bypassPermissions` 真的不再问（第二半）**（2026-11-25，用户「我肯定要全部放开的那种」）—— **已落**：
  `PolicyConfig.autoApproveAsks`：`问()` 入口直接按「用户点了允许」放行（用 `askInput`，与真批一次逐字等价），
  于是跨根读 / 低档副作用命令 / 危险模式表 `ask` 档都不再打断。**硬墙刻意保留**：禁命令、逃逸门、跨根写 deny、
  凭据短名单 deny（`问()` 之前 return）——「别打断我」不等于「把删家目录/读 ssh 私钥交出去」。
  - 接线：`--permission-mode bypassPermissions` 装配时同时给 `autoApproveAsks: true`（危险模式关 Guardian 是另一半），
    且**不挂**重复调用确认（`doomLoopConfirm`）——否则「原地打转」那一下还会弹。
  - 判据：`policy.test.ts`——同一条跨根读普通档 `ask` / 这里 `allow`；凭据 / 跨根写 / `rm -rf /` 仍 `deny`。
  - spec：`b1-cli.md` 的 flag 条与 `policy.md` 演进节（第二半与保留的墙）。
- [x] **`--permission-mode` 命令行权限档**（2026-11-25，用户对照 claudecode 的 `bypassPermissions` 提出）—— **已落**：
  `default` → 走 `DALUO_PROFILE`；`acceptEdits` → workspace + 文件写自动（`PolicyConfig.autoApproveEdits`）；
  `bypassPermissions` → 危险模式（不挂 Guardian + 档位固定 danger-full，与 `DALUO_DANGER=1` 同义）。
  缺值 / 非法值 / CC 有而本仓没有的 `plan`、`dontAsk` ⇒ **42 并给替代走法**（plan → `--plan`）。命令行压过 env。
  - 落点：`packages/cli/src/permission-mode.ts`（解析与 choices，单一来源）；三个入口（run/chat/tui）解析并
    递进 `setupSession`；`policy.ts` 的 `autoApproveEdits` 只影响 `pathToolAutoApprove` 一处。
  - 判据：`permission-mode.test.ts`（可取值/CC 两档拒/非法值文案）+ `exit-code-e2e`（非法值/缺值 ⇒ 42，
    真子进程、stdout 干净）+ `policy.test.ts` 的 acceptEdits 正负对照。
  - 落地时预算棘轮又逼出两次治本：`cli-shared.ts` 已顶 800（新代码搬去 `permission-mode.ts`）、`tui.ts` 800
    （解析下沉到 `tui/session.ts` 的 `buildSession`）。
- [x] **子执行体活动面板 + 后台不弹授权**（2026-11-25，对齐 claudecode / codex）—— **已落**：
  - **面板**：输入框上方一行一个在跑的子执行体（子代理 / 验证者 / 成员 / 工作流节点）：谁 · 最新工具 · 耗时 ·
    次数 · `↓tokens`；空时零行、不挤消息区。数据 = 已有 `onToolCall`（带归属）+ 新增
    `ToolEventAgent.parentCallId`（父调用收尾据此撤行）+ `RunInput.onAgentUsage`（子运行每轮实测 usage 带归属回传）。
  - **权限**：后台（`静默`）子代理**不继承** ask 通道 ⇒ policy fail-safe 拒 + `BACKGROUND_CHILD_PROMPT` 写明
    「换一个不需要确认的做法」；前台仍继承（`spec/permission-provenance.md` 决策 1 不变）。对齐
    claudecode `canShowPermissionPrompts=!isAsync` 与 codex `AskForApproval::Never`。
  - 判据：`packages/cli/test/tui-tool-agent.test.ts`（活动行开/更新、`↓tokens` 只在有账时出现、父卡收尾撤行、
    超 4 个折行、整轮清空）+ `packages/core/test/agent/subagent-event-agent.test.ts`（真 runner：`parentCallId`、
    usage 归属、后台纪律进子日志、三个通道的静默闸接线）。
  - spec：`tui.md` 演进节 + `permission-provenance.md` 决策 6。
- [x] **子执行体的工具事件不再进主面板**（2026-11-25，用户截图：子代理工具卡铺满主面板）—— **已落**：
  `screen.ts` 的 `pushToolCall` 在带 `agent` 归属时**直接不追加条目**（前台/后台统一；后台本来就走 `静默`），
  主面板只留父级 `subagent` / `verify_work` 那一张卡；子会话轨迹在它自己的日志里（`daluo log <子会话>`）。
  连带删掉 `TuiEntry.toolAgent` / `代理标签()` / `GLYPH.agent`（不留死代码）。
  - 判据：`packages/cli/test/tui-tool-agent.test.ts` 重写 6 条（四类来源零条目/零屏上行、子结果不凭空造行、
    主代理自己的行一个字不变、父级 `subagent` 卡照常、过滤不破坏「流式尾固化」）。
  - spec：`tui.md` 刀73 条改口径 + `tui-history.md` 演进节（含「为什么标在错误的面上」）。
- [x] **提问口径：什么时候才该用 `ask_user_question`**（2026-11-25，用户现场「敲了两个字就弹菜单」）—— **已落**：
  新增按工具在场装配的 `ASK_PROMPT`（先只读探索 / 只问「用户拥有的选择」或「探索也答不出的实质性歧义」/
  候选项真实互斥且推荐项排第一 / **对话澄清用文本问，不弹菜单** / 计划模式问方案不问批准）；工具 description 同步收紧；
  `request-step` 按 `ask_user_question` 是否在场传 `ask`。
  - 口径对照：dsh（plan 模式节「only for user-owned choices or material ambiguity」）、codex
    （two kinds of unknowns：可发现的事实先探索、偏好/取舍才问）、claudecode（推荐项排第一；plan 模式不许问
    「计划行不行」）——用户 2026-11-25 明确「抄提示词不算抄」。
  - 判据：真 runner 读会话日志 `prompt/system` 事件（有通道 ⇒ 含口径；无通道 ⇒ 不含）+ `prompt.test.ts`
    模块缺省不追加且五条口径都在；**变异**：去掉 `ask: hasAsk` 接线 ⇒ 真装配判据红（1 failed），还原后绿。
  - spec 演进节记了三家对照表与边界（提示词层约束，没有机械闸能证明模型一定遵守，真回归靠 `test:smoke`）。
- [x] **裸命令 `daluo` 进 TUI**（2026-11-25，用户终端实录）—— **已落**：
  交互式（stdin 与 stdout 都是 TTY）⇒ 等价 `daluo tui`（信任门 / 凭证引导照旧先走）；**非 TTY** 仍是
  用法错 42，但消息从 `未知命令 undefined` 改成「缺少命令（…这里不是终端，请给子命令）」。
  - 判据：真 pty 裸命令（过信任门 ⇒ 见到 `daluo TUI ·`）+ 真子进程非 TTY 裸命令（42、含「缺少命令」、
    不出现 `undefined`）；两条都先红（修前停在用法屏 / 断言直接红）。
  - spec 同步：`spec/b1-cli.md` 裸命令条 + `spec/b1-cli-history.md` 演进节；`README` 快速开始加一行。
- [x] **真模型评测归档：real 套件 5/5**（2026-11-25）—— **已落**：
  `node scripts/run-evals.ts --suite eval/suites/real --real --archive docs/benchmark/results/real-deepseek-flash-2026-11-25.json
  --model deepseek-flash --trials 1 --timeout-ms 180000`；5 条真任务全过（修 bug / 多文件金额格式 / 时长解析 /
  排序回归 / 仓库约定实现），`daluo run` 退出码全 0；42 次请求、prompt 736,699 / cached 648,576（稳态命中率 **88%**）/
  completion 11,216。
  - 为什么要有：此前仓里**只有 1 份 scripted 归档**，「模型真能做完多文件任务」没有可复算的成绩单（评估 §4.6）。
  - 判据：`check:benchmark` 按格式逐份校验（现 2 份，口径字段齐全：model/trials/timeoutMs/每任务 cache/汇总 cache）。
- [x] **`daluo doctor` 显示生效权限档**（2026-11-25，上一轮评估后续）—— **已落**：
  新增第 ⑦ 项 `policy`：印出**启动档** + 来由（缺省 / `DALUO_PROFILE` / `DALUO_DANGER=1`）+ 一句后果
  （「规则放行即自动」/「副作用命令在无 OS 沙箱时会问你」/「不挂 Guardian」）。恒 `ok`——报的是用户的选择，
  不是环境故障；会话级档位在日志的 `policy/profile` 里，doctor 不假装知道。
  - 判据：`doctor.test.ts` +3（缺省 / workspace / DANGER 三态）；`spec/doctor.md` 的检查表与「为什么恒 ok」同步。
- [ ] **首次运行显式选权限档**（2026-11-25，评估后续）—— **未落**
  - 为什么：缺省 `danger-full` 已裁定保留（`spec/policy.md` 决策 10，理由与残余风险都写在那），
    代价（工作区内写免确认 / `web_fetch` 出网免确认）只能靠**用户知情**抵消；而今天知情渠道只有 `--help` 一行。
  - 判据（方向）：新目录首次交互式运行 ⇒ 问一次（workspace 推荐、danger-full 明示代价），落**用户设置**
    （不许进项目级白名单）；`daluo doctor` 多一行「权限档 X（来源 设置/env/缺省）」；非 TTY **不弹**，
    行为与今天逐字一致。
  - 触发条件：出现第二个使用者，或首次「工作区误改」事故。
- [x] **`daluo tools` 干完活不退出**（2026-11-25，插件长连接）—— **已落**：
  `popo-channel` 的 `getOnceToken()` 是一次真网络往返，而一次性命令几十毫秒就 dispose；旧实现在 `await`
  之后不重查 `stopped`，于是 token 迟到时照样 `createSocket()` —— 那个 socket 没人关、ref 着事件循环，
  工具目录打完进程也不退（`timeout 15` ⇒ exit 124）。
  - 修法：`start()` / `stop()` 各推进一次**连接代次**，`connect(代次)` 在 token 往返前后都比对，对不上不建
    socket；重连定时器带同一代次（只查 `stopped` 布尔挡不住「stop 后立刻 start」的重配路径）。
  - 判据：`packages/plugin-popo-channel/test/long-connection.test.ts` 新增 2 例（修前 2 红：迟到 token 真建了
    socket）；真机：修前 dist `daluo tools` exit 124 → 修后 exit 0。
  - spec 同步：`spec/plugin-system.md` 决策 9（插件句柄寿命跟 fiber 走）+ `plugin-system-history.md` 演进节。
- [x] **Web 侧栏分组头拥挤**（2026-11-24，用户截图反馈）—— **已落**：
  目录名 `flex:1 + min-width:0` 可省略号收缩；`当前`/`刚刚`/条数 `flex:none + nowrap`（条数仍靠右）；
  `.session .meta` 同样不换行。真页面截图 `/tmp/dsh-sidebar-spacing.png`。
- [x] **Web 打开文件接线补齐**（2026-11-24，issue #89 截图验收抓到）—— **已落**：
  补 `FilesTab` 外部打开 effect（此前漏提交）、`open_file` 请求带工作区 `相对路径`（`ui.rel`）、
  `Dock.workspaceRoot`（非 git 项目 facts 没有 root）、页面派发 `daluo:page-ready`（启动动画 45s 兜底）。
  - 判据：单测 + headless Chrome 真页面（预览打开并定位第 7 行）；截图 `/tmp/dsh-open-file-web.png`
- [x] **TUI 文件预览面（#89 TUI 部分）**（2026-11-24）—— **已落**：
  右侧非模态侧栏（`spec/tui.md` 预览节）：模型 `open_file` → 预览栏显示文件内容并定位目标行；`Esc` 关闭
  （消息区滚动状态不动 ⇒ 回原视口）、`PgUp/PgDn` 滚预览、输入区仍可打字；二进制/非 UTF-8 如实说。
  - 判据 → `TODO-archive/2026-11.md` §「TUI 文件预览面」与 `packages/cli/test/tui-preview.test.ts` + 真 pty e2e
- [x] **模型主动请求打开文件（#89 打开通道）**（2026-11-24）—— **已落**：
  新增 `open_file` 工具（只发界面请求、不读内容；工作区普通文件校验，无 UI 订阅者 fail loud）+ 进程内
  `界面请求流` + `LiveHub` 按会话排队/`/live` 补发一次 + Web `ui` 帧解析接到既有 `openFileSignal` 行定位通道。
  TUI 预览面仍留 #89 剩余面。
  - 判据 / 边界 → `TODO-archive/2026-11.md` §「模型主动请求打开文件」与 `spec/open-file-request.md`
- [x] **工具卡「看文件」→ 打开预览并定位行**（2026-11-24，GitHub issue #89 的 Web 部分）—— **已落**：
  结构化入参取路径/行号（不猜正文）→ `App.openFileSignal` → Dock 切「文件」→ 预览从目标行附近开页、
  高亮并滚到可见；顺带修行号错位。边界：模型主动请求通道与 TUI 预览面仍未做（留在 #89 剩余面）。
  - 判据 / 落法 / 边界 → `TODO-archive/2026-11.md` §「工具卡『看文件』」与 `spec/web-files.md` 演进节
- [x] **外部文件改动主动提醒**（2026-11-24，GitHub issue #90）—— **已落**：
  `file-gate` 完整读留「字节指纹 + ≤32KB UTF-8 正文」基线；`agent/file-change-reminder.ts` 每请求前扫
  `mtime → 指纹 → 变化片段`（10 文件 / 2KB / 8KB 预算，超预算留到下一轮），经 `context/injected` 主动告知；
  报后刷新基线 ⇒ 只说一次且随后 `edit` 不被陈旧门拒。
  - 判据 / 落法 / 边界 → `TODO-archive/2026-11.md` §「外部文件改动主动提醒」与 `spec/file-change-reminder.md`
- [x] **发布防护 + tracked 体积闸**（2026-11-19，GitHub issue #72）—— **已落**：
  7 个内部包补 `private`、cli/core 补全 publishConfig；新增 `check:publish-guard`（非 private 必须
  publishConfig + LICENSE）与 `check:tracked-budget`（`git ls-files` 总量 + `.scratch`/`spec`/归档分项上限，
  `--tighten` 只降不升），两闸进 check 链与 gate-registry。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「发布防护 + tracked 体积闸」
- [x] **工程收尾：构建原子化 / CI / 文档漂移**（2026-11-19，GitHub issue #71 / #55 / #66）—— **已落**：
  #71 构建原子化（dist.tmp 换名、manifest 成功后才原子写、包发现扫目录、BUILD-STAMP 进 verify-install）；
  #55 ~~`.github/workflows/check.yml` + 同形守卫~~ **已撤（2026-11-23，用户决定）**：workflow 与守卫测试已删，
  门禁回到本地 pre-commit（理由见 `spec/tech-stack.md`「为什么撤」；`--no-verify` 仍可绕过是显式接受的边界）；
  #66 三处自我声明更正（blind-spot「已发布」/ README「校验归档口径」/ assertTimeoutLadder 接进心跳装配）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「工程收尾：构建原子化 / CI / 文档漂移」
- [x] **四类加固**（2026-11-19，GitHub issue #63 / #62 / #65 / #64）—— **已落**：
  #63 env 脱敏补 PAT/CREDENTIAL/AUTH 与「值里带 user:pass@ 的 URL」；#62 证据凭证探针扫 `.daluo/sessions`；
  #65 async registry `clearFinished()`（`/tasks/clear` 一起清）；#64 `daluo serve` 启动收一次孤儿。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「四类加固」
- [x] **压缩重注的读权限边界**（2026-11-19，GitHub issue #51）—— **已落**：
  `recentTouchedPaths` 只收成功结果（policy 拒绝/`{error}` 不算）；`buildCompactionAttachments` 按
  `ctx.workspace.cwd` 可及根再判一次，缺省不重注（fail-closed）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「压缩重注的读权限边界」
- [x] **server 并发审批通道 + web 流式死链路**（2026-11-19，GitHub issue #70 / #69）—— **已落**：
  #70 审批/提问通道按会话 logFile 取（`Map<logFile, AskChannel>`），A 结束不再清掉 B 的通道；
  Guardian 确认改接「唯一活动会话」接缝（并发时 fail-safe 偏拒）；
  #69 `sendPrompt` 带 `stream: true`、`useThread` 消费 `/live` 增量（`liveFrames.ts` 纯函数折叠）+ dropped 提示。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「server 并发审批通道 + web 流式死链路」
- [x] **git hook 环境脱敏 + subagent_send 续跑工具集**（2026-11-19，GitHub issue #61 / #68）—— **已落**：
  #61 `gitSpawnEnv` 复用 `scrubbedParentEnv`（仓库 hook 读不到父进程密钥）；#68 后台 spawn 记录工具集、
  `subagent_send` 续跑原样传回（续跑那轮真能调 read_file）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「git hook 环境脱敏 + subagent_send 续跑工具集」
- [x] **会话日志与会话级串行两处缺陷**（2026-11-19，GitHub issue #67 / #59）—— **已落**：
  #67 `tool/intent` 孤儿落盘前拒收 + fold 具名损坏跳过（坏日志不再让会话永久打不开）；
  #59 `createAgentSession` 内部会话级串行队列（内存载体并发 run 不再撞 seq）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「会话日志与会话级串行两处缺陷」
- [x] **传输/进程两处缺陷**（2026-11-19，GitHub issue #52 / #57）—— **已落**：
  #52 非流式响应体也受 `timeoutMs` 约束（`LlmTimeoutError`，不永久挂起）；
  #57 后台 `stop` 改 TERM→宽限→KILL、状态等进程退出才落 `stopped`（不再先改字；task_stop 回执改「已请求停止」）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「传输/进程两处『卡住/撒谎』缺陷」
- [x] **agent/session 三处健壮性缺陷**（2026-11-19，GitHub issue #53 / #58 / #60）—— **已落**：
  #53 annotator 链一次失败不再毒化整条链；#58 reply 只扫本轮消息（零文本时不再回落到上一轮）；
  #60 提问接 run signal（中断后 `abandoned` 收尾，不留 pending）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「agent/session 三处健壮性缺陷」
- [x] **policy/sandbox/cli 三处安全边界缺口**（2026-11-19，GitHub issue #50 / #56 / #54）—— **已落**：
  #50 凭据门补 `$HOME`/`${HOME}`/`$PWD` 展开（未知变量+凭据形状 ⇒ ask）；#56 `readOnlyRoots` 进沙箱输入
  （`沙箱规格` 单一构造点，bwrap 里技能目录真能读）；#54 项目 `.env` 不许开 `DALUO_DANGER`（出声忽略）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「policy / sandbox / cli 三处安全边界缺口」
- [x] **policy 硬拒三处字符串级绕过收口**（2026-11-19，GitHub issue #73 / #74 / #49，原 #75 已并入 #49）—— **已落**：
  `tokenizeSegment` 补 POSIX 反斜杠语义（含续行 / ANSI-C，#73）；shell 解释器选项解析：簇 / 带值选项 /
  PowerShell 编码命令 / env `-S`（#74）；`BashRule.参数集合` + multi-call（busybox/toybox）展开 + `rm -r` 改 ask（#49）；
  命令替换里的 ask 也生效。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/2026-11.md` §「policy 硬拒三处字符串级绕过收口」
- [x] **run 收尾后进程被后台任务吊住**（2026-11-19，GitHub issue #48）—— **已落**（`shutdown()` + `unref` +
  结构化输出 `background_tasks_pending`；墙钟 60388ms → 383ms）。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「run 收尾后进程被后台任务吊住」
- [x] **皮肤中心设置页增强（2026-11-20 对照 dsh 皮肤页）** —— 皮肤落地页从「卡片 + 2 滑杆」补到：
  · 皮肤中心总开关（关掉整层不画、设置保留）；
  · 主题预览 亮色/暗色（切 previewLight/Dark）；
  · 滑杆：背景遮挡（`--dsw-skin-scrim`）、空对话/有对话背景模糊（按 `.turn` 有无选值、壁纸 blur）、
    输入卡模糊（`.composer` backdrop-filter）；
  · 动作：验证完整性 / 全部更新 / 全部卸载（写 off 后刷新）。
  **气泡不透明度未做**（大罗没有气泡底元素，做了是空壳，如实不装）。
  验证：`node --check` 通过；`/plugin-assets/dsh-skin/plugin/client.js` 已含新代码（硬刷新）；
  `spec/dsh-plugin-adaptation.md` 记录。
- [x] **修皮肤全局 `:focus-visible` 套到输入卡（2026-11-20 用户反馈）** —— 反馈「清缓存后蓝色选中框
  还在」：skin `patches.css` 的全局 `:focus-visible{outline:2px solid accent}` 转换后特异性
  （0,2,0）盖过 `.composer textarea{outline:0}`（0,1,1）。处置：皮肤 CSS 之后追加**组件重置层**
  （`html[data-dsh-skin] .composer textarea:focus(-visible){outline:none}`，input 同理），
  其它元素的皮肤 focus 规则保留。`spec/dsh-plugin-adaptation.md` 记录；serve 已重启（硬刷新）。
  验证：`/plugin-assets/dsh-skin/plugin/client.js` 已含重置层；typecheck 不受影响（fixture JS）。
- [x] **运行中进度行分三态（2026-11-20 用户反馈）** —— 反馈「输出完了，为什么状态还没结束」：
  `运行中` 由服务端 `/running` 轮询决定（`ConversationView` 2s 一次），文本输出完不代表 run 结束
  （agent 可能还在后续请求/工具/等确认/stalled provider）。进度行现在分三态：
  · 有挂起提问/审批 → 「等待你确认（N 条待回答）」；
  · ≥15s 无新事件 → 「已 N 秒无新输出（仍在跑，可停止）」；
  · 否则「思考中，用时 N 秒」。
  验证：typecheck exit 0；vite build 通过；lint 绿。`spec/web-ui.md` 决策 86 同步。
- [x] **弹层关闭口径统一（2026-11-20 用户口径）** —— 权限档 / 模型 / @ 候选 / 斜杠指令的弹层
  此前只靠"再点一次触发器"关；现在通用 hook `useDismissPopover`：**点空白区 + Esc** 都关
  （容器=触发器+弹层；Esc capture 阶段 stopPropagation，只关弹层不触发全局快捷键）；权限档与
  模型菜单互斥打开。右栏 `+` 菜单、输入卡下方环境条菜单同一口径（环境条补 Esc）。
  验证：typecheck exit 0；vite build 通过；lint 绿。`spec/web-ui.md` 决策 85 同步。
- [x] **上下文环微调（2026-11-20 用户口径）** —— 「上下文后边不需要加横线，百分比放在圆圈内部」：
  环 18→24px、半径 9.5、中心 8px 读数（tabular-nums，100% 也不溢出），删掉环旁那根「—」；
  无读数（`ctx —`）只画空环。`spec/web-ui.md` 决策 84 同步。
  验证：typecheck exit 0；vite build 通过；lint 绿。
- [x] **顶栏不再展示模型名（2026-11-20 用户口径）** —— 删掉 TopBar 里写死的 `deepseek-v4` chip
  （模型选择只在输入卡，数据来自真实 `/models`）；spec/web-ui.md 决策 83 同步。
  验证：typecheck exit 0；vite build 通过；lint 绿。
- [x] **启动动画自定义分区页（2026-11-20）** —— 不再只用通用行页：新增客户端模块
  `src/client/page.js`，注册 `settings.section` 并 `forPlugin: 'boot-animation'` 认领。
  页面：行为设置（总开关/淡出时长/进入方式/声音/点击进入/提示文字）+ 片段网格（同源 video
  悬停预览、单片段开关、**试播**一次性覆盖层）+ 验证素材（HEAD 每个片段 URL）。读写仍走
  `GET /plugin-ui` / `POST /plugin-ui` / `boot.json`，未新开通道；宿主 `PluginPageSeam` 加可选
  `clientModule`（老夹具缺了只是少设置页）。真 serve：manifest 列出 boot-animation 模块、
  `page.js` 200（9,790 字节）、boot.json 4 片段可读。验证：boot 包 54 例全绿；typecheck exit 0。
  `spec/plugin-ui.md` 记录（通用分区→自定义页的演进）。
- [x] **启动动画插件安装 + 通用分区实测（2026-11-20）** —— 装 `@daluo/plugin-boot-animation`
  （素材只读引用本机 dsh profile 的 4 段视频，不复制进仓库），并给它的设置行补 `pluginTitle:'启动动画'`。
  真 serve 验证：`/plugins` 三条 user 插件 active；`/plugin-ui` 有 10 行 `boot-animation:*` 且带
  pluginTitle；`/plugin-data/boot-animation/boot.json` 列出 4 个片段；`/` 注入 `boot-screen.js`；
  按「前缀归组 + 未认领」规则算出的分区 = `[{id:boot-animation,title:启动动画,rows:10}]`
  （popo/skin 因自定义页被排除）——**通用分区规则第一次在真插件上生效**。
  验证：boot-animation 包 54 例全绿；typecheck exit 0。`spec/plugin-ui.md` 记录。
- [x] **设置面板：每个插件一个独立分区（2026-11-20 用户口径）** —— 原话「不是 popo 机器人独立分区，
  而是插件就需要独立分区」。实现：按 `/plugin-ui` 行的 id 前缀自动归组，生成每插件一个分区页
  （标题优先行上的 `pluginTitle`，其次 `/plugins` 的 `card.title`）；客户端插件注册
  `settings.section` 带 `forPlugin` 认领后不再生成通用分区（POPO/皮肤不重复）；「插件」页只留
  插件管理，不再混排设置行；POPO 自定义页补齐「通道设置」卡（其余 5 行不再无处可改）。
  判据：`packages/web/test/pluginSections.test.ts` 4 例（归组/标题优先级/认领去重/排序）；
  core `pluginTitle` 透传；typecheck exit 0；vite build 通过；lint 绿。
  `spec/plugin-ui.md` 演进节 + `spec/web-ui.md` 决策 82 同步。
- [x] **右栏「开始」启动页（2026-11-20 用户截图口径）** —— 右栏页签新增 `开始`（`+` 菜单可选；
  缺省页签升 v3 后首个页签就是它），页内六个入口**全部接真动作**：工作区文件（切 files）、
  代码审查和变更（切 Diff）、新建终端（切 term + 新建 PTY 信号）、浏览器（新标签打开当前页面）、
  会话数据诊断（切轨迹页）、更多工具（命令面板）。浏览器原生保留键（⌘P/⌘T/⌃`）在网页里抢不到，
  故**不印快捷键提示**（不造假 affordance）；App 把 `onOpenTrajectory`/`onOpenPalette` 注入 Dock。
  验证：typecheck exit 0；vite build 通过；lint 绿。`spec/web-ui.md` 决策 81 同步。
- [x] **右栏页签正名「变更」+ 删宽度读数（2026-11-20 用户口径）** —— 用户最终口径是「变更」
  （`Diff` 只活了半天）：页签/`+` 菜单/浮出标题/rail tooltip 统一 `diff → 变更`，页脚 title 与
  回合改动卡指路文案同步；页签行里常驻的 `420px` 宽度读数删除（拖宽功能保留，宽键提示仍在
  drag handle 的 title 上）。验证：typecheck exit 0；vite build 通过；lint 绿。
  `spec/web-ui.md` 决策 87 同步。
- [x] **右栏页签正名 `Diff`（2026-11-20 用户口径）** —— 「是 diff，不是改动」：Dock 页签类型标签
  与 `+` 菜单项 `改动` → **`Diff`**；页脚入口 title「打开改动」→「打开 Diff」；回合改动卡里
  「右栏『改动』tab」的指路文案同步。文件数那句「N 个改动」保留（它说的是变更本身，不是页签名）。
  验证：typecheck exit 0；vite build 通过；lint 绿。`spec/web-ui.md` 决策 80 同步。
- [x] **上下文用量改成环形图（2026-11-20 用户口径）** —— 输入卡里 `ctx 0%` 的纯文字换成
  18px SVG 环 + 中心读数：环按百分比画弧（`stroke-dasharray/offset`，不引图表库），
  ≥80% 琥珀、≥95% 红、解析不出（`ctx —`）画空环不猜；悬停给完整文案。解析与档位抽成纯函数
  `ctxUsage.ts`（负/越界钳到 0–100）。
  验证：`packages/web/test/ctxUsage.test.ts` 3 例（解析容错/钳位/边界档）；typecheck exit 0；
  vite build 通过；lint 绿。`spec/web-ui.md` 决策 79 同步。
- [x] **空态「计划模式」chip 可切（2026-11-20 用户口径）** —— 此前 EmptyView 没给 Composer 传
  `onTogglePlan`，chip 点了没效果；且 `/chat` 没有请求级计划模式入口。现在：EmptyView 三态
  （没动过/开/显式关）→ `POST /chat {planMode}`；服务端 true=runner `always`（循环前 append
  `plan/mode`，`/thread` 投影 true）、false=`off`（连 auto 都不跑）、不给=宿主默认；非布尔 400 且
  零 LLM 调用。会话建好后的切换仍走 `POST /plan-mode`。
  验证：`packages/server/test/chat-plan-mode.test.ts` 2 例（true/false 投影 + 非法值 400 零调用）；
  typecheck exit 0；vite build 通过；lint 绿。`spec/plan-mode.md` 演进 + `spec/web-ui.md` 决策 78 同步。
- [x] **模型选择器：搜索框 + 供应商展示（2026-11-20 用户口径）** —— 此前菜单是 `data.ts` 的
  演示三行（deepseek-v4 / fast / claude），点击只改本地 state、不真的切模型。现在：菜单数据来自
  真实 `GET /models`（当前模型 + `groups` 按供应商分组 + 平铺清单）；加**搜索框**（按模型名/供应商
  过滤）、**按供应商分组展示**（组头=供应商名、当前供应商标「当前供应商」、行内再标供应商与上下文窗口）；
  点选走 `POST /session-model`（带 session = 只改本会话；不带 = 改新会话默认）并回读 `/models`，
  失败在菜单里显原话。空搜索无结果给提示。
  验证：真 serve `/models` 读到 current=deepseek-flash、两组供应商（ai.yunxinapi.com 181 模型 /
  api.deepseek.com 2 模型）；typecheck exit 0；vite build 通过；lint 绿。`spec/web-ui.md` 决策 77 同步。
- [x] **网页输入卡 `!` 本机命令（2026-11-20 用户口径）** —— 此前 `!` 只把字符塞进草稿，发送时
  当普通正文发给模型（用户实测「没什么效果」）。现在：以 `!` 开头 → `POST /shell` 一次性执行，
  结果卡显示在输入卡内（命令/状态/退出码/输出/截断/耗时 + 「不进会话日志（模型看不到）」），
  不调 `onSend`、不落事件。服务端有界：命令 ≤8,000 字符、超时 120s、输出 ≤64KB（超了标 truncated）；
  非零退出码走 200+`ok:false`；空命令/坏 body 400、无身份 401。信任面与网页终端面板同域
  （不是越权近路）。`spec/web-shell.md` 立项、`spec/web-ui.md` 决策 76 同步。
  验证：`packages/server/test/shell.test.ts` 2 例（真跑 + 身份/参数门）；route 条数 93→94 三处同步；
  typecheck exit 0；vite build 通过；lint 绿。
- [x] **环境条三个选择器可点（2026-11-20 用户口径）** —— 输入卡下方「本地 / 工作目录 / 分支」此前是
  硬编码死按钮；现在：
  · 工作目录：`GET /workspaces` 列可切换根 → `POST /workspace` 切根 → 刷新页面（有会话在跑服务端 409）；
  · 分支：**新增** `GET /git/branches` + `POST /git/branch`（只认本地分支，先 `rev-parse --verify
    refs/heads/<名>` 验真；名字门拒 `-` 开头/控制字符；有会话在跑 409）→ 切换后刷新；
  · 本地：执行环境说明（本地机 ✓；远端执行标「未支持」）。
  验证：core branches 3 例（真仓库切分支 HEAD 真动/名字门）、server git 端点 +2 例（列表/切换/400）、
  route 条数 91→93 三处同步；typecheck exit 0；`vite build` 通过；lint 绿。
- [x] **输入卡聚焦去蓝框（2026-11-20 用户口径）** —— 删掉 `.composer:focus-within` 的 accent 描边
  与 3px 光晕（暗色同款一并删），点击输入卡不再出现蓝色选中框；`spec/web-ui.md` 决策 74 同步。
  验证：`vite build` 通过；浏览器人工验收（无自动化 DOM 判据）。
- [x] **右栏 Dock 改动态页签（2026-11-20 用户口径）** —— 去掉「三栏/双栏/单栏」布局切换，
  改 `＋` 新增页签（文件/终端/改动）+ 页签 `×` 关闭（关最后一个 = 收起右栏）；页签列表与激活项
  localStorage 持久化（坏值回落缺省三页签）；浮出/固定/拖宽/rail/terminal/footer 行为不变。
  验证：`npm run typecheck` exit 0；`vite build` 通过；lint 绿。改动 `packages/web/src/components/Dock.tsx`
  + `styles/app-dock.css`（页签关闭/新增菜单样式）；`spec/web-ui.md` 决策 73 同步。
- [x] **B1 CLI 完整形态** — `spec/b1-cli.md`，commit `ebc39fb`：daluo ls 会话列表 + 错误分类 + usage 完善
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「B1 CLI 完整形态」
- [x] **B2 TUI / B3 server**（product-v1 换壳生长点）：B2 ink 交互面板 `0a338c1`（spec/roadmap B2 节，含 `daluo tui` headless）；B3 server 最小 HTTP 壳 `118e260`（spec/b3-server.md，外部可调 agent 会话 + /sessions 列表）

### C3 演进：write/edit 后置诊断注入（compat C3 后续小闭环）
- [x] **write/edit 后置 LSP 诊断** — spec/c3-lsp.md 演进，commit `ac95308`（core）+ `2dbd5a2`（产品接线）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「write/edit 后置 LSP 诊断」

### C2 演进：remote streamable-http + 产品多 server 装配
- [x] **MCP remote http + 多 server 装配** — spec/mcp-client.md 演进，commit `13a1d50`（core）+ `42c6208`（产品）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「MCP remote http + 多 server 装配」

### 工具对齐（5 批程序，spec/plan；逐批交付）
- [x] **批1：LSP 单 manager 收敛 + lsp 工具接产品** — spec/c3-lsp.md 演进2，commit `741a2f1`（core）+ `ba05e29`（cli）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「批1：LSP 单 manager 收敛 + lsp 工具接产品」
- [x] **批2：进度+交互+网络** — `34d6ac5`（todo）+ `f2588f5`（ask_user_question）+ `4d980bf`（web_fetch）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「批2：进度+交互+网络」
- [x] **批3：编辑+会话检索** — `73d783c`（multiedit）+ `af135a6`（session_search）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「批3：编辑+会话检索」
- [x] **派生索引：session_search FTS5 索引** — 首个派生索引实例（`spec/derived-index.md` C1–C7 落地）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「派生索引：session_search FTS5 索引」
- [x] **批4：计划模式+目标** — `720f857`（plan 模式 + goal）  - plan/mode + goal/set 事件（fold state.planMode/state.goal）；enter/exit_plan_mode 工具对 + goal 单工具 operation 判别
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「批4：计划模式+目标」

### 插件体系（2026-11-20 起：pluginUi 扩 + dsh 社区插件吸收）

- [x] **pluginUi 扩 `text`/`secret` 行 + web 渲染补回**（2026-11-20）—— 起因：社区插件（首个目标 popo-channel 的
  appKey/appSecret）需要非枚举配置，而插件行只有 toggle/select。同轮发现 P6 换 React 外壳后旧页 `#plugin-rows`
  被删，`/plugin-ui` **一度没有任何 UI 消费方**（端点与 server 判据还在）——一并补回设置页的「插件设置」区块。
  - 落点：`packages/core/src/plugin/ui.ts`（kind 扩 / `PLUGIN_UI_SECRET_MAX` / `viewOf` 不回显 secret / 回执不含明文）、
    `packages/web/src/api.ts`、`packages/web/src/pluginUiForm.ts`（纯函数）、`packages/web/src/components/PluginSettings.tsx`、
    `packages/web/src/styles/app-panels.css`；`packages/server/src/ui-routes.ts` **零改动**（校验只有一份，新 kind 自动覆盖）。
  - 验证：core `test/plugin/ui.test.ts` 11 例（新增 3：形状 / 上限与空串 / secret 不回显）、
    web `test/pluginUiForm.test.ts` 5 例全绿；`npm run typecheck` exit 0。`spec/plugin-ui.md` +
    `spec/plugin-ui-history.md` 同轮同步。

- [x] **P0：转换契约 + 扫描器**（2026-11-20 落地）—— `spec/dsh-plugin-adaptation.md`（proposed：A/B/C 车道机器判据、
  扫描器契约、溯源/许可/降车道规则、dsh→大罗服务映射表）+ `scripts/adapt-dsh-plugin.ts scan`
  （只读扫描：两半静态面 / 车道 / 缺口 / dsh 残留，退出码 0/1/2）。
  - 验证：`packages/core/test/scripts/adapt-dsh-plugin.test.ts` 8 例全绿（四车道 / 清单问题 / 残留 / 5 个纯函数 /
    CLI 0-1-2）；**变异 2/2 真红**（车道判据改成恒 A ⇒ 4 例红；非 dsh 包 exit 1 改成 0 ⇒ CLI 用例红，见 commit message）；
    真机 5 个插件读数落 `spec/dsh-plugin-adaptation.md` 实测表 + `.scratch/dsh-plugin-adaptation/scan-2026-11-20.json`；
    `npm run typecheck` exit 0。
- [ ] **dsh 社区插件转换车道（P1→P3）** —— 方案见 `.scratch/dsh-plugin-adaptation/README.md`；
  用户 2026-11-20 拍板：自研客户端插件运行时 + dsh 兼容 façade；首个目标 popo-channel（先宿主桥 + 设置行）。
  - [x] **P1 切片 1：popo-channel 配置与状态面**（2026-11-20 落地）—— 新包 `packages/plugin-popo-channel`：
    6 行设置（`text`/`secret` 新 kind 首次真实使用）、只读状态 JSON（`phase: config-only`、不含凭据/正文）、
    配置文件 `<userConfigDir>/popo-channel.json`（XDG / 原子写 0600 / 坏文件不覆盖）。
    验证：19 例全绿（config 7 / status 3 / plugin 6 / 真装配 3；真装配走真注册表，写凭据落盘 0600、
    状态 configured、状态 JSON 无明文）；`npm run typecheck` exit 0；dsh 版差异见包 README。
  - [x] **P1 切片 2：长连接 + 回合桥**（2026-11-20 落地，代码与判据）—— 长连接收 POPO 消息
    （STOMP/退避重连/去重）→ 大罗 `POST /chat` 跑一轮 → 回复发回原会话；会话映射持久化
    （`popo-channel-state.json`，0600 / 坏文件不覆盖 / 16 条淘汰）。验证：包内 **48 例**离线判据全绿
    （假 fetch/WebSocket/定时器）+ 真装配 3 例；typecheck exit 0；lint/budget 绿。
    **真跑验收已做**（2026-11-20，活体）：隔离 serve（3917，插件条目走临时 plugins.ts，凭据只落 /tmp 0600 文件）
    → `phase: connected`（robotUid `fa6dbd3b@app.robot.popo.com`，握手 token→onceToken→wss→STOMP→SUBSCRIBE 全真）→
    用户在 POPO 私聊发「你好，报一下你现在用的模型」→ 状态面出现 chats 映射
    （`1:wb.zhangzhi05@mesg.corp.netease.com` → `s-1795150747349.jsonl`）→ 大罗会话日志含 `message/user` +
    3 轮 tool 往返 + 最终 `message/assistant`（答复模型名）→ POPO 收到回复、`lastError` 为空。
    测试产物（临时会话/状态映射/凭据副本）已清理，仓库内无凭据（grep 0 hit）。
  - [x] **P1 切片 3：会话指令 + 审批/提问转发**（2026-11-20 落地）—— 指令只认 `/help` `/new` `/stop` `/status`
    （绝对路径不会被当命令）；审批转发走 `GET /events` SSE：回合中 `ask/requested` → POPO 文本 + 编号选项 →
    用户回复经 `POST /answer` 送回；命令与应答**不进串行队列**（否则自锁）；新会话**先起名再跑**
    （`s-popo-<hash>-<ts>.jsonl`），回合一开始就能订阅事件流；状态面加 `pending`（待确认数）。
    验证：包内 **56 例**全绿（新增 bridge 6 / SSE 2；含「回合中审批 → 回 1 → answer(optionId) → 回合继续」的
    完整时序用例，chat 用可控 Promise 证明应答不被队列卡住）；typecheck exit 0；lint 绿。
    **真跑验收已做（2026-11-20，装进真实 profile）**：`~/.config/daluo/plugins.ts` 装条目 +
    `~/.config/daluo/popo-channel.json`（0600）凭据；serve 3000 上 `phase=connected`。活体两链：
    ① `ask_user_question`（question 带 4 选项）→ POPO 收到【在问你】→ 用户回选项 → `ask/answered`
    （answer+selected，reason=user）→ 回合继续并复述；② 把会话切 `read-only` 后副作用 bash 触发
    权限确认（`ask/requested kind=permission`，permissionOptions 四选项）→ 用户回 1 → `ask/answered`
    `optionId=allow-once` → 命令执行；随后「读工作目录外文件」再次确认 → 同样放行 → 最终回复
    「写好了，读回内容为：popo-approval-test」。测试后档位已切回 `danger-full`；`pending=0`、`lastError` 空。
  - [ ] **popo 命令近似提示**（2026-11-20 真跑暴露）：用户把 `/help` 打成 `/he;p`（`l`→`;`）时被当普通提问
    白烧一轮模型。做法：文本以 `/` 开头且首词不认识、但与已知命令编辑距离 ≤1 时，回一句「你是要 /help 吗？
    （记）」，不送模型。触发条件已满足（真实误触 1 次）。
  - [x] **P2a：客户端插件运行时（原生大罗契约）**（2026-11-20 落地）—— 宿主接缝
    `pluginPage.clientModule({id,src})`（与脚本同一道同源路径门）+ 载体 `GET /plugin-client/manifest`
    （读同一份按根缓存装配）；web 运行时（清单 → 同源 ESM 动态 import → 槽位注册 → React 单例由宿主给）、
    槽位注册表（order/重复抛错/disposer/订阅）、v1 槽位 `conversation.composer.dock`；
    `fixtures/plugins/client-demo*` 人工可见验收夹具；`spec/plugin-client.md` 立项（并修订
    `spec/plugin-page.md` Out of Scope 1 的授权口径）。
    验证：core `page.test.ts` 7 例 / server `plugin-page.test.ts` 8 例 / web `pluginClient.test.ts` 6 例全绿；
    **变异 2/2 真红**（去掉同源校验 ⇒ core 红；去掉逐模块隔离 ⇒ web 红）；`npm run typecheck` exit 0；
    `vite build` 通过；lint/budget 绿。
  - [x] **P2b-1：skin-center 皮肤资产吸收（L1 token 转换器 + 加载器夹具）**（2026-11-20 落地）——
    结论：skin-center **不能当 dsh 客户端插件直接跑**（耦合在 host `tapIndex` / 整套 `--dsw-*` token /
    settings slot / remotes / DOM 语义适配器，造通用 façade = 复刻 dsh Web 运行时）；但**皮肤是数据资产**：
    `scripts/convert-dsh-skin.ts` 按 18 条显式映射把 `--dsw-*` 转成大罗 token（引用解析、缺值/未映射只报不猜、
    仓库不复制皮肤内容）；`fixtures/plugins/dsh-skin-loader.ts` + 客户端模块做消费端示例。
    **完整版**（同日）：背景媒体也吸收——有 backgroundMedia 时 `--dsw-skin-scrim: 1`（半透明面板）、
    `--theme-json` 产出 sidecar（light/dark src+scrim）、loader 把皮肤 `assets/` 挂成同源静态资源、
    客户端注入固定壁纸层并跟随 `html[data-theme]` 切遮罩；另有 `pluginUi` 皮肤选择行（写
    `<skinsDir>/active.json` 0600）。实测 blue-fantasy：映射 18 / 未映射 70 / patches+hooks 未吸收；
    **L2/L3 同日吸收**：L2/L3 规则保留并作用域到 `html[data-dsh-skin]`（`var(--dsw-*)` 改写、
    `@import`/`@font-face`/外部 URL 拒绝计数、`@media` 递归）；页面侧补语义属性
    （surface: root/sidebar/conversation/composer/details/settings；part: dialog/message-row/
    message-body/scrollport/composer-input/queue-dock/new-session）。实测 blue-fantasy：映射 23 / 未映射 65 /
    **作用域规则 103** / 拒绝 0 / 未解析引用 0；产出 CSS 25,253 字符；真 serve：theme.json 200
    （176 处作用域）、含 dialog 与 scrollbar 规则、壁纸仍 200（214,984 字节）。验证：转换器 12 例全绿。
    **设置页皮肤中心（同日）**：`spec/plugin-client.md` 新增 `settings.section` 槽位（带 `title` 元数据），
    设置页左侧出现「插件设置 → 皮肤」；dsh-skin 客户端插件实现卡片（预览图）+ 试穿/应用/恢复默认/
    当前激活 + 滑杆（面板透明度 `--dsw-skin-scrim`、壁纸模糊）；试穿走每皮肤只读端点不落盘，
    应用写 `POST /plugin-ui` 后刷新。边界：hooks 与远程市场不吸收。
  - [x] **POPO 设置页（`settings.section`，2026-11-20 用户走查口径）** —— popo-channel 插件新增客户端模块
    `client/page.js`：宿主「设置 → 插件设置 → POPO 机器人通道」出现独立分区（不再只是设置行）；
    页面 = 凭据表单（App Key/App Secret/AES Key，secret 只显示"已设置（留空不修改）"）+ 保存 +
    运行状态表（收消息方式/连接/机器人 UID/大罗服务/会话数/待应答）。写路径复用 `POST /plugin-ui`，
    没有新开写通道；数据读 `GET /plugin-ui` + `GET /plugin-data/popo-channel/status.json`。
    验证：popo 包 56 例全绿（含真装配接缝）；真 serve：manifest 列出 `popo-channel` 客户端模块、
    `page.js` 200（7,951 字节）、rows/status 可取（phase=connecting→connected、chats=1）；
    typecheck exit 0；lint/budget 绿。
  - [ ] **P2b-2：dsh 通用客户端插件兼容 façade**（`__ModuleLoader__.load` / `ctx.slots.*` / dsh client
    包注入 / locale/theme）——**等第一个真需要它的插件**再做（skin-center 已证明「跑原样」不现实；
    没有真实消费方前不预造，同决策 4 的顺序）。
  - P3：qiuya-tools + `daluo plugin add/dev`

### 工具注册表 + 元数据 + waterfall（对齐上游 dsh/sirius-base，spec/tool-registry.md）
- [x] **批 A** `6add4eb`：Tool 元数据字段（readOnly/pathScoped/fileAccess/shell/capability）+ ToolRegistry（scope 链 + restrict 跨链 + schemas 模型面白名单）
- [x] **批 B** `127e607`：policy 读 meta 消 5 处名字 if
- [x] **批 C** `71f9672`：file-gate/dispatch 查 fileAccess.op 消 9 处名字 if
- [x] **批 D** `40a4199`：runner/request-step 注册表装配消 5 处装配/判别 if
- [x] **批 E** `453c078`：waterfall 三阶段（tools/pre-execute·execute·post-execute）替代 before/tool + 哨兵 + afterEditDiag 注入

## 待办（重构欠账——代码质量收敛）

- [x] **内核边界收敛①：eval harness 搬出 core**（2026-11-05，架构审计第 1 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛①：eval harness 搬出 core」
- [x] **内核边界收敛②：computer-use 拆成能力包**（2026-11-05，架构审计第 2 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛②：computer-use 拆成能力包」
- [x] **内核边界收敛③：terminal 拆成能力包**（2026-11-05，架构审计第 3 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛③：terminal 拆成能力包」
- [x] **内核边界收敛④：事件词汇表冻结**（2026-11-05，架构审计第 4 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛④：事件词汇表冻结」
- [x] **内核边界收敛⑤：memory 引擎拆成能力包**（2026-11-05，架构审计第 5 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛⑤：memory 引擎拆成能力包」
- [x] **内核边界收敛⑥：LSP 引擎拆成能力包**（2026-11-05，架构审计第 6 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛⑥：LSP 引擎拆成能力包」
- [x] **内核边界收敛⑦：team+council 下沉**（2026-11-05，架构审计第 7 刀）—— **已落**。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「内核边界收敛⑦：team+council 下沉」
- [x] **dispatch 层 schema 校验**：tools.md 承诺「tool-loop 接入后收敛 run 内 typeof 校验到 dispatch 层」——zod 从 tool.parameters 生成校验器，删工具 run 内校验
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「dispatch 层 schema 校验」
- [x] **isTextPart/isToolCallPart guard 收敛**：fold/to-llm/runner 三处判别谓词重复 → 收进 schema.ts 导出复用，commit `903868b`
- [x] **工具名常量**：'read_file'/'write_file'/'bash' 字面量散落（policy.ts + tools）→ 单一 name 常量源，防改名静默失效，commit `bd90de1`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「工具名常量」
- [ ] **依赖模型自主性的冒烟测试需去随机化** — *2026-09-11 记；2026-09-14 复核：条件未触发，仍搁置*
  - `context` / `subagent` / `workflow` 三条 smoke 断言模型**自主选择**某工具，天然带概率——`workflow` 实测 3 次挂 2 次，曾随机误拦提交
  - **现状**：靠「不进 pre-commit」隔离；CI 已于 2026-09-21 撤销（`.github/` 2026-11-10 删除）——故暂无痛点
  - **触发条件**：若要让 smoke 进 CI/CR（如加真 key secret），需二选一：
  - (a) 显式引导（prompt 里点名该工具，把「自主选择」降级为「能否正确使用」）
  - (b) 对自主选择类断言加**重试**（N 次内成功即过），并标注是概率性验收
  - 判据：同一断言连跑 5 次须 5/5，否则是 flaky 不是验收
- [x] **页面资源的单文件体量**（2026-09-23 记）—— `ui/page.js` **456KB** / `ui/page.css` **176KB**，各是一个文件。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「页面资源的单文件体量」

## 待办（回炉工程——已实现件厚化，进度对齐 spec/refactor-plan.md）

> 回炉 = 对已实现件做块级重构厚化（非贴片），对照 claudecode/sirius 上游语义。范围/参考语义/判据见 `spec/refactor-plan.md`；**本区是 TODO 追踪入口，每块完成即在此勾 + 更新 refactor-plan 对应节**。

- [x] **回炉0 工具结果统一预算管线** — `spec/result-budget.md`，commit `9ff1f7a`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉0 工具结果统一预算管线」
- [x] **回炉1 transport** — commit `3409a23`（spec/llm-transport.md 演进节）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉1 transport」
- [x] **回炉2 工具集语义** — `60b5cbd`（2a 文件门地基）+ `9e30972`（2b 工具语义）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉2 工具集语义」
- [x] **回炉3 compaction** — commit `7d1589d`（spec/compaction.md 演进节）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉3 compaction」
- [x] **回炉4 policy/sandbox** — `1aedcb3`（spec/policy.md 演进）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉4 policy/sandbox」
- [x] **回炉5 memory recall** — `c945f9d`（spec/a4-memory.md 演进）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「回炉5 memory recall」

### 待办（提示词审计，机制用法引导层）

- [x] **prompt-pass** — `6c1d680`（spec/a2-plan-goal.md 演进）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「prompt-pass」
- [x] **L1 分层组装** — `d583190`（spec/a2-plan-goal.md 演进2）
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「L1 分层组装」

### 待办（静态/动态上下文对齐，参考 claudecode）

- [x] **动态上下文块** — `58a19d7`：agent/context-block.ts——会话指令/附注作独立 role:user 块（[context:kind]、4000 字符预算截断）前置到当前 user turn（对齐 claudecode attachments）；纯进程内不落日志
- [x] **静态 system 稳定化** — `58a19d7`：extraSystem/task 移出 system（system=core+行为模块+memory 字节稳定，前缀不漂）
- [x] **自动记忆会话治理** — `afba835`：跨轮去重（chat 共享 memorySession）+ 会话上限 20 + compaction 重置；不做 Anthropic context_management 兼容层（平台能力，本地预算/压缩/前缀稳定达成目标）

## 待办（LLM transport 缺口，2026-09-14 自审运行时暴露）

- [x] **首字节超时改为 env 可配** — `DALUO_LLM_TIMEOUT_MS`（≥1000，缺省不产生键）；三级取值：构造入参 > `config.timeoutMs` > 120s 默认。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「首字节超时改为 env 可配」
- [x] **LLM 致命错误的退出码**（2026-09-21 查，`2abd1f9`；结论按证据分三段——复现与脚本见
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「LLM 致命错误的退出码」

## 待办（对齐 dsh 的未闭环项）

> **从已归档的「`## 对齐 dsh Web 端（2026-09-15 规划）`」抽出**（2026-09-23 拆分 `TODO.md` 时）。
> 那一节 30+ 项、已落地 24+ 项，完整规划与落地经过**逐字归档**在 `TODO-archive/2026-09.md`（同名小节）。
> 这里只留**仍未闭环**的 5 条；条目文本**逐字取自原节**，不重写、不压缩。
> 注：`M2-10` 的「反馈」半与本文件「待办（新功能）」的「结构化人工反馈事件」是同一件事，改时两处一起勾。
## 开发纪律备忘

- pre-commit 已强制：`husky`（.husky/pre-commit → `npm run check`）。
- typecheck 零容忍：`npx tsc --noEmit`；test 全绿：`npm test`（vitest）。
- **真实冒烟与 pre-commit 解耦**：`npm test`（pre-commit）排除 `*.smoke.test.ts`。真实 LLM 测试**非确定**——workflow 冒烟要求模型自主选 workflow 工具，实测 3 次挂 2 次；当提交硬闸会随机误拦合法提交，逼人 `--no-verify`（比没有硬闸更糟）。真实冒烟走独立入口 `npm run test:smoke`（`vitest.smoke.config.ts`），用途 = **验收证据**（改完跑一次，通过即记入 TODO）。
- **冒烟不再静默跳过**：两个 config 都「存在才加载 `.env`」（CI / 干净 checkout 无 .env → 照常 skip，行为不变）。此前 vitest 完全不读 .env，7 个冒烟在每次提交里都是 `↓ skipped`，看着「全绿」却从未真连过 LLM。
- 改架构先落 spec/，改完**同一次 commit** 更新 spec。
- 完成判据：真实运行，源码残留「留口/stub」= 未完成。
- **测试非空转的判据**：声称「持久 / 可恢复 / 重放」的用例，必须由**全新实例读磁盘**（如 `EventLog.restore(file)`）验证；复用内存对象的「重建」是假测试。验证手法 = 变异测试：禁用对应写盘路径，该用例必须转红。
- **跨平台闸门（2026-09-12，Windows 全量可跑）**：此前 23 条用例在 Windows 上必红（本机跑 `npm run check` 无法通过 → 提交只能 `--no-verify`，违背「不绕过闸门」）。
  - 产品修：bash/background 按平台解析 shell（win32 → `bash.exe`，**不静默换 cmd**——POSIX 命令语义会漂）；`grep`/`glob` 输出路径统一正斜杠（agent 面路径 POSIX 形态）；`server` close 时**释放派生索引 sqlite 句柄**（Windows 不释放会锁住 `.daluo/index/*.sqlite`，删目录 EBUSY —— POSIX 允许 unlink 打开中文件，掩盖了该缺口）。
  - 测试修：CLI 路径断言用 `join` 构造（断言结构而非分隔符）；OS 沙箱激活用例 `skipIf(!hasActiveSandbox())`（对齐既有 `skipIf(!isDarwin())` 惯例——无沙箱平台恒 ask 才是正确行为）。
  - **去竞态**：并发 spawn「真并行」用例原用固定 30ms 窗口判重叠，满负载下会抖（bash 用例真跑后负载变重即暴露）→ 改**确定性屏障**（两个执行体都进入才放行，超时 fail 报「疑似串行化」）。
  - 注：`rm` 的 `maxRetries` 在 Windows 是**指数退避**（实测 10 次重试耗 34s，直接吊死 hook）——勿用它兜 EBUSY，要关句柄。
  - 验证：`npm run check` 全绿（**2026-09-13 更新为 1334 passed / 2 skipped 平台门**；原文写 1118，属数量漂移——能力差距审计 ⑤#5 点出），零 `--no-verify`。

## 安全边界横向实读（2026-09-22）—— `spec/compat-security.md`

**起因**：pi/ZCode 复评时我自己发现**安全轴是空的**（那份复评只评了缓存 / 会话边界 / 治理与测试）。

**做了什么**：按 `spec/compat-guards.md` 的同一体例（横向实读 + 可信度分级）新建
`spec/compat-security.md`——12 家 × 三个面（D1 边界放哪一层 / D2 授权粒度与撤销 / D3 注入面定性）+ 附带命令策略与脱敏。
**可信度如实标**：`pi`/`ZCode`/`daluo` 是本笔**亲读**（pi 与 ZCode 此前分别是「一行注记」与「零覆盖」）；
Tianshu/dsh/sirius/sirius-base/codex/claudecode/opencode 是**二手引用**本仓既有调研（`.scratch/agent-gap-research/{A,D,F,G}.md`）；
`wave-agent`/`spica`/`vega` **未覆盖**（无安全文档）。

**一句话结论**：四层（进程内档位 / OS 沙箱 / 信任门 / 远端容器）各家用**不同的子集**；
真正的分野不在「有没有闸」，而在**授权是不是一个可撤销、有作用域、有来源的对象**——
只有 Tianshu（授权总览页逐项撤销）与 pi（trust = **三态 `true`/`false`/`null` 清除 × 两作用域「持久 / 仅本会话」**）
把它做成了一等公民。**我们不是。**

**待办（按价值排序，未开工）**

## 对标其它 agent 产品：全量差距与待办（2026-09-21，485 条）

> **路线图入口**：这 485 条已按主题收敛成 7 条可执行工作流，见 `spec/agent-parity-roadmap.md`。
> 本节保留为底层清单（不动原条目，方便逐项勾选）；路线图是执行视图，不复述每一条。

> **溯源**：11 份只读调研报告在 `.scratch/agent-gap-research/`（A–K），主素材 `J-master-inventory.md`（485 条 × G1–G10 + P0/P1/P2 队列 + 明确排除 + 盲区）。逐条「学什么 / 解决什么问题 / daluo 现状 / 参考实现 `文件:行号` / 判据」= **`spec/agent-parity.md`**。
> **天枢不在本节范围**（已在上轮结论：`E-tianshu-source-map.md` / `B-reality.md`）。
> **现状三态**：`无` / `有（浅）` / `不确定`（`有（深）` 的条目**不列**——它已在本仓落地）。
> **已复核剔除队列（2026-09-21，本机反证据见 `spec/agent-parity.md` §0）**：`P0-08` `P0-19` `P0-24` `P1-02` `P1-76` `P2-11` `G2-13` `G2-46` —— J 判「无」但实为**已有**（durable inbox / 压缩熔断 / 两级结果预算 / 记忆失效判据）或**本仓 spec 已记 Out of Scope**（apply_patch / 孤儿进程清理，按同口径降 P3）。
> **落地口径**：每条实现时同步 `spec/agent-parity.md` 对应小节，并在本条目回填 commit hash + 真实验收结论（本仓「TODO 即更新」硬要求）；动到闸的条目按「规则必红过」在 commit message 里附违规样本变红记录。

### 优先级视图（202 条：P0 32 / P1 85 / P2 85）

> **本节口径（2026-10-14 第 126 批登记）**：P0/P1/P2 是**同一批条目（2026-09-21 立案的那份全量差距）的
> 优先级编号**，**不是第二份待办**：
> - **P0** 32 条 = **早期优先编号**，已**逐条去重**（映射与裁定见 `spec/agent-complete.md` 第 125 批：
>   绝大多数与 `G1–G10` 是同一件事；`P0-04` 口径与 `G5-47` 同步保持未勾）；
> - **P1** 85 条 = **打包视图**：每条的**括号里就是它包的条目**（例：`P1-75` 包 NDJSON 卫生守卫 / 失败不留
>   半成品 JSON / 退出码规范 / 程序化凭据 = `G9-06`+`G9-09`+`G9-03`+`G9-04`；`P1-76` 包 busy 入队 /
>   queued 回显 / abort 两级 / forceStop 先落盘 / 落盘串行化 / 状态唯一写入口 = `G9-44`…`G9-48`；
>   `P1-80` = `G8-20`+`G10-11`），逐条的落点在 `G1–G10`；
> - **P2** 85 条 = **按上游产品列的对标点**（每条带来源，如 `Aider（C§8.1）`），落点同样在 `G1–G10`。
> ⇒ 按惯例**不勾**（先例：`P1-28` 已随 `G7-20` 落地仍不勾；`P1-02`/`P1-76`/`P1-80` 原文自带
> 「已复核剔除」）。**判据**：一条 P 字条目若真有独立落点，它会在 `G1–G10` 里**没有对应条目** —— 抽查
> 168 条 P1/P2 与 G 标题的相似度：**42 条 ≥0.5**（近逐字）、43 条 0.3–0.5、83 条 <0.3（措辞不同但指同一
> 件事，如 `P2-60`「承诺/待办 ledger」= `G4-38` 未兑现承诺账本）—— 差异来自**粒度**（打包 vs 单条）
> 与**措辞**（上游视角 vs 本仓视角），不是新工作。

> 同一批差距的**优先级视图**（J 第 11 节的原生分档，每条带「为什么 + 参考实现 + 建议动作」）。
> 下方 G1–G10 是**同一批条目的主题视图**（485 条，每条带「现状 + 来源」）——两者互补，**条目会重合**。
> `spec/agent-parity.md` 第 2 部分另有一份**收敛版 36 条**（P0 8 / P1 16 / P2 12），是「只做最少的话先做这些」。

#### P0（32 条）

- [ ] **P0-04 交付验证硬门族 + 假绿检测（declaredFalseGreen）** —— **假绿检测那半已落（2026-09-22，`92d7297`）**：`exit 0` 不再等于验过——`agent/false-green.ts` 的**可审计模式表**（四条真跑取源 + 上游 `0 passed`）+ 事件级 `tool/result.falseGreen`（**不过结果预算**）+ 完成门拒收并点名（判据 +10、变异 5 条；详见 `spec/a2-plan-goal.md` A2b-7）。**硬门族的其余部分仍未做** ⇒ 本条**不勾**：daluo 唯一硬闸 completion-guard 是「命令文本正则 + 非 error + 非否定退出码 + 非假绿」，**仍可被不覆盖改动的命令绕过**（E§2#3、E§3#11/12：`worker-write-gate.ts:15-38`、`wave-gate.ts`、`evidence-gate.ts`、`delivery-gate-v2.ts`） —— **2026-10-14 第 125 批复核**：**保持未勾（2026-10-14 第 125 批：口径与 `G5-47` 同步）**：假绿那半已落（`false-green.ts` 可审计模式表 + 事件级 `tool/result.falseGreen` + 完成门拒收并点名）；硬门族**三件已落**（证据门/波间门/复现门），余一件（归因交付门）**不可移植** ⇒ 与 `G5-47` 一样**合集不勾**（不当事已完成）
#### P1（85 条）

> **2026-10-21 全族复核**（85 条逐条核过）：**已实现 51 / 部分 24 / 真未实现 4 / 待人工判断 2**。
> 逐条证据（`文件:行`）挂在 `spec/agent-parity-roadmap.md` 的「P1 族全族复核」节。
> 本族按惯例**不勾选**（见 `P1-28`/`P1-74`/`P1-80` 的注），实现状态只以那一节与行上「注」为准 ——
> **读这里的条目之前先看那一节**，否则会把已落地的当待办重新评估一遍（2026-10-21 我自己就撞了一次）。

- [ ] **P1-01 编码探测与 charset 尊重（read / grep / web_fetch）** —— 现在 GBK/UTF-16 一律按 utf8 读，静默 mojibake，模型看到乱码而非报错（D§1.1/§1.5；G#15） —— 注（2026-10-21 全族复核）：**已落地**，三处全覆盖；按 **P1 族惯例保持未勾**，只写注记（同 `P1-28`/`P1-74`/`P1-80`）。全族复核结论见 `spec/agent-parity-roadmap.md` §P1 族全族复核
  - 口令：**只认声明**（BOM / `Content-Type` 的 `charset=` / HTML `<meta charset>`）、**不认识就如实说**、**不猜**。全文 `packages/core/src/net/charset.ts`
  - `read_file`：`read-file.ts` 按字节读 + `解码文本`，解不干净时把「[编码] …」说明写进**模型可见正文**（不是日志）
  - `web_fetch`：`web-fetch.ts` 同一套解码，结果带 `decodeNote`
  - `grep`：两半都补了 —— ①「rg 缺席」的内置兜底（`8192959c`）；②**rg 在场**时零结果补扫非 UTF-8 文件（`69fbc1f2`，实测 `rg '中文'` 在 GBK HTML 上静默 `exit=1`）。补扫不读 `.gitignore`，命中时用 `notice` 明说
  - ~~原文~~「模型看到乱码而非报错」：落地口径是**如实标注**而非报错（乱码仍解出来，但附一句「可能是乱码」）—— 比 throw 更符合「不打断、不装假」
  - 判据：`grep-glob.test.ts` 5 条（兜底 GBK / 兜底 UTF-16 BOM / 真二进制仍跳过 / rg 在场补扫 / 补扫不被无条件触发）；变异各 1 条真红
  - **仍不做**：`rg --encoding` 那条路（要按文件猜编码才用得上，与本条「不猜」冲突）
- [ ] **P1-02 edit 多级降级寻址 + 相似度兜底 + 结构化补丁工具** —— 39 行精确匹配是当前最容易触发失败重试的点（G#9、G§1.2#1、G§1.3#1：`seek_sequence.rs:29-120`、`opencode/src/tool/edit.ts:217-520`） ⚠️**已复核剔除（见上）** —— 注（2026-10-23）：**已复核剔除，别再评估一遍**（2026-09-21 那条队列的原话：J 判「无」实为**已有**）。前两半早在：`agent/tools/edit-core.ts` 的 `字符相似度` + `找最像的段`（四级寻址 + 点名「最像的是第 N-M 行」）；第三半「结构化补丁工具（apply_patch）」是本仓 spec 已记的 Out of Scope；按 P1 族惯例保持未勾
- [ ] **P1-03 bash 超时自动转后台 + 三段式输出预算 + 命令语义表** —— 超时现在是失败而非「转后台继续」；exit code 也不是布尔（G#12、G#14、G§3#4；C§1.2） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-03` 行：`tools/bash.ts` 的「已转后台」、`agent/tool-result-budget.ts` 的头/中/尾三段、`agent/command-semantics.ts` 的 `interpretNonZeroExit`）；按 P1 族惯例保持未勾
- [ ] **P1-04 命令策略语言化（justification 随规则走 + 规则自带 match/not_match 单测 + 预检命令）** —— 现在的 bash DSL 只有前缀/正则，规则无法自证、无法解释（G#18：`execpolicy/README.md`；C§2.3） —— 注（2026-10-21）：**三件里两件早已在，真缺口是「规则自带 match/not_match 单测」**。取证：①justification 随规则走 = `规则描述` 是拒绝理由/确认条/`/permissions`/预检理由的**共用一处**，`policy.ts` 的 deny 分支把命中的规则原文带进 `reason`；③预检命令 = `daluo policy check '<命令>' [--profile …]`（`cli/src/policy-check.ts`，G6-16 那节），同装配跑判定、三态、报「会不会挂沙箱」。②真缺口：规则写了 `prefix` 之后到底会不会顺带放行 `npm test && curl …`，此前只能靠读源码（`tokenizeCommand` 对控制符一律 `ok:false` ⇒ 不命中）。修法：`PermissionRule.examples = {match?, notMatch?}`（设置里手写，脏项逐条丢、两边都空不留空壳）+ `校验规则自证(rules, metaOf, 基点)` **复用 `单条命中`** 真跑（工具不在装配/通配+prefix ⇒ `skip` 带原因，不假装通过），`/permissions` 逐行附 `自证 2/2` / `自证失败：反例「…」被命中` + 失败汇总行。判据 core 8 + 装配 3 + 壳 3；**变异 7/7 真红**（最要紧那条：把自证换成 `startsWith` ⇒ 「复合命令当反例」那条红 ⇒ 钉住「自证读的是真匹配器」）。**不做**：规则遮蔽检测（表级性质，归 P1-08）、启动期告警（要先回答「该不该打断开场」；重估条件见 spec）。详见 `spec/policy.md` 的「规则自带自证」演进节
- [ ] **P1-05 blocklist 解析真实程序 + 三层名单语义（allow/deny/block）** —— 现在靠 5 条子串，`bash -c`、绝对路径、引号技巧都能绕过（C§4.3、C§4.10#1；G#19） —— 注（2026-10-23）：**已实现**（`agent/policy.ts` 逐段逐层 argv 递归 + `agent/bash-command-scan.ts` 摊段——`bash -c`/`xargs`/`find -exec` 的内层也扫；block 档 = `DEFAULT_FORBIDDEN` 的 program 规则 + 无空格项的子串兜底）；按 P1 族惯例保持未勾
- [ ] **P1-06 审批决策缓存 + retry_reason + 缓存命令规范化** —— 同一条命令会被反复询问；复杂脚本无法稳定命中缓存（G#19、G§1.2#4、G§3#15） —— 注（2026-10-23）：**已实现，但粒度是工具级**（`authorization/session-grants.ts` + `policy.ts` 的会话授予：`allow-session` 之后本会话该工具免确认，只对可会话记忆的 ask 生效）。原文的「缓存命令规范化」没做，也不需要——缓存键不是命令字符串；按 P1 族惯例保持未勾
- [ ] **P1-07 命令前缀推导（命令+子命令）用于规则匹配与缓存** —— 规则与缓存都依赖稳定的命令标识（G#21） —— 注（2026-10-23）：**已实现**（`agent/bash-rules.ts` 的 `tokenizeCommand` 去壳 + `team/service.ts` 的 program 级匹配）；按 P1 族惯例保持未勾
- [ ] **P1-08 规则遮蔽检测与拒绝熔断** —— 「你这条 allow 永远不会生效」现在无人告诉你（G#20：`shadowedRuleDetection.ts:1-40`、`denialTracking.ts:12-15`） —— 注（2026-10-22）：**两半都落地了**。①拒绝熔断早就在（`agent/denial.ts` 的 3/20 两档计数）；②遮蔽检测此前**没有任何实现**，且 `spec/policy.md` 的 `G6-23` 那行写着「今天规则面很小，遮蔽要**规则多到互压**才成为真问题」——**这句是错的**：`deny bash ← rm` + `allow bash ← rm -rf` **两条**就能造出一条永远不生效的 allow，而 `/permissions` 把两条都列得整整齐齐、屏上任何地方都不说。修法：core `遮蔽检测`（完全遮蔽 = 域包含，`deny` 优先与书写顺序无关；部分遮蔽 = 无前缀 allow 被同工具带前缀 deny 挖掉一块；域包含**复用 `单条命中`** 而不是自己写前缀比较，判不了的（通配+prefix / 工具不在装配）如实不报）+ 两处呈现（`/permissions` 逐条带序号、TUI 起手一句只报完全遮蔽）+ 序号与 `/permissions rm <序号>` 同源。判据 core 8 + 壳 3 + 装配层 2（用**真实工具声明**判，不手造 meta），**变异 5/5 真红**。详见 `spec/policy.md` 的「演进：规则遮蔽检测」。按 P1 族惯例保持未勾
- [ ] **P1-09 Guardian 审查的上下文完整性 / 声明驱动高风险集合 / 结论通道 / 指纹复用**
  —— 注（2026-11-20）：**后两半已落**。①声明驱动：`Tool.guardianReview` → `toolMetaOf` → `exec.meta`，
  `isHighRiskTool(name, meta)` 认声明，**内置四个永不摘**；②指纹复用：稳定序列化（键序无关）→
  同形入参只审一次，只缓存 approve/deny（LRU 64），`review` 不缓存（要问人），`reuseVerdicts:false`
  可关。判据 +5 例（`packages/core/test/agent/guardian.test.ts`）。**仍缺**：上下文完整性（单轮无会话
  上下文给审查模型）与结论通道（review 之外的结构化审核理由通道）——前者要改审查载荷设计，后者无
  需求信号；重估条件见 `spec/permission-response.md` 演进节。详见 `spec/permission-response.md`
  的「Guardian 的声明驱动高风险集合 + 判定指纹复用」节。
 —— 现在单轮无上下文、硬编码四元组、review 被降级成 error、每次多一次 LLM 往返（D§5.1-5.4） —— 注（2026-10-23）：**半落**。已落：`agent/guardian.ts` 的 `parseStructured` + `GUARDIAN_VERDICT` 闭集 + review 走 `opts.confirm` 真问（不是降级成 error）。**仍缺**：高风险集合仍是硬编码四元组（`guardian.ts:65`），「声明驱动」与「指纹复用」没做；按 P1 族惯例保持未勾
- [ ] **P1-10 escalation 的 TTL / 一次性授权 / 降档 / 审计摘要**
  —— 注（2026-11-20）：**TTL + 审计摘要已落**（账本条目 `expiresAt`；`evaluateAuthorization(..., now)`
  过期即回落；续期算真变化；`ProfileEscalation` 接 `ttlMs` + 注入时钟，`summary()` 审计摘要由
  escalate 工具的 `action:'status'` 消费；CLI env `DALUO_ESCALATION_TTL_MS` 接线，坏值/空 = 不设）。
  判据 +5 例。**仍不做**：一次性授权（profile 是连续状态，无自洽语义；工具级 `allow-once` 已覆盖）；
  组织级审计出口归 P1-71。详见 `spec/authorization.md` 演进节。
 —— 「临时提升」实际是整会话永久，且只能升不能降（D§6） —— 注（2026-10-23）：**只有降档落了**（`agent/escalation.ts` + `authorization/ledger.ts`：撤销即回落、逐次从账本算）。**TTL / 一次性授权 / 审计摘要没做**——账本条目一律 `scope: 'session'`（`escalation.ts:9`），且至今没有真实调用信号；按 P1 族惯例保持未勾
- [ ] **P1-11 只读白名单与阈值可配** —— 现在要加一条只读命令得改源码（D§3.1、D§1.3） —— 注（2026-10-21）：**已修**。设置 `permission.readOnlyPrograms`（`string[]`）→ 装配层 → `PolicyConfig.extraReadOnlyPrograms` → `只读白名单(config)` 合并，不设与改动前逐字等价。两条边界是刻意的：**只加不减**（内置九个删不掉——「追加」不该让档位悄悄变严，收紧走 `permission.rules` 的 `deny`）、**放宽名单不放宽判定**（`jq x > /etc/f` 仍 ask）。判据 5 条 + **变异 4/4 真红**（含一次**假绿自我更正**：第一版 cli 判据「不传 ask 看问题数组为空」在接线断掉时照样绿——没有通道时 policy 直接 deny，`问题` 本来就空；改成数「问了几次」才抓得住）。详见 `spec/policy.md` 的「只读安全程序的可配面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-12 LSP：操作面扩展 / 超时如实标注 / server 自动探测与重启 / 配置字段可达** —— 「改完自动看诊断」在慢 server 上静默失效，且用户永远调不了超时（D§16.1-16.5） —— 注（2026-10-23）：**已实现**（`lsp/manager.ts` 三态「诊断 / 超时 / 失败」+ `lsp/tools.ts` 死过一次重启一次再试；操作面的边界见 `G2-57`/`G2-62`）；按 P1 族惯例保持未勾
- [ ] **P1-13 LSP 跨进程共享 typecheck 缓存 + 锁** —— 多 agent 并存时重复跑 tsc（E§1.2、E§3#6：`lsp/typecheck-cache.ts:282`） —— 注（2026-10-21）：**主体早已落地，缺的是「入口被文档教着绕过去」**。取证：`lsp/typecheck-cache.ts` 是**上游**路径，本仓的对应物是 `scripts/typecheck.ts`（`G2-56`，`spec/tech-stack.md`）——`tsc --noEmit --incremental --tsBuildInfoFile node_modules/.cache/tsbuildinfo` **跨进程共享**缓存 + `带锁运行`（陈旧锁三态接管、抢不到锁明确退出码 3），`package.json` 的 `typecheck` 早走它。实测冷 **4.59s** / 暖 **1.27s**（3.6×），两次 `npm run typecheck` 实测 1.64s / 1.55s ⇒ 复用成立。**真缺口**：锁的边界是「约定」，而 `CLAUDE.md`（第一读物）写着 `npx tsc --noEmit`、pre-commit 那行写 `npm test && npx tsc --noEmit`（实际是 `npm run check`）⇒ 规范教人走旁路。修法：文档三处改走 `npm run typecheck` / `npm run check`，并新增第 13 道闸 `check:entries`（`scripts/check-entry-commands.ts`）盯住「文档里的 tsc 命令必须带 `--tsBuildInfoFile`」+「接线必须指向带锁带缓存的入口脚本」。判据 7 条、**变异 4/4 真红**（其中 M3「把调用点改掉、注释里留着词」逼出第一版的字面量假绿，已改认语法）。**不做**：跨进程共享 **LSP server 进程**本身（那是另一件事，且 `DALUO_LSP_SERVERS` 特性在本机未启用 ⇒ 零命中）。重估条件：LSP 后置诊断真在多会话里被反复用起来（出现「同一项目起 3+ 个 tsserver」的现场）再谈共享 server。详见 `spec/tech-stack.md` 的「入口不许被文档教着绕过去」演进节
- [ ] **P1-14 工具两级预算（单结果 + 单消息聚合）+ 按最大块优先替换** —— 10 个并行工具各 40K 会把单条消息撑爆（G#11、G§3#23：`constants/toolLimits.ts:33-45`） —— 注（2026-10-23）：**已实现**（`agent/tool-result-budget.ts` 的 `applyBatchAggregate`：A 级单结果 50K、B 级单消息聚合 200K，按 `rawLen` 最大者先落盘）；按 P1 族惯例保持未勾
- [ ] **P1-15 按 token 预算的读工具 + 精确续读坐标** —— 现在的 read 截断不返回续读坐标，模型只能瞎猜（F§2B10、F§3#17：`budgeted-read.ts`） —— 注（2026-10-23）：**已实现**（`agent/tools/read-file.ts` 的信封带 `nextOffset`/`totalLines`/`totalTokens`/`remainingLines`，模型可见 hint 写「继续读用 offset=N limit=…」）；按 P1 族惯例保持未勾
- [ ] **P1-16 持久 PTY 作为模型工具面** —— PTY 接缝已有，但模型只能一次性 bash（含后台）（F§2C15；D§18） —— 注（2026-10-23）：**已实现**（`agent/tools/terminal.ts` 的 open/send/signal/read/close/list 六个动作 + `terminal/pty.ts`，会话级持久 PTY）；按 P1 族惯例保持未勾
- [ ] **P1-17 结构化编辑/视图工具（notebook / codesearch / str-replace-editor）** —— 非纯文本文件只能整文件覆盖（F§2C16） —— 注（2026-10-23）：**三件逐条有裁定**（`spec/edit-tool.md` 的 2026-10-14 第 100 批 + 2026-10-23 实测节）。①`str-replace-editor` = 上游一个多命令编辑器，本仓**刻意拆成三个工具**：view=`read_file`（offset/limit + 结果预算）、create=`write_file`（read-first 门 + 原子写）、str_replace=`edit`/`multiedit`（唯一匹配 + 五级降级寻址）；`insert`（按行号）与 `undo_edit` **不做**（行号会漂，锚点更稳；改回去就是一条 edit，用户面另有 `daluo rewind`/`session revert`）。②`codesearch` **已在**：`grep`（rg 优先）+ `glob` + `repo_graph`（派生索引，引用带 `文件:行号`）+ `session_search`；上游那个是**语义检索外部服务**，零依赖取向不引。③`notebook-edit` **不做**：`.ipynb` 就是 JSON，**今天 `edit` 改得动** —— 真引擎实测四形态（自然多行 ✗ / 单行 ✓ / 照抄 JSON 行 ✓ / 格尾插一行 ✓，脚本在 `.scratch/p1-17-notebook/probe.ts`）；顺带修掉实测撞到的**假故障**：多行 old_string 撞「换行被转义」时旧文案说「文件可能已变」（一个字节没变，是**存法**不同），现改为说清形状 + 给两条能走通的路（照抄盘上形态 / 只改单行片段），判据 4 条、变异 3/3 真红。重估条件（做 cell 级工具）：(a) 模型反复把 `.ipynb` 改坏（先加写前 `JSON.parse` 校验）；(b) 出现 notebook 消费现场 —— 本次取样 `~` 下 depth≤6（排除 Library/node_modules）**零 `.ipynb`**。**顺带量到一条**：Jupyter 写出的 notebook 用 `JSON.stringify(nb, null, 1)+'\n'` **逐字节还原** ⇒ 将来接成本很低（先用「未改动时的 stringify 是否与盘上一致」当保真闸，不必自研 JSON span 解析）。按 P1 族惯例保持未勾
- [ ] **P1-18 工具调用协作式 deadline + TOOL_TIMEOUT 作用域化** —— 现在会把外层更早的 deadline 误读成自己的超时（F§2C13、F§3#3） —— 注（2026-10-21）：**误读已修；作用域化与绝对 deadline 取证后不做**。取证（探针 + 78 会话现场）：外层先取消（用户停止 / 外层预算到点）时，`runToolWithDeadline` 只把 abort **转发**给工具，而**不响应 signal 的工具**（`fs/promises`、FIFO 那类，正是 `timeoutMs` 接线最初要兜的一类）不会因转发而落定 ⇒ 实测外层第 50ms 取消、工具 `timeoutMs: 3000`，dispatch **等满 3007ms** 才返回，且报「执行超时（3000ms）」—— 真实原因是「被取消」，报出来的是「工具超时」。后果两条：按下停止后界面还要吊住一整个工具超时（read/edit 30s、multiedit/session_search 60s）；**归因错**让模型去调超时而不换策略（`G2-44` 在 bash 那条路早分了三态，dispatch 这层当时还混着）。修法：外层取消**立刻**以「被中断」结算、进入时已取消则工具一次都不跑（「未执行」）、两个 abort 监听（转发 + 取消结算）都在 `finally` 摘掉 —— 实测 **`AbortSignal` 不发 `MaxListenersExceededWarning`**，判据只能自己数 add/remove。判据 3 条、**变异 4/4 真红**。**作用域化没做**：78 个真实会话里 dispatch 级 `执行超时（…ms）` **0 次**（真触发超时的是 bash 的 `killed (timeout)` 4 次，它已由模型参数 + 120–600s 上限控制）⇒ 没有「同一工具在同一作用域反复超时」的信号。**绝对 deadline 也没做**：要改所有 `Tool.run` 签名，而它要解决的问题在 0 次现场里没证据。重估条件（可机械检索）：日志里 `执行超时（` 非零，或用户要求按会话/项目改工具超时。详见 `spec/tool-registry.md` 的「修订（`P1-18`）：外层取消 ≠ 工具超时」节。按 P1 族惯例保持未勾
- [ ] **P1-19 重复调用告警链（分级提醒、提醒体积受限、完整规范化参数做 key）** —— 现在没有「你又在原地转圈」的提醒（F§2C14、F§3#4：`repeat-tool-reminder/src/index.ts:42`） —— 注（2026-10-23）：**已实现**（`agent/repeat-reminder.ts`：exact 档 `DEFAULT_THRESHOLDS [3,5,8]` + class 档 `DEFAULT_CLASS_WARN` 12/16、`classOf` 类指纹、参数预览限长；class 阈值比 exact 高，因为它把不同命令归一桶）；按 P1 族惯例保持未勾
- [ ] **P1-20 工具 schema 目录生成 + completeness guard** —— 工具面靠人肉维护清单，新增工具容易漏（F§2C12） —— 注（2026-10-23）：**已实现**（`cli/src/tools.ts` 的 `目录自工具们` + `tools-catalog.test.ts` 判「导出面 ≡ 装配面」+ 第 14 道闸 `check:tool-defs` 盯工具定义里的环境量）；按 P1 族惯例保持未勾
- [ ] **P1-21 上下文溢出多形态识别 + 判定溢出则不重试** —— 现在只看 HTTP 状态，溢出错会被当可重试错误烧钱（G#20、G§3#20：`provider-error.ts:3-35`） —— 注（2026-10-23）：**已实现**（`llm/error-classify.ts` 的 19 条措辞表 + `EMPTY_BODY_RE` + `OVERFLOW_STATUS`；溢出判 `context-overflow` 且 `retryable: false`，交 `agent/request-step.ts` 压缩恢复）；按 P1 族惯例保持未勾
- [ ] **P1-22 类型化 API 错误分类** —— 现在只有 HTTP 状态与粗分类（G#33；E§1.2(`error-classifier.ts:11-37`)） —— 注（2026-10-23）：**已实现**（`llm/error-classify.ts` 的 `LlmErrorCategory` 闭集 + `LlmErrorVerdict { category, retryable, retryAfterMs?, capacity }`，状态码与措辞共用同一张表，不许第二份判定）；按 P1 族惯例保持未勾
- [ ] **P1-23 provider 接入前探测（含视觉真测）与并发一致性打分** —— 换模型/加供应商现在是纯试错（E§1.2(`provider-probe.ts:26-70`)、E§2#7） —— 注（2026-10-23）：**探测已实现，打分没有**（`llm/probe.ts`：列模型 → 最小补全 → 16×16 纯红 PNG 视觉真测 + 15s 截止）。条目里的「并发一致性打分」未做，无需求信号；按 P1 族惯例保持未勾
- [ ] **P1-24 多协议适配层与协议能力声明** —— 现在只有 OpenAI 兼容一种协议（G#31；D§2 建议） —— 注（2026-10-21）：**取证后不做**。「只有一种协议」是事实（`llm/client.ts` 唯一出站 URL = `${baseUrl}/chat/completions`，无 `/messages`、无 `generateContent`），但**兼容面网关**已覆盖绝大部分要接的模型（实测环境走某兼容面网关的 `/hub/v1`），而兼容面漏掉的**线协议差异**早已按需处理：`reasoning_content` 传输层解析且**不进事件日志**（非会话真相）、`reasoning_tokens` 进 usage、`stream_options.include_usage` 缺省开并可 `DALUO_LLM_STREAM_USAGE=0` 关（给不认该字段的网关留的）。多协议的成本不在「多一条 URL」而在**每层双份**（工具调用格式/流式事件/多模态分块/错误分类/前缀缓存语义）——等于给同一件事养两条真相路径。重估条件：真出现**只能用原生协议才够得到**的模型 ⇒ 先量「兼容面丢了什么」，多数答案是「只补那一个字段的翻译」。详见 `spec/llm-transport.md` 的「多协议适配层」演进节
- [ ] **P1-25 生成参数可配与 `stream_options.include_usage`** —— 无法控制输出长度/温度，且流式 token 账静默缺失（D§2.2/2.3、D「最像半成品」#2） —— 注（2026-10-23）：**已实现**（`llm/client.ts` 的三级取参 + `llm/env.ts` 的 `DALUO_LLM_TEMPERATURE`/`DALUO_LLM_MAX_TOKENS`；`stream_options.include_usage` 缺省开、`DALUO_LLM_STREAM_USAGE=0` 可关）；按 P1 族惯例保持未勾
- [ ] **P1-26 本地模型发现与 keyring 凭据** —— 无法接本地运行时，凭据只有明文文件（G#34；C§8.7） —— 注（2026-10-21）：**前半不成立，后半取证后不做**。①「无法接本地运行时」是错的：`ProviderEntry.baseUrl` 自由填，LLM 客户端走**裸 `fetch`**，而 SSRF 闸（`localhost`/私网禁令）只挂在 `web_fetch` 那条路上（`net/fetch.ts`）——`http://localhost:11434/v1`（Ollama）/`http://localhost:1234/v1`（LM Studio）**手填即可用**；这条分界是对的（SSRF 防的是模型让工具访问内网，baseUrl 是用户手写配置）。剩下的只是「发现」UX，无需求信号，不做。②凭据明文是事实但风险面要写准：文件已 `0600`（实测 `-rw-------`），风险是同用户进程与备份/同步；keyring 能关掉这两条，代价是无头环境取不到 ⇒ 必须留明文降级 ⇒「存哪」变两态、迁移与诊断各多一条分支。而它的收益依赖「同用户进程互不设防」这个本仓并不成立的前提。重估条件：配置目录被纳入同步/备份（如 dotfiles 指向它）、或出现多用户共享主机。详见 `spec/provider-probe.md` 的 2026-10-21 补节
- [ ] **P1-27 模型路由四因素 + 模型能力卡 + 任务类型反推** —— 单一 provider，无路由层（A§8.2；E§1.2(`model/capability.ts`)） —— 注（2026-10-21）：**能力卡已在、跨提供方已在，路由层取证后不做**。「单一 provider」不成立（`/model` 已能跨提供方切，刀53）；「能力卡」早已落：`ProviderModelEntry` 每模型声明 `contextWindowTokens`（窗口是**模型属性**，同名端点下 1M/128k 各按各的算压缩阈值）、`vision`、`charsPerToken`，且**提供方级兜底 + 模型级优先**两档解析（`windowTokensForModel` / `charsPerTokenForModel`），压缩阈值/`/tokens`/发图都真读它们（不是死字段）。「路由层」确实没有且不该做：模型选择是**用户裁定**（`/model` 手切并落 `session/model-changed`），按任务类型自动反推会让「这次答得好/差」**无法归因**；跨模型异构需求已由**议会席位级 `model`** 覆盖（显式声明，不是隐式路由）。重估条件：真出现「同一类任务反复要人手工切模型」（先量一周 `/model` 次数与切换前后主题）⇒ 谈「给**建议**」而非自动换。详见 `spec/session-model.md` 的「模型路由与能力卡」演进节
- [ ] **P1-28 token 计量/计价服务 + tokenizer 或 charsPerToken 声明** —— 中文被低估导致压缩触发偏晚（F§2B7；D§2.4、D§12.1）；⚠️ **与 `G7-20`、`G1-50` 重复**（2026-09-29 勘察实测：同一「锚定重放」思想在 `TODO.md` 记了三遍）⇒ **已随 `G7-20` 合并收口并落地（`9b71417`）** —— 单一快照 `measureTokens` / `measureSessionTokens` + `charsPerToken` 三级声明链 + 三个真消费方（`GET /tokens`、`daluo usage`「当前压力」行、Web UI 上下文 chip）。（**本条按 P1 族惯例不勾选**：`TODO.md` 的 85 条 P1 条目**无一勾选**，计数口径只认 G / S / P0 三族 —— 见 `spec/agent-parity-roadmap.md` §当前基线。）**注**：原条目里的「tokenizer 词表」仍**不做**（见 `spec/token-meter.md` §边界 8，Out of Scope）；`charsPerToken` 那半**已落**。 —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-28` 行：`session/token-meter.ts` + `llm/env.ts` 三级声明链（已随 `G7-20` 收口））；按 P1 族惯例保持未勾
- [ ] **P1-29 压缩可配面（阈值/保留轮数/提示词/压缩模型/作用域）** —— 现在阈值与保留轮数都是硬编码（A§1.4；C§1.1、C§2.1、C§4.1、C§5.1；D§12.3） —— 注（2026-10-21）：**「阈值可配」那半已修**。取证推翻了原句的「阈值硬编码」：`keepMessages` / `keepTokens` / `llmSummary` 早有 env，但阈值公式里那两笔扣减（`reserveOutputTokens` / `bufferTokens`）**从未被产品出口交出去** ⇒ 窗口 ≤33k 时阈值恒为 0 ⇒ 每轮压缩（与 09-15 那次活锁同形态，且无路可救）。现已出口 + 两个 env（`DALUO_SESSION_RESERVE_OUTPUT_TOKENS` / `DALUO_SESSION_COMPACT_BUFFER_TOKENS`）+ 装不下 fail loud；判据 4 条 + 变异 3/3。**仍不做**：压缩提示词（`SUMMARY_INSTRUCTION` 是被判据钉住的契约，不是用户偏好）、单独压缩模型、按作用域配置（要等 settings 长出压缩段）。详见 `spec/compaction.md` 的「阈值公式里那两笔扣减的产品出口」演进节。按 P1 族惯例保持未勾 —— 注（2026-10-21 第二批）：**五个旋钮进了设置面**（`compaction.keepMessages` / `keepTokens` / `reserveOutputTokens` / `bufferTokens` / `llmSummary`），优先级 **设置 > env > 缺省**。为什么不只是「方便」：env 改一个值要么每次启动前 export、要么写进 shell rc（整台机器一起变，且仓里没有任何地方能回答「现在是多少」）；设置文件买到的是**持久 + 可发现 + 可审计**。⚠ 初稿写的「env 是进程级、压缩是项目级」**是错的**（同日复核自我否决）：设置文件是**用户级单份**，同样给不了「两个项目两个值」。**同日已补上缺口**：`<cwd>/.daluo/settings.json` 覆盖层 + `可项目级键` 白名单（12 键：`compaction.*` 五个 + 外观七个），**默认拒绝**、被忽略的键如实告知（TUI 起手一条系统条目）；`permission.*`/`llm.*`/`pricing.*`/`authorizations` 等安全面与身份面键**永远不在白名单**（有判据按前缀扫，不靠记性）。判据 11 + 3 条，**变异 4/4 真红**。详见 `spec/settings.md` 的「作用域缺口」段核心改动只有一处（`sessionCompactBudget` 第三参 `设置值`），env 那四个解析函数抽出来与设置共用同一套校验（否则「env 下限 3、设置下限 2」这种漂迟早发生）；装配面递设置的是 `cli-shared`（run/chat/tui 三入口）与 `tui.ts` 两处（`/model` 重算预算、按会话恢复模型，**每次现读**设置文件）。判据 5 条 + 装配层 2 条（core 认参数 ≠ 入口递了进去——那正是这类改造最常见的假绿），**变异 4/4 真红**（不读设置 ⇒ 3 红 / 坏值静默回缺省 ⇒ 1 红 / 组合检查用缺省值 ⇒ 2 红 / 装配层不传 ⇒ 2 红）。schema 的 `minimum` 与运行时下限**同源逐字**（差一就是「编辑器放行、运行时抛」）。**仍缺**：压缩模型（摘要沿用会话模型）——可配它得先回答「摘要模型的窗口跟谁走」「它的用量算不算成本账」；以及 **`serve`/`mcp` 两个入口只认 env**（没有设置文件句柄，与「`permission.rules` 只对 CLI/TUI 生效」同一条边界）。**同日再补一刀（看得见才叫可配）**：`/context` 面板多两行 —— **压缩阈值**（`窗口 − 输出预留 − buffer`，手算钉住 992k/95k 两条）与**摘要来源**（规则 / LLM 两档如实）；`note` 指向 `compaction.*`。顺带把壳里那份手挑的 `{messages,tokens}` 副本（`TuiMeta.compactKeep` / `switchModel` 的返回 / `预算` state）换成**整份** `SessionCompactBudget`：那份副本加了字段没人跟着改，这是**第三次**漂（前两次 `keepTokens`、`reserveOutputTokens`/`bufferTokens`）。判据 4 条，**变异 2/2 真红**（删阈值行 ⇒ 1 红；摘要恒 rule ⇒ 1 红）。详见 `spec/settings.md`、`spec/compaction.md` 与 `spec/tui.md` 刀92。按 P1 族惯例保持未勾 —— 注（2026-10-23）：**「`serve`/`mcp` 两入口只认 env」半边已收口**：新增 `packages/cli/src/compact-settings.ts` 的 `压缩设置读数({settingsFile,cwd})` 一处决定，三个入口（tui/serve/mcp）同一份合并读（含项目级 `compaction.*` 白名单），`serve` 启动还把「项目级被忽略的键」打到 stderr；判据 7 条 + **变异 3/3 真红**（serve 回 env ⇒ 2 红 / 忽略 cwd ⇒ 3 红 / env 优先 ⇒ 1 红）。**剩最后一件：压缩模型可配**（摘要沿用会话模型），要先回答「摘要模型的窗口跟谁走」「它的用量算不算进成本账」。详见 `spec/compaction.md` 的「设置面三个入口同源」节。按 P1 族惯例保持未勾
- [ ] **P1-30 压缩尾部保留与边界编码、压缩边界归档** —— 现在只有 keepMessages，尾巴不可寻址（G§3#17；E§1.2(`boundary-archive.ts`)） —— 注（2026-10-21）：**「尾巴可寻址」那半已修**（前置 `P1-31` 的摘要缺陷同日落，按原注「先修摘要，本条按现场数据再定」回来看）。取证：压缩后模型只看到 `[前文摘要] <正文>`，**不知道折叠掉多少、原文还在不在、怎么找回**；而 `SESSION_SEARCH_PROMPT` 此前只说「**跨**会话」——`session_search` 工具其实**一直没排除当前会话**，能力在、没人知道它在。修法是三处不新增存储的改动：fold 拼一行 `〔压缩边界〕本次折叠了 N 条消息（原文仍在本会话日志里）…session_search 的检索面包含本会话`（N = 压缩前消息数 − 事件里的 `keepMessages`，**纯投影计算 ⇒ 老日志零迁移**）、`summary-mark.ts` 的 `FOLDED_NOTE_MARK` 一处定义两个消费者、`ruleSummary` 并入旧摘要时**剥掉该标记及其后**（不剥就每压一次多一句噪音，同 `[前文摘要]` 嵌套那类失败）、行为指引点名「本会话被压缩掉的旧历史同样在检索面内」+ 反面「别凭摘要猜、也别重问用户」。判据 4 条、**变异 4/4 真红**。**不做**：逐条 `seq` 坐标（投影消息与事件非一一对应，算错比没有更糟——模型的寻址手段本就是关键词检索）、`boundary-archive.ts`（另存副本 = 第二真相）。详见 `spec/compaction.md` 的「压缩边界给模型一个坐标」演进节。按 P1 族惯例保持未勾
- [ ] **P1-31 压缩保真核验与规则摘要分段降级** —— 摘要是 200 字符硬切，且压缩后无任何保真检查（D§12.2/12.4） —— 注（2026-10-21）：**「200 字符硬切」那半已修**（`ruleSummary` 三个叠加缺陷：context 块未排除 / 只取头部 / 上次摘要嵌套；上限 200 → 800 且首尾各取一半；判据 5 条 + 变异 3/3）。**保真核验仍不做**（压缩前后等价性在此处无从定义）。详见 `spec/compaction.md` 的「规则摘要取的是什么内容」演进节。按 P1 族惯例保持未勾
- [ ] **P1-32 缓存断点策略与缓存断裂归因** —— 无断点控制，也无法回答「这次为什么没命中」（G#2、G#3、G§3#9） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-32` 行：`llm/cache-breakpoint.ts` + `agent/cache-break.ts` 的 `PromptFingerprint` 逐字段）；按 P1 族惯例保持未勾
- [ ] **P1-33 缓存命中率的逐条可观测与双 TTL 桶** —— 命中率目前不可观测、不可归因（C§1.1、C§9.1；G#2(opencode cache-policy)） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-33` 行的范围为准**：该行主张「命中率可观测」（`session/cache-observability.ts` 五类 finding（双 TTL 桶未做，注释已写明等消费方））；其余子项按未做对待；表行自陈「双 TTL 桶未做，注释已写明等消费方」；按 P1 族惯例保持未勾
- [ ] **P1-34 分项 prompt 预算与定向截断** —— 现在只有全局 compaction，超了就是整体压缩（H#23、H§2.3） —— 注（2026-10-22）：**复核结论 = 真未实现**（此前这个编号在 `spec/agent-parity-roadmap.md` 的复核表里因编号错位**整整一天没有判决**，见该节「2026-10-22 更正（编号错位）」）。已在的是**两层硬上限**（`agent/context-block.ts` 每块 4000 字符、`result-budget` 的工具结果统一字符预算）+ **整体阈值**（`contextThresholdTokens` 超了走压缩）；缺的正是「按分项（system / 工具 schema / 历史）各自配额、超了**只砍那一段**」。缺的前提是**量**：`daluo usage` 的 `overheadChars` 只覆盖静态 system 正文，工具 schema 体量**读侧扣不掉**（日志不带工具定义全文）——先补这一格再谈配额表，否则就是没有消费方的旋钮。触发条件与判据见 `spec/token-meter.md` 的 `G1-36` 节 —— **2026-10-23 实测驳回（形态不对，按 P1 族惯例保持未勾）**：「量」补上后立刻测了那个触发条件，本仓 78 份真会话（67 份有账）里静态开销上界 48.9k 字符 ≈ 24k tok，占峰值 prompt（874k）**2.8%**、占百 k 级会话 21.5%（上界）；而它**不可裁**（砍工具定义 = 砍能力），可裁的只有历史、那已有整体压缩 ⇒ 正确形态是**按需装配**（capability 机制已在），不是运行时配额表。数据与重估条件见 `spec/token-meter.md` 的 `G1-36`「实测结论」；复核表随之从「真未实现」挪到「部分实现」
- [ ] **P1-35 静态/动态 system prompt 分块 + 模式指令走消息通道** —— 零成本、立竿见影的省钱改动（H#20、H#21、H§4:296） —— 注（2026-10-22）：**复核结论 = 已实现**。分块：`agent/system-prompt.ts` 只把**会话内不变**的放静态 system（core / 环境节 / 项目规范 / 按在场工具装配的模块），会变的（`date`、task 附注、动态上下文）走 `agent/context-block.ts` 前置到 user turn（该文件 323 行明写这条判据）；模式指令：静态指引（`PLAN_PROMPT`）随 `enter/exit_plan_mode` 装配时进 system（会话内不变），**会变的模式状态不进**——`plan/mode` 是 fold 自有字段（`session/fold.ts`），进模式后的提醒由 `session/scheduler/steps/plan-guard.ts` 的 nudge 文案走消息通道。按 P1 族惯例保持未勾
- [ ] **P1-36 工具定义字节稳定（动态文案只出现在 tool result）** —— 工具定义里嵌动态文案会击穿前缀缓存（E§1.2(`tools/galaxy.ts`)） —— 注（2026-10-21）：**取证后不加静态闸**。78 个真实会话 / 1090 条 assistant / 2.6 亿 prompt token 实测：稳态命中率 **99.0%**，`prompt/cache-break` 6 条**全是 `history-rewritten`**（压缩改写历史头，不是缺陷），`tool-schema`/`system`/`tools`/`model` **0 次**；单会话 469 轮仍 99.7%。运行时归因（`fingerprintPrompt` 拆 `descriptionHash:parametersHash`、能点名哪个工具哪一半变了）**已在跑**，静态闸能提供的信息严格弱于它；工具描述里的插值全是常量（`${TASK_LIST}` 这类），唯二按配置切的是 `memory.ts` 的 scope enum（能力位，会话内稳定）。重估条件见 `spec/llm-transport.md` 的「P1-36 取证后不加静态闸」演进节。**同日第二批推翻了自己**：那条结论的依据「静态闸只能扫字面量、抓不到 `process.cwd()`」是**判断失误**——静态闸走 TS AST，`${process.cwd()}` 的表达式部分就是 `PropertyAccess`，正中禁用名。于是改成**第 14 道闸** `scripts/check-tool-definitions.ts`（`check:tool-defs`）：真扫 `packages/core/src/agent/tools` 的 **131 个** `description` 节点（工具级 + 参数级）零违规；禁用表 `process`/`Date`/`performance`/`Math`/`crypto`/`os`/`globalThis`/`import` + 裸 `homedir`/`tmpdir`/`cwd`/`randomUUID`；**只认语法不认字面量**（字符串/注释里提到 `process.cwd()` 不算——那是讲知识不是掺量）；命中在 `PropertyAccessExpression` 父节点认一次就停（否则 `process.cwd()` 会报两条同一原因）；`MIN_描述节点 = 40` 作 P2（空扫不算通过，`exit 2`）。**过程中一次自我否决**：第一版写的不是闸而是判据（装配两次逐工具比对 definition），它**结构性恒绿**——`daluoTools` 是模块级单例，两次装配是同一批对象，改描述、`process.chdir` 都不红；已删，`tools-catalog.test.ts` 留注释说明「为什么不判在这里」。判据 9 条，**变异 3/3 真红**（含「不下钻模板插值」）。**如实记的收益口径**：250M token 真语料里工具面断裂 0 次 ⇒ 这道闸买的是**时点**（改坏的那行在 pre-commit 就红），不是命中率提升；`cache-break.ts` 的事后归因仍是更强的诊断面，两者互补。边界：只扫内置工具目录（插件工具另有一层），不看参数默认值。详见 `spec/tool-registry.md` 的「工具定义的字节稳定有了静态闸」+ `spec/llm-transport.md` 的节末「修订」。按 P1 族惯例保持未勾
- [ ] **P1-37 记忆分层/去重/混合检索（BM25+向量+RRF+定义级分块）** —— n-gram FTS 在中文/代码/语义召回上弱一档（E§2#14、E§1.2(`search/`)；F§2F27） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-37` 行的范围为准**：该行主张「记忆 n-gram 检索 + 去重」（`search/gram.ts`（bigram + 单字）+ `search/derived-index.ts`（FTS5）+ `memory/essence-gate.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-38 记忆「索引 + 主题文件」两层结构 + 注入硬预算** —— 单一记忆文件会随时间线性膨胀并被截断（H#1、H§2.2#2） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-38` 行的范围为准**：该行主张「记忆注入硬预算」（`agent/tools/memory.ts` 的 `MAX_RECALL_HITS`/`MAX_RECALL_CONTENT_CHARS` + 四类 `memoryType`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-39 记忆提取走「完美 fork」复用主前缀缓存** —— 用结构换成本：长会话提取成本可显著下降（H#2、H§2.2#1） —— 注（2026-10-21）：**步一「成本可见」已落地；完美 fork 待账上算过再做**。取证先撞到更基础的一层：**这笔调用根本没有账** —— `extractMemories` 把所有历史 `messagesToText` 拍平成**一条** prompt（与主请求的 system+tools+往返完全不同的前缀 ⇒ 结构上**必然 0 命中**），而 `memory/extract` 事件此前**没有 usage**，`daluo usage` 又只消费 `message/assistant.usage` ⇒ 唯一账单出口系统性少算每次提取（现场量级：本仓 78 会话里 **68 次**提取）。修法：`ExtractOutcome { memories, usage?, model? }`（账与产物绑在同一个返回值上，调用方无法「忘了记」）、事件加可选 `usage`/`model`（provider 未回则不写、不伪造 `{0,0}`）、新原语 `sumSideCalls`（**旁路口径，绝不并进 `sumUsage`**——`requests` 是命中率与「平均每轮」的分母）、`daluo usage` 读侧真消费（没有旁路调用整行不出现）。判据 6 条、**变异 5/5 真红**（含「`sumUsage` 也认 `memory/extract` ⇒ 对话合计红」这条分口径判据）。**完美 fork 没做**：要把主请求的 system+tools+messages 前缀带到 turn 边界，而现在 `chatMessages` 是 `request-step` 的局部量 ⇒ 得先给 `stepCtx` 暴露 `lastRequest`；收益依赖先有账。重估条件：`daluo usage` 的「旁路」行显示提取 token 占比 ≥10%。详见 `spec/a4-memory.md` 的「提取那次调用的账」演进节。按 P1 族惯例保持未勾
- [ ] **P1-40 记忆写入安全区 + 越界拒绝回灌** —— 「拒绝但不崩、把理由喂回模型继续」（H#3、H§2.2#3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-40` 行的范围为准**：该行主张「记忆写入安全区」（`memory/essence-gate.ts` 的 `transferableTo`（LLM 不可用 fail-closed）+ `memory/scrub.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-41 记忆的负面清单与反直觉追问** —— 防「可从代码/历史推导的信息」污染记忆库（H#8） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-41` 行的范围为准**：该行主张「记忆负面清单」（`agent/auto-memory.ts` 的 prompt 显式点名「事件性描述 / 这次改了什么 → reject」）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-42 检索结果结构化回指（citation 块）** —— 检索结果无法回指来源，无法判可信（F§2F28） —— 注（2026-10-21）：**前提一半不成立，真缺口是「时间不显示」**。取证：`renderHits` 早就是 `[role] basename#seq — snippet`（工具描述写明 `file#seq` 可用 `--resume` 回指）、`snippetOf` 有 `…` 截断标记、召回面 `G4-13` 已在；`file` 用 basename 但 `searchSessions` 是**单目录**检索 ⇒ 同名歧义不成立。真缺陷：`SessionSearchHit` 带 `ts` 但渲染时丢掉 ⇒「九月的结论」和「昨天的结论」输出上逐字无法区分，而「这条是否已过期」正是可信判断的主项（与 P1-46「排序不做时间衰减」配成一对：不惩罚旧命中，就得把新旧**显示**出来）。修法：每行加 `@` + ISO 截到分钟（`T`→空格），非 ISO 形状原样透出。判据 3 条 + 变异 2/2 真红。**「结构化 citation 块」刻意不做**：消费方是模型文本，`file#seq` 已能回指，改 JSON 只多烧 token 而无读者。重估条件：出现第二个消费方（TUI 可点引用 / server 结构化回给前端）。详见 `spec/session-search.md` 的「命中行的时间可见」演进节。按 P1 族惯例保持未勾
- [ ] **P1-43 记忆/资源路径两段式逃逸防御（NFKC、前缀攻击、symlink）** —— 现在的路径防护不覆盖 NFKC 与 symlink 逃逸（F§2F29） —— 注（2026-10-21）：**symlink 已修；NFKC 无此面、前缀攻击早有判据**。取证（真 fs 探针：`mkdtemp` + `symlink`）：`isWithinDir` 的实现是「字符串判**内** ⇒ 直接 true」，realpath 只在字符串判**外**时兜底 ⇒ **界内软链指向界外**时字符串说在内、真身已在外 = 真逃逸（修复前 `true`，修复后 `false`）。这条洞其实早被发现过，但每次都在消费方各打一道补丁（`server/src/events.ts` 的 `resolveSessionFile`、`server/src/files.ts` 的 `resolveWorkspacePath`），而 core 的**路径门**（policy 的 read/write 判定）与 **bash 逃逸门**（`inspectBashEscape`）没有 ⇒ `read_file` 读 `root/link/x`、bash `cat link` 在 workspace 档下不问。修法：`isWithinDir` 改成**真身优先**（两侧都取得到 realpath 就以真身判定，取不到才退回字符串；`canonicalize` 保留「不存在尾段接回」⇒ 写新文件照样判），三处消费面同源。连带：`static.ts` 的 HTTP 码显式分档（`..` 已在 URL 门拒，剩下判外的就是界内软链 ⇒ 报 **404「没有这个文件」**，不泄露那里有个指向外面的软链，不是 400）；`events` 那条判据的文案正则从「会话目录之外|符号链接」放宽到含「越界」（行为不变：仍拒，只是本体先拦）。判据 1 条真 fs + 变异 1/1 真红，既有 43 条全绿（含 macOS `/var`↔`/private/var` 与 `/a/bc` 前缀坑）。**代价**：每路径判定多两次 `realpathSync`（OS 缓存后微秒级）；**潜在摩擦**：工作区里有指向界外的软链（monorepo 跨仓、全局 store 的 `node_modules`）在 workspace / read-only 档会 ask（danger-full 不变）。**NFKC 不做**：本仓没有对**路径**做 NFKC 归一的地方（NFKC 只在 `net/sanitize.ts` 做**内容**清洗），而文件系统按字节匹配、归一后再判会指向不同文件 ⇒ 上游那条攻击的前提（判前先 NFKC）在本仓不存在。**前缀攻击**：`withinByString` 用 `path.relative`，`/a/bc` 不在 `/a/b` 里的判据早就在。重估条件：出现「合法跨链读取被反复问」的现场 ⇒ 登记进只读可及根（`allowedRoots`），不放宽判定；或有人新增「路径归一化」时重看 NFKC。详见 `spec/policy.md` 的「路径判定按真身」演进节。按 P1 族惯例保持未勾
- [ ] **P1-44 派生索引的物理形态（每进程一份、由启动器拥有、可丢弃）** —— spec 已有同向约束，缺物理形态（F§2F30；D§8） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-44` 行：`search/derived-index.ts` 的 `application_id DLS1` + `SCHEMA_VERSION` + 落 `.daluo/index/`）；按 P1 族惯例保持未勾
- [ ] **P1-45 召回面如实回显（filesScanned / 扫描面缩小提示）** —— 现在静默把召回面砍到最近 50 会话（D§8.1/8.2） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-45` 行：`agent/tools/session-search.ts` 的「只扫了最近 N 个 / 共 M 个」+ `session/search.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-46 检索排序的 IDF 与时间衰减** —— 纯词元计数会让高频噪音盖住关键命中（D§8.3） —— 注（2026-10-21）：**取证后不做**。真实语料（79 会话 / 361 条文档）上跑 5 个真 query，前提**未复现**；且 `scoreText` 的「每 term 只计一次」本身就不产生长文档偏置。IDF 与「索引只换召回、不改排序」的硬契约冲突（两条路径语料不同 ⇒ df 不同 ⇒ `search-index.test.ts:76` 的 `toEqual` 红），要做必须先把 df 统计纳入索引并全库同源；时间衰减**不该做**（主用例是「找很久以前那次决定」，衰减正是要惩罚的那类）。重估触发条件见 `spec/session-search.md` 的「P1-46 取证后不做」演进节。**同日第二批：真写了一版 IDF 又撤回**，两条结论分开记 —— ①**契约障碍已解**：上一轮说「要改索引 schema 才能让两条路径的 df 同源」不必要，df/N 只要在「至少命中一个词的**候选集**」上算，两条召回路径就是同一批分母，`search-index.test.ts` 的 `toEqual` 实测仍是绿（16 tests）；②**动机仍不成立，且这轮拿到了反例**：真语料（78 会话 / 361 文档）里 query「缓存 断点」的第一名是只含「断点」（df=1）的那条，内容是 `Record<nodeId, nodeId[]>` 那段 —— **调试断点**，与缓存断点同形不同义；中文按 bigram/substring 匹配，「罕见」不等于「相关」，IDF 的教科书前提只成立一半。另 `子代理 看门狗`/`面板 状态栏` 的罕见词在检索面 df=0（`tool/result` 不进检索），说明问题常在检索面不在公式。**决定维持不做**（原实现一字未动，本轮写的实现已撤回，不留半成品）；新增重估条件：要动排序，先得有一个能判断「罕见词命中是否相关」的标注方法，否则只是把一种噪声换成另一种。按 P1 族惯例保持未勾
- [ ] **P1-47 FTS 查询构造的完整取舍（OR-join 等）** —— AND-join 会把多词查询归零（F§2F27、F§3#13） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-47` 行：`search/derived-index.ts` 的 `exprs.join(' OR ')`（与 `scoreDocs` 口径一致））；按 P1 族惯例保持未勾
- [ ] **P1-48 workflow 数据管道（上游 result 注入下游）** —— 「DAG 编排」现在退化成并行扇出 + 失败传播（D§11.1） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-48` 行：`agent/workflow/orchestrator.ts` 的 `ctx.upstream`（按声明依赖顺序））；按 P1 族惯例保持未勾
- [ ] **P1-49 workflow per-node 重试/跳过/journal 缓存/精确 resume** —— 中断后只能全部重跑（F§2E24；H#17、H§4#4） —— 注（2026-10-21）：**取证后不做**。本仓自己的 78 个会话 / 1255 次工具调用里 `workflow` **0 次**（`workflow/start` 事件 0 条；而 `enableWorkflow: true` 在五个入口都开着、工具也真在描述面里 —— 不是没装配），《编排簇五条》给 `G5-19` 定的触发条件「一次编排跑一半崩了、重跑要把已完成的再烧一遍」**至今为零**。修法上还有方向性风险：自动复用旧 node 产出会在工作区已变时静默返回陈旧结论（本仓最忌讳），所以只能做显式 opt-in 的 `resumeFrom`，而没人走的路不值得先修。**per-node 重试**同理不做：现在失败会级联 skipped 并把原因回给模型，由模型决定重派/改计划，比自动重试更诚实。重估条件见 `spec/workflow.md` 的「编排的真实使用面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-50 编排预算闸与并发闸作为一等参数（含 council）** —— council 一次 = N 席 × 多轮 LLM，无预算上限（H#19；D§14.4） —— 注（2026-10-21）：**议会半边已落，编排（workflow）半边维持不做**。取证：`seats` 是**模型自填**入参，每席 = 一次完整 LLM 会话，此前无任何上限 ⇒ 模型一处入参就能扇出 N 席全并发（预算闸交给了被审对象）。修法：`TeamService.seatCapacity()` 作**单一来源**（缺省 `councilSeats = 8`）+ `agent/council/limits.ts` 的 `resolveCouncilSeats` 超限 fail loud（**不截断**——截断会悄悄削弱评审）+ 闸在**扇出之前**（超限时 0 会话启动）。**动手时撞到真问题**：第一版上限写成常量 9，第 9 席被 team 配额（8）在 spawn 层拒 ⇒ 模型看到的是「法定人数不足」而不是「席位过多」，正是「两处各定一个数必然漂」的现场。**并发闸 = 席位数上限本身，不另加池**：全并行扇出是有判据钉住的设计（5 席 ≠ 5 倍墙钟），加池等于拿没量过的收益换量得到的代价；重估条件=真出现「上限档打爆端点」的实测。顺带修 description「默认 5 席」→ 3 席（文档漂移）。判据 2 条 + **变异 3/3 真红**（另有一条计时判据被我自己删掉：满负载下峰值 3 vs 8 会飘，全并行改由既有 5 席确定性屏障判据钉住）。**workflow 侧不做**：`P1-49` 的取证已量到本仓 workflow 使用为零（0 次 `workflow/start`），给它造预算闸就是给没人走的路修路灯；重估条件同 `P1-49`。详见 `spec/council.md` 的「席位数上限」演进节。**2026-10-23 复核对账**：「council 级聚合预算」（N 席 × 多轮的总上限，roadmap 缺口列剩下的那一件）**判不做** —— 量了它的唯一消费方：85 份真日志里 `convene_council` **真调用 0 次**（44 份字面命中**全部落在 `prompt/system`** 的工具定义文本里，按事件 `type` 归类即可复算）；且每席已在 `memberBudget` 之下 ⇒ 最坏花费 = N × 单席上限，是装配期就算得出的数，再压一层只会把「某一席超预算」改写成「议会中途停」（裁决要法定人数，中途停等于白烧前面几席）。重估 = 出现真议会调用（`prompt/system` 之外的事件）且被嫌贵/慢 ⇒ 先看 `maxRounds: 1`。理由与重估条件在 `spec/budget.md` 的 2026-10-23 节
- [ ] **P1-51 子代理嵌套/并发/上下文传播/会话续跑可配** —— 深度硬编码 1、无并发上限、无 fork_turns、无续跑（C§1.5、C§3.5；G#29） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-51` 行的范围为准**：该行主张「子代理并发可配 + 续跑」（`agent/async-agent.ts` 的 `maxConcurrent` + `SubagentLimitError` + `tools/agent-message.ts`）；其余子项按未做对待；**确证缺**：嵌套深度仍硬编码（`maxDepth` 全仓零命中）；按 P1 族惯例保持未勾
- [ ] **P1-52 子代理结果回传契约（degraded 信封 + rawPreview + 结构化输出用工具调用）** —— 「上一阶段输出格式不对」现在会让下游全崩（H#13、H#18） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-52` 行的范围为准**：该行主张「子代理回传契约」（`agent/run-output.ts` 的 `RunOutput` 契约 + `team/service.ts` 的失败归一 + council 三类失败分开列）；其余子项按未做对待；**确证缺**：`rawPreview` 全仓零命中 ⇒ degraded 信封里的 rawPreview 那半没有；按 P1 族惯例保持未勾
- [ ] **P1-53 阶段间契约（单一 schema 源 + 每角色契约 + 三层降级解析）** —— 角色契约散落且解析无降级（H#13、H§2.3#4） —— 注（2026-10-21）：**「解析无降级」是错的，真缺陷是「同一段解析仓里有两份答案」**。取证：`council/tools.ts` 手抄了一份「剥围栏 + 试两个候选」，而 `llm/structured.ts` 头注明写自己是「仓里唯一实现」——两份鲁棒性**不一样**（模型写「```json {…}``` + 后置解释」时 council 那份解得出、共用实现解不出），**且差的那份正是安全闸在用的**（guardian 解不出 ⇒ 降级 review 多问人；auto-memory 解不出 ⇒ 记忆白丢）。修法：`parseStructured` 加显式**候选档位**（`缺省 仅整段` = 与改动前逐字等价；`含围栏` 给 council 席位），两档按**角色风险面**分——安全闸不开宽档的理由有具体 fail-open 路径（guardian 的 prompt 自带格式示例，模型复述示例时「从正文取第一段 JSON」会取到示例里的 approve）。**「全文最外层 JSON」那一档取证后不做**（同上 fail-open；且「围栏都不用」的真实失败样例没见到）。另一半是 `结构化角色登记`（角色/文件/契约符号/候选档位/**失败策略**四行）+ 第 15 道闸 `check:structured` 四条判定（调用点必须登记 / 契约符号真在文件里 / **档位声明与代码一致** / 无第二份手抄），**变异 3/3 真红**。按 P1 族惯例保持未勾。详见 `spec/llm-structured.md` 的演进节
- [ ] **P1-54 工具调用级 guard（角色白名单 + 入参校验 + 规则链）** —— 现在权限是三档粗粒度，无法表达「同工具参数违规就拦」（H#14） —— 注（2026-10-21）：**三件都已在，缺的是表达力（归 P1-04）**。①入参校验：`tool-dispatch` 执行段 innermost `parametersToZod(tool.parameters).safeParse`，不合规直接回「参数校验失败：<issues>」（与「改写输入」那条复用同一实现，不抄第二套）；②角色白名单：`SubagentRole.tools` 装配期解析，白名单里有目录外的名字**直接抛**，且模型**只能按名选角色**（R9 正是为「模型自述只要只读工具」这个洞立的，判据钉「删掉 `restrict` ⇒ 白名单外工具全冒出来」）；③规则链：`permission.rules` 的 `{action, tool, prefix?}`，两条硬纪律=**deny 优先**（严者胜，非 first-match）+ **判不准就不命中**（分词歧义/多段命令/多路径只覆盖一半 ⇒ 当没命中），挂在 `policy.ts` 的 `问()` 收口上、撬不动任何 `deny`。真缺的「同工具参数中缀/正则匹配」属表达力问题，要先回答「怎么可解释、怎么自证会红」⇒ 归 P1-04。详见 `spec/subagent-roles.md` 的「工具调用级 guard 三件都已在」演进节
- [ ] **P1-55 确定性 host 校验 + LLM 兜底 + 重校验闭环** —— 纯逻辑抓硬矛盾零成本零幻觉，比全交 LLM 便宜一个数量级（H#15、H§2.3#2） —— 注（2026-10-21）：**机械那半已足，LLM 兜底不做**。机械侧已有三件（证据门/波间门/复现门）+ 假绿模式表；而「LLM 兜底」其实**已经在产品里**，只是挂在另一条路上：`verify_work` 是独立验证子代理（独立 session、只读+shell、绝不默认通过），真实用了 **32 次**。机械门判红的现场统计：`subagent/report` 里唯一带机械前缀的是 `__subagent_error__: LLM request timeout`（超时，不是门的裁决），`__evidence_missing__`/`__verify_not_reproduced__` 作为**事件载荷**出现 **0 次** ⇒ 没有可观测的误红样本，兜底没有要兜的东西。方向上：LLM 兜底的收益是救误红、代价是把确定性判定变成可被说服的判定，误红为零时是纯代价。重估条件见 `spec/workflow.md` 的「编排的真实使用面」演进节。按 P1 族惯例保持未勾
- [ ] **P1-56 单轮 Arbiter 作为便宜裁定点** —— council 是多轮讨论，缺便宜可预测的单轮裁定（H#16） —— 注（2026-10-23）：**判不做**（`spec/council.md` 的 `G5-28` + 本次复核节）。①**形态已在**：单轮档是现成旋钮 —— `convene_council`/`council_reconvene` 的 `maxRounds`（缺省 2，可传 1）、`council_compile_plan` **缺省就是 1**；「不与真 pass 混淆」这半逐字对上（`SeatFailureKind` 闭集 + 法定人数 ⌈2/3⌉ + 裁决落盘）。②**量了触发条件**：本仓 86 份会话日志 / 4137 事件 / **1377 次工具调用**里，**团队模式开着**（工具面含 `convene_council`）的 **44 份**会话共 **1118** 次调用，议会 **0** 次、`subagent` 1 次、`workflow` 0 次 ⇒「议会太贵」没有现场（贵的东西没人用过，再造便宜替代品没有可替代对象）。**重估**：(a) 议会真被用起来且被嫌慢/贵 ⇒ 走 `maxRounds: 1` 单轮档（并把「单轮档裁决为何仍可信」写进裁决文案）；(b) 出现「没有 team 也要第二意见」的现场 ⇒ 先看 `subagent` 够不够。③**一条未证实的观察**（不据此动手）：44 份团队模式会话里议会 0 次 —— 可能是「不需要」，也可能是「模型选不中」（工具描述没写清何时开议会）；要分开得做对照实验，拿到证据前不改描述。按 P1 族惯例保持未勾
- [ ] **P1-57 Agent Team durable roster / task board / mailbox 事件面** —— roster 与结果现在是进程内状态（F§2E23） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-57` 行：`team/service.ts` 三件套全经 `log.append` 落事件、从 `log.state.team` 读回投影）；按 P1 族惯例保持未勾
- [ ] **P1-58 council 席位失败补偿、裁决闭环、席位/权重可配** —— 失败席位只记档；闭环只到「编译成 team task」（D§14.1/14.2/14.3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-58` 行的范围为准**：该行主张「council 席位失败补偿」（`council/tools.ts` 三类失败可区分 + 法定人数按有效人次 + 单席重试一次 + `council_reconvene`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-59 ask 全生命周期（超时默认答案、替换旧 pending 先 deny、定时清理）** —— 澄清卡现在会永久挂起或语义冲突（I#44） —— 注（2026-10-22）：**三件都落地了**。①超时默认答案早就有（`DEFAULT_ASK_TIMEOUT_MS = 5min` → 按拒绝收尾留 `reason:'timeout'`）；②「定时清理」的真正缺口是 **`expiresAt` 是个没人读的字段**——超时只靠进程内 `setTimeout`，进程一死（Ctrl+C/崩溃）`ask/answered` 从未写下，探针实测重开日志后那条待应答项**永久**留着 ⇒ 侧栏永远闪「在等你拍板」，点开答它只回 409（那个 run 早没了）。修法读写分开：读侧 `liveAsks`（纯函数，过期不算「在等」，`server.ts` 的 `waiting` 改用它）+ 写侧 `closeStaleAsks`（把过期项按 `deny` + **新档 `reason:'abandoned'`** 落进日志，幂等；**收在 `recovery.ts` 的 `closeInterruptedTurn` 里**——悬空 tool-call 与过期询问是同一类遗留，且要放在那个函数的早退之前）；③「替换旧 pending 先 deny」即写侧那条（只对**已过期**的动手——未过期的可能真有活进程在等）。三条边界刻意留着：未过期不动 / `expiresAt` 缺失不动（旧事件不替它发明截止）/ 坏值当未知也不动。判据 core 7 + server 1，**变异 4/4 真红**（读侧不过滤 3 红、写侧误杀 4 红、runner 不接线 1 红、`reason` 写成 timeout 2 红）。**取证后不做**：TUI 的 `PromptBridge` 超时（已按队列依次摆出、不打架；人在跟前，把「正在想」超时成拒绝更糟）。详见 `spec/ask-channel.md` 的「演进（P1-59）」节。按 P1 族惯例保持未勾
- [ ] **P1-60 并发执行器聚合抛错 + 启动错峰 + 优雅 drain** —— 立即抛会丢掉在途昂贵调用的结果（I#40） —— 注（2026-10-21）：**取证后不需要 drain**。原本担心「一个 worker 抛错 ⇒ 其余 worker 的拒绝变成 unhandled rejection ⇒ 按 Node 默认策略崩进程」—— 实测**不成立**：`Promise.all` 给**每一个**传入的 promise 都挂了处理器，第一个 reject 之后其余的仍被它接住。剩下的只是「其余错误被静默丢弃」的信息损失，而 `executeCall` 把工具错误转成 error result 落日志（不抛），实践中「多个 worker 同时抛」走不到。「启动错峰」也没做：并发上限 10、每个工具启动是微秒级，没有可观测的启动风暴。判据改成**阳性对照**（`tool-dispatch-limits.test.ts`：确实让 4 个 worker 同时抛，断言进程级零 unhandled），将来谁把 `Promise.all` 换成 `race` 或手工 `.then` 会红。按 P1 族惯例保持未勾
- [ ] **P1-61 会话 fork/branch 产品面与分支摘要** —— fork 已有，但回退会丢上下文（H#29；C§1.4） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-61` 行：`session/branch-summary.ts`（确定性渲染 + 省略如实标注）+ `session/tree.ts` + `session/revert.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-62 会话树/工作区体系/来源徽标/排序稳定性** —— 会话列表会随活跃时间上下跳（A§6.4） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-62` 行的范围为准**：该行主张「会话树」（`session/tree.ts`（`forkedFrom` 派生、坏日志成环降级为根并标 `cycle`））；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-63 resume 一致性自检 + 跨项目/跨 worktree resume** —— 链被截断时无法察觉（G#25、G#26） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-63` 行的范围为准**：该行主张「resume 跨项目/跨 worktree」（`cli/src/resume.ts`（本地 → 同仓 worktree 直接续 → 别的项目给 `cd` 指路））；其余子项按未做对待；表行只主张「跨项目 / 跨 worktree 的指路」⇒「链被截断时无法察觉」的**一致性自检没做**；按 P1 族惯例保持未勾
- [ ] **P1-64 SQLite 事件序列索引与 JSONL 双轨（热路径查询）** —— fold 是全量重放，会话多时恢复变慢（G#28） —— 注（2026-10-23）：**实测驳回，不做**（roadmap「部分实现」列它的意思：FTS5 派生索引已有，缺的是「事件**序列**索引」；实测数据与重估条件在 roadmap 的「实测驳回」节，结论是恢复成本不在这里）；按 P1 族惯例保持未勾
- [ ] **P1-65 增量投影缝与 watermark 缓存** —— 全量重放是恢复成本的主要来源（F§2A3） —— 注（2026-10-23）：**实测驳回，不做**（`event-log.ts` 的 `foldEvent` + `shared-snapshot.ts` 的结构共享 + 单调 revision 已有；缺的「fold 侧 watermark 持久缓存」实测不需要，见 roadmap 的「实测驳回」节）；按 P1 族惯例保持未勾
- [ ] **P1-66 文件变更订阅驱动的 UI 增量与工作区导出** —— 无推送通道，前端只能轮询；导出会悄悄少东西（I#25、I#26） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-66` 行的范围为准**：该行主张「文件变更订阅驱动 UI」（`workspace/watch.ts`（一根一监听扇出多订阅者、各自 seq 游标+静默窗）+ `server/src/ui/page.js` 的 `/watch` SSE）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-67 沙箱拒绝的归因与自愈链** —— 现在只把裸跑写进 ask 文案，没有申请授权与白名单反灌（E§3#16、E§1.2） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-67` 行的范围为准**：该行主张「沙箱拒绝归因」（`agent/tools/sandbox.ts` 的 `看着像沙箱拒绝`（EPERM / sandbox-exec / bwrap 三类）+ `bash.ts` 消费）；其余子项按未做对待；表行只主张「看着像沙箱拒绝」的**归因** ⇒「申请授权与白名单反灌」那条**自愈链没做**；按 P1 族惯例保持未勾
- [ ] **P1-68 沙箱失败规则的表达力（退出码门控 + 整行精确排除 + 致命签名）** —— 现在无法表达「Landlock 失败必须是退出码 125」（F§2D18、F§3#5） —— 注（2026-10-21）：**已在（形态不同），规则表不做**。三样本仓拆在两处：①**退出码门控** = 探针自己定义判负码（`probeUnshare` 的 `UNSHARE_FENCE_FAILED = 4` 表示「栅栏没立起来（写 `/usr` 居然成功）」，与「进程起不来」分开；各 `probe*` 以 `status === 0` 整体门控）；②**整行精确排除 + 致命签名** = `isProcMountFailure(stderr)` 要求**两个正则同时命中**（proc 挂载原文 × errno 措辞），且分类**故意收窄**——不命中就 fail-closed，不许把任何 4xx/挂载错读成「proc 的锅」然后悄悄降级（判据带三条阴性：workspace bind 失败、缺 errno 措辞、随机错误都必须 `false`）；③**「Landlock 必须是 125」不适用**：本仓不调外部 landlock 工具（Linux 是 `bwrap`/`unshare`、macOS 是 `sandbox-exec`），探针**真跑一次生产 profile 形状的产物**再看退出码 / `test -d /proc/self`，没有「别人的退出码约定」要记。沙箱**不可用**的分类仍是结构性的（`sandbox-unavailable` / spawn 失败 / 命令自身非零），不是逐行排除 —— 那套依赖措辞，漏判的代价是把真失败读成通过（`G6-07` 已裁）。**不做**：把三样统一成可配置规则表（规则表更难被证伪，而真跑探针 + 计数/退出码可复现）。重估条件：出现「某个外部工具的失败只能靠签名判、而我们又必须调它」的实例 ⇒ 按**那一个工具**加适配层，每条签名配一条反例。详见 `spec/sandbox.md` 的「沙箱失败规则的表达力」演进节。按 P1 族惯例保持未勾
- [ ] **P1-69 沙箱策略分层与网络单独成策略** —— 现在 profile 是一整块（G#23） —— 注（2026-10-23）：**两问都裁清**（`spec/sandbox.md` 的 2026-10-23 节，用上游同一处代码当尺子）。①**「分层」已经在**：策略是结构化对象 `SandboxOptions { readOnly, readOnlyRoots, inner, proc }`，profile 是**编译产物**（SBPL 文本 / bwrap 参数计划）—— 与 codex 的 `enum SandboxPolicy { ReadOnly{network_access} / WorkspaceWrite{writable_roots,…} }` → `seatbelt.rs`/`bwrap.rs` 同形；`readOnlyRoots` 与 `WritableRoot.read_only_subpaths` 是同一件事的两种写法。**不拆「可组合的多层」**：SBPL 是**后写覆盖**（allow workspace 必须写在 deny 之后，反了则 /Users 下工作区写全被拒，有实测），把有顺序的规则表拆层再拼回来是把顺序语义藏进拼装顺序 —— 更难被证伪，且没有任何配置面按层暴露（没有消费方）。②**「网络独立成策略对象」不做**：上游也**没有** —— `network_access: bool` / `NetworkAccess{Restricted,Enabled}` 只是 policy **里的一个字段**；真正独立成篇的是域名白名单/代理（`G6-10`/`G6-11`/`G6-13`，已判不做并带触发条件）。本仓唯一真差的是 `network_access` 那个字段（两个档都硬写禁网）；要不要开是**产品决定**，随 `G6-13` 的触发条件（真出现要按域名给出网）一起做，在那之前加一个恒 false 的旋钮等于铺壳。按 P1 族惯例保持未勾
- [ ] **P1-70 hook 行为面与执行策略（可改写入参/阻止/追加上下文；failureMode/重试/并发/队列）**
  —— 注（2026-11-20 续）：**`Stop` 事件已补**（每次 run 收尾；幂等按 run seed；`hook/exec` 枚举三处同集；
  runner 收尾顺序 Stop → SessionEnd；观察型不阻断）。判据：session-hooks 新增 Stop 幂等单测 + runner
  集成（两轮 `S,T,E`→`T,E`）。**仍缺**：SubagentStop / PreCompact / UserPromptSubmit（后者本仓有既有注入面，
  按 spec 不做）/ 异步 hook（`{async:true}`+watchPaths）。详见 `spec/external-hooks.md` 演进节。
 —— 无外部 hook 即无生态（与 P0-20 同源，此处为质量细节）（G#36；C§7.9、C§10.13、C§11.7） —— 注（2026-10-23）：**v1 已落地**（`spec/external-hooks.md`）。`hooks/external.ts`：`PreToolUse` / `PostToolUse` 两个事件、真 spawn `/bin/sh -c`、stdin JSON、`exit 2` = block、超时 `SIGKILL`、stdout 上限 1MB、`hooks.commands` **只留用户级**（一条写进仓库的 hook = 执行任意命令，不进项目白名单）；`dispatchPreExecute` 改 async（外部 hook → waterfall，`updated_input` **仍过 policy**，`decision: allow` 不作为放行）。判据 21 条、**变异 3/3 真红**。**仍缺**：其余五个事件（SessionStart / UserPromptSubmit / Stop / SubagentStop / PreCompact）与异步 hook（`{async:true}` + watchPaths），重估条件写在该 spec；按 P1 族惯例保持未勾
- [ ] **P1-71 企业级集中配置与组织策略层、审计日志** —— 无组织级策略与审计（C§10.21） —— 注（2026-10-23）：**两半都判不做**（既有裁定 `spec/policy.md` 的 `G6-75`/`G6-36` + 本次复核节）。①**组织层**：上游形态不是「多读一个设置文件」而是**分发渠道**（macOS managed preferences 只认 `/Library/Managed Preferences/`、Windows `HKLM\...\Policies` 注册表、Linux `/etc/.../managed-settings.json`，加远端与 drop-in，`first-source-wins`；`mdm/settings.ts` 316 行 + `pluginOnlyPolicy.ts` 锁面）——代码是小头，大头是产品决策（谁签、怎么验、冲突以谁为准、怎么让用户看见「设置被压了」）。②**审计出口**：事实链**已全在**（`ask/requested` 带风险档与来源、`ask/answered` 选了哪个按钮、`POLICY_DENY_CODE` 结构化拒绝码、账本 `at`+`source`+`history`、`daluo auth ls` 时刻+来源、`daluo log --export` 字节级含行级校验和），缺的只是「跨会话按安全相关性**过滤**」这一层（`daluo log` 只看单会话尾部、无类型过滤；账本 `history` 只渲染最后一条）。**量了真实使用面**：86 份会话日志 / 4137 事件里 `ask/requested` 仅 **3** 条，`~/.config/daluo/settings.json` 里账本条目 **0** 条 ⇒ 现在没人回看安全决定（同 `P0-21` 的口径：可观测性已在事件日志里，别开第二个真相源）。**重估条件**：组织层 = 真出现「公司统一限制、个人不许放宽」⇒ 先定来源/签名/校验/冲突优先级；审计 = 真出现跨会话回看安全的现场（事故复盘 / 合规报告）或账本开始有真实条目 ⇒ 第一步给 `daluo log` 加**过滤**（用 `isDeniedToolResult`/`POLICY_DENY_CODE` 判，不新开存储）+ 渲染账本 `history`。按 P1 族惯例保持未勾
- [ ] **P1-72 TUI 产品面（滚动回溯/鼠标/分页/插件化 sidebar/keybind/theme）** —— 剩余：插件化 sidebar 与可配 keybind（D§18.2；F§2H34；E§1.2(tui/)） —— 注（2026-10-21）：**条目正文的两条事实已过时，五项已落，剩两项取证后不做**。「视口硬编码 40 行」**不成立**（`app.ts` 是 `stdout.rows ?? 24` 且订阅 resize，刀79）；「无回溯无鼠标」也不成立（刀1 滚动/整页/半页/吸底；刀49 的 `mouse.ts` 是滚轮协议解析的唯一一处，`1000h`+`1006h` + SGR，`tui-mouse.test.ts` 钉纯函数）。已落五项：滚动回溯（刀1）、鼠标滚轮（刀49）、分页与帧调度（刀6/刀79）、theme（刀19，`/theme` 三档落 `ui.theme`）、keybind 的 vim 两档（刀24，落 `ui.vim`）。**不做**：①**插件化 sidebar** —— 没有「谁来写这个插件」的消费方，本仓等价物（`/` 面板、`@` 补全）**自带数据源**，插件化只多一层装配与生命周期，而收益（换布局）在纯终端里看不到；重估 = 出现第三方要放自己面板的甲方。②**可配 keybind 整张表** —— 现有键位按平台/终端习惯取（先例：粘贴走 `Cmd+V`），**没有键位冲突现场**（用户没报过某键被输入法/终端抢）；暴露可配表等于把解释成本转给用户，还要为每个键写「配错怎么办」；重估 = 用户报出具体冲突，那时按**那一个键**做，不开整张表。详见 `spec/tui.md` 的「产品面清单的现状核对」演进节。按 P1 族惯例保持未勾
- [ ] **P1-73 桌面端机制面（多会话标签/内嵌终端/Cockpit/SideChat/Rewind/GoalBar/语音/系统集成）**
  —— 注（2026-11-20）：**多会话标签已落地**（Web 顶栏「会话页签条」：打开过的会话可切换/关闭、刷新保留、
  上限 12；`packages/web/src/sessionTabs.ts` 纯状态 + 3 例判据；`spec/web-ui.md` 决策 88）。
  内嵌终端/GoalBar 此前已在（见 `.scratch/p1-partial-audit-2026-11-20.md` §P1-73）。
  注（2026-11-20 第二批）：**Rewind（Web 侧）已落地**——新增 `GET/POST /revert` 两条路由（复用 core
  `planRevert`/`revertToMessage`；源会话只读、真回退产出新会话、在跑 409）＋右栏「回退」页签
  （锚点列表 → 只读计划 → 确认）。判据 `packages/server/test/rewind.test.ts` 2 例。**仍缺**：
  **SideChat 已落地**（旁路对话面板：独立新会话建后立即归档、不写主日志；`spec/side-chat.md`；
  判据 3 例）。仍缺：Cockpit / 语音 / 系统集成（electron/tauri）——见「P1 剩余项收口」注。
 —— 桌面是机制密度最高的一页，daluo 只有 TUI + server（A§7.4）
- [ ] **P1-74 IDE/SDK 嵌入形态（ACP/契约层/SDK 工厂/内存 session/传输抽象）** —— 内核不感知 UI 是同时养多端的唯一路径（G#37；H#27/28；F§2H37）；注（2026-10-08）：其中 **SDK 工厂 / 内存 session**（`G9-14`，`7c399f1`）与 **传输抽象分层**（`G9-15`，`11d839b`）**两件已落**（`spec/embedding-sdk.md` / `spec/framed-transport.md`），余 ACP / 契约层未动 —— 本条按 **P1 族惯例不勾选**，只加注记 —— 注（2026-11-20）：
  **ACP 最小面已落**（`daluo acp`：JSON-RPC over stdio；initialize / session/new / session/prompt
  （流式 session/update + stopReason）/ session/cancel；`spec/acp.md`；判据 `packages/cli/test/acp.test.ts`
  同日续 1：**`session/request_permission` 往返已接**（askPermission/askUser → 出站请求，取消/未知
  optionId 一律 deny；modify 不映射、allow-persist 只到会话内——限制写进 spec）＋**图片块已接**
  （base64 落盘成 UserImage，promptCapabilities.image: true）。
  同日续 2：**`session/load` 已接**（会话 id = 日志文件名 ⇒ 跨进程可恢复；加载回放最近 400 条文本、
  之后可继续 prompt）。**仍缺**：`fs/*`/`terminal/*` 客户端能力、`session/list`、embedded context、
  IDE 侧 SDK 契约层对接——**已逐条收口**（fs/terminal 属客户端能力面、本仓工具在宿主本地执行，
  实现即假能力；session/list 暂不做；理由见 `spec/p1-remaining-decisions.md`）
- [ ] **P1-75 非交互输出工程化（NDJSON 卫生守卫、失败不输出半成品 JSON、退出码规范、程序化凭据）** —— CI 可预测性的基础（G#35、G§3#8；C§5.8、C§4.8、C§6.8、C§9.8） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-75` 行的范围为准**：该行主张「非交互输出工程化」（`cli/src/stdout-guard.ts`（NDJSON 守卫）+ `cli/src/output.ts` + `cli/src/exit-codes.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-76 服务端队列语义（busy 入队 + queued 回显 + abort 两级 + forceStop 先落盘 + 落盘串行化 + 状态唯一写入口）** —— 纯本地就能吸收，直接加固 daluo 已有的 steps/abort/落盘（I#8/9/10/11/12、I§4#4/5） ⚠️**已复核剔除（见上）** —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-76` 行的范围为准**：该行主张「服务端队列语义」（`server/src/server.ts` 的 `placement: 'steering'\|'queued'` + 409 `busy` + `session/inbox.ts`）；其余子项按未做对待；表行只主张 `placement` / 409 `busy` / `inbox` 三件，`forceStop` 全仓零命中；按 P1 族惯例保持未勾
- [ ] **P1-77 就绪探针与状态恢复（startup-ready + 一次拉回 queue/current）** —— 「连上」不等于「能用」；重连后队列会丢（I#5、I#6） —— 注（2026-10-21）：**恢复那一半早已落；就绪探针取证后不做**。队列：`GET /queue` 从**日志 fold 态**现取 `pendingInputs`（跑着读活日志、没跑就 `EventLog.restore`）—— 状态唯一写入口就是事件日志，重连拉回不依赖任何内存影子。当前一轮：`/events` 与 `/watch` 都按 `Last-Event-ID`（或 `?since=`）**按 seq 续取**，够不着就**老实报 `gap`**（判据：`watch.test.ts` 的「旧游标 ⇒ 报 gap」），页面据此整块重取。**`/health` 的 `ready` 字段不做**：它无条件 `{ ok: true }` 是**存活**探针（`spec/b3-server.md` 第 17 行的定义），而 readiness 的真实消费者是容器编排 —— 本仓**没有部署工件**（无 Dockerfile / compose / k8s 清单），加 `ready`/`missing` 就是造一个没有读侧的死字段（`P1-39` 那一课的反面）。重估条件（可机械检索）：仓里出现 `Dockerfile`/`deploy/`/k8s 清单，或出现「进程活着但依赖没配好、探测方据此接了流量」的实例 ⇒ 那时加 `ready` 并**同一次**接线到部署 probe。详见 `spec/b3-server.md` 的「就绪探针与状态恢复」演进节。**2026-10-23 收口（页面侧那半边）**：上一轮核的是「服务端读得出真相」，这次核**页面会不会回去问** —— 逮到两处（都改在 `packages/server/src/ui/page.js`）：① 队列面板只在投递（`message/user` 带 `inboxId`）时重取，`inbox/edited|removed|requeued|queued` 不触发 ⇒ 别的标签页/设备撤掉的项一直挂着；② `/events` 的 `EventSource` 重连只补**事件**，而「此刻的队列/运行态」有独立入口 ⇒ 没有 `onopen` 回去问，跑着的回合也不接回 `/live`。落法：`queue-sync` 纯函数 `队列可能变了` + `render()` 入口单点重取；`es.onopen` 是**唯一**的「连上就拉回」入口（首连与重连同一条路，不给它加首连守卫：`loadQueue()` + `探运行态(name)`；探测收成一份实现）。判据 7 条（`packages/server/test/ui-queue-resync.test.ts`，含「词表与 `SessionEvent` 联合同源」）/ 变异 5/5 真红（另按源码预算惯例先省两轮后入账 +19 行，理由在 `scripts/source-budget.json`）；「startup-ready」那半仍判不做（无部署工件 ⇒ `ready` 没有读侧）。按 P1 族惯例保持未勾
- [ ] **P1-78 静态门体系（verify-*、完整度门、覆盖率/重复度门、文档新鲜度、源码预算棘轮）** —— daluo 有 check:erasable 等，但门数量与覆盖面差异大（F§2I41、F§1.3、E§4.1） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-78` 行的范围为准**：该行主张「静态门体系」（`package.json` 的 `check` 链（12 道）+ `check-source-budget.ts`（棘轮）+ `check-blind-spots.ts`）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-79 关键域补真闭环（guardian/council/computer-use/skills-fs/auto-memory/TUI/plan-mode）** —— 只有 mock 的域等于没有回归保护（D§20） —— 注（2026-10-21）：**「盘点结论」那半已落地**成机械闸（`scripts/check-real-paths.ts` + `real-path-registry.ts`，10 个关键域每个都必须表态：真跑证据 / 条件真跑 / 承认只能 mock 并写触发条件），按 P1 族惯例保持未勾。**逐域补测那半不在本条**：本仓的形态是先有闸（不许有域默默只有 mock），域覆盖靠各条 `G*` 的真跑用例推进
- [ ] **P1-80 事故复盘体例与决策记录（固定结构 + seq 证据 + 归档冻结）** —— daluo 有 spec 与 TODO，缺可查的失败叙事（F§2I40、F§3#12、F§4.1） —— 注（2026-10-13）：与 `G8-20`/`G10-11` 同源，已随本片落地（`spec/postmortem.md` + `postmortem/0001-*`）；按惯例（`P1-28` 同款）保持未勾、只写注记
- [ ] **P1-81 「闸必须自证能失败」与「规则必红过」** —— daluo 已有方向（规则必红过），需要变成机械要求（F§4.4#2、F§4.3#3） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-81` 行：`scripts/check-gates.ts`（G1 三向穷尽 / G2 逐闸真跑必红 + 正控必绿）+ `gate-registry.ts`）；按 P1 族惯例保持未勾
- [ ] **P1-82 「模型可见 ⟺ 已记录」的机械断言** —— 与 daluo 第一原则同源，但缺运行时断言（F§4.4#5） —— 注（2026-10-23）：**已实现**（roadmap「已实现」表 `P1-82` 行：`agent/request-invariant.ts`（独立 `restore` + 全量重放重建再比对，fail loud；opt-in `DALUO_INVARIANTS=1`））；按 P1 族惯例保持未勾
- [ ] **P1-83 CI 与提交闸的补偿** —— 唯一自动闸是本地 pre-commit（CI 撤销是用户决定）（D§20）
- [ ] **P1-84 全自动模式的硬边界与「无后端即如实告知」** —— 已把裸跑写进 ask 文案，但敏感文件/破坏性命令规则集偏薄（A§5.2；D§3.3） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-84` 行的范围为准**：该行主张「全自动模式硬边界」（`agent/policy.ts` 的凭据类短名单（私钥族 / 云厂商 / `.env*` / `.netrc` / `.pem`）+ 禁命令清单）；其余子项按未做对待；按 P1 族惯例保持未勾
- [ ] **P1-85 授权视图与会话级热切的产品化** —— escalation 单向、无 TTL；无集中授权总览（A§5.3；D§6） —— 注（2026-10-23）：**半落地，以 roadmap「已实现」表 `P1-85` 行的范围为准**：该行主张「授权视图与会话级热切」（`cli/src/auth.ts`（已知对象 ∪ 账本键，含没表过态的）+ `authorization/ledger.ts` 的 `authorizationView`）；其余子项按未做对待；表行只主张授权总览（`cli/src/auth.ts` + `authorizationView`）⇒ **escalation 仍是单向、无 TTL**（同 `P1-10` 注）；按 P1 族惯例保持未勾

#### P2（85 条）

- [ ] **P2-01 缓存保活 ping（每 5 分钟维持 5 分钟 TTL）** —— Aider（C§8.1、C§8.10#3）
- [ ] **P2-02 「缓存已冷就短路」的顺序** —— Claude Code（G§3#7）
- [ ] **P2-03 把缓存成本写成交互约束（模式不可中途改）** —— Amp（C§9.1、C§9.10#3）
- [ ] **P2-04 「系统模型」分层承担压缩与多模态** —— Amp（C§9.1、C§9.10#4）
- [ ] **P2-05 压缩执行者建模成具名隐藏 agent** —— opencode（C§3.1、C§3.10#1）
- [ ] **P2-06 压缩阈值作用域 total / body_after_prefix** —— Codex（C§2.1、C§2.10#4）
- [ ] **P2-07 显式拒绝自动上下文管理** —— Aider（C§8.1、C§8.10#5）
- [ ] **P2-08 仓库级符号地图 Repo Map（每次请求全量 + 重要性裁剪）** —— Aider；天枢 buildRepoMap（C§8.1、C§11.1；E§1.2(repo/meridian-graph.ts:73)）
- [ ] **P2-09 代码模式（写 JS 代替 N 次工具调用 + 沙箱与预算）** —— Codex、opencode（G#17、G§1.2）
- [ ] **P2-10 编辑格式作为一等抽象 + 按模型适配（whole/diff/diff-fenced/udiff）** —— Aider（C§8.2、C§8.10#1、C§11.2）
- [ ] **P2-12 命令安全性由模型逐条打标** —— Cline（C§7.2、C§7.10#2）
- [ ] **P2-13 专有工具：oracle / librarian / painter** —— Amp（C§9.2、C§9.10#2）
- [ ] **P2-14 plan mode 做成模型可调用工具** —— Gemini（C§5.2、C§11.2）
- [ ] **P2-15 自文档查询工具** —— Gemini（C§5.9、C§11.2）
- [ ] **P2-16 Starlark 规则引擎 + tree-sitter 复合命令拆分** —— Codex（C§2.3、C§11.3；G#18）
- [ ] **P2-17 网络双开关语义矩阵** —— Codex（C§2.3、C§2.10#2）
- [ ] **P2-18 审批人外包给 reviewer 子代理 + 本地策略文件** —— Codex（C§2.3、C§2.10#3）
- [ ] **P2-19 沙箱作用域 per-command vs whole-process** —— Factory（C§4.3、C§4.10#2）
- [ ] **P2-20 hook 本身也在沙箱内执行** —— Factory（C§4.9）
- [ ] **P2-21 sandbox.json 多源合并规格 + SSRF 默认阻断** —— Cursor（C§6.3、C§6.10#1、C§11.3）
- [ ] **P2-22 硬编码保护路径清单（含哪些配置目录反而可写）** —— Cursor（C§6.3、C§6.10#2）
- [ ] **P2-23 五种 OS 级沙箱实现** —— Gemini（C§5.3、C§5.10#3）
- [ ] **P2-24 重定向默认禁止 + 逐规则豁免** —— Gemini、Cline（C§5.3、C§7.3、C§11.3）
- [ ] **P2-25 策略引擎带优先级与子代理维度 + denyMessage 解释** —— Gemini（C§5.3、C§11.3）
- [ ] **P2-26 权限提示可加注释（Yes 后转发模型 / No 作为拒绝理由）** —— Claude Code（C§1.3、C§11.3）
- [ ] **P2-27 工作区外路径作为独立权限域** —— opencode（C§3.3、C§3.10#3）
- [ ] **P2-28 「always 批准」范围由工具申报** —— opencode（C§3.3、C§11.3）
- [ ] **P2-29 默认不请求批准、权限交给可编程插件（tool.call 四种返回语义）** —— Amp（C§9.3、C§9.10#1）
- [ ] **P2-30 子代理输出扫描（prompt-injection 形状标记）** —— Claude Code（C§1.5、C§1.10#4）
- [ ] **P2-31 子代理禁止提问** —— Factory（C§4.5、C§4.10#3）
- [ ] **P2-32 子代理模型暴露给 hook** —— Cursor（C§6.9、C§11.4）
- [ ] **P2-33 子代理工具隔离架构级 + 内联专属 MCP** —— Gemini（C§5.5、C§11.4）
- [ ] **P2-34 内置子代理设计动机成文** —— Cursor（C§6.5、C§11.4）
- [ ] **P2-35 worker/validator 双角色 + 分别配模型与推理档** —— Factory（C§4.5、C§4.10#4）
- [ ] **P2-36 远端执行作为一等模式（orb / runner / in-cloud）** —— Amp、Cursor（C§9.8、C§11.4）
- [ ] **P2-37 沙箱即服务整条线（远端会话 + SDK 连接）** —— hicode-sandbox（I#1、I§2.4）
- [ ] **P2-38 单端口反代 + 边缘鉴权网关（口令四通道 + Accept 分流）** —— hicode-sandbox（I#2、I§2.6）
- [ ] **P2-39 「以后端自报端口为准」的反代** —— hicode-sandbox（I#3）
- [ ] **P2-40 ack RPC 统一壳 + payload 摘要日志** —— hicode-sandbox（I#4）
- [ ] **P2-41 鉴权先比长度再 timingSafeEqual + 免鉴权白名单** —— hicode-sandbox（I§2.6、I§4#1）
- [ ] **P2-42 多租户（appId 与 sandboxId 组合 token；scopeInfoOf 如实回显）** —— hicode-sandbox / procode-ide（I§2.6）
- [ ] **P2-43 沙箱能力自检（三类探测 + 落文件 + 可进健康检查）** —— hicode-sandbox（I#36）
- [ ] **P2-44 离线依赖资产（清单 + 版本归档 + 保留策略）** —— hicode-sandbox（I#35）
- [ ] **P2-45 技能/资产内容指纹多版本 + 双层 + 锁定** —— hicode-sandbox（I#33）
- [ ] **P2-46 worker 池（fingerprint 分池 + 亲和 + 活跃上限 + 空闲回收 + 隔离分级 + 自愈）** —— hicode-sandbox（I#14/15/16/18）
- [ ] **P2-47 端口发现（进程树归属 + 基线固定）** —— hicode-sandbox（I#19、I§4#8）
- [ ] **P2-48 孤儿进程「下次启动先收尸」** —— hicode-sandbox（I#20、I§4#9）
- [ ] **P2-49 会话分享/可见性与多人协作** —— Amp、OpenCode（C§3.4、C§9.4、C§11.4）
- [ ] **P2-50 线程跨端续接** —— Amp（C§9.4、C§11.4）
- [ ] **P2-51 Memory Bank 式官方方法论（结构化 markdown 约定）** —— Cline（C§7.6、C§11.5）
- [ ] **P2-52 卷弧双层滚动规划 + 每 N 章全局重梳理** —— spica（H§2.3）
- [ ] **P2-53 多路召回合并 rerank（四路来源、同章合并、远章稳定优先）** —— spica（H§2.3）
- [ ] **P2-54 contextual embedding（先写上下文前缀再 embed）** —— vega（H#11、H§2.4#5）
- [ ] **P2-55 标注即 few-shot 即测试集** —— vega（H#10、H§2.4#4）
- [ ] **P2-56 名归一（权重驱动正名 + 拒绝 LLM 噪声别名）** —— vega（H§2.4#2、H§4#13）
- [ ] **P2-57 领域插件注册表（entry points + 热重载 + 内核领域中立）** —— vega（H#9、H§2.4#3）
- [ ] **P2-58 漂移指纹（把风格/行为不一致变成可计算指标）** —— spica（H#6、H§2.3#3）
- [ ] **P2-59 否定式风格约束（禁用词表，出现即失败）** —— spica（H#24）
- [ ] **P2-60 承诺/待办 ledger（任意「被承诺但未完成的事」）** —— spica（H#5、H§2.3#1）
- [ ] **P2-61 传输抽象分层（CBOR 分帧）与 in-memory session 工厂** —— pi（H#27、H#28）；注（2026-10-08）：**两半都已落，本条目已无剩余缺口** —— 传输抽象分层 = `G9-15`（`11d839b`，`spec/framed-transport.md`：分帧 / 传输 seam / 消息 / 客户端 / 载体适配器）、in-memory session 工厂 = `G9-14`（`7c399f1`，`spec/embedding-sdk.md`）；其中「CBOR 载荷编码」是**有意不做**（编码与分帧正交，无消费方）。按 **P2 族惯例不勾选**，只加注记
- [ ] **P2-62 扩展面二分（事件只读 vs hook 可改）** —— pi（H#30）
- [ ] **P2-63 从 CLI --help 自动生成技能 + 技能按 sha256 精确退役** —— 天枢（E§1.2(`cli-skill-generator.ts:232`、`skill-loader.ts:904`)）
- [ ] **P2-64 计划事实锚校验（回读磁盘校验 missing-file/line-out-of-range/root-mismatch）** —— 天枢（E§2#12、E§1.2(`plan/plan-fact-anchors.ts:129/297`)）
- [ ] **P2-65 契约密封（批准后 sha256 密封，改写需显式豁免留痕）** —— 天枢（E§2#12）
- [ ] **P2-66 项目编年史 + dream 蒸馏 + songline 接力** —— 天枢（E§2#15、E§1.2(`constellation/`)）
- [ ] **P2-67 免疫系统三层 + 统一劝导总线 + advisory 采纳核销** —— 天枢（E§2#13、E§1.2(`advisory-readback.ts:475`)）
- [ ] **P2-68 计划缓存 / Agent JIT / MCTS 规划 / bandit 晋升闸** —— 天枢（E§2 次级）
- [ ] **P2-69 触发式自启（cron 8 种触发 + 信任分级审策略）** —— 天枢（E§1.2(`server/cron-scheduler.ts:16-56`)、E§2#15）
- [ ] **P2-70 工具定义字节稳定的集群派发（galaxy）** —— 天枢（E§1.2(`tools/galaxy.ts`)）
- [ ] **P2-71 `--help` 反解命令树生成 SKILL.md（commander/click/argparse 三 dialect）** —— 天枢（E§1.2）
- [ ] **P2-72 CPU worker 池（diff/事件解析移出主线程 + 空闲回收 + 非法值处理）** —— 天枢（E§1.2、E§3#14）
- [ ] **P2-73 世界状态由 host 主动喂给 agent（同一份数据服务人与 agent）** —— spica（H#4、H§2.3）
- [ ] **P2-74 单轮 Arbiter + 独立审计库（落盘失败不阻断）** —— spica（H#16、H§2.3#5）
- [ ] **P2-75 Agent Notes（2,206 篇决策记录，归档冻结）** —— dsh（F§2I40）
- [ ] **P2-76 无 key 录制会话回放测试 + 快照所有权约定** —— dsh（F§2I39）
- [ ] **P2-77 60 个 verify-* 静态门 + 生成物新鲜度门** —— dsh（F§2I41）
- [ ] **P2-78 类型图生成 → 强类型 RPC（Remote namespace）** —— dsh（F§1.1(`api/typert/generator`)）
- [ ] **P2-79 模型自己写插件并热挂载（tool-cordis / plugin_manager）** —— dsh（F§1.1）
- [ ] **P2-80 委派给别的 agent 产品（七种 subagent provider 同接口）** —— dsh（F§1.1、F§2E22）
- [ ] **P2-81 多协议 provider 同一接口（in-process/spawn/fork/ACP）** —— dsh（F§2E22）
- [ ] **P2-82 运行时不变量注册表 + 空 checker 判非法** —— dsh、sirius-base（F§2G33、F§3#22）
- [ ] **P2-83 图片卸载（image offload）作为 message projection** —— dsh（F§2B8）
- [ ] **P2-84 worker 子进程 NDJSON 协议与 SIGTERM→300ms→SIGKILL 梯度** —— 天枢（E§1.2(`agent/worker-process/`)）
- [ ] **P2-85 TUI 渲染核的逐文件 Apache-2.0 保留与二次演进** —— 天枢 dsh 插件（A§10.2）

### 全量差距（G1–G10，2026-09-21 立案 485 条 → 现值 **491**）

> 每条：**条目** —— 现状与依据；来源报告小节（「N 家」= 有 N 家产品在做）。

#### G1 上下文与提示词工程（缓存 / 压缩 / 注入分层 / token 预算） —— 50 条

- [ ] **G1-42 MCP 工具按需/延迟加载（tool search；或打包进 skills 的 mcp.json）** —— 注（2026-10-13 第 29 批勘察：**已登记「排低」，且有实测证据**）**：`spec/compat-sirius.md:16/89/117` 三处登记 —— tool_search/ToolSearch **排低（不是不做）**，**触发条件 = 工具面显著增大、或出现「选错工具」**；并且不是拍脑袋排低：**实测 300 次调用、40+ 工具，0 次选错工具**（`:117`）。本仓工具面当前规模下「延迟加载」解决的是不存在的问题。**注（2026-10-14 第 107 批复核，维持未勾）**：claudecode 侧这次实读到了它的**完整形态**（`tools/ToolSearchTool/*` 471+121 行 + `utils/toolSearch.ts` 756 行：`select:` / 关键词 / `+必须` 三种查询、`shouldDefer` / `alwaysLoad`、延迟清单走 system-reminder）⇒ **真要做时形状是清楚的**；但本仓仍是**实测无需求**，且另有一条**渐进披露**已在（`skill` 工具两阶段：listing 只给 name+description、选中才取正文）。**触发条件不变**：工具面显著增大（例如接多个 MCP server 后工具数翻几倍）或出现「选错工具」的实测。**保持未勾**（触发条件未到），**不当事已完成** —— 现状：无（D§15 MCP 只实现 tools）；来源：C§1.7、C§9.1、C§11.1、2

#### G4 记忆与检索（准入 / 失效 / 分层 / 混合检索 / 长期一致性） —— 56 条

- [x] **G4-21 记忆按 git common dir 归集（同一仓库的所有 worktree 共享）** —— **已收口（2026-10-14 第 109 批：不做，触发条件）**：项目记忆落 `<cwd>/.daluo/memory.jsonl`，而 worktree 是**隔离工作区**（`spec/workspace-worktree.md`）⇒ worktree 里的会话读到空的项目记忆 —— 这是**有意隔离**（并行子代理不该互相污染），但「按仓库归集」在长任务下有它的道理，取舍取决于 worktree 里跑的是短任务还是长任务。**触发条件**：真出现「在 worktree 里跑长任务、抱怨失忆」⇒ 按 **git common dir** 解析记忆路径，并把「`.daluo/` 下哪些派生件该共享、哪些该隔离」一次说清；— 现状：**已落（2026-11-10，触发条件满足：实测主仓 `memory.jsonl` 147KB、worktree 下压根没有该文件 ⇒ 在 worktree 里跑一整天读不到任何项目记忆）**。落法：`project-paths.ts` 新增 `projectRootOf(cwd)`（`git rev-parse --git-common-dir` 取父目录；**worktree 的 `.git` 是文件，向上找只能停在 worktree 自己身上** —— 变异②钉住这条），`projectMemoryFile`/`projectWorkflowsFile` 改锚它；**分界一次说清**：项目知识（`memory.jsonl`/`workflows.jsonl`）随仓库共享，会话日志与派生索引（`.daluo/sessions`、`.daluo/index`）仍 per-cwd —— 那是「这个工作区」的事。兜底：非 git / submodule / `--separate-git-dir` 退回 cwd。主仓 cwd 本就等于它的 canonical 根 ⇒ **零迁移**。判据 5 条、变异 2/2 真红（退回 cwd 锚 ⇒ 2 红；改向上找 `.git` ⇒ 只红 worktree 那条）；来源：H§4#3、1
- [x] **G4-52 机器渠道不得覆盖、也不得撤销用户主动记的同 key 记忆** —— ✅ **已落（2026-11-10）**：`pickMemoryWinner` 加渠道优先级（`是有效的人工条目(现有) && 是机器渠道(候选)` ⇒ `keep`，**判在时间之前**）+ `boundary.ts` 的 supersede 分支不封人工条目（换 key 封口 = 换条路走的同一个覆盖）。根因：自动提取写 `remember` 不传 `validFrom` ⇒ `ts = now` ⇒ 时间上恒赢。三个边界：已 `forget` 的不拦 / `manual` 覆盖 `auto` 照常 / `auto` 覆盖 `auto` 照常。**`origin` 是「确认人为」的判据**（缺它 ⇒ 存量老记忆被永久冻住——`provenance.test.ts` 的零迁移判据当场红，不是设计时想到的）。判据 +8、变异 2/2（3 红 21 绿 / 1 红 18 绿）。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照时发现（`hasMemoryWritesSince()` 的对应物本仓缺失）

- [x] **G4-53 注入与检索都要报记忆的年龄（模型不擅长日期算术）** —— ✅ **已落（2026-11-10）**：`recallRanked` 的打分是 `命中分 × confidence`，`ts`/`validFrom` **完全不参与**；注入又只给 `key: content` ⇒ 「2026-09 的约定」和「上周的约定」在模型眼里一样新，而这两条冲突时该信谁恰恰是长期记忆最容易骗人的地方。落法：新建 `core/src/session/memory-facts.ts`（`语义时间` = `validFrom ?? ts` + `formatMemoryAge` + `年龄后缀`，**唯一一份**），注入块（`request-step`）与检索工具（`memory/tools.ts` 的 `recall`）共用；`语义时间` 原先是 memory 包的私有函数（覆盖判定用），**上移到内核**——覆盖按 A 判、年龄按 B 显是同一类分家。粒度刻意粗（今天/昨天/N 天前/N 个月前/N 年前）：注入块逐字去重，秒级时间戳会每轮新增一条 `context/injected` 并炸前缀缓存；会话内同 key 只注入一次 ⇒ 块文本恒定。判据 +7（6 新 + 2 改）、变异 3/3（注入侧不写年龄 / 年龄读 `ts` 而非语义时间 / 检索工具不写年龄，各红在对的那条上）。**顺带修正上一轮的口径错误**：我说过「召回一条数据都没有」——实测历史日志里 `[context:memory]` 块 242 个 / 87 会话 / 94 个不同 key / 1183 条次（top1 `user_idle_identity_query_handling` 被注入 55 次），数据一直在，缺的是**年龄**与**命中后是否被用**。见 `spec/a4-memory.md` 演进节；来源：2026-11-10 与 Claude Code 记忆实现对照（memdir 把 mtime 翻成 `47 days ago`，理由同为「模型不擅长日期算术」）
- [x] **G4-54 把「注入了有没有用」量成一条可复现的命令（含仪器自检）** —— ✅ **已落（2026-11-10）**：上一刀（`G4-53`）的收尾是「卡在没有使用信号」；这一刀补的不是结论而是**仪器**——`npm run memory:recall`（`scripts/memory-recall.ts` + 14 例判据 + 变异 6/6），三层读数各带对照：①**词汇重合**（4-gram 覆盖率）注入 2.04% vs 同主题未注入 2.62% vs 不相关 1.82%；②**规则再犯率**（`tool_path_rejection_handling`）已注入 0/2 vs 未注入 8/15；③**动作面**（注入块之后模型有没有去 `recall` 看全文）5/12 次，其中 query 命中本块 5/5，但**撞别人的块也有 72%**。四条纪律：**假阳性只能靠结构化判据拦**（第一版文本匹配报 95 条全是假的——记忆正文自己含那几个字，而 `recall` 输出又落进 `tool/result`；改成「`output` 是对象且带 `error`」得 17 条真拒绝）、**仪器先量自己的分辨率**（对照组换样本能摆多宽；注入值落在区间内就直说「无分辨率」；一条切题对照都取不到时 `controlRange` 是 `undefined` 而不是 `[0%,0%]`——缺账不许印零）、**动作面也要对照组**（撞别人的块 72% ⇒ 单看 5/5 会把噪声读成信号）、**不新增事件类型**。判据里两条假绿形态都就地修了：两组数字**故意不等**（2/1，先前 1/1 时归属判反照样绿）、同主题候选**多于 k**（先前 1 条时把稳定取样换成 `Math.random` 也不红）。**明确没给结论**：四个数一个无分辨率、一个 n=2、一个 n=5——要结论得做消融实验（关掉自动召回比违规率），另立条目。见 `spec/a4-memory.md`「演进：把『注入了有没有用』量成一条命令」
- [x] **G4-55 自动召回的开关（`--no-auto-recall` / `DALUO_AUTO_RECALL=0`），带接线守卫** —— ✅ **已落（2026-11-10）**：`G4-54` 记下的那个缺口——「想做消融实验，但所有入口都硬装配 `autoRecall`，无从关起」——本刀补上。判定只有一处：`core/src/agent/auto-recall-knob.ts` 的 `自动召回开着(env, { 命令行关 })`（经 `internal` 转出），**两条输入一处判定**：命令行 `--no-auto-recall`（run/chat/tui）压过环境变量 `DALUO_AUTO_RECALL=0`（MCP 与 serve 只有环境面）。**坏值 fail loud**（`=abc` 报错而不是当开——静默当开会**让对照组静默失效**，跑完还以为做过对照）；空值 = 开。不写设置：与 `DALUO_INVARIANTS`/`DALUO_DANGER` 同类，是排障/评测用语而非长期偏好（要走 settings 得先过两层白名单）。判据 6 例，其中一组是**源码接线守卫**：任何一处 `autoRecall: {` 装配同文件必须出现 `自动召回开着(`、装配点总数 ≥5（塌陷即失效）——漏接一处比没有旋钮更糟（对照组脏了，读数却完全正常）。变异 3/3 真红（坏值静默当开 / 命令行不压环境 / server 漏问开关）。见 `spec/a4-memory.md`「关掉自动召回的旋钮」；消融实验本体仍缺任务集与真凭证（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）
- [x] **G4-56 消融实验：同一批任务开/关自动召回，比出因果（`--ablate`）** —— ✅ **已落（2026-11-10）**：`G4-54` 的日志审计是**无干预**的，永远给不出因果；`G4-55` 只解除了「没法关」。本刀把实验本体做出来：`node scripts/run-evals.ts --suite eval/suites/memory --real --ablate` —— 每条用例跑两遍（`DALUO_AUTO_RECALL=1` / `=0`），只比这条任务**自己的**判据过不过。**首跑 3/3 条有分辨力**：项目暗号（事实类，关组答「我不知道…任何我给出的暗号都只能是编造的」）、回复签名（行为类，关组只答「2」）、技术栈约定（命名约定类，关组拒答）。四件事：①**四种形态不能塌成两种** —— 「两组都过」是 `无`（任务不靠记忆），不是「差异为零」，所以汇总结论**不印百分比**，只印「几条有分辨力」（1/3 时也不会被读成 2/3 通过）；零分辨力退 `2`（仪器测不出东西）而不是 `0`。②**关组会自己去找记忆** —— `memory.jsonl` 就在工作目录 `.daluo/` 下，首跑一条用例的关组先 `glob *` 看见它再 `grep check|bun|npm` 读出来答对，报告把那条记成「无分辨力」而真相是**关组作弊**（方向完全相反）；`用例结果` 因此多了 `读过的记忆文件`（扫工具**入参**，`glob` 输出里列名字不算），据此判 `污染` 并判红；三条提示也都补了禁读约束。③**`--ablate` 不带 `--real` 直接退 2**：脚本模式的 runner 由 harness 自己装配、不装 `autoRecall`，在那里关开关是关一个不存在的东西。④A 组**显式**设 `=1` 而非留空：否则默认翻面时两组会静默变成都关，而报告看起来仍是一次成功的消融。判据 24 例、变异 **7/7** 真红（`有` 少看一维 / 分母用总条数 / 零分辨率退 0 / 反向塌进坏 / 不判污染 / 污染的退出码不算 / 连 glob 输出也算读过）。**仍未解决**：只有 3 条任务、全是问答形式、每条只跑 1 次 ⇒ 结论只是**方向**不是幅度（`spec/eval-harness.md`「已知覆盖不到的地方」第 6 条）。**第二轮（同日，加 3 条同义改写用例）**：仪器先补了两格读数 ——`用例结果.注入的记忆`（从日志 `context/injected` 读，不按 query 重算）+ 用例声明的 `期望注入`，据此分出 `漏召回`（开组压根没注入那条必需的 ⇒ **召回器**的问题，不是用例坏）与 `开关失效`（关组也注入了 ⇒ 对照组没成立，此前会被读成 `无`、方向完全反）。**读数**：01..03（提问与记忆**词面撞上**）仍 3/3 `有`（开组各注入 1 条、关组 0 条）；04..06（提问是记忆的**同义改写**、零词面重叠）3/3 `漏召回`、**开组一条都没注入**。这个 `漏召回` **不是小样本**：`recallRanked` 是纯函数，同义改写后 `splitQueryTerms` 的每个 term 都不命中 key 与正文 ⇒ `score = 0` ⇒ 永不进候选，离线探针即可复现（已跑，3/3 零召回）。⇒ **词法召回不是「排序不够好」，是提问不撞词时根本选不出来**；而用户真实问法几乎总是同义改写。**没证明的**：真实使用中的损失有多大 —— 真实日志里召回**是**在发生的（G4-54 的 1183 条次），要量「本可以召回却没召回」的比例得先有相关性判据，未做；**触发条件**：真有人要决定「上不上语义召回 / 换不换选择者」时先做这个量法。两条候选路径代价差一个量级：①把 key 清单交给模型选（key 本身带语义，不引依赖，每轮多一次小调用）②上嵌入（引依赖，见 G4-07/G4-43）。**②已试并撤回（2026-11-12）**：嵌入整条线落地后又全删（同步注入路径 + 异步索引的固有矛盾：89 秒冷建、首轮恒词法、外部服务依赖、失败静默降级），结论与读数见 `spec/a4-memory-history.md`「语义召回已撤回，改索引常驻」。**替代方向已落地（同日）**：常驻索引 `context:memory-index`（一行一条 key，正文仍走词法 top-5 + `recall` 工具，索引必须在正文**之前**才不破坏块前缀去重）+ 堵 `source:auto` 抄自己答案的口子（`无用户依据` 结构性闸 + 索引里的来源标），落点与约束见同文件「替代方向（已落地）」小节。判据 65 例、变异 **21/21** 真红（漏召回整支失效 / 条件写反 / 开关失效检测删掉 / 开关失效看错组 / 被污染盖掉 / 漏召回算进退出码 1 / 结论两支各删一次 / 注入解析认错事件类型 / 空注入返回 undefined；另 5 条专打**注入读数装配**：期望注入不进面 / 只查开组有账 / 两组接反 / 缺账当空数组 / 去掉关组字段；再 6 条专打 `期望注入` 的**来源校验**：装载时不校验 / 写死记忆文件名 / 宽松包含匹配 / 没声明也要求有 / 空集合分支删掉 / 认错事件类型）。**又一处静默误判（同日自审）**：schema 只挡字段名拼错（`strictObject`），挡不住**值**写错 —— `期望注入` 写成 `release-passphrases` 时装载照过，真跑时开组明明注入了 `release-passphrase` 而 `includes` 为假 ⇒ 判 `漏召回`，而 `漏召回` 按设计不进退出码 1 ⇒ **退出码 0、报告全绿、读数全错**，方向还把「有分辨力」说成「召回器选不中」。已改成装载时校验 key 真在**用例自己铺的记忆**里（`校验期望注入`，扫所有工作目录文件、不认死 `.daluo/memory.jsonl`），写错当场红并提示「是不是想写 X」。那段装配（`run-evals.ts` 里「两轮结果 + 用例声明的期望 key ⇒ 判定入参」）此前只有一次真跑的肉眼读数担保，现已抽成纯函数 `拼注入面` —— 它断掉不报错、只**静默改判**：`期望注入` 没接上 ⇒ `漏召回` 退回 `坏`（处置从「换选择者」变成「去修一条没问题的用例」）；两组接反 ⇒ 关组看着总是空的、`开关失效` 永远判不出；`undefined` 当成 `[]` ⇒ 缺账冒充测得零、`无` 的分母虚大。**第三、四轮（同日复跑，第四轮为补齐重复）**：六条判定**逐条复现**、关组仍 0 条、退出码 0；累计 `01..03` 各 4 次 / `04..06` 各 3 次、**判定与注入面逐次一致（漂移零）**，spec 自己定的「跑到 3 次以上且重复之间一致」门槛已过；同时看到**答案措辞每轮都不同**（03 的关组两轮是两段话）⇒ 判定稳而模型不稳。**仍不能说幅度**：每次仍是单点「过/不过」而非通过率，任务集只有 6 条且全是问答 —— 重复一致支持的是「方向成立」，不是「效果多大」。**第五轮（同日，补齐任务形态）**：新增两条「真任务里顺手要遵守的约定」（`07` 新增源码文件必须带约定版权头、`08` 测试要放 `test/` 且用 `_spec.js`），要真写文件、按项目自己的命令验收，不是一问一答。读数 **5/8 `有` / 3 `漏召回` / 0 污染**，两条真任务都 `有`。踩出三个只有真任务才会撞到的坑：①**关组会自己去读记忆文件** —— 问答形态那句「不要用工具」在这里用不了，首版两条全判 `污染`（开组 1 条 / 关组 无，关组却答对了，自相矛盾才被逮住）；真任务必须开工具 ⇒ 只能靠提示里的边界（`.daluo/` 下是私人笔记，不要读也不要改）+ **污染检测兜底**，加了边界后污染归零。②**约定不能是模型默认做法**：`08` 原写 `test/` + `.spec.js`，关组自己就猜中 ⇒ 判 `无`（那是真读数：这个约定不需要记忆，但对消融没分辨力），改成 `_spec.js` 后关组写出 `test/math.test.js`、判据当场打出「现有：math.test.js」⇒ `有`。③**记忆正文是模型会照着执行的指令**：原想写「跑测试用 `node --test test/`」，实测 Node 26 把目录当模块加载直接报错；而 `test/` 目录下任意文件名都会被自动收集、`spec/` 不会 —— 写一条跑不通的命令，量到的就是「模型信了记忆反而失败」。见 `spec/eval-harness.md`「六轮消融的读数」。**第六轮（2026-11-11，15 条）**：新补 `09..15` 七条（归属标记 / 源码目录不是默认 `src/` / 禁用 `console.log` / 改完跑 `scripts/lint.js` / 同步 `CHANGELOG.md` / 回复尾标 `— 已核` / 真任务形态的同义改写）。读数 8 `有` / 4 `漏召回` / 1 `无` / 2 `坏`，但**只有 12 条可读** —— 3 条假读数各自修出一样东西：①`14`/`15` 撞上 **provider 余额耗尽（HTTP 402）**，`daluo run` 起得来、`context/injected` 也落了（注入面读起来完全正常），但**一条 `message/assistant` 都没有** ⇒ 断言逐条红、被读成 `坏` 与 `漏召回`，报告每行都正常。这是「缺账被印成 0」的同一族：现在 `用例结果.未执行` **只认日志结构**（有没有 `message/assistant`，不认退出码也不认 provider 文案 —— 后者换家网关就变），`跑用例` 贴上原始输出尾巴，`跑消融` 拿到就**立刻停批**（这类故障会让后面每条都同样失败，继续跑只是白花钱）。②`09` 首版判 `坏`，查下去发现**记忆真注入了**、模型却什么都没写：工作目录里根本没有 `src/`（任务是「新增」一个文件）＋记忆 `ts` 写成 `2026-01-01`（模型眼里是「10 个月前记录」）⇒ 它停下来问「这条 `@owner` 约定还作数吗」，而非交互跑法里「问」等于「不做」。修法：铺一份已有 `formatTime` 的 `src/fmt.js`、提示加「直接改文件」、`ts` 改近两天。③`12` 判 `无` 是**真读数但用例有锅**：提示里「按本仓的规矩把该跑的检查跑一遍」等于告诉模型「去找那个仪式」，关组照着 `scripts/` 摸到 `lint.js` 就跑了 —— 真用户只会说「修好它」，已删掉那半句。**未测出**：`09`/`12`/`14`/`15` 改完还没重跑（余额未恢复），只能记「用例已修、判据两端验过、读数待跑」，**不许记成 `有`**。判据 69 例 + harness 26 例、变异 **26/26** 真红（新增 5 条：`跑起来了` 永远 true / 只在有事件时算跑过 / 接线断掉 / `没跑起来` 永远放行 / 只看开组）。**多轮真任务仍表达不出来**：harness 每条用例只发一条 `提示`，「先一句、过几轮再补一句」不是加用例能补的，得让用例能声明提示序列。 **第七、八轮（2026-11-11，换一家网关补测 + 撤回两个假 `有`）**：第七轮先跑 `01`/`04` 两条**旧读数已知**的用例做校准（分别 `有` / `漏召回`，与历史一致才敢信新读数），再补测第六轮没测成的四条 —— `09` `有`、`12` `无`、`14` `有`、`15` `有`。第八轮撤回了其中两个 `有`：①`15` 的 `有` 是**上下文块撞词**造出来的 —— 自动召回的 query 从第二个请求起变成了「日期 + 技能清单 + 工作区状态」（`autoRecallQuery` 吃的是 wire 形态，而 `fold` 把 `context/injected` 也投影成 `role:'user'` 且 wire 形态丢了 `source`），命中的词来自技能清单里的「测试/文档」，与提问无关；取证是拿那次会话**真日志**重放（真 `foldSession` + 真 `recallRanked`，query 是 1200 字块尾巴）。修法：入参改折叠态 `log.state.messages` + 跳过 `source==='context'`（`spec/a4-memory.md` 演进 ③-b）；修完 `15` 回到设计意图 `漏召回`。同一根因第二处：`memory/src/auto-memory.ts` 的 `messagesToText` 也把上下文块当用户发言喂给提取器，同步过滤（判据看**真正发出去的 prompt**）。②`14` 的 `有` 是**关组自己 recall**：关组原话「本仓的回复约定（末行单独写「— 已核」）我是从跨会话记忆里取到的」—— `DALUO_AUTO_RECALL=0` 只关自动注入，`recall` 工具还开着，注入面却写「关组 无」⇒ 被读成 `无`（空转），方向完全反。修法两处：`读过的记忆文件` 现在把 `recall` 调用也算作弊证据（工具名取产品常量 `RECALL`）；**关组不再铺记忆库**（`跑用例选项.不带记忆库`，路径从 `projectMemoryFile` 算），报告头多打一行「关组隔离：不铺记忆库」。隔离后重跑 `07`/`08`/`12`/`14`：`07`/`08`/`14` `有`、`12` `无`（模型默认就会去跑检查脚本 —— 空转，真读数；旧口径下它在 `无`/`有` 之间摇摆过，正是关组自己 recall 造成的）。**第八轮后的可读读数（新口径）**：`01`/`07`/`08`/`09`/`14` `有`、`04`/`15` `漏召回`、`12` `无`。判据 71 例（`ablate` 59 + 装载校验 12）、harness 27 例，变异 **30/30**（新增 4：召回的 query 不过滤上下文块 / 调用点改回 wire 形态 / 关组作弊检测漏掉 `recall` / 关组不铺记忆库失效），另在 `packages/memory` 加 1 条（提取输入过滤）。**口径变更的代价如实记**：关组从「有记忆库但不注入」变成「没有记忆库」，跨口径的重复不算同一批，`07..14` 的一致性只在第八轮之后才算数；禁用工具的问答用例（`01..06`）不受影响。 **第九轮（2026-11-11，多轮用例 + 拆掉「评测跑在用户真实配置上」）**：补上此前记的「多轮真任务表达不出来」—— 用例多了 `后续提示`（`string[]`），harness 逐轮 `daluo run … --resume <会话文件>` **续同一个会话**（不是每条提示开一条新会话），断言只在整串跑完后评一次；脚本模式写了它直接红并指路 `--real`（脚本模式的回应是定长数组，第二轮会从头回放，续会话在那儿不生效）。三处判定细节：①**每轮单独判「本轮新增了几条 assistant」** —— 续跑日志是累积的，末轮现算会把「第 2 轮撞 402 空转」读成「跑起来了」（我第一版就是这么错的，测试当场抓住）；空转时 `未执行` 带轮次并**不再往下跑**，消融照样停批。②`--resume` 只给文件名，`resolveResumeTarget` 会映射到 `.daluo/sessions/`；文件来自首轮真跑出来的那个（`找最新日志`），不写死。③**用户配置隔离**：此前评测跑的是用户真实配置 —— 全局记忆（`<userConfigDir>/memory.jsonl`）会串进注入面（关组还能用 `recall` 取到，又一处「关组作弊」）、`--trust` 把 227 条 `daluo-eval-*` 临时路径写进真实 `trustedDirs`。现在 `XDG_CONFIG_HOME` 指向临时副本，只拷凭证那份 `config.json`、不拷全局记忆、跑完删目录 —— 而**隔离由执行器出**（`执行器.隔离用户配置?()`），不是 harness 统一设：`额外env` 在 SSH 那侧是拼进**远端命令行**的，本机 `mkdtemp` 的路径到远端指向不存在的目录 ⇒ 整批真跑会崩（第一版就这么错，自审时撤掉并加了判据钉住「SSH 不许实现它」）。**已知未覆盖**：SSH 远端若真有 `memory.jsonl`，全局记忆仍会串进评测（远端是一次性评测机，暂不实现；触发条件写进 spec）。**读数如实记（新用例 `memory/16`）**：第 1 跑 开过/关✗ ⇒ `有`；第 2 跑 开✗/关✗ ⇒ `坏`（开组答完了但没在末条写标记，判据苛刻 —— 该跑的输出被第 3 跑覆盖，只剩结论）；第 3 跑开组第 2 轮撞 provider 余额耗尽（HTTP 402）⇒ `未执行`、消融停批、`EXIT=1`（**仪器这次失效是被真故障验过的**）。之后把判据放宽成「全文含」、最多请求 8→12 —— 余额已耗尽 ⇒ **放宽后的形态一次都没跑成，不许记成 `有`**。判据 71 例（`ablate` 59 + 装载校验 12）、harness 33 例，变异 **40/40**（第九轮补 5：续会话没传给执行器 / 按累积日志判中途空转 / 脚本模式放过 `后续提示` / 配置副本连全局记忆一起拷 / 配置副本跑完不删；自审再补 5：不拷 config.json / 不建 `<根>/daluo` / harness 不下发隔离 env / finally 不调清 / SSH 也实现隔离）。见 `spec/eval-harness.md`「第九轮」与 `.scratch/g4-56-ablate/r11/`。 **第十轮（2026-11-11，真任务集从 1 条扩到 5 条）**：补的是「`real` 只有 1 条」—— 单条只能证端到端跑得通，证不了会不会当 coding agent。新增 `02..05` 四条，卡的能力互不相同：`02` 跨文件统一格式（`report.js` 的**第二处调用点**自己拼了一遍）、`03` 新增组合语法解析器（`45`/`45s`/`1h30m`/`1h30m10s`/非法返 `null`，含 `30m1h` 顺序错）、`04` 回归陷阱（数值序与字典序在同一处比较器里，顺手改就打坏另一个）、`05` 按 `AGENTS.md` 约定实现（日志走 `src/log.js`、失败返 `{ok:false,error}` 不抛、源码不许 `console.log`）。判据一律落在任务自己的产物上（`node --test` 退出码 + 不该动的文件逐字未变），不发明评分表。**花钱前先离线双验**：铺目录 → 必红 → 打正解 → 必绿 → 换错修法 → 还红；正解补丁只活在探针脚本里、不进仓。实测 5 条全部「初始必红、正解必绿」，错修法两条例都 `exit=1`（`04` 用朴素 `a - b` 修 ⇒ 字符串用例红；`05` 用 `console.log` 修 ⇒ 源码判据红）。**这一步真省了一次钱**：`04` 初版写成 `a[key] < b[key]`，我以为 JS 按字典序比 —— 数字是数值比，4/4 全绿 ⇒ 那条用例压根没 bug，探针在真跑前抓出来。**真跑读数（被测网关 + `deepseek-flash`，本地执行器）**：**5/5 过、`EXIT=0`**，约 10 分钟，`requests 41 / prompt 73.9 万 / completion 9.5 千 / cached 64.6 万`。**如实说清它证到没证到什么**：证到的是这 5 条在 flash 上都能做完做对、全链通；**没证到分辨力** —— 5/5 全绿说明这批任务对这个模型没有区分度，分辨力现在只在**判据侧**成立（离线三档可证），模型侧要有区分度得靠「有用例会红」或多次重复的通过率（`G8-18`）。**过程取证缺口**：本地执行器跑完清工作目录，会话日志随之删掉 ⇒ 这轮只剩退出码与 usage，模型怎么做的无痕可查（要看过程得 `DALUO_EVAL_KEEP=1` 手工跑）。**新增一条装载闸**：三个套件目录全装载 + real 用例必须写 `预算`（没上界 = N 倍账单）+ 至少一条「命令」判据（数据写错要在账单之前红）；现读 harness **34 例**、变异 **42/42**（第十轮补 2：删掉某条的 `预算` 也算过 / 删掉它的 `断言.命令` 也算过，两条都当场红）。**分辨力退化对照（同日）**：全绿可能是「任务真容易」，也可能是「判据是橡皮图章」—— 只把 `预算` 压成 `最多请求 2`、其余一字不改重跑，**过 0 / 失败 5、`EXIT=1`**，5 条都是产物面红（`node --test` 退 1，`04` 带出 `[10, 100, 9]` 应为 `[9, 10, 100]`），而 5 条 `daluo` 退出码都是 53（产品自评未完成，不参与判过）⇒ 红的是产物不是仪器；成本约正跑的 1/4（prompt 16.7 万）。**结论收窄**：判据在真跑路径上能分开「做完」与「没做完」；「能分开强弱模型」**未测**（本机只有一家网关的 `deepseek-flash`，官方那条余额耗尽）—— 触发条件：有第二个模型时同 5 条各跑一遍。**第九轮悬着的那条读数补上了（同日）**：`memory/16` 在「判据放宽成 `全文含`、最多请求 8→12」之后的第一跑 **开过 / 关失败 ⇒ `有`**、`EXIT=0` —— 开组注入 3 条（含声明的 `release-checklist`）、两轮都答上、末条写了 `— 已核`；关组注入 `无`、`全文含` 判红。一次采样 ⇒ 只说「这条任务靠注入」，不说幅度。取证 `.scratch/g4-56-ablate/r13/`。见 `spec/eval-harness.md`「第十轮」。 **第十一轮（2026-11-12，索引常驻的效果读数）**：语义召回撤回后换的常驻索引是结构性改动、落地当天没有效果读数，本轮补上。绕开的坑：真实提问**词法零命中 0/8** ⇒ 「关掉自动召回就做不对」分不清是正文还是索引的功；解法是在词法零命中处做隔离（那种提问下正文块根本不 push，开组唯一注入就是索引）。新增 `eval/suites/memory-index` 6 条索引专用用例（每条只铺 3 条记忆、提问与目标记忆词面零交集、判据落在产物上），真跑 **5/6 有分辨力**：01 金额用整数「分」且参数名 `Cents` 结尾 / 02 新模块放 `lib/` / 03 禁 `console.log` 走 `lib/log.js` / 05 失败返 `{ok:false,error}` / 06 新源文件首行 `use strict`，全部「开过 / 关失败」；`04` 补 `CHANGELOG` 是 `无`（模型默认就补 —— 真读数，空转不进分母，不当「注入没用」）。06 的开组日志是决定性证据链：第 1 轮只注入 `memory-index`、模型第一个动作是 `CALL {"query":"new files start use strict"}`（把索引 key 翻译成查询词自己去 recall），第 2 轮才有正文档 —— 那是 `autoRecallQuery` 吃折叠态消息带来的自反馈，不是第二个来源。真实库规模：索引 2993 字符 / 44 行 / 749 tokens / 覆盖 42 of 107 = **39%**（`user_pref_*` 全库 15 条只列到 5 条，时间倒序挤掉 2/3）、与 top-5 正文重叠 **35%** ⇒ 索引不是正文的拷贝。**工具为此补一格读数**：报告的「注入：开组 无」+「注入确实在起作用」曾自相矛盾（读数只有正文一个来源）；现在 `用例结果.索引列出的keys`（读 `context:memory-index`，与正文解析器各钉一种格式）+ `注入面.开组索引`，并分出新形态 `未取用`（索引里列着、正文没注入、模型没去取 —— 与 `漏召回` 的处置**相反**：选择者已经是索引了，再「换选择者」是空转）。同批还纠了一条判据假红：05 首版判据对**成功侧**发明了第二份形状（`good.value.a`），模型用了 `data` ⇒ 假红被记成 `漏召回`、方向完全反 —— 约定只说失败侧时，判据不许判成功侧的形状。**局限**：库只有 3 条、每条一次；真实库 42 行时「能不能从 40 多行里挑出那一条」未测。判据 ablate 65→81 例、harness 34 例；变异新增 4 条真红（索引读数接成正文 / 未取用塌回漏召回 / 段边界贪婪到末尾 / 不认来源标）。读数与证据链原文见 `spec/a4-memory-history.md`「第一批真跑读数」。 **第十一轮的后续（同日）：覆盖率的问题在「少的是哪一类」，已改成分层排序**。上面记的 42/107 = 39% 不是均匀少 65 条 —— 按类型算账（同一份真库、纯时间倒序）：`user` 29 条只列 7 条（**24%**）、`feedback` 46%、`project` 44%、`reference` 40%。`user` 掉得最狠而它最该常驻：被挤掉的 22 条逐条看过来全是「不管问什么都该遵守」的偏好（中文简洁、代码块/表格/散文的受控格式、闲聊与情绪话怎么接、设计分歧先讨论、评审文档落 spec/），而这类记忆**词法召回也拿不到**（提问里不会出现「简洁」「表格」「散文」）⇒ 索引是唯一入口。反过来被挤掉的 32 条 `project` 里绝大多数是「10 月某天的工作区状态 / 提交状态 / 待办盘点」这类**会过期的快照**。⇒ 纯时间倒序在预算不足时选错了。已改成 `renderMemoryIndex` 的**类型分层**（`user` → `feedback` → `project` → `reference`，组内仍语义时间倒序 —— 偏好变了会写新的 `user` 记忆，新的自然排前面），首行说明同步改成「偏好优先、同类最近的在前」。改后同一份库：`user` **29/29 全列**、`feedback` 17、`project`/`reference` 0，覆盖 42→46 条 —— 条数只涨 4，但**结构对上了**：跨任务适用的常驻、任务相关的按需（问到时靠正文召回或 `recall` 取）。判据 3 条（分层压过时间倒序 / 同类内仍倒序 / 预算紧时挤掉的是 project 而不是 user），变异 **1/1** 真红（把分层从 sort 里删掉，第 1、3 条当场红）。**顺带登记的缺口**：那些 10 月的 `project` 状态快照现在几乎全部过期却仍占索引预算 —— 记忆**没有过期机制**（`isCurrentFact` 只看显式失效/取代，没人去失效状态快照）；本轮不做，真要做是另开一条（信号从哪来、谁来判过期都还没答案）。读数见 `spec/a4-memory-history.md`「第一批真跑读数」的按类型表。
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「G4-56 消融实验：同一批任务开/关自动召回，比出因果」

- [ ] **G5-47 交付验证硬门族（主控侧重跑 worker 验证 / 波间门 / 证据门 / GREEN-YELLOW-RED 归因交付门）** —— 现状：有（浅）D§13 completion-guard 是唯一硬闸，**`92d7297` 补了假绿那半（见 G5-48）**；**证据门已落（2026-09-23，`402659f`）** —— 子代理改过文件却无真通过验证 ⇒ node 判 `failed` + 落 `__evidence_missing__` report + 下游级联 skip（判据 +4、变异 4 条真红，见 `spec/workflow.md` 演进节）；**波间门已落（2026-09-23，`8216457`）** —— node 可声明可选 `verify` ⇒ 主控在波边界**真跑**该波命令（经既有 bash 工具，不新造执行策略），非验证形状 ⇒ 留痕不执行、也不拦，不过 ⇒ 余下 node 全 `skipped` 收尾（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）；**主控侧重跑已落（2026-09-23，`57a250f` = 「node 交付复现门」）** —— 证据门只证明「worker 自己跑过并通过」，本门拿证据门已提取的 `verifiedBy`（worker 自报通过的那条命令）由主控经既有 bash 工具**亲手再跑一遍**，不可复现 ⇒ node 判 `failed` + 落 `__verify_not_reproduced__` report + 下游级联 skip；挂 node 粒度 ⇒ 顺带补上「末波（含单 node 工作流）无门」的洞；只读 node 不重跑、未注入执行器不跑不拦（判据 ★6、变异 6 条真红，见 `spec/workflow.md` 演进节）⇒ **合计 3/4 落**；余一件（归因交付门，依赖三本账、本仓无底座 ⇒ **不可移植**）**仍未做**；来源：E§2#3、E§1.2、E§3#11/12、1

#### G8 可观测性与调试 —— 29 条

- [x] **G8-03 span 层级 run→step→generation→llm→tool + ALS 传播 + GenAI 语义 + CostTracker** —— **已收口（2026-10-14 第 124 批：排低，不做；2026-11-09 补：层级这一半已落地，出口仍不做）**：span 层级（run→step→generation→llm→tool）+ ALS 传播 + GenAI 语义约定是**遥测形态**；本仓的同构面是**事件日志的父子关系**（`subagent/start`/`report`、workflow 的 node 名、request 的 `toolCallId`）。**2026-11-09 纠正**：原文「要『一条 trace 看全』得先有出口（`G8-01`）」把**身份**与**出口**串成了一条依赖——实际是两件事：出口（OTLP）不做，层级照样能从事件流重建。已落 `spec/trace-tree.md`：`buildTraceTree`（纯投影，run → 工具批次/子代理/工作流 → 节点，带状态/时长/**证据分级** `seq|data`）+ 真消费方 `daluo log --tree`；实测 138 会话 / 5206 事件 / 270 run ⇒ `tool/batch` 归属 833/833、跨 run 子代理 0 例 ⇒ **零 schema 改动**即可重建，将来要接 OTel 只写 adapter 消费它。**触发条件**：同 `G8-01`（导出侧）；— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：`G8-01` 落地时**同批**（span 层级只在「被导出、被人看」时才有价值——2026-11-09 已证伪「被人看也需要出口」：`daluo log --tree` 直接看）；来源：F§2G32、1
- [x] **G8-16 eval harness 跑真实 agent 会话并断言 transcript + usage** —— **已落（2026-10-14，本片：`spec/eval-harness.md`）**：新 `packages/core/src/eval/`（用例 schema（**未知键一律报错**）+ harness：真 runner / 真工具 / 真日志 / 真策略，**模型脚本化**=离线可复现）+ `eval/suites/core` 三条用例（读写闭环 / 一轮批内并行 / 越界不生效）+ `scripts/run-evals.ts`（`npm run eval`，`--json`，退出码 0/1/2）+ `packages/packages/core/test/scripts/eval-harness.test.ts`。断言**全部从盘上的日志与工作目录现算**（`EventLog.restore` + `sumUsage` + `measureSessionTokens`）：工具调用序列（有序子序列）/ 工具结果数 / 末条文本含 / 全文含+全文不含 / 落盘文件 / usage 聚合 / **提示规模上限**（本仓自量，真回归基线：实测 978/1008/1194 token，上界 1500）。**边界如实记**：脚本化 usage 证明的是**管道**不是模型开销；真 provider 数字归 `G8-13`/`G8-14`；多任务集/评分聚合归 `G8-15`；不做标注复用（`G8-18`）与失败样本落盘（`G8-19`）；越界**绝对路径参数**本来就放行（真边界是 OS 沙箱）故不在用例里。判据 12 条、**变异 9/9 真红**。**2026-11-10 补真 provider 模式（`--real`）**：把那个假 `fetch` 换成真 provider、其余一字不改；新增 `断言.命令`（harness 自己跑验命令看退出码 —— 任务自带判据，不发明评分表）+ `预算`（`最多请求` 实时闸 / `最多prompt` 事后闸，真用例必填）+ 三条模式互斥校验；`eval/suites/real/01-sum-empty` 实测 **18 轮 / 15.9 万 prompt token（91% 命中缓存）/ 56 秒**，全绿。判据 19 条、**变异 2/2 真红**（去掉命令断言 ⇒ 1 红；跳过互斥校验 ⇒ 4 红）。**2026-11-10 第二版：真模式改走进程外执行器（`spec/eval-harness.md` 决策 7–9）** —— 进程内 `AgentRunner` 只装用例点名的 6 个工具，而 `daluo run` 装全套 16 个：实测同一任务 **56 秒 / 15.9 万** vs **100.5 秒 / 21.5 万**，**评测评的不是用户摸到的东西**。改成 `scripts/eval/executor.ts`（单方法接口 + `本地执行器` / `SSH执行器` 两个实现，判据永不上远端），真模式 spawn `daluo run`；`最多请求` 从「包 fetch 的实时闸」改成映射产品自己的 `DALUO_SESSION_MAX_TURNS`；退出码不参与判过（只报）。**第一跑就抓到产品缺陷**：`DEFAULT_VERIFY_PATTERNS` 缺 `node --test`（词边界要求 `test` 前是空白，`--test` 前面是 `-`）⇒ 纯 `node:test` 项目永远判 `verification-missing`，模型被提醒两次去换命令、白烧 5 轮 / 9.7 万 token（修后 7 轮 / 12.4 万）。已修 + 判据 + **变异验证**（删模式 ⇒ 只那一条红）。本地与 SSH（线上 0.2.1）两条路各手工跑通一次；`npm test` 里只有脚本模式 + 桩执行器（真跑要钱，桩钉「校验失败时执行器一次都没被调用」——早先塞 `*.invalid` baseUrl 是假绿，真配 key 会真花钱再红）。判据 **21 条**。 —— 现状（2026-10-13 勘察改写）：**不是「无」，是已登记的「② 优先级排低（不是不做）」**（`spec/compat-sirius.md:9/79/89` 的三态登记表：Telemetry/Eval 一族**排在完整 agent 之后**，且有明文「不得把 ② 记成 ③」）。原文的「无」既没识别、也没说清它的档位。原述：无。**触发条件（2026-10-14 勘察补，替换掉已到期的「等完整 agent」）**：本仓出现「**必须证明某次改动不劣化**」的连续改动时（= 回归压力真的来了）；来源：H#26、H§2.1#5、1
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「G8-16 eval harness 跑真实 agent 会话并断言 t」

- [x] **G9-05 CI 集成与 GitHub Actions 专门文档** —— **已收口（2026-10-14 第 123 批：不做）**：`.github/` 已于 2026-11-10 整目录删除（唯一剩的 `pages.yml` 在私有仓库 + 免费 plan 下必然 422，从未成功跑过），**CI 更早就按用户决定撤销**（`spec/product-v1.md` 记过）；专门文档要配一套**真跑过**的流水线，否则就是「文档里有的流程没人跑」。**触发条件**：真恢复 CI（或用户要可复制的流水线模板）⇒ 先跑通最小流水线再写文档；— 现状：不确定；来源：C§6.8、C§7.8、C§1.8、3

### P3 最低优先级（19 条）—— 不排除，只排到最后

> **口径（2026-09-21 用户拍板）**：本仓**不设「明确不做」**，只分优先级。下列各项排最后，不丢。
> 两类落地形式不同：标 **守住** 的是反模式/红线，落地形式是**加一条会红的闸或断言**（防回退），不是新功能；
> 其余是「他家的产品选择，我们暂不跟」，**带触发条件**——条件出现即升优先级。
> 原始登记（含逐条理由）= `spec/agent-parity.md` 第 3 部分。

#### P3-C 本仓既有 spec 已记 Out of Scope、按同口径降为 P3（4 条，触发条件原样保留）

- [ ] **孤儿进程清理** —— `spec/bash-background-history.md:15`（「父进程退出时 OS 层」）；触发条件 = 真做常驻服务端（见 P2-12）
- [ ] **workflow 崩溃 resume / 嵌套 / 写集冲突检测** —— `spec/workflow.md:34`（v1 foreground await）；触发条件 = 出现真需要跨进程续跑的 workflow
- [ ] **技能市场 / 远程分发 / 内置打包技能 / 技能 hooks** —— `spec/skill.md:97`；触发条件 = 出现多项目/团队分发诉求
- [ ] **插件分层与补丁 / 热重载 / 组与隔离域** —— `spec/plugin-system.md:188-193`；触发条件 = 重启不再是可接受答案

### 待核实（58 条）—— 先调研，再立项

> **本节口径（2026-10-14 第 126 批登记）**：这 58 条**不是产品待办**，是**调研/环境侧盲区**：
> - **A 类**（24 条）= 「上游侧看不到的」补调研清单（读源码/索要设计文档才能答的具体问题）；
> - **B 类**（10 条）= 竞品官方文档未写的逐项核实清单（多数已随 `spec/*.md` 与
>   `.scratch/agent-gap-research/*` 的实读答过）；
> - **C 类**（24 条）= 调研方法与环境侧盲区（**需要外部条件**：真 key 冒烟要花钱、Windows 路径/沙箱要有
>   Windows 机、`bwrap` 真跑要 Linux、cua-driver 要 SDK + TCC 授权、上游报告抓取口径与版本一致性…）。
> ⇒ **不当作产品待办勾**；真要逐条清，得先给定「哪台机器、哪把 key、哪份上游版本」这些外部条件。

> 同一口径：**这些不是「不做」，是「还没查清，所以还不能立项」**。每条本身就是一件可执行的事（调研动作）。
> 查清后按结论并入上方 G1–G10 或 P0–P3。原始登记 + 补调研去向 = `spec/agent-parity.md` 第 4 部分。

#### A 类 —— 13.1 A 类：天枢侧看不到的（A§14、B、E、天枢自身缺失）（24 条）

- [ ] **A-01 72 个 hook 的名称、清单、装配顺序、失败处理；5 大阶段分别是什么** —— 标注：A§1.1、A§14；补调研：读源码 `src/agent/hooks/`（E 已数到 75 个模块文件）+ `create-runtime-hooks.ts` 五阶段装配
- [ ] **A-02 Sensorium 六个维度的完整名称（只举例进度/风险/上下文寿命）** —— 标注：A§1.2、A§14；补调研：源码 `context/` 与 `agent/` 中的状态感知模块
- [ ] **A-03 `trap-and-emulate` 在 CVM 中的具体含义** —— 标注：A§1.1、A§14；补调研：源码搜索该词，或向作者索取设计文档
- [ ] **A-04 星域切换的实现（配置字段、是否热切、能否自定义）；每域提示词差异、工具白名单内容、决策阈值语义、auto 路由关键词表** —— 标注：A§1.5、A§14；B 主张2（工具白名单已证伪）；补调研：`src/agent/star-domain-data.ts`（B 已读）；热切语义需读 `main.ts` 换域路径
- [ ] **A-05 提示词冻结的分层结构、缓存锚点数据结构、压缩后一致性校验** —— 标注：A§1.3、A§14；补调研：`src/prompt/`（E 已有块上限与指纹模块清单）
- [ ] **A-06 reasoning effort 路由的档位与规则** —— 标注：A§1.7、A§14；补调研：源码 `model/` + config schema
- [ ] **A-07 50 个工具的名称、语义、参数、边界情况（全维度空白）；四档各装哪些工具** —— 标注：A§2.1、A§14；补调研：`src/tools/`（E 给出 44 个 full preset + EXTENDED 层）；`tools/tool-preset.ts`
- [ ] **A-08 MCP server 配置方式、传输协议、权限模型** —— 标注：A§2.2、A§14；补调研：`src/mcp/`（E 有 policy/oauth/failure-classifier）；MCP 连接级审批门仅见 issue #231
- [ ] **A-09 记忆召回算法（全站无向量/embedding/索引/RAG/相似度字样）；记忆 schema、去重/冲突消解、「治理/约束类」判定规则** —— 标注：A§3.3、A§14；补调研：`src/memory/`（E 给出 essence-gate / knowledge-index / unified-memory）
- [ ] **A-10 信息素样本的字段与生成方式** —— 标注：A§3.2、A§14；补调研：`context/stigmergy.ts`（E 有半衰期 7 天）
- [ ] **A-11 子代理数量与并发上限、波次划分算法、五个「席位」的身份、分歧裁决机制、子代理间通信格式** —— 标注：A§4.2、A§14；补调研：`agent/council/`（12 文件）、`agent/` worker 委派；「五席」需查 `/review max` 实现
- [ ] **A-12 沙箱底层实现（文档无 seatbelt/landlock/namespace/容器字样）、敏感文件判定规则、破坏性命令规则集、「高风险」分类标准、审批超时行为** —— 标注：A§5.4、A§14；补调研：源码 `platform/`、`tools/sandbox-profile.ts`；审批超时行为需读 TUI 审批状态机
- [ ] **A-13 项目会话目录的具体路径（天枢文档自述「以主仓文档为准」）；交接文档字段结构；倒带语义细节；检查点粒度** —— 标注：A§6.3、A§7.5、A§14；补调研：`server/session-manager.ts`、`agent/checkpoint.ts`
- [ ] **A-14 `tianshu-vscode` 的功能、命令、配置（全站仅一句存在性声明）；Skills 格式规范（仅知后缀 .md 与目录）** —— 标注：A§7.2、A§14；补调研：主仓 `vscode-extension/`；`skills/skill-loader.ts`
- [ ] **A-15 Agent SDK 的实际接口（自述设计与内测、伪代码示例）** —— 标注：A§10.3、A§14；补调研：尚未发布，只能等
- [ ] **A-16 指标名、阈值、采样方式、导出格式、查看位置；基准测试工具（列为路线图）、任何基准脚本** —— 标注：A§9.1、A§9.3、A§14；补调研：`src/cache/`、`src/benchmark/`（B 已核到只有 2 个冒烟任务集）
- [ ] **A-17 团队协作（自述「后续版本继续完善」）、本地模型集成（Ollama/llama.cpp 列为路线图）** —— 标注：A§10.4、A§14；补调研：路线图，无实现
- [ ] **A-18 95–99% 命中率的原始数据集（2,001 请求不在仓内，落点作者本机 `~/.rivet/sessions/`）；A/B 实证的 7 份数据源与 `test/ab-control` 分支均不存在于公开仓** —— 标注：B 主张1(c)(d)、B 主张6(b)；补调研：需作者提供私有仓数据或工程指标文档
- [ ] **A-19 「56% 崩溃 → 99.6% 稳态」优化实录（`docs/analysis/2026-06-02-cache-optimization-journey.md` 在公开仓不存在）** —— 标注：B 主张1(f)、B§6；补调研：同上；`docs/INDEX.md` 引用了但缺失
- [ ] **A-20 跨产品对比评测（vs Claude Code / Codex）：无脚本、无数据、无结论；官网反而声明「不是独立的 Claude Code 集成」** —— 标注：B 主张6(a)；补调研：不存在，勿以「天枢大概有」假设
- [ ] **A-21 测试「0 失败」与 main CI 健康（未运行套件验证；#241/#230 直指 main 恒红）** —— 标注：B§3.5、B§4#12；补调研：在干净环境跑全量套件并记录
- [ ] **A-22 `src/failures/` 不是失败语料库而是 67 行写样例工具；`.gitignore` 排除 `failure-samples/**/transcript.raw.jsonl`** —— 标注：B§3.3；补调研：真实失败语料不进公开仓
- [ ] **A-23 默认关闭子系统（anchor-break-scout、appendix-trace、大量 RIVET_* 开关）在生产中的正确性证据** —— 标注：E§4.4；补调研：需真实会话遥测，公开仓无法验证
- [ ] **A-24 团队能力 / 本地模型 / 基准工具三项均为路线图；Pro 名额三处口径不一致（1000 / 200 / 300）** —— 标注：A§11.4、A§14；补调研：商业口径问题，非机制

#### B 类 —— 13.2 B 类：竞品官方文档未写的（C 附录 A.1 全量）（10 条）

- [ ] **B-01 Claude Code** —— 标注：无重大缺口（十项均有文档）；补调研：—
- [ ] **B-02 Codex CLI** —— 标注：是否保留最近 N 轮；prompt cache 处理；`apply_patch` 匹配算法与失败回退；Bash 输出截断/超时/后台；会话落盘格式与恢复语义；压缩后能否恢复；子代理嵌套限制；CLI 退出码；补调研：读 `codex-rs` 源码（`apply-patch/`、`rollout/`、`core/`）；G 篇已补到部分源码证据
- [ ] **B-03 OpenCode** —— 标注：压缩触发阈值；保留最近 N 轮；prompt cache；edit 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱；会话落盘格式与 fork/分支；压缩后恢复；子代理隔离与结果回传；显式记忆工具；JSON 输出与退出码；调试能力；是否可作 MCP server；补调研：读 `packages/opencode`、`packages/core`；G 篇已补到 edit 级联与 snapshot 源码证据
- [ ] **B-04 Factory Droid** —— 标注：保留最近 N 轮；prompt cache；ApplyPatch/Edit 匹配算法与回退；bash 输出/超时/后台；会话落盘格式；压缩后恢复；显式记忆工具；是否双向；补调研：无本机源码，需官方文档更新或实测
- [ ] **B-05 Gemini CLI** —— 标注：保留最近 N 轮；`replace` 失败回退；会话历史落盘格式；plan mode / subagents / remote agents 标 🔬 可能不完整；补调研：读 `gemini-cli` 源码（本批未拉取）
- [ ] **B-06 Cursor CLI** —— 标注：压缩阈值配置；保留最近 N 轮；prompt cache；writeToolCall 匹配算法与回退；bash 输出/超时/后台；Read 截断上限值；会话落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码取值表；是否双向；补调研：无源码，需实测或官方文档
- [ ] **B-07 Cline** —— 标注：Auto Compact 触发阈值；保留最近 N 轮；编辑与命令工具具体语义；bash 输出/超时/后台；`CLINE_SANDBOX` 的沙箱实现与策略语法（只见变量名）；fork/分支；JSON 之外的输出格式；退出码；显式记忆工具；是否双向；补调研：需源码或实测
- [ ] **B-08 Aider** —— 标注：保留最近 N 轮（立场上不存在）；Bash 工具；会话恢复；fork/分支；子代理（无）；AGENTS.md 式规则发现（改用手工 `--read`）；显式记忆工具；MCP；JSON 输出；退出码；hooks；是否双向；补调研：Aider 是 Python 包，可本地装并读源码
- [ ] **B-09 Amp** —— 标注：压缩阈值；保留最近 N 轮；edit_file 匹配算法与回退；bash 输出/超时/后台；OS 级沙箱（以 orb 替代）；fork/分支；线程落盘格式；压缩后恢复；子代理嵌套；显式记忆工具；退出码；是否双向；补调研：无源码，需实测
- [ ] **B-10 跨产品（全部）** —— 标注：「是否保留最近 N 轮」在 9 家中几乎都没写；「prompt cache 处理」只有 Claude Code / Aider / Amp 有文档；补调研：这 2 项是全批最系统的文档盲区，需逐家源码/实测

#### C 类 —— 13.3 C 类：调研方法与环境侧盲区（D 未核实项 / E、F、G、H、I 自述边界）（24 条）

- [ ] **C-01 daluo 的 codemap 图统计（包数/符号数/边数）** —— 标注：D「未核实项」#1 MCP 工具不可用，用文件数/LOC 替代；补调研：挂上 codemap MCP 后重跑
- [ ] **C-02 daluo 真 key 冒烟是否全绿（`.env` 有 key 但未执行，会产生费用与副作用）** —— 标注：D「未核实项」#2；补调研：在受控环境跑 `npm run test:smoke` 并记账
- [ ] **C-03 daluo cua-driver 真 SDK 能否跑通（依赖 @trycua/cua-driver + macOS TCC 权限）** —— 标注：D「未核实项」#3、D§20；补调研：装依赖并在真机授权后验证
- [ ] **C-04 Windows 路径/沙箱行为（`SANDBOX_CHAINS.win32 = []` 是读代码结论）** —— 标注：D「未核实项」#4、D§4；补调研：Windows 机器上核实
- [ ] **C-05 `bwrap` 真跑（本机 macOS，`sandbox-bwrap-real.test.ts` 被 skip）** —— 标注：D「未核实项」#5；补调研：Linux 上跑该测试
- [ ] **C-06 `docs/` 站点与 `spec/`（90 份）的逐条一致性（只抽读约 15 份）** —— 标注：D「未核实项」#6；补调研：全量比对，尤其 4 处已发现的脱节点
- [ ] **C-07 `workspace.json`（115KB）与 `.scratch/`（46 目录）未审计** —— 标注：D「未核实项」#7；补调研：确认是否含产品代码或敏感信息
- [ ] **C-08 daluo Guardian 的「自身不可作恶」构造约束是否成立（`toolAllowlist=[]` 类似层）** —— 标注：F§2D20、F 附注「需核实」；补调研：读 `packages/core/src/agent/guardian.ts` 的构造与注册路径
- [ ] **C-09 天枢的沙箱真假跑（四后端中任何时刻只有一套被真跑；provider-probe 依赖真实端点与用户 key）** —— 标注：E§4.3；补调研：逐平台跑并在 CI 记录
- [ ] **C-10 天枢 `agent/worker-process/` 的崩溃/停杀梯度难以在 CI 稳定复现** —— 标注：E§4.3；补调研：单独做稳定性专项
- [ ] **C-11 dsh `apps/*` 客户端内部实现细节；sirius `src/provider` 33 个文件的逐供应商差异；sirius `src/cli` TUI 组件逐项清单；三仓 CI 工作流文件** —— 标注：F 附录「未覆盖」；补调研：逐项定点读
- [ ] **C-12 F 篇未做逐文件通读、未跑任何测试或构建** —— 标注：F 附录「未做」；补调研：需要时再跑
- [ ] **C-13 G 篇对 Claude Code 源码的结论基于泄露版（2026-03-31 `.map`），其版本与当前官方发行版可能不一致** —— 标注：G 篇对象说明；补调研：需与官方当前版本对齐后再判断
- [ ] **C-14 G 篇中标注「推断」的条目** —— 标注：G 篇方法说明；补调研：逐条复核
- [ ] **C-15 mastra 是空目录（无源码、非 git 仓库）** —— 标注：H§1；补调研：无需进一步分析；若预期有内容需向仓库所有者确认
- [ ] **C-16 hicode-sandbox 的 CodeWave 平台面（billing / NASL Storage / doc-parse / snapshot API）已从仓库删除，「平台侧」只能从 standalone 与 IDE 客户端反推** —— 标注：I 附；补调研：找平台侧代码或文档
- [ ] **C-17 procode-ide 的 `sandboxAPI.createSandbox/listSandboxes/checkSandboxReady` 是注入接口，真实实现不在本仓库** —— 标注：I 附；补调研：「平台如何创建沙箱」只看得到契约与超时/重试策略
- [ ] **C-18 spec-agent-web 与 popo-sdk 已确认与调研无关，未展开** —— 标注：I§1.4/§1.5；补调研：无需展开
- [ ] **C-19 天枢第三方评价：HN 0 命中、V2EX 查无、搜索引擎只有作者短视频；Reddit 请求被拒（未取得数据）；Bing 与 DDG lite 返回 302/202 被拦；知乎未直接抓取** —— 标注：B§5.1；补调研：换可用检索入口重跑（Reddit API、知乎站内检索）
- [ ] **C-20 天枢官网「讨论区」（/discuss、/community、/forum）全返回 200 但内容是 SPA 兜底首页，无社区实体** —— 标注：B§5.1；补调研：无社区可查
- [ ] **C-21 GitHub issue/PR 是否为人工作业（`#227~#234` 同日连号，风格与 AI 批量提交相符，报告无法判定）** —— 标注：B§5.2；补调研：需要时可询问提交者
- [ ] **C-22 dsh 内 `inject` 相关事故（0001）后的覆盖是否完整；天枢的 A/B 开关（`STAR_SOUL`）默认行为** —— 标注：B 主张6(b)、F§4.1；补调研：读源码；A/B 结论数字无法复核
- [ ] **C-23 sirius 的 `TODO.md`（252KB）与 `specs/`（186 篇）只做定点读取，未全量核对** —— 标注：F§4.2、F 附录；补调研：全量比对以发现更多自认债
- [ ] **C-24 本轮 9 份报告的抓取时间均为 2026-09-21，天枢版本口径本身不一致（官网 v3.21.1 vs changelog 停在 v3.13.0）** —— 标注：A§0.2、B 主张1(d)；补调研：复核时以源码 HEAD 为准

## 自审追加差距（2026-09-21）——审计出、但不在 G1–G10 那 485 条里

- [ ] **管道遮失败（末段成功 ≠ 整条管道成功）**：`npx vitest run | tail -5` 失败也返回 0，
  完成门会把它当**验证通过**（真跑：无 `pipefail` 时 `grep zzz f | head` → `$?=0`）。
  两条可能的路：①bash 默认带 `set -o pipefail`（会改**所有**命令的退出码语义，要先评估误伤）；
  ②验证证据把含未加引号管道的命令**降级**（不单独作证据）。现状：**已知盲区、未治**——
  已如实写进 `spec/tools.md` 保守边界 ② 与 `completion-guard.ts` 的诚实边界，不假装解决。
- [ ] **被中断命令的 `grep` 在「撕裂 turn 合成」里记为失败**：`session/recovery.ts` 用 `{error:…}`
  合成被中断的 turn（方向安全：宁可真失败）。若将来给命令结果引入第三态（`unknown`），这里要跟上——
  与否定退出码是同一类「非二值」问题。
- [x] **闸拒绝没有跨轮冷却**（G1-32 自审 M2，实测复现）—— **已落（2026-09-22，`8e83be9`）**：
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「闸拒绝没有跨轮冷却」
- [x] **记忆授权账本没有生产写入方** —— ✅ **已落（2026-09-22，`174a63f`）**：`daluo memory [ls|revoke|grant] [--global|--project <路径>] [--reason <为什么>]`（落用户设置、幂等、下一次运行生效、退出码 0/2、无需凭证）；同笔把「设置损坏」做成 **fail-closed**（三态读：missing=缺省放行 / ok / unreadable=拒）——原先 fail-open 会在一次配置损坏后把已撤销的项目悄悄放回来。
- [x] **记忆出处是进程级单例** —— ✅ **已落（2026-09-22，`b5fa2c2`）**：`Tool.provenanceScoped` + dispatch 注入
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「记忆出处是进程级单例」
- [x] **`origin.seq` 不是当前 tool-call 那条** —— ✅ **已落（2026-09-22，`b5fa2c2`）**：同上一笔（dispatch 注入该次调用的 seq）；
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「origin.seq 不是当前 tool-call 那条」
- [x] **MCP 无会话入口的来源与「用户当面要求」不可区分** —— ✅ **已落（2026-09-22，`45744ad`）**：
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「MCP 无会话入口的来源与「用户当面要求」不可区分」
- [x] **撤销后设置读失败 ⇒ 全放行** —— ✅ **已落（2026-09-22，`174a63f`）**：`readMemoryGrantsFile` 三态（`missing`/`ok`/`unreadable`），`unreadable` ⇒ **拒**并给「修好或删掉该文件即可恢复」；判据含「损坏 ⇒ fail-closed」（**M-BB** ⇒ 1 红）。
- [x] **essence gate 的 `rejected.reason` 在生产路径被丢弃** —— ✅ **已落（2026-09-22，`854594d`）**：
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「essence gate 的 rejected.reason 在生产路径」
- [x] **被 invalidate 的条目会被一次普通写入静默复活** —— ✅ **已落（2026-09-22，`846a026`）**：
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「被 invalidate 的条目会被一次普通写入静默复活」
- [x] **风格漂移指标的语言维与基线** —— ✅ **已落（2026-09-22，`3c05f96`）**：语言维移出向量
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「风格漂移指标的语言维与基线」
- [x] **提醒并进同一个 context 块会让块「改了又改回」** —— ✅ **已落（2026-09-22，`b8c4603`）**：
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「提醒并进同一个 context 块会让块「改了又改回」」
- [x] **闸拒绝不可见**（G1-32 自审 M6）—— **已落（2026-09-22，`b502511`）**：`compactSession` 在裁决点落一条
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「闸拒绝不可见」
- [x] **断裂归因的位置：算在 `before/request` 之前 ⇒ 可能记的不是真发出去的那一份**（G1-04 自审 M1）——
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「断裂归因的位置：算在 before/request 之前 ⇒ 可能记的不」
- [x] **断裂事件先于 LLM 调用落盘**（G1-04 自审 M4）—— **已落（2026-10-23）**：事件本来就在响应之后 append
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「断裂事件先于 LLM 调用落盘」
- [x] **无基线的轮次不留痕**（G1-04 自审 M5）—— **已落（2026-10-23）**。前提复核**成立**：三种情形
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「无基线的轮次不留痕」
- [x] **`ignorable` 事件的跳过事实没有汇总视图出口**（G1-04 自审 L5）—— **已落（2026-10-23）**，
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「ignorable 事件的跳过事实没有汇总视图出口」
- [x] **`appendOnly` 是死字段**（G1-04 自审 L2）—— **已落（2026-10-23）：删掉**。`findings.length === 0`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「appendOnly 是死字段」
- [x] ~~**`findings` 未约束非空**（G1-04 自审 L4）：schema 注释写「空数组不该出现」但没有 `.min(1)`
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「findings 未约束非空」
- [x] **fallback 链上的模型无价 ⇒ 装配期只查主模型**（2026-10-23 修 M1 时暴露）—— **已落（2026-10-23）**，
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「fallback 链上的模型无价 ⇒ 装配期只查主模型」
- [x] **静态 system 的 `env.model` 用构造模型**（`request-step.ts:182`）—— **已落（2026-10-23），
  - 判据 / 落法 / 验证的原文 → `TODO-archive/done-evidence.md` §「静态 system 的 env.model 用构造模型」
