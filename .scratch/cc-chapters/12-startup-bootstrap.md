# 12 启动引导

范围/源码坐标：
- `src/entrypoints/cli.tsx`（文档称 `cli.tsx`，本地 302 行，文档 303 行）
- `src/entrypoints/init.ts`（文档称 `init.ts`，本地 340 行，文档 341 行）
- `src/setup.ts`（本地 477 行，文档 478 行）
- `src/main.tsx`（本地 4,683 行，文档「4,500+」，相符）
- `src/bootstrap/state.ts`（本地 1,758 行，文档 1,759 行）
- `src/utils/startupProfiler.ts`（本地 194 行，文档 195 行）
- `src/utils/apiPreconnect.ts`（本地 71 行，文档 72 行）
- 辅助：`src/utils/earlyInput.ts`（本地 191 行）

一句话概括：Claude Code 启动是一连串动态导入的快速路径级联（--version 零加载 → main.tsx 200+ 静态导入 → init() 13 步 → setup() 信任后环境准备），用采样/详细两级 profiler 追踪从 `cli_entry` 到 `main_after_run` 的约 1 秒时间线。

## 机制（逐条，带数字与标识符）
1. 入口在 `src/entrypoints/cli.tsx`。真正的快速路径级联，每个分支用 `await import()` 只加载该路径所需模块。
2. `--version` 零模块加载：`src/entrypoints/cli.tsx:37` 判断 `args.length === 1 && (args[0] === '--version' || args[0] === '-v' || args[0] === '-V')`，`:40` 输出 `` `${MACRO.VERSION} (Claude Code)` ``。注意本地还额外接受 `-V`（文档只列 `-v`/`--version`）。
3. `--dump-system-prompt`：`:53` `feature('DUMP_SYSTEM_PROMPT') && args[0] === '--dump-system-prompt'`，随后 `:57` 动态导入 `../utils/config.js`、`:66` `../constants/prompts.js`。
4. `--daemon-worker`：`:100` `feature('DAEMON') && args[0] === '--daemon-worker'`，`:103` 导入 `../daemon/workerRegistry.js`。
5. `remote-control`：`:112` `feature('BRIDGE_MODE') && ('remote-control'|'rc'|'remote'|'sync'|'bridge')`，导入 bridge 与 `../utils/auth.js`、`../services/policyLimits/index.js`。
6. 后台会话管理分支：`:166` `cli_daemon_path` 导入 `../daemon/main.js`；`:186` `cli_bg_path` 导入 `../cli/bg.js`；`:213` `cli_templates_path`。
7. 早期输入捕获：`src/entrypoints/cli.tsx:289-291` 动态导入并调用 `startCapturingEarlyInput()`，紧接 `:292` `profileCheckpoint('cli_before_main_import')`，即确实在加载 main.tsx 之前。
8. main.tsx 顶层：`:12` `profileCheckpoint('main_tsx_entry')`，`:209` `profileCheckpoint('main_tsx_imports_loaded')`，两者之间是 200+ 静态导入（与文档一致）。
9. init() 是 memoize 单例：`src/entrypoints/init.ts:57` `export const init = memoize(async (): Promise<void> => {`，`:60` `init_function_start`，`:214` `init_function_end`。
10. init() 执行顺序（行号）：`:65 enableConfigs()` → `:74 applySafeConfigEnvironmentVariables()` → `:79 applyExtraCACertsFromConfig()` → `:87 setupGracefulShutdown()` → `:98 fp.initialize1PEventLogging()`（动态导入延迟 OTel）→ `:110 void populateOAuthAccountInfoIfNeeded()` → `:114 void initJetBrainsDetection()` → `:118 void detectCurrentRepository()` → `:137 configureGlobalMTLS()` → `:146 configureGlobalAgents()` → `:151 init_network_configured` → `:159 preconnectAnthropicApi()` → `:186 setShellIfWindows()` → `:205 await ensureScratchpadDir()`。与文档 13 步顺序完全一致。
11. API 预连接：`src/utils/apiPreconnect.ts:68 method: 'HEAD'`、`:69 signal: AbortSignal.timeout(10_000)`，即文档所述 10 秒超时（10_000ms）正确。`:60` baseUrl 取 `process.env.ANTHROPIC_BASE_URL || getOauthConfig().BASE_API_URL`。
12. 预连接跳过条件：`:21-23` 注释列出 proxy/mTLS/unix socket 与 Bedrock/Vertex/Foundry；`:46-48` 检查 `https_proxy`/`http_proxy`，`:53 return`。
13. setup.ts `--bare`（内部 SIMPLE）短路：`:89 if (!isBareMode() || messagingSocketPath !== undefined)` 跳过 UDS 消息服务器（`:95 feature('UDS_INBOX')`）；`:105 if (!isBareMode() && isAgentSwarmsEnabled())` 跳过 teammate 快照；`:318` 注释 `--bare: loadPluginHooks → loadAllPlugins is filesystem work`；`:322 void getCommands(getProjectRoot())`；`:324-326` 动态导入并 `void m.loadPluginHooks()`。
14. 归属钩子延迟到下一个 tick：`:356-357` 动态导入 `registerAttributionHooks` 并调用（ant-only）；`:363 registerSessionFileAccessHooks()`；`:366-367` 启动 team memory watcher；`:387-390 checkForReleaseNotes(...)`。
15. setCwd 顺序约束：`src/setup.ts:160-161` 注释 `setCwd() must be called before any other code that depends on the cwd` 然后 `setCwd(cwd)`；`:164-166` 注释 `Must be called AFTER setCwd()` 然后 `captureHooksConfigSnapshot()`。
16. bootstrap/state.ts 警告注释确实存在：`:31 // DO NOT ADD MORE STATE HERE - BE JUDICIOUS WITH GLOBAL STATE`、`:259 // ALSO HERE - THINK THRICE BEFORE MODIFYING`、`:428 // AND ESPECIALLY HERE`。`:429 const STATE: State = getInitialState()`。
17. 粘性锁存字段：`src/bootstrap/state.ts:229 afkModeHeaderLatched: boolean | null`、`:233 fastModeHeaderLatched: boolean | null`，初值 `:414-415 = null`，getter/setter `:1709-1721`，重置 `:1745-1746 = null`。
18. 隔离规则：`src/bootstrap/state.ts:17 // eslint-disable-next-line custom-rules/bootstrap-isolation`，`:15` 注释「Path-alias import bypasses bootstrap-isolation」，`:820` 注释「bootstrap-isolation forbids importing sleep()」——确证有 `bootstrap-isolation` ESLint 规则。
19. profiler 阶段定义：`src/utils/startupProfiler.ts:49-54` `PHASE_DEFINITIONS = { import_time: ['cli_entry','main_tsx_imports_loaded'], init_time: ['init_function_start','init_function_end'], settings_time: ['eagerLoadSettings_start','eagerLoadSettings_end'], total_time: ['cli_entry','main_after_run'] } as const`，与文档逐字一致。
20. 详细模式：`:26 const DETAILED_PROFILING = isEnvTruthy(process.env.CLAUDE_CODE_PROFILE_STARTUP)`；`:152` 报告路径 `join(getClaudeConfigHomeDir(), 'startup-perf', \`${getSessionId()}.txt\`)`；`:191 'tengu_startup_perf'` Statsig 事件名正确。

## 失败模式与风险（逐条，尽量保留原文措辞）
- 采样率在源码内部自相矛盾：`startupProfiler.ts:6` 注释写「100% of ant users, **0.1%** of external users」，而 `:28` 注释写「100% ant, **0.5%** external」，`:127` 又写「sampled: 100% ant, **0.1%** external」。文档表格采用 0.5%，只与 `:28` 一处相符。
- 文档说 `--version` 触发条件是 `-v`/`--version`，本地还接受 `-V`；文档表格漏了 `-V`。
- iTerm2 备份恢复并非单纯由 `--bare` 门控：`setup.ts:116` 注释 `iTerm2 backup check only when swarms enabled`，实际额外依赖 swarm 开关。
- `captureHooksConfigSnapshot()` 若不在 `setCwd()` 之后调用会从错误目录加载钩子（源码注释强调 IMPORTANT）。
- `getCommands()` 必须晚于 `/eject` 相关准备：`setup.ts:175` 注释 `this must be called befiore getCommands()`（源码含错别字 befiore）。
- `checkForReleaseNotes` 历史上曾抛出 P0 CHANGELOG 崩溃：`:375 // inc-3694 (P0 CHANGELOG crash) threw at checkForReleaseNotes below`。

## 结论与建议（逐条）
- 快速路径级联、动态导入、预连接与预取骨架与文档描述一致，可信。
- 文档的行数整体比本地多 1 行（cli/init/setup/profiler/apiPreconnect/state 均是），属带 feature() 门控的真实源码与文档快照的行尾/换行差异。
- 文档表格的采样率 0.5% 与源码注释冲突，应标注为「源码自身不一致」，以 0.1%（`:6`/`:127`）为准或存疑。
- `--version` 关键字应补充 `-V`。
- 文件路径已迁移至 `src/entrypoints/`（cli.tsx、init.ts），文档仍写根级 `cli.tsx`/`init.ts`。

## 核对表
| # | 原文说法 | 源码实际（文件:行号 + 摘录） | 结论 |
|---|---|---|---|
| 1 | cli.tsx 303 行 | `src/entrypoints/cli.tsx` 共 302 行（`wc -l`） | 差 1 行（路径也不同） |
| 2 | init.ts 341 行 | `src/entrypoints/init.ts` 共 340 行 | 差 1 行 |
| 3 | setup.ts 478 行 | `src/setup.ts` 共 477 行 | 差 1 行 |
| 4 | bootstrap/state.ts 1,759 行 | `src/bootstrap/state.ts` 共 1,758 行 | 差 1 行 |
| 5 | startupProfiler.ts 195 行 | `src/utils/startupProfiler.ts` 共 194 行 | 差 1 行 |
| 6 | apiPreconnect.ts 72 行 | `src/utils/apiPreconnect.ts` 共 71 行 | 差 1 行 |
| 7 | main.tsx 4,500+ 行 | `src/main.tsx` 4,683 行 | 相符 |
| 8 | `--version` 零模块加载，`-v`/`--version` | `cli.tsx:37` 还含 `args[0] === '-V'`；`:40` `` console.log(`${MACRO.VERSION} (Claude Code)`) `` | 相符但文档漏 `-V` |
| 9 | 早期输入在加载 main.tsx 前捕获 | `cli.tsx:289-291` 动态导入并 `startCapturingEarlyInput()`；`:292 profileCheckpoint('cli_before_main_import')` | 相符 |
| 10 | main_tsx_entry / main_tsx_imports_loaded | `main.tsx:12` / `main.tsx:209` | 相符 |
| 11 | init() 记忆化，13 步顺序 | `init.ts:57 memoize(...)`；顺序行号 65/74/79/87/98/110/114/118/137/146/151/159/186/205 | 相符 |
| 12 | preconnect HEAD，10 秒超时 | `apiPreconnect.ts:68 method:'HEAD'`；`:69 AbortSignal.timeout(10_000)` | 相符 |
| 13 | 预连接在 proxy/mTLS/unix、Bedrock/Vertex/Foundry 时跳过 | `apiPreconnect.ts:21-23,43,46-53` | 相符 |
| 14 | PHASE_DEFINITIONS 四键逐字 | `startupProfiler.ts:49-54` | 相符 |
| 15 | 采样 100% ant / 0.5% 外部 | `:6` 与 `:127` 写 0.1%，`:28` 写 0.5% | 源码自相矛盾 |
| 16 | tengu_startup_perf 事件 | `startupProfiler.ts:191` | 相符 |
| 17 | 详细模式加内存快照到 ~/.claude/startup-perf/ | `:26 CLAUDE_CODE_PROFILE_STARTUP`；`:152 join(getClaudeConfigHomeDir(),'startup-perf',...)` | 相符 |
| 18 | afkModeHeaderLatched / fastModeHeaderLatched 粘性 | `state.ts:229,233,414-415,1709-1721` | 相符 |
| 19 | state.ts 三处严厉警告注释 | `state.ts:31,259,428` | 相符 |
| 20 | ESLint bootstrap-isolation 规则 | `state.ts:17,15,820` | 相符 |
| 21 | setup.ts `--bare` 跳过 UDS/teammate/插件预取等 | `setup.ts:89,105,318,322,324-326,356-357,363,366-367,387` | 大体相符，iTerm2 另受 swarm 门控 |
| 22 | setCwd 先于 captureHooksConfigSnapshot | `setup.ts:161,166` 及 160/164 注释 | 相符 |

## 结构性差异 / 找不到的条目
- 文档源文件列表写根级 `cli.tsx`、`init.ts`，本地实际为 `src/entrypoints/cli.tsx`、`src/entrypoints/init.ts`。
- 文档「0.5% external」：本地能找到（`startupProfiler.ts:28`），但与同文件 `:6`、`:127` 的 0.1% 冲突；本条标注为源码自身不一致而非纯文档错误。
- 文档称 `--dump-system-prompt` 为「Ant 内部标志」，本地确由 `feature('DUMP_SYSTEM_PROMPT')` 门控（`cli.tsx:53`），相符。
- 文档「80+ 个字段」「$400KB$ OpenTelemetry / 700KB gRPC」等体量论断未在本章核对范围内逐字节验证，仅确认 state.ts 具备该规模（1,758 行）与 state 警告注释。
- 未找到（关键词已列）：无。所有抽查条目均能在本地定位；唯一争议为采样率数值。
