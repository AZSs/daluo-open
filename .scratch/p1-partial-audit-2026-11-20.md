# P1「部分实现」24 条 + P1-73 只读核实报告（2026-11-20）

> 起因：`TODO.md` 有 242 个未勾方框，用户问「是不是很多未实现」。上一轮已把账目拆开
> （见对话），本轮按用户选择核实 `spec/agent-parity-roadmap.md:368-396` 的 24 条「部分实现」
> 是否「真缺」，并专项核 `P1-29 压缩模型可配` 与 `P1-73 桌面端机制面`。

## 方法与边界

- **只读**：全部结论取自**当前磁盘代码**（`packages/*/src`、`scripts/`、`schema/`），不引用 spec 自称；
  未改任何文件、未跑测试/构建。
- **取证**：25 个只读子代理逐条核实（每条要求 ≥2 条可复现证据 + 换 2-3 种措辞搜索），
  Lead 另抽核 6 处：P1-29、P1-42、P1-56、P1-72、P1-73、`tool-deadline.ts` 是否存在。
- **环境事实**：工作树 `core.bare=true`（`git status` 报错），故本报告不依赖 git 状态；
  `.agents/worktrees/`、`.wave/worktrees/` 是其他检出副本，未计入。
- **判决口径**：
  - `缺件真不在` = spec 的「缺」列在当前代码里仍成立（多数附有「判不做 + 重估条件」）；
  - `缺件部分已在` = 「缺」列已过期或只剩一部分（含「条目自述的重估触发条件已满足」）；
  - `缺件已在` = 整个缺件已实现（本条无此判）。

## 结论（一句话）

**24 条里 22 条「缺件确实不在」，2 条的「缺」列已过期（P1-42、P1-72）；P1-73「整块不存在」夸大**
（8 个点名能力里内嵌终端与 GoalBar 已落、多会话部分在）。**没有发现「该做而 spec 漏记」的新欠账**；
绝大多数缺件的「判不做」裁决与代码一致，**不需要按这张表重做一遍**。

## 总表（24 条，按 spec 表顺序）

| 条目 | spec 的「缺」 | 判决 | 关键证据（file:line） |
|---|---|---|---|
| P1-18 工具协作式 deadline | TOOL_TIMEOUT 环境作用域化 | 缺件真不在 | 已做：`agent/tool-deadline.ts:31`（非 spec 写的 tool-dispatch.ts；接线 `tool-dispatch.ts:373`）；`TOOL_TIMEOUT` 全仓 0 hit；`Tool.timeoutMs` 只有静态定义，无 env/设置覆写 |
| P1-24 多协议适配层 | 第二协议（Anthropic/Bedrock） | 缺件真不在 | 已做：`llm/client.ts:719` 硬编码 `/chat/completions` + `:733` Bearer；`anthropic`/`bedrock`/`x-api-key`/`/v1/messages` 均 0 hit（`cache_control` 只是 OpenAI 兼容体上的装饰） |
| P1-26 本地模型发现 + keyring | keyring 凭据 | 缺件真不在 | 已做：`llm/probe.ts:119`、`llm/client.ts:370` listModels；`keytar`/`keyring`/`secret-service` 0 hit；凭据落明文 `config.json`，`atomic-file.ts:73` 0600 |
| P1-27 模型路由 + 能力卡 | 自动路由 + 任务类型反推 | 缺件真不在 | 已做：`llm/env.ts:135-140,166-170` 能力位声明链 + `user-config.ts:26-46` 模型级声明；`auto-route|taskType|classifyTask|chooseModelFor` 0 hit |
| **P1-29 压缩可配面** | **压缩模型可配** | **缺件真不在**（且已另判不做，见专项） | 已做：`settings-schema.ts:68-96` 五键 + `:156-162` 项目级白名单 + `cli/compact-settings.ts:48-54` 三入口同源；摘要调用 `request-step.ts:379` 写死 `model: llm.model`，`compaction.model` 0 hit |
| P1-30 压缩尾部保留与边界 | boundary-archive | 缺件真不在 | 已做：`compaction.ts:341-357` 取小 + `:509` shadowedToolCallIds；`boundary-archive` 0 hit，压缩路径无写盘 |
| P1-34 分项 prompt 预算与定向截断 | 分项配额表 + 定向截断 | 缺件真不在 | 已做：`context-block.ts:9` 4000 字符/块、`tool-result-budget.ts:21-25`、`token-meter.ts:140-187` 分项 overhead；配额表/定向截断 0 hit（唯一超限动作是全局压缩） |
| P1-39 记忆提取复用主前缀 | 完美 fork 复用主前缀 | 缺件真不在 | 已做：`packages/memory/src/boundary.ts:98-105`、`runner.ts:1168`；`auto-memory.ts:287` 把会话拍平成单条 prompt（注释 `:267` 自述「必然 0 命中主前缀缓存」） |
| **P1-42 检索结果结构化回指** | **citation 块（判不做）** | **缺件部分已在 / 触发条件已满足** | 模型侧：`session/search.ts:226-229` `renderHits` 纯文本、`citation` 0 hit；**宿主侧已结构化**：`server/src/search-route.ts:60,74` 返回 `{file,seq,ts,role,snippet,score,...}` JSON，`web/src/components/Sidebar.tsx:352-374` 消费并 `?session=&seq=` 跳转 ⇒ 该行自述重估触发条件（「程序化消费方」）已满足 |
| P1-43 逃逸防御 NFKC | 路径侧 NFKC 归一 | 缺件真不在 | 已做：`bash-escape.ts:84-91` canonicalize 真身 + `:37-40` relative 判内（真 fs 用例 `bash-escape.test.ts:213-233`）；路径模块 NFKC 0 hit（`net/sanitize.ts:50` 只用于 web_fetch 内容） |
| P1-46 检索 IDF/时间衰减 | IDF + 时间衰减 | 缺件真不在 | 已做：`search.ts:191` 同分 ts 降序 + `:151` user 加权；`idf`/`bm25`/`decay`/`halfLife` 在 session 检索 0 hit（memory 的半衰期属 P1-g，非此面） |
| P1-49 workflow 重试/journal/resume | per-node 重试 / journal / 精确 resume | 缺件真不在 | 已做：`tools/workflow.ts:240/349` 事件 + `workflow/orchestrator.ts:114-134` 级联 skipped/中断标注；`resumeFrom`/`retry`/`journal` 在 workflow 0 hit；`workflowId` 每次随机（`workflow.ts:239`）⇒ 重跑无法复用 |
| P1-50 编排预算闸 | council 级聚合预算 | 缺件真不在 | 已做：`agent/budget.ts:49,167,221` 四维优雅停 + `team/src/service.ts:34` memberBudget + `council-limits.ts:29-42` 席位上限；council 聚合预算 0 hit |
| P1-53 阶段间契约 | 「全文最外层 JSON」档 | 缺件真不在 | 已做：`llm/structured.ts:51` 只有「仅整段/含围栏」两档 + `:94-129` 4 行角色登记 + `scripts/check-structured-contracts.ts`；第三档 0 hit（有意 fail-open 边界） |
| P1-54 工具调用级 guard | seat 一维工具白名单 | 缺件真不在 | 已做：`tool-dispatch.ts:359-363` 入参校验 + `policy.ts:386-389` deny 优先 + `tools/subagent.ts:88-100` 角色收窄；`team/src/council-tools.ts:38-44` 席位只有 authority/charter/pillar/model，seat 白名单 0 hit（spec 的 `subagent.ts:48-88`/`runner.ts:669` 行号已漂到 `:88-100`/`:644,739`） |
| P1-55 确定性 host 校验 | LLM 兜底再校验 | 缺件真不在 | 已做：`agent/workflow/evidence-gate.ts:60`、`recheck-gate.ts:51`、`wave-gate.ts:36`、`false-green.ts:110`（均在 `agent/workflow/`，非 spec 暗示的 `agent/` 根）；整条门路径 `llm` 0 hit；`verify_work` 是另一条模型可调路径，不构成门兜底 |
| P1-56 单轮 Arbiter | 独立便宜单轮裁定点 | 缺件真不在 | 已做：`packages/team/src/council-plan.ts:135,308` aggregateCouncil/resolveConflictsWithRebuttals（**spec 写的 `council/plan.ts` 已搬**）；`arbiter|adjudicat|单轮裁` 0 hit；**spec 注有误**：「`council_compile_plan` 缺省就是 1」——真缺省 1 的是 `convene_council`（`council-tools.ts:571`），`council_compile_plan` 无 maxRounds 参数 |
| P1-60 并发执行器 | 启动错峰 + 显式 drain | 缺件真不在 | 已做：`tool-dispatch.ts:128-149` 有界保序 + `tool-dispatch.ts:147` 仅 `Promise.all`（无 drain）+ 阳性对照 `tool-dispatch-limits.test.ts:240-254`；`drain|stagger|错峰` 在工具执行器 0 hit |
| P1-64 SQLite 事件序列索引 | 事件序列索引 | 缺件真不在 | 已做：`search/derived-index.ts:153` FTS5（spec 写的路径已搬到 `core/src/search/`）；seq 索引 `CREATE TABLE/INDEX` 仅 sources/docs/session_meta，无事件序列表 |
| P1-65 增量投影/watermark | fold 侧 watermark 持久缓存 | 缺件真不在 | 已做：`event-log.ts:301` foldEvent 增量投影 + `shared-snapshot.ts:68,82` 结构共享/单调 revision；`restore` 恒全量 fold（`event-log.ts:214`），watermark 0 hit |
| P1-68 沙箱失败规则 | 上游 RunnerFailureRule 规则表 | 缺件真不在 | 已做：`tools/sandbox.ts:85-93,227-241` 探针跑生产构造器产物按退出码判；`RunnerFailureRule` 仅注释（`denial.ts:22`）零 type/const |
| P1-71 企业级配置/审计 | 组织级策略 + 审计独立出口 | 缺件真不在 | 已做：`authorization/ledger.ts:50-60`（spec 写的 `settings/ledger.ts` 已搬）+ settings 单一来源/`check:config`；org policy/managed-settings/audit export 0 hit |
| **P1-72 TUI 产品面** | **分页 / 插件化 sidebar / 可配 keybind** | **缺件部分已在** | 已做：`tui/mouse.ts`、`theme.ts`、`panels.ts`、`screen.ts:120/657-671` 回溯；**「分页」实为已在**：`app.ts:715-716` PgUp/PgDn 整页、`:745-746/:750-751` Ctrl+U/D 半页，且 `TODO.md:659` 已记「分页与帧调度（刀6/刀79）」已落、`spec/tui-history.md:9` 自判「已有」；真缺的是 sidebar（CLI 0 hit）与可配 keybind（仅 `editor.ts:5`/`vim.ts:9` 注释；`ui.vim` 只是两档） |
| P1-74 IDE/SDK 嵌入 | ACP 与契约层 | 缺件真不在 | 已做：`core/index.ts:130` createAgentSession + `event-log.ts:333` 内存会话；传输抽象 `packages/protocol/src/transport.ts:10` **仅测试消费、生产零接入**（`framed-transport.md:173`）；`ACP|agent-client-protocol` 0 hit，IDE 面仅 MCP |

## P1-73 专项（用户点名「桌面机制面」）

spec 行（`agent-parity-roadmap.md:401`）现状写「`server/src/ui/` 只有三个文件；多会话标签 / Cockpit / SideChat /
Rewind / 语音整块不存在」、`TODO.md:660` 写「daluo 只有 TUI + server」。**证据已过期**：
`packages/server/src/ui/` 已删（删除 commit `9f8caec1`「Web P6 收口：`/` 换 React 外壳、删旧页」），
Web 现在 `packages/web/`（21 个组件 / 63 文件）。8 个点名能力逐项：

| 能力 | 现状 | 证据 |
|---|---|---|
| 多会话标签 | **不在**（侧栏有分组/搜索，无 tab） | `web/src/components/Sidebar.tsx`；`tab/tabs` 0 hit |
| 内嵌终端 | **在** | `web/src/components/Dock.tsx:46/406` + `dock/TerminalView.tsx` + `server/src/terminal-routes.ts` |
| Cockpit | 不在 | `cockpit/驾驶舱` 0 hit |
| SideChat | 不在 | `sidechat/旁路对话/侧聊` 0 hit |
| Rewind | 不在（**CLI 有文件时间线**，不是桌面 Rewind） | web 0 hit；`packages/cli/src/rewind.ts` 头注释「文件时间线」 |
| GoalBar | **在** | `web/src/components/GoalBar.tsx:22` + `ConversationView.tsx:320` |
| 语音 | 不在 | `voice/语音/getUserMedia` 0 hit |
| 系统集成 | 不在 | `electron/tauri/tray` 0 hit |

⇒ P1-73 的准确表述应是「8 项里 2 项已落、多会话半在、5 项未做」，且「只有 TUI + server」已过时。

## P1-29 专项（用户点名「压缩模型可配」）

- **确实不在**：`compaction.*` 五键（`settings-schema.ts:68-96`）里没有 model；摘要调用 `request-step.ts:379`
  写死 `model: llm.model`；`compaction.model|summaryModel|compactModel` 全仓 0 hit；
  手动 `/compact` 也走 `s.llm.complete`（`cli/src/tui/tui.ts:362-363`）。
- **但「不是待办」**：`spec/compaction-history.md:446` 的 `G1-18` 早已裁决「不做」，理由是本仓摘要与主请求
  **逐字节同前缀**（换模型会丢掉暖前缀缓存）、且换模型=另一套定价/提示适配；触发条件 =
  「摘要贵得心疼或质量明显不够」。⇒ 结论：缺件为真，属**有意缺 + 可重估**，不是「该做没做」。

## 需要回填/修正的 spec 点（8 类，均不改行为）

1. **P1-42 判决过期**：从「citation 判不做（无程序化消费方）」→ 触发条件已满足
   （`/search` 返回结构化 JSON + web 可点引用）；模型侧文本输出仍不做。
2. **P1-72 缺列过期**：「分页」已在（`app.ts:715-716` 整页、`:746/751` 半页；`TODO.md:659` 已记，
   `spec/tui-history.md:9` 自判已有）⇒ 缺列只剩 sidebar / keybind；sidebar 落点 `plugin-ui.md:117`（表写 114）。
3. **P1-56 两处**：路径 `council/plan.ts` → `packages/team/src/council-plan.ts`；
   「`council_compile_plan` 缺省就是 1」→ 实为 `convene_council` 缺省 1（compile 无 maxRounds 参数）。
4. **P1-73 现状重写**：`server/src/ui/` 已删；按上表写 2/8 已落、6/8 缺（含「多会话半在」）。
5. **路径漂移**：P1-18 `agent/tool-deadline.ts`（非 tool-dispatch.ts）；P1-39 `packages/memory/src/`；
   P1-54 `subagent.ts:88-100`/`runner.ts:644,739`；P1-64 `core/src/search/derived-index.ts`；
   P1-71 `core/src/authorization/ledger.ts`；P1-74 传输抽象在 `packages/protocol/`。
6. **P1-29 备注**：把「最后一件没动」补成「G1-18 已判不做（触发条件：摘要贵/质量不够）」。
7. **P1-55 路径**：四个门文件在 `agent/workflow/`，不在 `agent/` 根。
8. **P1-74 已做的限定**：传输抽象「仅测试消费、生产零接入」，写清免得读成已用。

## 建议

1. **不要按这 24 条重做一遍**——22 条的缺件是「判不做」而非漏项，重做会把已驳回方案再评估一次。
2. 本轮真正的动作只有 **spec 回填**（上面 8 类），尤其是 P1-42 / P1-72 / P1-73 三处**判决过期**。
   建议一次 commit（但先修 `core.bare=true`：当前 `git status/commit` 不可用）。
3. 若继续核，下一步该核的是「59 条已实现」里是否有**已实现但浅**（P1-74 的传输抽象就是例子），
   以及 2 条「真未实现」里 P1-83 CI 的当前口径（用户已决定撤销，不算欠账）。
