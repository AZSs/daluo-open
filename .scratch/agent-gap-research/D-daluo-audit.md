# daluo 实现深度审计（只读，2026-09-21）

对象：`/Users/zhangzhi/Documents/myproject/daluo`，HEAD `7c249c1`（657 commits，864 tracked files）。

## 方法说明与偏差

- **codemap MCP 不可用**：本会话未挂载 codemap 工具（`list_mcp_resources` 返回空，工具表里无 `search_code` / `find_symbol` / `query_cypher` / `get_graph_stats`）。按本仓 `AGENTS.md` 的回落条款改用 `rg` + 直读实现体。
  - 因此「包数/符号数」用等价口径替代：文件数 + LOC + 函数/类统计（见下表）。codemap 的图统计口径**未核实**。
- 全部结论来自读实现体 + 可复现命令；给不出证据的写「未核实」。
- 未修改任何文件（本报告写在 `/tmp`）。

### 规模基线（`find`/`wc` 实测）

| 项 | 值 | 命令 |
|---|---|---|
| TS 源+测总 LOC | 92,979 | `find packages -name '*.ts' \| xargs wc -l \| tail -1` |
| core src LOC | 27,542 | `find packages/core/src -name '*.ts' \| xargs wc -l` |
| server src LOC | ~5,300（`server.ts` 单文件 3,955） | `wc -l packages/server/src/server.ts` |
| 最大文件 | `packages/server/src/server.ts` 3,955 行；`packages/core/src/agent/team/service.ts` 1,526 行 | 同上 |
| 测试文件 / 用例 | 259 个 `*.test.ts` / 2,827 处 `it(` 或 `test(`（实测跑出 2,886 用例） | `rg -c "^\s*(it\|test)\("` |
| 冒烟测试 | 11 个 `*.smoke.test.ts`，**全部 key-gated** | 见「测试」节 |
| 确定性测试实跑 | `npm test` → **248 passed / 1 skipped(文件)，2,879 passed / 7 skipped(用例)，35.5s** | `npm test` |

> 总体判断：**这是一个「深度远超同类半成品」的仓库**——绝大多数能力域有真实实现体，且大段注释主动写清自己的边界与残余（「诚实边界（v1）」「如实记」「未核实」在本仓是常态）。真正的「看起来有、实际浅」集中在**策略硬编码、单一 provider/语言/编码、静默截断、以及在 spec 里被算作已实现但只有 schema 没有写入者的字段**。逐域如下。

---

## 1. 工具集（read/write/edit/multiedit/grep/glob/bash/web_fetch）

**深度：深（个别点偏浅）**

关键实现：
- `packages/core/src/agent/tools/read-file.ts:13,16,19,52,61,67,83` — 四重护栏（256KB 整读上限、5000 行、null-byte 二进制嗅探、100k 字符输出上限），每一条都返回可行动的引导文案而不是静默截断。深。
- `packages/core/src/agent/tools/edit-core.ts:21-38` — 唯一替换引擎（old==new 拒 / 0 次 not found / >1 次 ambiguous），edit/multiedit 共用。深。
- `packages/core/src/agent/tools/multiedit.ts:55-90` — 两阶段（阶段1 全内存 apply，任一失败零写盘；阶段2 写盘，部分失败如实报「已应用 N 个」）。深。
- `packages/core/src/agent/tools/bash.ts:52-113` — execFile 非拼接、120s/600s 超时、sandbox 注入、abort 透传、`unfenced`/`partialTier` 如实标注档位。深。
- `packages/core/src/agent/tools/grep-glob.ts:16-22,110-160,306-330` — rg 优先 + 纯 Node 兜底（含 symlink 不跟、8MB 单文件跳过、deadline）。中偏深。

浅的点（带证据）

| # | 问题 | 证据 |
|---|---|---|
| 1.1 | **编码只支持 UTF-8，无探测**。GBK/Latin-1/UTF-16 文件一律按 utf8 读，静默 mojibake，模型看到的是乱码而非报错 | `read-file.ts:65` `readFile(path,'utf8')`；`grep-glob.ts:225` 同；net/tools 层 `rg "iconv\|charset\|TextDecoder"` **0 命中** |
| 1.2 | **grep 两套正则方言**：rg 在场走 ripgrep 语法，缺席走 JS `RegExp`。同一 pattern 在不同机器上语义不同 | `grep-glob.ts:207` `new RegExp(pattern)`（兜底）vs `:309` `rg --json`；错误文案自认「内置兜底用 JS RegExp 方言」（`:209`） |
| 1.3 | 硬编码阈值密集（多数可 env/装配覆盖，但缺省值是拍的）：grep 250 条、glob 100 条、搜索 15s、兜底 8MB、`DEFAULT_MAX_RESULT_SIZE_CHARS` 50k、批 200k、预览 2k | `grep-glob.ts:16,18,20,22`；`tool-result-budget.ts:17,19,21` |
| 1.4 | **web_fetch 按 Content-Type 拒绝一切非文本**（无 PDF/图片/二进制处理），且 `htmlToText` 是 20 行正则：只解 5 个实体、把 `\s+` 全折叠成空格，代码块/pre 格式全毁 | `web-fetch.ts:15`（白名单）、`net/html.ts:11-17` |
| 1.5 | web_fetch 响应体固定 `toString('utf8')`，完全忽略 `Content-Type: charset=`；中文站按 GBK 发就乱码 | `net/fetch.ts:62` |

建议
- P1：read/grep/web_fetch 加编码探测（`TextDecoder` + BOM/`charset` 优先，无法判定时如实标注「按 utf8 解码，可能是乱码」）。
- P1：`htmlToText` 至少在 `<pre>/<code>` 区间保留空白（或明确在输出里标注「格式已扁平化」）。
- P2：web_fetch 支持 `application/pdf`（转文本）或明确报「不支持 PDF」而非仅按类型拒。

---

## 2. LLM transport

**深度：深（协议面单一，但单一性是显式选择）**

关键实现：
- `packages/core/src/llm/client.ts:321-370` 非流式/流式双路；`:372-499` SSE 解析（含「200 里塞 error 帧」「网关不认 stream 回落非流式」「头不说 SSE 但体像 SSE」三条真实事故的修法）；`:509-528` idle watchdog（超时旗子钉死 race 抖动）；`:531-564` 收尾「五样全空 → fail loud 不落空消息」。
- `packages/core/src/llm/retry.ts:8,13-18,84-97,141-155` — 重试分类 + 指数退避 cap 32s + jitter ≤25% + `Retry-After` + abort-aware sleep。深。
- `packages/core/src/llm/structured.ts:53-128` — schema 校验 + 把校验错误回喂重试；不回 undefined（明确修掉了 guardian 上的 fail-open）。深。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 2.1 | **只有 OpenAI 兼容 `/chat/completions` 一种协议**：单一 endpoint、单一鉴权头。无 Anthropic Messages / OpenAI Responses / 多 provider 注册表 | `client.ts:615` `\`${baseUrl}/chat/completions\``；`:257` 注释自述「单一 endpoint，不引入多 provider 注册表」 |
| 2.2 | **请求体不含任何生成参数**：无 `temperature`/`top_p`/`max_tokens`/`tool_choice`/`parallel_tool_calls`，全仓 0 命中 | `rg -n "stream_options\|max_tokens\|max_completion_tokens\|temperature\|tool_choice\|top_p\|parallel_tool_calls" packages/*/src` → 无输出；请求体见 `client.ts:622-627` |
| 2.3 | 因 2.2，**流式模式下 usage 常缺失**（OpenAI 系需 `stream_options.include_usage`）。缺 usage 会连带影响 token 账、预算与 `tokenEstimator` 自校准，且只在流式路径上静默缺失（非流式正常） | `client.ts:483` `parseUsage(chunk?.usage)`；请求体无 `stream_options`（同 2.2 证据） |
| 2.4 | 无 tokenizer，context 预算用字符近似（4 字符/token）。中文被低估 → 压缩触发偏晚 | `context-budget.ts:20-22`；`:3-6` 注释自认「对中文低估」 |

建议
- P0：请求体加 `stream_options: {include_usage: true}`（一行，直接修复流式 token 账）。
- P1：把 `max_tokens`/生成参数做成 config/env 旋钮（当前完全无法配，长输出场景会撞 provider 默认值）。
- P2：把「协议」抽象成能力声明（本仓 `spec/llm-transport.md` 已写此方向，代码未落）。

---

## 3. 权限（profile 三档 + bash DSL + 逃逸判定）

**深度：深**

- `packages/core/src/agent/policy.ts:175-383` — plan/普通两分支完整；bash 五步（禁命令子串 → 逃逸解析 → DSL first-match → ask 规则 → profile gate）；路径门区分「只读可及根」与写根（`:342-343`）。
- `packages/core/src/agent/bash-escape.ts:1-30,80-110` — 从子串启发式升级为解析 cd/pushd 目标 + realpath 比对，判不了走 `ambiguous → ask`，且文件头明写「这不是安全边界」。
- `packages/core/src/agent/bash-rules.ts:19-66` — token 前缀 DSL，含元字符/未闭合引号则保守不分词（不命中而非放行）。
- 三个决策点共用同一函数（`policy.ts:313` 注释「抄一份逻辑必然漂移」），并有逐组合对账判据。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 3.1 | `SAFE_READONLY_PROGRAMS` 是 10 个程序的硬编码白名单（低档下 `sed`/`awk`/`find` 等常用只读命令会走 ask） | `policy.ts:80` |
| 3.2 | plan 模式只读白名单在无 OS 沙箱后端时（win32）退化为这 10 个程序 + 其余 ask；`SANDBOX_CHAINS.win32 = []` | `policy.ts:237-243`；`sandbox.ts:43` |
| 3.3 | `DEFAULT_FORBIDDEN` 只有 5 条子串 + 2 条规则；`dd if=` 这类靠子串（注释自认 program 规则表达不了前缀） | `policy.ts:60-77` |

建议：P2 — 把只读白名单做成可配（当前要加一条得改源码）。

---

## 4. OS 沙箱

**深度：深（跨平台是「如实缺」而非「假装有」）**

- `packages/core/src/agent/tools/sandbox.ts:40-57` — 平台链 + enforcement 如实标注（seatbelt/unshare = partial，bwrap = full）。
- `:109-118,226-256` — 探针真跑生产 profile 的可写形状产物（不是 `--version`），失败降级/fallback 有明确指纹（`:193-198` `isProcMountFailure` 故意收窄）。
- `policy.ts:134-139` — 无后端时把「裸跑」写进 ask 决策文案，不只写日志。
- 反例价值：注释记载「探针过、真跑挂 ⇒ 假保护」是已经修掉的真实事故（`:104-108`）。

浅的点：win32 零后端（明确记为缺口）；`unshare` partial 档 `/tmp`、`/dev` 在栅栏外（`:50-56` 如实写）。

建议：P1 — 补 `sandbox-windows-acl`（本仓 `spec/sandbox.md` 已列为「排低」，实现不存在）。

---

## 5. Guardian LLM 审查

**深度：中**

- `packages/core/src/agent/guardian.ts:28-60` 断路器（3 次/60s 半开）；`:101-106` 走 schema 三态，修掉了「解析失败静默 approve」的 fail-open；`:126-129` 失败 fail-closed deny。已接线：`packages/cli/src/cli-shared.ts:239`、`packages/server/src/server.ts:712,744`（server 缺省 `true`）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 5.1 | 审查是单轮无上下文的 LLM 判定：prompt 只给 toolName + input JSON，不给会话历史、workspace 事实、diff | `guardian.ts:68-80` |
| 5.2 | 高风险工具集合是硬编码四元组（`edit/write/multiedit/bash`），插件/MCP 工具与 `terminal`/`git_commit` 不进审查 | `guardian.ts:63-65` |
| 5.3 | `review` 结论被降级成 `{kind:'error'}`（模型看不到「需人确认」这条通道），无 UI 升级路径 | `guardian.ts:125` |
| 5.4 | 每次高风险调用都多一次完整 LLM 往返（成本/延迟 ×调用数），无缓存、无输入指纹复用 | `guardian.ts:121` |

建议：P1 — 把 5.2 改成声明驱动（复用 `Tool` 元数据）；P2 — 同 input 指纹复用审查结论。

---

## 6. 会话级权限升级（escalation）

**深度：浅（功能真实但极窄）**

- `packages/core/src/agent/escalation.ts:12-28` 只有 `escalate(to)`（只能升不能降，`:24`）；`:31-60` 工具需 `askUser` 通道否则 fail-closed。
- 接线：`packages/cli/src/cli-shared.ts:227-228`（低档 + 有通道才注册）。

缺的细节：无降档、无 TTL/单次授权（「临时提升」实际是整个会话有效）、无升级后审计摘要、无可授权动作范围（只能选整档）。CLI 侧用户可双向切档，只有 agent 单向（`TODO.md:1328` 已记为待办）。

建议：P1 — 给升级加 TTL 或一次性授权；P2 — 降档 API。

---

## 7. 记忆（remember / recall / auto-memory）

**深度：中（schema 深、写入面浅）**

深的部分：`memory/memory.ts:122-223`（串行 append、scrub、ranked recall 带 confidence 加权）；`memory/scrub.ts` fail-closed 拒写纯敏感内容；`agent/context-block.ts` 每轮注入预算（5 条/轮、20 条/会话）；`agent/auto-memory.ts:80-107` 坏项丢弃而非整批否决。

浅的点（本报告最典型的「spec 说有、实际没有」）

| # | 问题 | 证据 |
|---|---|---|
| 7.1 | **有效性窗口字段是死字段**。`MemoryWriteSchema` 有 `validFrom/validTo/supersededBy/invalidatedAt/invalidatedReason`，`isCurrentFact` 也读它们，但两个写入者都从不设置，且全仓没有 forget/invalidate 工具 | 写入点仅两处：`agent/tools/memory.ts:76`、`agent/runner.ts:931`；`rg -n "\.remember\("` 仅此两处；`rg -rn "forget" packages/core/src` 0 命中。对照 `spec/a4-memory.md:107,114,134` 把「有效性窗口 + invalidate-don't-delete」列为已实现 |
| 7.2 | 无分层/向量检索、无去重（同 key 覆盖但异 key 语义重复会堆积）——spec 已列 Out of Scope | `spec/a4-memory.md:83-86` |
| 7.3 | recall 上限硬编码 8 条 / 单条 400 字符 | `agent/tools/memory.ts:121,123` |
| 7.4 | auto-memory 每轮硬编码最多 4 条 | `agent/auto-memory.ts:106` |

建议
- P0：要么实现 `forget`/invalidate（tool + fold 已具备，缺的只是写入口），要么把 `spec/a4-memory.md` 的「已实现」结论改回 Out of Scope。当前状态是 spec 与实现不一致。
- P2：recall 上限/条数上限可配。

---

## 8. 跨会话检索 session_search（+ 派生索引）

**深度：中偏深**

- `session/search.ts:54-101,135-171` 抽象 `Doc` + 两条召回路径共用 `scoreDocs`（口径一致）。
- `session/search-index.ts:47-110` FTS5 派生索引，指纹用 `mtimeNs+size+ino`（`:95`）；`search/derived-index.ts` C1–C6 全落地（application_id 边界、单事务、先拒绝后写、永不写子集）。
- `search/gram.ts:22-61` 中文 bigram + 单字解决 `unicode61` 的 CJK 缺陷（有真实依据）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 8.1 | **回落扫描静默截断到最近 50 个会话，且不告诉调用方**。`searchSessions` 返回了 `filesScanned`，但工具层把它丢掉，只回 hits + skipped | `search.ts:168` `opts.maxFiles ?? 50`；`agent/tools/session-search.ts:41` 无 filesScanned；`renderHits` 也不含它（`search.ts:174-177`） |
| 8.2 | 8.1 的触发条件是「无索引」：`DALUO_SEARCH_INDEX=off`，或 `node:sqlite` 不可用（`derived-index.ts:84-101` fail-soft 置 broken）。此时用户/模型都不知道召回面已从「全部会话」缩到「最近 50 个」 | 同上 + `session/project-paths.ts:105-115` |
| 8.3 | 排序是纯词元计数（+3 整句 / +1 每 term / user +1），无 IDF、无时间衰减 | `search.ts:104-113` |

附：曾怀疑「`node:sqlite` 在 README 声明的 Node ≥22.18 上需要 `--experimental-sqlite`（会静默降级到 8.1）」——已核实为否：unflag 提交（#55890）落在 v22.13.0，≥22.18 无此问题。本机 node v26.4.0 亦正常。此条不作为发现。

建议：P1 — 把 `filesScanned` 与「只扫了 N/总 M」写进工具回显（本仓对「不静默降级」有明确纪律，这里是漏网）。

---

## 9. Skills

**深度：中（接缝深、来源单一）**

- `skill/provider.ts:61-77` 完整的 candidate/definition 两阶段契约 + `SkillProviderObservation` 显式完整性。
- `skill/registry.ts:49-98` first-wins 合并、provider 失败隔离、归属校验。
- `skill/fs-provider.ts:1-140` frontmatter 支持标量/折叠块/字面块/块式列表/内联列表，并显式声明不做锚点/别名/嵌套映射。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 9.1 | **只有文件系统一个 provider**。契约注释说「dsh 有 skill-filesystem + skill-badge，claudecode 有 MCP builders」，本仓两处装配都只 `registerProvider(new FileSystemSkillProvider(...))` | `packages/cli/src/cli-shared.ts:255-257`；`packages/server/src/server.ts:1001-1010`；`provider.ts:4-7` 自述「加新来源只需实现接口」（即尚未有第二个来源） |
| 9.2 | 无技能执行沙箱/权限声明：SKILL.md 正文只是文本进上下文，脚本靠模型自己 bash | `SkillCandidate` 只有 name/description/resourceBase/metadata；`skills-portability.md` 的 R16 只做「读白名单」 |
| 9.3 | listing 单条描述截断 200 字符，无总预算 | `agent/tools/skill.ts:21,30-32` |

建议：P2 — 补一个「bundled/packed」provider 以验证接缝真的可插拔（当前只有单实现，契约未被第二次实现验证过）。

---

## 10. subagent（含异步 spawn）

**深度：深**

- `agent/tools/subagent.ts:63-98` 角色解析（4 类声明错误 fail loud、用 `registry.child()+restrict()` 而非按名过滤，且注释记录了「变异逼出来的」修正）。
- `agent/async-agent.ts:32-103` 异步 registry（stop 真 abort、stop 后完成不覆盖状态、inbox FIFO）。
- 子代理跑真实 `AgentRunner`/`EventLog`/持久 JSONL（`:218-226`），非模拟。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 10.1 | **单层，深度上限硬编码 1**（`TEAM_MAX_DEPTH = 1`，subagent 天然单层） | `agent/team/peer.ts:22,124`；`subagent.ts:7`「v1 单层」 |
| 10.2 | 异步 registry **无淘汰、无上限**：`tasks` Map 只增不删，`reply` 全文常驻内存；进程重启后 `tmpdir` 里的子会话 JSONL 还在，但任务列表/结果全丢且无处可查 | `async-agent.ts:33,40-67,100-103` |
| 10.3 | 异步结果不进主事件日志（`:190` 注释自认「后台完成时主 EventLog 可能已过时」），「跨会话可审计」对异步子代理不成立 | `subagent.ts:189-215` |

建议：P1 — 异步子代理结果落一条自己的日志并在 resume 时重建（当前「进程死即灭」范围过大：连已完成的结果也丢）。

---

## 11. workflow（声明式 DAG）

**深度：中（调度深、数据流缺）**

- `agent/workflow/orchestrator.ts:31-66` 校验（唯一 id / 引用存在 / 无环 / 上限）；`:72-138` 拓扑分波 + barrier + 级联 skipped（`:90-95`）。
- `agent/tools/workflow.ts:104-135` 事件溯源（workflow/start → 每 node subagent/start·report → workflow/end），结果按 nodeId 排序保证重放稳定（`:127-129`）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 11.1 | **`dependsOn` 只是 barrier，不是数据管道**：下游 node 的 `task` 不会拿到任何上游结果，`execute(node)` 只收到 node 本身。所谓「依赖 join」= 等上游跑完，上游产出对下游不可见 | `orchestrator.ts:112-117`；`tools/workflow.ts:106-124` |
| 11.2 | 硬编码上限：100 node / 并发 8 | `orchestrator.ts:24-25` |
| 11.3 | 前端 await 单层，无条件/循环/嵌套；失败无重试；node 工具面靠 `subagentTools` 名字过滤（无角色约束，与 subagent R9 不同） | `orchestrator.ts`（无 retry）；`tools/workflow.ts:112-114`；Out of Scope 见 `spec/workflow.md` |
| 11.4 | 结果回显单 node 截断 500 字符 | `tools/workflow.ts:61` |

建议
- P1：让依赖边的上游 `result` 注入下游 prompt（否则「DAG 编排」退化成「并行扇出 + 失败传播」）。
- P2：node 级 role 声明（复用 subagent R9 的角色机制）。

---

## 12. compaction

**深度：中**

- `session/context-budget.ts:99-157` 窗口三级取值（模型级 > provider 级 > 兜底），注释完整记录了「旧默认 64k 导致每轮压缩、200 轮写 0 个文件」的真实事故与改判。
- `agent/request-step.ts:254-296` 发送前预算 → 复用暖前缀摘要（`:265-270`，实测命中 67%）→ 失败回落规则摘要。
- `session/compaction.ts:54-77` 摘要事件 + `shadowedToolCallIds`（防被折叠的 tool 结果悬空）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 12.1 | 触发判据是字符数 / 4，无 tokenizer（中文长会话低估 → 触发偏晚，靠 400 溢出兜底）；image 只给固定 `4_000` 标称成本 | `context-budget.ts:20-22,17` |
| 12.2 | 规则摘要把整段历史压成 200 字符（`slice(0,200)`），LLM 摘要失败时的降级质量极低 | `compaction.ts:34` |
| 12.3 | 库层缺省 `keepMessages ?? 8`（产品传 40）与「单请求最多压 3 轮」都是硬编码 | `agent/request-step.ts:285-286` |
| 12.4 | 压缩后无「摘要是否保真」的任何核验（无源-摘要一致性检查） | `compaction.ts` 只有事件写入 |

建议：P1 — 规则摘要按结构分段而非首 200 字符；P2 — 引入可选 tokenizer 或按 provider 声明 `charsPerToken`。

---

## 13. goal / plan mode

**深度：深（「防模型偷懒」做得最扎实的一域）**

- `session/scheduler/steps/plan-guard.ts:64-166`：plan 活跃轮数从事件日志推导（非新状态）；8/14 轮提醒、16 轮 kick（收走探索工具）、20 轮优雅停并如实说「没有产出计划」（`:55-57`）。
- `session/scheduler/steps/completion-guard.ts:1-60`：显式完成契约（活跃 goal 未表态 + 改过非文档文件无成功验证 → 拦回 request）。
- `agent/auto-plan.ts:19-36`：确定性 auto 档判据（不靠模型自觉）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 13.1 | **「验证核验」是正则匹配命令文本 + exit 0**，无语义理解：`npm test` 不覆盖改动但 exit 0 也算通过；白名单外框架（如自定义 runner）会漏判 | `completion-guard.ts:54-60`；文件头 `:29` 自认「不做命令语义理解」 |
| 13.2 | 阈值全是拍的：`AUTO_PLAN_MIN_FILES=200`（注释自认「本仓的选择（待真跑校准）」）、`MUTATION_INTENT` 是 20 个中英动词的白名单正则、plan 20 轮 / kick 16 / nudge 8·14、`DEFAULT_COMPLETION_NUDGES=2` | `auto-plan.ts:19,28`；`plan-guard.ts:27,35,43`；`completion-guard.ts:45` |
| 13.3 | goal 是单目标 + 单工具 3 operation（get/create/update），无 pause/resume/clear；`goalId` 用 `Date.now().toString(36)` 生成（非 uuid） | `agent/tools/goal.ts:24,48`；对照 `TODO.md:439`（dsh 侧 6 个 `@Remote`） |
| 13.4 | 「改过非文档文件」靠扩展名白名单（`.md/.mdx/.txt/.rst/.adoc`）判「不需要验证」——改 `schema.json`/`Dockerfile`/`.yml` 会被要求跑测试，改 `.mdx` 里嵌的代码不会 | `completion-guard.ts:48` |

建议
- P1：验证核验加「命令确实覆盖了被改文件」的最弱关联（例如要求测试命令提及相关路径/包），或把 13.1 的局限直接写进给模型的系统指引（当前只在源码注释里）。
- P2：13.2 的阈值产品化（env / settings）。

---

## 14. council（议会）

**深度：中偏深（结构完备，闭环薄）**

- `agent/council/plan.ts:1-60,90-120`：纯函数裁决内核、三值裁决（无 merged）、无序对冲突 key（FNV-1a 稳定哈希）。
- `agent/council/tools.ts` 785 行：三柱席位（扩张/约束/平衡分属独立席位）、r2 复议走 `wake_member` 复用上下文、席位失败三分类（seat_error / malformed_json / timeout）。
- 缺省席位名与 charter 硬编码在 `tools.ts:44-64`（元始天尊/灵宝天尊/道德天尊）——可覆盖但缺省是写死的。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 14.1 | 席位失败除「单席重试一次」外无补偿：失败席位只记档，聚合仍以剩余席位继续 | `agent/council/tools.ts:78-86`（`SeatFailure`/`SeatFailureKind`） |
| 14.2 | 闭环只到「把裁决编译成 team task」：`council_compile_plan` → `service.createTask`，不保证任务真被执行/回执回收形成闭环 | `agent/council/tools.ts:339,390`；复议入口 `:265` |
| 14.3 | 无投票/权重/人数配置：固定 3 柱 | `DEFAULT_COUNCIL_SEATS`（`tools.ts:44-64`） |
| 14.4 | 无成本闸：一次议会 = N 席 × (r1 + 可能 r2) 次 LLM 调用，无 token 预算上限（对比 workflow/subagent 有 budget） | `agent/council/tools.ts` 无 budget 参数 |

建议：P2 — 议会加 token/时长预算上限（本仓其他编排原语都有，这里是缺口）。

---

## 15. MCP client / server

**深度：中（工具面完整，协议面窄）**

- `mcp/client.ts`（stdio）+ `mcp/http.ts:59-115`（streamable-http，含 session header、protocolVersion 不匹配只 warn）+ `mcp/tools.ts` + `mcp/assembly.ts:34-66`（多 server 并发连接、坏项跳过不杀全）。
- `mcp/blocks.ts:24-100` 非文本块落盘 + 上限（4 张 / 8MB）。
- `mcp/server.ts:100-215` 自研 server（支持 `notifications/cancelled` 中止在飞长任务）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 15.1 | **只实现 tools**：无 `resources/*`、`prompts/*`、`sampling`、`roots`、server 主动推送（mcp/src 下 grep 全部 0 命中，只有 notifications/initialized 与 cancelled） | `rg -n "resources/\|prompts/\|sampling\|roots/" packages/core/src/mcp/*.ts` |
| 15.2 | **无 OAuth**（注释自述「RFC8414+PKCE 需真 IdP，静态 headers 覆盖 v1」）→ 接不了需要 OAuth 的主流远端 MCP | `mcp/http.ts:4-5` |
| 15.3 | 两个 transport 的 protocolVersion 不同且写死（stdio `2024-11-05` / http `2025-03-26`），不协商 | `mcp/http.ts:41` |
| 15.4 | 非文本块不下采样、超限直接丢（`describeBlocks` 只给说明），无图片转换 | `blocks.ts`；`agent/tool-images.ts:1-8` 自述「不下采样（不引原生图像库）」 |

建议：P1 — resources 支持（只读资源是 MCP 第二大用例）；P2 — OAuth。

---

## 16. LSP 诊断

**深度：中**

- `lsp/client.ts` 自研 Content-Length 分帧 + id 配对 + 超时；`lsp/manager.ts:32-90` 懒 spawn + opening 去重 + `didOpen/didChange` + version 管理 + ext→languageId 映射。
- `lsp/diagnostics.ts:54-101` write/edit 后置诊断（尽力而为、`formatDiagnosticsBlock` 纯函数可测）。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 16.1 | **只有 4 个操作**：`documentSymbol/goToDefinition/findReferences/hover`。无 callHierarchy、completion、rename、codeAction、semantic tokens | `lsp/tools.ts:12,80` |
| 16.2 | 诊断靠 server push，`waitForDiagnostics` 超时即返回 null（2500ms 缺省）→ 慢 server 静默无诊断（不报错、不提示） | `lsp/diagnostics.ts:38,92`；`lsp/client.ts:82-98` |
| 16.3 | `LspServerConfig` 有 `cwd/env/timeoutMs` 字段，但 env 解析只接受 `command/args/extensions`，这三个字段无法从配置到达 | `lsp/env.ts:9-13` vs `lsp/client.ts:12-22` |
| 16.4 | 无 server 健康检查/自动重启；spawn 失败即报错，会话内不重试 | `lsp/manager.ts:59-76` |
| 16.5 | 无内置 server 探测（用户必须自己配 `DALUO_LSP_SERVERS` JSON），缺省未配 = 该能力完全不存在 | `README.md` 可选配置表；`lsp/env.ts:19-38` |

建议：P1 — 16.2 的超时/失败要在诊断块里如实标注（现在与「无问题」不可区分）；P1 — 16.5 提供常见语言 server 的自动探测。

---

## 17. Team（Agent Teams）

**深度：深（本仓最大单文件，1,526 行）**

- `team/service.ts:81-90` `TeamError` 带机器码；`:60-79` 配置 fail loud；`:150-168` 注释记录「seq 撞号崩 run」的真实事故与「统一串行器」的修法；`:157-167` `verifyPromptPersisted`（从磁盘重读确认 prompt 真落盘才提交 active）；`:182-190` durable phase vs 运行态 status 分离并说明理由。
- `team/peer.ts:22` 深度 1。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 17.1 | **`context: 'fork'` 是诱饵参数**：schema 里对模型可见并带 enum，实际等价于 fresh——注释自认「保留枚举是为留演进位」 | `team/tools.ts:213,232`（模型可见）；`team/service.ts:104-107`（未实现） |
| 17.2 | 配额硬编码/构造期固定：`maxMembers`、`maxTasks`、`councilSeats`；任务查询缺省 50 条 | `service.ts:290`；`service.ts:621-628` |
| 17.3 | 后台成员结果、在飞执行、AbortController 都是进程内（已声明豁免）；重启后成员的已完成结果同样丢失 | `service.ts:383-398` |
| 17.4 | 任务 id 空间不回收（`:1161-1162`），长期运行会耗尽（明确 fail loud，属设计） | `service.ts:1161` |

建议：P1 — 移除或实现 `context: 'fork'`（当前形态会让模型/用户误以为有上下文继承）。

---

## 18. 终端 / TUI / server

**深度：深**

- `terminal/pty.ts:1-70` 真 PTY 接缝 + `node-pty` 可选依赖 + 降级成管道如实少三项能力（不假装）；`terminal/registry.ts:38-88`。
- `cli/src/tui/*` 基于 ink/react（`packages/cli/package.json` 依赖齐全），非手写 raw 键解析。
- `server/src/server.ts:1061+` 声明式路由表（`RouteDef[]` + 路由级 auth + 迁移闸：`url.pathname ===` 计数归零），静态服务有 nosniff/CSP/413/400 分档。

浅的点

| # | 问题 | 证据 |
|---|---|---|
| 18.1 | `server.ts` 单文件 3,955 行（占 server 包 75%），路由表迁移未完成，表尾仍有 if 链 | `wc -l packages/server/src/server.ts`；`server.ts:3526-3580,3672-3677` |
| 18.2 | TUI 视口硬编码 40 行、无滚动回溯、无鼠标、无分页 | `packages/cli/src/tui/app.ts:24` |
| 18.3 | 终端会话注册表进程内、id 不回收；进程死即灭（已声明） | `terminal/registry.ts:38-40` |

建议：P2 — 完成路由表迁移（本仓自己立的两道结构闸还没全绿）。

---

## 19. 事件溯源这条核心原则 —— 真落地了吗？

**结论：真落地，且是本仓最扎实的一域。**

- `session/event-log.ts:78-106` append 顺序严格「先落盘 fsync → 再投影」，且前置 zod 校验 + seq 单调 + sessionId 一致 + 孤儿 tool/result 拒收；`:19-25` 文件身份（dev+ino+size）防「外部删除后静默分叉」。
- `session/storage/jsonl.ts` / `log-io.ts`：版本头、fsync、写失败回滚到写前大小、torn tail 只容忍「末行 + JSON 解析失败 + 前面有成功事件」（`log-io.ts:110-137`）。
- **没有第二真相**：全仓 SQLite 只用于派生索引（`search/derived-index.ts:12` C5「不被真相路径读取」，且 `sync/query` 不进 fold/snapshot/compaction）。
- 进程内状态逐条声明豁免（约 20 处「进程内运行态/可丢弃」注释）：`async-agent.ts:3`、`background.ts:3`、`agent/tool-registry.ts:2`、`lsp/manager.ts:6`、`agent/run-registry.ts:1-12`、`team/service.ts:383-398`、`agent/file-gate.ts:3`、`workflow/orchestrator.ts:4`。

唯一可疑点（已核实为合规）：`session/inbox.ts` + `session/writer-lock.ts` 是跨进程输入队列 + 建议性写者锁（`writer-lock.ts:15-16` 自认「按 pid 判活、非跨容器」）。

建议：P1 — 无。唯一可挑的是「派生索引/溢出产物/异步子代理结果」三处「删掉会不会丢信息」的答复都是「会丢已完成的产物」（见 10.3、8.1），但它们都已被显式声明，属知情取舍而非掩饰。

---

## 20. 测试：mock 还是真实闭环？

**深度：中（确定性套件强，真实闭环弱且不稳定）**

实测：`npm test` → 2,879 passed / 7 skipped / 35.5s（248 文件 + 1 skipped 文件）。

| 事实 | 证据 |
|---|---|
| 冒烟全部 `describe.skipIf(!hasKey)`（`DALUO_LLM_API_KEY` 未设即整组 skip） | 11 个文件头部，如 `packages/core/test/llm/llm.smoke.test.ts:12-15` |
| 冒烟被排除在 pre-commit 之外（`npm test` 明确 exclude） | `vitest.config.ts`；冒烟另配 `vitest.smoke.config.ts` |
| 冒烟被承认不稳定、不能当闸（workflow 冒烟「3 次过 1 次」） | `vitest.smoke.config.ts` 头注释；`TODO.md:2720` |
| **CI 已撤销**（用户决定，非疏漏）：仅剩 `pages.yml`（docs 站），无测试 job | `.github/workflows/` 只有 `pages.yml`；`TODO.md:1685` |
| 因此唯一自动测试闸是本地 `.husky/pre-commit`（内容 `npm run check`） | `.husky/pre-commit` |

有真实闭环测试的域（spawn 真进程/真文件系统）：bash/sandbox（`sandbox-bwrap-real.test.ts`，本机被 skip）、grep-glob、LSP（起真 client）、MCP（打自研 server）、jsonl/torn-tail、git facts。

只有 mock、没有真实闭环的域：
- **guardian**（`guardian.test.ts` 注入假 LLM；冒烟不含 guardian 判定质量）
- **council**（`council-e2e.test.ts` 走假 LLM；无 `council/*.smoke.test.ts`）
- **computer-use / cua-driver**（用假 driver；真 SDK 从未在本仓被跑通验证）
- **verify_work 的验证质量**（`verify-tool.test.ts` 验「解析 VERDICT」，不验「验证者是否真找到问题」）
- **skills**（`skill/skill.test.ts` 全用内存 provider，文件系统 provider 无端到端）
- **auto-memory 的提取质量**（`auto-memory.test.ts` 假 LLM）
- **TUI 渲染**（6 例，无真终端 e2e）
- **plan mode 收敛**（单测；真跑 18 次零提交那段历史只在注释里）

建议
- P0：给「唯一提交闸是本地 hook」一个补偿——即使不恢复 CI（计费原因），也应有 pre-push 或手动 checklist 把冒烟跑一次并记账（当前冒烟是否通过只有人肉记）。
- P1：给 council / computer-use / skills-fs-provider / guardian 各加一条真闭环（可复用现有 smoke 骨架 + key-gated）。

---

## 「最像半成品的 10 个点」

按「被当成已交付 / 会误导使用者」的程度排序：

| # | 点 | 文件:行号 | 为什么是半成品 |
|---|---|---|---|
| 1 | **记忆的有效性窗口是死字段**：schema + fold + `isCurrentFact` 全有，但两个写入者都不设置，且无 forget/invalidate 工具，spec 却把它列为已实现 | `packages/core/src/memory/memory.ts:40-43,77-82`；写入点 `packages/core/src/agent/tools/memory.ts:76`、`packages/core/src/agent/runner.ts:931`；spec `spec/a4-memory.md:107,114,134` | 「invalidate-don't-delete」的真实语义是「永远无法失效」。模型只能覆盖同 key，异 key 的过期知识永久污染 recall |
| 2 | **LLM 请求体没有任何生成参数**（`max_tokens`/`temperature`/`tool_choice` 全缺），且流式不请 usage | `packages/core/src/llm/client.ts:622-627`、`:483` | 无法控制输出长度/温度；流式下 token 账静默缺失，连带预算与估算器自校准失真 |
| 3 | **workflow 的 `dependsOn` 只是 barrier，不是数据管道** | `packages/core/src/agent/workflow/orchestrator.ts:112-117`；`packages/core/src/agent/tools/workflow.ts:106-124` | 宣传为「声明式 DAG 编排 / 依赖 join」，实际只能并行扇出 + 失败传播 |
| 4 | **`session_search` 无索引时静默把召回面砍到最近 50 个会话**，且 `filesScanned` 被工具层丢弃 | `packages/core/src/session/search.ts:168,174-177`；`packages/core/src/agent/tools/session-search.ts:41` | 用户问「上周那个决定」在会话多时必然漏，且模型/用户都收不到提示 |
| 5 | **`context: 'fork'` 是模型可见的诱饵参数**（enum 暴露、实际等价 fresh） | `packages/core/src/agent/team/tools.ts:213,232`；`packages/core/src/agent/team/service.ts:104-107` | 「继承已完成轮次」的承诺不存在，但参数与描述让模型以为存在 |
| 6 | **「验证核验」是命令文本正则 + exit 0**，无语义关联 | `packages/core/src/session/scheduler/steps/completion-guard.ts:54-60,48` | 这是「改完必须有通过验证」的唯一硬闸，判据却可被不覆盖改动的命令绕过 |
| 7 | **LSP 诊断超时即静默无输出**（2.5s 缺省），且 `LspServerConfig` 的 `cwd/env/timeoutMs` 无法从配置到达 | `packages/core/src/lsp/diagnostics.ts:38,92`；`packages/core/src/lsp/env.ts:9-13` vs `packages/core/src/lsp/client.ts:12-22` | 慢 server 上「改完自动看诊断」静默失效，且用户永远调不了超时 |
| 8 | **异步子代理/后台任务 registry 进程内且无淘汰**，重启后连已完成的结果都无处可查 | `packages/core/src/agent/async-agent.ts:33,40-67,100-103`；`packages/core/src/agent/background.ts:42,113-115`；`packages/core/src/agent/tools/subagent.ts:189-215` | 豁免语义是「进程死即灭、不需冷恢复」，但这里丢的是已完成产物，超出「运行态」的正当范围 |
| 9 | **cua-driver / MCP 截图默认对模型不可见**（`vision` 缺省 false），且 computer-use 只有单提供方、无真机验证；源码注释与已接线的 `tool-images.ts` 不一致 | `packages/core/src/agent/tool-images.ts:16-20,54-56`；`packages/core/src/agent/request-step.ts:157`；`packages/core/src/agent/assembly.ts:82-84`；`packages/core/src/computer-use/cua-driver.ts` | 桌面控制/截图的实际形态是「给模型一个文件路径」；能配但缺省不可用，且注释已陈旧 |
| 10 | **Skills 只有一个 provider 实现**，可插拔接缝从未被第二个实现验证；council / computer-use / guardian 只有 mock 测试 | `packages/cli/src/cli-shared.ts:255-257`、`packages/server/src/server.ts:1001-1010`；`packages/core/test/computer-use/cua-driver.test.ts`；`packages/core/test/agent/council-e2e.test.ts` | 契约的「加新来源只需实现接口」至今是未验证的声明；cua-driver 的真 SDK 从未跑通 |

荣誉提名（同类，严重度次一档）

- council 无任何 token/时长预算（其他编排原语都有）：`packages/core/src/agent/council/tools.ts:44-64`。
- escalation 无 TTL、无降档（「临时提升」实际是会话级永久）：`packages/core/src/agent/escalation.ts:12-28`。
- web_fetch 忽略响应 charset，且 htmlToText 把 `<pre>` 空白全折叠：`packages/core/src/net/fetch.ts:62`、`packages/core/src/net/html.ts:17`。
- read/grep 只支持 UTF-8：`packages/core/src/agent/tools/read-file.ts:65`、`packages/core/src/agent/tools/grep-glob.ts:225`。
- `repo_graph` 需先手工跑脚本建索引，且只支持 TypeScript：`packages/core/src/agent/tools/repo-graph.ts:35`；`packages/core/src/agent/code-graph.ts:76-79`。仓库自己把「是否真减少工作量」列为未核实：`TODO.md:109`。
- server.ts 单文件 3,955 行、路由迁移未完成：`packages/server/src/server.ts:1054-1056`、`:3526-3580`。
- MCP 只有 tools，无 resources/prompts/sampling/OAuth：`packages/core/src/mcp/http.ts:4-5`。

---

## 与「本仓自我认知」的一致性核对

本仓 `TODO.md`（4,748 行，27 个未勾选项 / 266 个已勾选项）与 `spec/`（90 份）已经记录了大部分上述缺口，且多数比外部审计更严格地自我判定。抽样核对：

| 我的发现 | 是否已被本仓记录 |
|---|---|
| 冒烟测试依赖模型自主性、不稳定 | 已记 `TODO.md:2720` |
| `repo_graph` 收益未核实 | 已记 `TODO.md:109` |
| goal 只有 3 个 operation（dsh 6 个） | 已记 `TODO.md:439` |
| escalation 只升不降 | 已记 `TODO.md:1328` |
| CI 缺失 | 已记 `TODO.md:1685`（用户决定撤，非疏漏） |
| 记忆有效性窗口 | 未找到（`spec/a4-memory.md` 反而列为已实现） |
| LLM 请求体缺 `max_tokens`/`stream_options` | 未找到 |
| workflow 无数据管道 | 未找到（spec 的 Out of Scope 只排除了条件/循环/嵌套/resume） |
| `session_search` 静默 50 文件截断 | 未找到 |
| `context: 'fork'` 诱饵参数 | 部分（`team/service.ts:104-107` 注释自认未实现，但工具 schema 仍暴露） |

结论：本仓的问题不是「不诚实」，而是 4 处「注释/spec 与实现脱节」的新缺口（上表「未找到」行），恰好都在用户/模型会误信的位置上。

---

## 未核实项（明确列出）

1. **codemap 图统计**（包数/符号数/边数）——工具不可用，未核实；本文用文件数/LOC 替代。
2. **真 key 冒烟是否通过**——`.env` 里有 `DALUO_LLM_API_KEY`，但我未执行 `npm run test:smoke`（会打真实模型、产生费用与副作用），因此「11 个冒烟当前全绿」未核实。
3. **cua-driver 真 SDK 能否跑通**——依赖 `@trycua/cua-driver` + macOS TCC 权限，未安装/未授权，未核实。
4. **Windows 路径/沙箱行为**——本机 macOS，`SANDBOX_CHAINS.win32 = []` 是读代码结论，未在 Windows 上核实。
5. **`bwrap` 真跑**——本机非 Linux，`sandbox-bwrap-real.test.ts` 被 skip（实测输出 `1 skipped`）。
6. **`docs/` 站点与 `spec/` 的逐条一致性**——只抽读了约 15 份 spec，未全量核对 90 份。
7. **`workspace.json`（115KB）与 `.scratch/`（46 目录）** 的内容未审计（前者疑为工具产物，后者为本地草稿区，非产品代码）。
