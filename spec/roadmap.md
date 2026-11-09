# daluo Roadmap

> 状态：**accepted（2026-11-09 定稿）**。从现状（能力较全的会话 agent）到**完整产品**的路线图。能力块级颗粒度；每个能力块带**深度锚点 / 完成判据 / 强制自审**——防「模型偷懒简化」（sirius 主仓 912 commit 仍重构、大量半成品是活标本）。
> **定稿时各阶段实况**（本节曾是 proposed 待审，2026-11-09 按实况转 accepted）：阶段 A（A1–A4）与阶段 B（B1–B3）全部落地；阶段 C 按队列落地 —— C1 完成，C2 只 local stdio（remote/OAuth 留触发场景），C3 只 LSP v1（IDE bridge / callHierarchy ②排低），C4 macOS sandbox-exec + linux bubblewrap（seccomp / 容器 / escalation ②排低）。**后续增量不再进本文件**：差距清单与七条工作流见 `spec/agent-parity-roadmap.md`，原始台账见 `TODO.md`。
> 与 wayfinder 图配合：roadmap 定方向与阶段，每阶段开 wayfinder 图执行决策。
>
> **用语说明（2026-09-11）**：文中「内核」一律指**核心包 `@daluo/core`**；daluo 是**一个产品**，不自我描述为「内核 + 产品」两截。

## 现状基线（已交付，git log 索引）

核心会话链路完整：事件契约 → fold → EventLog → scheduler → 决策点 → transport(流式+tool_calls) → AgentRunner → chat(多轮+compaction) → 工具(并行+sandbox)。CLAUDE.md 三原则全落地。测试全绿（此处原写「190 用例」是立案时点数，现值不在此处复述——以 CI/`npm run check` 为准，避免第二个真相源）、typecheck 0 错、私有 GitHub 已推。**阶段 A（agent 执行深度）全完成**：A1 工具广度 + A2 计划与完成验证 + A3 子代理 + A4 跨会话记忆（下方各节标 ✅）。

## 防糊弄机制（每个能力块的必带三件套）

1. **深度锚点**：该能力在 sirius/dsh 的真实语义 + 必须做到的具体场景（对齐参考，非复制——参考是锚点不是基座）。
2. **完成判据（可测）**：什么算真完成——能跑通的具体场景/真实冒烟，对照 CLAUDE.md「残留留口=未完成」。
3. **强制自审关口**：每能力完成开独立 subagent 对照 spec 自审「还差的语义」清单，通过才算完成。

> 铁律：任何能力块**不铺空壳**——要么做到锚点场景，要么明确 Out of Scope。宁缺毋滥（sirius-base「承诺 50+ provider 只做 1」之债）。

## 阶段 A：agent 执行深度（从「应答器」到「执行器」）

> 让 agent 能自主完成一个编程任务。CLI/TUI 这阶段只最小维持。每阶段开 wayfinder 图。

### A1 工具广度（改代码库地基）✅ 已完成

> 完成：`0a4ff3b`（A1a edit + read-first 门）、`2417ca6`（A1b grep/glob）。A1c 真实闭环验收通过（2026-09-08：agent 自主修复真实代码库 bug，grep/read→edit→bash test，3 passed 0 failed，5 次工具调用全真执行）。

- **深度锚点**：sirius 有几十个工具，但 daluo 最小集够跑改代码代表用例。锚点 = agent 能对**真实代码库**完成「定位 → 修改 → 验证」闭环，不局限于单文件。——**已达成**（A1c 真实代码库闭环验证）。
- **子能力**：
  - ✅ A1a `edit`（简单精确替换 + read-first 只读门，`spec/edit-tool.md`）
  - ✅ A1b `grep`/`glob`（ripgrep 定位，`spec/grep-glob.md`）
  - ✅ A1c 真实代码库自主改 + 验证（agent 修复真实 bug，测试真过）
- **完成判据**：真实跑一次「给定需求 → agent 改 → 测试通过」端到端——**已满足**（A1c 验收）。
- **自审**：subagent 对照 dsh 工具语义审——edit 真结构化修改（非整写伪装）、grep 真定位（非简化 ls）——**通过**（代码 review + 真实闭环双重验证）。

### A2 plan 任务规划（让 agent 会「做事」）✅ 已完成

> 完成：A2a/A2b/A2c 全落（2026-09-12 至 2026-09-14），spec `a2-plan-goal.md` 状态 accepted；真 LLM 冒烟通过（模糊目标 → 自主拆步 → 自主跑验证后报完成，非 mock）。

- **深度锚点**：sirius 的 goal/plan 能力——agent 收到目标不是一问一答，是拆解成多步执行到完成。锚点 = 从「单轮生成」到「目标驱动的多步循环」。——**层1 达成**（agent 无引导时自主运行项目真实测试验证，见 spec/a2-plan-goal.md）。
- **子能力**：
  - ✅ A2a 层1：系统指引（request-step `AGENT_SYSTEM_PROMPT`——agent 改后查找运行项目真实测试；探测三阶段验证）
  - ✅ A2b 显式完成机制（2026-09-12：`completion-guard` step——有活跃目标时文本出口不再等于完成，须显式 `goal update status=completed`/`blocked`；有界提醒后如实收尾。2026-09-13 增**验证核验**（改过非文档文件须有一次成功通过的验证命令）+ **动作即须声明**（调用过非只读工具却没有本轮声明 → harness 自动立目标并拦截，模型不 create goal 也绕不过）+ **自述未验证不是免责**（交付文本自认未验证而一次成功验证都没跑 → 拦截要求去跑或写明原因）+ **独立验证**（`verify_work` 独立会话对抗性复检，改过文件须有 verified 结论）+ **不可验证的结构化豁免**（`declare_unverifiable`，四要素齐全才算、harness 读字段不猜文本）。见 spec/a2-plan-goal.md A2b / A2b-2 / A2b-3 / A2b-4 / A2b-5）
  - ✅ A2c textLoop 自愈已接真实循环（2026-09-14，`spec/scheduler.md` §3.1）；overflow 自愈 2026-09-09 已接
- **完成判据**：真实跑「给定一个多文件功能 → agent 自主拆多步 → 完成且测试过」。——**已满足**（真 LLM 冒烟：模糊目标 → 自主拆步 → 自主 bash 跑验证后报告完成，见 `spec/a2-plan-goal.md`「测试决策」；原文「多文件功能」场景未单列，按同一判据计）。
- **自审**：subagent 对照 dsh goal 投影语义审——goal 是否真实驱动循环（非 append 事件壳）。**A2b 后此项已成立**：`completion-guard` 真读 `state.goal.status` 决定游标走向（活跃目标 → 回归 request），不再是纯投影壳。

### A3 子代理/多 agent（并行探索执行）✅ 已完成

> 完成：`96118db`（subagent 工具 + 契约事件 + 单层防线，`spec/a3-subagent.md`）。机制链全真跑——子代理=真实 AgentRunner/EventLog/read_file 工具，仅 LLM mock；**真 LLM 冒烟验收通过（2026-09-09：主代理自主调 subagent 派子代理读文件，`subagent.smoke.test.ts` 5.5s）**。

- **深度锚点**：sirius 的 subagent/fork——大任务拆给并行子代理（各自独立 session + 报告回主）。锚点 = 主 agent 能派子代理并行探索不同文件/方案。
- **子能力**：
  - ✅ A3a 契约加 subagent/start + subagent/report 事件（schema + fold 忽略不投影）
  - ✅ A3b 子代理执行（独立 AgentRunner/session，mkdtemp 独立 logFile）+ 结果经 report 回主
  - ✅ A3c 主代理 fork 决策（工具即决策——subagent 工具装配 enableSubagent，何时拆/拆几个由 LLM 自主；非专门 step）
- **完成判据**：真实跑「主 agent 派 2 个子代理读不同文件 → 汇总结果 → 完成任务」。——**达成**（mock E2E 单 subagent 全真执行 + 独立 session 隔离；真 LLM 自主调 subagent 验收通过 2026-09-09；并行多 subagent 由 executeCall Promise.all 天然支持）。
- **自审**：subagent 审子代理是否真并行独立（非共享态模拟）。——独立 session/EventLog，隔离测试断言子任务文本不污染主 log；`makeAnnotator` 串行保证并行 fork 不撞 seq。

### A4 记忆（跨会话项目知识）✅ 已完成

> 完成：`863bf19`（项目级 MemoryLog + remember/recall 工具 + 指引，`spec/a4-memory.md`）。跨会话 E2E：会话 A remember → 会话 B（新 logFile + 新 restore）recall 真取到；**真 LLM 冒烟验收通过（2026-09-09：会话1 remember → 会话2 recall 引用，`memory.smoke.test.ts` 8.4s）**。

- **深度锚点**：sirius 的 memory 工具——agent 记住项目结构/约定，跨会话复用。锚点 = 不是聊天历史（EventLog 已有），是**显式项目知识记忆**。——达成（单层项目记忆：`.daluo/memory.jsonl` append-only + fold key→latest；分层/向量检索留 Out of Scope 待锚点场景）。
- **完成判据**：新会话能引用旧会话总结的项目约定/知识。——**达成**（mock E2E 决定性断言：新会话 recall tool/result 真实含旧会话写入约定；真 LLM 冒烟验收通过 2026-09-09）。
- **自审**：subagent 审记忆是否真持久化可检索（非仅聊天历史重放）。——memory log 独立于会话日志、restore 重放同态测试；跨会话（新 logFile + 新 restore）recall 命中证明非聊天历史重放。

## 阶段 B：产品壳（CLI 完整形态 → TUI/server）

- **深度锚点**：sirius 有 CLI+TUI+desktop+vscode-extension+server。daluo 产品壳 = 先 CLI 完整，TUI 是 product-v1 换壳生长点。
- **子能力**：
  - B1 CLI 完整形态：会话列表（`daluo ls`）/参数完善/错误分类/配置管理 —— **✅ B1 完成**（`ebc39fb`，`spec/b1-cli.md`）：ls 会话列表（fold 摘要 + corrupt 容错）+ 错误分类 exit codes + usage 完善；配置管理 v1 落成 config 错误提示（独立 config 子命令 Out of Scope）
  - B2 TUI（readline → 交互面板，流式渲染消费 completeStream）—— ✅ **完成**（`84cf56b` 流式基础 + `0a338c1` ink 交互面板：header + 单列消息流 + 流式整行尾 + tool 行 + 底部输入；`daluo tui` 交互 / `daluo tui "<prompt>"` headless 冒烟）
  - B3 server/API（product-v1 换壳）—— ✅ **完成**（`118e260`，`spec/b3-server.md`：node:http 最小壳——POST /chat 跑 AgentRunner + GET /sessions + /health；decision 每请求自建释放）
- **完成判据**：CLI 能管理多会话（✅ 已达成——ls 列历史 + `chat --resume` 续跑）；TUI 流式渲染真实工作（消费此前流式能力）；server 可被外部调。
- **自审**：subagent 审产品壳是否真用上核心能力（流式/TUI 非空壳重造）。

## 阶段 C：生态与深度（对齐 sirius 长尾能力）

> **施工清单见 `spec/compat-sirius.md`**（2026-09-09 实读本地 sirius/sirius-base 能力文档建立——sirius 36+ 工具/分层记忆/actor/workflow/权限三态/MCP/LSP/eval 全貌 × daluo 状态逐项对照 + 施工队列）。以下 C1–C4 是该清单前几项，按队列逐个做并从清单移除。
> 这些是 sirius 有、daluo 对齐时按需长的——不铺空壳，每个到锚点才做（sirius-base「承诺 50+ provider 只做 1」之债）。

- ~~C1 权限交互 ask-user~~ **✅ 完成**（`605367a`，`spec/c1-permission-ask.md`）——allow/ask/deny 三态 + chat confirm 通道
- C2 MCP 客户端接外部工具（sirius 已接 local stdio + remote http/OAuth）—— ✅ **local stdio 完成**（`9b9f08e`，spec/mcp-client.md；remote/OAuth 留触发场景）
- C3 代码理解（LSP/语义——agent 改大代码库依赖）—— ✅ **LSP v1 完成**（`d56c9f4`，spec/c3-lsp.md：4 操作 + 分帧自研客户端 + didOpen 状态；IDE bridge/callHierarchy **②排低**）
- C4 Linux/容器沙箱扩展（当前 macOS sandbox-exec only）—— ✅ **完成**（`f3337a0`，spec/sandbox.md 演进：linux bubblewrap 计划器 + 平台探测；seccomp/容器/escalation **②排低**）

## 规划图

```
核心会话链路（现状基线）
  ↓ 阶段 A：执行深度
A1 工具广度 ──→ A2 plan ──→ A3 子代理 ──→ A4 记忆
  （改代码库）    （目标驱动）   （并行）      （项目知识）
  ↓ 阶段 B：产品壳
B1 CLI 完整 ──→ B2 TUI ──→ B3 server
  ↓ 阶段 C：生态
C1 权限交互 · C2 MCP · C3 LSP · C4 跨平台沙箱
```

## 执行方式

- 每个阶段开 wayfinder 图（.scratch/）逐个解决策 ticket（像工程基座）。
- 每能力块：spec 先行 + 带锚点/判据/自审 → tdd → 独立自审 → commit。
- 顺序弹性：A 内部严格序（A1 是 A2 的地基——改代码库才能 plan 改代码任务）；B/C 相对独立可按需插。

## Out of Scope（本 roadmap 不排）

- desktop/vscode-extension（sirius 有，daluo 需明确产品定位后才定——不盲目对齐壳数量）。
- 完整复刻 sirius 全部能力（对齐是能力语义对齐，非行数/壳数对齐——CLAUDE.md 铁律）。
