# G. 三家 coding agent 源码机制调研（Claude Code / Codex / opencode）

**调研对象**（本机源码，只读；未修改任何仓库）：
- `/Users/zhangzhi/Documents/myproject/claudecode` — Claude Code 泄露源码（2026-03-31 `.map` 泄露），TS/TSX 1902 文件 / **512,685 行**，Bun + Ink(React)
- `/Users/zhangzhi/Documents/myproject/codex` — OpenAI Codex CLI monorepo，Rust workspace（120+ crate）+ 少量 TS/Bazel，`codex-rs` 82MB
- `/Users/zhangzhi/Documents/myproject/opencode` — TS/Bun（Effect + Drizzle + SolidJS/Go-TUI），`packages/` 106MB

**对照组**：daluo（`/Users/zhangzhi/Documents/myproject/daluo`），`packages/core` 零运行时依赖，事件溯源 JSONL + fold。

**方法**：`find`/`wc` 摸包级规模 → `rg` 按维度定点命中 → `sed -n` 精读命中区。所有结论都带 `文件:行号`；推断性的地方明确标注「推断」。

**证据约定**：`文件:行号` 中行号按本机当前 checkout。规模数字为 `wc -l`（已剔除 `node_modules`；含测试，除特别说明）。

---

## 1. 三家模块地图

### 1.1 Claude Code（`claudecode/src`，512,685 行）

| 目录 | 文件 | 行数 | 职责 |
|---|---|---|---|
| `utils/` | 564 | 180,472 | 事实上的第二内核：会话存储、权限、shell、telemetry、pdf/图像、git、cron、swarm |
| `components/` | 389 | 81,546 | Ink/React 终端 UI 全量组件树 |
| `tools/` | 184 | 50,828 | ~40 个工具实现（Bash 一个目录就 10,894 行） |
| `services/` | 130 | 53,680 | 压缩、API 客户端、MCP、SessionMemory、analytics、plugins |
| `commands/` | 189 | 26,428 | ~50 个 slash 命令 |
| `hooks/` | 104 | 19,204 | React hooks（UI 层） |
| `bridge/` | 31 | 12,613 | IDE（VS Code / JetBrains）桥 |
| `skills/` | 20 | 4,066 | 内置 skill（含 `batch.ts` 并行批处理编排） |
| `memdir/` | 8 | 1,736 | 持久记忆目录 + 记忆新鲜度 |
| `coordinator/` | 1 | 369 | 多 agent 协调模式 |
| `state/` `types/` | 6/11 | 1,190/3,446 | bootstrap 全局状态、类型 |

**最有价值的机制**
1. **缓存编辑式微压缩（cache-editing microcompact）** `services/compact/microCompact.ts:305` — 不修改本地消息内容，只在 API 层插入 `cache_edits{type:'delete', cache_reference}` 删掉旧工具结果，从而**在压缩的同时保住服务端前缀缓存**；`services/api/claude.ts:3127-3202` 负责把 pinned edits 重插回原位置、给缓存前缀内的 `tool_result` 打 `cache_reference`。
2. **缓存断裂归因矩阵** `services/api/promptCacheBreakDetection.ts:30-70` — 逐项 hash（system / tools / cache_control / 每个工具的 schema / betas / effort / extraBody）并对上一次请求做 diff，落盘 `cache-break-<rand>.diff` 到 temp 目录，把「为什么这次没命中」变成可诊断数据。
3. **压缩熔断 + 预留水位的实测调参** `services/compact/autoCompact.ts:30,62,70` — 摘要输出预留 20k token（依据 p99.99 = 17,387），阈值 = effective − 13k，连续失败 3 次即熔断（注释给了 BQ 数据：1,279 个会话曾连续失败 50+ 次，最多 3,272 次，浪费 ~250K API 调用/天）。
4. **压缩后「谁重新注入、谁不重新注入」的完整矩阵** `services/compact/postCompactCleanup.ts:35-77`（并给出「故意不重置 skill 列表」的理由：重注 ~4K token 纯属 cache_creation）。
5. **大工具结果的落盘 + 预览 + 幂等写** `utils/toolResultStorage.ts:109,141,189` — 2,000 字节预览 + `<persisted-output>` 包装；用 `flag:'wx'` 避免 microcompact 回放时反复重写同一文件（顺带消掉 stat-then-write 竞态）。

### 1.2 Codex（`codex-rs`，Rust）

| crate | 行数 | 职责 |
|---|---|---|
| `tui` | 264,090 | ratatui 终端 UI（含 diff 渲染、pets、history cell） |
| `core` | 215,301 | 会话/回合/工具/压缩/沙箱编排/guardian |
| `app-server` | 52,370 | JSON-RPC 服务端（IDE / 多端集成） |
| `core-plugins` | 45,560 | 插件与热加载 |
| `exec-server` | 39,843 | 远程执行服务（含 PTY 与代理） |
| `app-server-protocol` | 34,111 | 协议与 schema（IDE 契约） |
| `thread-store` / `state` | 32,100 / 23,043 | 线程存储（SQLite）与状态库 |
| `config` / `protocol` / `cli` | 26,296 / 28,730 / 27,623 | 配置、协议、CLI |
| `hooks` | 15,503 | 外部钩子引擎（**兼容 Claude Code hooks**） |
| `rollout` | 15,395 | JSONL 事件持久化 + 反向扫描 + 压缩 |
| `sandboxing`/`linux-sandbox`/`windows-sandbox-rs` | 9,343 / 7,527 / 23,482 | seatbelt / bwrap+landlock / Windows 沙箱 |
| `apply-patch` | 5,106 | 结构化补丁解析与应用（含模糊寻址） |
| `execpolicy` | — | Starlark 命令策略引擎 |
| `otel` / `memories` / `rollout-trace` | 5,171 / 5,146 / 13,282 | 可观测性 / 记忆 / 推理追踪 |

**最有价值的机制**
1. **`apply_patch` 的四级降级寻址** `apply-patch/src/seek_sequence.rs:29-46,49-80,105-120` — 精确 → 忽略行尾空白 → 两侧 trim → Unicode 标点归一（仿 `git apply` 的模糊语义），且 `pattern` 比输入长时提前 `None`（注释记录 2025-04-12 修掉的越界 panic）。
2. **Starlark 命令策略引擎** `execpolicy/README.md` — `prefix_rule(pattern=…, decision=allow|prompt|forbidden, justification=…, match=…, not_match=…)`，`match/not_match` 在**载入时当单元测试校验**，`justification` 会出现在审批提示与拒绝消息里。
3. **中间截断（头+尾保留）** `utils/output-truncation/src/lib.rs:14-24` — 截断自带证据头 `Warning: truncated output (original token count: N) / Total output lines: M`；`FunctionCallOutputContentItem` 逐个字符/图片占预算，超预算的文本项才被截断而图片/音频项原样保留（`utils/output-truncation/src/lib.rs:111-170`）。
4. **审批缓存命令规范化** `core/src/command_canonicalization.rs:11-45` — 把 `/bin/bash -lc` 与 `bash -lc` 归一，把复杂脚本替换成哨兵前缀 + 原文，使审批决策稳定命中缓存。
5. **续跑/降级/熔断的重试栈** `core/src/responses_retry.rs:60-120` — 连接失败无限重试（指数退避 + 通知 UI「Reconnecting… waiting for network」）、重试耗尽后自动 **WebSocket → HTTPS** 降级并重置计数；`core/src/util.rs:backoff` 带 0.9–1.1 jitter。

### 1.3 opencode（`packages/`）

| 包 | 行数 | 职责 |
|---|---|---|
| `app` | 84,273 | 桌面/Web 应用（SolidJS） |
| `opencode` | 80,969 | 主实现：session / tool / permission / provider / server / acp / plugin |
| `core` | 33,061 | 领域核心：SQLite(Drizzle) 存储、snapshot、models.dev、instruction-context、tool-output-store |
| `sdk` | 30,311 | 生成式 SDK（OpenAPI → Promise/Effect 双 emitter） |
| `tui` | 27,053 | 终端 UI（TS，独立打包） |
| `ui` / `session-ui` | 23,594 / 17,455 | 组件库与会话视图 |
| `stats` | 13,927 | 用量/成本统计 |
| `llm` | 10,578 | 多协议 provider 适配层 + 缓存策略 + 错误归类 |
| `web` / `desktop` | 6,950 / 5,922 | 站点与桌面壳 |
| `codemode` | 6,436 | JS 沙箱「代码模式」 |
| `schema`/`protocol`/`plugin` | 3,396 / 1,591 / 1,659 | 公共 schema、HTTP 协议、插件 |

**最有价值的机制**
1. **Edit 的 Replacer 级联 + 相似度兜底** `opencode/src/tool/edit.ts:217-246`（阈值 0.65）+ `:244-520`（Simple → LineTrimmed → BlockAnchor(Levenshtein) → WhitespaceNormalized → IndentationFlexible → EscapeNormalized）。
2. **压缩后保留「尾巴」并把边界编码进消息** `opencode/src/session/compaction.ts:82,193`（`preserve_recent_tokens` / `tail_turns`，默认 ≈ usable 的 25%）+ `opencode/src/session/message-v2.ts:545-585`（`tail_start_id` 让重放时能正确拼回 `[compaction, summary, …tail…]`）。
3. **影子 git 快照系统** `core/src/snapshot.ts:97-140` — 在 `global.data/snapshot/<projectId>/<hash(worktree)>` 建**独立 bare 仓库**（`seed: source` 复用自己的对象），只快照 Location 范围内的 scoped 路径、未跟踪文件超 **2MB** 不入快照，支持 `files/diff/preview/restore/checkout` 做选择性回滚。
4. **Provider 溢出/错误的工程化识别** `llm/src/provider-error.ts:3-25`（19 条 context-overflow 正则 + `400/413 (no body)` 特例）+ `opencode/src/session/retry.ts:33-64`（`retry-after-ms` / `retry-after` 秒 / HTTP-date 三种格式）。
5. **Context Epoch 模型** `CONTEXT.md:1-35` — 把「System Context 的不可变缓存基线（Baseline）」与其后的「Mid-Conversation System Message（增量更新）」分离，并规定只在 **Safe Provider-Turn Boundary** 懒采样、同一边界多变更加载成一条消息、基线与快照原子推进。

---

## 2. 「daluo 没有的机制」清单（40 条，按影响排序；A–G 分组）

> 只列 daluo 当前**没有对应实现**的机制（已核对 `packages/core/src`：无 `cache_control`、无 worktree、无外部 hooks、无 rewind/checkpoint、无 otel/trace）。

**A. 上下文工程（最高影响）**

1. **缓存编辑式删除（cache_edits：删旧工具结果而不使前缀失效）** — 解决「压缩 = 缓存全废」的核心成本问题。daluo 只在摘要路径复用暖前缀（`session/compact-prompt.ts:1-20` 已实测 67%/98.6% 命中），但没有「在不改本地消息的前提下让服务端丢弃旧 tool_result」这一档。
   `claudecode/src/services/compact/microCompact.ts:305`、`claudecode/src/services/api/claude.ts:3053,3127-3202`
2. **显式缓存断点策略 + 断点数量论证** — 整条请求只放 **一个** message 级 `cache_control` 标记（并给出 KV 页驱逐层面的理由：放两个会让倒数第二个位置的 local attention 页多活一轮，而那个位置永远不会被续写）；fire-and-forget fork 时把标记前移到倒数第二条消息以做「no-op merge」。daluo 无任何断点控制。`claudecode/src/services/api/claude.ts:3063-3100`
   另：opencode 的默认 `auto` 断点位置（最后一个 tool / 最后一个 system part / 最新 user 消息）+「哪些协议根本不认内联 cache 标记就跳过」`opencode/packages/llm/src/cache-policy.ts:13-40`
3. **缓存断裂归因** — 把「这次为什么没命中」拆成逐字段 hash diff 并可落盘复盘。`claudecode/src/services/api/promptCacheBreakDetection.ts:30-70`
4. **确定性上下文分片 + 只重渲染变化项** — Codx 的 world_state：每个 section 有快照，`render_diff` 只把变化的 section 作为新 context 片段插入历史，稳定前缀不动。`codex/codex-rs/core/src/context/world_state/mod.rs:405`、同目录 35 个 section 模块
5. **压缩后「谁要重新注入」的显式清单** — daluo 的 compaction 只有 summary + keepMessages，没有「项目文档/计划/最近读改的文件/已激活 skill 正文/后台任务」的逐项重注与上限策略。`claudecode/src/services/compact/postCompactCleanup.ts:35-77`
6. **压缩触发的熔断与抖动** — 连续失败熔断（防止在不可恢复的超限上反复烧钱）。`claudecode/src/services/compact/autoCompact.ts:70`
7. **token 预算的来源分级（provider 实测 usage > 估算）与 reserve 模型** — opencode 用 `model.limit.input − min(20k, maxOutput)` 判定溢出，并且只信 provider 回的 `tokens.{input,output,cache.read,cache.write}`。`opencode/packages/opencode/src/session/overflow.ts:9-33`
8. **模型目录（models.dev）带入的上下文窗/成本/能力元数据** — daluo 靠 `DALUO_LLM_*` 手工配置，无 catalog（也就无法按模型差异化定预算、按 tier 计费）。`opencode/packages/core/src/models-dev.ts:1-40`

**B. 工具面**

9. **`apply_patch` 这类结构化补丁工具 + 多级模糊寻址** — daluo 只有 `edit`/`multiedit`（`agent/tools/edit-core.ts` 39 行，精确匹配），缺：行级 seek（trim/rstrip/Unicode 归一）、无锚点相似度兜底、EOF 优先匹配、`@@` 上下文定位。`codex/codex-rs/apply-patch/src/seek_sequence.rs:29-120`、`opencode/packages/opencode/src/tool/edit.ts:217-520`
10. **工具结果「中段截断」与截断自证** — daluo 的 `tool-result-budget.ts` 是「头截断 + 落盘 + 预览」，缺 head+tail（日志类场景尾部才是关键）、缺把「原始 token 数/总行数」写进结果。`codex/codex-rs/utils/output-truncation/src/lib.rs:14-24`
11. **两级预算（每结果 + 每消息聚合）+ 空结果占位** — daluo 的预算只有「单结果 + 每批」两档（`tool-result-budget.ts`），但缺少：① 系统级硬顶与工具声明取 min 的显式规则（`DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000` / `MAX_TOOL_RESULT_TOKENS = 100_000` / 单消息聚合 `200_000`，且注释说明「防止 10 个并行工具各 40K = 400K」）；② **空工具结果必须注入占位符**——否则 prompt 尾部出现空的 `</function_results>` 会让某些模型匹配到 `\n\nHuman:` 停序列、整回合零输出（inc-4586，注释里点名了受害模型的症状）。`claudecode/src/constants/toolLimits.ts:1-45`、`claudecode/src/utils/toolResultStorage.ts:246-256,270-285`
12. **超时自动转后台（而非杀进程）** — 超时后把 task id + 输出文件路径回写，模型可继续；且有独立的「assistant 模式阻塞预算 15s」。`claudecode/src/tools/BashTool/BashTool.tsx:57,610`
13. **Shell 快照（跨命令保留 alias/函数/export/setopt，且 state 与环境分离）** — daluo 的 bash 每次独立进程，`cd`/env 不延续。`codex/codex-rs/shell-command/src/shell_snapshot.rs:14-31,40-90`
14. **命令语义表（退出码不是布尔）** — `grep` exit 1 = 「无匹配」而非失败；daluo 只有 `killed (timeout)` 之类的粗判。`claudecode/src/tools/BashTool/commandSemantics.ts:1-40`
15. **Read 的图片/PDF/Notebook 原生支持** — daluo 的图片只支持「工具回传的 image（`agent/tool-images.ts`）」，Read 一个 png/pdf 不行。`claudecode/src/tools/FileReadTool/FileReadTool.ts:187-340`、`opencode/packages/opencode/src/tool/read.ts`
16. **阅读上限的「抛错 vs 截断」实测取舍** — 同一维度上两家都做了度量记录。`claudecode/src/tools/FileReadTool/limits.ts:1-14`
17. **代码模式（模型写一段 JS 代替 N 次工具调用，V8/JS 沙箱 + 资源预算）** — daluo 无。`codex/codex-rs/code-mode-runtime/src/v8_init.rs`、`opencode/packages/codemode/src/codemode.ts:20-40`

**C. 权限 / 沙箱 / 审批**

18. **命令策略的语言化（规则文件 + 载入期自测 + 拒绝理由随规则走）** — daluo 的 bash 规则 DSL 有 prefix/正则匹配，但没有 `justification` 随规则传播、没有「规则自带 match/not_match 当单测」、没有 `host_executable` 这类「同名二进制路径白名单」。`codex/codex-rs/execpolicy/README.md`
19. **审批决策缓存 + 重试来源标记** — 按「序列化后的调用」缓存 ReviewDecision，重试时带 `retry_reason` 以免重问。`codex/codex-rs/core/src/tools/approvals.rs:63,488-501`
20. **规则遮蔽检测（unreachable rule）与拒绝熔断** — 「你这条 allow 永远不会生效，因为被 ask/deny 盖住了」+ 连续/累计拒绝到阈值就退回询问。`claudecode/src/utils/permissions/shadowedRuleDetection.ts:1-40`、`claudecode/src/utils/permissions/denialTracking.ts:12-15`
21. **命令前缀推导（用于规则匹配与审批缓存）** — fig spec 驱动的「命令 + 子命令」深度推导（`git -C /repo status --short` → `git status`）+ 覆盖表。`claudecode/src/utils/shell/specPrefix.ts:1-45`、`codex/codex-rs/core/src/command_canonicalization.rs:11-45`
22. **网络出口策略与「首次访问某域」的规则化** — 独立 network-proxy crate + 网络审批决策 + 把批准过的域名存成规则重新注入上下文。`codex/codex-rs/network-proxy/`、`core/src/network_policy_decision.rs`、`core/src/context/network_rule_saved.rs`
23. **OS 沙箱策略的「文件化 + 最小权限投影」** — seatbelt 策略拆成 base / network / preferences / read-only-platform-defaults 四份 `.sbpl`，并有 `policy_transforms` 做权限投影与能力探测回退。daluo 有 seatbelt/bwrap 但是否支持这种分层与网络单独成策略需对照。`codex/codex-rs/sandboxing/src/seatbelt*.sbpl`、`sandboxing/src/policy_transforms.rs`

**D. 会话与持久化**

24. **文件状态快照 / rewind** — 「回到某个回合的文件状态」在两家都是一等公民（独立影子 git 仓库 / checkpoint + 100 个快照保留）。daluo 只有 session fork（对话分支），没有文件态回滚。`opencode/packages/core/src/snapshot.ts:97-140`、`claudecode/src/utils/fileHistory.ts`
25. **resume 一致性自检** — 用流里 checkpoint 的 `messageCount` 与重建链上位置比对，检测「链被截断」。`claudecode/src/utils/sessionStorage.ts:2224-2245`
26. **跨项目 / 跨 worktree resume** — 识别「同一仓库的另一个 worktree」→ 直接续；不同项目 → 生成 `cd` 命令提示。`claudecode/src/utils/crossProjectResume.ts:30-45`
27. **反向 JSONL 扫描器（从文件尾读最后 N 条记录）** — 大 rollout 文件不需要全量加载即可取尾部状态；对「事件溯源 JSONL」的 daluo 直接可用。`codex/codex-rs/rollout/src/reverse_jsonl_scanner.rs:19-40`
28. **结构化存储（SQLite + 事件序列 + 索引）与 JSONL 双轨** — 热路径查询走 SQLite（`event_sequence(aggregate_id, seq)` 唯一索引），JSONL 保留审计。daluo 的 fold 是全量重放。`opencode/packages/core/src/event/sql.ts`、`codex/codex-rs/thread-store/`

**E. 子代理 / 编排**

29. **子代理上下文传播粒度（fork_turns = none/all/N）+ 子代理会话可续跑** — daluo 的 subagent 是「全新上下文 + 任务文本」的黑盒。`codex/codex-rs/core/src/session/multi_agents.rs:24-40`、`core/src/tools/handlers/multi_agents_spec.rs:636`、`opencode/packages/opencode/src/tool/task.ts:56-62`（`task_id` 续跑同一子会话）
30. **worktree 隔离作为子代理的一等参数** — `isolation: "worktree"` 自动建临时 worktree，并在结束后回传 worktree 路径。`claudecode/src/tools/AgentTool/AgentTool.tsx:99,582`

**F. 模型与 provider 工程化**

31. **多协议适配层** — Anthropic Messages / Bedrock Converse / Gemini / OpenAI Chat / OpenAI Responses 五种 wire protocol 各自独立编码器；daluo 只有 OpenAI 兼容一种。`opencode/packages/llm/src/protocols/`
32. **传输层降级（WebSocket → HTTPS）与连接级无限重试** — `codex/codex-rs/core/src/responses_retry.rs:60-120`
33. **类型化 API 错误分类**（ContextWindowExceeded / QuotaExceeded / Retryable{delay} / RateLimitExceeded{delay} / ServerOverloaded / CyberPolicy / Misalignment）— daluo 的 retry 只看 HTTP 状态。`codex/codex-rs/codex-api/src/error.rs:9-45`
34. **本地模型发现（LM Studio 自动枚举）与 ChatGPT 订阅态登录 + keyring 存储** — `codex/codex-rs/lmstudio/src/client.rs`、`chatgpt/`、`login/`、`keyring-store/`

**G. 非交互 / CI / 集成 / 可观测性**

35. **非交互 NDJSON 流的输出卫生守卫** — 包 `process.stdout.write`，非 JSON 行分流到 stderr 并打 `[stdout-guard]`，防止依赖库的 `console.log` 打断 SDK 客户端解析。`claudecode/src/utils/streamJsonStdoutGuard.ts:8-45`
36. **外部钩子（PreToolUse/PostToolUse/PreCompact/SessionStart/UserPromptSubmit/Stop/SubagentStop）** — 可 `updated_input` 改写工具入参、可 `block` 阻止、追加上下文超限自动落盘。daluo 的 hooks 是进程内 cordis 决策点，无法接外部脚本/第三方工具。`codex/codex-rs/hooks/src/lib.rs:24-34`、`hooks/src/events/pre_tool_use.rs:18-45`、`hooks/src/output_spill.rs:14`
37. **IDE 契约层（JSON-RPC app-server + 桥 + ACP）** — 34k 行的协议 crate 与生成式客户端。`codex/codex-rs/app-server-protocol/`、`claudecode/src/bridge/`、`opencode/packages/opencode/src/acp/`
38. **可观测性栈（OTEL traces/metrics + 会话级 telemetry metadata）** — daluo 无任何 trace/metric 出口。`codex/codex-rs/otel/`、`claudecode/src/utils/telemetry/`
39. **Unicode 隐藏字符注入清洗（NFKC + 剥离 Cf/Co/Cn + 已知区间）** — 针对 MCP/工具回传的 ASCII Smuggling。`claudecode/src/utils/sanitization.ts:25-60`
40. **中断语义显式化** — 中断后给模型的明确交代（「上一回合是被人为打断的，后台进程可能还在跑，工具可能只执行了一半」）。`codex/codex-rs/core/src/context/turn_aborted.rs:10-11`

---

## 3. 「细节做到位」样本（23 处）

> 挑的都是**边界/异常/并发/成本/体验**上多想了一步的代码，不是「功能清单」。

1. **用一次实验数据把一个看似合理的改动回滚** — Read 工具的 `maxSizeBytes` 卡的是「整文件大小」而非「返回切片」，注释明确记录：曾试过「显式 limit 时改成截断」，工具报错率下降但平均 token 上升（报错路径只产 ~100 字节 error tool-result，截断路径按上限产 ~25K token 内容），于是回滚。`claudecode/src/tools/FileReadTool/limits.ts:1-14`
2. **压缩熔断的量化依据** — `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3` 旁边直接写了 BQ 查询日期与影响面（1,279 个会话连续失败 50+，最多 3,272 次，~250K 次无效 API 调用/天）。`claudecode/src/services/compact/autoCompact.ts:66-70`
3. **幂等落盘消掉 TOCTOU 竞态** — 工具结果落盘用 `writeFile(..., {flag:'wx'})`，靠 EEXIST 判定「上一轮已写过」，注释点明动机是 microcompact 回放会重复触发，并说明为什么不用 stat-then-write。`claudecode/src/utils/toolResultStorage.ts:135-150`
4. **超时不是失败，而是转后台** — 结果里回写「超时已转后台 + task id + 输出文件绝对路径 + 通知机制」，并附带一句「assistant 模式下请改用子代理」。`claudecode/src/tools/BashTool/BashTool.tsx:57,600-612`
5. **原子写 + 权限继承 + 失败回落可观测** — `tmp.<pid>.<ts>` 写入 → 单次 stat 复用 → rename（POSIX 原子）→ 失败则退回非原子写并打 `tengu_atomic_write_error` 事件。`claudecode/src/utils/file.ts:385-474`
6. **引号规范化匹配 + 反向应用到 new_string** — 若 `old_string` 只在「弯引号归一后」命中，就把同样的书写风格套回 `new_string`（开闭引号按前导空白启发式判断），保排版不被打乱。`claudecode/src/tools/FileEditTool/utils.ts:71-96,100-140`
7. **「缓存已冷就别做缓存编辑」的短路顺序** — 时间驱动微压缩先跑并直接 return：间隔超阈值说明服务端缓存必然过期，此时全前缀反正要重写，于是干脆清掉旧工具结果让重写更短；同时跳过 cache-edits 路径（它假设缓存是热的）。`claudecode/src/services/compact/microCompact.ts:255-285`
8. **NDJSON 输出卫生守卫** — 兜住 `process.stdout.write`：按行缓冲，能 `JSON.parse` 的转发，不能的转到 stderr 并打 `[stdout-guard]`，让 SDK 客户端的逐行解析永不被依赖库的日志打断。`claudecode/src/utils/streamJsonStdoutGuard.ts:8-60`
9. **「为什么这次缓存没命中」的取证** — 为每次请求保存 system/tools/cache_control/每个工具 schema/betas/effort/extraBody 的 hash 与工具名列表，diff 出「哪个工具的 description 变了」，并把 diff 落盘成文件供事后分析。`claudecode/src/services/api/promptCacheBreakDetection.ts:30-70`
10. **模糊寻址的最末一档是 Unicode 标点归一** — 精确→rstrip→trim 都不中时，把 en/em dash、弯引号、NBSP 等三十余个码点归一到 ASCII 再比一次，注释直接说明这是对齐 `git apply` 的模糊行为；另有一处防御：pattern 比输入长时提前返回（写明修的是 2025-04-12 的 panic）。`codex/codex-rs/apply-patch/src/seek_sequence.rs:29-46,100-125`
11. **截断必须自证** — 截断后的内容自带 `Warning: truncated output (original token count: N) / Total output lines: M`，让模型知道自己丢了什么、丢了多少。`codex/codex-rs/utils/output-truncation/src/lib.rs:14-24`
12. **对称 head/tail 缓冲与「省略了多少」** — 输出缓冲容量对半分给头与尾，中间丢弃并记账 `omitted_bytes`，尾部用 `VecDeque` 保证 drop 最老的；`total_bytes()` 可还原真实输出量。`codex/codex-rs/core/src/unified_exec/head_tail_buffer.rs:3-45`
13. **diff 计算有超时，超时就降级** — turn diff 计算 100ms 上限，超时退回「粗粒度但内容精确」的 diff，宁可结果粗糙也不拖住工具完成。`codex/codex-rs/core/src/turn_diff_tracker.rs:16-18`
14. **hook 追加上下文超预算自动落盘** — 钩子回给模型的 additional context 默认 2,500 token 上限，超了就写进 `hook_outputs/` 并只回填引用，避免一个话痨钩子顶掉上下文。`codex/codex-rs/hooks/src/output_spill.rs:14-40`
15. **审批缓存的规范化与「复杂脚本保守处理」** — `bash -lc 'simple cmd'` 会被还原成 token 序列以稳定命中审批缓存；但无法安全还原的复杂脚本改用哨兵前缀 + 原文，宁可缓存不命中也不误判。`codex/codex-rs/core/src/command_canonicalization.rs:11-45`
16. **传输降级后重置计数** — WebSocket 重试到上限时切 HTTPS 并把 `retries` 归零重新计；发布版隐藏第一次 WS 重试通知以免刷屏，debug 版保留全量可见。`codex/codex-rs/core/src/responses_retry.rs:96-130`
17. **压缩后保留的「尾巴」是显式可寻址的** — 用 `tail_start_id` 记录尾巴起点，重放/续跑时按 `[compaction, summary, …tail…]` 重排，甚至处理「尾巴早于压缩点」这种倒挂情况；工具输出在压缩时也会被替换成 `[Tool output truncated for compaction: omitted N chars]`。`opencode/packages/opencode/src/session/message-v2.ts:545-585`、同文件 `:48-52`
18. **快照的「影子仓库 + 范围 + 体积上限」三重约束** — 快照仓库独立于用户仓库（`seed` 复用对象），只快照 Location 范围内的 scoped 路径，未跟踪文件 > 2MB 不入快照；`restore` 时逐路径校验不会逃出项目根。`opencode/packages/core/src/snapshot.ts:97-140,175-190`
19. **重试延迟尊重服务端** — `retry-after-ms`、`retry-after`（秒）、`retry-after`（HTTP date）三种形态都解析；有 header 就听服务端（上限 32 位整数），没有才用 2s×2^n 且 30s 封顶。`opencode/packages/opencode/src/session/retry.ts:33-64`
20. **上下文溢出的多形态识别** — 19 条正则覆盖各家措辞（`prompt is too long` / `exceeds the available context size` / `model_context_window_exceeded` …），外加「400/413 且空 body」的特例；判定为溢出则**不重试**（重试无意义，应先压缩）。`opencode/packages/llm/src/provider-error.ts:3-35`
21. **把「模型会踩的坑」写进 harness 常量** — 空工具结果注入 `(toolName completed with no output)`：注释完整记录了触发条件（空 tool_result 位于 prompt 尾部）、机制（服务端不插 `\n\nAssistant:` 标记，裸 `</function_results>\n\n` 被模式匹配成回合边界）、受害模型（capybara）与症状（零输出结束回合），并列举了会合法产生空结果的工具（静默成功的 shell、返回 `content:[]` 的 MCP、REPL 表达式）。`claudecode/src/utils/toolResultStorage.ts:266-284`
22. **并发可观测性下的原子性论证** — 工具结果替换状态里有一条注释专门论证：被选中的 id 必须在 `await` **之后**与 `replacements.set` 成对写入 `seenIds`，否则「一旦子代理共享该状态」，并发读者会看到 X∈seenIds 但 X∉replacements，把 X 误判为 frozen 而发全量内容，而主线程发的是预览 —— 直接造成缓存 miss。`claudecode/src/utils/toolResultStorage.ts:826-836`
23. **每消息聚合预算与「按最大块优先替换」** — 一个 user 消息里所有 tool_result 的字符总量超 200k 时，从最大的块开始替换成预览直到落回预算内，且**逐消息独立评估**（上一回合的 150K 与这一回合的 150K 互不影响）。`claudecode/src/utils/toolResultStorage.ts:780-845`、`claudecode/src/constants/toolLimits.ts:33-45`

---

## 4. 它们明确「不做」的事（与理由）

**opencode**
- **不做 OS 沙箱**：「OpenCode does **not** sandbox the agent. The permission system exists as a **UX feature**…it is not designed to provide security isolation. If you need true isolation, run OpenCode inside a Docker container or VM.」并给出 out-of-scope 表（sandbox escape / MCP 行为 / 恶意配置文件都不算漏洞）。`opencode/SECURITY.md:17-33`
- **拒绝接收 AI 生成的安全报告**（人力不足，直接封禁）。`opencode/SECURITY.md:5-8`
- **生成的流式客户端不做自动重连**：「Neither generated streaming runtime automatically reconnects after disconnection…durable sequence-based resume remains explicit composition above the generated client.」`opencode/CONTEXT.md:156`
- **`events.subscribe()` 不自动重连、不保证重放**：断连期间漏掉的事件无法补，消费者必须自己刷新权威状态再重订。`opencode/CONTEXT.md:169`
- **不暴露跨实例的全局事件聚合**：未来的跨实例管理流「requires a separately designed API」。`opencode/CONTEXT.md:168`
- **Promise 版 SDK 不做运行时结构校验**：「it does not perform runtime structural validation…Standalone validator generation remains an optional future emitter policy.」`opencode/CONTEXT.md:150`
- **provider 原生执行的工具结果不受通用输出预算约束**：因为「some providers require exact structured round-trip payloads」，只能靠 provider-aware pruning/compaction 处理。`opencode/CONTEXT.md:199`
- **`Session Drain` 故意没有持久身份**：「A Session Drain is process-local coordination rather than a durable domain entity. Durable recovery must reason from prompts, projected history, provider attempts, and tool state rather than inventing an enclosing execution identity.」`opencode/CONTEXT.md:104`
- **`sessions.context()` 只返回对话消息，不返回完整 provider 请求上下文**（把「是否要暴露完整上下文」列为 open question）。`opencode/CONTEXT.md:178`
- **嵌套项目指令发现「成功读取后再发现」是 follow-up**（明确挂账而不是假装支持）。`opencode/CONTEXT.md:116`

**Claude Code**
- **不让工具自动破坏缓存**：会破坏 prompt cache 的 system prompt section 必须走 `DANGEROUS_uncachedSystemPromptSection(name, compute, reason)`，把「必须给理由」变成 API 约定。`claudecode/src/constants/systemPromptSections.ts:23-36`
- **不重注 skill 列表**：压缩后重注 `skill_listing`（~4K token）是「pure cache_creation」，而模型仍有 SkillTool schema、已用过的 skill 正文也已保留，所以显式不重置。`claudecode/src/services/compact/postCompactCleanup.ts:70-74`
- **不把 async hook 放后台**：`We deliberately do NOT call shellCommand.background() here, because it calls taskOutput.spillToDisk() which breaks in-memory stdout/stderr capture.` `claudecode/src/utils/hooks.ts:205-215`
- **只读命令白名单里一批参数被「因安全」永久排除**：`-x/--exec`、`-S`（从 stdin 读能力名）、`-F/--filter`、`-exec-batch` 等，每条都写了具体原因。`claudecode/src/tools/BashTool/readOnlyValidation.ts:53,971,1050,1130`
- **WebFetch 的预批准域名不进入沙箱网络白名单**：注释写明「These preapproved domains are ONLY for WebFetch (GET requests only)…POST/uploads could enable data exfiltration」，并要求有测试守护这条边界。`claudecode/src/tools/WebFetchTool/preapproved.ts:2-11`
- **跨域重定向一律不自动跟随**：检测到重定向到别的 host 就返回错误并给出「请用这些参数重新发起」的指令，把「是否信任新域」交回给权限系统。`claudecode/src/tools/WebFetchTool/WebFetchTool.ts:216-236`
- **不在会话中途改缓存 TTL**：1h 缓存资格在 bootstrap 里 latch，明确为「prevents mid-session overage flips from changing the cache_control TTL, which would bust the server-side prompt cache (~20K tokens per flip)」。`claudecode/src/services/api/claude.ts:403-408`
- **不做 REPL 读/搜结果的折叠**（`isCollapsible: false`，与其它工具刻意不一致）。`claudecode/src/utils/collapseReadSearch.ts:709`

**Codex**
- **阶段性功能边界写在文档里**：execpolicy「This release covers the **prefix-rule subset** of the execpolicy language…a richer language will follow.」`codex/codex-rs/execpolicy/README.md:6`
- **`removed`/`legacy` 显式提示而不是静默兼容**：`context/legacy_apply_patch_exec_command_warning.rs`、`context/legacy_model_mismatch_warning.rs`、`context/legacy_unified_exec_process_limit_warning.rs` —— 用上下文注入告诉模型「你用的是旧路径」，而不是让它蒙着跑。
- **review 线程一律关掉联网与看图**：`disable(Feature::WebSearchRequest)`、`WebSearchCached`、`Goals`，并且 `WebSearchMode::Disabled`「regardless of global settings」。`codex/codex-rs/core/src/session/review.rs:24-30`
- **代码里的自我怀疑被保留**：`assess_patch_safety` 的 `UnlessTrusted` 分支直接写着 `TODO(ragona): I'm not sure this is actually correct?`；`seek_sequence` 注释记录历史 panic 与修复日期。`codex/codex-rs/core/src/safety.rs:44-49`
- **Cmd 不支持 shell snapshot**：「Command Prompt does not expose the POSIX or PowerShell state required by this representation and therefore does not support snapshots.」（能力不足时返回 `None`，而不是给个半残快照）`codex/codex-rs/shell-command/src/shell_snapshot.rs:12-16`

---

## 附：对 daluo 的三条可执行建议（基于上述证据）

1. **先补「缓存编辑 + 断点策略」**：daluo 已有暖前缀摘要实测（`session/compact-prompt.ts`），加一层「旧 tool_result 只在 API 层删除」与「断点位置按 skipCacheWrite 前移」的成本最低、收益最大（对应 1/2/3 号机制）。
2. **把 `edit` 升级为多级匹配，并新增 `apply_patch`**：`agent/tools/edit-core.ts` 39 行的精确匹配是当前最容易触发失败重试的点；可直接借鉴 `seek_sequence.rs` 的四级降级 + opencode 的 Replacer 顺序（先 trim/缩进/转义，最后才相似度兜底）。
3. **把「文件态快照/rewind」补上**：daluo 的 JSONL 事件溯源 + fold 已经天然有「对话时间线」，但缺「文件时间线」；opencode 的影子 git 仓库方案（独立目录 + scoped 路径 + 2MB 上限 + 选择性 restore）与 daluo 的零依赖约束兼容（只需 git CLI）。
