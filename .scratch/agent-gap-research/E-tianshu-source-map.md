# Tianshu-harness（天枢）源码全能力地图

> 对象：`/Users/zhangzhi/Documents/myproject/Tianshu-harness`，`tianshu-tui@3.13.0`（CLI 名 `rivet`）
> 规模：`src/` 2479 个 TS 文件 / 52 万行；非测试 1095 文件 / 261,391 行
> 对比基线：daluo（`packages/{core,server,cli,cordis,cosmokit}`，207 非测试文件 / 4 万行）
> 方法：`rg` / `find` / `wc` / `sed -n` 直读，**只读**，未修改任一侧仓库。
> 口径：所有行号为 2026-09-21 工作区快照实测值；非测试文件计数一律排除 `*.test.ts`。

---

## 0. 阅读结论摘要（先看这 8 条）

1. 天枢不是"一个 agent 循环 + 一堆工具"，而是一台**认知状态机**：`agent/` 单目录 463 文件 / 102,110 行，占全仓非测试代码 39%。
2. 它的真正护城河不在功能数量，而在**前缀缓存经济学**与**失败路径的可观测性**——`cache/`(1,437) + `compact/`(2,439) + `api/error-classifier` 三者构成一条"省钱—不丢信息—不误判"的闭环。
3. 它有**自我承认的技术债账本**（`scripts/source-budgets.manifest.json`，redline 800 行，52 个点名巨石），这既是工程纪律也是结构痛点的自证。
4. `agent/hooks/` 有 **75 个运行时 hook 模块**，经 `create-runtime-hooks.ts` 五阶段条件装配，默认会话激活 ~18+。
5. 它的失败路径代码密度异常高：超时分层、静默判死、watchdog 配额、abort 收尾、假绿检测、孤儿工具调用修复——这是最值得抄的部分。
6. 它的"多实现"问题真实存在：文件锁至少 4 套，plan 概念散在 `src/plan/` + `agent/plan-*.ts` 共 15 个模块，bandit/gate/shadow 类模块 27 个。
7. 它的注释是资产：几乎每个模块头部都是一篇"为什么这样做 + 哪次事故导致的"设计说明（含会话号与事故名），可直接当需求文档读。
8. daluo 缺的不是"能力点"，而是**围绕失败与成本的第二层基础设施**（原子性、恢复、判死、核销、省钱）。

---

## 1. 模块地图（一级子目录）

### 1.1 总览表

| 目录 | 文件 | 行数 | 职责（一句话） |
|---|---:|---:|---|
| `agent/` | 463 | 102,110 | 认知运行时主体：turn 循环、worker 委派、验证门、自愈、免疫、议事会、stigmergy |
| `tui/` | 150 | 43,754 | 纯 ANSI（零 React/Ink）终端 UI 引擎 + slash 命令（4,602 行） |
| `tools/` | 163 | 36,484 | 工具实现（44 个 full preset 工具 + EXTENDED 层 office/browser/computer_use） |
| `server/` | 51 | 20,268 | 桌面 sidecar 多会话 HTTP/SSE 服务、cron、任务注册表 |
| `config/` | 21 | 7,938 | 配置 schema/manager/env-registry/provider-presets/project-trust |
| `api/` | 31 | 7,072 | 多协议 LLM 客户端（OpenAI/Anthropic/Codex/DeepSeek）+ 错误分类 + 重试 + 探测 |
| `prompt/` | 22 | 5,643 | frozen 静态前缀 + volatile 动态附录 + 前缀指纹/漂移检测 |
| `context/` | 31 | 5,558 | claims / task-contract / stigmergy / resume-preflight / pressure |
| `repo/` | 19 | 4,148 | Meridian 代码图 DB + Physarum 文件访问偏好引擎 |
| `memory/` | 18 | 3,405 | 统一记忆 + essence-gate 准入闸 + 知识 hybrid 索引 + 效能账本 |
| `compact/` | 14 | 2,439 | 压缩阶梯：collapse / code-fold / staleness / reclaim 闸 / 边界归档 |
| `mcp/` | 13 | 1,706 | MCP 连接管理 + OAuth + capability 策略 + 失败分类 |
| `lsp/` | 8 | 1,610 | LSP 多服务器管理 + **跨进程共享 typecheck 缓存 + 锁** |
| `skills/` | 2 | 1,477 | 技能加载/安装 + **从 `--help` 文本自动生成技能** + 退役技能 sha256 清理 |
| `cache/` | 15 | 1,437 | 前缀缓存遥测/顾问/自适应阈值/离线审计 |
| `plugins/` | 5 | 1,210 | 插件清单校验 + 安装（git/npm，`--ignore-scripts`）+ 加载隔离 |
| `plan/` | 4 | 1,155 | 计划存储 + **事实锚校验** + 关闭/审批 |
| `search/` | 7 | 1,134 | BM25 + 向量 + RRF 混合检索 + tree-sitter 分块 + 路径显著性 |
| `benchmark/` | 7 | 832 | 基准/评估脚手架 |
| `artifact/` | 3 | 805 | 工件存储（内容寻址 + 完整性强校验）+ 结构化摘要 |
| `constellation/` | 4 | 726 | 项目编年史（骨架 + 不可变里程碑链 + 架构漂移） |
| `bootstrap/` | 3 | 595 | `init` 脚手架 + AGENTS.md/.rivet.md 模板哨兵 + 验证声明 |
| `workflows/` | 1 | 568 | `/team` `/council` `/scout` `/writing-plan` 的提示词构建 |
| `auth/` | 9 | 553 | OAuth PKCE + device flow + token store + refresh |
| `utils/` | 7 | 548 | timeout / sanitize / pricing / guard / frontmatter |
| `cli/` | 4 | 544 | `web`/`browser` 子命令 + 项目信任提示 |
| `platform/` | 4 | 430 | staged-runtime 守卫 / restricted-paths / EPERM 过滤 |
| `workers/` | 3 | 428 | **CPU worker 池**（diff/事件解析移出主线程） |
| `diagnostics/` | 2 | 414 | 日志位置解析 + 日志 CLI |
| `hooks/` | 3 | 321 | 用户 shell hook（`.rivet/hooks.json`，5 事件） |
| `model/` | 3 | 196 | 模型能力卡 + 任务类型推断 + 路由指标 |
| `commands/` | 1 | 68 | 命令加载器 |
| `failures/` | 1 | 37 | 失败样本落盘（含密钥脱敏） |
| `docs/` | 1 | 22 | 占位 |
| 根文件 | — | 5,871 | `main.ts` 2,394 / `bootstrap.ts` 2,380 / `platform.ts` 487 / `headless.ts` 152 / `recovery-cli.ts` 112 / `fs-atomic.ts` 84 / `stream-json.ts` 70 / `path-format.ts` 42 / `onboarding.ts` 26 / `validation.ts` 9 |

子目录补充：`agent/hooks/`（75 个 runtime hook 模块）、`agent/council/`（12 文件，议事会）、`agent/worker-process/`（3 文件，worker 子进程隔离）。测试：1,376 个 `*.test.ts` / 260,766 行（测试:产品 代码比 ≈ 1:1）。

---

### 1.2 逐目录深读

#### `agent/` — 102,110 行 · 认知运行时

| 机制 | 位置 | 价值 |
|---|---|---|
| 统一劝导总线：5 条纠偏通道（immune 投射 / repair-hint / MistakeNotebook / dedup-guard / stigmergy 死路）收敛为单一 `<星域-advisory>` 汇聚器，constitutional 条目永不被截断 | `agent/advisory-bus.ts:1`（1,273 行） | 解决"多路提醒互相挤占 + 护栏被截断" |
| advisory 采纳核销闭环（航空 readback 借喻）：送达跟踪 → 行为观察 → 到期评估 adopted/ignored | `agent/advisory-readback.ts:1`、`:475` | 把"发后不管的广播"变成有账可查的闭环 |
| Worker 静默判死：阈值按 API 层首字节预算 + 输入规模 + 一次重试窗口推导，`慢 ≠ 死` | `agent/worker-liveness.ts:39-70`；`EXPLORE_STALL_MS=90s`/`WRITE_STALL_MS=120s` | 修掉"351k-token scout 合法等 270s 却被 90s 扫死" |
| 门禁族：`worker-write-gate`（主控侧重跑验证，检测 false-green）/ `wave-gate`（波间硬门）/ `evidence-gate` / `delivery-gate-v2`（GREEN/YELLOW/RED） | `agent/worker-write-gate.ts:15-38`、`agent/wave-gate.ts:1`、`agent/evidence-gate.ts:1`、`agent/delivery-gate-v2.ts:1` | 让"自报通过"无法直接变成交付 |
| 免疫系统（Danger Theory）：innate 快规则 → APC 双信号门控 → adaptive 亲和力成熟/记忆衰减/负选择 → 回馈 Physarum | `agent/immune-types.ts:8`、`immune-innate.ts:23`、`immune-apc.ts:16`、`immune-adaptive.ts:19`、`immune-hook.ts:1` | 结构化识别"卡住形状"，而非只看单次错误 |

其他高价值点：`agent/watchdog-recovery-policy.ts`（三档续跑配额：consecutive 3 / session-total 12 / 密集才消耗配额）、`agent/turn-heartbeat.ts`（hardStall 覆盖 turn-boundary 盲区）、`agent/timeout-ladder.ts:25`（内外层开枪次序）、`agent/batch-short-circuit.ts`（中途达标短路 + DP 义务守卫）、`agent/abort-delivery.ts:42`（abort 收尾仍按盘上产物判交付）、`agent/verification-snapshot.ts`（VSW 隔离验证 worktree）、`agent/worker-process/parent.ts`（OOP 子进程 watchdog + SIGTERM→300ms→SIGKILL 梯度）、`agent/jit` 类：`plan-cache.ts` / `agent-jit.ts` / `mcts-planner.ts`。

#### `tools/` — 36,484 行 · 工具面

| 机制 | 位置 | 价值 |
|---|---|---|
| 沙箱四层失败处理：归因（把 "Operation not permitted" 变成具名路径）/ 升级（`request_path_access`）/ 预检（工具链 marker 扩写白名单）/ 绕过（brew/docker/codesign 不包裹但保持 fail-closed 审批） | `tools/sandbox-profile.ts:1-40`、`:99`、`:178-320`、`:426`、`:519` | 内核级写入边界 + 可自愈的拒绝路径 |
| 读文件三重防浪费：进程内 read dedup + `.gitignore` 缓存（TTL 60s / max 50）+ prewarm 缓存消费 | `tools/read-file.ts:19-40` | 直接省 token |
| galaxy（星河集群派发）：工具 definition 字节稳定（不嵌星域名/示例），动态内容只在 tool result 返回 | `tools/galaxy.ts:1-16`、`:1176` | 保住前缀缓存不被动态文案击穿 |
| 统一 plan 工具（`plan_submit`+`plan_close` 合一）+ 五道 one-shot 软拦门（事实锚、规模、反证、需求提炼、mermaid） | `tools/plan.ts:1-40` | 用"首拦放行"避免硬门误杀 |

#### `tui/` — 43,754 行 · 终端 UI

`engine/app.ts:1` 主事件循环（CommitEngine / LiveEngine / OverlayEngine 三段渲染管线）；`engine/` 下 27 个模块化 *Controller（`input-controller` / `overlay-controller` / `metrics-glance-controller` / `stream-render-controller` / `tool-group-controller` / `approval-intent-controller`）；`input-line.ts:1278` 输入行编辑；`format/overlay.ts:1645` 覆盖层；`pi/latex-to-unicode.ts:2071` 数学公式 unicode 渲染；`connect-flow.ts:2166` 连接向导；`slash-commands.ts:4602` 命令面；`write-batcher.ts` / `output-guard.ts` / `resize-handler.ts` 等终端健壮性件。

#### `server/` — 20,268 行 · sidecar 服务

| 机制 | 位置 | 价值 |
|---|---|---|
| 多会话运行时：每会话单调 `seq` 事件日志、`getEvents(since)` 可重放、viewer 退订**绝不**中止运行、审批按 requestId 双向解 | `server/session-manager.ts:1-18` | 掉线不丢历史、旁观不断任务 |
| Cron 调度：8 种触发（interval/cron/oneshot/**startup/app-open/file-change/git-push/focus-change**）+ 有界重试 + **信任分级审策略** `always-review`/`first-runs`/`auto-proceed` | `server/cron-scheduler.ts:16-56` | 无人值守的渐进信任模型 |
| PID 租约锁 + 僵尸探测（`ps -p <pid> -o state=` 排除 Z 态）+ 陈旧回收 | `server/cron-lock.ts:74`、`:109`、`:160` | 多进程只跑一个 scheduler |

#### `config/` — 7,938 行

`manager.ts:2689`（配置读写/迁移/登录子命令）、`env-registry.ts:1064`（生成式环境变量登记表）、`schema.ts:1043`（zod schema）、`provider-presets.ts:926`（7 家预设 + 自定义 OpenAI 兼容）、`project-trust.ts:212`（项目信任门，未授信剥离能力）、`runtime-lean.ts:208`（lean/full 档）、`config-watcher.ts:138`、`preset-model-backfill.ts:131`。

#### `api/` — 7,072 行

| 机制 | 位置 | 价值 |
|---|---|---|
| 错误分类器：11 类（rate_limit/overloaded/server_error/timeout/auth/context_overflow/image_strip/stream_parse/…）→ retryable/delay/reconnect/maxRetries/stripImages | `api/error-classifier.ts:11-37` | 重试策略数据化 |
| 结构化重试引擎：全抖动指数退避 + abort 感知延迟 | `api/retry-engine.ts:20`、`:39` | — |
| provider-probe：写配置前先探测（`/models` + 最小补全；非 SSE 200 → "缺 /v1?" 指引；`reasoning_content` 出现 → reasoningSplit 提示）；视觉档用**内置 16×16 纯红 PNG 真测** | `api/provider-probe.ts:1-70`、`:26-32` | 接入期就消掉猜测 |
| 并发一致性打分（conformance scorecard）| `api/conformance-scorecard.ts:378` | 多提供商行为对齐 |

其余：`openai-client.ts:1563`（分层超时：首字节 45s / reasoning 90s / slow 180s / +60s per 100k / 硬顶 420s / 读 720s）、`anthropic-client.ts`、`codex-client.ts`、`deepseek-platform-client.ts`、`provider-probe.ts`。

#### `prompt/` — 5,643 行

`engine.ts:1645` 请求装配（含 request-time collapse 阈值、指纹漂移检测）；`volatile.ts:1236` 动态附录（frozen/latest-turn 分块 + `FROZEN_BLOCK_CAPS`）；`block-policy.ts:13`（`projectInstructions: 8000` / `projectMemory: 3000` / `knowledgeManifest: 2200` / `seedCapsule: 3000` / `codebaseIndex: 4000`；子代理 `projectInstructions: 4000`）；`prefix-budget.ts:1`（把前缀拆成 brake/reference/tools/appendix 四类做归因）；`field-habituation.ts:20`（字段习惯化：`explore 0.10 → deliver 0.40` 的 IRF4 型置信度累积，稳定字段降频）；`anchor-invariants.ts:1`（5 条锚位拓扑不变量，含跨会话 cycle relay 校验）；`fingerprint.ts`（前缀指纹 + drift）。

#### `context/` — 5,558 行

| 机制 | 位置 | 价值 |
|---|---|---|
| resume 预检：检测**孤儿 tool_call / tool_result** 并修复（中断后恢复请求合法性） | `context/resume-preflight.ts:46`、`:146`、`:166`、`:251` | 中断恢复的关键拼图 |
| claim store：事件溯源式 claims（含 checkpoint 支持）| `context/claim-store.ts:22-51` | — |
| stigmergy：信息素沉积/查询（默认半衰期 7 天）| `context/stigmergy.ts:1-16` | 文件级"前人足迹" |
| 写证据探针 + 中断恢复标记 | `context/write-evidence-probe.ts:47`（`WRITE_RECOVERY_MARKER = '会话中断导致工具结果丢失'`）| 工具结果丢失时仍能告知模型真相 |

其他：`project-memory-writer.ts:34`（进程内 lock + 锁目录）、`knowledge-manifest.ts`、`conflict-detect.ts`、`antibody.ts`、`cognitive-ledger.ts:140`（认知镜）、`task-contract.ts:566`、`pressure-monitor`、`dead-end-rules.ts`。

#### `repo/` — 4,148 行

Meridian 代码图 SQLite DB（`meridian-db.ts:174`）+ 索引器（`meridian-indexer.ts:143`）+ 框架特化抽取（Express routes / JSX children，`meridian-framework.ts:82`、`:142`）；**传播激活** `spreadingActivation`（多跳衰减 + 置信度乘子，`meridian-graph.ts:16`）与 `buildRepoMap`（`:73`）；Physarum 黏菌引擎（`physarum-engine.ts:43`，含 criticality/avalanche 统计，`physarum-types.ts:57-64`）；外科手术式上下文整形（per-file ≤20%、测试 ≤15%、低置信诚实标注，`surgical-shaper.ts:1-14`、`:23`）。

#### `memory/` — 3,405 行

| 机制 | 位置 | 价值 |
|---|---|---|
| essence-gate 准入闸：LLM 统一裁决 + 结构性硬闸（admit 必须带非空 `transferableTo`）+ **fail-closed**（LLM 不可用就宁缺毋滥，绝不回退正则直写）| `memory/essence-gate.ts:1-19` | 从源头控制知识库质量 |
| 闸门反馈闭环：admit 零召回率 / reject 复现 → 判断闸门偏宽或偏严 | `memory/gate-ledger.ts:1-13`、`:116` | 闸门自身可被评估 |
| 召回效能账本（adopted/rejected/contradicted）| `memory/recall-efficacy.ts:18-63` | — |
| 知识 hybrid 索引（与源码索引 namespace 隔离）：元数据预过滤 → BM25 → `recencyBoost = 1/(1+days/30)` → 向量 RRF → 可选 LLM rerank | `memory/knowledge-index.ts:1-14` | — |

其他：`unified-memory.ts:699`（MemoryEntry + supersede + invalidate + prune + 链校验 `validateKnowledgeChains:555`）、`adaptive-stm.ts`（意图/实体签名变化才刷新，8 轮压力重评）、`auto-capture.ts`、`sqlite-knowledge-index.ts`。

#### `compact/` — 2,439 行

| 机制 | 位置 | 价值 |
|---|---|---|
| reclaim 闸：压缩候选必须证明"回收 token > 重建热前缀缓存成本"才提交，否则原样保留等下个边界 | `compact/reclaim-estimate.ts:20-33`、`:110` | 防"省 617 token 却炸掉 200k 缓存" |
| staleness 检测的缓存守卫：suffix 超阈值的热缓存区不做变异（生产传 8000）| `compact/staleness-detect.ts:19`、`:21-31` | 同上 |
| 工件恢复标记的唯一契约：`[artifact:X]` 必须是内容末尾 token，所有有损变换必须保留 | `compact/recovery-ref.ts:1-24`、`:31` | 压缩后模型仍能 `read_section` 找回原文 |
| 分提供商压缩策略（cache-preserving / balanced / aggressive）+ 窗口分档 | `compact/constants.ts:31-120`、`compaction-profile.ts:102`、`:179` | 压缩不是一刀切 |

其他：`context-collapse.ts:37`（按工具类型折叠）、`code-fold.ts:428`（代码折叠）、`semantic-prune.ts:109`、`agent-diet.ts:43`、`micro.ts`、`boundary-archive.ts`、`stale-round.ts`、`recall-marker.ts`。

#### `mcp/` — 1,706 行

`manager.ts:57` 连接管理；`policy.ts:28` capability 策略（unknown/read/write/execute/network × allow/confirm/block/require，按 `mcp__<id>__<name>` 解析）；**MCP OAuth 全流程**（`oauth/connector.ts:32` startMcpOAuth / `:214` serveCallback 本地回调服务器 / `oauth/inject.ts:25` 自动注入 env 与 header）；`failure-classifier.ts:9`（config/auth/network/protocol/tool_error 五类）；`transport-factory.ts:70`（stdio / streamableHttp / sse-legacy 自动判定）；`log-buffer.ts:12` 环形日志。

#### `lsp/` — 1,610 行

| 机制 | 位置 | 价值 |
|---|---|---|
| 跨进程共享 typecheck 缓存 + 文件锁 | `lsp/typecheck-cache.ts:42-99`、`:206`、`:282`、`:369` | 多 agent 并存时不重复跑 tsc |
| 编辑后诊断过滤（只报本次编辑相关的诊断，避免全仓噪声）| `lsp/client.ts:262`、`:307` | — |
| 编辑落盘后自动 typecheck 注入 | `lsp/client.ts:57` | — |

`server-registry.ts:29-83`（按扩展名选服务器 + `which` 可用性探测）、`multi-manager.ts:65`、`rpc.ts:39`（Content-Length 分帧解码，含残留缓冲）。

#### `skills/` — 1,477 行

`skill-loader.ts:125` SkillRegistry（6 来源：rivet/global-rivet/project-claude/global-claude/builtin/plugin）；`:94` 技能 markdown 解析（frontmatter）；**`:904` `RETIRED_BUNDLED_SKILLS` 按 sha256 精确退役旧内置技能**（用户改过的副本不动）；`:771` 软性安装上限 `RECOMMENDED_MAX_SKILLS = 5` + 克制提示语；`cli-skill-generator.ts:232` **从 CLI `--help` 文本反解命令树并生成 SKILL.md**（支持 commander/click/argparse 三种 dialect）。

#### `cache/` — 1,437 行

`advisor.ts:43` CacheAdvisor（延迟压缩决策 + 相位乘子 explore 1.0 / plan 1.5 / verify 2.0 / deliver 0.5 + 决策原因归类 7 种）；`adaptive-threshold.ts:60`（阈值随窗口缩放，1M 窗口把 artifact 上限从 4,000 → ~150,000）；`usage-aggregator.ts:239/372`（跨会话用量/成本聚合 + 定价解析）；`billed-hit-rate.ts:29`（按计费口径的命中率）；`cache-log-summary.ts:102/166`（离线审计 + 缓存回归 advisory）；`deepseek-official-usage.ts:41`（官方用量拉取）；`ghost-registry.ts`（幽灵条目：已压缩但仍被引用的锚点）。

#### `plugins/` — 1,210 行

`manifest.ts:60` zod 清单校验（含 `PLUGIN_NAME_PATTERN` 防路径穿越、hooks/commands/tools/permissions 四类贡献）；`plugin-loader.ts:1-16`（失败隔离：单插件失败 → 跳过 + 警告，绝不阻塞启动；工具名冲突 → 拒装并记录；**缓存纪律：启动时注册，会话中安装下次生效**）；`plugin-installer.ts:1-13`（`npm install --ignore-scripts` 禁 postinstall；支持 local path / git clone）；`git-source.ts:32`（git URL 校验 + 专用 `GitCloneError`）。

#### `plan/` — 1,155 行

| 机制 | 位置 | 价值 |
|---|---|---|
| **计划事实锚校验**：抽取计划里的 `文件:行号` 引用，回读磁盘校验 missing-file / line-out-of-range / root-mismatch，输出漂移报告 | `plan/plan-fact-anchors.ts:32-44`、`:129`、`:297`、`:378` | 防"计划引用不存在的代码" |
| 计划审批守卫（漂移/缺失时拒绝或降级）| `plan/plan-approval.ts:59` | — |
| 计划关闭（任务勾选 + 状态标）| `plan/plan-close.ts:178` | — |

#### `search/` — 1,134 行

`text-index.ts:55` BM25 索引；`chunker-treesitter.ts:52/61` 按定义分块（tree-sitter 家族映射）+ `:117` 窗口分块（40 行/8 行重叠）；`vector-index.ts:26/42` 余弦相似度 + 向量索引；`hybrid-search.ts:29` RRF 融合（k=60）；`embedding-provider.ts:46/95` 远程/空 embedder；`search-salience.ts:16/42` 路径显著性排序；`semantic-index.ts:48` 增量索引（`STALE_CHECK_TTL_MS=30s`）。

#### `artifact/` — 805 行

`store.ts:13` `MAX_RANGE_LINES = 5000`（单次范围读硬顶，逼模型分页）；`:35` `ArtifactCorruptionError`（raw 内容 sha256 不匹配就明说"重读源文件"，而不是静默返回脏数据）；`:280` `cleanupOldArtifactSessions`；`summarize.ts:13` 结构化摘要（read/grep/bash 三类）。

#### `constellation/` — 726 行

`schema.ts:14-97`（`MILESTONE_CAP = 200` + `AgentMark`：**agent 自己挑一个符号作为身份**，不派生不计算——"身份是挣来的，不是分配的"）；`store.ts:78-167`（原子写 + 超 200 条滚到 `constellation.archive.jsonl`，工作文件保持 git-diff 友好）；`milestone.ts:93` 里程碑抽取（噪声门：会话改动文件数不足则不记录）；`format.ts:51/121` 星图视图/历史。

#### `bootstrap/` — 595 行

`project-templates.ts:37-59` AGENTS.md / .rivet.md 模板 + **决策哨兵**（created/skipped/declined 三态持久化，问过一次不再问）；`init-scaffold.ts:237` init 应用（含 `formatInitApplyReport`）；`verify-declaration.ts:35` 确保项目声明了验证方式（从指纹推断 verify 命令并 upsert 进 .rivet.md）。

#### `auth/` — 553 行

`oauth.ts:10` PKCE 生成；`device-flow.ts:11-36` 设备码流程 + token 响应解析；`oauth-auth.ts:43` OAuthAuth；`token-store.ts:11`（0600 权限）；`registry.ts:19` 提供商 → auth provider 工厂；`login-flow.ts:33` 浏览器登录编排。

#### `hooks/` — 321 行（用户 shell hook）

`user-hooks-runner.ts:14-49` 5 事件（preTurn/postTurn/postTool/postSession/onError）；`:82` 执行（env + stdin JSON 传上下文，默认超时 5s，**未授信项目不执行**）；`registry.ts:9` 进程内 registry。

#### 其他小目录

`model/`（`capability.ts:32` 按任务推荐模型 / `task-inferrer.ts:13` 从工具调用序列反推任务类型）；`workers/`（`cpu-pool.ts:168` 懒加载单 worker，软超时 5s→内联回退、硬顶 10s→terminate、空闲 10s 回收、`RIVET_CPU_POOL=0` 一键禁用）；`diagnostics/`（`log-locations.ts:289`）；`failures/sample.ts:23`（失败样本 7 文件落盘 + `sk-*` 密钥脱敏）；`workflows/ecosystem-workflows.ts:128/282/307/405/458`（斜杠工作流提示词）；`platform/`（`staged-runtime-guard.ts:181`、`restricted-paths.ts:73`、`eperm-filter.ts:65`）；`cli/`。

---

## 2. 差异化能力清单（daluo 没有的机制，按产品体验影响排序）

> 判定口径：daluo 已有 read/write/edit/multiedit/grep/glob/bash(后台)/web_fetch/LSP/MCP、跨会话记忆、session_search(n-gram FTS)、skills、subagent、workflow DAG、Agent Team、council、权限三档 + bash DSL + OS 沙箱 + Guardian、compaction、goal、plan mode、TUI、web server、事件溯源 JSONL + fold。下列机制在 daluo 侧无对应实现。

| # | 机制 | 位置 | 它解决什么问题 |
|---:|---|---|---|
| 1 | **前缀缓存经济学闭环**：延迟压缩决策 + 自适应阈值 + reclaim 闸 + 账单口径命中率 + 离线回归审计 | `cache/advisor.ts:43`、`cache/adaptive-threshold.ts:60`、`compact/reclaim-estimate.ts:110`、`cache/billed-hit-rate.ts:29`、`cache/cache-log-summary.ts:166` | 长会话的边际成本主要来自缓存失效；没有这层，每次压缩都在暗中加价，且**没有人能看见** |
| 2 | **转录完整性**：行级 SHA-256 + zstd 帧 + 原子写（0600）+ 写后批次 + 崩溃残留 tmp 回收 | `agent/checksum.ts:12`、`agent/session-batch-writer.ts:17`、`fs-atomic.ts:11`、`fs-atomic.ts:56` | 崩溃/断电后事件溯源日志仍可信；这是 daluo「JSONL + fold」目前缺失的底座 |
| 3 | **交付验证硬门族 + 假绿检测**：主控侧重跑 worker 验证、波间门、证据门、归因感知交付门（GREEN/YELLOW/RED） | `agent/worker-write-gate.ts:15-38`、`agent/wave-gate.ts:1`、`agent/evidence-gate.ts:1`、`agent/delivery-gate-v2.ts:1` | 把"worker 自称通过 / exit 0 但 0 个测试跑过"识别为 `declaredFalseGreen`，杜绝假交付 |
| 4 | **停顿/死锁治理三件套**：静默判死 + turn 心跳硬顶 + watchdog 续跑配额 + 超时开枪次序 | `agent/worker-liveness.ts:39`、`agent/turn-heartbeat.ts:1`、`agent/watchdog-recovery-policy.ts:63`、`agent/timeout-ladder.ts:25` | 让"卡住"可判定、可恢复、可解释，而不是冻结 UI 或无限重试 |
| 5 | **中断恢复**：孤儿 tool_call/result 预检修复 + checkpoint 引擎 + 启动会话决策 + abort 产物仍算交付 | `context/resume-preflight.ts:146/166`、`agent/checkpoint.ts:51/186`、`agent/session-recovery.ts:96`、`agent/abort-delivery.ts:42` | Ctrl+C / 崩溃 / 超时杀死之后，会话能否无损续上——daluo 的短板 |
| 6 | **工件层（artifact）**：超阈值输出落盘 + 结构化摘要 + tiering + `read_section` 回读 + 完整性校验 + 有损变换保留恢复标记 | `artifact/store.ts:13/35/51`、`agent/tool-result-tiering.ts:15`、`compact/recovery-ref.ts:31`、`compact/recall-marker.ts:31` | 大输出既省 token 又可无损取回；截断不再是信息黑洞 |
| 7 | **提供商工程化**：11 类错误分类 + 抖动退避重试 + 接入前探测（含视觉真测）+ 并发一致性打分 | `api/error-classifier.ts:11`、`api/retry-engine.ts:20/39`、`api/provider-probe.ts:26-70`、`api/conformance-scorecard.ts` | 换模型/加供应商从"试错"变成"探测 + 分类 + 对齐" |
| 8 | **知识准入闸 + 反馈闭环**：essence-gate 的 fail-closed 裁决 + 结构性硬闸（必须能回答"可迁移到哪"）+ 闸门偏宽/偏严诊断 + 召回效能账本 | `memory/essence-gate.ts:1-19`、`memory/gate-ledger.ts:116`、`memory/recall-efficacy.ts:63` | 记忆库不会因垃圾写入而劣化；且闸门本身可被评估与调参 |
| 9 | **跨进程互斥族**：cron PID 租约锁（含僵尸探测）、repo 局部锁（worktree 注册表）、共享 typecheck 锁、陈旧锁回收 | `server/cron-lock.ts:74/109/160`、`agent/repo-lock.ts:66/120`、`lsp/typecheck-cache.ts:282` | 多会话/多进程并发同一仓库时的数据完整性 |
| 10 | **worker 子进程隔离（OOP）**：NDJSON stdio 协议 + activity/tick 心跳 watchdog + abort/steer 下行 + 崩溃合成为 failed + 入口缺失自动回退进程内 | `agent/worker-process/protocol.ts:1`、`agent/worker-process/parent.ts:1`、`agent/worker-process/child.ts:1` | 子代理不再能拖垮主进程；也为"每 worker 独立资源限额"铺路 |
| 11 | **代码图 + 传播激活**：Meridian SQLite 符号图 + 多跳衰减激活 + 框架特化抽取 + Physarum 文件访问拓扑 | `repo/meridian-db.ts:174`、`repo/meridian-graph.ts:16/73`、`repo/meridian-framework.ts:82/142`、`repo/physarum-engine.ts:43` | repo_map/repo_graph 是"按相关性给上下文"，而非按路径/词频 |
| 12 | **计划事实锚 + 反证门 + 契约密封**：计划中的 `文件:行号` 回读校验、必须带反证章节、契约批准后 sha256 密封且改写需显式豁免留痕 | `plan/plan-fact-anchors.ts:129/297`、`tools/plan.ts:30-40`、`agent/council/council-seal.ts:1-8` | 计划不能再引用幻觉代码，执行中也不能被静默改写 |
| 13 | **自调控基质**：免疫系统（innate/APC/adaptive 三层）+ stigmergy 信息素 + 统一劝导总线 + advisory 采纳核销 | `agent/immune-innate.ts:23`、`agent/immune-apc.ts:16`、`agent/immune-adaptive.ts:19`、`context/stigmergy.ts:1`、`agent/advisory-bus.ts:1`、`agent/advisory-readback.ts:1` | 纠偏从"单向广播"升级为"有账本、可核销、可淘汰"的闭环 |
| 14 | **混合检索栈**：BM25 + 向量 + RRF 融合 + tree-sitter 定义级分块 + 路径显著性 | `search/text-index.ts:55`、`search/vector-index.ts:42`、`search/hybrid-search.ts:29`、`search/chunker-treesitter.ts:61`、`search/search-salience.ts:42` | daluo 的 n-gram FTS 在中文/代码/语义召回上会明显弱一档 |
| 15 | **项目编年史 + 跨会话传承 + 事件触发调度**：constellation 不可变里程碑链（含 agent 自选符号身份）+ dream 会话蒸馏 + songline 接力 + cron 8 种触发与信任分级 | `constellation/store.ts:112/167`、`constellation/schema.ts:36`、`agent/dream.ts:1`、`agent/songline.ts:1`、`server/cron-scheduler.ts:16-56` | 让"这个项目从哪来、到哪去、谁做的"成为可读事实；也让 agent 能真正无人值守地按事件自启动 |

**次级（也缺，但影响面窄）**：OAuth PKCE/设备码登录（`auth/oauth.ts:10`、`auth/device-flow.ts:11`）；MCP OAuth 与 capability 策略（`mcp/oauth/connector.ts:32`、`mcp/policy.ts:28`）；`init` 脚手架与模板哨兵（`bootstrap/project-templates.ts:37`）；从 `--help` 自动生成技能（`skills/cli-skill-generator.ts:232`）；技能按 sha256 精确退役（`skills/skill-loader.ts:904`）；CPU worker 池（`workers/cpu-pool.ts:168`）；用户 shell hook（`hooks/user-hooks-runner.ts:82`）；`/scout` `/council` 工作流提示词（`workflows/ecosystem-workflows.ts:405/458`）；计划缓存 + Agent JIT + MCTS 规划（`agent/plan-cache.ts`、`agent/agent-jit.ts`、`agent/mcts-planner.ts`）；bandit 晋升闸（`agent/bandit-promotion.ts:1`）；75 个 runtime hook 的可组合钩子架构与五阶段条件装配（`agent/hooks/`、`agent/create-runtime-hooks.ts`）。

---

## 3. 「细节做到位」样本（18 处边界/异常/失败路径）

1. **原子写 + 崩溃残留回收** — `fs-atomic.ts:11` / `fs-atomic.ts:56`
   同目录 tmp + `rename`（POSIX/APFS 原子），失败路径 `unlink` 清理；写入模式固定 `0o600`（配置含 API key、会话）。`cleanupOrphanedTmpFiles` 启动时扫描 `^.+\.<8hex>\.tmp$` 且 mtime 超 1 小时的残留——**把"上一次崩溃"变成一次可回收的已知状态**。异步版本（`:37`）避免大会话重写阻塞事件循环。

2. **行级校验和 + 首批同步落盘** — `agent/checksum.ts:12` / `agent/session-batch-writer.ts:17-45`
   JSONL 每行附 `{json}|{sha256前16}`（注释解释了为何不用 CRC32：2^32 空间碰撞率高）。批量写（200ms 窗口）省 IO，但**新会话第一行强制同步 flush**——"崩溃在头 200ms 不能丢掉整个会话"。可选 zstd 帧 + 备份目录。

3. **内外层开枪次序** — `agent/timeout-ladder.ts:25`
   `WORKER_EXIT_GRACE_MS = 30_000`，注释写明理由：外层（tool pipeline）必须**严格晚于**内层（worker-session budget）开枪，否则 `delegate` 工具调用被 reject，partial 输出全部丢失。同时 `progressiveTimeout` 随轮数预算同步抬升（120/240/480s），避免"时间先于轮数耗尽，多给的轮数形同虚设"。

4. **静默阈值不得低于合法等待** — `agent/worker-liveness.ts:39-70`
   事故记录：4 个 scout 在同一窗口被 90s 静默扫描齐杀（会话 `2058615c`），而 thinking worker 的 API 首字节预算本身就是 90s（slow provider 180s）**再加** 60s/100k 输入 token。修法是让静默下限 = 基础首字节 + 规模上浮余量（3 桶）+ 一次内部重试窗口（30s），并明确"**worker 因静默被收，不因干得久被收**"。

5. **看门狗覆盖"非协作 await"盲区** — `agent/turn-heartbeat.ts:1-40`
   turn 边界编排（postTurn → compaction → prewarm → perception）既不 tick 心跳也不复检 abort signal，卡在那里会让 UI 显示过期的"still working"并无视 Ctrl+C。修法是让心跳在 `silentMs`（15s）后只做提示，另设 `hardStallMs`（240s）**只触发一次**的硬顶回调去 abort 该 turn。

6. **锁的原子性与"别抢刚建好的锁"** — `lsp/typecheck-cache.ts:282`
   用 `mkdirSync(dir)`（不加 `recursive`）的 EEXIST 做 test-and-set，零依赖。陈旧判定三分支：`owner.json` 读不到时**判定为"未陈旧"**（可能是几微秒的建锁窗口），交给等待逻辑；只有 PID 已死或超 `STALE_LOCK_MS` 才清理并重试一次 —— 注释明确"避免抢掉一把刚建好的锁"。

7. **压缩必须先证明划算** — `compact/reclaim-estimate.ts:20-33` / `:110`
   事故记录（会话 `2c1186f5`）：有损重写只回收 617–1,701 token，甚至让输入**变大**，却每次击穿 200k+ 热前缀缓存。修法是引入 `shouldCommitReclaim`：提交需要 `reclaim-above-floor`，否则 `unchanged` / `no-reclaim` / `below-reclaim-floor` 三种跳过原因原样保留消息。同一防线还有 `compact/staleness-detect.ts:19` 的 `suffixTokenLimit`。

8. **有损变换必须留回读路径** — `compact/recovery-ref.ts:1-24` / `:31`
   把 `[artifact:X]` 定义为**唯一**标记契约（末尾 token），并写明"不要再造近似 regex"。`preserveRecoveryReference` 三条纪律：原内容无标记则**不发明标记**；替换内容已有标记**不重复**；否则追加原标记。让"被压缩的内容"始终有一条可执行的取回路径。

9. **工件损坏就明说，不静默返回脏数据** — `artifact/store.ts:13` / `:35`
   raw 内容带 sha256，不匹配抛 `ArtifactCorruptionError`，错误文案直接是行动指令："raw content is corrupted; **re-read source**"。另有 `MAX_RANGE_LINES = 5000` 硬顶，逼模型分页而不是一次把巨块拉回上下文。

10. **截断要附"结论禁区"** — `agent/tool-result-truncate.ts:3-15`
    截断按 60% 头 + 30% 尾（保留头尾信息结构），并追加 `[WARNING: this result was truncated. Do not draw architectural conclusions or infer API existence from partial output.]`——**防止模型从残缺输出里编造架构结论**。同一目录 `agent/dedup.ts:6` 处理 DeepSeek 的 50+ 字符连续重复块。

11. **假绿检测（declaredFalseGreen）** — `agent/worker-write-gate.ts:15-38`
    条件矩阵写死在注释里：只读 worker 跳过码门；门失败 → **同一个 worker** 最多修一次（绝不换模型、绝不换人）；门 blocked（tsc 超时等环境问题）→ 交回主控且**不记模型能力惩罚**；worker 声明 `exit 0 + 0 passed` → 判定为无效验证，永不 `passed`。

12. **中途达标可短路，但有义务守卫** — `agent/batch-short-circuit.ts:1-15`
    worker settle 时用**与批末聚合同参**的 `verifyWorkerEvidence(r, profile, undefined)` 判达标，保证"短路时判达标 ⇒ 批末也判达标"无口径分歧；若 quorum 组内 gated verified 计数 < k 且剩余成员中**还有能产 verified 的 profile**（adversarial_verifier / goal_judge）→ **不短路**，等证据。

13. **abort 收尾仍按盘上事实判交付** — `agent/abort-delivery.ts:22-42`
    事故：`plan_task` 600s 硬超时级联 abort 斩杀了 worker-team-T4，其日文产物已完整落盘，work order 却被误标 failed。修法是 abort 收尾时若 scope 声明产物已按预期写盘（`ABORT_DELIVERY_MTIME_TOLERANCE_MS = 30_000` 容差），标 `passed + deliveredOnAbort`——"**产物是盘上事实，不是没交付**"；真无产物仍维持 blocked/failed。

14. **worker 池回收，因为未回收的 MessagePort 会挂住测试进程** — `workers/cpu-pool.ts:43-50`
    注释记录 root-cause：worker 空闲线程持有 MessagePort（`unref` 覆盖不到），阻止 `node:test` 子进程退出，写工具测试因此占住并发槽导致全量套件挂起。修法是空闲 10s 回收 + 环境变量可覆盖；同时显式处理 `RIVET_CPU_POOL_IDLE_MS` 非法值（NaN 会让 setTimeout 立即触发，导致每次 run 后即时回收的性能抖动）。

15. **看门狗续跑配额：抑制时不消耗状态** — `agent/watchdog-recovery-policy.ts:63`
    `onStall` 在 `suppressed`（审批挂起/输入草稿/拒绝 grace）或 cap 越界时**直接返回且不改任何计数器**——"进度保留到下一次判定"。只有真正续跑的 stall 才 `consecutive+1`、按密集判定扣会话级配额、清零进度。并明确要求调用方过滤流式 chunk（`isError === undefined` 的中间更新不得计入），否则单次长输出工具就能把密集 stall 伪装成稀疏。

16. **沙箱拒绝的归因与自愈** — `tools/sandbox-profile.ts:1-38`
    四层：`sandbox-diagnose.ts` 把裸 `Operation not permitted` 变成**具名路径 + request_path_access 路线**；模型调用 `request_path_access` 后 `grantPath` 立刻回灌进 `defaultWritableRoots`（下一次 wrap 生效）；`sandbox-toolchain.ts` 从 marker 文件（Xcode DerivedData / pnpm store / CocoaPods）预扩写白名单；`sandbox-incompatible.ts` 让 brew/docker/codesign 不包裹但保持 fail-closed 审批。

17. **MCP 失败分类 + 策略前置** — `mcp/failure-classifier.ts:9` / `mcp/policy.ts:28`
    错误五分类（config/auth/network/protocol/tool_error）避免把网络抖动误报为配置错误；capability（unknown/read/write/execute/network）× 动作（allow/confirm/block/require）在工具调用前判定，而非事后审计。

18. **信任分级与一次性软拦** — `server/cron-scheduler.ts:36-56` / `tools/plan.ts:30-40`
    Cron 任务的 `reviewPolicy`：`always-review` → `first-runs`（前 N 次人工审批，之后自动）→ `auto-proceed`（**审批请求 fail-closed 中止本次运行，绝不挂起等人**），注释一句话概括："信任是挣来的"。Plan 工具则用 `anchorWarnedSlugs` 等 one-shot 软拦集合：首次提交带漂移锚点 → 报错列出漂移；同 title 重提交放行，把假阳性判断权交回模型。

---

## 4. 公认薄弱面（从代码结构看）

### 4.1 巨型文件有明确账本，且账本本身就是债的自证

`scripts/source-budgets.manifest.json` 是一份自维护的**行数棘轮（ratchet）**账本，`redline: 800`（表外任何产品源文件超 800 行即翻红），52 个点名巨石 `ceiling 只降不升`。实测用量前 12：

| 行数 | ceiling | 用量% | 文件 |
|---:|---:|---:|---|
| 7,895 | 7,895 | 100% | `src/tui/engine/app.ts` |
| 6,239 | 6,253 | 100% | `src/server/session-manager.ts` |
| 4,602 | 4,620 | 100% | `src/tui/slash-commands.ts` |
| 3,545 | 3,545 | 100% | `src/agent/coordinator.ts` |
| 3,084 | 3,114 | 99% | `src/agent/loop.ts` |
| 2,689 | 2,689 | 100% | `src/config/manager.ts` |
| 2,394 | 2,394 | 100% | `src/main.ts` |
| 2,380 | 2,511 | 95% | `src/bootstrap.ts` |
| 2,193 | 2,193 | 100% | `src/server/session-routes.ts` |
| 2,166 | 2,166 | 100% | `src/tui/connect-flow.ts` |
| 2,151 | 2,151 | 100% | `src/agent/tool-pipeline.ts` |
| 2,071 | 2,071 | 100% | `src/tui/pi/latex-to-unicode.ts` |

**问题不在"有大文件"，而在 12 个文件里有 10 个 ceiling 已等于实际值（100%）**——棘轮已顶到天花板，任何后续增长都必须先改账本。账本里的 `note` 字段是记账流水，例如 `app.ts` 的注释以 8 个 `→` 逐段记录 ceiling 被抬高：`7500→7520→7526→7553→7558→7637→7675→7682→7811→7833→7895`，并自陈"输入子模式状态与 app.ts 现有 choicePanel* 字段族强耦合，拆分收益负；**账本随债对齐**"。`session-manager.ts` 同样记录 `5741→5800→5804→5822→5824→5832→6191→6196→6232→6253`。

即：**这套机制的价值是"让债可见、让增长必须留痕"，不是"消除了债"**。`app.ts` 是典型 god class——27 个 `engine/` 模块里有 6 个是专门为它拆出来的 `*-controller.ts`（`input-controller` / `overlay-controller` / `metrics-glance-controller` / `stream-render-controller` / `tool-group-controller` / `approval-intent-controller`），这本身就是耦合的证据（拆不动主体，只能往外挂控制器）。

### 4.2 重复实现

- **文件锁至少 4 套**：`server/cron-lock.ts:74` `isPidAlive`（含 `isProcStatZombie:109` 僵尸排除）与 `agent/repo-lock.ts:66` `isPidAlive` 是近重复实现，后者的模块注释直接承认："Does NOT modify cron-lock; the PID-liveness logic is **re-implemented compactly** to keep the agent layer free of a dependency on the server layer."；另有 `context/project-memory-writer.ts:34` `acquireLock` 与 `lsp/typecheck-cache.ts:282` `tryAcquireLock`（mkdir 语义）。全仓有 27 个文件出现 `O_EXCL`/`linkSync`/`mkdirSync(dir)`/`EEXIST` 类模式。
- **plan 概念散在两处共 15 个模块**：`src/plan/`（4 个）+ `agent/plan-*.ts`（11 个：`plan-cache`、`plan-cache-advisory`、`plan-constraints`、`plan-delegation`、`plan-execution-trace`、`plan-executor`、`plan-mode`、`plan-mode-advisor`、`plan-store`、`plan-templates`、`plan-trace-coordinator`）。两处都有 `plan-store`，命名空间重叠，新人无法从目录判断该用哪个。
- **bandit / gate / shadow 类模块 27 个**：3 套 bandit（`model-tier-bandit` / `team-scheduler-bandit` / `linucb-bandit`）+ 4 组 shadow→gate 配对 + 1 个元级的 `bandit-promotion.ts`。虽有意为之（统一晋升闸），但阅读成本高。
- **压缩路径 13 个模块**：`context-collapse` / `code-fold` / `semantic-prune` / `agent-diet` / `stale-round` / `micro` / `boundary-archive` / `compaction-controller` / `compact-boundary-coordinator` / `compact-archive` / `compact-attribution` / `compaction-profile` / `reclaim-estimate`——多路径并存，行为差异靠 `compaction-profile` 与开关矩阵区分。
- **`validation.ts` 只有 9 行**（仅 sessionId 正则 + assert）。"验证"实际散在 `config/schema.ts`、`mcp/config.ts`、`plugins/manifest.ts` 等各处的 zod schema 中，没有统一校验层。

### 4.3 测试质量

- 数量充足：1,376 个测试文件 / 260,766 行，测试与产品代码比约 1:1（`agent/` 556 个、`tui/` 237、`tools/` 169、`server/` 78、`api/` 43）。
- **不是"只测 mock"**：只有 238/1376（约 17%）测试文件出现 mock/stub/fake 字样，说明大量逻辑被设计成纯函数直接断言（大量模块头注释声明"纯函数、零 I/O、零 Date"，例如 `agent/council/council-plan.ts:1`、`plan/plan-fact-anchors.ts`、`repo/surgical-shaper.ts`）。这是它的强项。
- **真正的测试盲区是平台与网络**：`tools/sandbox-profile.ts:1-38` 自陈"the actual kernel enforcement is exercised only on the matching platform"——macOS Seatbelt / Linux bwrap / firejail / Landlock 四套后端中，任何时刻只有一套被真跑；`api/provider-probe.ts` 依赖真实端点与用户 key（默认 `--no-probe` 可跳过）；`agent/worker-process/` 的崩溃/停杀梯度难以在 CI 稳定复现。
- `agent/` 单目录 556 个测试文件 vs 463 个产品文件，测试数已超过产品文件数，提示契约粒度极细且模块裂变速度快。

### 4.4 其他结构性风险

- **默认关闭的子系统形成"生产死代码"**：`agent/anchor-break-scout.ts:1`（opt-in / default off）、`agent/appendix-trace.ts:1`（`RIVET_APPENDIX_TRACE=1` 才开，注释自陈"off by default"）、大量 `RIVET_*` 环境变量开关。这些路径在真实会话中很少被走过，其正确性缺乏生产证据。
- **上下文注入面过大**：75 个 runtime hook（AGENTS.md 称 60+，代码实测 75 文件）+ 5 阶段条件装配（默认会话激活 ~18+），加上 5 条 advisory 通道汇聚，任意 hook 都可能往 prompt 里加内容。天枢用 `FROZEN_BLOCK_CAPS`（`prompt/block-policy.ts:13`）与 `prefix-budget` 归因报告来兜底，但"谁在加内容、加了什么"仍需要专门的观测通道（这正是 `agent/appendix-trace.ts` 存在的理由）。
- **`CHANGELOG.md` 59KB 但不含 Known Issues 章节**：全文检索 `known issue` / `limitation` / `未实现` / `已知问题` 均无实质条目（唯一命中是 `:166` 的一句"json_object + tools 的已知冲突"）。已知问题只以"事故修复"的形式散落在各模块头注释里（如 `agent/abort-delivery.ts` 的 team-76dc14a1 事故、`agent/worker-liveness.ts` 的会话 2058615c），**没有集中索引**——想了解"哪里最容易坏"必须全仓读注释。
- **文档与语汇密度极高**：`AGENTS.md` 14.9KB + `CLAUDE.md` 16.8KB + `README.md` 79.7KB + `README.en.md` 70.5KB + `docs/` 75 个条目，且大量自造术语（星域 / 星图 / 瑶光 / 歌线 / 织命 / 永明灯 / 信息素 / 认知胶囊）。对贡献者友好度低，术语本身成为理解门槛。
- **`failures/`（37 行）与 `docs/`（22 行）是占位而非子系统**，不应被当作能力点评估。`commands/`（68 行）、`onboarding.ts`（26 行）、`validation.ts`（9 行）同理。
- **`agent/hooks/` 与 `src/hooks/` 同名不同物**：前者是 75 个进程内 runtime hook 模块，后者是 3 个用户 shell hook 运行器（`.rivet/hooks.json`）。命名冲突是真实的导航陷阱。

---

## 附录 A：给 daluo 的移植优先级建议

**第一梯队（体验立竿见影，改动局部）**
1. 转录完整性：`fs-atomic.ts` + `checksum.ts` + batch writer 三件套（约 500 行可移植）。
2. artifact 层：超阈值落盘 + `read_section` 回读 + 恢复标记契约（含 `tool-result-tiering`）。
3. 截断告警语与 dedup（`tool-result-truncate.ts:15`、`dedup.ts:6`）——各几十行，收益直接。

**第二梯队（需要在 agent 循环里开缝）**
4. 停顿时序四件套：`timeout-ladder` 开枪次序 + `worker-liveness` 静默判死 + `turn-heartbeat` hardStall + `watchdog-recovery-policy` 配额。
5. resume 预检（孤儿 tool_call/result）+ abort 收尾按盘上事实判交付。
6. 交付门与假绿检测（至少移植 `declaredFalseGreen` 判据）。

**第三梯队（需要新增子系统）**
7. 前缀缓存遥测与 reclaim 闸（先做"可观测"，再做"自动决策"）。
8. 事实锚校验（`plan-fact-anchors.ts`，纯函数，可脱离框架先落地）。
9. 跨进程锁族（若 daluo 已有 writer-lock，应先抽象出公共 `pidLock` 原语再复用，避免重走天枢的 4 套重复实现）。
10. advisory 核销闭环 + 知识准入闸（记忆质量治理，需先有账本）。

## 附录 B：复现命令

```bash
cd /Users/zhangzhi/Documents/myproject/Tianshu-harness
# 目录规模
for d in src/*/; do n=$(find "$d" -name '*.ts' -not -name '*.test.ts' | wc -l); \
  l=$(find "$d" -name '*.ts' -not -name '*.test.ts' -exec cat {} + | wc -l); echo "$d $n $l"; done | sort -k3 -rn
# 巨石账本用量表
npx tsx scripts/verify-source-budgets.ts --list
# 前缀预算归因
npx tsx scripts/prefix-budget.ts
```
