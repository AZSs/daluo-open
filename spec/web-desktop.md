# Web 端与桌面端（与 dsh 桌面版功能对齐的清单）

> 状态：**proposed（待拍板范围）**。目标由用户 2026-09-15 给出：「我希望 dsh 桌面版有的功能，我们都有」。
> 本文是**对齐口径与清单**，不是实现方案——它把一句不可证伪的话变成逐条可验收的表，并标出每条归谁做。

## 本文是什么 / 不是什么

- **是**：功能清单（每条带 dsh 侧证据指针、daluo 现状、归属、完成判据），以及范围待拍板项。
- **不是**：不是「照 dsh 架构实现」。按 `CLAUDE.md:3`，dsh 是**参考不是基座**；按 `CLAUDE.md:87`，完成判据是**能真正运行**，不是与上游规模同量级。本文不出现「与 dsh 一致」这类表述（`CLAUDE.md:56` 红线）。
- **写作纪律**：本文每条断言的证据指针**已逐条实测**（写本文时在 `.scratch/dsh-latest` = dsh `c291e79` 上 `sed -n` 出原文核对），取不到的不写成事实（`CLAUDE.md:72`）。

## Problem Statement

「dsh 桌面版有的功能我们都有」目前不可验收，原因有二：

1. **它是三层，成本差一个数量级**，混在一起谈必然失控：桌面壳本身约 4.2k 行（很便宜）、Web UI 功能面数万行（贵）、发布工程另算（与功能无关但没有它交付不出去）。
2. **功能清单里几乎每一项都写着 `remote.*`**——UI 只是壳，功能是否成立取决于**宿主能力**。daluo 缺的恰好是这一半。

## daluo 现状（本文写作时实测，逐条给证据）

**已经能撑住 UI 的宿主能力**（12 组）：工具调用记录与元数据（`tool-call`/`tool/result` 事件 + `packages/core/src/agent/tools/names.ts` 的 28 个工具名）、审批机制（policy 三态 + C1 confirm 通道 `spec/c1-permission-ask.md` + Guardian）、Agent 提问（`ask_user_question` + askQuestion 通道）、计划与目标与 todo（`packages/core/src/session/event/schema.ts:122,131,149`）、子代理（含 `subagent_send`/`subagent_stop`）、团队与议会（Team 工具集 + `convene_council`/`council_reconvene`）、技能、记忆与检索、后台任务（`task_list` + BackgroundRegistry）、用量记账（`packages/core/src/session/usage.ts` + `packages/cli/src/usage.ts:1`）、压缩与上下文预算（`packages/core/src/session/event/schema.ts:90` 的 `compaction/summary`）、工作流（同文件 `:171`、`:179` 的 `workflow/start|end`）、流式回调（`packages/core/src/llm/client.ts:261` 的 `onDelta`）。

**缺少的宿主能力**（本文的主要发现，证据均为零命中或语义不同）：

| 缺口 | 实测证据 |
|---|---|
| workspace 实体（多工作区管理） | daluo 的 `workspace` 只是 cwd（`packages/core/src/agent/request-step.ts:104` 的 `ctx.workspace.cwd`），无 workspace 事件与投影 |
| 会话 rename / fork / archive | 零命中。grep 到的 `rename` 是文件重命名（`packages/core/src/session/search-index.ts:71`），`fork` 是 cordis fork 与 fork 炸弹（`packages/core/src/index.ts:19`、`packages/core/src/agent/policy.ts:64`） |
| 输入队列与 mid-turn steer | 无。daluo 自己在 `packages/core/src/agent/team/service.ts:235` 写明「**没有 mid-turn steer**」 |
| 会话内模型切换 + 模型目录 + 推理档位 | `modelCatalog`/`selectModel` 零命中（现只有 env 配置） |
| 设置体系（命名空间 + 持久化 + 特权分层） | `settings` 零命中（现只有 `daluo config` 写 `~/.config/daluo/config.json`） |
| 凭证 API（只写不读） | 无 | 
| 附件上传与展示 | `attachment` 零命中 |
| 命令注册表（斜杠命令） | 无（有 `skill` 工具，但无命令注册/执行面） |
| Agent 预设 | 无 |
| 消息反馈事件 | 无（`TODO.md` 的「结构化人工反馈事件」已列为待办） |
| i18n | `locale` 命中全是 `localeCompare`（`packages/core/src/skill/registry.ts:79`） |
| 流式传输 / 会话分页 / 文件读写 API / 目录选择 API | `packages/server/src/server.ts:6-8` 只有 3 个端点；`spec/b3-server.md` 的 Out of Scope 已逐条点名 |

## 对齐清单（**2026-11-27 逐行核对**：现状列每条都带证据或前置条件）

**归属三分类**：`呈现` = core 已有数据，只做界面；`宿主` = 需新增事件/投影/工具/API；`不做` = 见下节附理由。
**通用判据**（`CLAUDE.md:87`）：每条要么真跑通（真实 exec、真实持久化、真实协议），要么标 `不做` 并写理由——**不许留「后续接」**。

### 1. 工作区与会话生命周期

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 多工作区管理（建/改名/删/排序/归档会话） | `packages/api/workspace-controller/src/index.ts:57`（`@Remote('create')`） | 已有：`/workspaces`（列出+登记）·`/workspaces/rename`·`/workspaces/unregister`·`/workspace/select`·`/sessions/archive`·`/sessions/order`；会话树在 `Sidebar.tsx` | **宿主**：workspace 事件 + 投影（`WorkspaceLog` 已是事件账本 + fold 投影） |
| 会话改名 | `packages/api/session-controller/src/index.ts:325`（`@Remote('rename')`） | 已有：`POST /sessions/rename` | **宿主** |
| 会话分叉（从某条消息 fork） | 同文件 `:335`（`@Remote('fork')`）、`:388`（`page`） | 已有：`POST /sessions/fork`（`ForkDoneDialog.tsx` 承接回执） | **宿主**：fork 事件须记源会话与源 seq，重放等价 |
| 会话分页与流式跟随 | 同文件 `:388`（`page`）、`:400`（`mode: 'stream'` 的 follow） | 已有：`/thread` + `/live`（SSE 增量）；分页参数见 `spec/web-transport.md` | **宿主**：SSE 事件流 + 分页 |
| 会话列表 / 搜索 | 同文件 `:223`（list）、`:234`（search） | 已有：`/sessions`·`/search`·`/sessions/anchors`（+ `session_search` 工具） | **呈现**（需 API 面） |
| 会话树 / 分组侧栏 | `packages/client/ui-workspace/src/client/index.ts:73` | 已有：`Sidebar.tsx` + `/sessions` 分组字段 | **呈现**（依赖第 1 行） |

### 2. 对话交互

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 流式输出 | `packages/client/ui-chat/src/client/chat/AssistantNodeView.tsx` | 已有：`onDelta`（`packages/core/src/llm/client.ts:261`）+ `/live` 帧 | **呈现**（需传输） |
| 中断当前回合 | `packages/api/session-controller/src/index.ts:377`（`cancel`） | 已有：`POST /interrupt`（TUI 侧 Ctrl-C 走同一处） | **呈现**（需 API） |
| 输入队列与 steer | 同文件 `:367`（`updateQueue`） | 已有：`/queue`（增/改/移除/steer 四态）+ `QueueDock.tsx` | **宿主**：队列语义 + 可编辑/删除/steer |
| 消息动作（复制） | `packages/client/ui-chat/src/client/chat/MessageIconActions.tsx:85` | 已有：`SideChat.tsx`/`ConversationView.tsx` 的消息动作 + 剪贴板 | **呈现**（纯浏览器） |
| 推理过程行 | `packages/client/ui-chat/src/client/chat/ReasoningRow.tsx` | 已有：reasoning 记账进日志 + 前端渲染行 | **呈现** |
| 上下文占用环 / 用量统计 | `packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx:80` | 已有：`/tokens` + usage 记账（`ContextMeter` 等价物在 `EnvBar.tsx`） | **呈现** |
| 系统提示 / 上下文注入 / 压缩行 | `packages/client/ui-chat/src/client/chat/SystemPromptRow.tsx`、同目录 `ContextInjectionRow.tsx`、`CompactionItem.tsx` | 已有：`compaction/summary` 事件 + `[context:*]` 动态块 | **呈现** |
| 错误 / 重试 / 超长卡片 | `packages/client/ui-chat/src/client/chat/MessageItem.tsx` | 已有：retry/fallback/超时分类 + 结果预算（`spec/result-budget.md`） | **呈现** |
| 历史分页与滚动恢复 | `packages/client/ui-chat/src/client/chat/TurnNavigator.tsx` | 缺（前置：前端回合窗口已于 2026-12-06 撤掉 —— `spec/web-ui-history.md` 决策 93「历史一律全量渲染」；服务端读位 `/read-position` → `read-positions.json`（`D-17`）在位但网页无消费者；要对齐 dsh 的「载入更早」须先定**虚拟滚动**口径：按视口挂载，不是把内容藏起来；像素级滚动不存，那是渲染态）| 待定（先有虚拟滚动） |
| 会话日志导出 | `packages/session-query/session-log-export/src/index.ts:43`（`/api/session.export`） | 已有：`GET /sessions/export`（JSONL 唯一真相直出） | **呈现** + 打包 |

### 3. 工具调用与审批

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 工具调用卡片树（含 subCalls） | `packages/client/ui-tool/src/client/apply.ts:27` | 已有：`tool-call`/`tool/result` 事件 + `ConversationView.tsx` 卡片 | **呈现** |
| 专用视图（bash/read/grep/glob/edit-diff/todo/图片） | `packages/client/ui-tool/src/client/tool/toolviews/*` | 已有：`ChangesTab.tsx`（diff）·`Preview.tsx`（文件/图片）·工具元数据（readOnly/pathScoped/fileAccess/shell） | **呈现** |
| 审批接管 composer | `packages/client/ui-approval/src/client/index.ts:75`；转发面 `packages/api/remotes/src/client/index.ts:150` | 已有：`/answer` + policy 三态 + `AskCards.tsx` | **宿主**：把 confirm 通道接到 UI（含回送） |
| Agent 提问面板 | `packages/client/ui-user-questions/src/client/index.ts:88` | 已有：`ask_user_question` + `AskCards.tsx` | **宿主**：通道 UI 化 |
| 会话内权限切换 + 默认预设 | `packages/client/ui-permission-presets/src/client/index.ts:86` | 已有：`/session-profile` + `DALUO_PROFILE` 三档（升级只能升不能降） | **宿主**：语义不同，需先定「可切档」是否允许降档 |
| 计划模式 chip | `packages/client/ui-plan/src/client/index.ts:52` | 已有：`/plan-mode` + `plan/mode` 事件 | **呈现** |
| 后台任务列表 | `packages/client/ui-jobs/src/client/index.ts:30` | 已有：`/tasks`·`/tasks/clear` + `TaskPanels.tsx` | **呈现** |
| 工作流运行节点 | `packages/client/ui-workflow-run/src/client/index.ts:25` | 已有：`workflow/*` 事件 + `/runs` 视图 |end` | **呈现** |
| 定时提醒 | dsh 的 `ui-schedule` 行缺省 `disabled: true`（`packages/bundle/web-app/cordis.patch.yml:306-308`，注释自述 shipped Web graph *leaves it disabled*） | 已有：`/reminders`（加/删/确认 + `due`）+ `reminderBanner.ts` 提示条；**到点只提醒、不自动跑**（`D-16`）| **不做**（见下节） |

### 4. 计划 / 目标 / todo

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 目标栏（改/暂停/恢复/清除） | `packages/goal/goal/src/index.ts`（该文件的 `@Remote` 装饰器：`get` 在第 276 行、`edit` 328、`pause` 351、`resume` 363、`complete` 390、`clear` 432） | 已有：`/goal` + `goal/set` 事件 + `GoalBar.tsx` | **宿主**：事件已有，缺**分操作 API 面** |
| todo 面板 | `packages/client/ui-conversation/src/client/skeleton/TodoPanel.tsx:138` | 已有：`todo/update` + `todo_write` 工具 | **呈现** |
| 交付物行（每轮产出文件） | `packages/client/ui-deliverables/src/client/index.ts:42` | 已有：`deliverables.ts` 从 `send_file` 派生 + `DeliverablesRow.tsx` 画「本轮交付 N 个文件」；**改动**由 `TurnChangesCard`（`/turn-changes`）负责 | **呈现**（从工具调用派生，非新真相） |

### 5. 子代理与团队

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 子代理目录 / 切换 / 用量 | `packages/subagent/subagent/src/index.ts:385`（`list`） | 已有：`/subagents`·`/subagents/stop`（独立 session + 用量投影） | **呈现**（需 API） |
| 可续跑子代理（追加 / 停止） | 同文件 `:412`（`prompt`）、`:479`（`interruptByParent`） | 已有：`subagent_send`/`subagent_stop` + `/subagents/stop` | **呈现** |
| Agent 预设 | `packages/preset/agent-presets/src/index.ts:278`（`list`） | 已有：`/personas`（`.daluo/agents/*.md` 请求级装配） | **宿主** |
| 团队面板 | dsh 侧为实验包（`packages/experimental/client-ui-agent-team`） | 已有：`/team` 一族（roster/mailbox/taskboard）+ `TeammateChat.tsx` | **呈现** |
| 议会 | dsh 无对应面 | 已有：`convene_council`/`council_reconvene` + `packages/team` | **呈现**（daluo 独有，非对齐项） |

### 6. 技能与命令

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 斜杠命令注册表与执行 | `packages/interaction/commands/src/index.ts:314-315`（`list`） | 已有：`/commands`·`/command`·`/command/stop` + `CommandPalette.tsx` | **宿主** |
| `@` 引用（文件 / 目录 / 会话 / 子代理） | `packages/api/session-controller/src/file-references.ts:17` | 已有：`/refs` + `composerMentions.ts` | **宿主** |
| 技能调用 + Instructions 卡 | `packages/client/ui-skill/src/client/index.ts:70` | 已有：`skill` 工具 + registry | **呈现** |

### 7. 工作区文件与预览

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 右侧文件树 | `packages/api/workspace-files/src/index.ts:231-232`（`read`） | 已有：`FilesTab.tsx` + `/files`·`/file`·`/file/raw` | **宿主**（读文件 API） |
| 文档预览（md / 代码 / 图片 / PDF / HTML） | `packages/client/ui-sidebar-documentpreview/src/client/index.ts:79` | 已有：`Preview.tsx` + `/file/raw`（PDF/HTML 走浏览器内置渲染） | **呈现**（重；PDF 需独立 worker） |
| 停靠 / 分屏 / 浮动面板 | `packages/client/ui-dockkit/src/index.ts:68` | 已有：`Dock.tsx` + 右栏动态页签 | **呈现** |
| 附件上传 / 展示 / 灯箱 | `packages/client/file-upload/src/index.ts:65`（`fileUploads`） | 已有：`/upload` + `AttachmentDrop.tsx` | **宿主** + 呈现 |
| 目录选择器 | `packages/api/workspace-controller/src/directory-picker.ts:46` | 已有（桌面）：preload 桥 + `dialog.showOpenDialog`，见决策 7 | **呈现**（宿主通道已有） |
| Open In（用本机应用打开） | dsh 桌面端**自己禁用**：`apps/desktop-host/config/desktop.cordis.patch.yml:15-19` | 缺（前置：需要应用选择器与白名单；「在 Finder 中显示」已由 `/open-external` 覆盖） | **不做**（见下节） |

### 8. 模型与设置

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| 会话内模型切换 + 档位 + 模型目录 | `packages/api/session-controller/src/index.ts:254`（`selectModel`）、`:263`（`modelCatalog`）；`packages/llm/llm/src/index.ts:468-469`（`listProviders`） | 已有：`/session-model`·`/models`·`/provider` | **宿主** |
| 凭证管理（只写不读） | `packages/api/settings-controller/src/credentials.ts:82-83`（`describe`） | 已有：`daluo config` 写 `~/.config/daluo/config.json`；`/provider/test` 只测不读 | **宿主**（API 面 + 只写语义） |
| 设置体系（命名空间 + 持久化） | `packages/api/settings-controller/src/index.ts:102`（`namespace: 'settings'`） | 已有：`/settings` + `SettingsPage.tsx`（按插件分区） | **宿主** |
| 主题 / 字号 / 语言 | `packages/client/ui-theme/src/client/index.ts:428`；`packages/client/locale/src/client/index.ts:539` | 已有（主题/字号）：皮肤中心 + `/page`；**语言不做**（单语，见决策 17） | **呈现** + 基建 |
| 首次引导 | `packages/client/ui-settings-models/src/client/OnboardingModal.tsx` | 已有：空态引导 + `EmptyView.tsx` | **呈现** |
| 插件配置卡 / 插件清单 / 动态 Cordis 面板 | `packages/host/plugin-inventory/src/index.ts:65`；`packages/extensions/cordis-host-runner` | 已有：`/plugins`·`/plugins/toggle`·`/plugin-ui`·`/plugin-client/manifest` | **不做**（见下节） |

### 9. 轨迹与反馈

| 功能 | dsh 证据 | daluo 现状 | 归属 |
|---|---|---|---|
| Trajectory 视图 + 记录检查器 | `packages/client/ui-trajectory/src/client/index.ts:77`（注入 `conversation.view`） | 已有：`/trajectory` + 事件日志（`/sessions/anchors` 定位） | **呈现** |
| 消息赞/踩 + `/feedback` | `packages/feedback/message-feedback/src/index.ts:154`（`list`）；`packages/client/ui-message-feedback/src/client/index.ts:76`；`packages/feedback/command-feedback/src/index.ts:101`（`record`） | 已有：`/feedback` 端点 + 前端入口 | **宿主** + 呈现 |

## 三态登记（2026-09-16 更正 / 2026-09-21 口径：最低优先级 / 待拍板 / 排低 / 载体边界）

> **为什么重写这一段**：这里原来把六件事一律写成「明确不做」，其中只有两件真是 ③。
> 用户 2026-09-16 当场纠正（「这些没有说不做啊」「我们都引入了 Cordis，我们为什么不能做」），
> 而 `spec/compat-sirius.md:9` 早就写着 **「不得把 ② 记成 ③（曾经记错，2026-09-11 已纠）」**——
> 同一个坑的第二次。根因有三，都要防：
> ①**把「现状描述」当成决策引用**（「扩展模型全在宿主侧」是当时的事实，不是决定）；
> ②**把「上游自己也没用」当成「我们不做」**（Open In / schedule 是这类）；
> ③**理由挂错**（拿 `CLAUDE.md:3` 禁基座去否「插件化本身」，而 `packages/cordis` 本就是 dsh 的 fork）。
> **引用本节时必须连状态一起引**，别再单说「不做」。

### ③ 最低优先级（不排除；有设计理由 + 触发条件）

> **口径（2026-09-21 用户拍板）**：本仓**不设「不做」**，只分优先级。③ 的含义是「**最低优先级**」而不是「永不做」——
> 在当前理由成立期间排最后；**理由一旦不成立，或出现明确诉求，即升级为待办**。条目里写了触发条件的按触发条件，
> 没写的以「理由不成立」为准。历史叙述里出现的旧名「明确不做」保留不改（那是当时的记录）。
> 可勾版本见 `TODO.md` 的 `### P3` 一节。

1. **Typert 类型图 codegen**：dsh 需要它是因为 268 个包跨 host/client 两个面；daluo 只有 5 个包 + 一个策展 SDK 面（`packages/core/api-surface.json`）。手写 RPC 面即可。
   **触发条件**（2026-09-21 补记）：包数或 host/client 面数增长到手写 RPC 面不可维护（经验线：出现第三个面，或包数翻一倍）。
2. **外部字体**：一律系统字体栈——省一次网络往返，也省掉隐私面；且页面 CSP `default-src 'none'` 下外部字体本来也加载不了（`spec/web-ui.md` 决策 10）。
   **触发条件**（2026-09-21 补记）：品牌/可读性真的需要非系统字体，且愿意接受放宽 CSP（`spec/web-ui.md` 决策 10）与因此新增的隐私面。
3. **送第三方浏览器代码进页面**（**2026-09-16 已拍板**，用户「听你的」）——即 dsh 客户端插件体系里的那一半：
   `dsh.client` 声明 → `lib/client.js` 闭包注册（`window.__ModuleLoader__.load({id, factory})`）→
   `/plugins/??…&rev=` combo URL → 客户端模块引导图 → HMR。
   **理由**：本仓页面 CSP 是 `default-src 'none'; script-src 'self'`，而这个页面同时握着 bash 与工作区写权限；
   放宽 `script-src` 等于把「谁能在这个页面上执行代码」交给每个装插件的人。dsh 自己在收紧同一件事
   （`packages/bundle/web-app/src/startup.ts:74-75` 显式拒 `--host 0.0.0.0`，理由逐字是
   *it would expose remote code execution to the network*；loopback + 启动 token + 信任围栏同源）。
   **边界（写清楚，别被后人读成"页面不可扩展"）**：否掉的是**送第三方代码**这条路线，不是可扩展性——
   合法的两条是①**声明式扩展**（插件交 token / 字典 / 定义对象，内置渲染器画）②**宿主渲染的片段**
   （服务端把插件的声明式数据渲成 HTML/节点再给页面）。
   **更正（2026-09-16 自查）**：本节先前把「同源片段（每插件一个 `/plugin.js`）」也写成"不破红线"——**那句是错的**。
   同源端点只是换了个**传输方式**：页面执行的仍是插件写的代码，`script-src 'self'` 拦得住"别的源"，拦不住
   "同一个源里跑谁的代码"（这正是本节理由里说的那件事）。所以 `plugin.js` 那条**与 ③ 是同一件事**，不做。

   **参照**：dsh 自己大量走的是声明式那一条——`packages/client/ui-layout/src/client/index.ts:171-181` 的
   `ThemePresenter` 就是纯 DOM 写 token 表，不经 React；连它那条"不要打包器"的动态插件路，也是把
   **纯 JS 文本** 求值后挂进同款 slot（对我们而言，那仍是第三方代码进页面）。
   **配套决定**：宿主侧插件体系（loader + 清单 + 装配）从 ② 排低**提上来先做**——它是上面两条合法路线的共同前置。

   **2026-11-02 修订（用户原话「daluo允许，更改文档」）**：本节上面那条「同源片段与 ③ 是同一件事，不做」
   被**部分推翻**——现在允许**用户已安装的插件**向内建页面贡献**同源脚本 / 素材挂载 / 动态 JSON**
   （`spec/plugin-page.md`）。推翻的只是那句话对「本机已信任插件」的适用性：
   本仓插件本来就在宿主进程里跑任意代码（能读配置、能 spawn 子进程），页面脚本只是它的**另一个执行面**，
   「装不装这个插件」这个信任决定的粒度没有变大。**没被推翻的**：不做 dsh 式客户端插件体系
   （`dsh.client` / `__ModuleLoader__` / bundle combo / slot / HMR）、不内联脚本、不出外部源、
   CSP 的 `script-src 'self'` 一个字都不放宽。旧结论保留不改（那是当时的记录）。

### ~~待拍板~~（2026-09-16 已拍板 → 见 §③ 第 3 条）

原来只有这一条悬着（「送第三方浏览器代码进页面」）。用户 2026-09-16 回「**行，听你的，记录一下好了，然后开始实现**」
＝采纳建议：**不做这条路线**，分析已移入 §③ 第 3 条（含边界与配套决定）。
页面侧插件面从此按「**不送第三方代码**」设计——声明式数据 + 同源片段两条路。

### ② 排低（**不是不做**——触发条件写在括号里）

1. **宿主侧插件体系**（loader + 插件清单 + 装配）。`spec/compat-sirius.md` 施工队列 7 已把 `plugin 体系`
   列在「排低（不是不做）」那行。
   **现状（2026-09-16 逐条核过）**：`packages/cordis` 是 `@deepseek-ai/cordis@4.0.2` 的 fork，有
   Context / 事件（waterfall·bail）/ fiber 生命周期 / DI（`ctx.plugin`·`inject`）/ Service；
   **但 loader 被主动删掉**（`spec/engineering-skeleton.md:9`：删 `cordis-plugin-loader` / `cordis-plugin-include`）。
   今天没有任何「从配置树装配插件」的能力——工具装配是 `packages/core/src/agent/assembly.ts` 里直接 import + 按 env 挂。
   所以 **「已引入 Cordis ⇒ 已经有插件体系」不成立**：有 DI，没有装配面、清单与发现。
   （**2026-09-16 变更**：此项已从排低**提上来先做**——范围与判据见 `spec/plugin-system.md`；
   原触发条件「完整 agent 达成」作废，理由：它是页面侧那两条合法扩展路线的共同前置。）
2. **页面侧插件面**（动态 Cordis 面板 / 插件管理窗口 / 插件清单 UI）：**依附上一条**——上一条落地后它才有挂载对象。
   路线与边界见 §③ 第 3 条。**注意**：它原来的理由「daluo 的扩展模型是技能与工具，全在宿主侧」
   是**现状描述**，不是决策——宿主侧插件面做起来之后这句话就过时。
3. **定时提醒（schedule）**：dsh 自己把该行缺省设成 `disabled: true`
   （`packages/bundle/web-app/cordis.patch.yml:306-308`）——但**「上游自己也没用」不等于「我们不做」**。
   触发条件：有真实需求（`cron/schedule` 同在施工队列 7 的排低行）。
4. **发布工程三件**（Apple 签名公证 / Windows EV+SafeNet / COS 更新托管）：不是功能，且需要证书与物理 token。
   触发条件：有真实分发对象；在此之前桌面端交付走 unsigned / `:dir` 产物 + 内测分发。

### 载体能力边界（**不是决策**，别当「不做」）

1. **Open In**：浏览器无法启动本地程序 ⇒ **Web 载体上做不到**，桌面壳上才可能。
   原文给的理由（dsh 桌面端自己没有 Web 服务，`apps/desktop-host/config/desktop.cordis.patch.yml:15-19`）
   是**上游的成因**，与我们无关——拿它当「我们不做」的理由是错的。


## 边界决策（传输，2026-09-15 已核）

**开端口，但只开在 loopback。** 依据（已在 dsh 源码实测）：`packages/bundle/web-app/src/startup.ts:74-75` 显式拒绝 `--host 0.0.0.0`，原文理由是 *it would expose remote code execution to the network*；dsh 的 Web 端本身**是开端口**的（`packages/host/webserver/src/index.ts:60-61` 的 `Config.host` 只允许 loopback 与 all-interfaces 两值），不开端口的只有桌面端（帧管道）与实验性静态预览。daluo 的 agent 有 bash 与 write，故：

- 绑定缺省 `127.0.0.1`，显式拒绝对外；**bin 里必须显式传 host**（`listen(port)` 不传 host 会绑全接口——`spec/b3-server.md:25` 只写了端口、没写 host，这是要顺手补的缺口）。
- 信任围栏（防 DNS rebinding 与跨站）：`packages/client/connection/src/api-request-trust.ts:1-16` 的注释把原理写清了——纯 HTTP 下浏览器读请求不附 Origin/Fetch-Metadata，**Host 是 rebinding 唯一伪造不了的 header**，故绑 Host 并校验 Origin、拒 `sec-fetch-site: cross-site`。
- 认证：每进程随机 launch token 换 HMAC 签名 Cookie，属性 `HttpOnly; SameSite=Strict; Path=/`（`packages/client/connection/src/browser-auth.ts:121`，**故意不带 `Secure`**，因为是 loopback HTTP）。
- 传输用 **SSE** 而非 WebSocket 多路复用：daluo 的会话真相是 JSONL + 纯函数 fold，断线重连即重放。若引入压缩，**必须把 `text/event-stream` 排除**，否则事件流被缓冲住不出。
- **把载体做成可替换的 seam**（`handleFetch(request) → Response` 形状）：dsh 桌面端就是换载体而复用全部上层（`apps/desktop-host/src/index.ts:187` 解析同一份 `dist/index.html`），这样将来桌面端若选不开端口，不用重写会话/流式/工具面。

## 桌面壳（与上表分开算）

dsh 桌面端 = **Web 组合换载体**：profile 内置 bundle 就是 `['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']`（`apps/desktop/src/project-manager.ts:81`），桌面 patch 只有 34 行（`apps/desktop-host/config/desktop.cordis.patch.yml`），且只做「禁用行 + 换行」。

桌面独有生产代码合计约 **4,241 行**（`apps/desktop/src` 3,080 + `renderer` 352 + `apps/desktop-host` 809），其中真正另写的只有节流帧编解码约 400 行：两端同构的 13 字节头协议，单帧上限 64 KiB（`apps/desktop/src/host-protocol.ts:16` 与 `apps/desktop-host/src/wire.ts:13` 同值）。

**桌面独有的用户可见功能只有六项**：插件管理窗口、启动页、自包含错误恢复页、自动更新、单实例锁（`apps/desktop/src/single-instance.ts:16`）、强制原生目录选择器。其余是壳职责（无端口载体、窗口导航硬锁、IPC 发送方校验、渲染进程崩溃恢复）与发布工程。

## 排序（建议）

**先宿主后 UI。** 理由：上表每一项 UI 都依赖宿主面，宿主未定就写前端只能 mock 出「看起来有功能」——正是 `spec/roadmap.md` 铁律说的空壳。

第一步建议只做三样，都是宿主侧、可单测、可变异验证：**workspace 生命周期**、**会话生命周期（rename/fork/archive）**、**会话流式与分页**。这三样是 UI 的地基。

## Out of Scope（本文不排）

- 范围待拍板前不排实现顺序（见下节）。
- 桌面端的发布工程（签名/公证/更新托管）——见三态登记 §② 第 4 条（排低，触发条件=有真实分发对象）。
- 与 dsh 规模对齐（268 包 / 22 万行客户端）——`CLAUDE.md:87` 明确判据是能运行，不是同量级。

## 待拍板（停下等授权）

1. **范围**：接受「三态登记」的四类划分——③ 最低优先级 3 条（Typert codegen、外部字体、送第三方浏览器代码）、
   ② 排低 3 条（**宿主侧插件体系已提到前面做**，见 `spec/plugin-system.md`；剩下页面侧插件面、schedule、发布工程）、
   载体边界 1 条（Open In）。
   **原「单独一条要你拍」已于 2026-09-16 拍板**：用户回「行，听你的，记录一下好了，然后开始实现」
   ＝采纳「否掉送第三方浏览器代码这条路线」＋「宿主侧插件体系提上来先做」，分析见 §③ 第 3 条。
   **注（2026-09-16）**：本条原文写的是「采纳本文的『明确不做』6 条（排除插件生态、Open In、schedule、发布工程）」
   ——那 6 条里只有 2 条真是 ③，其余是 ② 排低 / 载体边界 / 前提未决，用户当场纠正过（「这些没有说不做啊」），
   故按三态重写。
2. **排序**：是否接受「先宿主后 UI」，且第一步只做 workspace / 会话生命周期 / 流式分页三样？
3. **权限降档**：daluo 的 escalation 是**只能升不能降**，而 dsh 的权限预设可切。UI 要「会话内切档」就必须先定是否允许降档。

> 拍板后本文改为 accepted，并按 `CLAUDE.md:62` 与实现同 commit 同步。
