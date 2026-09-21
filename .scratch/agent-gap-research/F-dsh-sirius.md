# F. 三个血缘参考项目源码调研（dsh / sirius / sirius-base）

> 目的：找出**机制与细节层面 daluo 还没有的东西**。
> 口径：全部本机只读源码；行数为 `find … -not -path '*/node_modules/*' -not -path '*/dist/*'` 后 `cat | wc -l` 的源码行（不含 node_modules，除非另注）。
> 对照组 daluo：`packages/core` 27.5k 行 + `cli` 3.2k + `server` 6.5k + cordis/cosmokit 3.2k ≈ 40k 行。

---

## 1. 模块地图

### 1.1 dsh（`/Users/zhangzhi/Documents/myproject/deepseek-harness`，`@deepseek-ai/dsh-root` 0.1.6-alpha.2）

**规模**：`packages/` 56 个族 ~1.05M 行 + `apps/` 69k 行（cli/desktop/web/desktop-host）+ `python/`（SDK/runtime）3.8k + `scripts/` 254 个脚本（其中 60 个 `verify-*` 门）。仓库自述是「all-plugin Cordis agent harness」（`AGENTS.md:1`）。

**顶层结构**（族 → 行数 → 职责 → 最有价值的机制）

| 族 | 行数 | 职责 | 机制（file:line） |
|---|---|---|---|
| `core/` | 45,866 | 产品 API 脊柱：`sessions`/`systemPrompt`/`tools`/`agents`/`agentLoop`/`scope` | **增量投影缝** `session/session-projection/src/index.ts:1`；**per-agent scope 化注册** `core/scope`；tool schema 全量目录生成 `docs/tool-catalog.md`（boot 每个 tool 插件读 `ctx.tools.schemas()`） |
| `client/` | 220,381 | Web GUI 浏览器半边：shell/wire/object services/slots/`ui-*`（React 18） | **slots 注册式 UI 扩展** `client/ui-slots`；会话节点渲染器注册 `ConversationNodeDefinition` |
| `experimental/` | 72,119 | 预稳定原型（公开但无稳定性承诺） | `inspector/` 15.6k（运行时自省 UI）；`webworker-runtime/` 13k（浏览器内跑 agent runtime）；`agent-team/` 2.5k |
| `api/` | 48,064 | Remote BFF 装配 + Typert RPC 网关 | **类型图生成 → 强类型 RPC**：`typert/generator` 6.4k 生成 `Remote` namespace；`api/gateway` 4.4k |
| `session/` | 40,830 | 会话数据面：持久化缝 + 后端 + 投影 + 标题 + 统计 + 遥测 | **格式代际 + 相邻迁移链**：`session-format-v0-to-v1`(2,869)、`v1-to-v2`(1,256)、`v2-to-v3`；`session-persistence-jsonl/src/generation.ts:2` 整代独占发布 |
| `subagent/` | 35,797 | 委派子代理族 | **多 provider 同一接口**：in-process / spawn / fork / `subagent-claude-code` / `subagent-codex` / `subagent-dsh-sdk` / `subagent-acp` |
| `llm/` | 37,233 | 模型 provider 族 | `llm/src/index.ts:56` `LlmRuntime` 规范化契约；`token-meter` 1.5k（重放感知的上下文压力计价）；`llm-retry`；`deepseek-llm-api-extensions` |
| `test-support/` | 23,134 | 测试基建 | `session-snapshot` 4.7k（**无 key 录制会话回放**，真 profile 启动）；`client-runtime` 2.8k |
| `extensions/` | 23,525 | 运行时自我修改 | `cordis-host-runner/src/index.ts:124` `DynamicCordisRunnerService`；`tool-cordis` 7.5k |
| `fs/` | 13,988 | 文件系统族 | `tool-fs-search` 1.6k（**打包 ripgrep 走 `ctx.subprocess`**，不经过 shell）；`fs-observation-policy`（read-before-write 用 `fs/*` 事件闸，不改 schema） |
| `subprocess/` | 15,912 | 子进程族 | `subprocess-local/src/spawn.ts:125` 跨平台进程组/树终止；`:37` `scrubbedParentEnv()`；`:270` pid 复用防御 |
| `shell/` | 12,575 | bash/pwsh 执行族 | `shell/src/index.ts:41` 执行器缝；`shell-env/src/index.ts:20` `DSH_*` 环境注入注册表；`tool-bash` 同工具 `run_in_background` 分流接 `ctx.jobs` |
| `typert/` | 15,420 | 类型图 | 生成期 AST → 运行期 registry + 新鲜度门 |
| `sandbox/` | 8,313 | 进程约束缝 | `sandbox/src/index.ts:81` `RunnerFailureRule{allowedExitCodes, runnerFailureSignatures, informationalLines}`；`sandbox-local` bwrap/Landlock/Seatbelt；`sandbox-windows-acl` 1.8k |
| `boot/` | 14,149 | 启动装配 | `app-boot` 3.4k（profile → bundle → patch 分层组合）；`plugin-manager/src/index.ts:131`；`hmr` |
| `terminal/` | 7,076 | 持久 PTY | `terminal/src/index.ts:105` `TerminalSessionService`：owner-scoped 会话、授权、rollback、cleanup |
| `web/` | 7,045 | 搜索/抓取 | `web/src/index.ts:37` provider 缝 + 三个 search provider + http fetch |
| `workflow/` | 6,716 | 工作流 | `workflow-ptc`；`workflow-worker-thread`；`tool-ralph`；`tool-workflow` |
| `preset/` | 6,067 | 每会话 agent 组合 | `agent-presets/src/index.ts:104`：preset = 一份 `cordis.yml`，跨手 `isolate` realm 做服务隔离 |
| `session-query/` | 15,477 | 检索族 | `session-query-sqlite` 1.8k（可丢弃派生全文索引）；`tool-session-query`（5 个只读工具 + workspace 授权） |
| `interaction/` | 5,042 | 人机协作面 | `user-approval`/`permission-presets`/`user-questions`/`tool-ask-user`/`commands` 五个 seam 各自独立 |
| `hooks/` | 4,904 | 外部 hook 桥 | `hooks-claude-code/src/index.ts:38`、`hooks-codex/src/index.ts:39` —— 同一套 hook 协议库 + 两种方言 |
| `schedule/` `webhook/` `jobs/` | 4,722 / 2,059 / 3,636 | 定时 / 外部触发 / 后台作业 | `schedule/src/index.ts:36`；`webhook/src/index.ts:58` `WebhookRuntime`；`jobs` 类无关作业控制 |
| `compaction/` | 9,277 | 压缩族 | `compaction-image-offload/src/image-offload.ts:16`；`compaction-tool-result-pruner`；`compaction-basic` 1.6k |
| `deliverables/` | 2,835 | 回合交付物 | `workspace-changes/src/capture.ts:99` `mutationPath()` |
| `spill/` | 2,539 | 溢出存储 | `spill-policy`；`spill-local/src/store.ts:113`（0700 + `'wx'` + 0600） |
| `util/` | 5,905 | 零依赖工具 | `output-retention`（「我留了什么/我漏了什么」机械库）；`brand`；`atomic-write`；`deferred`/`timeout` |
| `apps/desktop` `apps/web` `apps/cli` | 19,226 / 36,878 / 12,321 | Electron 桌面 / Web 应用 / CLI | CLI 只做 profile 启动 + 插件管理 + 配置检视（`AGENTS.md`「Application launch」：只有 dsh profile 能启动受支持的 Node 应用） |
| `docs/`(73) `scripts/`(254) `.agents/notes/`(2206 md) | — | 文档 / 门 / 决策记录 | 见 §4 |

**Cordis 插件/服务模型（dsh 的「everything-is-a-plugin」到底怎么组织）**

1. **插件 = 实现 Service 的对象**（`docs/cordis-primer.md:9`）：函数 + 可选 `inject`/`apply(ctx)`，或 `Service` 子类。生命周期由 Cordis 挂到当前 context。
2. **context = 服务仓库**：服务用稳定的 `ctx.<key>` 占位（`ctx.tools`、`ctx.llm`、`ctx.sessions`、`ctx.agents`…），**插件之间只按 key 找服务，不 import 具体实现**。全仓 `interface Context { … }` 声明合并出约 120 个服务键；核心几件在 `docs/architecture.md:61` 的 "Core packages" 表（`ctx.sessions`/`ctx.systemPrompt`/`ctx.tools`/`ctx.agents`/`ctx.agentLoop`/`ctx.llm`/`ctx.webhookRuntime`）。
3. **`inject` 声明依赖**：插件等待所需服务出现，**装载顺序由服务依赖表达，不靠手工 boot 排序**。
4. **类型化事件 + 声明合并**：事件名经 `declare module` 合并；派发模式 `emit`/`waterfall`/`parallel`/`serial`/`bail` 五种，且**派发模式是事件公共契约的一部分**（`@mode` 标签被生成器与派发点交叉校验）。`waterfall` 是 around-middleware：调用 `next()` 才委托，不调用即短路（`docs/cordis-primer.md:29`、`:31`）。
5. **注册即 effect**：一切贡献走 `ctx.effect()` / `ctx.on()`，`register()` 必须返回 disposer（`AGENTS.md` Conventions: "Registrations are effects"）。卸载时按 effect 逆序回卷。
6. **能力缝三角色**（`docs/architecture.md:129`）：Service Definition / Service Provider / Consumer，缺一不算缝；只在角色独立演化时才拆包。
7. **组合层**：profile（命名的 bundle 栈）→ bundle（`package.json` 里 `dsh.bundle` 指向 patch 文件）→ `cordis.patch.yml` → `--patch` overlay。覆盖规则是**按 row id 整体替换**，不是深合并（`docs/architecture.md:15`）。
8. **约束**：`AGENTS.md` 明确「**Plugins, not loop changes**」——改 `agent-loop` 必须同步改 `docs/architecture.md`；「**Model-visible ⟺ logged**」——任何进入模型请求的东西必须能从会话日志重建，且有运行时不变量断言它。

**dsh 有、daluo 没有的具体插件/服务**（节选，全部为独立可装载包）

- `extensions/cordis-host-runner` + `tool-cordis`：**模型自己写插件并热挂载**（`DynamicCordisRunnerService`，`index.ts:124`）。
- `boot/plugin-manager`：模型面向的 `plugin_manager` 工具（list/enable/disable/install_bundle/remove_bundle，`index.ts:131`）。
- `experimental/agent-team`：durable roster + task board + mailbox，9 个工具（`spawn_teammate`/`team_task_*`/`wait_agent`）。
- `schedule`：会话内在未来时刻给自己投递消息（`after_seconds`/`at`/`every_seconds`）。
- `webhook`：可信外部事件 → 起 Workspace Session（`WebhookRuntime`）。
- `hooks/hooks-claude-code` + `hooks/hooks-codex`：把 Claude Code / Codex 的 hook 配置接进 dsh 生命周期。
- `subagent-{claude-code,codex,dsh-sdk,acp}`：委派给**别的 agent 产品**而不是递归自己。
- `sandbox-windows-acl`：Windows 上的进程约束后端（除 bwrap/Landlock/Seatbelt 之外）。
- `tool-terminal` 六个工具（open/send/read/signal/close/list）——持久 PTY 是一等能力而非 bash 参数。
- `computer-use` / `browser-use`：独立 provider registry（Stagehand / Playwright MCP / Chrome DevTools MCP / CUA driver）。
- `document/office-to-pdf`、`attachment`（内容寻址 + 图片进模型 + 图片卸载）、`deliverables/workspace-changes`。
- `acp`：Agent Client Protocol 服务端（编辑器接入）。
- `session-title`（LLM 标题）、`session-stats`、`session-turn-outline`、`session-telemetry(-otel)`、`session-log-export`。
- `context/{time-context,tmux-context,session-reference,file-reference,agent-instructions}`：模型可见上下文的独立贡献者。
- `runtime-diagnostics/invariants`：**包自有的运行时不变量注册表**（`packages/runtime-diagnostics/invariants/src/index.ts:70`）。
- `token-meter`：上下文压力/计价的单一服务（`packages/llm/token-meter/src/index.ts:1`）。
- `guard/{repeat-tool-reminder,timeout-policy}`：两个独立 loop 卫生插件（见 §3）。
- `experimental/inspector`（15.6k）：运行时自省 UI。

### 1.2 sirius（`/Users/zhangzhi/Documents/myproject/sirius`）

**定位**：以 MiMoCode 为宿主基座、吸收 wave-agent 能力的**产品级 agent**；`packages/sirius` 是主运行包（含 CLI/TUI/server/插件/ACP），`@sirius/sdk` 是可嵌入引擎。

**规模**：`packages/sirius` 1,364 文件 / 262,079 行（含测试）；`packages/sdk` 40,934 / 174；`packages/shared` 2,853；`packages/ui` 2,963；`packages/plugin` 1,305；`packages/truth-store` 420。`specs/` **186 个 md / 20,501 行**；`TODO.md` 252,776 字节；`docs/use/` 21 篇用户文档。

| 目录 | 行数 | 职责 | 机制（file:line） |
|---|---|---|---|
| `src/cli/` | 31,942 | CLI + **TUI**（185 文件） | `cli/cmd/tui/`：feature-plugins sidebar（`sidebar/context.tsx`、`tps.ts`、`lsp.tsx`、`mcp.tsx`…）、keybind、theme、i18n、dialog/toast |
| `src/session/` | 19,775 | 会话主循环 + checkpoint + guardian + compaction（80 文件） | `compaction-breaker.ts:33` 连续失败熔断；`guardian-{layer,llm,reviewer}.ts`（LLM 裁决的权限守卫，read-only agent + structured output）；`revert.ts`（消息级回滚 + unrevert）；`external-import.ts`（导入 Claude Code / Codex 历史会话）；`budgeted-read.ts`（按 token 预算截断 + 续读提示） |
| `src/provider/` | 8,395 | 33 文件 / 多供应商路由 | 对齐 AI SDK 的模型/路由层 |
| `src/tool/` | 8,106 | 48 文件工具集 | `recoverable.ts`（可恢复失败分类）；`memory-path-guard.ts:20`（checkpoint writer 允许路径白名单）；`codesearch.ts`、`notebook-edit.ts`、`lsp.ts`、`apply_patch.ts`、`bash-interactive.ts`、`agent-jobs.ts` |
| `src/agent/` | 7,635 | agent runner + tool-loop + 引擎调度边界 | `engine-runner.ts`（retry / max_tokens 下调 / `abortedResultHolder`）；`post-process.ts`（structured output 工具） |
| `src/server/` | 7,056 | 43 文件 HTTP/SSE 服务端 | 会话流、steer/follow_up、approve、terminal、worktree |
| `src/plugin/` | 4,520 | 插件系统 | `specs/plugin-capability-seams.md`：Cordis 化三机制（动态装载 / waterfall / scope 隔离） |
| `src/config/` | 3,132 | 五层配置优先级 | — |
| `src/lsp/` | 2,900 | LSP 客户端 | JSON-RPC framing + connection |
| `src/workflow/` | 2,649 | 声明式 fan-out | `runtime.ts` journal 缓存 + `skipAgent`/`retryAgent` + `tokenBudget` |
| `src/eval/` | 2,478 | **评估框架**（21 文件） | `forensics.ts:32`（失败证据打包：events.jsonl + diff + logs）；`llm-judge.ts`；`swebench.ts`/`terminalbench.ts`；`comparison.ts`/`lift-report.ts` |
| `src/memory/` | 1,268 | 记忆检索 | `fts-query.ts:28` `buildFtsQuery`（FTS5 特殊字符 crash 规避 + OR-join + CJK）；`hybrid.ts:28` BM25/向量融合；`team-mem-paths.ts`（两段式路径逃逸防御） |
| `src/permission/` | 2,069 | 20 文件权限体系 | `network-approval.ts`（会话级 host 审批缓存）；`guardian-*`；`protected-paths`；`safe-commands`；`bash-rules` DSL |
| `src/actor/` | 1,820 | 子代理系统 | `spawn.ts`：`resume`/`interrupt`/孤儿 recovery |
| `src/snapshot/` | 778 | **影子 git 快照** | `index.ts:60`：独立 `--git-dir` 影子仓库 + per-key `Semaphore` 锁 + `\0` 分隔二进制 feed |
| `src/patch/` | 680 | patch 解析/应用 | — |
| `src/worktree/` | 615 | git worktree 隔离 | 六种具名错误 + `create`/`remove`/`reset` |
| `src/pty/` | 460 | PTY | Bun/Node 双实现 + `BUFFER_LIMIT = 2MB` + 64KB chunk + 订阅者 fan-out |
| `src/team/` `src/sync/` `src/metrics/` `src/command/` `src/ide/` | 204 / 308 / 223 / 291 / 75 | 团队 / 同步 / 指标 / 命令模板 / IDE 接入 | `command/index.ts` 291 行命令模板系统 |
| `test/guard-*.test.ts` | — | **架构护栏测试** | `guard-no-opencode.test.ts`（剥注释扫字面量）、`guard-no-sdk-import.test.ts`（双向依赖方向）、`guard-unified-tool-context.test.ts`（锁定唯一构造点） |

### 1.3 sirius-base（`/Users/zhangzhi/Documents/myproject/sirius-base`）

**定位**：daluo 的**直接前一代**——「自研基座，彻底重构、完全换血」，只保留单个 `@sirius/sdk` 包。

**规模**：`packages/sdk/src` 366 文件 / 54,321 行；`spec/` 74 个 md；`TODO.md` 51,763 字节；`.sessions/` 77 个目录（真实会话留痕）。

| 目录 | 行数 | 职责 | 机制（file:line） |
|---|---|---|---|
| `src/event/` | 1,554 | **事件契约 + fold 重放** | `schema-version.ts`（`SESSION_FORMAT_VERSION` + `EVENT_MIGRATIONS` 逐级迁移表）；`interrupted-turn.ts:20`（崩溃撕裂 turn 的确定性 synthetic closer：`TOOL_NOT_STARTED` / `TOOL_OUTCOME_UNKNOWN` / `step/end` / `turn/end`）；`checkpoint.ts`、`compaction.ts`、`projection-cache.ts`、`task-gate.ts` |
| `src/loop/` | 1,225 | 声明式 turn/step 编排 | `inbox.ts:1`（双队列 next-turn/next-step + durable splice 事件 + 崩溃后重放重建 + 负索引/NaN 归一化）；`maintenance-fiber.ts`；`runtime-context.ts` |
| `src/tool/` | 6,222 | 37 文件工具层 | `ToolCapability` Provider（`ctx.tools`）+ `tools/pre-execute`/`post-execute`/`result` 事件 + 默认策略监听器 |
| `src/llm/` | 3,090 | 自研 transport | `serialize`/`transport`/`stream`/`retry-policy`/`openai-compatible`（fetch + SSE） |
| `src/session/` | 3,611 | 会话数据面 | persistence / projection / title / stats / telemetry |
| `src/compaction/` | 2,149 | 压缩 | `selectCompactableRange`/`pruneToolResult`/`resolveCompactSpec`/`shouldCompact` |
| `src/workflow/` | 1,910 | 工作流 | 声明式 fan-out（agent/pipeline/parallel）+ 故障隔离 + journal |
| `src/terminal/` | 2,231 | terminal registry + bash 后端 | owner-scoped / 授权 / rollback / cleanup / bounded output / sanitize / readiness / sandbox fence |
| `src/code-runtime/` | 1,754 | 代码执行运行时 | worker_threads + `stripTypeScriptTypes` 位置保持 + busy-time 计量 + heap cap |
| `src/subprocess/` | 2,587 | 子进程 | `scrubbedParentEnv`/`SENSITIVE_ENV_PATTERN`；`OutputCollector`（tail 保留 + spill + offset read/lossy）；`killGroup`/`taskkillProcessTree`/`signalTree`；`linuxProcessGroupHasLiveMembers`（僵尸进程组 quiescent 判定） |
| `src/guard/` | 338 | loop 卫生守卫 | `repeat-tool-reminder.ts`（deep key-sort 规范化参数）；`timeout-policy.ts` |
| `src/invariants/` | 159 | 运行时不变量注册表 | 忠实移植 dsh，加载期校验 allowlist/blocklist 正则（空白/重复/非法即抛） |
| `src/replay/` | 49 | 重放验证面 | `replayFile` + `renderSession`（「会话真相 = 事件日志」的端到端验收） |
| `src/sandbox/` | 699 | 沙箱 | 三档 mode + bwrap/landlock/seatbelt profile + **landlock 三态 full/partial/unusable** |
| `src/memory/` `src/skill/` `src/goals/` `src/schedule/` `src/jobs/` `src/e2b/` | 727 / 1,249 / 1,057 / 1,052 / 645 / 166 | 逐项移植 dsh | `spec/capability-gap.md` 逐项列「upstream 行数 vs 我方行数 + 语义清单 + seam 声明」 |
| `scripts/check-completeness.mjs` | 60 | **完整度门** | 扫 `src/` 找「留口/后续接/待实现/精简版/TODO/FIXME/stub」标记，声称完成的能力留口即 FAIL（白名单 2 个文件） |

---

## 2. 「daluo 没有的机制」清单（三家合并，按影响排序）

> 判据：daluo 的 `packages/core` 零运行时依赖、事件溯源自研；下列条目要么是**语义层面缺**，要么是**工程化层面缺**。逐条给 `文件:行号`。

### A. 会话 / 事件模型

1. **事件格式代际 + 相邻迁移链 + 独占发布**。dsh：`SESSION_FORMAT_VERSION = 3`（`packages/core/session/src/types.ts:88`），v0→v1→v2→v3 各有独立包（`packages/session/session-format-v0-to-v1/` 2,869 行），`session-persistence-jsonl/src/generation.ts:2` 负责「整代编码 → 校验 → 独占发布」，**已提交代际永不重命名/覆盖/删除**（`docs/session-format-status.md`）。daluo 只有版本字段，没有迁移链与代际文件。
2. **未知事件类型的方向感知拒绝 + `ignorable` 信封**。dsh：`packages/session/session-persistence/src/storage-contract.ts:75` —— 事件类型本构建不认识且信封未标 `ignorable: true` 时**拒绝解释整份日志**并提示「可能是更新的 harness 写的」；标了则当不透明记录保留（`session-log-deepseek/src/index.ts:92`）。daluo 没有「日志比代码新」这一维度的处理。
3. **增量投影缝（`ctx.sessionProjections`）**。dsh：`packages/session/session-projection/src/index.ts:1` —— 注册纯 fold 单元，框架负责订阅、per-session watermark 缓存、变更通知；carrier 只读快照。daluo 的 fold 是全量重放，没有可注册的增量投影单元与冷/热恢复。
4. **撕裂 turn 的确定性修复**。sirius-base：`packages/sdk/src/event/interrupted-turn.ts:20` —— 崩溃时未闭合的 turn 生成 synthetic closer（有 tool-call 块无 `tool/call` → `TOOL_NOT_STARTED`；悬空 `tool/call` → `TOOL_OUTCOME_UNKNOWN`），已平衡日志返回空数组（幂等）。daluo 的 JSONL 有 torn-tail 截断，但没有**语义级**的 turn 闭合修复。
5. **durable inbox（输入队列也是事件）**。sirius-base：`packages/sdk/src/loop/inbox.ts:1` —— 双队列 next-turn/next-step，每次 mutation 先归一化校验再落 `agent/inbox/spliced` 事件，构造时从 history 重放重建；sirius：`session/pending-message.ts` 改成 SQLite `session_input` 表（`promoted_seq IS NULL` 天然回放）。daluo 的输入队列是进程内运行态。
6. **协议化外部会话导入**。sirius：`packages/sirius/src/session/external-import.ts` + `claude-import.ts` + `codex-import.ts` + `external-import.sql.ts` —— 双源扫描/去重/resync/分源统计。daluo 无。

### B. 上下文与压缩

7. **重放感知的 token/上下文压力服务**。dsh：`packages/llm/token-meter/src/index.ts:1` —— 单一服务同时服务「请求前压力」与「surface 压力」，anchored baseline 用**与当前 surface 同一路由定价重新计价**，并产出 `contextBreakdown`/`contextPressure`/`tokenUsage` 三个投影。daluo 只有 budget 计数。
8. **旧图片卸载（image offload）**。dsh：`packages/compaction/compaction-image-offload/src/image-offload.ts:16` —— 把最早的图片从消息里卸载成占位，作为纯 message projection 参与 fold。daluo 的 compaction 不区分内容类型。
9. **压缩连续失败熔断**。sirius：`packages/sirius/src/session/compaction-breaker.ts:33` —— 连续失败达阈值后跳过后续注定失败的 compaction LLM 调用（注释写明来源：治理「单 session 50+ 次连续失败、~250K API 调用 waste」）；成功一次清零；key 是 `${sessionID}:${agentID}`。daluo 的 compaction 无熔断。
10. **按 token 预算的读工具**。sirius：`packages/sirius/src/session/budgeted-read.ts` —— 超预算时按比例截断 + 退到最后换行 + 返回「`Read(offset=N)` 续读」提示与全文 token 数。daluo 的 read 截断不返回续读坐标。
11. **工具结果溢出（spill）+ 精确省略元数据**。dsh：`packages/spill/spill-policy/src/index.ts:105` + `packages/util/output-retention/src/index.ts:1` —— retention 库**只回答「留了什么 / 漏了什么」**（`exact`/`unknown` 两种省略语义），明确把「预算截断」与「上游本身不完整 / 权限失败 / 二进制不存在」分开；溢出文件走 0700 + `'wx'` + 0600。daluo 没有独立的 overflow-retention 抽象。

### C. 工具面（数量与语义差异）

12. **工具 schema 目录由真实 boot 生成**。dsh：`docs/tool-catalog.md`（生成器 boot 每个 tool 插件读 `ctx.tools.schemas()`，因为「tool schema 不是静态可知的」），且有 completeness guard：glob `packages/*/tool-*`，新 tool 包没进 manifest 就 FAIL。daluo 无此类生成与门。
13. **工具调用超时是「协作式 deadline」而非竞速**。dsh：`packages/guard/timeout-policy/src/index.ts` —— 工具声明 `timeoutMs` 并承诺遵守 `exec.signal`；wrapper 武装 deadline，把**自己的**超时映射为 `TOOL_TIMEOUT`，且用 `timeoutOf` 作用域化，避免把外层更早的 deadline 误读成自己的超时。
14. **重复调用告警链**。dsh：`packages/guard/repeat-tool-reminder/src/index.ts:42` —— 阈值 `[3,5,8]` 分级提醒（gentle → detailed），只提醒不改写；`argumentsPreviewChars` 默认 500 **限制提醒本身的体积**（否则长命令会无界进下一次请求）；检测键始终用**完整**规范化参数（deep key-sort）。
15. **一次性 shell 与持久 PTY 是两个工具面**。dsh：`packages/terminal/terminal/src/index.ts:105` + `tool-terminal`（open/send/read/signal/close/list 六个工具）与 `tool-bash-persistent`（同工具名换形态，二选一）。daluo 的 bash 只有一次性 + 后台。
16. **结构化编辑与视图工具**。dsh：`tool-str-replace-editor`（view/create/unique-literal-replace/line-insert，独立于 shell/terminal）。sirius：`tool/notebook-edit.ts`（Jupyter 结构化替换，保结构）、`codesearch.ts`。
17. **发现层工具不经过 shell**。dsh：`fs/tool-fs-search` —— `glob`/`grep` 直接 spawn 打包的 `@vscode/ripgrep` 走 `ctx.subprocess`，**不是**后台作业、不经过沙箱 bash（事故 0004 的直接产物）。

### D. 权限与沙箱

18. **可表达「哪一行是非致命的」沙箱失败规则**。dsh：`packages/sandbox/sandbox/src/index.ts:81` `RunnerFailureRule{allowedExitCodes?, runnerFailureSignatures?, informationalLines?}` + `diagnostics.ts:68` —— 先按退出码门控、再按**大小写不敏感整行精确**排除信息性行，最后才认致命签名。事故 0004 就是「Landlock 部分强制通知 + 任意非零退出」被误判成 `SANDBOX_UNAVAILABLE`。daluo 的沙箱判定没有这一层表达力。
19. **审批不削弱沙箱；沙箱失败不冒充子进程失败**。dsh：`bash-sandbox` 直接 spawn provider argv，**启动前被拒走 spawn-error 通道**（而不是靠本地化 shell 诊断文本 + 文本匹配）。sirius：`tool/webfetch.ts:90` —— SSRF 硬约束**先于**审批缓存（内网地址不触发 ask、不进缓存），且缓存命中仍每次重跑 SSRF（防已批准 host 的解析变化）。
20. **LLM 裁决的权限守卫（Guardian）**。sirius：`session/guardian-llm.ts` + `guardian-reviewer.ts` + `permission/guardian-{cache,parse,policy,prompt}.ts` —— guardian agent 自身 `toolAllowlist=[]`（**无工具可执行，guardian 不能作恶**），read-only 内联构造、不注册进 agent 表；结论走 structured output。daluo 有 Guardian，但「自身不可作恶」这一层构造约束需核实。
21. **环境脱敏是 spawn 的默认动作**。dsh：`packages/subprocess/subprocess-local/src/spawn.ts:37` `scrubbedParentEnv()`，drop `*KEY*`/`*SECRET*`/`*TOKEN*`/`*PASSWORD*`；`docs/defensive-patterns.md`「Never hand untrusted output the ambient environment or predictable paths」。daluo 的 bash 有环境处理，但没有「默认脱敏 + 显式 tombstone 覆盖」的契约表述。

### E. 子代理 / 编排

22. **一个 `ctx.subagents` 缝换掉整个委派世界**。dsh：`packages/subagent/` 下 in-process / spawn / fork / claude-code / codex / dsh-sdk / acp **七种 provider 同接口**，`tool-subagent` 的 `toolName`、`modelSelectionSettings`、`backgroundMode` 都是装载期 config。daluo 的 subagent 是单一实现。
23. **Agent Team 作为一等协调缝**。dsh：`packages/experimental/agent-team/src/index.ts:40` `ctx.agentTeams` —— durable roster + task board + mailbox，事件为 `team/member`、`team/message/queued`、`team/message/delivered`、`team/task`；model 侧 9 个工具全部 scope 到 implicit Lead 与 durable teammate。daluo 的 Agent Team 无 durable roster/task board 事件面。
24. **工作流有 per-agent 跳/重试与 token 预算门**。sirius：`workflow/runtime.ts` 有 journal 缓存、`skipAgent({runID,agentIndex})`、`retryAgent`（命中缓存但被 retry 强制重跑）、per-run `tokenBudget` + guest 脚本可读 `budget()`。dsh：`workflow-ptc` + `workflow-worker-thread` + `tool-ralph`。daluo 的 workflow DAG 无这些。
25. **定时自唤醒**。dsh：`packages/schedule/schedule/src/index.ts:36` + `schedule_create/delete/list` 三工具 —— 会话内 `after_seconds` / 绝对 `at` / 限制速率的 `every_seconds`，交付是会话内（`session-local delivery` 显式披露）。daluo 无。
26. **外部事件入站**。dsh：`packages/webhook/webhook/src/index.ts:58` `WebhookRuntime` —— 验证 + 可信规则 + fire-and-forget 起 Workspace Session。daluo 无。

### F. 记忆与检索

27. **FTS5 查询构造的实战取舍**。sirius：`packages/sirius/src/memory/fts-query.ts:28` —— 注释逐条写明：FTS5 MATCH 语法自带操作符，原始用户串会 **crash parser**；用 Unicode regex 分词 + 短语引号包裹 + **OR-join**（AND-join 在一个描述性词缺席时会把「7 个 token 命中 6 个」的查询归零；实测 80 篇真实记忆里 AND 对几乎所有多词查询返回 0，连「permission deadlock」都查不到）；`\p{L}` 含 CJK；无可用 token 时返回 null 表示空查询。daluo 的 n-gram FTS 无这套成文取舍。
28. **检索结果的结构化回指（citation）**。sirius：`memory/service.ts` 的 `withCitation` —— `scope==="sessions"` 时派生 `rollout_ids=[scope_id]` + `entries=[{path,type}]`，渲染成 `<memory_citation>…</memory_citation>` 块。daluo 的 session_search 无回指块。
29. **记忆路径的两段式逃逸防御**。sirius：`memory/team-mem-paths.ts` —— `sanitizeTeamMemKey`（拒 null 字节 / URL-encoded traversal / NFKC 归一化攻击 / 反斜杠 / 绝对路径）+ `assertTeamMemWritePath`（先 resolve containment 防 `..` 与**前缀攻击**，再 realpath 后 `isPathInside` 防 **symlink 逃逸**）。`tool/memory-path-guard.ts:20` 另有 checkpoint writer 的**正向白名单**（`<pid>/pinned.md` 这类旧名会在写入时被拒）。
30. **可丢弃派生索引的物理表达**。dsh：`packages/session-query/session-query-sqlite/src/index.ts:72` —— 索引路径由 launcher 拥有、**每进程一份、可丢弃**。daluo 的 `spec/derived-index.md` 已有同向约束，但缺「一次进程一份、由 launcher 拥有」的物理形态。

### G. provider 工程化 / 可观测性

31. **provider 契约归一化在 runtime 层**。dsh：`packages/llm/llm/src/index.ts:56` —— adapter 可以 throw 或发 `finish{kind:'error'|'aborted'}`，但 `LlmRuntime.stream()` 对模型请求失败**只**暴露终态 finish chunk，中间件/消费者缺陷仍然抛；`docs/defensive-patterns.md`「Honor public contracts on BOTH sides」要求「用真实消费者跑遍每一种来源形态」。daluo 的 transport 无这层显式归一化契约。
32. **自研 OTLP + PII 分档 + 增量上报 + sha256 去重**。sirius：`session/telemetry.ts` + `project/bootstrap.ts` 订阅 `AgentTelemetrySpan` → OTLP/jsonl 导出，flags `SIRIUS_TELEMETRY_OTLP`/`SIRIUS_TELEMETRY_PII`/`SIRIUS_TELEMETRY_JSONL_PATH`（默认关，opt-in）；span 层级 run→step→generation→llm→tool + ALS 传播 + GenAI 语义 + CostTracker。dsh 有 `session-telemetry-otel` + `token-meter`。daluo 无遥测导出。
33. **包自有的运行时不变量注册表**。dsh：`packages/runtime-diagnostics/invariants/src/index.ts:70` —— `ctx.invariants` 服务，每个包从 `./invariant` 伴生入口注册检查；**空 checker、只查服务存在性、只查插件元数据/effect、只查固定示例都被 AGENTS.md 判为非法**（`packages/AGENTS.md`）。sirius-base 已忠实移植（`src/invariants/index.ts`）。daluo 无。

### H. 产品壳（TUI / desktop / IDE / server）

34. **TUI 是一等产品面**。sirius：`packages/sirius/src/cli/cmd/tui/`（185 文件 / 31.9k 行）—— feature-plugins sidebar（context / tps / lsp / mcp / files / todo / task / goal）、keybind 抽象、theme 上下文、i18n、dialog/toast、prompt 上下文。daluo 有 TUI，但规模与插件化程度差异大。
35. **影子 git 快照 + 消息级 revert**。sirius：`packages/sirius/src/snapshot/index.ts:60` —— 用独立 `--git-dir` 建影子仓库（不污染用户 `.git`）、per-key `Semaphore` 串行、`list.join("\0")` 二进制 feed；`session/revert.ts` 提供 `revert`/`unrevert`/`cleanup`。daluo 无。
36. **worktree 隔离作为会话能力**。sirius：`src/worktree/index.ts`（六种具名错误 + create/remove/reset）。daluo 无。
37. **桌面 / ACP / 编辑器接入**。dsh：`apps/desktop`（Electron，随包携带精确的 dsh 生产运行时 + 独占 `$DSH_HOME/profiles/desktop`）、`packages/acp/acp`（1,822 行 ACP 服务端）、`host/open-in-app`（1,714 行）。sirius：`src/ide/index.ts`、`cli/cmd/{mcp-serve,web,serve}.ts`。
38. **UI 扩展是注册式的**。dsh：`client/ui-slots`（1,964 行 slot registry）+ 每个 `ui-*` 包注册节点渲染器；`AGENTS.md` 要求「Design each tool's UI presentation up front. Host presenters stay pure」。daluo 的 server 是整体式。

### I. 工程基建（构建 / 测试 / 发布 / 文档）

39. **无 key 录制会话回放测试 + 快照所有权**。dsh：`packages/test-support/session-snapshot`（4,654 行）+ `pnpm run test:snapshot`（真 profile 启动、keyless 重放）+ `snapshots/AGENTS.md` 规定「顶层目录留给会话驱动用例，其他期望输出归 owner-local」；`pnpm run test:expected` 是 owner-local 进程期望。daluo 只有 vitest。
40. **决策记录（Agent Notes）与事故复盘（Post-mortem）是强制的**。dsh：`.agents/notes/` **2,206 个 md**（`implemented/`/`proposed/`/`rejected/`/`archived/`），`AGENTS.md` 规定「Create Agent Notes only for durable decision rationale」、**归档笔记冻结、不得编辑或当作现行权威**；`docs/postmortem/0001-0004` 四篇事故报告，每篇固定结构：Executive summary / Impact / Timeline（**带事件日志 seq 号作为证据**）/ Root cause / Guardrails added / Lessons。daluo 的 CLAUDE.md 已把「spec 同 commit」写成硬要求，但**没有 postmortem 体例**。
41. **60 个 `verify-*` 静态门 + 生成物新鲜度门**。dsh：`scripts/` 254 个脚本里 60 个 `verify-*`，覆盖 doc-sync、tool-catalog 新鲜度、cordis 配置合法性、导出 JSDoc、UI i18n、文档预算（`verify-doc-budgets`）、application entrypoints 等。sirius-base：`check-completeness.mjs`（留口标记门）。daluo 有 `check:erasable` 等，但门数量与覆盖面差异大。
42. **架构护栏测试**。sirius：`test/guard-no-opencode.test.ts`（**剥注释后扫字面量** + 白名单存在性）、`guard-no-sdk-import.test.ts`（双向依赖方向）、`guard-unified-tool-context.test.ts`（锁定唯一构造点）。这类「结构性事实必须可执行」的做法对 daluo 的 compat-guards 有直接参考价值。
43. **分片覆盖率门与重复度门**。dsh：`pnpm run test:coverage` 对 `packages/*/*/src` 做 **per-file 100%**；`pnpm run duplication` 用 jscpd 做跨文件 TS 克隆检测；`pnpm run hygiene`（publint + workspace/package/dependency 检查 + NodeNext 消费者检查）。
44. **发布工程化**。sirius：`docs/publish-sirius-packages.md` 记录发布流程与踩坑；`script/{release,changelog,version,publish}.ts`；sdk 发布收敛为只发 `@sirius/sdk` 的薄脚本（S5 删 `@sirius/types` 独立包 + `sirius-tools` 空壳）。

---

## 3. 「细节做到位」样本（边界 / 异常 / 失败 / 并发）

| # | 位置 | 一句话说清细节 |
|---|---|---|
| 1 | dsh `packages/session/session-persistence/src/storage-contract.ts:75` | 遇到本构建不认识的**必需**事件类型时**拒绝解释整份日志**并提示「可能是更新的 harness 写的」，而不是跳过或猜测；只有作者标了 `ignorable: true` 才当不透明记录保留。 |
| 2 | dsh `packages/session/session-persistence-jsonl/src/generation.ts:2`、`:114` | 迁移期间历史代际的 revision 变了会抛 `historical session generation changed during migration`；编码 → 校验 → **独占**发布，且每次调用共享同一成功/失败结果（single-flight）。 |
| 3 | dsh `packages/guard/timeout-policy/src/index.ts`（`TOOL_TIMEOUT` / `timeoutOf`） | 把自己的超时用**专属 code 作用域化**，所以外层 `tools/execute` wrapper 先到期的 deadline **不会被误读成自己的超时**，而读作普通上游取消。 |
| 4 | dsh `packages/guard/repeat-tool-reminder/src/index.ts:42`、`:57` | 提醒文本里引用的参数**截断到 500 字符**（长命令不会无界进下一次请求），但检测键永远用完整规范化参数；`PLUGIN_SOURCE` 标签是 load-bearing —— 缺标签会把上下文渲染成用户 prompt。 |
| 5 | dsh `packages/sandbox/sandbox/src/diagnostics.ts:68` | 分类顺序是「退出码门控 → 大小写不敏感**整行精确**排除信息性行 → 才认致命签名」；正是为了修事故 0004（Landlock 部分强制通知 + ripgrep 退出 1 被误判为沙箱不可用）。 |
| 6 | dsh `packages/subprocess/subprocess-local/src/spawn.ts:125`、`:220`、`:270` | 跨平台进程树终止：POSIX 用 `process.kill(-pid, sig)` 打整个进程组、Windows 用 `taskkill /T /F`；两者都**刻意不检查结果**（树已消失 / EPERM 都吞掉以保 teardown 幂等）；并用 pid + 启动时间校验防 **pid 复用**顶替。 |
| 7 | dsh `packages/spill/spill-local/src/store.ts:113` + `attachment/attachment-local/src/store.ts:206`、`:323` | 溢出/附件目录 0700、文件 `O_CREAT\|O_EXCL\|O_WRONLY` + 0600、写临时文件 → fsync → **硬链接入位** → digest 校验 EEXIST 去重；注释明写「可预测的世界可读路径招引 symlink race 与泄露」。 |
| 8 | dsh `packages/fs/fs-local/src/fsio.ts:156` | 创建文件时**前后各检查一次**「路径的祖先里有没有 symlink」，把 TOCTOU 窗口压到最小；`fs-local/src/index.ts:269` 对「rename 与 stat 之间被并发 unlink」有 sentinel version 兜底。 |
| 9 | dsh `docs/defensive-patterns.md`「Report orthogonal outcomes independently」 | 一个进程可以**同时**超时且退出 0（它自己 trap 了信号）—— `timedOut`/`signal`/`exitCode` 必须各自独立上报，**绝不把某个标志的报告嵌进另一个分支**，否则调用方会把被截断的运行读成干净成功。 |
| 10 | dsh `docs/defensive-patterns.md`「Dispose must reach quiescence」 | teardown 只发 kill/abort 就返回会留孤儿：清理必须 async 并 **await 子进程真的退出**（kill → await `done`），且**先关监听器/通知注册表再杀**，让迟到的完成保持静默。 |
| 11 | dsh `packages/util/output-retention/src/index.ts:1` | retention 库主动**只**回答「我留了什么、我漏了什么」；`truncated` 严格等于「因为预算被省略」，权限失败/二进制缺失/上游部分失败**必须留在 tool 域字段**里，绝不折进 `truncated`。 |
| 12 | dsh `docs/postmortem/0003-web-agent-gui-feedback-loop.md` | 事故报告完全以**持久化事件日志的 seq 号**为时间线证据（「初始请求头 seq 6；交接 / 裸 Vite 启动 / 替代宿主启动分别是 seq 30939 / 31865 / 34309」），而不是从后来的叙述反推意图；并明确本次调查**没有重启或修改只读的 3081/3082 试验服务**。 |
| 13 | sirius `packages/sirius/src/memory/fts-query.ts:28` | 注释用实测数据解释为什么用 OR 而不是 AND（80 篇真实记忆里 AND 对几乎所有多词查询返回 0），并说明为何必须逐 token 加短语引号（FTS5 操作符会 crash parser）。 |
| 14 | sirius `packages/sirius/src/tool/webfetch.ts:90-101` | SSRF 硬约束**放在审批缓存之前**：内网/回环地址直接拒、不触发 ask、不进缓存；且**缓存只跳过审批提示**，SSRF 每次请求都重跑。注释还记录一个 UX bug 修正：`Effect.tryPromise(fn)` 会把原始 message 吞成 "An error occurred in Effect.tryPromise"，改对象形态才保留具体 SSRF 原因。 |
| 15 | sirius `packages/sirius/src/session/compaction-breaker.ts:20` | `resolveMaxFailures` 用 `Math.max(1, cfg?.max_failures ?? 3)` 做**防御性下限**，并写明理由：直接调用方传 0/负值会让 `max=0` → `shouldSkip` 永远 true 的退化。 |
| 16 | sirius `packages/sirius/src/tool/recoverable.ts` | 「可恢复失败」是显式类别：模型下一轮能自己修（坏参数、畸形 shell 调用、不存在的 task/actor id）→ TUI 静默渲染（划掉、不报红），但完整可行动消息仍作为工具结果流给 agent；判定先 `instanceof` 再退到结构化 `recoverable === true`，并**在注释里承认**结构检查会误伤携带该字段的普通对象（判为可接受的防御性兜底）。 |
| 17 | sirius `packages/sirius/src/session/budgeted-read.ts` | 截断时按 `ratio * 0.95` 留余量再退到**最后一个换行**，并在提示里给出精确续读坐标 `Read(path, offset=…)` 与全文 token 数。 |
| 18 | sirius `packages/sirius/src/snapshot/index.ts:60` | 影子快照用独立 `--git-dir`（不碰用户 `.git`）、`git` 调用**永不抛**（catch 成 `{code:1, stderr: message}` 的普通结果）、per-key `Semaphore` 串行化、路径列表用 `\0` 分隔喂 stdin。 |
| 19 | sirius-base `packages/sdk/src/event/interrupted-turn.ts:20` | 崩溃撕裂日志的修复是**确定性且幂等**的：tool-call 块无 `tool/call` → `TOOL_NOT_STARTED`，悬空 `tool/call` → `TOOL_OUTCOME_UNKNOWN`，未闭合 step/turn → 补 `step/end`/`turn/end`；已平衡日志返回空数组。 |
| 20 | sirius-base `packages/sdk/src/storage/jsonl.ts:31` | `appendEvent` 失败时**回滚到写入前 size**（`handle.truncate(before.size)`），且回滚本身失败也**不吞掉原始写错误**；`loadEvents` 对损坏行 fail loud（注释：「一条损坏的真相必须让使用者知道」），`repairTornTail` 只容忍最后一行。 |
| 21 | sirius-base `packages/sdk/src/loop/inbox.ts:54` | durable splice 的归一化对齐 dsh：负索引 / `NaN` / 越界全部 clamp，**空变更（0 删 0 插）不落事件**，跨两队列校验 message id 唯一性。 |
| 22 | sirius-base `packages/sdk/src/invariants/index.ts:56` | 配置正则在加载期全量校验：空白 / 前后空格 / 重复条目 / 非法正则**立即抛**（fail loud），而不是静默忽略某个 pattern 导致某包的不变量悄悄不跑。 |
| 23 | dsh `AGENTS.md`「An empty `catch` names the error」 | 空 catch 必须**点名**它吞了哪个错误以及为什么，且 `try` 里只允许一条语句 —— 把「我知道这里会抛，我故意吞」变成可评审的显式声明。 |
| 24 | dsh `docs/defensive-patterns.md`「Contain callback exceptions in the dispatcher」 | 用户提供的 listener 抛错**不得 reject 它所在的 promise、也不得饿死它后面的 listener**：派发循环整体 try/catch + 记日志，一个坏订阅者永不破坏核心生命周期。 |

---

## 4. 已知教训 / 事故记述 / 自认技术债

### 4.1 dsh：事故复盘 + 硬获 bug 类规则

**`docs/postmortem/` 四篇（每篇都修完并加了门）**

- **0001 ACP `export default` 丢掉 `inject`**：命名空间插件多写一行 `export default apply`，Loader 的 `unwrapExports` 优先取 `.default`，于是 `inject` 被丢弃 → 真实编辑器一连上就崩。**178 个单测 + 100% 行覆盖全绿仍漏**，因为所有测试都手工挂载，绕过了真实 Loader 路径。修法：无 key 的真实 Loader 覆盖 + 包级规则 + 静态门。
- **0002 `!!js` 只对 plugin `config` 插值**：`disabled: !!js …` 里的表达式对象恒为 truthy，于是文件系统栈**被永久禁用**；而快照刷新把结构化 `UNKNOWN_TOOL` 当成新期望输出接受了 —— 「快照套件证明的是**回归的确定性回放**，而不是成功行为」。修法：显式 overlay + `verify-cordis-config` 拒绝 entry metadata 里的表达式节点 + `dsh-session-snapshot` 拒绝 `UNKNOWN_TOOL`。
- **0003 Web agent 验收了替代服务器而非当前 GUI**：`window.__DSH_BOOT__` 只由完整宿主注入，所以裸 Vite 的 HTTP 200 不代表应用就绪；agent 还用 shell `&` 起后台进程，使作业身份 / 完成通知 / 清理全部失效。修法：把当前 URL 与运行模式做成模型可见 + shell 可查询（`app:web-surface` prompt 段 + `$DSH_WEB_URL`），独立 Vite 在配置期就拒绝启动。
- **0004 Landlock 部分强制通知被误判**：见 §3 第 5 条。修法引入 `RunnerFailureRule`；并诚实记录**残余风险**：stderr 仍是带内归因通道，受限子进程可以故意复现 runner 的门控致命行与退出码，「更严格的合取避免了本次事故的意外冲突，但不验证写入者身份；带外状态协议是独立的加固工作，不是沙箱绕过修复」。

**`docs/defensive-patterns.md`（33 行，逐条标注「这条规则实际发布过或差点发布」）**：正交结果独立上报 / 公共契约双侧归一化 / 异步状态不是同步状态 / Dispose 必须到达 quiescence / 派发器必须容纳回调异常 / 不可信输出不得拿到环境与可预测路径 / 链接形状路径必须用 unlink（`rmSync(link)` 在 Windows junction 上抛 `ERR_FS_EISDIR`，递归删除可能穿进目标）。

**自认的边界**：`docs/postmortem/0004` 明确列出**未修**的部分；`packages/AGENTS.md` 明确「空 checker、只查服务存在性/插件元数据/effect/固定示例的不变量都是无效的」—— 即承认过「写个假门」这种作弊路径。

### 4.2 sirius：自认的质量债（全在 `TODO.md`，252KB）

1. **「test 全绿才提交」实际执行口径退化为「不引入新 fail」**（`TODO.md` 当前优先级节）：基线一度 32 fail（后清偿到 50→0，4 个根因），flaky 与 pre-existing fail 的边界越拖越模糊，多个模块出现「1 flaky 单独跑 pass」备注。原话：「铁律『test 全绿才提交』当前实际执行口径是『不引入新 fail』而非全绿」。
2. **组合行为零 e2e 验证是最大质量盲区**：Phase 10/12 落了大量运行时行为改动（权限三态 / tool budget / sibling abort / compaction 熔断 / nudge 管道），各自有单测但组合行为无验证。
3. **安全特性生效状态曾被夸大**：`TODO.md` P1 明确要求区分「已生效防护」（protected-paths、forced-ask、deny-read 硬约束）与「等沙箱激活 / 仅类型层」（safe-commands 无沙箱时 inert、Guardian 仅类型 + 断路器），并要求「状态标记与文档不得让后者产生『已完成防护』观感」。
4. **测试基础设施并发隔离不足**：`failed subtask preserves metadata` 等用例的根因被定位为「TestLLMServer 测试基础设施在 session 目录并发资源竞争下的响应时序错位」，**非产品逻辑 bug**；尝试加固断言无效，判定修复成本高、记录为「已知 flaky 待专项」。
5. **中间层反复重构的教训**：删 `agent-core-sdk`（约 1.4 万行 / 110 文件）后，又判定「桥接/转换逻辑仅换位置（换皮）不算去层」，7 个工具下沉被 defer（`specs/refactor-s3-b-defer.md`）。为此在 `CLAUDE.md` 立了**「质疑抽象消除」**条款：删中间层前必须论证复杂度真正减少且可测性不损，Claude 须**大胆质疑开发者基于直觉的「去层」结论，不顺从**。
6. **大小写敏感导致的权限回归**：工具名 PascalCase 与内部 id 小写双轨，权限通道一度大小写敏感匹配失效（commit `039db85e`）；修法是「恢复 PascalCase + 权限通道全 `.toLowerCase()` 归一化」。
7. **环境特定缺陷污染全局测试**：`seatbelt.ts` 的 ESM `require("node:os")` 在 `SIRIUS_SANDBOX_ENABLED=true` 时崩，**污染全部 bash 测试**。
8. **职责冲突导致重复压缩**：`max_tokens` 下调与 `reactiveCompact` 职责冲突（有可下调 maxTokens 时优先下调，无才 compact）。
9. **文档/规格膨胀**：`TODO.md` 252KB、`specs/` 186 篇 / 20.5k 行；`docs/` 与 `specs/` 的边界靠人工维持。sirius 已经历一次「去 opencode 化」（Phase A~G 七次提交 + `guard-no-opencode.test.ts`）来清除品牌与死代码残留。

### 4.3 sirius-base：自认的债（daluo 的 CLAUDE.md 逐条记了）

daluo `CLAUDE.md` 的「背离清单」直接引用这三条，本仓库源码可验证：

1. **loop 硬编码分支**：sirius-base 自己的 `AGENTS.md` 红线写着「禁止在 `loop` 里硬编码 overflow/compaction/fork/text-loop 分支」，但实现仍留有这些分支（`src/loop/` 1,225 行 vs. `src/session/` 3,611 行里的 overflow/compaction 逻辑）。daluo 的对策：**分支必须是 Step 不是 if**。
2. **双 DI 体系**：sirius 主仓是 Effect `Context.Service` + vendor Cordis 双栈桥接（`src/effect/` 1,532 行 + `src/plugin/cordis-ctx.ts`）；sirius-base 用 npm cordis 但渗透成结构依赖。daluo 的对策：唯一 DI = fork 的 `@daluo/cordis`。
3. **碎片化补丁 + spec 脱节**：sirius-base 430 commit 里 A39 独占 55 个；`spec/complete-gap.md` 的行数标注与实际不符、`scripts/check-completeness.mjs` 曾失效。daluo 的对策：spec 与实现同 commit + pre-commit 强制 + 「规则必红过」（新增闸必须附「塞违规样本 → 变红」的记录，含退出码）。
4. **产品层空壳**：sirius-base 承诺 50+ provider 只做了 1 个、无 TUI；`spec/complete-gap.md` 里 `cli（TUI）12533 → 0`、`provider（50+）8428 → 60`、`eval 2478 → 0`、`extensions 15270 → 0` 均为 ❌/⚠️。daluo 的对策：先做最小可跑闭环，不铺空壳。
5. **SQLite 渗透成第二真相**：sirius-base 承诺 JSONL、实际 `session_events` 进 SQLite（daluo `CLAUDE.md` 明确点名，并区分「禁的是当真相，不是引入 SQLite」）。daluo 目前的 `spec/derived-index.md` 已把边界写成「删掉它会不会丢信息」。
6. **能力吸收「偷工减料」史**：sirius-base `AGENTS.md` 专门立了「**能力吸收铁律**」8 条（完整转换不是简化 / 规模同量级 `N/10 = 未完成` / 先读上游完整实现再动手 / 禁止伪完成 / 一次到位 / 验收 = 逐项对照 + 规模证据 / 能真正运行才算完成 / subagent 独立自审）—— **这套铁律本身就是前一轮偷工减料的产物**。源码里可直接看到反例被记录：`A32 todo` 自审「初轮抓 P1 投影读回无测试 + **spec 宣称过度**」；`A15 terminal`「移除 `JobRegistry.reported/report` 软死字段」；`A39 tool-bash`「终审初审抓 **P0 后台沙箱逃逸**（`run_in_background` 分流漏 confine —— 旧 Manager 有而重写漏掉的真实回归）」；`A39 S2` 修 `landlock` parity。
7. **「subagent 自审」也会失守**：`A17 subprocess` 初审 FAIL（terminal 环境双 scrub 泄漏 + Linux 僵尸进程组缺口）；`A23 preset` 初轮抓 P0「session 落盘只写不读」；`A39 S1` 抓空串 callId seam；说明这道闸本身需要多轮才收敛。
8. **`spec/complete-gap.md` 的口径修正史**：`A39 S0` 专门写了一份评估报告去「修正『3945 → 53 无 OS exec』陈旧口径」，并逐符号重估出 7S+2M+1L 真缺口；说明**规格里的数字会腐坏，必须定期重新评估**。

### 4.4 三仓共同的「元教训」（daluo 应直接吸收）

1. **假绿比红更危险**：dsh 事故 0001（178 测试 + 100% 覆盖全绿）与 0002（快照套件「证明回归的确定性回放而非正确行为」）都属这一类。修法不是「更小心」，而是**让测试走真实路径**（真 Loader 启动 / 真 profile / 真子进程 / 真浏览器）。
2. **闸必须自证能失败**：sirius-base 的 `check-completeness.mjs` 在 daluo `CLAUDE.md` 里被记为「spec 与 check 失守」；dsh 的 60 个 `verify-*` 与 sirius 的 `guard-*.test.ts` 都把「结构约束」变成可执行断言。daluo 的「规则必红过」方向正确，且要求写退出码。
3. **边界必须用可表达的类型写出来**：事故 0004 的根因不是判断写错，而是**结果类型只能表达「一袋子子串」**，无法表达「Landlock 失败必须是退出码 125」「信息性行是同一前缀下的精确整行」。修法是把规则升成结构（`RunnerFailureRule`）。
4. **「换个位置的桥接」不是去层**：sirius `specs/refactor-s3-b-defer.md` 的判据值得直接引用：**「执行体 >80% 由深层服务承载 + 上层只拿 pass-through + 无通用消费面 = 换皮」**。
5. **把模型可见性与日志绑定**：dsh `AGENTS.md`「Model-visible ⟺ logged」+ 运行时不变量断言；事故 0003 的修法是「把当前 URL / 运行模式做成**模型可见**且 **shell 可查询**」。daluo 的第一原则（事件日志唯一真相）与此同源，但缺「模型可见即已记录」的**机械断言**。
6. **决策理由要落下成文，且归档后冻结**：dsh 2,206 篇 Agent Notes + 4 篇 postmortem；sirius 186 篇 specs；sirius-base 74 篇 spec。daluo 的 `spec/` 已有 60+ 篇，缺的是**事故复盘体例**（固定结构 + 事件日志 seq 证据 + Guardrails added + Lessons）。

---

## 附：本次调研的方法与边界

- 结构探测：`ls` / `find -maxdepth 2` / `ls packages/*/*/`；行数：`find … -not -path '*/node_modules/*' -not -path '*/dist/*' -exec cat {} + | wc -l`。
- 定点读取：优先读 `AGENTS.md` / `CLAUDE.md` / `README.md` / `docs/architecture.md` / `docs/*-primer.md` / `spec/complete-gap.md` / `TODO.md`，再按名字定位关键源码文件头部 JSDoc 与导出清单。
- **未做**：逐文件通读、跑任何测试或构建、修改任何仓库（全程只读）。因此 §2 中少数条目标注了「需核实」（如 daluo Guardian 的自身构造约束），其余条目均有 `文件:行号` 支撑。
- 未覆盖：dsh `apps/*` 客户端内部实现细节、sirius `src/provider` 33 个文件的逐供应商差异、sirius `src/cli` 的 TUI 组件逐项清单、三仓 CI 工作流文件。
