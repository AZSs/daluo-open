# BRIEF · 若存（RuoCun）× 大罗（daluo）对比研究

> 本目录是 2026-11-19 一次对比研究的产物。若存 v1.0.0（2026-11-18 发布）是主素材。

## 0. 任务

把两个 agent 工程逐维度对照，回答一个问题：**若存 v1.0.0 的工程选择里，哪些是大罗缺的 / 做得更糙的，哪些是大罗已经更好、不该回退的，哪些是"参考但不适用"。**

不写"复刻清单"。大罗的红线是「吸收教训，不复刻上游」（见大罗 `CLAUDE.md`）。

## 1. 两仓位置

| 仓 | 路径 | 性质 |
|---|---|---|
| 若存 RuoCun | `/Users/zhangzhi/Documents/myproject/RuoCun` | Python 编码 agent **工程参考实现** + 22 章中文源码课程；v1.0.0；**只读，严禁修改 / git 操作** |
| 大罗 daluo | `/Users/zhangzhi/Documents/myproject/daluo` | TS monorepo，自研 agent 产品；15 个包 / 254 份 spec；事件溯源 + 决策点 + steps 调度器 |

## 2. 若存速览（省得重复推导）

- 45.7k 行 Python（291 文件），34 个测试文件；`mypy strict` + `ruff`；发布为 Windows x64 / CPython 3.11 wheel。
- 宣称：Terminal-Bench 2.1 自测 **71/89**；v1.0.0 **336 项离线回归**；五题输入缓存命中 **99.34%**（对 dsh 99.07%）。
- 结构（`src/ruocun/`）：`agent/`（loop/runtime/compact/memory/reflect/scheduler/tasks/worktree）、`session/`（SQLite 会话库 + 归档）、`client/`（模型 transport）、`tools/`（60+ 工具文件）、`permissions/` + `approval/` + `hooks/`、`tui/`、`memory/`、`lsp/`、`mcp/`、`skills/`、`i18n/`、`obs/`、`platform/windows/`。
- 其压缩策略自述参考 dsh `compaction-basic`（`NOTICE.md`）；这和大罗的 dsh 血统有交集，对比时要点明「若存把 dsh 的压缩工程化到什么程度 / 大罗自研到什么程度」。
- 文档可信度：`docs/*.md` 的每段都带 `源码路径#L行号` 锚点 + 论文/官方文档外链；课程 HTML 用同样的锚点方式展开源码。

## 3. 硬规则（违反 = 该报告作废，会被 lead 打回）

1. **断言先取源**：每条"某系统有 / 没有某行为"的结论，句末紧跟 `相对路径:行号`（若存相对于 RuoCun 根，大罗相对于 daluo 根）。给不出就写「未核实」；**不要把通用情况当当前事实**。
2. **只读静态分析**：禁止 `pip install` / `pytest` / `npm` / 构建 / 跑测试；禁止 `git add` / `commit`；禁止修改 RuoCun 任何文件；**禁止修改 daluo 里除你自己那一份 `.md` 以外的任何文件**（包括代码、spec、TODO）。
3. **参考不是依赖**：不得写"大罗应引入若存的 X 代码/包"。若存是 Python、单进程 CLI；大罗是 TS 产品内核。能学的只有**设计取舍、判据、工程动作**，落地=重写。
4. **诚实**：若存更好就写若存更好；大罗更好就写"不回退 / 保持"。不要为凑差距编造，也不要为了照顾大罗把差距写轻。两边都没做的，写"双方都缺"。
5. **中文 + 表格优先**；每份报告 120–250 行（上限 250，宁可精不要长）。
6. 大罗的 `spec/*-history.md` 是演进记录，**读主文件**，别读 history。

## 4. 产出格式（每人一份；除这份 BRIEF 外不要读别人的报告再"参考"，各自独立取证）

```
# NN · <维度名>

## 0. 一句话结论
（谁强、强在哪、差距性质：缺能力 / 缺判据 / 实现糙 / 只是形态不同）

## 1. 若存怎么做（证据）
分小节，每条结论带 `path:line`。只写读过的，不写猜的。

## 2. 大罗怎么做（证据）
同上。先读 spec 再看源码，确认 spec 与实现一致（不一致就点出来）。

## 3. 对照表
| 关注点 | 若存 | 大罗 | 判定（若存优/大罗优/打平/形态不同） |

## 4. 大罗该学的（按优先级 P0/P1/P2 排，每条给「学什么 + 落点 + 可验证判据」）
落点写大罗真实文件/模块（例：`packages/core/src/session/compaction.ts`、`spec/compaction.md`）；判据要能变成一条测试或一次验收。

## 5. 大罗不该学的 / 口径不同（附理由）
例：教学向的单进程简化、SQLite 当会话库（若存可以，大罗红线禁止）、Windows-only 安装形态…

## 6. 未核实清单
写清你没能验证的断言，别留成事实。

（最后一行给 lead）一句话可借鉴项 3–6 条，每条 ≤40 字。
```

## 5. 六个维度 · 文件 / 入口

> 每行「必读」控制在 ~8 个文件以内，其余按需；**不要通读整仓**，读关键路径 + 抽样即可。行号用 `grep -n` / `read` 拿。

### 01 · 架构与主循环 → `.scratch/ruocun-research/01-architecture.md`
- 若存：`src/ruocun/agent/loop.py`、`run_agent.py`、`runtime.py`、`session_scheduler.py`、`agent_lifecycle.py`、`input_broker.py`、`fork_agent.py`、`resume_agent.py`；`src/ruocun/session/{session,conversation,durable_store,checkpoint,recovery}.py`；`src/ruocun/client/{client,resilient}.py`；`src/ruocun/tools/execute.py`。课程：`docs/learning/01-一次任务怎样跑完.html`、`03/04/09/10/11/12/13/21/22`；`docs/learning/source/loop.py`。测试：`tests/test_mvp_loop.py`、`test_advanced_conversation.py`。
- 大罗：`packages/core/src/agent/runner.ts`、`request-step.ts`、`tool-dispatch.ts`、`packages/core/src/session/{event-log,fold,scheduler/scheduler}.ts`、`scheduler/steps/`、`spec/{agent-runner,scheduler,session-event,event-log,fold,decision-points}.md`、`README.md`。
- 要回答：主循环形状（while / step 表）；会话真相（事件日志 vs SQLite 会话库）；中断/续跑/排队输入；子代理；工具执行编排；错误恢复；扩展点（决策点 vs hooks/插件）。

### 02 · 上下文压缩 / 前缀缓存 / 召回 → `02-context-cache.md`
- 若存：`src/ruocun/agent/{context_runtime,compact,compaction_policy}.py`、`src/ruocun/session/{context_window,conversation,archive,durable_store,cache_audit}.py`、`src/ruocun/tools/archive_read.py`、`docs/context-management.md`、`docs/benchmark/README.md`（五题缓存命中一节）、`tests/test_advanced_context_*.py`、`test_deepseek_*compaction*.py`、`test_summary_prefix_*`、`test_compaction_request_budget.py`。
- 大罗：`packages/core/src/session/{compaction,compaction-policy,compress,context-budget,token-estimator,token-meter,cache-observability}.ts`、`packages/core/src/llm/cache-breakpoint.ts`、`packages/core/src/agent/{cache-break,auto-recall-*}.ts`、`spec/{compaction,context-recall-benchmark,cache-observability,session-compression,token-meter}.md`。
- 要回答：请求布局怎么排（易变内容在头还是在尾）；请求预算算哪些量；工具结果裁剪；切点与工具组完整性；摘要请求前缀连续性；失败是否保留原视图；原文回查（SQLite 归档 vs 大罗事件日志/折叠视图）；缓存命中率有没有可复现度量（谁在测、怎么测）。

### 03 · 记忆与经验沉淀 → `03-memory.md`
- 若存：`src/ruocun/memory/{store,inject,retrieval,validate,distill,consolidate,gc,audit,secrets,types}.py`、`src/ruocun/agent/{agent_memory,experience_memory,controlled_learning,reflect_*,reflection_runtime,unified_reflect}.py`、`docs/memory-design.md`、`tests/test_n4_memory_*.py`、`test_controlled_learning_runtime.py`。
- 大罗：`packages/memory/src/*`、`packages/core/src/session/{memory-facts,lessons}.ts`、`packages/core/src/agent/{memory-context-parts,memory-knob}.ts`、`spec/{a4-memory,a4-memory-review}.md`。
- 要回答：启动快照 vs 任务期召回；受控学习（默认关/开）；经验条目结构（适用条件/做法/证据）；写前校验（引用文件版本）；密钥/投毒防护；审计与 GC；同名/重复/失效判据；跨任务复用的真实机制。

### 04 · 工具 / 权限 / 沙箱 → `04-tools-permissions.md`
- 若存：`src/ruocun/tools/{registry,execute,schema,types,bash,sandbox,tool_search,spill,agent,task_*}.py`（抽样 5–8 个工具看实现质量）、`src/ruocun/permissions/{engine,gate,rules,classifier,bash_preprocess,bash_safety,dangerous_patterns,audit}.py`、`src/ruocun/approval/`、`src/ruocun/hooks/`、`docs/windows-sandbox.md`、`tests/` 里权限相关。
- 大罗：`packages/core/src/agent/tools/`（抽样）、`{tool-registry,tool-schema,tool-dispatch,tool-result-budget}.ts`、`{permission-rules,permission-ask-flow,permission-options,policy,denial,escalation,bash-rules,command-semantics,env-scrub}.ts`、`packages/core/src/authorization/*`、`hooks/decision-points.ts`、`spec/{authorization,c1-permission-ask,permission-provenance,sandbox,tool-registry,tools}.md`。
- 要回答：工具面宽度与描述质量；权限判定链路（规则/分类器/危险模式/审批/审计）；沙箱边界（若存 Windows 专用沙箱 vs 大罗 OS 档）；不可逆操作与逃逸门；hook/决策点插拔；工具结果预算。

### 05 · 工程与测试 → `05-engineering-tests.md`
- 若存：`pyproject.toml`（mypy strict / ruff / pytest markers）、`hatch_build.py`、`requirements-*-win311.lock`、`tools/run.py`、`tests/`（34 文件 + `tests/support` + `tests/fixtures`，数一下用例数并说明怎么数）、`docs/development.md`、`docs/install-and-recovery.md`、`docs/benchmark/{README.md,results.csv,results.json}`、`CHANGELOG.md`、`NOTICE.md`。
- 大罗：`package.json`（scripts 全貌）、`scripts/`（40+ 闸，挑 `check-*.ts` 5–8 个看）、`vitest.config.ts`、`.husky/`、`spec/{engineering-skeleton,eval-harness,postmortem,gate-red-proof,test-blind-spots}.md`、`postmortem/`、`TODO.md`。
- 要回答：测试分层与数量口径（离线/live/安装/终端）；静态闸强度（规则必红过、盲区）；评测可复现（89 题 CSV 口径 vs 大罗 eval-harness）；依赖与可复现构建；发布与安装体验；证据纪律（若存文档的锚点 vs 大罗的 postmortem/断言先取源）；哪边工程闭环更硬、差在哪。

### 06 · 课程与文档 → `06-course-docs.md`
- 若存：`docs/learning/`（22 章 HTML；用 grep 抽 2–3 章的标题结构与锚点写法，例：`16-前缀缓存怎样配合请求.html`、`14-上下文放不下怎么办.html`、`01-一次任务怎样跑完.html`）、`docs/learning/source/`（课程配套源码快照：`loop.py`、`edit_file.py`、`model-input/`、`model-protocol/`、`task-loop/`）、`docs/{context-management,memory-design,development,install-and-recovery,windows-sandbox}.md`、`README.md`、`docs/index.html`、`docs/benchmark/README.md`。
- 大罗：`docs/{index.html,chapters/}`（5 章 HTML：01-event-log-fold / 02-scheduler-steps / 03-tools-decision-points / 04-governance / 05-collaboration-ext）、`scripts/check-docs-site.ts`、`spec/`（254 份，含 `*-history.md` 演进格式；挑 2 份看格式）、`spec/claude-reviews-claude.md`、`README.md`、`postmortem/`、`TODO.md`。
- 要回答：读者路径（若存 22 章沿一次任务展开 vs 大罗 5 章按架构主题）；每章结构（问题→源码→取舍→图→练习/面试题）；锚点与 `file:line` 证据方式；课程源码快照是否会腐坏（怎么保证与主线一致）；文档站构建与校验；README 首屏怎么建立可信度（指标 + 口径 + 可查链接）；大罗该补什么、不该抄什么。

## 6. 给 lead 的合并约定

- 报告写完后，lead 会**抽查关键断言**（尤其带数字的），所以宁可少写、每句有据。
- 每份报告最后一行格式固定：`> 一句话可借鉴项：A；B；C；D`（3–6 条，每条 ≤40 字）。
- 若某维度确实发现"大罗领先/双方等价"，也要写清证据——总览需要双向结论。
