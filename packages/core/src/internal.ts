/**
 * `@daluo/core` 的**内部入口**（`@daluo/core/internal`）：本仓各包（cli/server）与测试用的实现面，
 * **不是 SDK 契约、无兼容承诺**——这里的东西随时可能改名/消失，签名也可能变。
 *
 * **为什么存在**：策展入口（`src/index.ts`）只保留对外契约；但 monorepo 里 cli/server 确实需要
 * 拿到管道件（项目布局、policy 派发、工具实现、诊断探针……）。`exports` 又不许子路径深引，
 * 于是给内部件一个**显式的**门，而不是把契约面撑大或让内部包走跨包相对路径。
 *
 * **规则**：从策展入口「降级」到这里的符号是无痛的；反过来（从这里提到策展入口）是**加号**，
 * 不是破坏性变更。所以拿不准时放这里，别放上面。
 *
 * 内容 = 收窄前的原 `export *` 清单（逐字保留，确保没有符号在收窄中丢失）。
 */
export { Context, Service } from '@daluo/cordis'
export { 是回环地址 } from './llm/env.ts'
export * from './agent/tool-groups.ts'
export * from './session/event/schema.ts'
export * from './session/fold.ts'
export * from './session/storage/jsonl.ts'
export * from './session/storage/jsonl-salvage.ts'
export * from './session/storage/atomic-file.ts'
export * from './git/facts.ts'
export * from './git/branches.ts'
export * from './git/commit.ts'
export * from './telemetry/otlp.ts'
export * from './telemetry/config-file.ts'
export * from './telemetry/types.ts'
export * from './agent/background.ts'
export * from './agent/command-stream.ts'
export * from './agent/interface-requests.ts'
export * from './agent/orphan-reaper.ts'
export * from './agent/ports.ts'
export * from './agent/proc-info.ts'
export * from './session/event-log.ts'
export * from './session/writer-lock.ts'
export * from './session/log-ref.ts'
export * from './session/agent-session.ts'
export * from './workspace/snapshot.ts'
export * from './workspace/file-lock.ts'
export * from './workspace/runaway-path.ts'
export * from './workspace/worktree.ts'
export * from './workspace/dir-size.ts'
// 未识别的 `DALUO_*` 环境变量（issue #45）：CLI 四处入口用它出声，名单是注册表的生成物
export * from './config/unknown-knobs.ts'
export * from './session/compaction.ts'
export * from './session/reclaim-gate.ts'
// 压缩策略的单一来源 + 摘要尾部指令（2026-10-16 刀17e `/compact`）：CLI 是**第四个**调用方
// （前三个在 core 里：预算主动压 / 溢出紧急压 / 议会场末压），它自己决定「带不带 LLM 摘要、要不要 force」。
export * from './session/compaction-policy.ts'
export * from './session/compact-prompt.ts'
export * from './session/lifecycle.ts'
export * from './session/external-import.ts'
export * from './session/recovery.ts'
export * from './session/stale-asks.ts'
export * from './session/revert.ts'
export * from './session/tree.ts'
export * from './session/branch-summary.ts'
export * from './session/labels.ts'
// 读位（`D-17`）：会话读位的存储件。策展面只要那 11 个符号（`index.ts` 已收窄），内部面给全 ——
// 「收窄不许丢符号」那道闸就是靠 `internal` 是超集来兜的。
export * from './session/read-positions.ts'
export * from './session/reminders.ts'
export * from './agent/host-scope.ts'
export * from './session/commands.ts'
export * from './session/builtin-commands.ts'
export * from './session/token-estimator.ts'
export * from './session/usage.ts'
export * from './session/pricing.ts'
export * from './session/cache-observability.ts'
export * from './perf/slow.ts'
export * from './session/auto-title.ts'
export * from './session/compress.ts'
export * from './session/gc.ts'
export * from './session/token-meter.ts'
export * from './session/user-config.ts'
export * from './session/image-bytes.ts'
export * from './session/title.ts'
export * from './session/working-directory.ts'
export * from './session/shared-snapshot.ts'
// 插件体系（spec/plugin-system.md）——收编后 cli/server 走的是策展入口那几个符号；
// 这里整目录转出，保证「策展面 ⊆ 内部面」这条结构门（sdk-surface.test.ts）。
export * from './plugin/loader.ts'
export * from './plugin/config.ts'
export * from './plugin/builtins.ts'
export * from './plugin/post-edit-diag.ts'
export * from './plugin/assembly.ts'
export * from './plugin/ui.ts'
export * from './plugin/page.ts'
export * from './plugin/tools.ts'
export * from './agent/goal-mode.ts'
export * from './session/context-budget.ts'
export * from './session/scheduler/scheduler.ts'
export * from './session/search.ts'
// 教训挖掘（刀75）：`/lessons` 的只读派生——cli 从内部门取（策展面不摊这个，它不是 SDK 契约）
export * from './session/lessons.ts'
export * from './session/project-paths.ts'
// 项目级流程注册表（`spec/workflow.md` 演进节「流程注册表」）。读入口给 `daluo run --workflow <name>`
// 的装配期 preflight 用（名字没注册就 fail loud，不等到 run 内才发现）。**内部面全导**：2026-11-10 起
// 策展面新增 `createWorkflowRegistry`，它是上面 define/remove/fold 的薄封装——策展面必须 ⊆ 内部面
// （`sdk-surface.test.ts` 结构门第③条），所以这里不能再只挑一个纯读函数。
export * from './agent/workflow/registry.ts'
// 人格预设的目录/文件层（`--persona` / `daluo persona` / Web 设置共用；spec/system-prompt.md 决策 9）
export * from './session/personas.ts'
export * from './settings/settings.ts'
// 设置键**注册表**（`设置项们`）：屏上「去哪儿改」那句话点名的键要拿它当尺子（判据侧从内部门取）
export * from './settings/settings-schema.ts'
export * from './workspace/workspace.ts'
export * from './workspace/watch.ts'
export * from './session/inbox.ts'
export * from './session/ask-channel.ts'
export * from './session/feedback.ts'
export * from './session/goal-ops.ts'
export * from './session/trajectory.ts'
export * from './session/trace-tree.ts'
export * from './session/thread.ts'
export * from './session/replay.ts'
export * from './session/search-index.ts'
export * from './search/gram.ts'
export * from './search/derived-index.ts'
export * from './session/scheduler/steps/text-loop.ts'
export * from './session/scheduler/steps/detect-text-loop.ts'
export * from './session/scheduler/steps/recover-text-loop.ts'
export * from './session/scheduler/steps/completion-guard.ts'
export * from './session/scheduler/steps/overflow.ts'
export * from './llm/env.ts'
export * from './llm/client.ts'
export * from './llm/error-classify.ts'
// 结构化输出（R12）：策展面（index.ts）只挑了三件套；这里按「internal 是超集」的约定整块带上
// （sdk-surface 那道闸钉着「策展面 ⊆ 内部面」——策展面里有的符号，在这里也必须拿得到）
export * from './llm/structured.ts'
export * from './llm/probe.ts'
export * from './hooks/decision-points.ts'
// 外部命令 hook（P1-70）：策展面只挑「服务键 + 配置类型」，跑的过程件（归一化/匹配/解析/超时上限）
// 留在内部门——`sdk-surface` 那道闸钉着「策展面 ⊆ 内部面」。
export * from './hooks/external.ts'
export * from './agent/runner.ts'
export * from './agent/run-registry.ts'
// agent 装配档（spec/agent-profiles.md）：解析/收窄那套既能被服务端直接用（策展面），
// 也是 core 的机制件（内部门）——策展面 ⊆ 内部面这条闸要求这里也能拿到。
export * from './agent/profile.ts'
export * from './agent/profile-tools.ts'
export * from './agent/profile-roots.ts'
export * from './agent/plugin-agents.ts'
// 后台子代理的运行态（刀73b）：`runningBackgroundSubagents()` 是从**策展面**提到 index.ts 的唯一一件，
// 其余（registry 那只带 stop/send/spawn 的手）留在内部门——策展面 ⊆ 内部面这条闸要求这里也能拿到。
export * from './agent/async-agent.ts'
// 统一执行态（运行中/已完成/失败/已停止）与四个来源的穷尽映射——页面/服务端不得各写一份文案。
export { FROM_ASYNC_AGENT, FROM_BACKGROUND, FROM_MEMBER_RUN, TASK_STATUS_LABEL, isTerminal, memberRunProse, statusLabel } from './agent/task-status.ts'
export type { TaskKind, TaskStatus } from './agent/task-status.ts'
// 团队协作态（spec/agent-team.md）已拆出 core（2026-11-05 第 7 刀，@daluo/team 能力包）：
// TeamService/LEAD_*/TEAM_DEFAULTS/TeamError 与类型面整体迁包（契约跟搬，不留垫片）——
// 服务端 /team 端点改从 '@daluo/team' import；内核 runner 只认 RunInput.teamAssembly 注入面。
// 留在 core 的：team/* 事件 schema（词汇表冻结④）、fold 的 team 投影、team-write-scope（下条，
// fold 的低层依赖——放 agent/team 就层序倒挂）、路径约定（team-paths，下下条）。
// 模块 19（Web 子智能体对话）与内核 verifyPromptPersisted 都要成员 → 子会话文件的路径解析
// （temp 在 tmpdir / seat 在项目 .daluo/seats）——路径是磁盘布局契约，不跟引擎走。
export { peerLogFile, peerLogFileIn, projectKeyOf, seatLogFileIn, seatsDirOf, setPeersDir, tempPeersDirIn } from './session/team-paths.ts'
export { isNormalizedWriteScope, normalizeWriteScope, normalizeWriteScopes, scopesOverlap } from './session/team-write-scope.ts'
export * from './agent/budget.ts'
export * from './agent/auto-plan.ts'
export * from './agent/assembly.ts'
export * from './agent/guardian.ts'
export * from './agent/escalation.ts'
export * from './agent/env-scrub.ts'
export * from './agent/repeat-reminder.ts'
export * from './agent/bash-escape.ts'
export * from './agent/tool.ts'
export * from './agent/content-hash.ts'
export * from './agent/file-gate.ts'
export * from './agent/tool-registry.ts'
export * from './agent/tools/index.ts'
// 工具名常量（`TODO_WRITE` 等）：页面侧有一处**有判据钉住的复制**（ui.ts 的 TODO_TOOL_NAME），
// 判据要拿这里的原值比对，所以内部门要放它——同 CORRECTION_PREFIX 的先例。
export * from './agent/tools/names.ts'
export * from './agent/tools/edit-core.ts'
export * from './agent/tools/multiedit.ts'
export * from './agent/tools/session-search.ts'
export * from './agent/tools/plan.ts'
export * from './agent/tools/report-findings.ts'
export * from './agent/tools/goal.ts'
export * from './agent/tools/working-directory.ts'
export * from './agent/tools/subagent.ts'
export * from './agent/tools/todo.ts'
export * from './agent/tools/ask-user-question.ts'
export * from './agent/tools/skill.ts'
export * from './skill/provider.ts'
export * from './skill/registry.ts'
export * from './skill/grant.ts'
export * from './skill/bundled-provider.ts'
export * from './skill/invocation-flags.ts'
export * from './skill/slash.ts'
export * from './skill/exec.ts'
export * from './skill/repo-host.ts'
export * from './skill/hooks.ts'
export * from './skill/interpolate.ts'
export * from './skill/runtime.ts'
export * from './skill/fs-provider.ts'
export * from './skill/plugin-provider.ts'
// 用户级技能根门（`DALUO_SKILL_USER`）：判定只此一处，装配点（CLI 系与 serve）不许各写一遍。
// 与 `agent/memory-knob.ts` / `agent/profile-roots.ts` 同形状；策展面也导出（宿主自建装配时要传 includeUserRoots）。
export * from './skill/roots-knob.ts'
export * from './agent/tools/web-fetch.ts'
export * from './agent/tools/verify.ts'
export * from './agent/tools/declare-unverifiable.ts'
export * from './net/ssrf.ts'
export * from './net/fetch.ts'
export * from './net/html.ts'
export * from './agent/to-llm.ts'
// 附图上限与计划（刀72：TUI 侧要按**同一份**上限拒绝超大图，不能在壳里再抄一套常量）
export * from './agent/tool-images.ts'
export * from './agent/request-invariant.ts'
export * from './agent/project-docs.ts'
export * from './agent/project-docs-config.ts'
export * from './agent/project-docs-conditional.ts'
export * from './agent/request-step.ts'
export * from './agent/tool-dispatch.ts'
export * from './agent/policy.ts'
export * from './agent/policy-facts.ts'
// computer-use 能力包（2026-11-05 拆出 core）运行时要用的两个件：原子写（cua-apps.json 落盘）与
// MCP 内容块渲染（CUA 工具结果的图片/文本混排）。显具名列出（不 export *）：McpContentBlock
// 已经由 mcp/client.ts 再导出进本面，显名遮蔽星号导出，避免二义名。
export { 原子写文件, 串行写 } from './agent/tools/atomic-write.ts'
export { describeBlocks, type McpContentBlock } from './mcp/blocks.ts'
// terminal 能力包（2026-11-05 拆出 core）运行时要用的两个件：会话 spawn 的缺省 shell 探测
// （registry/session 共用）与 rc 临时目录的清理（rc.ts 卸载 shell 启动现场）。显具名列出
// （不 export *）：这两个文件其余导出不属于「能力包运行时」这一层，别顺手放大面。
export { defaultShell } from './agent/tools/shell.ts'
// memory 能力包（2026-11-05 拆出 core）要用的件：拆词元（session 检索与 memory 召回共用
// 同一份打分口径——口径分家 = 同一查询两处召回不同）。定义在 session/search-terms.ts（内核）。
export { splitQueryTerms } from './session/search-terms.ts'
// memory 能力包（2026-11-05 拆出 core）装配要用的件：授权账本文件读取（restoreMemoryStores
// 与 env-passthrough 共用——三态 fail-closed 的关键就在这个函数）。
export { readAuthorizationFile } from './session/project-paths.ts'
// 记忆事实的**时间口径**（`G4-53`）：语义时间（`validFrom ?? ts`）与年龄后缀。放在 core 是因为
// 注入侧（agent/request-step）与检索侧（memory 包的 recall 工具）必须同一份——memory 依赖 core，
// 反向不行，所以内核持有、能力包取用。
export { 语义时间, formatMemoryAge, 记忆年龄后缀, type RecalledFact } from './session/memory-facts.ts'
// 自动召回的**开关判定**（`G4-54` 消融实验的前置旋钮）：CLI 五个装配点与 server 必须同一份判定
// （各写一遍就会「有的入口关了、有的没关」—— 那比没有旋钮更糟：对照实验的对照组是脏的）。
export { 自动召回开着, 自动召回旋钮 } from './agent/auto-recall-knob.ts'
// 记忆面**总闸**（`DALUO_MEMORY`）：召回旋钮只管「挂上了注不注」，这条管「建不建库、挂不挂工具」——
// 两层都关才是真的不碰记忆（同形状的判定也放这里，理由同上：装配点不许各写一遍）。
export { 记忆面开着, 记忆面旋钮 } from './agent/memory-knob.ts'
export { 删目录并核实 } from './workspace/delete.ts'
export * from './mcp/client.ts'
export * from './mcp/server.ts'
export * from './mcp/tools.ts'
export * from './mcp/http.ts'
export * from './mcp/sse.ts'
export * from './mcp/ws.ts'
export * from './mcp/env.ts'
export * from './mcp/assembly.ts'
export * from './mcp/plugin.ts'
// LSP 引擎已拆出 core（2026-11-05 第 6 刀，@daluo/lsp 能力包）：client/manager/tools/env/diagnostics
// 随包走；探测表（detect）与 DiagnosticsProbeFn（plugin/post-edit-diag.ts）见上面各自条目。
export * from './agent/style-drift.ts'
export * from './authorization/ledger.ts'
export * from './authorization/env-passthrough.ts'
export * from './authorization/session-grants.ts'
export * from './agent/permission-options.ts'
export * from './agent/permission-rules.ts'
export * from './session/in-process-state.ts'
export * from './session/corruption-policy.ts'
// `daluo doctor`（`spec/doctor.md`，`G8-07`/`G8-08`）要用的两张**真源表**：
// ① `JSONL_LOGS`（真相日志注册表，`session/storage/log-io.ts:181`）——doctor 的落点清单只是它「在哪」的投影，
//    覆盖守卫要拿它比对；② `sandboxAvailability`（`agent/tools/sandbox.ts:468`）——环境检查里的沙箱后端。
// 两者此前都不在内部面可达（`sandbox.ts` 连一处 re-export 都没有）。只动 `internal`（超集）⇒
// **策展面不变**（`test/api-surface.test.ts` 的快照不动；`sdk-surface` 那道「策展面 ⊆ 内部面」只会更宽）。
export * from './session/storage/log-io.ts'
export * from './agent/tools/sandbox.ts'
export { permissionStats, permissionSuggestion, renderPermissionStats, type ToolPermissionStat } from './session/permission-stats.ts'
export { 释放Repl会话, replContextFor, MAX_REPL_SESSIONS } from './agent/repl-session.ts'

export { 数据摘要, 数据摘要简短, 字节文本, type BashData, type ReadFileData, type GrepData } from './agent/tool-data-summary.ts'

export { 无通道拒绝标记, 是无通道拒绝 } from './agent/denial.ts'

export { 无审批通道错误 } from './agent/guardian.ts'

// mods（`X-03` 演进）：**只走内部面**。编译层依赖 esbuild，进策展面会让 `check:sdk-surface` 的
// 「宿主只需白名单三依赖」失效；CLI / server 都从这里拿 `createModManager`（与其余内部 API 同一纪律）。
export * from './mods/manager.ts'
export * from './mods/isolated/client.ts'
export * from './mods/plugin.ts'
export * from './mods/diagnostics.ts'
export * from './mods/tree.ts'
