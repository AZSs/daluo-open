# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循
[语义化版本](https://semver.org/lang/zh-CN/)。发版步骤见 `spec/tech-stack.md` 的「发版」一节。

## [Unreleased]

### Changed

- 仓库主入口迁到公开的 `AZSs/daluo-open`：npm 包元数据（repository / homepage / bugs）与文档口径同步；
  检查工作流恢复 push/PR 触发（与 pre-commit 同一条 `npm run check`）。

### Fixed

- 桌面端新增「大罗 → 检查更新…」：从公开 release-only 仓库 `AZSs/daluo-open` 读取带 DMG 的最新桌面版，提示更新说明并打开下载页；不自动下载/替换（desktop 0.6.23）。
- 输入卡底栏的「本机 / 权限档 / 模型」三个控件都可点：本机弹出执行环境说明，权限档与模型弹层不再被底栏 `overflow:hidden` 裁掉（desktop 0.6.20）。
- 工作区菜单：列表区可滚动，「打开文件夹…」固定在底部；目录不存在的登记项可直接移除（输入卡与侧栏一致，desktop 0.6.19）。
- 桌面端 macOS 托盘图标改用透明单色模板，菜单栏不再显示白色圆角方块。
- 桌面端启动不再对最近项目做 `existsSync`（项目在 `~/Documents` 时会无端触发 macOS 文稿授权）；检查延后到用户点开最近项目时。
- 桌面端 ad-hoc 签名写入稳定的 designated requirement，重装不再因 CDHash 变化重新申请「文稿/桌面/下载」权限（desktop 0.6.18）。

## [0.7.0] - 2026-12-11

> 主体是 Web/桌面体验收口、项目规范加载，以及一轮覆盖 protocol / channel / server / memory / CLI 的
> 并发与安全硬化。自 0.6.0 以来关闭 #110–#156 全部 issue；当前 open issues = 0。
> 含一处 **breaking**：策略内置硬墙与“完全放开档仍弹确认”的旧行为按 DSH 对齐调整（见 Changed）。

### Added

- **Web 对话工作区切换**：对话页侧栏可直接切换工作区，服务端 workspace API 终于有产品入口。
- **Web 桌面体验**：提问卡钉在输入卡上方、执行计划常驻、改动卡点行在右栏打开文件、会话历史不再折叠、模型行显示输入类型、状态条去掉计时读数。
- **Windows 桌面托盘**：关闭窗口收进托盘，不再直接退出。
- **项目规范四级加载**：装配、渲染、条件规则与诊断，支持项目级规范按条件注入。
- **协议诊断口**：`FramedClient.pendingCount?()` 可观测在飞请求（send 失败/end/cancel 后必须回落）。

### Changed

- **[breaking] 策略行为对齐 DSH**：删除内置硬墙；完全放开档不再为危险命令弹确认，内置 ask 也跟随档位。
- **覆盖工作目录的删除仍强制确认**（U-37 的唯一例外）。
- `daluo tools --json` 输出完成后会**有界退出**，不再被渠道 SDK 长连接句柄拖住；大 JSON 仍完整、延迟日志仍改道 stderr。
- `daluo auth ls` / `memory ls` 真正支持 `--global` / `--project`（auth 还有 `--env`）并按所选对象过滤；缺省仍保留聚合总览。
- `auth` / `memory` 的对象 selector 改为严格互斥解析：冲突、重复、缺值、未知参数统一 exit 42；支持 `--flag=value`。
- `memory show --project X` 读取 X 自己的记忆库，不再拿当前目录投影冒充；目标损坏 fail loud、不创建目录。
- `policy check` 与真实会话同源加载项目 `.env`、用户设置中的 `permission.rules`、可读根与追加只读程序。
- `cosmokit.clone()` 保留 TypedArray/DataView 的构造器、byteOffset、length 和独立 backing buffer（含 Buffer/SAB）。

### Fixed

- **并发与数据完整性**：
  - `queue add` 多进程写入不再产生重复 seq/损坏日志；所有会话日志写入口统一 file-lock → log-lock 锁序。
  - `/chat` 并发准入改为原子预留，不再绕过 `DALUO_SERVE_MAX_CONCURRENT_RUNS`。
  - 并发会话权限档改为请求级隔离，read-only 会话不再被其它会话升档串台。
  - TeamService 跨实例任务 CAS 不再双成功；侧文件读位、提醒、设置更新不再丢更新；workspace rename/unregister/switch 并发冲突回 409 或安全收敛。
  - 真实多进程记忆日志不再重复 seq；并发 forget 不再双写 invalidate。
- **协议与渠道**：
  - protocol stream send 失败清理在飞请求；严格 base64 校验；重复请求 ID 不再覆盖在途工作；握手失败进入致命终态并释放 transport。
  - channel 处理失败撤销去重，平台可安全重投；send 失败只重发已生成回复，不重跑 run。
  - 飞书：tenant token single-flight、重复事件计数、超大 grapheme 字节上限、tools stdout 隔离与有界退出。
  - POPO：回复投递失败上抛、`/new` 后旧回合不恢复旧绑定、畸形事件不再吞掉同 ID 合法重试。
  - MCP HTTP close 立即中断在途请求。
- **安全边界**：
  - `/file` 与静态资源读取绑定已校验 fd，封死 symlink 替换 TOCTOU。
  - 工作区文件读取、静态挂载与项目 `.env` 能力面继续 fail closed。
- **CLI / 终端 / LSP / 桌面**：
  - `tools --json` stdout 只含一个 JSON 文档；插件遗留句柄不再拖住进程。
  - `policy check` 读取真实权限规则；`--profile` 缺值明确 exit 42。
  - terminal UTF-8 字节裁剪、closed session send 立即失败、并发 send waiter 隔离。
  - LSP close during initialize 不再复活 client；未结束帧前缀受大小上限约束；旧 child 事件不污染重开连接。
  - external-subagent stdout 单行有上限；桌面远程就绪探测遵守总超时；窗口槽装配失败完整回滚；codewave stop 后不再保持运行。

## [0.6.0] - 2026-12-04

> 主体是 **CLI `--agent`**、**MCP SSE/WebSocket transport**，以及把插件 agents/MCP 的装配与对抗边界收口。
> 含一处 **breaking**：模型调用入口的工具名 `read_file → read`、`write_file → write`（旧名在读侧归一，见 Changed）。

### Added

- **CLI `--agent <档名>`**：`daluo run/chat/tui` 启动时加载 user/project/plugin agent 档，应用模型、工具/MCP 收窄、技能、正文与子代理；未知/坏档/非法收窄统一 exit 42；`--agent=name` 与重复给也按输入错误处理。
- **MCP legacy HTTP+SSE**：`transport:"sse"`（含 `sse-ide`），GET 流 + endpoint 事件 + POST JSON-RPC；插件 `.mcp.json` 同步支持。
- **MCP WebSocket**：`transport:"ws"`，JSON-RPC over WebSocket；支持并发 id 配对、单条超时、server request 回 `-32601`。
- **插件 agents/MCP 补强**：插件 agent 的 `subagents` 只允许同插件（按 `scope+plugin` 身份校验）；插件 MCP `effects` 由第三方自报时强制 `world`；插件诊断文本统一净化控制字符。

### Changed

- **[breaking] 工具名归一**：`read_file → read`、`write_file → write`。旧名在读侧（agent 档、hooks、模型调用入口）仍归一，但**按旧名直接调用/消费工具面的外部脚本需要改名**。
- 模型调用入口跨 harness 的工具别名与大小写归一（`Read`/`Write` 等），并保留原始拼写用于留痕。
- server `/chat` 的 agent 档 `model: inherit` 归一为“不覆盖”，不再把字面量 `inherit` 发给上游。
- 插件 MCP 声明只在进程内装配一次；增删改 `.mcp.json` / manifest `mcpServers` **仅重启进程生效**（切根不重扫）。
- 插件 agent 诊断文本在 loader/manager、skill、MCP、`/chat` 400 出口统一剥 C0/C1/DEL。

### Fixed

- TUI `buildSession` 漏拷 agent 字段，导致 `--agent` 的正文/技能/子代理静默失效。
- 插件 agent 的 `subagents` 可跨 scope 引用 user/project 档（隐私/越权边界）已收紧；重复 `manifest.name` 后者整包跳过。
- server agent 档的 `model: inherit`、TUI 的 agent 工具白名单、插件 MCP 的 `mcp: []` 收窄等回归。
- 子进程 git 摘掉 `GIT_*` 定位变量，避免 pre-commit 钩子认错仓库。


## [0.5.0] - 2026-12-03

> 主体是 **CC（Claude Code）插件兼容层**与**技能斜杠**，再加 serve 对外形态的一整套硬化（跨源 API 面、就绪探针、
> 公开源多值、禁切根、并发闸、时长预算可观测）。含两处 **breaking**（mods 子系统与 loader 目录，见 Changed），
> 另有一个新渠道（飞书）与内置 verify / code-review。

### Added

- **CC 插件兼容层（mods）**：`<configHome>/plugins` 下的插件包可被加载并跑起来——manifest / `hooks.json` /
  `commands/` / 包内 `skills/`；CC 服务面 `$.fs` / `$.process`（白名单子进程）/ `$.http` / `$.env` / `$.tool` /
  `$.noun` / `$.ui`（Pane、Raster、blit、open）；classic shell hooks 与 `tool.call` 的 deny 进决策；
  桌面端右侧 Dock 的 mod 面板、TUI 的 `/mods` 命令面；`DALUO_MODS_ISOLATE=1` 把执行搬进常驻子进程（隔离宿主）；
  热重载（watch `plugins/`）。
- **技能可斜杠触发**：`/技能名 参数` 在 CLI、TUI、Web 与 `daluo run -p` 四个入口同语义；`GET /skills` 供 Web 的 `/`
  补全；技能正文里的 `!cmd` 与 `${…}` 插值走 policy 门（`DecisionAssembly.policy` 单份）；插件包内 skills 以
  `plugin:<包名>` 为来源注册（`DALUO_PLUGIN_SKILLS=1`）。
- **内置技能与钩子**：内置技能来源与声明面、代码钩子（注册表盖章的信任边界）、托管方事实。
- **内置 verify / code-review**：`verify`（含 run-skill-generator 与端类型判定、Web 与桌面驱动的真浏览器 harness）、
  `report_findings` 工具 + 三端呈现（TUI 工具卡、Web 卡片）。
- **serve 对外形态**（`spec/web-transport*.md`）：
  - `GET /ready` 就绪探针（查活动根 / 会话目录 / 配置目录 / 凭据四件本地事实，**不打模型**）；
  - **跨源 API 面** `DALUO_SERVE_TRUSTED_ORIGINS`：受信浏览器源用 Bearer 直连（cookie 一律不算、CORS、预检 204）；
  - 公开源**逗号分隔多值**；
  - 对外模式**禁止运行中切根**（`DALUO_SERVE_ALLOW_WORKSPACE_SWITCH=1` 才放）；
  - **会话级并发闸** `DALUO_SERVE_MAX_CONCURRENT_RUNS`（本机缺省不限、对外缺省 4），满了 429 + `Retry-After`；
    `GET /runs` 报 `limit`。
- **时长预算可观测**：`DALUO_SESSION_DURATION_BUDGET_MINUTES` / `DALUO_VERIFY_DURATION_BUDGET_MINUTES`（旧名仍有效）、
  `RunOutput.elapsedMs` / `budgetOverrunMs` / `runElapsedMs`、到 80% 预警一次（`/live` 帧 + CLI 一行）。
- **飞书渠道**：插件入口与发送面、`/chat` 桥与拒绝/审批/失败回投、事件层吃 SDK 拍平载荷、按会话串行。

### Changed

- **[breaking] mods 子系统改为 cordis 插件**：mod 宿主从宿主的私有实现改为 `ctx.mods` 服务面（`spec/mods-isolation.md`）；
  依赖旧内部入口的写法需要改为插件面。
- **[breaking] mods loader 目录切到 `<configHome>/plugins`**（原目录不再扫描）；插件包内 `skills/` 发现另需
  `DALUO_PLUGIN_SKILLS=1`。
- **对外模式的三处默认行为变了**（都是新形态的默认，本机形态不受影响）：切根默认 403；`/chat` 并发缺省 4；
  `/health` 的探针豁免只给 `/health` 与 `/ready`（`/auth` 仍过完整围栏）。
- **时长旋钮改名**（旧名继续生效，两者都设且值不同则启动报错）；`budget-time` 的语义未变（回合边界判据）。
- **项目 `.env` 不许再设网络暴露/凭据类旋钮**：`DALUO_SERVE_HOST` / `PUBLIC_ORIGIN` / `TRUST_HOST_SUFFIX` /
  `TOKEN` / `TRUSTED_ORIGINS` / `ALLOW_WORKSPACE_SWITCH` 只能来自进程环境或用户设置（与 `DALUO_DANGER` 同规矩）。
- Web 端：工作台四区域停靠、mod 面板落右侧 Dock、设置页移除「默认模型」卡片。

### Fixed

- **serve 对外形态的四堵静默墙**：对外模式缺 token 不再静默退回随机 token（启动即抛）；`/health` 不再被围栏挡
  （kubelet 直连 Pod IP 可探）；工作根及其来源进启动行（不再静默继承设置里上次的项目）；provider 设置页的项目根
  与其余路由同源。
- **对抗审查的 33 处缺陷**（四路独立审查，逐条复现后修）：其中 P0 性质的「仓库自带 `.env` 能把握服务开成对外监听、
  且 Bearer 就在仓库里」已堵；`isLoopbackHostname('[::1]evil.com')` 为真、`Origin` 带 userinfo 被当公开源、
  手写策略后缀漏点命中子串、API 面围栏失败的 403 无 CORS 等均已收口。
- **queued 回合的预算作用域**：`runElapsedMs` 给出整段墙钟；预算耗尽后不再开新回合（此前调用方看到「成功」而
  实际超预算多跑一段）；预警在整次 run 里只报一次；CLI 三个入口都接预警。
- **同会话并发从 500 `internal` 改为 409 `busy`**（「日志已被外部改动」是并发写者冲突，不是内部错误）。
- 技能斜杠在 `-p` / TUI 的接线漏传（`authorized-tools` 与 `!cmd` 曾哑火）、钩子信任边界收窄、插值执行器
  policy 门；CC mods 的 Raster base64 解码、`$.fs` 形状与绝对路径、`tool.call` 返回 `{}` 等一批验收修复。
- Web/桌面：工具结果结构化 `data` 接到工具行、Dock 页签换行、远端窗口不走本机路径。

## [0.4.0] - 2026-11-29

> 按《daluo 改造总清单》完成 S1–S14，并收口四个已知边界与「字符串当身份」的系统性病根。
> 以**workflow 编排**为主：写前 CAS、声明面、并发/写集、重试/中断、结构化 report、unverified、
> 波次、断点续跑、deps 契约。另含 CLI/SDK 的行为变更（见 Changed）。

### Added

- **workflow 写前指纹校验（S1）**：`write_file`/`edit` 落盘前按 **mtime → size → 内容 hash** 复核读时
  指纹，不一致返回 error（跨 session/node 的读后写不再静默覆盖）；新文件创建有 `absent` CAS；外部变动
  提醒会刷新基线，拒绝后可正常重读恢复。
- **node 声明面（S3/D4）**：`nodes[]` 支持 `model`（透传子 run `roleModel`）、`writes`（写集 glob）、
  `retries`（失败重试次数，上限 10）；`tools: []` = **零工具**（纯推理/只读任务），未知工具名 fail loud。
- **workflow 并发可配（S5/D5）**：`WorkflowDeps.maxConcurrency`、`RunInput.workflowMaxConcurrency`、
  环境变量 `DALUO_WORKFLOW_MAX_CONCURRENCY`（缺省仍 8；非法值 fail loud）。
- **写集冲突自动加边（S7）**：两份 `writes` 相交且无既有依赖的 node，按声明序自动加边（最终图进
  `workflow/start`/注册表/调度）；根 `**`、目录字面量、字面 vs glob 都能判相交。
- **节点级重试/中断（S8）**：`retries` 只重试 failed（每次独立子日志、report 带 `attempt`）；
  `WorkflowDeps.nodeSignal(nodeId)` 只停该 node；被中断的 run 不会误判 completed。
- **`subagent/report` 结构化（S10/D2）**：新增可选 `status` / `failureKind` / `usage` / `cost` / `attempt`
  （10 个生产点全覆盖；`result` 魔法前缀保留一版兼容）；`trace-tree` 按 status 显示失败/未核实。
- **`unverified` 三态（S11/D3）**：取不到证据（日志零事件/只有会话骨架/非空 `stopReason`）⇒
  `unverified`（已结算、下游级联 skipped）；`workflow/end` 与 `subagent/report` 都带该状态；
  `stopReason='verification-missing'` 仍按证据门判 failed。
- **波次进事件（S12）**：`workflow/start` 带 `waves`（按加边后的最终图与并发上限算，进度条分母）。
- **断点续跑（S13）**：`runWorkflow({ resumeFrom })` 跳过已 completed 的 node 但产出仍喂下游；
  生产入口 `RunInput.resumeWorkflow` + CLI `--resume-workflow`（读本会话最后一条 `workflow/end`）。
- **`WorkflowDeps` 契约补齐（S14）**：`runSubagent` 入参补 `signal`/`cwd`/`roleModel`/`messageInbox`；
  装配方透传会话 cwd。

### Changed

- **`tools: []` 语义**：从「继承全部工具」改为「显式零工具」（按改造清单 S3；此前为空数组等于放大权限）。
- **零证据/骨架/被截断的 node**：不再判 `completed`，改判 `unverified`；CLI 直跑注册流程时
  `failed`/`unverified` 都算未完成（退出码非 0）。
- **编排致命错**：仍上抛（G5-42），但会补一条 `workflow/end`（部分结果 + 未跑 skipped「编排致命错误」），
  不再留「有 start 无 end」。
- **波间门**：orchestrator 仍只拦非末波；工具层对末波（含平铺 DAG）的 `verify` 做终态裁决，
  **按命令归属**只把声明失败命令的 node 判 failed。
- **路径/写集归一**：文件门键统一走 `normalizePath`（会话 cwd 绝对化）；写集相交统一走
  `writeSetsIntersect`（S1 multiedit 相对路径、S7 根 glob 的旧漏判已修）。
- **`subagent/report` 消费**：展示层用 `reportVerdict`（status 优先，老日志按前缀回退），不再各自匹配前缀。

### Fixed

- 原型污染：`toString`/`constructor` 等 node id 不再让级联 skipped/波间门/中断收尾丢结果；
  `__proto__` 明确拒收（不再误报「有环」）。
- 子会话日志撞名（`api/v1` vs `api_v1`、重试 `attempt` vs 节点名）不再串日志/串证据；同批不再撞
  WriterBusy、跨批不再重放别人的证据（全篇 sessionId 归属校验）。
- 注册表坏行/高版本头不再穿出工具契约崩整轮 run；torn-tail 读后立即截断（注册表/工作区/记忆日志），
  不再在下次 append 后变成中间坏行永久写坏。
- 工具 `run` 抛错统一结果化（`tool-deadline` 安全执行），任何工具不再把异常穿透到 scheduler 崩会话。
- 外部变动提醒在 mtime 被回拨/同毫秒替换时仍能识别内容变化；自己写后重建内容基线，后续外部改动仍可判。
- 注册表 `define` 的 `tools` 契约与内联一致（trim/零工具）；`__proto__` 依赖键 define/读侧双拦。
- `workflow/start` 的 waves / 结果回显 / `workflow/end` 统一确定序（码点序；批次按声明序）。

## [0.3.1] - 2026-11-27

> `0.3.0` 之后 6 个提交：清掉跨工具契约留下的 4 条遗留，并修掉一个**把偶发红说成「负载问题」**的真实缺陷。

### Added

- **`DALUO_FSYNC` 开关**：写文件后是否 `fsync`（`1` / `true` / `on` 开，其余关，**拼错的值按默认关**）。
  打开时走「写 → `fsync` → 关 → `rename`」——`fsync` **必须在 `rename` 之前**（先 rename 再 fsync
  不保证目录项落盘）。默认关：写文件是高频操作，每次写都付一次磁盘同步不划算；
  发布产物、账本这类「掉电后不能是半截/旧内容」的才值得付。

### Changed

- **`subagent_stop` 没停到现在是 `error`，不再是 `success`**。原来回 `(子代理 X 不存在或已非运行中)`
  的 success —— 模型会以为已经停了。现在区分「不存在」与「已非运行中」，并接受 `task_list` 里
  看到的 `subagent:<id>` 形态（与 `task_stop` 认 `bash:` 同一条口径）。
- **`monitor` 的相对路径改按会话工作目录解析**（与 `read_file`/`edit`/`write_file` 同一基准）；
  并补上 **`pathScoped`** —— 它此前**连路径门都不走**（`--allow-dir` 前缀限制对它不生效）。
- **`repo_graph` 的相对路径改按会话工作目录解析**（索引本身仍是索引根相对，两种来源都能对上）；
  描述里点明「`path` 相对会话工作目录，输出里的 `file:line` 是仓库相对路径」。
- **`worktree` 的描述不再教「用 `bash` 的 `cwd` 参数」**——那个参数会被会话执行基点**覆盖**，
  模型照做会以为换了目录、其实没有。改成只教 `working_directory`，并明说 bash 的 cwd 会被覆盖。

### Fixed

- **孤儿账本清账不是原子写**（这是「连续多次提交被同一测试拦下」的真实根因）：
  收尸器用就地截断再写，并发读（每条 CLI/serve 启动都会读一遍账本）会撞上「文件是空的」那几毫秒；
  进程若恰在那刻崩，**整本账都没了**。改成同目录 tmp + `rename`。
- **真机验收闸的故障注入依赖 git 状态**：刚发版的瞬间「上个标签..HEAD」是空集，
  注入后也不产生任何未覆盖项 ⇒ 闸拿到成功码，`check:gates` 报「红证明不成立」。改成注入合成的必做面文件。

## [0.3.0] - 2026-11-27

> 这是 `0.2.2` 之后 4 天、96 个提交的成果：**18 个工具逐个做了对抗性验证，修掉 87 条真缺陷**；
> 并且把三道以前只靠自觉的纪律**变成了闸**（每次提交都拦）。

### Added

- **桌面端**：Electron 载体（`app://` 复用 `createDaluoFetch`，不 bind 端口）、原生目录选择器、启动页与应用图标。
- **工具面**：`powershell`（Windows 上没有 Git Bash 时的命令面）、`send_file`（把产物交付给用户）、
  `web_search`（可配置端点，未配则不注册）、REPL / Code Mode（缺省关、只读四件、仅全权档）。
- **`daluo web` 成为主名**，`daluo serve` 保留为别名。
- **多协议**：Anthropic Messages 翻译层（`protocol: 'anthropic'`，含流式）。
- **bash 会话级 shell 快照**：rc 里的别名与函数跨命令生效。
- **TUI**：默认改内联渲染（普通屏、历史进 scrollback）、折行位图（软换行合并精确化）、
  选中对齐（OSC52 / 键盘选 / 边缘自动滚 / 三击选行 / 双击拖按词扩）、子执行体活动面板、文件预览面。
- **工具结果 `data` 结构化** + TUI 摘要行（`bash` 的 `code`/`lines`、`read_file` 的 `path`/`bytes`/`lines`）。
- **记忆**：子目录规范懒注入；项目级**个人**规范 `AGENTS.local.md` / `CLAUDE.local.md`（不进 git）。
- **权限**：`--permission-mode` 五档（default / acceptEdits / bypassPermissions / plan / dontAsk）、
  链式命令按段授权、`daluo doctor` 显示生效权限档、`BUILD-STAMP` 运行时自检（旧 dist 不再静默跑）。
- **任务编排**：`/subtask` 把当前对话派给后台 fork；插件 mods 的声明式状态带；POPO 跨进程实例锁。
- **评测/对照**：`npm run bench:tools` —— daluo 与 claudecode 在同一批真实任务上的对照台。
- **三道新闸**（进 `check` 链，每次提交都跑）：
  - `check:verify-tools` —— 20 条**真机**行为判据（真文件 / 真会话日志 / 真 git 仓 / 真网络栈）；
  - `check:adversarial-log` —— 改了大模块就必须留对抗审查记录，`rounds` 必须 ≥1、`evidence` 必须可复核；
  - `check:ledger` 的 P6 —— `U-NN` 编号唯一性与表文一致。
- **spec 体例**：新设计 spec 必须带「用户故事 + 编号验收场景」，且每条 AC 写成
  **「假设…，当…，则…」**（前提不许省），并能在测试标题里追到 `[AC-n]`。

### Changed

- **沙箱出网默认放行**（`DALUO_SANDBOX_NETWORK=0` 可关闭）。
- **`read_file` 的续读契约**：分段/截断读的正文是「按行切片 + 行尾统一成 `\n`」，**段末已带换行**，
  照 `nextOffset` 首尾相接即原文，**不要再自己 `join('\n')`**（旧口径会多出空行）。
  整读仍是原文（CRLF 与 BOM 保真）。
- **`grep`** 补齐三种输出模式 + 上下文 + multiline + offset。
- **`edit` 按目标文件的主导行尾写回**：CRLF 文件不再产出混合行尾（`.bat` / Windows 源码不再被改坏）。
- **`write_file` 按目标文件的原编码与原 BOM 写回**：GBK 等 Node 没有编码器、无法安全写回的 ⇒
  **明确拒绝且一字节不动**（以前会静默写成 UTF-8，造出「`<meta charset="gbk">` 但字节是 UTF-8」的自相矛盾文件）。
- **路径基准统一**：`glob`/`grep` 的输出与 `read_file`/`edit`/`write_file`/`multiedit`/`git_commit` 的输入，
  一律以**会话工作目录**为基准（落在它外面则返回绝对路径）。此前 `git_commit` 会把相对路径按仓库根比对 ——
  会话在子目录里改的文件可能**没被提交**，而根下同名文件若被别人改过就会被静默提交走。
- `bash` 的输出**只剥尾部换行，不剥前导空白**（以前 `cat` 会把缩进吃掉，模型照抄 `old_string` 会失配）。
- 小改动豁免独立验证（避免为一行改动付一次完整验证）。

### Fixed

- **工具对抗性验证修掉 87 条**（18 个工具逐个真跑探针 + 敌对视角多轮挑错，每条都有能变红的判据）。
  其中 **5 条 P0**：
  - `bash` 的**孙进程泄漏**：`task_stop` 报「已停止」、而忽略 SIGTERM 的孙进程以 PPID=1 活着；
  - `edit` **静默吞行**（降级匹配 + `old_string` 带尾换行 ⇒ 匹配 2 行、删 3 行）；
  - `edit` 把 `new_string` 里的 `$&` / `$$` 当**替换模式**展开；
  - `edit` 把 GBK / 认不出编码的文件**静默按 UTF-8 写回**（整份乱码）；
  - `task_stop` **不按会话收窄**：能停掉别的会话的后台任务。
- **跨工具契约 8 条**（同一份文件被两个工具看成两回事）：编码三方不一致、CRLF 混合行尾、
  `cat` 与 `read_file` 不同源、`glob` 的输出基准、`git_commit` 的归属基准、`write_file` 能写 NUL 而 `read_file` 读不回 等。
- 其它：`serve` 收尾兜底（SIGTERM 后不退时点名句柄并强退）、损坏会话可读可归因（`--salvage`）、
  裸命令 `daluo` 进 TUI、POPO 通道 `dispose` 之后不再建 socket、Web 侧栏分组头、皮肤设置分区渲染崩溃、
  `repo_graph` 的四种路径形态全查不到、`glob`/`git_commit`/`worktree` 把裸 argv 端给模型 等。

## [0.2.2] - 2026-11-23

> 这是 `0.2.1` 之后 13 天、221 个提交的成果：`@daluo/core` 公开面 **367 → 469 个符号（纯增量，零删除）**。

### Added

- **ACP / IDE 嵌入**：`daluo acp`（stdio ACP agent）、权限往返 + 图片块、`session/load`（跨进程恢复 + 历史回放）。
- **外部 hooks**：`Stop`（每次 run 收尾）、`SubagentStop`、`PreCompact`。
- **Web 端**：旁路对话 SideChat、会话回退 Rewind、多会话页签条、右栏动态页签 + 「开始」启动页、输入卡 `!` 本机命令、模型选择器接真实 `/models`、环境条工作目录/分支选择器、上下文用量环形图、设置面板按插件分区。
- **插件体系**：`pluginUi` 扩 `text`/`secret` 并渲染到 Web；dsh 插件转换契约与扫描器；客户端插件运行时；POPO 机器人通道（配置/状态/长连接/回合桥/指令与审批转发）；皮肤中心（dsh 皮肤 L1/L2/L3、背景媒体、设置页）；启动动画插件（含独立设置分区）。
- **agent 装配档**：`.daluo/agents/*.md` 请求级装配（模型优先级 / 子代理三态 / 技能收窄 / 资源不放大）；`DALUO_SKILL_USER` 可收窄技能发现面。
- **预算与安全**：主会话墙钟预算 `DALUO_SESSION_MAX_MINUTES`；单条工具结果全局上限可配；危险命令模式表（19 条带理由，ask 不可记忆）；过宽 allow 规则降 ask；破坏性操作前数据库快照；`daluo auth stats`；Windows 无沙箱时显式可见（`DALUO_REQUIRE_SANDBOX` fail-closed）。
- **会话 / 压缩可靠性**：`tool/intent` 执行意图事件；结果未知需 `--resolve-unknown` 才推进；压缩默认走 LLM 语义摘要（规则摘要退为降级），分级回收先裁旧巨型 tool result；工具输出入检索面 + `session_read` 按 seq 回读原文。
- **记忆**：记忆维护（合并 + 留存 GC）、沉淀证据结构 + 引用校验、沉淀成本闸、召回命中计数与时间衰减、`--no-auto-recall` / `DALUO_AUTO_RECALL=0`。
- **工具**：编排类 `worktree` / `notify` / `monitor`；`daluo tools` 与 run 同一装配面；启动期点名未识别的 `DALUO_*` 环境变量。
- **TUI**：`/lessons` 采纳闭环进长期记忆。
- **评测 / 文档**：真 provider 评测模式、记忆消融实验、仓内可核查成绩单 + 口径闸、README 数字必带复算锚点、`docs/` 章节教学闭环。

### Changed

- **构建原子化**：先建到 `dist.tmp`，成功才整体换名；失败不留半成品 dist / 被改写的 manifest。发布物依赖并集改为扫 `packages/*` 自动汇总。
- **发布物**：`BUILD-STAMP` 由 `verify-install` 消费（dist 停在旧提交会被拒）；发布防护与 tracked 体积闸进 `check` 链；内部 `@daluo/*` 包一律 `private`。
- **CI**：仓库不再使用 GitHub Actions（2026-11-23 用户决定；私有仓计费/额度限制，门禁仍以本地 pre-commit 为界——`git commit --no-verify` 仍可绕过，是显式接受的边界）。

### Fixed

- **权限 / 沙箱 / 密钥**：policy 命令门禁三处字符串级绕过；相对路径绕过确认闸；bash 白名单跨根凭据改 deny；env 脱敏扩展到 PAT/CREDENTIAL/AUTH 与带凭据 URL；git hook 子进程环境脱敏；压缩重注必须过读权限。
- **会话日志**：写入口整体串行（create 撞已有日志 / 批量写不校验 / 写者锁 / 按文件分键）；tool-call 配对身份与「一次调用一条结果」；流式 `tool_calls` 身份按 id；损坏/格式过新/写者忙/事件超限按类映射而非一律 500；BOM / 非法标量行 / 带结尾换行的非法末行处理。
- **后台与流式**：`run` 收尾不再被后台任务吊住（真停真收尸）；`serve` 启动也收孤儿；后台 stop 状态等进程真退出才落定；Web 流式增量接通 `/live`。
- **服务端并发**：审批/提问通道按会话（不再全局单例互相覆盖）；`daluo serve` 认全配置面 env 与 `DALUO_SKILL_ROOTS`。
- 其余按 GitHub issue 收口：#14–#74 系列（含 #73/#74/#49、#50/#54/#56、#52/#53/#57/#58/#60、#61/#62/#63/#64/#65/#68、#69/#70、#67/#59、#51、#71/#72/#55/#66）。

### Removed

- 语义召回（向量排序）整条线撤回：自动注入改为索引常驻 + 词法兜底（`--no-auto-recall` / `DALUO_AUTO_RECALL=0` 开关保留）。

## [0.2.1] - 2026-11-10

### Fixed

- **发布物的声明树引用了不存在的包：消费者用默认 `tsconfig` 编译 `@daluo/core` 直接失败**
  （0.2.0 发布后、仓库外验收时抓到，0.1.x 全部受影响）。`@daluo/cordis` / `@daluo/cosmokit` 的
  **运行时**一直被 esbuild 内联进 `index.js`（对的，它们不单独发布），但 `tsc` 产出的 `.d.ts` 里
  留着 `from '@daluo/cordis'`——那两个包 npm 上不存在，于是 `import { AgentRunner } from '@daluo/core'`
  报 12 条 `TS2307`（`Context`/`Service` 等公开类型全被波及）。`skipLibCheck: true` 的工程不受影响，
  但那是默认关闭的开关。现在 vendor 的声明随实现一起进 `dist/vendor/`，裸说明符改写成相对路径；
  `@standard-schema/spec`（只有 `import type` 用到）的单文件声明一并带上，客户不需要多装任何包。
  发版闸同步翻面：`verify:sdk` 的 tsc 去掉 `--skipLibCheck`（它把这个缺陷咽了三个月），
  并新增一条静态判据「`.d.ts` 里的裸说明符必须是已声明依赖 / node 内置 / 相对路径」。

## [0.2.0] - 2026-11-10

**这不是补丁版：公开面净删 47 个符号。** 0.1.4 之后 core 收了一轮内核边界——终端、记忆、LSP 三族
搬去独立能力包（见 `Removed`）。`import { MemoryLog } from '@daluo/core'` 这类写法在本版**编译失败**，
按 `0.1.5` 发会让人以为无痛升级，所以 minor 位进位（0.x 的 minor 位即 breaking）。

> ⚠️ **升级前必读**：`@daluo/terminal` / `@daluo/memory` / `@daluo/lsp` 目前仍是 `private`，
> 本次**不上架**。直接用了这三族的代码请先留在 0.1.4——替代包会在真有外部需求时单独发。
> 只用会话 / 工具 / 事件 / LSP 注入面（`LspAssemblyInput`）的话，本版可直接升级。

### Added

- **外部 hooks：宿主可以把 shell 命令接到 agent 生命周期上**（新增 `EXTERNAL_HOOKS_SERVICE` /
  `ExternalHookConfig` / `ExternalHookEvent` / `SETTING_HOOKS_COMMANDS` / `外部Hook配置`）。事件词汇与
  内置 hook 共用一份（不是第二套编码），命令经 `policy` 的同一套判定，不是绕开权限的第二条路。
- **`buildThread`：事件流 → 回合视图**（新增 `buildThread` / `ThreadView` / `ThreadTurn` /
  `ThreadToolCall` / `ThreadInboxItem`）。与 `foldSession` 互补：`fold` 给「当前态」，`thread` 给
  「界面上那一列」。Web 会话页与任何要渲染对话的宿主都消费它。
- **`daluo log --tree`：把一段会话读成因果树**（新增 `buildTraceTree` / `TraceTree` / `TraceSpan` /
  `TraceSpanKind` / `TraceStatus` / `TraceEvidence`）。`run → 工具批次 / 子代理 / 工作流`，每条边标
  `evidence`（`data` = 事件自带 / `seq` = 按顺序推断），未闭合的 span 标 `unfinished` 而不是 `failed`。
  纯函数、不改输入。
- **Web 控制台（`daluo serve`）从骨架补到 22 个模块**：会话流接真数据、右栏 dock（文件预览 / 真 diff /
  xterm 终端 / 图片与 PDF 边界）、命令面板、设置整页（多提供方）、审批与提问接真数据、目标与计划模式、
  子智能体对话、插件管理、智能体团队、附件上传与图片入模、跨工作区会话搜索。产品侧能力，不进 core 契约。
- **`createAgentSession({ cwd })`：会话的工作目录只有一个来源**。`env.cwd` 在 runner 里有 10+ 个
  消费点（git 事实、workflow 注册表、技能发现、子代理隔离工作树、权限边界根、系统提示词「工作目录」
  行），宿主漏传一次就有一半能力悄悄跑在 `process.cwd()` 上。现在工厂给一次，`run()` 自动透传；
  会话只读字段 `AgentSession.cwd` 可直接交给 `createWorkflowRegistry({ cwd: session.cwd })`，
  不必再记住 `run({ env: { cwd } })` 来对齐——那条「注册了但模型说找不到」的裂缝就此闭合。
  `env` 仍是**逐键合并**（`run({ env: { date } })` 不会吞掉工厂级键），显式 `env.cwd` 仍逐 run 优先。
- **`createWorkflowRegistry({ cwd })`：宿主可以自己管理流程资产**（新增 5 个策展符号）。项目级
  流程注册表（`<cwd>/.daluo/workflows.jsonl`）此前只对模型可见——`workflow` 工具按 cwd 自动装配，
  宿主想「存一套编排、下次会话按名字复用」只能靠模型调工具、或自己拼那个文件（绕过校验）。现在
  `define` / `remove` / `list` / `get` 四个方法直接可用，校验与 fold 与内部面**同一份实现**。
  执行不在这一层：跑流程仍走会话里的模型或 `daluo run --workflow <name>`。
- **`buildTraceTree` 进策展面：宿主可以直接读因果树**（新增 6 个策展符号）。它此前只在
  `@daluo/core/internal`——而 `internal` 不进发布物（`build-sdk.ts` 只打 `index.ts` 一个入口，
  dist 里没有 `internal.js`，`exports` 也不登记它），所以 npm 装出来的包里根本 import 不到。
  现在 `loadEvents` / `foldSession` / `buildTraceTree` 三件同一批事件上的派生都在策展面，
  宿主做 RCA / 会话可视化不必自己重写一份上游追踪。`TraceEvidence`（`data` 事件自带 /
  `seq` 由序号推断）一起给，消费方能把「实测」与「推断」分开呈现。
- **`daluo --version` / `-V`**：打印 `daluo <version>` 后 exit 0，不触发凭证引导。此前
  `daluo --version` 落「未知命令 · --version」exit 42——装完没法核对版本号（0.1.4 真实安装实测）。
- **`daluo --help` / `-h`**：把用法打到 **stdout** 后 exit 0（显式求助不是错误；此前 `--help`
  也是未知命令 exit 42，`daluo --help | less` 会直接断）。无参数 / 未知命令仍是 stderr + 42。

### Fixed

- **发版闸里两条过期判据**（0.2.0 发布时撞出来的，都属「被测对象已经搬走、判据还指着旧址」）：
  `verify-install` 仍按 2026-09-21 的单文件形态找 `dist/page.js` / `page.css`，而页面早已是
  `dist/ui-web/index.html` + `assets/*.js|css`（带 hash）⇒ 发版卡在「tarball 缺页面资源」；
  `verify-sdk` 的真 PTY 探针仍调 `TerminalSession.create`，而终端三族已拆出 core（符号不在公开面、
  `node-pty` 也不再声明）⇒ `undefined (reading 'create')`。现在页面判据按新形态钉「入口 + 带 hash 的
  js/css + 外壳真引用 `/assets/`」；PTY 闸拆成两面：`verify-install` 断言 cli 的发布 manifest **真声明**
  两个原生可选依赖（issue #10 的根因），`verify-sdk` 反向断言 core **不再声明**它们。发布物侧的
  「真 spawn」如实登记为已知缺口（见 `spec/tech-stack.md` 的探针归属一段）。
- **Windows 上全量测试从 33 文件 / 81 条红 → 全绿**（`489 passed | 9 skipped`、`5789 tests`），
  过程中揪出 4 处真产品缺陷：typecheck 启动器 `spawn('npx')`（Windows 只有 `npx.cmd`，pre-commit
  唯一闸直接起不来）；JSONL 写失败回滚时追加模式句柄 `ftruncate` 报 EPERM 被静默吞掉（残留半行）；
  external hooks 硬编码 `/bin/sh`；`worktree list` 用 `root + '/'` 判前缀，Windows 反斜杠下看不见
  已建的 worktree。另有 4 道结构闸（架构 / 源码预算 / 结构化契约 / 盲区登记）把 `relative()`
  的反斜杠当键，属假红。
- **`.gitattributes`（`* text=auto eol=lf`）**：`core.autocrlf=true` 的检出把 10+ 条文本断言钉红，
  也解释了「同一份代码在 CI 与本地表现不同」。新增 `packages/core/test/helpers/{posix-shell,real-verify-env}.ts`，
  41 条依赖 POSIX shell / 权限位 / 软链 / make 的用例改成**已登记**的条件跳过
  （`scripts/blind-spot-registry.ts`，`check-blind-spots` 双向穷尽）。
- **容器瘦装的文档纠错：`-g` 会忽略 `--omit=optional`**（GitHub issue #11）：`npm i -g @daluo/cli
  --omit=optional` 在 npm 11 的全局模式下**不生效**——`node-pty` 照装（实测 cli 167M vs 本地瘦装 51M），
  linux 上照样要编译链；本地模式（`--prefix`）才生效。README 与 `spec/tech-stack.md` 一律改成
  `npm install --prefix <dir> @daluo/cli --omit=optional` + 软链，`verify:install` 补两条硬判据：
  「瘦装必须真瘦」（`node-pty` / `@trycua` 不许出现在安装结果里）与「README 那条容器命令真成立」。

### Changed

- **内核边界收敛**：`@daluo/core` 只留内核（LLM 客户端 / 调度 / 工具契约 / 事件真相 / 权限 / 插件基座）。
  终端、记忆、LSP 三族拆成独立能力包，契约跟着搬、不留垫片 ⇒ 策展面 **390 → 367**
  （`packages/core/api-surface.json` 的 diff 可逐条评审）。LSP 以**注入面**留在内核：core 管
  「怎么合并」，引擎（`@daluo/lsp`）管「怎么起」——`AssembleToolsInput.lsp` 收 `LspAssemblyInput`。
- **`daluo run --workflow <名字>`**：注册过的流程有了不经模型的直跑入口。不进 scheduler、没有模型回合，
  日志里只有编排轨迹（`workflow/start` → `workflow/end`）。
- **`daluo serve` 本机默认免 token**：直接打开 `localhost` 就能用（绑定非回环地址时仍需 token）。

### Removed

公开面撤出 47 个符号（替代包见上方升级提示，均未上架）：

- **terminal 族**：`TerminalRegistry` / `TerminalSession` / `TerminalSessionOptions` /
  `TerminalSessionStatus` / `TerminalSignal` / `TerminalSnapshot` / `TerminalWaitReason` /
  `TerminalLaunchSpec` / `TerminalOpenOptions` / `TerminalReadResult` / `TerminalSendOperation` /
  `TerminalSendResult` / `TERMINAL_DEFAULTS` / `AnsiLine` / `AnsiSpan` / `AnsiStyle` / `ansiLines` /
  `hasSgr` / `markerSnippet`，以及 shell 启动三件（`ShellDialect` / `ShellLaunch` /
  `cleanupShellLaunch` / `controlledTerminalEnv` / `prepareShellLaunch` / `terminalLaunchSpec` / `rcContent`）。
- **memory 族**：`MemoryLog` / `MemoryStores` / `MemoryState` / `MemoryEvent` / `MemoryEventType` /
  `MemoryFact` / `MemorySource` / `MemoryType` / `MemoryInvalidationReason` / `MEMORY_SOURCES` /
  `MEMORY_TYPES` / `DEFAULT_MEMORY_SOURCE` / `DEFAULT_MEMORY_TYPE` / `emptyMemory` /
  `foldMemoryEvent` / `foldMemorySession` / `restoreMemoryStores`。
- **lsp 族**（4）：`LspAssembly` / `LspServerConfig` / `createLspAssembly` / `parseLspServersEnv`；
  只保留注入面 `LspAssemblyInput`（`AssembleToolsInput.lsp` 的类型）。

## [0.1.4] - 2026-10-23

### Added

- **`message/assistant` 带上 `durationMs` 与 `finishReason`**（GitHub issue #9）：前者是这一轮请求的
  墙钟耗时（含重试，不含工具执行），宿主据此能回答「哪一轮慢」，不必再拿相邻事件的 `ts` 相减；
  后者是上游 `finish_reason` 原样（`stop` / `tool_calls` / `length` / …），`length` 是「输出被截断」
  的唯一直接信号。两者都是可选字段，旧日志缺了照读；`--debug` 的调试行也带上它们。
- **`@daluo/core` 的发布物现在声明可选依赖**（发版前 `verify:sdk` 抓到的回归）：`node-pty` /
  `@trycua/cua-driver` 挪进 `optionalDependencies` 时，`build-sdk.ts` 只抄了 `dependencies`，
  于是消费者装 `@daluo/core` 拿不到它们——终端**静默**降级到管道档。现在发布 manifest 与 esbuild
  的 `external` 读同一份清单（顺带把 `@trycua` 从 core 产物里剔出去，1.8MB → 1.1MB）。
  `verify:sdk` 同时补了「瘦安装（`--omit=optional`）能 import 且如实降级」一档。
- **`daluo rewind ls --json`**（GitHub issue #8）：单行 JSON，
  `{ok, dir, total:{checkpoints,bytes}, snapshots:[{hash,at,label,seq?,files?}]}`——面板/脚本不必再
  解析人话。`files` 是「这个快照相对上一个改了几个文件」，`label` 已剥掉内部的 `#seq=` 后缀
  （会话位置单独在 `seq` 里）。
- **`daluo rewind --snapshot-dir <dir>`**（issue #8）：把影子仓库挪到别处（大仓 / 小盘）。
  **只认命令行与进程环境变量**（`DALUO_SNAPSHOT_DIR`），**不读项目 `.env`**——否则克隆一个
  不信任的仓库就能让快照写到你指定的任何目录；外部落点按 `<workspace 名>-<路径 hash 前 8>` 分子目录，
  两个项目共用一个根也不会互相覆盖。相对路径按当前目录解析。
- **`@daluo/core` 策展面新增 `listCheckpoints` / `snapshotCost`**（issue #8）：宿主能读「能回到哪、
  占了多少」。**只给读**：打点与回退仍在 `@daluo/core/internal`——写路径摆上契约会诱使嵌入方自己打点，
  与「改文件之前自动打点」的单点真相打架。

### Changed

- **`node-pty` / `@trycua/cua-driver` 改成可选依赖**（GitHub issue #10）：两者都是原生 / 平台二进制，
  此前写进 `dependencies` ⇒ 每台机器装 `@daluo/cli` 都会连带装它们，而 `node-pty` 的预编译包只有
  darwin 与 win32，**linux 上必然走 node-gyp**（python + 编译链）——headless 容器就卡在这儿。
  现在：`npm i -g @daluo/cli` 行为不变（npm 默认仍装 optional）；只要不需要真 PTY 与 computer-use，
  可以瘦装绕开编译链——**但 `-g` 会忽略 `--omit=optional`**（见下方 Unreleased 的修正），
  容器里请用 `npm install --prefix <dir> @daluo/cli --omit=optional`（README 有整段）。缺了它们产品照旧能跑
  （终端面板降级成管道档、computer-use 报错指路），`daluo doctor` 新增第 ⑧ 项 `optional-deps`
  如实报告在不在（缺失是 `⚠`，不影响退出码）。

### Fixed

- **被 `max_tokens` 截断的坏工具参数不再被当成「重跑一次就好」**（issue #9）：`finish_reason=length`
  时模型输出是被切断的，同配置重跑还会在同一个位置断——此前它和「采样抖动」一起被归成
  `model-output`（`retryable: true`），宿主会自动重试并重复计费。现在单独一档：
  `code: "truncated"` + `retryable: false`，hint 指向调大输出上限（`llm.maxTokens` /
  `DALUO_LLM_MAX_TOKENS`）。
- **设置写错层级会被认出来并出声**（GitHub issue #6 的旁注）：`{"permission.rules": …}` 直接写在
  `settings.json` **顶层**时，文件能读、能存，但规则一条都不生效（顶层只认 `version` 与 `values`）。
  症状是「配了却被 `policy-denied`」，病灶却在「少写了一层」。现在 `run` / `chat` 在 stderr、
  TUI 在首屏**点名那个键**并给出能照着改的形状；判据只认「键名等于已登记的设置键」，
  顶层别的键（别的版本 / 别的工具写的）不会误报。

## [0.1.3] - 2026-10-22

### Added

- **流中上下文水位**（GitHub issue #2 后半）：新增事件 `context/report`（`ignorable: true`，不进 fold
  ⇒ 旧日志零迁移），每次请求落一条 `tokens` / `window` / `threshold`（压缩前还会带 `compactions`）。
  它在 `--output-format stream-json` 里就是一行事件 ⇒ 宿主在 run 结束**之前**就能拿到此刻水位，
  不必拿累加的 `usage` 去猜。
- **压缩前的模型可见预警**（issue #2 后半）：水位越过阈值的 90%（`CONTEXT_WARN_RATIO`）时，
  经 `context/injected` 给模型一段**静态**提示，让它先把要紧的东西落盘。静态是为了不去重失败
  ——动态数字会让每一轮都判成「没注入过」，于是每轮注入、每轮重算缓存前缀。
- **`response_format` 开关**（`DALUO_LLM_RESPONSE_FORMAT` / 设置 `llm.responseFormat`）：三档
  `off`（缺省，不发这个键）/ `structured`（只给显式要 JSON 的旁路：guardian、auto-memory、
  `completeStructured`）/ `always`（所有请求都发，代价是主循环正文被强制成 JSON）。
  **缺省关**：真网关实测 24 次（各 12 次）基线零破坏、收益也测不出来 ⇒ 按 opt-in 登记表的口径
  等「工具参数走样」有量级信号再开。开了但 prompt 里没有 `json` 字样时**一个请求都不发**，
  直接报 `config` 错并指路（上游会 400，自动补 prompt 会改用户输入还废掉缓存前缀）。

### Fixed

- **模型吐非法工具参数不再被归成 `unknown`**（issue #5）：此前 `tool_calls[].arguments` 不是合法
  JSON 时抛裸 `Error` ⇒ `unknown` 档 `retryable: false`，宿主看到「一次采样抖动」被当成不可重试。
  新增 `LlmToolArgsError` + `model-output` 档（`retryable: true`、`capacity: false`——换模型解决不了
  采样抖动），结构化错误行给出 `code: "model-output"`。

## [0.1.2] - 2026-10-22

### Fixed

- **命令行用法错也走结构化错误行**（0.1.1 真装验收暴露）：`--output-format bogus`、`--resume` 缺值、
  未知命令等此前各自 `console.error + process.exit`，绕开了错误分类器 ⇒ `json` / `stream-json` 档
  下 stdout 一个字节都没有。现在统一抛 `CliUsageError`，与运行期失败同一条
  `{"type":"error","code":"usage","retryable":false,"detail":"…"}` + 退出码 42。
- `--output-format` **缺值**时被判成非机读（`raw === undefined` 同时表示「flag 没出现」与
  「flag 出现但没给值」，而缺省回落 `text`）⇒ 现在算「要机读」。

## [0.1.1] - 2026-10-22

### Added

- `--output-format json|stream-json` 的 `result` 新增 `context_tokens` / `context_window`
  （本轮上下文水位与窗口大小，窗口来自压缩预算表）。此前 SDK 里已有 `contextTokens`，
  走 CLI 的脚本拿不到。
- 失败时（`json` / `stream-json` 档）stdout 会吐**一行结构化错误**：
  `{"type":"error","code":"config|network|timeout|auth|rate-limit|…","retryable":bool,"detail":"…"}`。
  `code` 与 `text` 档的错误分类同源，`retryable` 是**宿主视角**（值得重试吗）。
  **这是一处有意的契约变更**：此前失败时 stdout 一个字节都没有，脚本只能靠退出码猜原因。
- `ToolOutcome.success.unchanged`（SDK）与 `tool/result.unchanged`（事件）：工具可以自报
  「世界没有变，我在等」。两层重复检测据此豁免合法的轮询（等构建、等部署），
  并把这类调用的等待次数如实记进事件。
- MCP server 可以用 `structuredContent.unchanged === true` 自报同一件事（严格等于 `true`，
  字符串 `"true"` 不算；错误结果不认）。

### Fixed

- **合法的等待不再被判成死循环**：同工具同参数的轮询此前第 3 次就弹确认（`run` / headless 直接
  报错）、第 12 次被熔断。现在只要工具自报 `unchanged`，就不再计入重复链；等待也有上限
  （60 次）与两档提醒（30 / 55 次），到顶后仍由既有阈值收尾。
- **read-first 凭据按会话存活**：同一会话里先读后改，跨多轮 run 不再被要求重读；
  凭据按 `sessionId` 隔离，不会串到别的会话。
- **npm 包页不再是空白**：`packages/core/README.md` 与 `LICENSE` 现在复制进 `packages/core/dist`，
  `files` 字段也带上它们（npm 只自动收录**包目录**里的 README/LICENSE，而 core 是从 `dist` 发的）。
  `scripts/verify-sdk.ts` 与 `verify-install.ts` 各加一条判据，缺了直接红。

## [0.1.0] - 2026-10-21

首个公开版本，两个包都发布到公共 registry。

### Added

- `@daluo/core`（SDK）：`createAgentSession`（内存/文件会话）、`assembleTools`（16 个工具）、
  事件订阅（`session/created`、`message/user`、`prompt/system`、`context/injected`、`message/assistant`）
- `@daluo/cli`：`run` / `chat` / `tui` / `ls` / `config`，全局 `daluo` bin
- 两个包都声明 `engines.node >= 22.18.0`（用到 Node 原生 TypeScript 执行）

### 已知限制

- 0.1.0 的 npm 包页没有 README（发布前 README 还没进 `dist`），0.1.1 修
- Windows 未验：`verify-sdk.ts` 的真 PTY 探针在 `win32` 上跳过并打印理由
