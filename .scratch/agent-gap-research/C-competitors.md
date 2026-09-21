# 主流 AI Coding Agent 能力与机制调研（C 篇：竞品）

**用途**：与自研产品 daluo 做差距分析。
**抓取时间**：2026-09-21（所有页面均为当日抓取）。
**方法论**：逐产品抓官方文档，Markdown 原生页优先（Mintlify 系站点 `+ .md` / `+ /markdown`，OpenAI 文档 `+ .md`，GitHub 取 `raw.githubusercontent.com`），HTML 站点用脚本去标签转纯文本。**不使用任何先验知识补齐**：文档没有写到的，一律标注 **未见文档**。
**证据约定**：每条结论后附文档 URL。`未见文档` 表示抓取范围内未找到相关说明，不等于产品不具备该能力。

---

## 1. Claude Code

主文档：<https://docs.claude.com/en/docs/claude-code/overview>

### 1.1 上下文管理

- **压缩触发**：自动压缩在会话接近模型上下文上限时触发；`/autocompact <token>` 可显式设置触发水位（如 `/autocompact 500k`）。默认阈值按模型/配置不同：不设时在模型上限处压缩；Sonnet 4.6 / Opus 4.6（无 extended context）在 200K 边界压缩；原生 1M 窗口模型（Sonnet 5、Fable 系、Opus 4.7+）默认约 967K 触发。阈值可配。<https://docs.claude.com/en/docs/claude-code/model-config> · <https://docs.claude.com/en/docs/claude-code/context-window>
- **压缩什么**：先清理较旧的工具输出，仍不够再对整段对话做摘要；用户请求与关键代码片段保留，早期详细指令可能丢失。支持定向压缩：`/compact focus on the auth bug fix`；也可在 CLAUDE.md 中加 "Compact Instructions" 段落控制保留内容。<https://docs.claude.com/en/docs/claude-code/how-claude-code-works>
- **防抖**：若单个文件/工具输出过大导致每次摘要后立刻又撑满，自动压缩在数次尝试后停止并报 thrashing 错误，不再循环。<https://docs.claude.com/en/docs/claude-code/how-claude-code-works>
- **压缩后各类内容的命运**（逐项明确，这是全网最细的一张表）：系统提示与 output style 持续生效；项目根 CLAUDE.md 与无 scope 规则从磁盘重新注入；auto memory 重新注入；plan mode 的计划重新注入；带 `paths:` frontmatter 的规则在读到匹配文件时重新加载；子目录 CLAUDE.md 同理；Claude 读过/改过的文件按"最近修改优先"重读最多 5 个（>5000 token 的只回填路径引用，标记 `Referenced file`）；已调用 skill 正文重新注入但有上限（单 skill 5000 token、总计 25000 token，超限丢最旧）；后台命令与后台子代理继续运行并被告知仍在跑；**skill 描述列表不重新注入**；hook 早期注入的上下文随对话一起被摘要；匹配 `compact` 源的 SessionStart hook 会执行并把输出补进压缩后上下文。<https://docs.claude.com/en/docs/claude-code/context-window>
- **子代理隔离大读取**：把研究类大文件读取交给 subagent，只把摘要带回主上下文。<https://docs.claude.com/en/docs/claude-code/sub-agents>
- **Prompt cache**：请求按"系统提示 → 项目上下文 → 对话"分层排序以命中前缀缓存。**会使缓存失效**的动作：切模型、改 effort level、开 fast mode、MCP server 连接/断开（工具定义进前缀时）、启用/禁用插件、deny 整个工具、压缩对话、累积大量图片、升级 Claude Code。**不失效**：编辑仓库文件、会话中改 CLAUDE.md、改权限模式、改 output style、调用 skill/slash command、`/recap`、rewind。TTL 两种（5 分钟 / 1 小时），主对话与"其它请求"分桶，可用 `promptCacheTtl` / `subagentPromptCacheTtl` 或环境变量指定，另有 `FORCE_PROMPT_CACHING_5M`、`ENABLE_PROMPT_CACHING_1H` 覆盖。缓存键含工作目录、平台、shell、OS 版本与 git 状态快照，因此跨目录/跨 worktree 不共享缓存。可用 `/usage`、statusline 的 `prompt_cache` 或 `-p --output-format json` 的 `usage.cache_creation` 观测。<https://docs.claude.com/en/docs/claude-code/prompt-caching>

### 1.2 工具集

- **Bash**：每条命令独立进程。`cd` 在主会话内可跨命令保留（限项目目录或 `--add-dir` 加过的目录），子代理不继承 cwd，越界会重置并回写 `Shell cwd was reset to <dir>`；环境变量不跨命令保留（用 `CLAUDE_ENV_FILE` 或 SessionStart hook 持久化）；启动时 source `~/.zshrc`/`~/.bashrc`/`~/.profile` 并复用其中的 alias/函数。<https://docs.claude.com/en/docs/claude-code/tools-reference>
- **Bash 超时与输出边界**：默认超时 2 分钟（`BASH_DEFAULT_TIMEOUT_MS`），上限 10 分钟（`BASH_MAX_TIMEOUT_MS`，取两者较大值）；超时不杀进程而是**自动转后台**（以 `sleep` 开头的命令除外），结果里回写 `Command did not complete within its 120s timeout and was moved to the background` 加 task id 与输出文件路径。输出边写文件边读回：超过 5GB 的命令被杀；成功结果默认内联约 30000 字符，超出则给文件路径（截断于 64MiB）+ 前 2000 字符预览；失败结果内联约 10000 字符，超出给 head+tail 摘录且不给路径。`BASH_MAX_OUTPUT_LENGTH` 控制读回窗口（默认 30000，硬上限 150000），`bashOutputMaxChars` 同时决定内联上限与读回窗口（上限 128000，设置后忽略前一个变量）。特殊点：exit 1 只在 `grep`/`rg`/`egrep`/`fgrep`/`find`/`diff`/`test`/`[` 及 `git diff`/`git grep` 上算"正常结果"，其它命令 exit 1 算失败。Linux/WSL 可用 `CLAUDE_CODE_TOOL_MEMORY_LIMIT` 以 memory cgroup 限制工具内存。<https://docs.claude.com/en/docs/claude-code/tools-reference>
- **Edit**：纯精确字符串替换（`old_string` / `new_string`），**不用正则、不做模糊匹配**；必须通过三道校验：read-before-edit（截断的 `PARTIAL view` 不算）、精确匹配（一个空白字符差异即不匹配）、唯一性（多次出现必须加长上下文或 `replace_all: true`）。文件被外部改动后仍可编辑，条件是 old_string 精确且唯一匹配当前内容；否则需重读。用 `cat`/`nl`/`bat`/`head`/`tail`/`sed -n`/`grep`/`rg`（单文件、无管道重定向）查看也算满足 read-before-edit。<https://docs.claude.com/en/docs/claude-code/tools-reference>
- **工具清单（部分）**：Read、Write、Edit、NotebookEdit、Glob、Grep、Bash、PowerShell、LSP、WebFetch、WebSearch、Monitor、Agent、AskUserQuestion、TaskCreate/TaskStop、SendFeedback、EndConversation。Windows 上 PowerShell 与 Bash 的 shell 选择可在 settings/hooks/skills 中配置。<https://docs.claude.com/en/docs/claude-code/tools-reference>
- **后台任务**：Bash 支持 `run_in_background: true`，用 `/tasks` 管理；前台子代理启动的命令在子代理给出最终答复时终止；主对话或后台子代理启动的命令继续运行；`-p` 非交互模式下后台命令在最终结果后不久结束。<https://docs.claude.com/en/docs/claude-code/tools-reference>

### 1.3 权限与沙箱

- **档位**：`default`（Manual）/ `acceptEdits` / `plan` / `auto`（后台分类器审查并拦截高风险动作）/ `dontAsk`（自动拒绝一切本应弹窗的调用）/ `bypassPermissions`。可用 `permissions.disableBypassPermissionsMode`、`permissions.disableAutoMode` 禁用高危模式（managed settings 中最有用）。<https://docs.claude.com/en/docs/claude-code/permissions> · <https://docs.claude.com/en/docs/claude-code/permission-modes>
- **规则语法**：`Tool` 或 `Tool(specifier)`。例：`Bash(npm run build)`、`Read(./.env)`、`WebFetch(domain:example.com)`。通配 `*` 匹配任意文本（含空格）；**注意** `*` 放在子命令之前会被启动警告（如 `Bash(git * main)`），`Bash(git log *)` 是正确形态；尾随 `:*` 与尾随 ` *` 等价。工具名位置支持 glob：deny/ask 接受 `"*"`、`"mcp__*"`；allow 的工具名 glob 必须以字面量 `mcp__<server>__` 前缀起头。还支持按输入参数匹配（deny/ask 专属）：`Agent(model:opus)`、`Agent(isolation:worktree)`、`Bash(run_in_background:true)`；主内容字段（`command`/`file_path`/`url` 等）不可这样匹配。<https://docs.claude.com/en/docs/claude-code/permissions>
- **审批流**：读类工具在工作目录内免问；Bash 除内置只读命令集外需批准；文件修改需批准（"don't ask again" 仅到会话结束）；WebFetch 对预批准文档域名免问。选择永久批准时，规则写入仓库根的 `.claude/settings.local.json`（经 worktree 解析到主检出），对该仓库后续会话生效。权限提示支持加注释：在 Yes/No 上按 `Tab` 打开注释字段，选 Yes 时注释在动作执行后发给模型，选 No 时注释作为拒绝理由发给模型。<https://docs.claude.com/en/docs/claude-code/permissions>
- **OS 级沙箱**：内置 Bash 沙箱，macOS 用 **Seatbelt**（无需安装），Linux/WSL2 需 `bubblewrap`（+ 可选 seccomp 过滤器），原生 Windows 不支持（须在 WSL2 内运行）。有 auto-allow / regular permissions 两种沙箱模式；默认沙箱内可写工作目录、会话临时目录、`--add-dir` 目录。首次需要新网络域会提示批准；无法沙箱化的命令回退到普通审批流，提示标题显示 "Bash command (unsandboxed)"。可用 `sandbox.enabled`（用户级）或 managed settings 全组织强制；`sandbox.allowUnsandboxedCommands` 控制是否允许回退到非沙箱执行。保护路径包括 `.git`、`.claude` 等。<https://docs.claude.com/en/docs/claude-code/sandboxing>
- **权限与沙箱的关系**：沙箱是技术边界，权限/审批决定何时停下提问；两者叠加。<https://docs.claude.com/en/docs/claude-code/permissions>

### 1.4 会话

- **存储格式**：本地明文 **JSONL**，位于 `~/.claude/projects/`；每条消息、工具调用与结果都写入。<https://docs.claude.com/en/docs/claude-code/how-claude-code-works>
- **恢复 / fork**：`claude --continue` / `claude --resume` 在同一 session ID 下续写；`--fork-session` 或 `/branch` 把历史复制到新 session ID，原会话不变。`/resume` 选择器默认只列当前 worktree 的会话，可用快捷键扩大范围。会话与目录绑定，并行需用 git worktree。<https://docs.claude.com/en/docs/claude-code/how-claude-code-works> · <https://docs.claude.com/en/docs/claude-code/sessions>
- **压缩后恢复**：checkpoint 与对话一起保存，因此 `/rewind` 在 resume 之后仍可用。rewind 菜单提供：Restore code and conversation / Restore conversation / Restore code / Summarize from here / Summarize up to here / Never mind。checkpoint 保留最近 100 个；快照默认约 30 天后随保留策略清理（`cleanupPeriodDays` 可调）。rewind 覆盖不到：Bash 命令造成的改动、子代理的编辑、外部改动、回合中插入的消息、符号链接/硬链接路径。<https://docs.claude.com/en/docs/claude-code/checkpointing>
- **会话中切换分支**：Claude 看到当前分支的文件，但对话历史不变。<https://docs.claude.com/en/docs/claude-code/how-claude-code-works>

### 1.5 子代理 / 并行

- **隔离**：每个非 fork 子代理从空上下文开始，含自己的系统提示、Claude 写的委派任务消息、完整的 CLAUDE.md 层级（内置 Explore/Plan 除外）、父会话启动时的 git 状态快照、`skills` 字段预加载的 skill 正文、以及同级代理名册。继承不到的：output style、主对话 auto memory、上下文窗口大小（由子代理自己的模型决定）。子代理的上下文窗口按自身模型尺寸计。<https://docs.claude.com/en/docs/claude-code/sub-agents>
- **前端 / 后台**：前台阻塞主对话并把权限提示透传；后台并发运行、权限提示在主会话中弹出并标注是哪个子代理在问；后台子代理的工具集比前台更小（会话 fork 与 resume 的前台子代理除外）。fork 模式开启时（交互式会话默认）子代理走后台；fork 模式关闭时（`-p`、Agent SDK）默认后台、需要结果时前台。`Ctrl+B` 可把正在跑的任务转后台。<https://docs.claude.com/en/docs/claude-code/sub-agents>
- **嵌套**：默认允许子代理再开子代理，**最深 3 层**（`CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH` 可改，设为 1 关闭）。到深度上限时除 fork 外会收回 `Agent` 工具。交互式会话下只有顶层子代理的摘要回到用户；`-p`/SDK 下启动者不等待，迟到完成的嵌套后台子代理直接向主对话汇报。<https://docs.claude.com/en/docs/claude-code/sub-agents>
- **并发上限**：默认同一会话 20 个子代理并发，超出报 `Concurrent subagent limit reached`（`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可改；ultracode 会话豁免）。`/subtask` 发起的会话内 fork 占槽但不被限制；resume 已完成的子代理不检查上限。<https://docs.claude.com/en/docs/claude-code/sub-agents>
- **结果回传**：完成后作为完成通知在后续回合到达；可用 `name` 参数命名并被后续 message/resume 寻址。子代理最终报告会先做"输出扫描"：对仿冒 `<system-reminder>` 之类的文本插入反斜杠，命中指令形状时加 `[harness: subagent output matched instruction-shaped pattern(s):` 前缀行——只做标记不改写、也不判断是否恶意。<https://docs.claude.com/en/docs/claude-code/sub-agents>

### 1.6 记忆与规则文件

- **CLAUDE.md 加载**：从当前工作目录向上逐级加载 `CLAUDE.md` 与 `CLAUDE.local.md`，**全部拼接**而非覆盖，顺序为文件系统根 → 工作目录（越靠近启动目录越后读），同目录内 `CLAUDE.local.md` 排在 `CLAUDE.md` 之后。子目录中的文件在 Claude 读到该目录文件时才加载。HTML 块注释在注入前被剥离（代码块内的保留）。单文件上限 4MiB，超出则整份跳过。<https://docs.claude.com/en/docs/claude-code/memory>
- **.claude/rules/**：规则目录，支持 `paths:` frontmatter 做路径作用域规则（在读到匹配文件时加载）。<https://docs.claude.com/en/docs/claude-code/memory>
- **AGENTS.md**：Claude Code 可原生读取。默认策略 `claude-md-or-agents-md`：有 `CLAUDE.md`/`.claude/CLAUDE.md`/`CLAUDE.local.md`（工作目录或其上层）时只读 CLAUDE.md 系；都没有时才读 `AGENTS.md`/`.claude/AGENTS.md`。可切换为 `claude-md-and-agents-md` / `claude-md` / `managed-only`。`AGENTS.local.md`、`AGENTS.override.md`、`.agents/` 下的文件不读。需要 v2.1.277+，且在 Bedrock 等无法拉取特性开关的会话中不可用。<https://docs.claude.com/en/docs/claude-code/memory>
- **auto memory（显式记忆机制）**：Claude 自行把跨会话有用信息写入 `~/.claude/projects/<project>/memory/`，含 `MEMORY.md` 索引 + 每主题一个文件；记忆分 `user`/`feedback`/`project`/`reference` 四类，写进文件 frontmatter 的 `type` 字段。每次会话加载 `MEMORY.md` 的前 200 行或前 25KB（先到为准）；接近上限时 Claude Code 会提醒精简，超限写入仍成功但返回要求重写索引的错误；主题文件不预加载，由 Claude 按需读取。默认开启，可用 `autoMemoryEnabled` 或 `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 关闭；目录可用 `autoMemoryDirectory` 改；记忆按 git 仓库归集、**机器本地、不跨机器同步**，且不受会话 transcript 保留策略清理。写入带 frontmatter 的文件时会记 `modified` ISO 时间戳。<https://docs.claude.com/en/docs/claude-code/memory>
- **查看**：`/memory` 浏览与编辑记忆文件，`/context` 查看上下文占用分类明细（含加载了哪些 CLAUDE.md 与 auto memory）。<https://docs.claude.com/en/docs/claude-code/context-window>

### 1.7 MCP / 扩展

- **MCP**：支持 stdio 与 HTTP 传输、OAuth、工具/资源/提示；默认工具定义**延迟加载**（tool search），前缀里只放工具名，Claude 按需加载具体 schema；可用 `ENABLE_TOOL_SEARCH=auto|false` 改变加载策略。支持 `alwaysLoad` 让某 server 免于延迟加载，以及动态工具更新。MCP 配置变更需重启才生效。<https://docs.claude.com/en/docs/claude-code/mcp> · <https://docs.claude.com/en/docs/claude-code/prompt-caching>
- **扩展形态**：Skills（按需加载的流程知识，`disable-model-invocation: true` 可让描述也不进上下文，或用 `skillOverrides` 在 settings 里控制可见性）、Plugins（打包 skills/agents/hooks/MCP，仅支持本地路径加载）、Subagents、Hooks。<https://docs.claude.com/en/docs/claude-code/features-overview> · <https://docs.claude.com/en/docs/claude-code/skills>
- **SDK**：Python 与 TypeScript 库，暴露与 Claude Code 相同的工具、agent loop 与上下文管理，含 hooks、subagents、MCP、permissions、sessions（可 resume/fork）、skills/commands/memory 自动加载、plugins（本地路径）。其它语言可把 CLI 当子进程跑 `-p`。<https://code.claude.com/docs/en/agent-sdk/overview>

### 1.8 非交互模式

- **入口**：`claude -p`（print）。`--output-format text|json|stream-json`；`--json-schema` 配合 json 输出做结构化返回（结果在 `structured_output` 字段）；`--include-partial-messages` + `stream-json` + `--verbose` 拿 token 级事件流。<https://docs.claude.com/en/docs/claude-code/headless>
- **退出码**：成功 0，失败非 0；非法 flag 在运行前报错到 stderr，运行中失败（如鉴权失败）作为 stdout 的 result 打印。**resume 一个已被 EndConversation 终止的会话会报错并以 1 退出**，避免脚本把已结束的运行当成功。<https://docs.claude.com/en/docs/claude-code/headless> · <https://docs.claude.com/en/docs/claude-code/tools-reference>
- **CI 相关**：json 输出含 `total_cost_usd` 与分模型成本（客户端估算）；`--output-format stream-json` 下拒绝会以 `permission_denied` 系统消息出现，最终 result 的 `permission_denials` 列出全部；`--bare` 模式加速启动但只加载 shell 与文件工具（EndConversation 等工具不注册）；`--init-only`、`--init`、`--maintenance` 用于一次性准备，并会触发 `Setup` hook。非交互模式下后台命令在最终结果后不久结束。<https://docs.claude.com/en/docs/claude-code/headless> · <https://docs.claude.com/en/docs/claude-code/hooks>

### 1.9 可观测 / Hooks

- **Hook 事件（数量与覆盖度在本批产品中最全，约 36 个）**：`SessionStart`、`Setup`、`InstructionsLoaded`、`UserPromptSubmit`、`UserPromptExpansion`、`MessageDisplay`、`PreToolUse`、`PermissionRequest`、`PermissionDenied`、`PostToolUse`、`PostToolUseFailure`、`PostToolBatch`、`Notification`、`SubagentStart`、`SubagentStop`、`TaskCreated`、`TaskCompleted`、`Stop`、`StopFailure`、`TeammateIdle`、`ConfigChange`、`CwdChanged`、`DirectoryAdded`、`FileChanged`、`WorktreeCreate`、`WorktreeRemove`、`PreCompact`、`PostCompact`、`PreModelSwitch`、`PostModelSwitch`、`Elicitation`、`ElicitationResult`、`SessionEnd`。<https://docs.claude.com/en/docs/claude-code/hooks>
- **执行语义**：命令 hook 从 stdin 收 JSON，HTTP hook 收 POST body。退出码 0 = 成功（stdout 写调试日志；仅 `UserPromptSubmit`/`UserPromptExpansion`/`SessionStart`/`PostModelSwitch` 的纯文本 stdout 会作为上下文给模型看）；**退出码 2 = 阻塞**，且 JSON 无法覆盖（即使 `permissionDecision: "allow"` 也不行），阻塞理由取 JSON 的 reason，否则取 stderr。stdout 以 `{` 开头且以 `}` 结尾才按 JSON 解析。还支持 prompt-based hooks 与 agent-based hooks。`PreCompact`/`PostCompact` 可挂 `matcher`，另外 `SessionStart` 支持把 `compact` 作为 source 以在压缩后重新注入上下文。<https://docs.claude.com/en/docs/claude-code/hooks> · <https://docs.claude.com/en/docs/claude-code/hooks-guide>
- **遥测**：OpenTelemetry exporter 可上报按用户/会话的 cache read/creation token 等指标；`/usage` 给会话级统计与缓存命中比例；`claude --debug` 出调试日志；`/statusline` 可脚本化读 `current_usage` 与 `prompt_cache` 对象。<https://docs.claude.com/en/docs/claude-code/monitoring-usage> · <https://docs.claude.com/en/docs/claude-code/prompt-caching>

### 1.10 别人没有 / 做得特别细的点

1. **「压缩后什么活、什么死」的逐机制表**：把系统提示、CLAUDE.md、auto memory、plan、path 规则、嵌套 CLAUDE.md、文件重读（最近 5 个、>5000 token 只留路径）、skill 正文（单 5k/总 25k token 上限）、后台任务、hook 注入内容逐条列明，并说明 skill **描述列表**不重新注入。<https://docs.claude.com/en/docs/claude-code/context-window>
2. **提示缓存失效清单 + TTL 双桶可配**：明确哪些操作会打掉前缀缓存（含"改 effort level""开 fast mode""deny 整个工具"这类非常规项），主对话与子代理/压缩等"其它请求"分属不同 TTL 桶，且缓存键包含 cwd/平台/shell/git 快照导致跨目录不共享。<https://docs.claude.com/en/docs/claude-code/prompt-caching>
3. **Edit 工具的三道校验与拒绝理由**：精确匹配、唯一性、read-before-edit，并定义"哪些 Bash 查看命令算读过文件"。<https://docs.claude.com/en/docs/claude-code/tools-reference>
4. **子代理输出扫描**：对子代理最终报告做 prompt-injection 形状检测（插反斜杠 + 标记行），且明确"不做恶意性判断、不替代权限检查"。<https://docs.claude.com/en/docs/claude-code/sub-agents>
5. **Bash 超时自动转后台 + 三段式输出预算**（成功内联 30k/读回窗口可配、失败 10k head+tail 且不给路径、5GB 杀进程 + exit 1 白名单）。<https://docs.claude.com/en/docs/claude-code/tools-reference>

---

## 2. OpenAI Codex CLI

主文档：<https://developers.openai.com/codex/cli/> · 仓库 <https://github.com/openai/codex>
（Codex 文档已并入 ChatGPT 文档站，每页有 `.md` 孪生版本；以下 URL 为实际抓取的 markdown 页。）

### 2.1 上下文管理

- **压缩触发与阈值**：`model_auto_compact_token_limit` 设定自动压缩的 token 阈值（不设则用模型默认）；`model_auto_compact_token_limit_scope` 决定阈值统计的是完整活跃上下文（`total`，默认）还是扣掉已携带的压缩窗口前缀后的增量（`body_after_prefix`）。`model_context_window` 可显式声明模型窗口大小。**阈值可配**。<https://learn.chatgpt.com/docs/config-file/config-reference>
- **压缩提示词可换**：`compact_prompt` 内联覆盖压缩用的提示词；`experimental_compact_prompt_file` 从文件加载。手动压缩入口为 `/compact`（"Summarize the visible chat to free tokens"）。<https://learn.chatgpt.com/docs/config-file/config-reference> · <https://learn.chatgpt.com/docs/developer-commands>
- **压缩事件可观测**：`PreCompact` / `PostCompact` hook 均支持，`matcher` 取值 `manual` 或 `auto`，可据此区分手动与自动压缩；`SessionStart` 的 `matcher` 支持 `compact`（即在压缩后开新会话时触发）。<https://learn.chatgpt.com/docs/hooks>
- **是否保留最近 N 轮**：**未见文档**（文档只暴露阈值与作用域，未描述保留策略）。
- **Prompt cache 处理**：Codex 侧**未见文档**（hooks 输入字段中有 `permission_mode`、模型 slug 等，但无缓存字段或失效清单）。Amp 的 stream-json 输出里有 `cache_creation_input_tokens` / `cache_read_input_tokens`，Codex 文档未描述同类字段。

### 2.2 工具集

- **工具名**：配置与 hook 文档中出现的工具标识包括 `Bash`、`apply_patch`（matcher 中也可写作 `Edit` 或 `Write`）、以及 MCP 工具名 `mcp__<server>__<tool>`。`/status`、`/goal`、`/plan`、`/memories`、`/skills`、`/agent`、`/permissions`、`/ide`、`/compact`、`/archive`、`/delete`、`/debug-config`、`/statusline`、`/sandbox-add-read-dir` 等为内置 slash 命令。<https://learn.chatgpt.com/docs/hooks> · <https://learn.chatgpt.com/docs/developer-commands>
- **edit 匹配策略与失败回退**：`apply_patch` 的具体匹配算法、模糊匹配与回退行为**未见文档**（文档只提到 matcher 可用 `apply_patch`/`Edit`/`Write` 命中）。
- **Bash 输出截断 / 超时 / 后台任务**：**未见文档**。相关的间接证据是 hook 侧的"大 hook 输出"处理（hooks 文档有 `Large hook output` 小节），但不能据此推断 Bash 语义。
- **命令级规则引擎**：见 2.3 的 `prefix_rule`，它按 `execvp(3)` 风格的参数列表匹配命令前缀。<https://learn.chatgpt.com/docs/agent-configuration/rules>

### 2.3 权限与沙箱

- **两层模型**：沙箱（技术边界：能写哪里、能不能联网）+ 审批策略（什么时候必须问）。<https://learn.chatgpt.com/docs/agent-approvals-security>
- **沙箱档位**：`read-only` / `workspace-write`（默认低摩擦档）/ `danger-full-access`。`bypassPermissions` 式的全放开组合是 `sandbox_mode = "danger-full-access"` + `approval_policy = "never"`；低风险本地自动化组合是 `workspace-write` + `on-request`。<https://learn.chatgpt.com/docs/sandboxing>
- **审批档位**：`on-request`（默认在沙箱内自主，越界才问）/ `never`。**`untrusted` 已退役**，`on-failure` 已弃用；项目级"不可信"改用用户级 `~/.codex/config.toml` 里的 `[projects."/path"] trust_level = "untrusted"`。审批人可配：`approvals_reviewer = "user" | "auto_review"`（auto_review 走 reviewer 子代理，可配本地 Markdown 策略 `auto_review.policy`）。<https://learn.chatgpt.com/docs/agent-approvals-security>
- **granular 审批策略**：`approval_policy = { granular = { sandbox_approval, rules, mcp_elicitations, request_permissions, skill_approval } }`，可让特定类别的提示保持交互、其余自动拒绝。<https://learn.chatgpt.com/docs/config-file/config-reference>
- **规则语法（这是本产品最独特的一处）**：规则文件是 **Starlark**（类 Python、无副作用），放在 `rules/` 目录下（如 `~/.codex/rules/default.rules`、项目级 `<repo>/.codex/rules/` 仅在项目 `.codex/` 层受信任时加载）。核心函数 `prefix_rule(pattern=[...], decision="allow"|"prompt"|"forbidden", justification=..., match=[...], not_match=[...])`。`pattern` 是按参数位置的字面量列表，某一位可以是字面量并集（如 `["view", "list"]`）。多条命中时取最严格（`forbidden` > `prompt` > `allow`）。`match`/`not_match` 作为规则加载时校验的"内联单元测试"。可用 `codex execpolicy check --rules ... -- <cmd>` 预检，输出 JSON 含最严格决策与命中规则。<https://learn.chatgpt.com/docs/agent-configuration/rules>
- **shell 包装与复合命令的特殊处理**：对 `bash -lc` / `bash -c` 及 zsh/sh 等价形式，若脚本是纯字面词（无变量展开、无 `$FOO`、无通配）且仅用 `&&`/`||`/`;`/`|` 连接，则用 **tree-sitter 解析并拆成独立命令**再逐条套规则，最严格者胜（因此 `git add . && rm -rf /` 不会被 `["git","add"]` 的 allow 放过）；一旦出现重定向、`$(...)`、环境变量、通配或控制流，则整体视为单个 `["bash","-lc","<full script>"]` 不做拆分。<https://learn.chatgpt.com/docs/agent-configuration/rules>
- **OS 级沙箱**：平台原生——macOS 用 **Seatbelt**，通过 `sandbox-exec -p <profile>` 执行；Linux 默认 **`bwrap` + seccomp**（需装 bubblewrap）；WSL2 用 Linux 实现（WSL1 自 0.115 起不再支持）；原生 Windows 用自有 Windows sandbox（`[windows] sandbox = "unelevated" | "elevated"`，另有 `sandbox_private_desktop` 默认 true）。沙箱作用于**被 spawn 的命令及其子进程**，不只内置文件操作。<https://learn.chatgpt.com/docs/agent-approvals-security> · <https://learn.chatgpt.com/docs/sandboxing>
- **网络控制**：默认关闭。`[sandbox_workspace_write] network_access = true` 打开出网；`[features.network_proxy] enabled = true` + `domains = { "api.openai.com" = "allow", "example.com" = "deny" }` 把出网收敛到策略（"加 domain 规则本身不会启用 proxy"）。二者语义清晰区分：网络关+proxy 开 = 网络仍关；网络开+proxy 关 = 无限制直连；两者都开 = 受策略约束。<https://learn.chatgpt.com/docs/agent-approvals-security>
- **写根内的保护路径**：`workspace-write` 下 `<root>/.git`（含 `gitdir:` 指针文件解析出的目录）、`<root>/.agents`、`<root>/.codex` 递归只读。工作区默认含当前目录与 `/tmp` 一类临时目录（`/status` 可查）。<https://learn.chatgpt.com/docs/agent-approvals-security>
- **启动默认档**：检测到版本控制仓库建议 `Auto`（workspace-write + on-request），非版本控制目录建议 `read-only`；某些配置下在显式信任目录前一直是 read-only。<https://learn.chatgpt.com/docs/agent-approvals-security>

### 2.4 会话

- **恢复**：`codex resume`（按 ID 或最近一次，`--last` 默认限定当前工作目录，`--all` 跨目录搜）、`codex fork`（派生新副本）。可用 `tui.resume_cwd` 设为 `"current"` 等控制 resume 时的工作目录解析。`codex exec resume` 对应非交互续跑。<https://learn.chatgpt.com/docs/developer-commands>
- **归档 / 删除**：`/archive` 把会话移出活跃列表但保留 transcript；`/delete` 永久删除 transcript 及子会话。<https://learn.chatgpt.com/docs/developer-commands>
- **存储格式**：`transcript_path`（hook 输入字段）指向会话 transcript 文件；文档明确"transcript 格式不是稳定接口，可能变化"。会话日志可通过 `-c log_dir=...` 或 session 日志查看。**具体落盘格式与恢复语义未见文档**。<https://learn.chatgpt.com/docs/hooks> · <https://learn.chatgpt.com/docs/agent-configuration/agents-md>
- **压缩后能否恢复**：**未见文档**。

### 2.5 子代理 / 并行

- **内置与自定义**：内置 `default`（通用兜底）、`worker`（执行/修复）、`explorer`（读多的代码库探索）。自定义 agent 是 `~/.codex/agents/`（个人）或 `.codex/agents/`（项目）下的独立 TOML 文件，**必填** `name`、`description`、`developer_instructions`；可覆写 `model`、`model_reasoning_effort`、`sandbox_mode`、`mcp_servers`、`skills.config` 等会话配置项。同名时自定义 agent 优先于内置（如自定义 `explorer`）。<https://learn.chatgpt.com/docs/agent-configuration/subagents>
- **隔离与继承**：子代理**继承当前沙箱策略**；设置解析顺序为显式 spawn 值 → `[agents]` 默认 → 父会话值。<https://learn.chatgpt.com/docs/agent-configuration/subagents>
- **全局参数**：`agents.enabled`（默认 true）、`agents.max_concurrent_threads_per_session`（并发 spawn 线程上限，不含主线程；旧名 `agents.max_threads` 仍兼容）、`agents.default_subagent_model`、`agents.default_subagent_reasoning_effort`、`agents.interrupt_message`（默认 true，控制被中断时是否给模型写一条可见消息）。<https://learn.chatgpt.com/docs/agent-configuration/subagents>
- **结果回传与观察**：主线程把子代理结果汇总进最终回复；CLI 用 `/agent` 切换并检视运行中的 agent 线程，可直接要求 Codex 去 steer / 停止运行中的子代理、关闭已完成的线程。<https://learn.chatgpt.com/docs/agent-configuration/subagents>
- **能否嵌套**：文档描述了多 agent 工具与"agent 线程"，但**未说明嵌套深度限制或是否允许子代理再开子代理**。
- **触发方式**：可显式要求委派；Codex 也可按适用的 `AGENTS.md` 或 skill 指令自行委派（"Current local Codex releases delegate when you ask directly or when applicable `AGENTS.md` or skill instructions request it"）。<https://learn.chatgpt.com/docs/agent-configuration/subagents>

### 2.6 记忆与规则文件

- **AGENTS.md 发现顺序**：① 全局：`~/.codex/AGENTS.override.md`，否则 `~/.codex/AGENTS.md`，**该层只用第一个非空文件**；② 项目：从项目根（通常 git root）向下走到当前目录，每层依次检查 `AGENTS.override.md` → `AGENTS.md` → `project_doc_fallback_filenames` 中的回退名，**每层最多一个文件**；③ 合并：从根向下拼接、空行分隔，越靠近当前目录的越靠后（因此覆盖前面的）。空文件跳过；合并体积达到 `project_doc_max_bytes`（默认 32 KiB）后停止追加。指令链**每次运行重建**（TUI 每会话一次），没有需要清理的缓存。<https://learn.chatgpt.com/docs/agent-configuration/agents-md>
- **回退文件名**：`project_doc_fallback_filenames`（如 `["TEAM_GUIDE.md", ".agents.md"]`）；`CODEX_HOME` 可换 home 目录做项目级自动化身份。<https://learn.chatgpt.com/docs/agent-configuration/agents-md>
- **代码审查规则**：可在最贴近被审代码的 `AGENTS.md` 里加 `## Code Review Rules` 段。<https://learn.chatgpt.com/docs/agent-configuration/agents-md>
- **显式记忆工具（memories）**：本地 Codex 有独立的本地记忆存储，**默认关闭**，用 `[features] memories = true` 或 App 的 Settings > Personalization 打开。Codex 会把符合条件的历史会话转成 `~/.codex/memories/` 下的摘要、持久条目、近期输入与证据文件；跳过活跃/短命会话，**对生成的记忆字段做 secret 脱敏**，且**在后台异步更新**（会话结束不会立刻更新，要等空闲足够久）。相关配置：`memories.generate_memories`、`memories.use_memories`、`memories.disable_on_external_context`（用了 MCP/web search/tool search 的会话不参与生成，旧名 `memories.no_memories_if_mcp_or_web_search`）、`memories.min_rate_limit_remaining_percent`（剩余配额低于阈值就跳过生成）、`memories.extract_model`、`memories.consolidation_model`。文档明确建议：**必需的团队规则放 AGENTS.md，记忆只当辅助召回层**。`/memories` 控制当前会话是否使用/贡献记忆。<https://learn.chatgpt.com/docs/customization/memories>

### 2.7 MCP / 扩展

- **传输与认证**：STDIO（含环境变量）与 Streamable HTTP（Bearer、OAuth 含 CIMD 与 DCR、受信一方服务器的 ChatGPT 会话认证）。读取服务器初始化返回的 `instructions` 字段作为 server 级指导，并建议把最重要的前 512 字符写成自包含内容。<https://learn.chatgpt.com/docs/extend/mcp>
- **配置位置**：`~/.codex/config.toml` 或项目级 `.codex/config.toml`（仅受信项目）；桌面 App、CLI、IDE 扩展共享同一份 MCP 配置。`codex mcp` 子命令可增删、`codex mcp login/logout` 走 OAuth（仅 streamable HTTP）。Plugin 也可自带 MCP server。<https://learn.chatgpt.com/docs/extend/mcp>
- **是否双向**：**否**。`codex mcp-server` 子命令与独立 `codex-mcp-server` 二进制**已被移除**，文档指向改用 Codex app server。Codex 作为"被嵌入方"的官方通道是 `codex app-server`（JSONL-over-stdio 默认，支持 `--listen ws://IP:PORT`、`unix://`、`--code-mode-host`），文档标注其"主要用于开发与调试，可能随时变化"。<https://learn.chatgpt.com/docs/developer-commands>

### 2.8 非交互模式

- **入口**：`codex exec`（缩写 `codex e`），面向脚本与 CI 的一次性运行；`codex exec resume` 续跑非交互任务（`--last` 限当前目录，`--all` 跨会话搜）。<https://learn.chatgpt.com/docs/developer-commands>
- **输出**：默认格式化文本；`--json` 输出**逐行的 NDJSON 事件**（每个状态变化一行）。CI 建议把 `--json` 与 `--output-last-message` 配对，前者拿机器可读进度、后者拿最终自然语言结论。<https://learn.chatgpt.com/docs/developer-commands>
- **退出码**：**未见文档**（唯一例外：`codex login status` 在有凭据时以 `0` 退出，便于脚本判断）。<https://learn.chatgpt.com/docs/developer-commands>
- **其它机器可读入口**：`codex cloud list --json`（返回 `tasks` 数组 + 可选 `cursor`，任务含 `id`/`url`/`title`/`status`/`updated_at`/`environment_id`/`summary`/`is_review`/`attempt_total`）；`codex plugin * --json`；`codex execpolicy check` 输出 JSON；`codex remote-control --json`。`codex app-server` 子命令供把 Codex 嵌入自有产品（app-server 协议）。<https://learn.chatgpt.com/docs/developer-commands>

### 2.9 可观测 / Hooks

- **事件清单**：`SessionStart`、`SessionEnd`、`SubagentStart`、`SubagentStop`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PreCompact`、`PostCompact`、`UserPromptSubmit`、`Stop`、`Interrupt`。按生命周期分组：回合内 8 个（含 PreCompact/PostCompact/UserPromptSubmit/SubagentStop/Stop）、中断时 `Interrupt`（子代理不跑）、会话/子代理启动时 `SessionStart`/`SubagentStart`、主线程结束时 `SessionEnd`（子代理不跑）。<https://learn.chatgpt.com/docs/hooks>
- **matcher**：正则字符串；`"*"`、`""` 或省略即匹配全部。**并非所有事件都支持 matcher**：`PermissionRequest`（工具名，含 `Bash`、`apply_patch`、MCP 工具名）、`PostToolUse`/`PreToolUse`（工具名）、`PreCompact`/`PostCompact`（`manual`|`auto`）、`SessionEnd`（目前仅 `other`）、`SessionStart`（`startup`|`resume`|`clear`|`compact`）、`SubagentStart`/`SubagentStop`（子代理类型）；`UserPromptSubmit`、`Stop`、`Interrupt` **不支持 matcher**（配了也被忽略）。<https://learn.chatgpt.com/docs/hooks>
- **输入输出**：命令 hook 从 stdin 收单个 JSON，公共字段 `session_id`（子代理 hook 用父会话 id）、`transcript_path`、`cwd`、`hook_event_name`、`model`；回合级 hook 另有 `turn_id`；多数事件含 `permission_mode`（`default`/`acceptEdits`/`plan`/`dontAsk`/`bypassPermissions`）。输出支持 `continue`、`stopReason`、`systemMessage`、`suppressOutput`（已解析但尚未实现）；`PreToolUse`/`PermissionRequest` 只支持 `systemMessage`，返回其它字段会把该次 hook 标为失败并继续执行工具调用。退出 0 且无输出 = 成功继续。<https://learn.chatgpt.com/docs/hooks>
- **信任模型**：非 managed 的 hook 必须经用户复核并信任后才运行；同一事件的多个命中命令 hook **并发启动**，因此一个 hook 无法阻止另一个启动。支持后台 hook（有独立的"如何运行"与"限制"小节）、MCP tool hook、plugin 自带 hook、`requirements.toml` 下发的 managed hook。<https://learn.chatgpt.com/docs/hooks>
- **遥测**：OpenTelemetry 可选启用（默认关），文档给出"启用 OTel"、事件类别、安全与隐私指引三节。<https://learn.chatgpt.com/docs/agent-approvals-security>
- **调试**：`codex doctor`、`codex debug app-server send-message-v2`、`codex debug models`、`codex debug prompt-input`、`/debug-config`（检视配置层）。<https://learn.chatgpt.com/docs/developer-commands>

### 2.10 别人没有 / 做得特别细的点

1. **Starlark 规则引擎 + tree-sitter 复合命令拆分**：`prefix_rule` 带 `match`/`not_match` 内联自测，并能把 `bash -lc "a && b"` 安全拆成两条命令独立评估，明确列出"什么情况下不拆分"的边界。<https://learn.chatgpt.com/docs/agent-configuration/rules>
2. **网络双开关的语义矩阵**：`network_access`（是否给出网）与 `features.network_proxy`（是否按域名策略强制）正交，且明确"加域名规则不会自动开启 proxy"。<https://learn.chatgpt.com/docs/agent-approvals-security>
3. **审批人可外包给 reviewer 子代理**：`approvals_reviewer = "auto_review"` + `auto_review.policy` 本地策略文件，且强调"不改沙箱边界、沙箱内已允许的动作不会额外送审"。<https://learn.chatgpt.com/docs/agent-approvals-security>
4. **压缩作用域可选 `body_after_prefix`**：把自动压缩阈值的统计对象从"完整上下文"改为"扣掉已携带压缩前缀后的增量"，直接针对反复压缩场景。<https://learn.chatgpt.com/docs/config-file/config-reference>
5. **记忆生成的节流与卫生**：异步生成、跳过活跃会话、字段级 secret 脱敏、按剩余配额阈值跳过（`min_rate_limit_remaining_percent`）、外部上下文会话不参与生成。<https://learn.chatgpt.com/docs/customization/memories>

---

## 3. OpenCode

主文档：<https://opencode.ai/docs/>

### 3.1 上下文管理

- **压缩开关与参数**：`compaction` 配置项三个字段——`auto`（上下文满时自动压缩，默认 `true`）、`prune`（**移除旧工具输出以省 token**，默认 `false`）、`reserved`（压缩用的 token 缓冲，留出窗口避免压缩过程中溢出）。**触发阈值本身未见文档**（`reserved` 是缓冲而非触发水位）。<https://opencode.ai/docs/config>
- **压缩执行者是一个隐藏系统 agent**：内置 `compaction` agent 被描述为"把长上下文压缩成更小摘要，在需要时自动运行，UI 中不可选"；另有内置 `summary` agent"生成会话摘要，自动运行且不可选"。这把压缩显式建模成一种 agent。<https://opencode.ai/docs/agents>
- **压缩点可注入上下文**：插件 hook `experimental.session.compacting` **在 LLM 生成续接摘要之前触发**，可注入默认压缩提示词会漏掉的领域特定上下文。<https://opencode.ai/docs/plugins>
- **服务端可达**：HTTP API 有 `POST /session/:id/summarize`（body `{ providerID, modelID }`，返回 boolean）。<https://opencode.ai/docs/server>
- **是否保留最近 N 轮**：**未见文档**。
- **Prompt cache**：**未见文档**（`prune` 针对工具输出，不是前缀缓存策略）。

### 3.2 工具集

- **权限键即工具名**，可据此还原工具集：`read`、`edit`（覆盖 `edit`/`write`/`patch` 三者）、`glob`、`grep`、`bash`、`task`（起子代理）、`skill`、`lsp`、`question`（向用户提问）、`webfetch`、`websearch`，另有 `external_directory`（任何触碰工作目录之外路径的工具都会触发）与 `doom_loop`（同一工具调用以相同输入重复 3 次时触发）。<https://opencode.ai/docs/permissions>
- **edit 匹配策略与失败回退**：**未见文档**（`edit` 权限匹配的是文件路径模式，不是编辑内容匹配算法）。
- **bash 语义**：**未见文档**（无输出截断、超时、后台任务的描述）。仅知 bash 权限匹配的是"解析后的命令"（如 `git status --porcelain`），并提示带参数的命令要用 `"grep *"` 这种模式，`"grep"` 单独写会拦掉带参数的调用。<https://opencode.ai/docs/permissions>
- **LSP / Formatter 集成**：`lsp`、`formatters` 为独立配置域；`lsp` 权限粒度"目前非细粒度"。<https://opencode.ai/docs/config> · <https://opencode.ai/docs/permissions>

### 3.3 权限与沙箱

- **三档语义**：每条规则解析为 `"allow"`（免问执行）/ `"ask"`（提示批准）/ `"deny"`（阻止）。<https://opencode.ai/docs/permissions>
- **规则语法**：全局用 `*`、按工具覆盖；可整体设 `"permission": "allow"`。细粒度用对象语法，key 为模式，**最后一个匹配的规则胜出**（惯例是把兜底 `"*"` 放最前、具体规则放后）。通配为简易匹配：`*` 匹配零或多个字符、`?` 匹配恰好一个字符、其余字面量。支持 `~` 或 `$HOME` 开头的路径展开。示例含 `"git *": "allow"`、`"rm *": "deny"`、把 `edit` 限定到具体路径 glob。<https://opencode.ai/docs/permissions>
- **外部目录是单独的权限域**：`external_directory` 控制任何带路径入参的工具触碰工作目录之外的位置；home 展开只影响模式写法、**不会**把外部路径变成工作区的一部分，仍须显式 allow；被 allow 的目录继承与当前工作区相同的默认值（例如 `read` 默认 allow，所以其下读取也被允许，需要额外写规则才能限制）。<https://opencode.ai/docs/permissions>
- **默认值**：多数权限默认 `"allow"`；`doom_loop` 与 `external_directory` 默认 `"ask"`；`read` 默认 allow 但 `.env` 系默认 deny（`*.env`、`*.env.*` deny，`*.env.example` allow）。<https://opencode.ai/docs/permissions>
- **auto 模式**：`--auto`（或 `opencode run --auto`）自动批准所有未被显式 deny 的请求；显式 deny 仍强制生效。TUI 命令面板可开关，开启时当前 agent 旁显示 `auto` 标记。<https://opencode.ai/docs/permissions>
- **"Ask" 的三个选项**：`once`（只批这次）、`always`（本 OpenCode 会话内批准匹配建议模式的后续请求）、`reject`。**"always 会批准哪些模式"由工具提供**（例如 bash 批准通常白名单一个安全命令前缀如 `git status*`）。<https://opencode.ai/docs/permissions>
- **按 agent 覆盖**：agent 权限与全局配置合并、**agent 规则优先**；可在 JSON 里配，也可写在 agent 的 Markdown frontmatter 中（如 `permission: { edit: deny, bash: ask, webfetch: deny }`）。<https://opencode.ai/docs/permissions> · <https://opencode.ai/docs/agents>
- **OS 级沙箱**：**未见文档**（抓取的全部 opencode 文档中未出现 sandbox / seatbelt / bubblewrap / container 相关说明）。

### 3.4 会话

- **存储 / 恢复 / fork**：存在 TUI 会话命令与 server 的 `/session/*` API（含 `/session/:id/summarize`）；**具体落盘格式、恢复语义、fork/分支能力未见文档**。<https://opencode.ai/docs/server> · <https://opencode.ai/docs/tui>
- **Snapshot（会话内文件快照与撤销，默认开启）**：OpenCode 用 snapshot 跟踪 agent 操作期间的文件变更，**使你能在会话内撤销与回滚改动**；实现是「使用一个内部 git 仓库跟踪所有变更」。对大仓库或子模块多的项目会带来索引变慢与显著磁盘占用，可用 `snapshot: false` 关闭，文档明确**关闭后 agent 的改动就无法通过 UI 回滚**。<https://opencode.ai/docs/config>
- **分享即"云端会话"**：`share` 三种模式——`manual`（默认，`/share` 生成链接并复制到剪贴板）、`auto`（每个新会话自动分享并生成链接）、`disabled`；`/unshare` 撤销并删除相关数据。链接形如 `opncd.ai/s/<share-id>`，会话历史同步到其服务器。**文档明确警告分享是公开可访问的**；企业部署可整体禁用、限制为 SSO 用户、或自托管。`share` 可写进项目 `opencode.json` 并提交 git 以对团队强制。<https://opencode.ai/docs/share>
- **压缩后能否恢复**：**未见文档**。

### 3.5 子代理 / 并行

- **两类 agent**：primary agents（可直接交互，Tab 键切换）与 subagents（由 primary 调用，或用 `@` 提及手动调用）。内置 primary 两个：**Build**（默认，全工具）与 **Plan**（受限，默认把文件编辑与 bash 全设为 `ask`）。内置 subagent 三个：**General**、**Explore**、**Scout**；另有隐藏系统 agent `compaction`、`summary`、`title`。<https://opencode.ai/docs/agents>
- **嵌套深度可配**：`subagent_depth` 默认 `1`（primary 可起 subagent，但 subagent 不能再起）；设为 `2` 允许再加一层；设为 `0` 完全禁止启动子代理。<https://opencode.ai/docs/config>
- **隔离与结果回传**：**未见文档**。
- **agent 级配置项**：description、temperature、max steps、disable、prompt、model、tools（已废弃，并入 permission）、permissions、mode、hidden、task permissions、color、top_p。`max steps` 达上限时"agent 会收到一条特殊系统提示，要求它总结自己的工作并给出剩余任务建议"。<https://opencode.ai/docs/agents>

### 3.6 记忆与规则文件

- **AGENTS.md 两种作用域**：项目根 `AGENTS.md`（仅在该目录及其子目录生效）与全局 `~/.config/opencode/AGENTS.md`（跨所有会话，建议放个人规则、不入 git）。<https://opencode.ai/docs/rules>
- **Claude Code 兼容回退**：项目规则回退读 `CLAUDE.md`（无 `AGENTS.md` 时）；全局回退读 `~/.claude/CLAUDE.md`（无 `~/.config/opencode/AGENTS.md` 时）；skills 读 `~/.claude/skills/`。可用 `OPENCODE_DISABLE_CLAUDE_CODE`、`OPENCODE_DISABLE_CLAUDE_CODE_PROMPT`、`OPENCODE_DISABLE_CLAUDE_CODE_SKILLS` 分别关闭。<https://opencode.ai/docs/rules>
- **优先级（每个类别取第一个命中的文件）**：① 从当前目录向上遍历到的本地文件（`AGENTS.md`、`CLAUDE.md`）→ ② `~/.config/opencode/AGENTS.md` → ③ `~/.claude/CLAUDE.md`。同一类别内 `AGENTS.md` 胜过 `CLAUDE.md`。<https://opencode.ai/docs/rules>
- **额外指令源**：`instructions` 数组支持本地路径、glob（如 `packages/*/AGENTS.md`）与**远程 URL**（5 秒超时），并全部与 AGENTS.md 合并。**注意：opencode 不会自动解析 AGENTS.md 里的 `@file` 引用**——要靠 `instructions` 字段，或在 AGENTS.md 里用自然语言教它按需读取。<https://opencode.ai/docs/rules>
- **`/init` 会就地改进**：扫描仓库、必要时问几个问题，然后创建或**在已有 `AGENTS.md` 上改进而非盲目替换**；重点收集构建/lint/test 命令、命令顺序与聚焦验证步骤、文件名看不出的架构与仓库结构、项目约定的坑、以及对既有指令源（Cursor / Copilot 规则）的引用。<https://opencode.ai/docs/rules>
- **显式记忆工具**：**未见文档**。

### 3.7 MCP / 扩展

- **MCP**：通过 `mcp` 配置项接入外部 server。<https://opencode.ai/docs/mcp-servers>
- **是否双向**：OpenCode 自身提供 `server`（HTTP API + 事件流）供外部程序驱动，但**把自身作为 MCP server 暴露的说明未见文档**。<https://opencode.ai/docs/server>
- **Plugins 承载生命周期钩子**：TypeScript/JavaScript 模块，放 `.opencode/plugins/`（项目）或 `~/.config/opencode/plugins/`（全局）自动加载，或从 npm 安装（**启动时用 Bun 自动装**，缓存到 `~/.cache/opencode/node_modules/`）。加载顺序：全局 config → 项目 config → 全局插件目录 → 项目插件目录；同名同版本的 npm 包只加载一次，但本地插件与同名 npm 插件会各自加载。<https://opencode.ai/docs/plugins>
- **插件事件（文档中出现的）**：`event`、`tool.execute.before`、`tool.execute.after`、`chat.message`、`chat.params`、`permission.ask`、`session.idle`、`session.created`、`session.compacted`、`file.edited`、`file.watcher.updated`、`installation.updated`。<https://opencode.ai/docs/plugins>
- **其它扩展面**：Commands、Skills、Themes、Keybinds、Formatters、LSP servers。<https://opencode.ai/docs/config>

### 3.8 非交互模式

- **入口**：`opencode run`（可配 `--auto`）；`opencode` 也可带 `--auto` 启动。<https://opencode.ai/docs/cli> · <https://opencode.ai/docs/permissions>
- **JSON 输出 / 退出码 / CI 用法**：**未见文档**。CLI 文档列出了完整子命令面（`run`、`auth`、`serve`、`mcp`、`models`、`agent`、`upgrade` 等），但未描述 print/JSON 输出模式或退出码规范。<https://opencode.ai/docs/cli>
- **非交互的可编程路径是 HTTP API 而非 stdout**：`serve` 提供带认证与事件流的 HTTP API（Sessions / Messages / Commands / Files / Tools(Experimental) / LSP, Formatters & MCP / Agents / Logging / TUI / Auth / Events / Docs）。这与其它产品"用 stdout 吐 JSON"的路线明显不同。<https://opencode.ai/docs/server>

### 3.9 可观测 / Hooks

- **Hook 机制**：由 plugins 承担（见 3.7），不是配置式的 shell 命令 hook；事件清单见上。<https://opencode.ai/docs/plugins>
- **日志**：server API 有独立 `Logging` 端点组。<https://opencode.ai/docs/server>
- **调试**：**未见文档**（无 debug 模式或诊断命令的描述）。

### 3.10 别人没有 / 做得特别细的点

1. **把压缩与摘要做成具名内置 agent**：`compaction` 与 `summary` 作为隐藏系统 agent 出现在 agent 列表中，行为与其他 agent 同构，并开放 `experimental.session.compacting` hook 让插件在摘要生成前注入领域上下文。<https://opencode.ai/docs/agents> · <https://opencode.ai/docs/plugins>
2. **`doom_loop` 内建保护**：同一工具调用以完全相同输入重复 3 次即触发（默认 `ask`）。本批产品中独一份的显式死循环检测。<https://opencode.ai/docs/permissions>
3. **`external_directory` 与工作区语义显式解耦**：home 展开只是写法糖、不改变工作区边界，且被允许的外部目录继承工作区默认值——把"路径解析"与"权限边界"分开讲清楚。<https://opencode.ai/docs/permissions>
4. **`always` 批准的范围由工具自己申报**：批准时"未来会批准哪些模式"不是 UI 猜的，而是工具提供的建议模式集合。<https://opencode.ai/docs/permissions>
5. **`instructions` 支持远程 URL + glob 组合**：可从远端拉共享规则文件（5s 超时），并用 glob 批量纳入 monorepo 内分布的子包 AGENTS.md。<https://opencode.ai/docs/rules>

---

## 4. Factory Droid

主文档：<https://docs.factory.ai/> · CLI 参考 <https://docs.factory.ai/droid-cli/cli-reference>

### 4.1 上下文管理

- **压缩阈值可配、可按模型覆盖、可换模型**：`compactionTokenLimit`（触发自动压缩的 token 阈值，默认模型相关）、`compactionTokenLimitPerModel`（`{ "<modelId>": number }` 逐模型覆盖）、`compactionModel`（执行压缩的模型，`same` = 用当前会话模型，或指定具体模型 ID）。另有 `modelFallbacks`（逐模型的可用性回退路由）与复杂度路由（内置 `worker` 子代理跑 `medium`、`explorer` 跑 `light`）。<https://docs.factory.ai/droid-cli/settings>
- **压缩可被 hook 拦截并拿到元数据**：`PreCompact` 在手动或自动压缩前触发，输入含 `trigger`（`manual`|`auto`）、`custom_instructions`、`message_count`、`estimated_tokens`，用途写明是"保存上下文或添加压缩指导"。`SessionStart` 的 `source` 支持 `compact`，即在压缩后启动会话时触发。<https://docs.factory.ai/harness/hooks>
- **是否保留最近 N 轮**：**未见文档**。
- **Prompt cache**：**未见文档**。

### 4.2 工具集

- **工具面可控且可枚举**：`--list-tools` 打印可用工具；`--restrict-tools`（只允许指定工具）、`--additional-tools`（强制启用默认之外的工具）、`--disabled-tools`（禁用指定工具）。文档中出现的工具标识包括 `Read`、`Edit`、`Create`、`LS`、`Grep`、`Glob`、`ApplyPatch`、`Execute`、`FetchUrl`、`WebSearch`、`Task`、`AskUser`。<https://docs.factory.ai/droid-cli/cli-reference> · <https://docs.factory.ai/autonomy-and-safety/sandbox>
- **edit 匹配策略与失败回退**：**未见文档**。沙箱章节说明文件类工具是"每次操作前检查"，`ApplyPatch` 与 `Edit`/`Create` 同列，但未描述匹配算法或失败回退。
- **bash 输出截断 / 超时 / 后台任务**：**未见文档**（只说 Execute 工具的 shell 命令在 OS 沙箱内运行、网络流量经过滤代理）。
- **工具风险分级**：Execute 命令与 MCP 工具各带 `low`/`medium`/`high` 风险等级，与 Autonomy Level 比较决定是否自动放行。<https://docs.factory.ai/autonomy-and-safety/auto-run>

### 4.3 权限与沙箱

- **Autonomy Level 四档**（与交互模式正交）：**Off**（只有内置读工具与白名单命令，如 `Read`/`LS`/`ls`/`pwd`/`git status`）、**Low**（文件编辑 + 低风险命令与 MCP 工具）、**Medium**（Low + 可逆工作区改动：`npm install`、`pip install`、`git commit`、`mv`、`cp`、构建工具）、**High**（高风险动作除非安全检查要求审批：`docker compose up`、被允许的 `git push`、迁移、自定义脚本）。`Ctrl+L` 循环切换；`droid exec` 用 `--auto low|medium|high`。<https://docs.factory.ai/autonomy-and-safety/auto-run>
- **三张命令名单（语义分层清晰）**：`commandAllowlist`（命中即按低风险对待）、`commandDenylist`（**始终优先于 allowlist**，但你显式批准仍可执行）、`commandBlocklist`（**永不执行、无审批提示，即使全自主 / auto-run / `--skip-permissions-unsafe` 也硬停**）。内置 denylist 覆盖文件系统擦除、磁盘格式化、关机、fork bomb、大范围权限/属主变更。关键细节：**blocklist 会先解析出实际被调用的程序再匹配**，因此无法用 `bash -c "…"`、绝对路径、引号技巧或命令替换绕过。组织级管理配置优先级最高，本地/项目配置不能削弱组织策略或把自主度抬过组织上限。<https://docs.factory.ai/autonomy-and-safety/auto-run>
- **Allow always 的落地语义**：选 **Allow always** 会把例外写进用户 settings（如往 `allowedDomains` 加域名、往 `allowWrite` 加路径），当前会话立即生效；对 `denyRead`/`denyWrite` 违规，"Remove from deny list" 取代 "Allow always"。**组织级 deny 不能被用户的 Allow always 覆盖**，违规提示会标注 `(organization policy)`。<https://docs.factory.ai/autonomy-and-safety/sandbox>
- **OS 级沙箱两种作用域**：`sandbox.mode` = **`per-command`**（默认，每条 shell 命令及其子进程在 OS 沙箱内，主 Droid 进程不隔离；MCP/hook/子代理按策略逐次检查；隔离不可用时**拦该命令**）或 **`whole-process`**（整个 Droid 进程含 MCP 传输与子代理都在边界内，自身网络请求也按 `allowedDomains` 过滤；**启动时无法建立沙箱则拒绝启动**）。内核原语：macOS **Seatbelt**、Linux/WSL2 **bubblewrap + seccomp**；网络在所有平台都经 HTTP/SOCKS 过滤代理，只放行允许的域名（Factory 自身域名与 WorkOS 认证域名始终放行）。<https://docs.factory.ai/autonomy-and-safety/sandbox>
- **默认策略与合并规则**：文件读默认全允许（只挡显式 `denyRead`）；文件写默认全拒、仅 CWD 可写（`allowWrite` 加路径，`denyWrite` 覆盖 allowWrite）；网络默认除 Factory/WorkOS 域名外全拒。设置按 org > project > user 合并；`denyWrite`/`denyRead` 用并集且**组织级 deny 无法被下游移除**。<https://docs.factory.ai/autonomy-and-safety/sandbox>
- **不可检查即拦截**：开启沙箱后，只有当沙箱能对该工具可能做的一切都对照文件系统与网络规则检查时，工具才运行——**无法检查的工具被直接拦掉**。设置文件自身受保护：沙箱化进程不能写 Droid 的配置文件，因此无法悄悄改沙箱策略。<https://docs.factory.ai/autonomy-and-safety/sandbox>
- **非交互下的违规处理**：`droid exec` 里沙箱违规**自动拒绝、不提示、不挂起**，agent 收到拒绝信息并在输出中报告；交互 TUI 则中断 agent 循环弹提示（Allow once / Allow always / Deny），网络违规有实时域名提示并带 **60 秒自动拒绝超时**。<https://docs.factory.ai/autonomy-and-safety/sandbox>

### 4.4 会话

- **存储 / 恢复**：`-r`/`--resume [sessionId]` 恢复；`droid exec -s <id>` 续跑；`--fork <id>` 把一个已存在会话**复制成新副本**再续跑（fork 即分支）；`--tag`（可重复，接受名字或 JSON 对象）与 `--log-group-id` 做检索与日志分组。<https://docs.factory.ai/droid-cli/cli-reference> · <https://docs.factory.ai/droid-exec/overview>
- **worktree 隔离**：`-w`/`--worktree [name]` 在隔离 git worktree 中跑会话；交互模式可从当前分支派生（`<current>-wt`）或显式指定分支名；headless 可把自动化任务隔离在自有分支；文档给出"同一仓库并行会话 / 并行分发 headless 任务而不互相覆盖文件"的工作流。Factory App 亦有 worktrees 概念。<https://docs.factory.ai/droid-cli/cli-reference> · <https://docs.factory.ai/factory-app/worktrees>
- **存储格式**：**未见文档**（只有 session id、tag、log group 这些检索维度）。
- **压缩后能否恢复**：**未见文档**。

### 4.5 子代理 / 并行

- **Custom droids = 子代理**：Markdown 文件放在 `<repo>/.factory/droids/`（项目，随仓库共享）或 `~/.factory/droids/`（个人）；同名时项目定义胜。CLI 扫描每个 `droids/` 顶层、校验每个定义，把合法 droid 暴露为 Task 工具的 `subagent_type` 目标。内置两个：`worker`、`explorer`。默认启用，可在 `/settings` 的 Experimental 区关闭。<https://docs.factory.ai/harness/subagents>
- **隔离与能力**：每次调用都在**全新上下文窗口**里通过 Task 工具运行；有独立系统提示、模型偏好与工具策略；可限制为只读、只编辑或精选工具集；**返回单条最终消息，除非父代理转述，否则用户看不到**。<https://docs.factory.ai/harness/subagents>
- **嵌套：明确禁止**。原文：子代理"非交互运行，`AskUser` 工具对其禁用，且子代理不能启动自己的子代理（`Task` 工具对它不可用）。若信息不清或被阻塞，子代理回报而不是提问"。<https://docs.factory.ai/harness/subagents>
- **前后台**：文档有独立的 Foreground and background 小节。<https://docs.factory.ai/harness/subagents>
- **独立自主度**：子代理默认继承父会话 Autonomy Level，也可用 `Subagent autonomy level` 设置（`inherit`/`off`/`low`/`medium`/`high`）指定，**始终被裁剪到组织 Maximum Autonomy Level**；Spec Mode 下为只读。<https://docs.factory.ai/autonomy-and-safety/auto-run>
- **Mission Mode（多 agent 编排）**：`droid exec --mission` 需要 `--auto high` 或 `--skip-permissions-unsafe`；可分别指定 `--worker-model` / `--worker-reasoning-effort` / `--validator-model` / `--validator-reasoning-effort`——即显式区分 **worker 与 validator 两种角色**并各配模型与推理档。<https://docs.factory.ai/droid-cli/cli-reference>

### 4.6 记忆与规则文件

- **发现范围（比多数产品宽）**：存在 git root 时从 cwd 向上搜到 git root，每层检查目录本身以及三个上下文目录 `.factory/`、`.agents/`、`.agent/`；另检查个人目录 `~/.factory/`、`~/.agents/`、`~/.agent/`。<https://docs.factory.ai/harness/agents-md>
- **优先级心智模型**：当前用户请求 > 常驻指令；嵌套项目文件细化根项目文件；项目文件覆盖个人默认；**个人文件应描述偏好，而不是与仓库规则对抗的硬要求**。<https://docs.factory.ai/harness/agents-md>
- **兼容文件名**：`AGENTS.md`（推荐）、`agents.md`、`Agents.md`、`CLAUDE.md`、`Claude.md`。文档明确表态"这是一组兼容集合，不是建站清单——不要每个都建，跨文件名重复规则只会浪费上下文而没有增加信号"。<https://docs.factory.ai/harness/agents-md>
- **嵌套指令的诚实建议**：只有当某目录树确有不同命令、约定、生成物或属主规则时才用嵌套文件；"不要用嵌套文件复述根规则"。<https://docs.factory.ai/harness/agents-md>
- **上下文预算（罕见的显式数字）**：初始 AGENTS 风格指引加载上限 **80,000 字符**；动态 Read-path 指引发现上限 **40,000 字符**。并强调"这是上限不是目标，更小的文件通常更好"。<https://docs.factory.ai/harness/agents-md>
- **显式记忆工具**：**未见文档**。

### 4.7 MCP / 扩展

- **MCP**：`harness/mcp` 文档 + `droid mcp` 命令组。沙箱章节给出关键安全细节——本地启动的 MCP server 会收到**最小化环境**（丢弃宿主环境变量，只保留安全运营白名单加上 `mcp.json` 中显式设置的键）；MCP 工具的文件系统与网络请求都受检查。<https://docs.factory.ai/harness/mcp> · <https://docs.factory.ai/autonomy-and-safety/sandbox>
- **Skills**：文档明确 `allowed-tools` **不可作为安全边界**，要强制工具访问须用带工具策略的 custom droid、或在受限子代理中运行——这种"能力声明 ≠ 安全边界"的表态在同类文档中较少见。<https://docs.factory.ai/harness/skills>
- **Plugins / Connectors / Custom slash commands**：均为独立扩展面，另有企业内部 plugin marketplace。<https://docs.factory.ai/harness/plugins> · <https://docs.factory.ai/harness/connectors> · <https://docs.factory.ai/harness/custom-slash-commands>
- **是否双向**：**未见文档**（未找到把 Droid 自身作为 MCP server 暴露的说明）。Droid 作为"被驱动方"的通道是 `stream-jsonrpc` 与官方 SDK（TypeScript `@factory/droid-sdk`、Python `droid-sdk`）。<https://docs.factory.ai/droid-exec/overview>

### 4.8 非交互模式

- **入口**：`droid exec`（一次运行、跑完即退），默认 **spec mode（只读）**，需 `--auto` 才允许编辑与执行命令；`-f/--file` 从文件读 prompt，支持管道输入。<https://docs.factory.ai/droid-exec/overview>
- **输出格式**：`text`（默认）、`json`、`stream-json`、`stream-jsonrpc`。`--input-format` 用于多轮会话，须与 `--output-format` 匹配；`stream-json` 输入模式**已废弃但仍可解析并打印警告**。raw JSON-RPC 模式可把 Droid 当长驻子进程驱动：每行 stdin 是一个 JSON-RPC 请求，每行 stdout 是响应/服务端请求/通知，核心方法含 `droid.initialize_session`、`droid.load_session`。<https://docs.factory.ai/droid-cli/cli-reference> · <https://docs.factory.ai/droid-exec/overview>
- **退出码规范**：`0` 成功；`1` 一般运行时错误；`2` 非法 CLI 参数/选项。不支持的 flag 在**运行前**就被拦下。<https://docs.factory.ai/droid-cli/cli-reference>
- **fail-fast 契约（写进文档的承诺）**：若请求的动作超出当前自主级别，`droid exec` **立即停止**、返回**非零退出码**、并且**不做任何部分修改**——目的是保证脚本与 CI 的可预测性。本批产品中唯一把"不产生半成品改动"写成明文承诺的。<https://docs.factory.ai/droid-exec/overview>
- **CI 相关**：`--output-format json` 用于脚本解析；`--list-tools --output-format json` 可枚举工具；`--log-group-id` + `--tag` 便于下游聚合；`--settings <path>` 可为单次进程叠加设置文件；文档建议"CI 里选能完成任务的最低 `--auto` 级别"。<https://docs.factory.ai/droid-cli/cli-reference> · <https://docs.factory.ai/autonomy-and-safety/auto-run>

### 4.9 可观测 / Hooks

- **事件清单**：`PreToolUse`、`PostToolUse`、`UserPromptSubmit`、`Notification`、`Stop`、`SubagentStop`、`PreCompact`、`SessionStart`、`SessionEnd`。<https://docs.factory.ai/harness/hooks>
- **每个事件的输入语义写得很细**：`PreToolUse` 在"Droid 构造完工具参数之后、工具运行之前"触发，输入 `tool_name`/`tool_input`，可拦截风险操作、批准安全工具、**改写工具输入**；`Notification` 的 `notification_type` 枚举为 `permission_prompt`/`idle_prompt`/`auth_success`/`elicitation_dialog`；`Stop` 输入含 `stop_hook_active`、`tool_execution_count`、`elapsed_time`；`SubagentStop` 含 `task_name`/`task_result`/`task_error`；`PreCompact` 含 `trigger`/`custom_instructions`/`message_count`/`estimated_tokens`；`SessionStart` 的 `source` 为 `startup`/`resume`/`clear`/`compact` 并可带先前会话 ID；`SessionEnd` 的 `reason` 为 `clear`/`logout`/`prompt_input_exit`/`other`。<https://docs.factory.ai/harness/hooks>
- **决策语义按事件区分**：`PostToolUse` 的 `decision: "block"` 在工具已执行后把 `reason` 发回 Droid，`hookSpecificOutput.additionalContext` 追加更多上下文；`UserPromptSubmit` 的 block 阻止提示被处理并把 reason 给用户；`Stop`/`SubagentStop` 的 block **阻止停止**（须带 reason 让 Droid 知道下一步做什么）；`SessionStart` 的 `additionalContext` 追加到新会话上下文；`SessionEnd` **不能阻塞**，仅用于清理与日志。<https://docs.factory.ai/harness/hooks>
- **hook 本身也在沙箱内**：hook 命令会被沙箱包裹，与 Execute 工具共用同一代理与运行环境；**若沙箱无法建立，hook 被阻止而不是在宿主机上运行**。这是 hook 安全模型里少见的处理。<https://docs.factory.ai/autonomy-and-safety/sandbox>
- **遥测 / 排障**：`--log-group-id` 做日志分组；hooks 文档有独立 Debugging 小节；企业侧有审计日志与合规监控页面。<https://docs.factory.ai/harness/hooks> · <https://docs.factory.ai/enterprise/audit-log>
- **Droid Shield**：`autonomy-and-safety/droid-shield` 为独立的安全能力页面。<https://docs.factory.ai/autonomy-and-safety/droid-shield>

### 4.10 别人没有 / 做得特别细的点

1. **`commandBlocklist` 不可绕过，且先解析真实程序再匹配**：在任何自主级别、任何批准下都不执行，并明确挡住 `bash -c`、绝对路径、引号技巧与命令替换——三层名单（allow/deny/block）语义边界清晰。<https://docs.factory.ai/autonomy-and-safety/auto-run>
2. **沙箱两种作用域 `per-command` vs `whole-process`**：前者只沙箱化每条 shell 命令、MCP/hook/subagent 逐次按策略检查（隔离不可用则拦该命令）；后者把整个 Droid 进程（含 MCP 传输、子代理、以及 Droid 自身的网络请求）放进边界，**启动时无法建立沙箱就拒绝启动**。<https://docs.factory.ai/autonomy-and-safety/sandbox>
3. **子代理明确不能嵌套、且明确不能提问**：`Task` 对子代理不可用、`AskUser` 对子代理禁用，遇阻塞就回报——把"子代理不能变成人机对话入口"写死。<https://docs.factory.ai/harness/subagents>
4. **Mission Mode 的 worker/validator 双角色**，且可分别指定模型与推理档。<https://docs.factory.ai/droid-cli/cli-reference>
5. **fail-fast 不产生部分修改 + 退出码写进契约**（`0`/`1`/`2`）。<https://docs.factory.ai/droid-exec/overview>

---

## 5. Gemini CLI

主文档：<https://github.com/google-gemini/gemini-cli>（README + `docs/`）

### 5.1 上下文管理

- **压缩触发阈值可配且是一个比例**：`model.compressionThreshold`，取值是"上下文使用比例"，文档示例 `0.2`、`0.3`，**默认 `0.5`**——即用到约一半就开始压缩。这是本批产品中唯一把触发点默认设在一半的产品。另有 `ui.hideContextSummary`、`ui.footer.hideContextPercentage`（默认 `true`，即默认隐藏上下文占用百分比）等 UI 展示项。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md>
- **压缩可被 hook 观测**：`PreCompress` 事件在上下文压缩前触发，影响为 Advisory，用途是保存状态与通知用户。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md>
- **工具输出截断阈值可配**：`tools.truncateToolOutputThreshold`，默认 **40000** 字符（设为 0 或负数可禁用截断）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md>
- **是否保留最近 N 轮**：**未见文档**。
- **Token caching（官方专门的成本优化机制）**：自动对 **API key 与 Vertex AI** 用户启用 token caching，复用先前的系统指令与上下文以减少后续请求处理的 token 数。**OAuth 用户（Google 个人/企业账号）不可用**，因为 Code Assist API 目前不支持 cached content creation。用 `/stats` 查看使用量与缓存节省。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/token-caching.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/configuration.md>
- **可绕过摘要的 web fetch**：`experimental.directWebFetch`（默认 `false`）启用"绕过 LLM 摘要"的 web fetch 行为。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md>

### 5.2 工具集

- **工具名与分类（文档按 Kind 分类列出全部工具）**：Execution `run_shell_command`；File System `glob`、`grep_search`（旧别名 `search_file_content`）、`list_directory`、`read_file`、`read_many_files`、`replace`、`write_file`；Interaction `ask_user`、`write_todos`；MCP `list_mcp_resources`、`read_mcp_resource`；Memory `activate_skill`、`get_internal_docs`；Planning `enter_plan_mode`、`exit_plan_mode`；System `complete_task`（子代理用来结束任务并把结果交回父 agent，用户不可用）；Web `google_web_search`、`web_fetch`；另有实验性 Task Tracker 工具组（`tracker_create_task`/`tracker_update_task`/`tracker_get_task`/`tracker_list_tasks`/`tracker_add_dependency`/`tracker_visualize`）与 `update_topic`。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md>
- **Edit（`replace`）的匹配策略**：默认期望**恰好找到并替换一处** `old_string`；要多处替换同字符串须设 `allow_multiple: true`。参数含 `instruction`（变更的语义描述，必填）。设计取向写明是"精确、靶向的改动，要求 `old_string` 周围有充分上下文以确保改对位置"。**失败回退行为未见文档**（只描述了唯一性约束，未说明失败时是否自动扩大上下文重试）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/file-system.md>
- **Bash（`run_shell_command`）**：Windows 用 `powershell.exe -NoProfile -Command`，其它平台用 `bash -c`。参数 `command`、`description`、`dir_path`、`is_background`（**启动后立即转入后台**）。返回 JSON 含 `Command`、`Directory`、`Stdout`/`Stderr`、`Exit Code`、`Background PIDs`。**输出截断/超时未在此页说明**（截断阈值见 `tools.truncateToolOutputThreshold`）。支持交互式命令：`tools.shell.enableInteractiveShell` 开启后用 `node-pty`（不可用时回退到 `child_process`，则不支持交互式）；`tools.shell.showColor` 仅在交互式模式下生效。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/shell.md>
- **工具发现可扩展**：可用 `tools.discoveryCommand` 配置自定义工具发现，或接入 MCP servers；工具注册由 `ToolRegistry` 管理。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md>
- **Plan Mode 是工具而非模式开关**：`enter_plan_mode` 切入只读的 Plan Mode，`exit_plan_mode` 定稿计划、提交审阅并请求批准开始实现。Plan Mode 下 `web_fetch` 需要显式用户确认。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/plan-mode.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md>

### 5.3 权限与沙箱

- **策略引擎（独立于权限模式的一套规则系统）**：规则是 TOML 文件，放 `~/.gemini/policies/*.toml`（该目录下所有 `.toml` 都被加载合并）。每条 `[[rule]]` 由**条件**（工具名、参数、当前审批模式）、**决策**（`allow`/`deny`/`ask_user`）、**优先级**（0–999，高者胜）组成；引擎在所有命中规则中取**优先级最高**的一条。字段含 `toolName`（可数组）、`subagent`（规则只作用于该子代理发出的调用）、`mcpName`、`argsPattern`（对工具参数的正则）、`decision`、`priority`、`denyMessage`（返回给模型与用户，用于解释为何被拒）、`modes`（规则生效的审批模式集合，省略则全部）、`interactive`（限定交互/非交互环境）、以及 `allowRedirections`。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md>
- **shell 专用语法糖**：`commandPrefix`（命令以某串开头）与 `commandRegex`（对命令的正则，注意它测试的是参数的 JSON 表示，所以形如 `{"command":"..."}`，`^` 通常要避免）；两者是 `toolName = "run_shell_command"` + `argsPattern` 的语法糖，**不能在同一规则里同时使用**。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/shell.md>
- **重定向默认需要确认（细粒度豁免）**：默认策略引擎在检测到重定向操作符（`>`、`>>`、`<`、`<<`、`<<<`）时会要求确认，**即使某条规则命中了该命令**；规则可置 `allowRedirections = true` 豁免。该权限是**逐规则的**：在链式命令（如 `cmd1 > file && cmd2`）中，每条被拆出的命令各自的规则都必须允许重定向。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md>
- **MCP 与子代理的专用语法**：有面向 MCP 工具的规则段（可按 `mcpName` 允许某工具、拒绝某 server 的全部工具、或对全部 MCP 调用要求用户确认）与面向子代理的规则段。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md>
- **可信目录是独立机制**：`trusted-folders` 有专门的文档页（`cli/trusted-folders.md`，安全权限逻辑）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/trusted-folders.md>
- **OS 级沙箱（本批产品中平台选项最多）**：`gemini -s` / `GEMINI_SANDBOX=true` / `tools.sandbox` 三种开启方式。支持 **5 种方法**：① **macOS Seatbelt**；② **容器化（Docker/Podman）**（文档标记为 Recommended）；③ **Windows 原生沙箱**；④ **gVisor / runsc**（仅 Linux）；⑤ **LXC/LXD**（仅 Linux，实验性）。有 sandbox expansion（沙箱扩展）与"包含工作区外文件"的章节，以及自定义 sandbox flags、Linux UID/GID 处理、调试用 "Inspect sandbox"（检查环境、列出挂载）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md>
- **文件类工具的统一边界**：所有文件系统工具都在 `rootDirectory`（cwd 或工作区根）内操作——这是安全约束的写法。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/file-system.md>

### 5.4 会话

- **恢复**：`cli/tutorials/session-management` 覆盖"恢复、管理与回放对话"（resume/manage/rewind）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/tutorials/session-management.md>
- **Checkpointing（默认关闭，开启后自动）**：默认禁用，须在 `settings.json` 里设 `{ "general": { "checkpointing": { "enabled": true } } }`（`--checkpointing` 命令行 flag 在 0.11.0 已移除）。当你批准一个会修改文件系统的工具（如 `write_file`、`replace`）时自动创建 checkpoint，内容包含三部分：① **git 快照**——在 `~/.gemini/history/<project_hash>` 的**影子 git 仓库**里提交一次，捕获当时完整项目状态，**不干扰你项目自身的 git 仓库**；② 到那时为止的完整对话历史；③ 即将执行的**那个工具调用本身**。存储位置：git 快照在影子仓库，会话历史与工具调用在项目临时目录下的 JSON 文件（典型为 `~/.gemini/tmp/<project_hash>/checkpoints`）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md>
- **恢复语义有 "重新提议原工具调用" 这一步**：`/restore` 会还原快照中的全部文件、恢复对话历史、**并重新提出原来那个工具调用**，让你可以选择重跑、修改或忽略。checkpoint 文件名由时间戳 + 被改文件名 + 工具名组成（如 `2025-06-22T10-00-00_000Z-my-file.txt-write_file`）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md>
- **Rewind（与 checkpoint 互补的另一条路径）**：`/rewind` 或连按两次 `Esc`，交互式列出历史交互（最近的在最下），选中后给最多三个选项：**Rewind conversation and revert code changes** / **Rewind conversation**（只回退对话，保留文件改动）/ **Revert code changes**（只回退文件，保留对话），无文件改动时隐藏与代码相关的选项。关键说明：rewind 只影响**编辑类工具**造成的文件改动，**不会**撤销你手动的编辑或 shell 工具（`!`）触发的改动；且 **rewind 能跨聊天压缩点工作**，因为它是从存储的会话数据里重建历史。这与 Claude Code 的 rewind 语义高度相似，但有两处自述差异（只覆盖编辑工具；显式声明可跨压缩点）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/rewind.md>
- **压缩后能否恢复**：可以——rewind 文档明确"Rewind works across chat compression points by reconstructing the history from stored session data"。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/rewind.md>
- **存储格式**：JSON（checkpoint 元数据）+ 影子 git 仓库（文件快照）；会话历史本身的落盘格式**未见文档**。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md>

### 5.5 子代理 / 并行

- **两种调用方式**：自动委派（主 agent 被指示在任务匹配专长时使用专门子代理）与强制指定——prompt 开头用 `@<agent-name>`，此时 CLI 会注入一条系统提示推动主模型立刻使用该子代理工具。子代理以**同名工具**的形式暴露给主 agent，调用即委派任务，完成后回报发现。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **内置子代理**：`codebase_investigator`（分析代码库、逆向工程、理解复杂依赖，默认启用）、`cli_help_agent`、`generalist_agent`、`browser_agent`。可在 `settings.json` 的 `agents.overrides` 下覆盖其设置（如强制模型、增加轮数）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **隔离**：每个子代理跑在**自己独立的上下文循环**里——独立历史（不膨胀主 agent 上下文）、工具隔离（只有被显式授予的工具）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **递归保护：明确禁止**。原文："为防止无限循环与过量 token 消耗，子代理**不能**调用其它子代理。即使给子代理授予了 `*` 工具通配符，它仍然看不到也无法调用其它 agent。"<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **工具隔离是架构级特性**："Subagent tool isolation 让 Gemini CLI 脱离单一全局工具注册表"——可在 agent 定义里用 `tools` 列表精确指定可访问工具、**在内联 frontmatter 里定义仅属于该 agent 的 MCP servers**、保持状态隔离，并可用策略引擎按"正在执行的子代理名字"施加细粒度规则。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **管理界面**：TUI 有 `/agents` 做交互式管理，也可用 `settings.json` 做持久配置；另有"优化子代理"章节。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>
- **远程子代理（Agent2Agent）**：`core/remote-agents.md` 与 `core/subagents.md` 中的 "Remote subagents (Agent2Agent)" 一节；另有 extension subagents。这些在文档索引中标记为 🔬（实验性）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md>

### 5.6 记忆与规则文件

- **GEMINI.md 三层层次结构**：① **全局** `~/.gemini/GEMINI.md`（所有项目的默认指令）；② **环境/工作区**：在配置的工作区目录及其父目录中搜索 `GEMINI.md`；③ **JIT（即时）上下文文件**：当工具访问某个文件或目录时，CLI 自动扫描该目录及其向上到可信根的祖先中的 `GEMINI.md`——让模型只在需要时才看到针对特定组件的指令。所有找到的文件内容**拼接**后随每个 prompt 发送。footer 显示已加载上下文文件数量。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md>
- **文件名可换（含 AGENTS.md）**：`context.fileName` 可设为字符串或数组，例如 `["AGENTS.md", "CONTEXT.md", "GEMINI.md"]`——即 AGENTS.md 是通过配置纳入而非硬编码。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md>
- **导入机制（@file.md）**：`GEMINI.md` 里可用 `@file.md` 导入其它文件内容，支持相对与绝对路径；细节见专门的 Memory Import Processor 参考页（`reference/memport.md`）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md>
- **`/memory` 命令**：`/memory show` 显示当前层次记忆拼接后的**完整内容**（可核对究竟给了模型什么）；`/memory reload` 强制重新扫描并加载所有位置。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md>
- **显式记忆：把记忆路由到三个层级的 Markdown 文件**（有独立文档页 `tools/memory.md`）。Gemini CLI 用「直接编辑 Markdown 记忆文件」的方式持久化durable facts、用户偏好与项目细节，并按归属路由：**共享的项目指令写进仓库的 `GEMINI.md`**、**私有项目笔记写进按项目隔离的 private memory 目录**、**跨项目的个人偏好写进全局 `~/.gemini/GEMINI.md`**。技术行为：用 `write_file` 或 `replace` 编辑文件；存储的事实会被**自动纳入层级上下文系统**、对所有后续会话生效；格式上要求保持精简、**避免同一事实在多个记忆层级重复**。用例包括持久化用户偏好（如「我偏好函数式编程」）、项目级架构决策、常用的别名或系统配置。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/memory.md>
- **忽略文件机制**：`.geminiignore` 有专门的排除模式参考页；部分工具参数可控制是否遵守 `.gitignore`/`.geminiignore`（如 `glob` 的 `respect_git_ignore` 默认 true、`respect_gemini_ignore`；`grep_search` 有 `no_ignore`）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-ignore.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md>
- **系统提示可整体替换**：`cli/system-prompt.md` 专讲"instruction replacement logic"（系统提示覆盖）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/system-prompt.md>

### 5.7 MCP / 扩展

- **MCP**：连接 MCP server 后会自动发现其工具与资源；支持 include/exclude 工具过滤（`excludeTools` 优先于 `includeTools`）；**文档列出了工具参数键表以便写 `argsPattern` 策略规则**，例如 `run_shell_command` 的键是 `command`/`description`/`dir_path`/`is_background`。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/mcp-server.md>
- **MCP 三个方向都有文档**：作为 client 连远端 agent（"Connect to and use remote agents"）、MCP servers 配置、以及把 **Gemini CLI 自身作为 MCP server** 暴露——后者由 `tools/mcp-server.md` 与专门的 "MCP server" 文档页承载，即**双向**。MCP servers 还能暴露预定义 prompts（除 tools/resources 之外）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/mcp-server.md>
- **Extensions**：`extensions/index.md`，"用新工具与能力扩展 Gemini CLI"，含 extension subagents。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/extensions/index.md>
- **Agent Skills**：`cli/skills.md`，通过 `.gemini/skills` 目录加载，由 `activate_skill` 工具激活。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/skills.md>
- **Custom commands**：`cli/custom-commands.md`（个性化快捷方式）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/custom-commands.md>

### 5.8 非交互模式

- **触发条件**：在非 TTY 环境运行，或带 `-p`/`--prompt`。默认 headless 模式返回结构化文本或 JSON。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
- **JSON 输出**：`--output-format json` 返回**单个 JSON 对象**，schema 为 `response`（最终答案）、`stats`（token 用量与 API 延迟指标）、`error`（可选，含错误详情）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
- **Streaming JSON 输出**：JSONL 事件流，事件类型为 `init`（会话元数据：session ID、model）、`message`（用户与助手的消息分片）、`tool_use`（工具调用请求及参数）、`tool_result`（工具输出）、`error`（非致命警告与系统错误）、`result`（最终结果与聚合统计、**按模型的 token 用量明细**）。事件类型划分比多数同类产品更细（把 `tool_use` 与 `tool_result` 与 message 分开）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
- **退出码（规范最具体的一家）**：`0` 成功；`1` 一般错误或 API 失败；**`42` 输入错误（无效 prompt 或参数）**；**`53` 超出轮数限制（turn limit exceeded）**。把"参数错误"与"轮数超限"从通用错误里区分出来，CI 可以据此分支。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
- **CI 用法**：文档指向 `cli/tutorials/automation.md` 作为脚本化示例来源；模型路由文档覆盖"Automatic fallback resilience"（自动回退韧性）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/model-routing.md>
- **其它非交互**：plan mode 为 🔬 标记的实验特性，用于复杂变动的只读安全规划。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/plan-mode.md>

### 5.9 可观测 / Hooks

- **Hook 是"同步"执行的**：事件触发时 Gemini CLI **等待所有命中 hook 完成**才继续（与 Codex 的"并发启动"、Amp 的"异步插件"语义不同）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md>
- **事件清单（覆盖了模型调用层，比多数竞品更深）**：`SessionStart`、`SessionEnd`、`BeforeAgent`（用户提交 prompt 后、规划前）、`AfterAgent`（agent 循环结束时，可强制重试或中止）、`BeforeModel`（发给 LLM 前，可改 prompt、换模型、**mock 响应**）、`AfterModel`（收到 LLM 响应后，可过滤/脱敏、记录）、`BeforeToolSelection`（**在 LLM 选择工具之前过滤可用工具**）、`BeforeTool`、`AfterTool`、`PreCompress`、`Notification`。每个事件都标注了影响（Inject Context / Block Turn / Retry / Halt / Mock / Redact / Filter Tools / Block Tool / Rewrite / Block Result）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md>
- **I/O 契约严格**：hooks 走 stdin/stdout，文档把"必须保持静默"列为"黄金法则"（脚本不能向 stdout 打印任何纯文本）；schema 与退出码在 `hooks/reference.md` 中定义，另有 `hooks/writing-hooks.md` 教程与 `hooks/best-practices.md`。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md>
- **可观测性**：有独立 **Telemetry** 文档页（用量与性能指标细节），以及 `/stats`（含 cached token 节省）与 footer 的上下文占用显示（默认隐藏，可开）。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/telemetry.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md>
- **`get_internal_docs` 工具**：模型可用工具访问 Gemini CLI 自己的文档以准确回答关于自身能力的问题（Kind 为 `Think`）。这是本批产品中唯一把"自文档查询"做成一等工具的。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md>

### 5.10 别人没有 / 做得特别细的点

1. **压缩阈值默认在 50% 且是个可调比例**（`model.compressionThreshold`，示例值 0.2/0.3），并配 `reserved` 式的预算思路；同时把"是否隐藏上下文占用百分比"也做成设置项。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md>
2. **Hook 覆盖到模型调用与工具选择层**：`BeforeModel`（可换模型、可 mock 响应）、`AfterModel`（可脱敏）、`BeforeToolSelection`（**在 LLM 选工具之前过滤工具集**）——多数竞品只有工具前后与回合前后。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md>
3. **五种 OS 级沙箱实现**：Seatbelt / Docker-Podman 容器 / Windows 原生 / gVisor-runsc / LXC-LXD（实验），并配自定义 sandbox flags、UID/GID 处理与沙箱内检视工具。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md>
4. **退出码把输入错误（42）与轮数超限（53）单列**。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md>
5. **JIT 上下文文件 + 影子 git 仓库 checkpoint 并"重新提议原工具调用"**：GEMINI.md 在工具触达某目录时才向上扫描加载；`/restore` 不只是回滚，还会把当时那个工具调用重新摆到你面前让你决定重跑/改/忽略。<https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md> · <https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md>

---

## 6. Cursor CLI

主文档：<https://cursor.com/docs/cli/overview>（`+ .md` 可取 markdown 版）

### 6.1 上下文管理

- **压缩入口是用户命令**：`/summarize`（"Summarize the conversation to reduce context"，`/compress` 为其别名）用于释放上下文窗口空间。`/rewind` 跳回先前消息。<https://cursor.com/docs/cli/reference/slash-commands> · <https://cursor.com/docs/cli/using>
- **自动压缩存在且可观测**：`preCompact` hook 发生在"上下文窗口压缩/摘要发生之前"，输入含 `trigger`（`"auto"` 或 `"manual"`）、`messages_to_compact`（**将要被摘要的消息条数**）、`is_first_compaction`（是否该对话的首次压缩）。该 hook 是**观察型、不能阻止或修改压缩行为**，用途是记录压缩发生时机或通知用户。<https://cursor.com/docs/hooks>
- **压缩阈值配置**：**未见文档**（有 auto 触发，但没有暴露阈值/比例的设置项）。
- **是否保留最近 N 轮**：**未见文档**。
- **Prompt cache**：**未见文档**。
- **学习资料层的说明**：`learn/context` 页明确"每个模型有不同上下文上限，超过后不再接受更多消息，因此许多 AI 工具会给用户接近上限的反馈，或提供压缩与摘要当前对话以保持在限内的手段"——这解释了 `/summarize` 的存在动机，但不构成机制细节。<https://cursor.com/learn/context>

### 6.2 工具集

- **工具标识（从 hook 与输出格式文档可枚举）**：`readToolCall`（入参 `path`）、`writeToolCall`（入参 `path`/`fileText`/`toolCallId`，结果含 `linesCreated`/`fileSize`）、以及"其它工具"走通用 `tool_call.function` 结构（`name` + `arguments`）。权限维度上出现的是 `Shell`、`Read`、`Write`、`WebFetch`、`Mcp` 五类。<https://cursor.com/docs/cli/reference/output-format> · <https://cursor.com/docs/cli/reference/permissions>
- **Read 工具返回的结构化元信息**：`content`、`isEmpty`、`exceededLimit`、`totalLines`、`totalChars`——其中 `exceededLimit` 表明读文件有长度上限并可被截断，但**上限值与截断策略未见文档**。<https://cursor.com/docs/cli/reference/output-format>
- **edit 匹配策略与失败回退**：**未见文档**。
- **bash 输出截断 / 超时 / 后台任务**：**未见文档**（有 `beforeShellExecution`/`afterShellExecution` hook，但没有执行语义的描述）。
- **垂类工具文档**：浏览器（`agent/tools/browser`）、Canvas（`agent/tools/canvas`）、搜索（`agent/tools/search`）、终端（`agent/tools/terminal`）各有独立页面。<https://cursor.com/docs/agent/tools/terminal>

### 6.3 权限与沙箱

- **权限 token 语法（格式规整）**：`Shell(commandBase)`、`Read(pathOrGlob)`、`Write(pathOrGlob)`、`WebFetch(domainOrPattern)`、`Mcp(server:tool)`。配置写在 `~/.cursor/cli-config.json`（全局）或 `<project>/.cursor/cli.json`（项目）。<https://cursor.com/docs/cli/reference/permissions>
- **匹配细节**：`Shell` 的 `commandBase` 是命令行第一个 token，支持 glob，并有 `command:args` 形式做更细控制（如 `Shell(curl:*)`）。Read/Write 支持 `**`、`*`、`?` glob；相对路径限定在当前工作区、绝对路径可指向项目外。WebFetch 支持 `*`、`*.example.com`（匹配子域）与精确域名。Mcp 用 `Mcp(*:search)`、`Mcp(datadog:*)`、`Mcp(*:*)`。**deny 规则优先于 allow 规则。**<https://cursor.com/docs/cli/reference/permissions>
- **OS 级沙箱**：**macOS 用 Seatbelt（经 `sandbox-exec`）**，生成一份 profile 限制文件访问、网络访问与其它进程行为，**覆盖整棵子进程树**；**Linux 用 Landlock + seccomp**（Landlock 管文件系统、seccomp 拦不安全 syscall），要求内核 ≥6.2 且支持 Landlock v3、启用非特权 user namespace；**要求不满足时回退为"执行前询问批准"**。AppArmor 配置仅对远程环境与独立 CLI 需要（桌面版自带 profile）。<https://cursor.com/docs/agent/security/run-modes>
- **`sandbox.json` 与 `permissions.json` 是两件事**：前者管沙箱化命令能触达什么（网络域名、额外的可读/可写路径等）；后者引导 Auto-review 哪些调用自动执行、哪些送审。位置 `~/.cursor/sandbox.json`（全工作区）与 `<workspace>/.cursor/sandbox.json`（单仓库，优先级更高），两者合并、**团队管理员策略与 Cursor 硬编码安全规则再叠在上面且不可被本地文件削弱**。<https://cursor.com/docs/reference/sandbox> · <https://cursor.com/docs/agent/security/run-modes>
- **默认沙箱行为**：工作区文件可读写；受保护路径如 `.git/config`、`.git/hooks`、`.vscode`、`.cursorignore` 及 Cursor 自身敏感配置受保护；网络默认阻断，再按网络模式与 `sandbox.json` 放开；`/tmp` 与平台临时目录可写（`disableTmpWrite` 可关）。**有些命令需要完整系统访问会绕过沙箱，Cursor 会提示该命令在沙箱外运行并请求批准。**<https://cursor.com/docs/agent/security/run-modes>
- **网络策略细节参数**：`networkPolicy.default`（`"allow"`|`"deny"`，默认 `deny`）、`allow`、`deny`（**deny 永远胜过 allow**）。模式支持精确域名、通配域名、**CIDR**。默认阻断私网/RFC1918 地址（`10.x`/`172.16.x`/`192.168.x`/`127.x`）与云元数据端点 `169.254.169.254` 以防 SSRF，IPv6 私网地址（`::1`、`fe80::/10`、`fc00::/7`）同样默认阻断；**URL 路径被忽略，只匹配域名/IP**。还有 `enableSharedBuildCache` 把 npm/cargo/pip 等构建缓存重定向到共享 tmpdir，让沙箱内外共享缓存。<https://cursor.com/docs/reference/sandbox>
- **策略合并顺序与规则**：`per-user < per-repo < team-admin < hardcoded`，硬编码最高。路径列表取并集；网络 allow 取并集**除非存在 team-admin allowlist（则替换并集）**；deny 永远取并集；`networkPolicy.default` 中 `"deny"` 胜出；限制性布尔（`disableTmpWrite`）`true` 胜出。<https://cursor.com/docs/reference/sandbox>
- **硬编码保护路径清单（含"哪些 .cursor 子目录可写"）**：始终写保护的有 `.cursor/*.json`、`.cursor/**/*.json`、`.cursor/.workspace-trusted`、`.claude/*.json`、`.claude/**/*.json`、`.vscode/**`、`.code-workspace`、`.git/hooks/**`、`.git/config`、`.git/info/attributes`、`.cursorignore`；而 `.cursor` 下的 `rules/`、`commands/`、`worktrees/`、`skills/`、`agents/` **是可写的**。SSL 证书路径与 `~/.ssh` 始终可读。<https://cursor.com/docs/reference/sandbox>
- **沙箱注入的环境变量**：`CURSOR_SANDBOX`、`CURSOR_ORIG_UID`、`CURSOR_ORIG_GID` 等。<https://cursor.com/docs/reference/sandbox>
- **Auto-review 的诚实免责**：文档有独立小节声明 **Auto-review 不是安全边界**，并给出 classifier 的要求与配置。<https://cursor.com/docs/agent/security/run-modes>

### 6.4 会话

- **恢复 / fork / rewind**：slash 命令有 `/resume`（打开最近聊天并恢复）、`/fork`（**把当前聊天 fork 到新会话**）、`/rewind`（跳回先前消息）。<https://cursor.com/docs/cli/reference/slash-commands>
- **`session_id` 贯穿输出**：所有 stream 事件都带 `session_id`，且"在一次 agent 执行中保持一致"；`system/init` 事件给出 `apiKeySource`、`cwd`、`session_id`、`model`、`permissionMode`，并可继续用 `--resume` 类能力（CLI 参数文档中有会话续跑相关 flag）。<https://cursor.com/docs/cli/reference/output-format>
- **存储格式**：**未见文档**。
- **压缩后能否恢复**：**未见文档**。
- **跨端延续**：还有 cloud agent（`/in-cloud` 起云端子代理、`/autopilot` 给 PR 挂自动修复）与 ACP 模式（编辑器集成协议）。<https://cursor.com/docs/subagents> · <https://cursor.com/docs/cli/acp>

### 6.5 子代理 / 并行

- **内置三个，且给出了设计动机**：**Explore**（搜索分析代码库；理由是"代码库探索产生大量中间输出会撑爆主上下文"，用更快的模型跑大量并行搜索）、**Bash**（跑一串 shell 命令；理由同上，输出冗长）、**Browser**（通过 MCP 工具控制浏览器；理由是浏览器交互产生大量噪声 DOM 快照与截图，子代理把它们过滤成相关结果）。文档明确说这三个是"基于对触达上下文上限的 agent 对话的分析"设计的——这种把设计依据写出来的做法少见。<https://cursor.com/docs/subagents>
- **隔离**：每个子代理有独立上下文窗口；**从干净上下文开始**，不访问先前对话历史，父 agent 必须把相关信息写进 prompt；返回一条最终消息给父 agent。<https://cursor.com/docs/subagents>
- **前台 / 后台**：Foreground（阻塞至完成、立即返回结果，适合顺序任务）、Background（立即返回、独立工作，适合长任务或并行工作流）。<https://cursor.com/docs/subagents>
- **自定义子代理**：Markdown 文件，有文档化的文件位置、文件格式、配置字段与模型配置章节。<https://cursor.com/docs/subagents>
- **并行与隔离工作副本**：文档有 "Parallel execution" 与 "**Isolated project copies**" 两节。<https://cursor.com/docs/subagents>
- **能否嵌套**：**未见文档**。
- **恢复子代理**：有 "Resuming subagents" 一节。<https://cursor.com/docs/subagents>

### 6.6 记忆与规则文件

- **四类规则**：Project Rules（`.cursor/rules`，版本控制、限定代码库范围）、User Rules（全局，供 Agent/Chat 使用）、Team Rules（团队面板管理，Team/Enterprise 计划）、以及 **AGENTS.md**（文档描述为"`.cursor/rules` 的简单替代"）。<https://cursor.com/docs/rules>
- **`.mdc` 与 `.md` 的硬性区分**：项目规则必须是 `.mdc` 文件；`.cursor/rules` 下的普通 `.md` **会被规则系统忽略**，因为它没有 frontmatter 来声明 `description`、`globs`、`alwaysApply`。想要纯 markdown 就用 AGENTS.md。这是文档中少见地把"为什么忽略"讲清楚的地方。<https://cursor.com/docs/rules>
- **作用方式**：可路径限定、可手动调用、或按相关性纳入；规则内容在**模型上下文的最前面**注入。<https://cursor.com/docs/rules>
- **忽略文件**：`.cursorignore` 参考页；沙箱章节说明 `.cursorignore` 可以把文件对 agent 隐藏，且 `.cursorignore` 本身受写保护。<https://cursor.com/docs/reference/ignore-file> · <https://cursor.com/docs/agent/security/run-modes>
- **显式记忆工具**：**未见文档**（无 auto memory 式的自动记忆写入机制描述）。

### 6.7 MCP / 扩展

- **MCP**：`docs/mcp` 与 `docs/cli/mcp` 各有页面；`Mcp(server:tool)` 是权限维度；`mcp/install-links` 提供安装链接。<https://cursor.com/docs/mcp> · <https://cursor.com/docs/cli/mcp>
- **Skills 与 Plugins**：`docs/skills`、`docs/reference/plugins`；沙箱把 `.cursor/skills/`、`.cursor/agents/`、`.cursor/rules/`、`.cursor/commands/` 列为可写目录，说明这些都是 agent 可自行扩展的面。<https://cursor.com/docs/skills> · <https://cursor.com/docs/reference/plugins> · <https://cursor.com/docs/reference/sandbox>
- **第三方 hook 兼容**：`reference/third-party-hooks` 给出**事件名映射表**（例如把第三方的 `PreCompact` 映射为 Cursor 的 `preCompact`，并标注是否支持）。这是本批产品中唯一专门做"别人家 hook 事件名适配"的文档。<https://cursor.com/docs/reference/third-party-hooks>
- **是否双向**：**未见文档**（未找到把 Cursor 自身作为 MCP server 暴露的说明；它有 ACP 与 SDK 作为被驱动通道）。<https://cursor.com/docs/cli/acp>

### 6.8 非交互模式

- **入口**：`-p`/`--print`，或**非 TTY stdout / 管道 stdin 时自动推断为 print 模式**。文件修改需叠加 `--force`（或 `--yolo`）；不加 `--force` 时只提议不落地。<https://cursor.com/docs/cli/headless> · <https://cursor.com/docs/cli/reference/output-format>
- **输出格式**：`text`（默认，只输出最后一条助手消息，无工具摘要与中间进度）、`json`（**成功后输出单个 JSON 对象**；失败时进程以非零码退出并把错误写 stderr、**不输出任何格式良好的 JSON**）、`stream-json`（NDJSON，每次助手消息一行），`--stream-partial-output` 提供字符级实时增量。<https://cursor.com/docs/cli/reference/output-format>
- **json 结果字段**：`type`、`subtype`、`is_error`、`duration_ms`、`duration_api_ms`、`result`、`session_id`、可选 `request_id`。<https://cursor.com/docs/cli/reference/output-format>
- **stream-json 的三类 assistant 事件去重规则（很细）**：用 `--stream-partial-output` 时会发三种 assistant 事件，只有"有 `timestamp_ms` 且没有 `model_call_id`"的那种含新文本（应追加），"有 `timestamp_ms` 且有 `model_call_id`"的是工具调用前的缓冲 flush（重复，跳过），"两者都没有"的是回合结束时的最终 flush（重复，跳过）。文档直接给出判断表与"若不需实时流就跳过全部 assistant 事件、只读 result"的建议。<https://cursor.com/docs/cli/reference/output-format>
- **退出码**：文档给出"成功时进程退出码为 0，失败时以非零码退出并写 stderr"的通用说明，示例脚本用 `$? -eq 0` 判断；**具体退出码取值表未见文档**。<https://cursor.com/docs/cli/headless> · <https://cursor.com/docs/cli/reference/output-format>
- **CI 用法**：`CURSOR_API_KEY` 环境变量；GitHub Actions 有专门文档页；headless 文档给出批量处理与实时进度跟踪的完整脚本示例。<https://cursor.com/docs/cli/headless> · <https://cursor.com/docs/cli/github-actions>
- **thinking 事件被抑制**：print 模式下 `thinking` 事件不会出现在任何输出格式中。<https://cursor.com/docs/cli/reference/output-format>

### 6.9 可观测 / Hooks

- **事件清单（覆盖面宽，且区分 cloud 可用性）**：`beforeShellExecution`、`afterShellExecution`、`beforeReadFile`、`afterFileEdit`、`preToolUse`、`postToolUse`、`postToolUseFailure`、`subagentStart`、`subagentStop`、`beforeSubmitPrompt`、`afterAgentResponse`、`afterAgentThought`、`stop`、`preCompact`、`beforeMCPExecution`、`afterMCPExecution`、`beforeTabFileRead`、`afterTabFileEdit`、`sessionStart`、`sessionEnd`、`workspaceOpen`。文档用一张表逐个标注 cloud agent 是否支持。<https://cursor.com/docs/hooks>
- **明确列出 cloud 中"不支持及原因"**：`sessionStart` 因云 agent 可能以只读环境启动、hook 尚未加载而会是"太晚"（在首次写入之后而非真正会话开始）故推迟；`sessionEnd` 因云 agent 没有编辑器生命周期的会话边界而推迟；`beforeMCPExecution`/`afterMCPExecution` 因时序不清而推迟；`beforeTabFileRead`/`afterTabFileEdit` 因 Tab 补全是 IDE 特性。这种"说明为什么不做"的写法很少见。<https://cursor.com/docs/hooks>
- **两类 hook**：Command-Based Hooks（脚本）与 **Prompt-Based Hooks**（用 prompt 做判断）。<https://cursor.com/docs/hooks>
- **作用域区分**：Agent hooks 作用于 Cmd+K 与 Agent Chat 操作；Tab hooks（`beforeTabFileRead`/`afterTabFileEdit`）专作用于内联 Tab 补全；app 生命周期 hook `workspaceOpen` 在工作区打开及文件夹变化时触发，**与 agent 会话无关**。<https://cursor.com/docs/hooks>
- **配置来源与执行限制**：有 "Configuration sources" 与 "Execution type limits" 两节；配置在 `~/.cursor/`（用户）与 `.cursor/`（项目）。<https://cursor.com/docs/hooks>
- **子代理 hook 的输入字段很完整**：含 `subagent_id`（该子代理实例的唯一标识）、`subagent_type`（`generalPurpose`、`explore`、`shell` 等）、`subagent_model`（子代理将使用的模型）。把"子代理将用哪个模型"暴露给 hook，便于做成本/策略拦截。<https://cursor.com/docs/hooks>
- **合作方集成清单**：文档列出 MCP governance 与 visibility、代码安全、依赖安全、agent 安全与可靠性、secrets 管理五类合作方集成——即用 hook 生态做安全网关的产品化路线。<https://cursor.com/docs/hooks>
- **调试**：`agent/debug-mode` 有独立文档页。<https://cursor.com/docs/agent/debug-mode>

### 6.10 别人没有 / 做得特别细的点

1. **`sandbox.json` 的多源合并规则写得像一份规格**：优先级链 per-user < per-repo < team-admin < hardcoded，并逐项规定路径取并集、网络 allow 在有 team-admin allowlist 时被替换、deny 永远并集、`deny` 胜 `allow`、限制性布尔 `true` 胜；外加默认阻断 RFC1918 与 `169.254.169.254` 防 SSRF、"URL 路径被忽略只匹配域名/IP"。<https://cursor.com/docs/reference/sandbox>
2. **硬编码保护路径清单列出"哪些配置目录反而可写"**：`.cursor/rules`、`commands`、`worktrees`、`skills`、`agents` 可写，而 `.cursor/*.json`、`.claude/*.json`、`.git/config`、`.cursorignore` 一律写保护——即防的是"改策略"而不是"加能力"。<https://cursor.com/docs/reference/sandbox>
3. **`preCompact` hook 暴露 `messages_to_compact` 与 `is_first_compaction`**，并诚实声明该 hook 是观察型、不能阻止压缩。<https://cursor.com/docs/hooks>
4. **第三方 hook 事件名映射表 + cloud 不支持项的逐条原因说明**。<https://cursor.com/docs/reference/third-party-hooks>
5. **stream-json 三类 assistant 事件的去重判据表**，含"哪一类是重复、该跳过"的明确指引。<https://cursor.com/docs/cli/reference/output-format>

---

## 7. Cline

主文档：<https://docs.cline.bot/>

### 7.1 上下文管理

- **Auto Compact（自动摘要）**：接近模型上下文窗口上限时自动摘要以腾出空间并继续。机制为四步：① 生成覆盖全部已发生内容的综合摘要；② **保留所有技术细节、代码改动与决策**；③ 用摘要替换对话历史；④ 从原处继续。会以一次"摘要工具调用"的形式出现，并按普通 API 调用计费。文档给出替代方案的对比：**此前 Cline 在触达上限时是截断较旧消息（会丢上下文）**，现在是摘要。<https://docs.cline.bot/features/auto-compact>
- **触发阈值可配性**：**未见文档**（只描述"monitors token usage"与"getting close to the limit"）。
- **降级行为（重要边界）**：文档明确"**对于其它模型，即使启用了 Auto Compact，Cline 也会回退到基于规则的标准上下文截断**"——即摘要能力并非对所有模型生效。<https://docs.cline.bot/features/auto-compact>
- **缓存经济学**：摘要"利用对话已有的 prompt cache，成本与其它工具调用相当"，因为多数输入 token 已缓存，主要支付摘要生成的输出 token。<https://docs.cline.bot/features/auto-compact>
- **压缩后可回滚**：可用 checkpoints 恢复到摘要发生之前的状态——"你永远不会真正丢失上下文，因为总能回滚"。另外**编辑摘要工具调用之前的那条消息也有类似效果**（把对话恢复到那一点）。<https://docs.cline.bot/features/auto-compact>
- **是否保留最近 N 轮**：**未见文档**。
- **手动辅助手段**：`/newtask` 与 `/smol` 被推荐用于"在不丢进度的情况下管理上下文窗口"。<https://docs.cline.bot/best-practices/memory-bank> · <https://docs.cline.bot/core-workflows/using-commands>
- **任务级上下文窗口有专门文档**：`core-workflows/task-management#context-window`。<https://docs.cline.bot/core-workflows/task-management>

### 7.2 工具集

- **工具名可从子代理白名单与别处还原**：`read_file`、`list_files`、`search_files`、`use_subagents`；主 agent 另有 `read_file`、编辑类工具、命令执行、浏览器、MCP、skills；子代理还可用 `skills`。编辑与命令工具的具体名称与语义**未见文档**。<https://docs.cline.bot/features/subagents> · <https://docs.cline.bot/customization/skills>
- **edit 匹配策略与失败回退**：**未见文档**。
- **bash 的输出截断 / 超时 / 后台任务**：**未见文档**。间接相关的是 CLI 的 `-t, --timeout <seconds>`（会话级超时，默认 `0` 表示不超时）与"自动批准的命令运行 30 秒后发 OS 通知"这一 UI 行为。<https://docs.cline.bot/cli/cli-reference> · <https://docs.cline.bot/features/auto-approve>
- **命令安全判定不是固定 allowlist**：Cline **不用固定 allowlist**，而是由**模型为每条命令打 `requires_approval` 标记**（基于命令与参数）。文档给出的示例（明确标注"是示例不是保证"）：常被视为安全的有 `npm run build`、`npm test`、`git status`、`ls -la`、`cat package.json`；常需批准的有 `npm install <pkg>`、`rm -rf <path>`、`mv <a> <b>`、`sed -i ...`。<https://docs.cline.bot/features/auto-approve>
- **@ 提及与拖拽作为一等上下文入口**：`@/path/to/file` 看整个文件内容，`@/path/to/folder/`（带尾斜杠）看目录结构与全部文件内容；多根工作区前缀 `@workspace-name:/path`；支持拖拽（VS Code 里拖拽要按 Shift），支持文本文件以及工作区外的图片、PDF、CSV、Excel。<https://docs.cline.bot/core-workflows/working-with-files>
- **CLI 额外参数面**：`--thinking <level>`（`none|low|medium|high|xhigh`，默认 `medium`）、`--retries <count>`（**最大连续错误/重试次数，达到后停止**）、`-s/--system`（覆盖默认系统提示）、`-P/--provider`、`--acp`（Agent Client Protocol）、`-z/--zen`（后台 hub 会话）、`--auto-approve <boolean>`（默认 `true`；ACP 模式下默认 `false`）。<https://docs.cline.bot/cli/cli-reference>

### 7.3 权限与沙箱

- **Auto Approve 是逐工具调用评估的开关矩阵**：八个设置项——Read project files、Read all files、Edit project files、Edit all files、Execute safe commands、Execute all commands、Use the browser、Use MCP servers，外加 Enable notifications。<https://docs.cline.bot/features/auto-approve>
- **两个关键的"基础开关"约束**：① "Read all files" 与 "Edit all files" **只扩展基础开关**——基础开关关着时，"all files" 不生效；② "Execute all commands" 同理扩展 "Execute safe commands"。<https://docs.cline.bot/features/auto-approve>
- **推荐的默认配置**：开 Read project files，编辑/命令/浏览器/MCP 先保持关闭直到有具体理由。<https://docs.cline.bot/features/auto-approve>
- **命令级策略（CLI）**：`CLINE_COMMAND_PERMISSIONS` 环境变量传 JSON 策略，字段为 `allow`（glob 数组，**一旦设置则只有匹配的命令被允许**）、`deny`（glob 数组，**deny 始终优先**）、`allowRedirects`（是否允许 `>`、`>>`、`<`，**默认 `false`**）。这是本批产品中唯一把"重定向默认禁止"写成显式默认值的命令策略。示例：`'{"allow": ["npm *", "git *"], "deny": ["rm -rf *", "sudo *"]}'`。<https://docs.cline.bot/cli/cli-reference>
- **沙箱**：CLI 环境变量表中有 `CLINE_SANDBOX`（启用沙箱模式）与 `CLINE_SANDBOX_DATA_DIR`（沙箱会话存储目录），但文档**只列出这两个变量名，未见沙箱实现、隔离原语或策略语法的进一步说明**。<https://docs.cline.bot/cli/cli-reference> · <https://docs.cline.bot/getting-started/config>
- **企业侧控制**：有 YOLO mode 控制、MCP server 控制等基础设施配置页（`enterprise-solutions/configuration/infrastructure-configuration/control-other-cline-features/yolo-mode` 与 `.../mcp-server-controls`）。<https://docs.cline.bot/enterprise-solutions/configuration/infrastructure-configuration/control-other-cline-features/yolo-mode>
- **Plan/Act 双模式（与权限正交）**：Plan mode 可读代码、跑搜索、讨论策略，**不能修改文件或执行命令**；Act mode 才落地。切换时**对话历史完整保留**，不需重复交代。<https://docs.cline.bot/core-workflows/plan-and-act>

### 7.4 会话

- **存储 / 恢复**：CLI 有 `--id <session-id>` 恢复既有会话，`history|h` 命令列出会话历史或管理已保存会话，`--data-dir` 用隔离的本地状态目录（默认 `~/.cline`），`--config` 指定配置目录（默认 `~/.cline/data/settings`）。<https://docs.cline.bot/cli/cli-reference>
- **Checkpoints（默认开启）**：Cline 维护一个**与项目真实 git 历史分离的影子 git 仓库**；每次工具使用（文件编辑、命令等）后把当前文件状态提交到影子仓库，**主 git 仓库不受影响**。四个明确保证：git 历史保持干净且由你掌控；**checkpoint 捕获一切，包括未被 git 跟踪的文件**；可恢复到任务中任意一点而不影响你已做的提交；**checkpoint 跨编辑器会话持久**。每次 checkpoint 捕获那一刻的完整文件状态，连续编辑三个文件就有三个可独立恢复的 checkpoint。可用 "Enable Checkpoints" 开关关闭；文档提示**超大仓库中 checkpoint 可能占用可观存储并拖慢 Cline**，因为每次工具使用都要提交快照。<https://docs.cline.bot/core-workflows/checkpoints>
- **fork / 分支**：**未见文档**。
- **存储格式**：影子 git 仓库 + 会话状态（格式未见文档）。<https://docs.cline.bot/core-workflows/checkpoints>
- **压缩后能否恢复**：可以——Auto Compact 文档明确可用 checkpoints 恢复到摘要之前的状态。<https://docs.cline.bot/features/auto-compact>

### 7.5 子代理 / 并行

- **形态：并行只读研究代理**。Cline 调用 `use_subagents` 工具时同时启动多个独立 agent；每个拿到自己的 prompt、**独立的上下文窗口与 token 预算**，可读文件、搜索代码、列目录、跑只读命令、使用 skills。<https://docs.cline.bot/features/subagents>
- **能力边界写得很明确**：子代理**不能**编辑文件、不能用浏览器、**不能访问 MCP servers**、**不能生成嵌套子代理**。返回的是一份聚焦于"主 agent 接下来该读哪些文件路径"的结果。<https://docs.cline.bot/features/subagents>
- **技能白名单表**：`read_file`（读文件内容）、`list_files`（列目录）、`search_files`（跨文件正则搜索），另有 skills。<https://docs.cline.bot/features/subagents>
- **触发方式**：默认启用，**Cline 自行判断并行研究是否值得这份开销**，你无需 opt-in 或在 prompt 里点名；也可在 prompt 里显式要求。可在 Settings → Features → Agent 里关掉 `use_subagents` 工具，该设置**跨所有编辑器（VS Code、JetBrains、CLI）生效**。也可只跑一个子代理（任务小到并行发现属于多余开销时）。<https://docs.cline.bot/features/subagents>
- **与 Auto Approve 的耦合**：子代理遵循 **Read project files** 这项自动批准权限——开着就自动批准子代理启动；关着则 Cline 会先向你展示它打算发出的 prompt 并请求批准。<https://docs.cline.bot/features/subagents>
- **成本可见性**：子代理成本（token 与 API 花费）**按子代理分别统计**并计入任务总成本；运行中可在 chat UI 看到每个子代理的统计（工具调用数、token、成本）。<https://docs.cline.bot/features/subagents>
- **Agent Teams（CLI）**：`cli/agent-teams.md` 为独立页面。<https://docs.cline.bot/cli/agent-teams>

### 7.6 记忆与规则文件

- **Cline Rules**：`customization/cline-rules.md`，示例中规则文件放 `.clinerules/` 目录（如 `.clinerules/memory-bank.md`）。<https://docs.cline.bot/customization/cline-rules>
- **Memory Bank 是官方背书的"方法论"而非内置功能**：它是一套**结构化 markdown 文件约定**，通过自定义指令 + 规则文件启用的"文档方法论"，把 Cline 从无状态助手变成持久开发伙伴。文件层次：`projectbrief.md`（基础文档：核心需求与目标）→ `productContext.md`（项目为何存在、解决什么问题、UX 目标）/ `systemPatterns.md`（架构、设计模式、组件关系）/ `techContext.md`（技术栈、环境搭建、约束、依赖）→ `activeContext.md`（当前焦点、近期改动、下一步，**更新最频繁**）/ `progress.md`（什么能用、还剩什么、已知问题）。<https://docs.cline.bot/best-practices/memory-bank>
- **对上下文管理的定位**：Memory Bank 的作用是"当你需要腾出空间时保留重要知识"；文档建议**让 Auto Compact 处理日常上下文管理，把手工的 "update memory bank" 留给重要检查点**。<https://docs.cline.bot/best-practices/memory-bank>
- **忽略文件**：`.clineignore` 有专门文档页（与 `.gitignore` 类似的作用面）。<https://docs.cline.bot/customization/clineignore>
- **显式记忆工具**：**未见文档**（Memory Bank 是文件约定 + 规则驱动，不是内建记忆存储）。
- **Skills**：`customization/skills.md`；文档提到脚本可直接执行、**只有脚本的输出进入上下文窗口**（这是 skills 与把大段说明塞进上下文的关键区别）。<https://docs.cline.bot/customization/skills>

### 7.7 MCP / 扩展

- **MCP**：`mcp/mcp-overview` 为总览页；CLI 有 `cline mcp` 子命令；Auto Approve 里 "Use MCP servers" 是一等开关项。企业侧有 `mcp-server-controls`（管理员控制 MCP server 可用性）。<https://docs.cline.bot/mcp/mcp-overview>
- **Plugins（承载 hooks）**：`customization/plugins.md` 与 SDK 侧 `sdk/plugins`；hooks 文档页**只有一句话**，把细节指向 SDK Plugins 页。<https://docs.cline.bot/customization/hooks> · <https://docs.cline.bot/sdk/plugins>
- **是否双向**：**未见文档**。
- **其它扩展面**：Skills、Connectors（消息平台，如通过 `cline connect [adapter]` 连接）、Scheduling（定时任务）、Kanban（看板 app）。<https://docs.cline.bot/cli/connectors> · <https://docs.cline.bot/cli/scheduling>

### 7.8 非交互模式

- **入口**：`cline "prompt"` 单次执行，或 `cline`（交互），或 `echo "prompt" | cline`（管道）。`-i/--tui` 开终端 UI，`--acp` 走 Agent Client Protocol。默认进入 **act 模式且启用自动批准**。<https://docs.cline.bot/cli/cli-reference>
- **JSON 输出**：`--json` 把消息以 JSON 输出（替换样式化文本）；格式是**逐行一个 JSON 对象**，字段为 `type`（`"ask"` 或 `"say"`，消息类别）、`text`、`ts`（毫秒时间戳）、`say`/`ask`（子类型）、`reasoning`（模型推理，若有）、`partial`（流式中为 `true`）。<https://docs.cline.bot/cli/cli-reference>
- **退出码**：**未见文档**。
- **其它自动化入口**：`cline schedule`（定时任务）、`cline hub`（本地 hub 守护进程，`CLINE_HUB_ADDRESS` 默认 `127.0.0.1:25463`）、`-z/--zen`（后台 hub 会话）；`CLINE_SESSION_BACKEND_MODE` 强制后端模式（`local`/`hub`/`remote`/`auto`）。SDK 侧有 `sdk/architecture/hub-spoke`、`sdk/guides/scheduled-agents`、`sdk/guides/going-to-production` 等生产化文档。<https://docs.cline.bot/cli/cli-reference> · <https://docs.cline.bot/sdk/guides/going-to-production>

### 7.9 可观测 / Hooks

- **Hook 阶段（15 个，粒度在"迭代/回合"层面）**：`input`、`runtime_event`、`session_start`、`run_start`、`iteration_start`、`turn_start`、`before_agent_start`、`tool_call_before`、`tool_call_after`、`turn_end`、`stop_error`、`iteration_end`、`run_end`、`session_shutdown`、`error`。常见用途：`before_agent_start` 注入上下文或改 prompt/消息；`run_start` 做日志、计时、限流；`tool_call_before` 审计或阻止工具调用；`tool_call_after` 记录结果或触发副作用；`run_end` 做指标、通知、清理；`error` 报错。<https://docs.cline.bot/sdk/plugins>
- **Hook 策略是可配的执行语义（本批产品中独一份）**：`mode`（`"blocking"` 或 `"async"`）、`timeoutMs`（hook 超时）、`retries`（重试次数）、`retryDelayMs`（重试间隔）、`failureMode`（`"fail_open"` 或 `"fail_closed"`）、`maxConcurrency`（并发执行上限）、`queueLimit`（队列长度，超出即丢弃）。文档给出使用建议：**对执行策略的 hook 用 `fail_closed`**（绕过 hook 不安全时）。<https://docs.cline.bot/sdk/plugins>
- **Hook 目录可注入**：CLI 的 `--hooks-dir <path>`（默认 `~/.cline/hooks`），环境变量 `CLINE_HOOKS_DIR`。<https://docs.cline.bot/cli/cli-reference>
- **事件流 SDK**：`sdk/events` 文档页。<https://docs.cline.bot/sdk/events>
- **企业级可观测**：OpenTelemetry（`monitoring/opentelemetry`、`opentelemetry-events`、`opentelemetry_override`）、telemetry、**prompt storage**（存储 prompt 供合规审查）各有独立页面。<https://docs.cline.bot/enterprise-solutions/monitoring/opentelemetry> · <https://docs.cline.bot/enterprise-solutions/monitoring/prompt-storage>
- **诊断**：`cline doctor`（诊断并修复配置问题）、`cline dev`（开发者工具与实用程序）、`cline version`。<https://docs.cline.bot/cli/cli-reference>

### 7.10 别人没有 / 做得特别细的点

1. **Hook 执行策略可配（`failureMode`/`retries`/`timeoutMs`/`maxConcurrency`/`queueLimit`）**，并明确建议策略强制类 hook 用 `fail_closed`——把"hook 本身挂了怎么办"当成一等设计问题。<https://docs.cline.bot/sdk/plugins>
2. **命令安全性由模型逐条打标（`requires_approval`）而非固定 allowlist**，并诚实标注示例"是示例不是保证"；同时提供 `CLINE_COMMAND_PERMISSIONS` 的静态 JSON 策略作为确定性兜底。<https://docs.cline.bot/features/auto-approve> · <https://docs.cline.bot/cli/cli-reference>
3. **Auto Approve 的"基础开关"语义**："all files"/"all commands" 明确是**扩展**而非独立开关——避免了"我开了 Edit all files 为什么没生效"这类歧义。<https://docs.cline.bot/features/auto-approve>
4. **Auto Compact 明确写出降级路径**：非适配模型回退到"基于规则的截断"，并说明此前正是截断导致丢上下文——把能力边界与历史包袱都写清楚。<https://docs.cline.bot/features/auto-compact>
5. **checkpoint 捕获未被 git 跟踪的文件、且跨编辑器会话持久**，并主动提示超大仓库下的存储与性能代价。<https://docs.cline.bot/core-workflows/checkpoints>

---

## 8. Aider

主文档：<https://aider.chat/docs/>

### 8.1 上下文管理

- **不做自动压缩，只报告错误（明确的立场）**：文档原文——"**Aider never enforces token limits, it only reports token limit errors from the API provider.** The token counts that aider reports are estimates."（Aider 从不主动施加 token 限制，只报告来自 API 提供方的超限错误；它报告的 token 数是估算值。）这是本批产品中唯一明确拒绝做自动上下文管理的。<https://aider.chat/docs/troubleshooting/token-limits.html>
- **超限时的处置交给用户**：错误信息会列出输入/输出/总 token 与各自上限，并给出建议动作；四种手工手段——`/tokens` 看用量、`/drop` 移除不需要的文件、`/clear` 清空对话历史、把代码拆成更小的源文件。文档建议"最好只加入完成请求所必需的文件"。<https://aider.chat/docs/troubleshooting/token-limits.html>
- **输出 token 超限的独立诊断**：区分"输入撑爆上下文窗口"与"输出达到模型输出上限"两类问题，并给出各自的建议（如输出超限时换更强的能返回 diff 的模型）。<https://aider.chat/docs/troubleshooting/token-limits.html>
- **Repo Map 作为上下文压缩的核心手段**：aider 把**整个 git 仓库的简洁地图**（含最重要的类与函数及其类型与调用签名）随每次变更请求一起发给 LLM。地图包含仓库文件列表、每个文件中定义的关键符号、以及每个定义的关键代码行，用于让模型理解被编辑代码与仓库其余部分的关系、并写出尊重既有抽象的代码。<https://aider.chat/docs/repomap.html>
- **是否保留最近 N 轮 / 压缩阈值**：**未见文档**（由"不强制限制"的立场决定，不存在阈值配置）。
- **Prompt caching**：需显式开启 `--cache-prompts`（或写进配置文件）。Anthropic 为 Sonnet/Haiku、DeepSeek 为 Chat 提供缓存。aider **通过排列聊天历史来尽量缓存**这四类内容：系统提示、用 `--read`/`/read-only` 加入的只读文件、**repo map**、以及加入聊天的可编辑文件。已知限制：**由于提供方 API 的限制，流式响应下拿不到缓存统计与成本**，要看统计得关流式（`--no-stream`）。<https://aider.chat/docs/usage/caching.html>
- **保活机制（少见）**：aider 可以 ping 提供方以保持 prompt cache 不过期。默认 Anthropic 缓存保留 5 分钟；`--cache-keepalive-pings N` 让 aider 每 5 分钟 ping 一次，在每条消息后持续最多 N 次、跨越 N*5 分钟。<https://aider.chat/docs/usage/caching.html>
- **启动时的自述状态**：缓存启用后会打印形如 `Main model: claude-3-5-sonnet-20240620 with diff edit format, prompt cache, infinite output` 的一行——把"当前模型 + 编辑格式 + 缓存 + infinite output"集中暴露。<https://aider.chat/docs/usage/caching.html>

### 8.2 工具集

- **编辑格式是一等抽象（本批产品中最完整的编辑策略体系）**：aider 用"edit format"描述模型如何编辑源文件，并**为常见模型预配置最优格式**，可用 `--edit-format` 强制指定。文档列出五种：<https://aider.chat/docs/more/edit-formats.html>
  - **`whole`**：最简单——模型返回需要修改的每个源文件的**完整更新副本**。缺点是慢且贵，因为即使只改几行也要返回整个文件。文件路径写在围栏代码块之前。
  - **`diff`**：要求模型以一系列 search/replace 块给出编辑，使用类似 git merge 冲突标记的语法（`<<<<<<< SEARCH` / `=======` / `>>>>>>> REPLACE`），文件路径在围栏之前。**高效，因为模型只需返回有改动的部分。**
  - **`diff-fenced`**：基于 `diff`，但把文件路径放在围栏**内部**；主要用于 Gemini 系模型，因为"它们常常无法遵守 `diff` 格式里指定的围栏方式"。
  - **`udiff`**：基于广泛使用的 unified diff 但做了修改与简化；主要用于 GPT-4 Turbo 系，因为它减少了这些模型的"偷懒写码"倾向——用其它格式时 GPT-4 Turbo 倾向于省略大段代码并替换为 `# … original code here …` 之类的注释。
  - **另一格式与 `--edit-format` 的可选值清单**见同页后续。<https://aider.chat/docs/more/edit-formats.html>
  - 相关：`unified-diffs` 有独立文档页；编辑失败有专门排障页 `troubleshooting/edit-errors.html`。<https://aider.chat/docs/unified-diffs.html> · <https://aider.chat/docs/troubleshooting/edit-errors.html>
- **Bash 工具**：**未见文档**（aider 的核心是编辑流程与 git 集成；没有对 shell 工具的输出截断/超时/后台任务的描述）。有 `/run` 类命令与 `--lint`/`--test` 自动执行（见 8.9）。
- **仓库地图的技术来源**：`repomap` 页说明其构建方式（符号抽取 + 依赖图排序），并有介绍性文章 <https://aider.chat/2023/10/22/repomap.html>；此外 aider 使用 tree-sitter 做语言解析（`ctags` 相关文档页）。<https://aider.chat/docs/repomap.html> · <https://aider.chat/docs/ctags.html>

### 8.3 权限与沙箱

- **核心立场：默认自动写文件，靠 git 兜底**。默认 `--auto-commits` 开启（自动提交 GPT 的改动）、`--dirty-commits` 开启（工作区脏时也提交）；`--yes` 对一切确认回答 yes；`--dry-run` 只演练不改文件；`--commit` 提交所有待处理改动并退出。**没有权限档位、没有审批提示、没有规则语法、没有 OS 级沙箱**——抓取的全部 aider 文档中未出现 seatbelt / bubblewrap / container / sandbox 相关说明。<https://aider.chat/docs/scripting.html>
- **安全模型是 git 而非沙箱**：`docs/git.html` 描述 aider 如何与 git 协作（自动提交使每次改动可回退、可用 `git diff` 审查、`/undo` 撤回）。<https://aider.chat/docs/git.html>
- **间接的风险控制**：`--read-only` / `/read-only` 把文件标记为只读（不参与编辑，且能被 prompt cache 缓存）；`--no-auto-commits` 关闭自动提交。<https://aider.chat/docs/usage/caching.html> · <https://aider.chat/docs/config/options.html>
- **外部命令确实会执行**：`--lint`/`--test` 会在每次改动后自动跑你指定的命令（见 8.9），但这是主动配置的行为而非默认。<https://aider.chat/docs/usage/lint-test.html>

### 8.4 会话

- **会话即对话 + git 历史**：aider 的核心持久化机制是 git 提交（自动提交每次改动）与聊天历史的累积；`/clear` 清空对话历史；`--message`/`-m` 发一条消息处理完即退出（不做持久聊天）。<https://aider.chat/docs/scripting.html>
- **恢复会话**：**未见文档**（无 `--resume` 式的会话恢复说明；文档语境中"恢复"更多指用 git 回退代码）。
- **fork / 分支**：**未见文档**（代码层面是 git 分支的事，不是产品能力）。
- **压缩后能否恢复**：不适用（不做压缩）。
- **`/undo`**：aider 提供撤销能力（结合自动提交）。<https://aider.chat/docs/usage/commands.html>

### 8.5 子代理 / 并行

- **没有子代理**。**未见文档**中出现子代理、并行 agent、上下文隔离等概念。
- **但有一个类似"双模型分工"的架构级机制——`architect` 模式**：architect 模式像 code 模式一样会改文件，但由**一个 architect 模型提出变更方案、再由一个 editor 模型把方案翻译成具体的文件编辑**。这是本批产品中唯一把"规划模型 + 编辑模型"做成显式 chat mode 的实现。<https://aider.chat/docs/usage/modes.html>
- 相关：`--architect` 是 `--chat-mode architect` 的快捷方式；有 `docs/recordings/auto-accept-architect.html` 演示；有 `adv-model-settings` 与 `config/reasoning.html` 用于配置推理相关参数。<https://aider.chat/docs/usage/modes.html> · <https://aider.chat/docs/config/reasoning.html>

### 8.6 记忆与规则文件

- **CONVENTIONS.md（约定文件）**：推荐做法是建一个小的 markdown 文件写约定（如"优先用 httpx 而非 requests""尽可能加类型标注"），然后**把它加入 aider 的聊天**。文档建议用 `/read CONVENTIONS.md` 或 `aider --read CONVENTIONS.md` 加载——**这样它被标记为只读，并且在启用 prompt caching 时会被缓存**。也可配置为始终自动加载约定文件。社区另有 conventions 仓库可复用。<https://aider.chat/docs/usage/conventions.html>
- **AGENTS.md / CLAUDE.md 式规则体系**：**未见文档**（aider 的机制是"把文件加进聊天"而非按层次自动发现规则文件）。
- **显式记忆工具**：**未见文档**。

### 8.7 MCP / 扩展

- **MCP**：**未见文档**（抓取的 aider 文档中没有 MCP 相关内容）。
- **扩展机制**：主要通过 **Python 编程接口**（`from aider.coders import Coder`、`from aider.models import Model`，构造 `Coder.create(main_model=..., fnames=[...])` 后调用 `coder.run("...")`，也可直接跑 `/tokens` 这类 in-chat 命令）与配置项、模型别名、`--edit-format`、自定义 lint/test 命令来扩展。<https://aider.chat/docs/scripting.html>
- **是否双向**：**未见文档**。
- **模型接入面很宽**：有独立文档页覆盖 OpenAI、Anthropic、Gemini、GROQ、LM Studio、xAI、Azure、Cohere、DeepSeek、**Ollama**、OpenAI-compatible APIs、OpenRouter、GitHub Copilot、Vertex AI 等；另有 `config/model-aliases.html` 与 `config/adv-model-settings.html` 做别名与高级模型设置。<https://aider.chat/docs/llms.html>

### 8.8 非交互模式

- **入口**：`aider --message "..." [files...]`——给它一条自然语言指令，它做完这一件事、把编辑应用到文件、然后退出（**禁用聊天模式**）。也有 `--message-file`/`-f` 从文件读消息。文档给出 shell 循环示例（对一批文件重复施加同一条指令）。<https://aider.chat/docs/scripting.html>
- **脚本相关 flag 清单（文档直接列出）**：`--stream/--no-stream`（流式响应开关，默认 True）、`--message/-m`、`--message-file/-f`、`--yes`（对所有确认答 yes）、`--auto-commits/--no-auto-commits`、`--dirty-commits/--no-dirty-commits`、`--dry-run/--no-dry-run`、`--commit`（提交待处理改动并退出）。**每个 flag 都标注了对应的环境变量**（如 `AIDER_MESSAGE`、`AIDER_YES`、`AIDER_AUTO_COMMITS`、`AIDER_DRY_RUN`），这对 CI 很有用。<https://aider.chat/docs/scripting.html>
- **JSON 输出**：**未见文档**。
- **退出码**：**未见文档**。
- **CI / 管道用法**：文档有 `--watch`（文件监听自动跑，`usage/watch.html`）与 `install/codespaces.html`；另有 `notifications.html`（通知）、`usage/copypaste.html`（与 web chat 复制粘贴协作）。<https://aider.chat/docs/usage/watch.html> · <https://aider.chat/docs/usage/notifications.html>

### 8.9 可观测 / Hooks

- **没有 hook 机制**：**未见文档**。
- **`--lint` / `--test` 是行为最接近 hook 的机制**：可在每次改动后自动运行你指定的 lint 与 test 命令，若失败则把错误反馈给模型并让它修正（文档页为 "Linting and testing"）。这是"自动验证回路"而不是事件钩子。<https://aider.chat/docs/usage/lint-test.html>
- **可观测**：`/tokens` 看 token 用量；`/usage` 类统计与成本信息；有独立 **analytics** 文档页；`--verbose` 等调试选项见 options 页。<https://aider.chat/docs/more/analytics.html> · <https://aider.chat/docs/config/options.html>
- **`infinite-output`**：文档提到 "infinite output" 能力（启动自述行里出现），有独立页面 `more/infinite-output.html`，用于在输出 token 受限时继续输出。<https://aider.chat/docs/more/infinite-output.html>
- **排障文档面很完整**：`troubleshooting/` 下有 edit-errors、imports、models-and-keys、token-limits、warnings、support、aider-not-found 等页。<https://aider.chat/docs/troubleshooting.html>

### 8.10 别人没有 / 做得特别细的点

1. **五种编辑格式 + 按模型预配置 + 每种格式讲清适用理由**：尤其 `diff-fenced` 是为"Gemini 系常不遵守围栏约定"而做、`udiff` 是为抑制 GPT-4 Turbo 的"偷懒省略大段代码"倾向而做——把模型行为差异直接编码进编辑协议设计。<https://aider.chat/docs/more/edit-formats.html>
2. **Repo Map**：把整个仓库的符号级地图（关键类/函数 + 类型 + 调用签名 + 定义的关键行）随每次请求发送，并可按重要性排序裁剪——这是"用结构化摘要替代暴力塞文件"的早期代表实现，且明确被纳入 prompt cache 布局。<https://aider.chat/docs/repomap.html> · <https://aider.chat/docs/usage/caching.html>
3. **缓存保活 ping**：`--cache-keepalive-pings N` 每 5 分钟主动 ping 以维持 Anthropic 的 5 分钟缓存；并明确指出流式响应下拿不到缓存统计。<https://aider.chat/docs/usage/caching.html>
4. **`architect` 模式的双模型分工**（architect 提方案、editor 落编辑），且作为 chat mode 与 `/chat-mode` 粘性切换、`--architect` 快捷方式并存。<https://aider.chat/docs/usage/modes.html>
5. **明确拒绝自动 token 管理**："从不主动施加 token 限制，只报告提供方的超限错误"，并把处置手段（`/drop`、`/clear`、拆文件）与两类超限的区分写清楚——一种刻意保留用户控制权的设计立场。<https://aider.chat/docs/troubleshooting/token-limits.html>

---

## 9. Amp

主文档：<https://ampcode.com/manual>（每页有 `/docs/markdown/<slug>` 的 raw markdown 版本）

### 9.1 上下文管理

- **压缩由"系统模型"承担**：Amp 区分主 agent、专家子代理与**系统模型（System Models）**——后者处理不需要主 agent 的工作，其中包括"**压缩长对话的上下文**"，还包含分析图片/PDF/音频/视频、生成或编辑图片、给线程命名。这种按"角色 + 模型档位"划分的架构在本批产品中独一无二。<https://ampcode.com/docs/models-and-subagents>
- **压缩阈值 / 是否保留最近 N 轮**：**未见文档**。
- **Prompt cache 的可见性**：`--stream-json` 的每条 assistant 消息里直接带 `usage`，含 `input_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`、`output_tokens`、`max_tokens`、`service_tier`——即可从程序化输出逐条观测缓存读写。示例输出里能看到 `cache_creation_input_tokens: 16256` 后紧接着 `cache_read_input_tokens: 13150` 的典型建/读序列。<https://ampcode.com/docs/cli/streaming-json>
- **缓存策略影响产品设计（明确的因果说明）**：**模式（Dial）在发第一条消息时锁定、之后不能改**，文档给出两条理由，第二条正是缓存——"每个模式有自己的系统提示与工具定义，**中途切换意味着重写它们，会使 prompt cache 失效并让这个线程更贵**"。这是本批产品中唯一把"缓存成本"直接写进交互约束理由的。<https://ampcode.com/docs/the-dial>
- **MCP 工具按需加载以保持上下文干净**：文档建议**通过 skills 里的 `mcp.json` 打包 MCP server**，而不是加到用户设置里——"这样能保持工具列表干净，只在需要时加载 MCP 工具"；只有在必须常驻上下文窗口时才用 CLI/配置文件方式加。<https://ampcode.com/docs/customize/mcp>

### 9.2 工具集

- **内置工具可自查询**：`amp tools list` 在 CLI 里列出内置工具；stream-json 的 `init` 事件也直接给出 `tools` 数组（示例含 `Bash`、`finder`、`create_file`、`edit_file`、`glob`、`Grep`、`Read`、`read_mcp_resource`、`read_web_page`、`Task`、`todo_read`、`todo_write`、`undo_edit`、`web_search`、`oracle`，以及 MCP 工具如 `mcp__postgres__query`）与 `mcp_servers` 连接状态。<https://ampcode.com/docs/tools> · <https://ampcode.com/docs/cli/streaming-json>
- **edit 匹配策略与失败回退**：**未见文档**（工具名 `edit_file`/`create_file`/`undo_edit` 可见，但没有匹配算法说明；`undo_edit` 的存在说明编辑可撤销）。
- **bash 输出截断 / 超时 / 后台任务**：**未见文档**。
- **专有工具（别人没有的）**：
  - **`oracle`**：一个"第二意见"模型，更适合复杂推理与分析，代价是更慢、更贵、不如主 agent 的模型适合日常代码编辑；运行在**超高推理档**。各模式对应的 oracle 模型不同（如 `high` 模式下主 agent 用 GPT-6 Astra + medium 推理、oracle 用 Claude Fable 5.1；`low`/`ultra` 用 GPT-6 Astra；`medium` 用 GPT-5.6 Sol）。文档明确说明**不强制主 agent 总是使用 oracle**（因为更贵更慢），并建议在调试或审查复杂代码时显式要求使用，附了 4 条真实使用示例 prompt。<https://ampcode.com/docs/tools>
  - **`librarian` 子代理**：可搜索**全部 GitHub 公开代码 + 你自己的私有 GitHub 仓库**做跨仓库研究；文档提示"只在默认分支上搜索"，且因为设计目标是深度解释，回答通常更长更详细；需要显式提示才会用。<https://ampcode.com/docs/tools>
  - **`painter` 工具**：用 GPT Image 2.5 Sunburst 生成与编辑图片，可 `@` 提及最多 3 张参考图做风格引导；支持**透明背景 PNG**（生成与编辑均支持），并给出关键细节——**透明必须通过工具的 `background` 选项设为 `transparent`，只在图片 prompt 里要求透明并不可靠**；agent 应检查 PNG 的 alpha 通道并在浅色/深色背景上各看一遍再交付。默认 `auto`。<https://ampcode.com/docs/tools>
- **权限立场（激进）**：**"By default, Amp does not ask for approval before running tools."**——默认不请求批准。要控制工具使用须写自定义 plugin（文档指向 `plugins#example-plugin-permissions`），工作区管理员可作为全局工作区插件分发。文档同时给出风险提示：不可信仓库、MCP server 等外部输入会影响 Amp 的行为，常与不可信来源打交道时应写自定义策略插件或使用隔离环境。<https://ampcode.com/docs/tools>

### 9.3 权限与沙箱

- **默认：无审批 + 无内建档位**。权限控制外置于 plugins（见 9.2）。**没有文档化的权限档位枚举**（类比 Codex 的 read-only/workspace-write 在此不存在）。<https://ampcode.com/docs/tools>
- **插件即策略层，且能力完备**：插件的 `tool.call` 事件在工具运行前触发，返回值可以是 `allow`（允许运行）、`reject-and-continue`（阻止它并让 agent 继续）、`modify`（**修改工具输入**）、`synthesize`（**不运行工具直接提供结果**）。示例代码展示了一个 `ctx.ui.confirm` 风格的确认对话框（web app 与 CLI 各有截图）。这四种返回值构成了一个完整的工具级策略面。<https://ampcode.com/docs/customize/plugins>
- **OS 级沙箱**：**未见文档**。Amp 的隔离方案是"不同机器"而非"同机沙箱"——用 **orbs**（Amp 服务器上的远端环境）或 **self-hosted orbs**（跑在你自己云里的 orb）来提供边界，另有 enterprise 侧的 minimal data retention 等控制。<https://ampcode.com/docs/orbs/self-hosted> · https://ampcode.com/docs/orbs/
- **工作区级策略分发**：管理员可把插件发布为 global workspace plugin，对所有成员生效；另有 MCP registry allowlist（限制成员只能用已批准的 MCP server）与 workspace thread visibility controls。<https://ampcode.com/docs/enterprise/mcp-registry-allowlist> · <https://ampcode.com/docs/enterprise/workspace-thread-visibility-controls>

### 9.4 会话

- **线程（Thread）是核心单元，且跨端延续**：`amp threads continue T-…` 把 CLI 附到某个线程；web/CLI/桌面/移动端共享同一线程；`T-…` 是线程 ID（含在 stream-json 的 `session_id` 字段里）。<https://ampcode.com/docs/threads> · <https://ampcode.com/docs/cli/streaming-json>
- **分享与可见性**：标题栏 **Share** 复制线程 URL 或改可见性；`amp threads share T-… --visibility unlisted`；`amp threads visibility private`；项目内线程默认与工作区共享，个人项目或无项目的线程默认不共享。工作区还有 feed（可按时间/状态/作者/项目过滤，`/feed?time=7d&q=label:bug` 这类 URL 可收藏或分享）。<https://ampcode.com/docs/threads>
- **fork / 分支**：**未见文档**（有 continue、share、multiplayer 协作，但没有 fork 语义）。
- **存储格式**：**未见文档**（会话在线程 URL / `T-` ID 层面抽象）。
- **压缩后能否恢复**：**未见文档**。
- **多客户端并发**：文档说明"同一个 Amp CLI 里可以有多个线程同时启动并继续运行"（在 plugins 的 `session.start` 说明中出现），对应"Cross-Client Access"文档页。<https://ampcode.com/docs/customize/plugins> · <https://ampcode.com/docs/cli/remote-control>

### 9.5 子代理 / 并行

- **四类专家子代理**：**Search**（快速检索相关代码）、**Oracle**（难题推理与规划，也作为工具暴露给主 agent）、**Librarian**（研究外部代码库与大体量源材料）、**Read Thread**（读取并总结其它 Amp 线程）。每个子代理有独立上下文窗口与对文件编辑、终端命令等工具的访问。<https://ampcode.com/docs/models-and-subagents>
- **隔离与限制（写得很直白）**：子代理"**在隔离中工作，因此它们之间不能互相通信、你不能中途引导它们、它们从主 agent 给出的指令与上下文开始而不是从完整对话开始。主 agent 只收到它们的最终摘要，而不是逐步监控它们的工作**"。<https://ampcode.com/docs/models-and-subagents>
- **自动与手动触发**：Amp **会自动**为合适的任务选择子代理，"**主要在 `medium` 模式，偶尔在其它模式**"；也可要求 Amp 使用子代理或把独立工作拆给多个子代理。文档给出子代理最有用的四种场景：可拆成独立部分的多步任务、产出大量后续不需要的输出、跨不同代码区的并行工作、以及在协调复杂工作时保持主线上下文干净。<https://ampcode.com/docs/models-and-subagents>
- **能否嵌套**：**未见文档**。
- **自定义**：plugins 可定义 custom subagent 并把它暴露为主 agent 可调用的工具；也可定义 custom mode（出现在模式选择器里）。<https://ampcode.com/docs/models-and-subagents> · <https://ampcode.com/docs/customize/plugins>
- **Agent to Agent（orbs）**：跨 orb 的 agent 之间委派工作并交换结果，有独立文档页。<https://ampcode.com/docs/orbs/agent-to-agent>

### 9.6 记忆与规则文件

- **AGENTS.md 三层 + 子树惰性加载**：① 当前工作目录（或编辑器工作区根）**及其父目录直到 `$HOME`** 的 `AGENTS.md` **总是包含**；② **子树 `AGENTS.md` 在 agent 读取该子树中的文件时才包含**；③ 系统级与个人全局文件（`$HOME/.config/amp/AGENTS.md`、`$HOME/.config/AGENTS.md`，以及 `/etc/ampcode/AGENTS.md`、macOS 的 `/Library/Application Support/ampcode/AGENTS.md`、Windows 的 `%ProgramData%\ampcode\AGENTS.md`）**总是包含**。<https://ampcode.com/docs/customize/agents-md>
- **回退文件名**：若某目录没有 `AGENTS.md`，但存在 `AGENT.md`（无 S）或 `CLAUDE.md`，则包含那个文件。<https://ampcode.com/docs/customize/agents-md>
- **工作区级与个人级全局 AGENTS.md（带优先级）**：管理员可在 Workspace Settings > Advanced 编辑 Global AGENTS.md 给全体成员；文档明确"**Amp 先包含工作区指引，再包含个人与仓库指引**"，并明确它**不适用于子代理、Puck 或原始自定义 agent**。这是本批产品中唯一把"哪类 agent 不吃这条指引"写明的。<https://ampcode.com/docs/customize/agents-md>
- **@ 提及即上下文注入（且有细节规则）**：agent 文件里可 `@` 提及其它文件作为上下文；相对路径**相对于包含该提及的 agent 文件**解析；支持绝对路径与 `@~/some/path`；**代码块里的 @ 提及被忽略**（避免误判）；支持 glob（`@doc/*.md`、`@.agent/**/*.md`）。<https://ampcode.com/docs/customize/agents-md>
- **按 globs 的细粒度指引（frontmatter 驱动）**：被提及的文件可带 YAML frontmatter 的 `globs` 列表，**只有当 Amp 已读取匹配任一 glob 的文件时该文件才被包含**；无 `globs` 则一旦被提及就总是包含。globs 默认隐式加 `**/` 前缀，除非以 `../` 或 `./` 开头（此时相对被提及文件解析）。示例：`globs: ['**/*.ts','**/*.tsx']`、`globs: ["server/**","api/**"]`、`globs: ["*.test.ts","__tests__/*"]`。<https://ampcode.com/docs/customize/agents-md>
- **自检**：命令面板的 `agents-md list` 列出 Amp 正在使用哪些 agent 文件。<https://ampcode.com/docs/customize/agents-md>
- **写文件建议**：大仓库里顶层 AGENTS.md 保持通用，在各子项目里建更具体的 AGENTS.md。Amp 会在没有 AGENTS.md 时主动提议生成，也可让它"根据这个线程里我告诉你的内容更新 AGENTS.md"。<https://ampcode.com/docs/customize/agents-md>
- **显式记忆工具**：**未见文档**。

### 9.7 MCP / 扩展

- **MCP 两种配置来源**：本地配置存在 `amp.mcpServers`（URL 条目也算本地配置，即使指向另一台机器）；远端定义存在 ampcode.com 侧，可用 MCP server 设置或 `amp mcp remote` 管理。`amp mcp add <name> -- <cmd>` 或 `amp mcp add <name> <url>`。本地用 `command`/`args`/`env`，远端用 `url`/`headers`，配置文件中支持 `${VAR_NAME}` 语法。<https://ampcode.com/docs/customize/mcp>
- **推荐做法是"按需加载"而非常驻**：见 9.1（通过 skills 里的 `mcp.json` 打包）。<https://ampcode.com/docs/customize/mcp>
- **Plugins 定义完整的事件面**：`session.start`（Amp 启动线程会话时，如用户在新线程发第一条消息或打开/切换已有线程时；**注意没有 `session.end` 事件**，插件加载初始化应直接放在导出函数体里）→ `agent.start`（用户提交 prompt 时）→ `tool.call` → `tool.result` → `agent.end`。插件 API 文档列出：注册工具、注册命令、处理事件（`amp.on(...)`）、注册 MCP 来源、命令可用性控制、向用户提问、线程级 AI 调用等。<https://ampcode.com/docs/customize/plugins>
- **`agent.end` 可续跑（带防环机制）**：返回 `continue` 会追加一条后续用户消息并开始新一轮；文档要求"**返回 continue 时务必带上标记或其它守卫，避免插件无限循环**"，并给出兜底——**Amp 会在插件连续 5 次 `continue` 后停止链式调用**，下一次用户消息才开启新的链；长任务插件可通过在 `continue` 结果上设 `maxContinuations` 提高该上限。<https://ampcode.com/docs/customize/plugins>
- **是否双向**：**未见文档**（未找到把 Amp 作为 MCP server 暴露的说明；被驱动通道是 SDK：`sdk`、`sdk/typescript`、`sdk/python`）。<https://ampcode.com/docs/sdk>
- **Skills / Global plugins & skills**：Skills 可打包流程与 MCP 定义，并可在所有 Amp 运行处共享与发布。<https://ampcode.com/docs/customize/skills> · <https://ampcode.com/docs/customize/global-plugins-and-skills>

### 9.8 非交互模式

- **入口**：`-x`/`--execute`——把 `-x` 后的消息发给 agent，等它结束回合，打印最终消息后退出。支持管道输入（`echo "..." | amp -x`）；管道输入与 `-x` 提示**可以同时存在**（agent 两者都能看到）。**重定向 stdout 时会自动进入 execute 模式**（`echo "..." | amp > response.txt`）。<https://ampcode.com/docs/cli/execute-mode>
- **JSON 输出**：`--stream-json` 逐行输出 JSON 对象，**要求配合 `--execute`**；`--stream-json-thinking` 额外包含 assistant thinking 块（扩展了 schema，**与 Claude Code 不兼容**）。也支持 `--stream-json-input` 以 JSON 形式传入消息（形如 `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]}}`）。<https://ampcode.com/docs/cli/streaming-json>
- **消息 schema**：会话以 `init` 系统消息开始（含 `cwd`、`session_id`、`tools`、`mcp_servers` 各项状态），随后是 user/assistant 消息，最后是一个 `result` 消息（含 `duration_ms`、`is_error`、`num_turns`、`result`、`session_id`）。assistant 消息内部的 `message.usage` 带完整 token 与缓存字段。<https://ampcode.com/docs/cli/streaming-json>
- **退出码**：**未见文档**（`result` 消息里有 `is_error` 布尔，但无进程退出码规范）。
- **非交互环境的凭据要求（有明确边界）**：设 `AMP_API_KEY` 环境变量，用 Settings 里的 access token（以 `sgamp_` 开头）。**CLI 会拒绝 `amp login` 存的短期会话 token，因为它一小时内过期且无法从环境变量刷新**——这条限制写得非常具体。<https://ampcode.com/docs/cli/execute-mode>
- **非交互下的模式默认值**：交互式 CLI 线程会记住上次是否用 Fast 模式，但**execute 模式及其它非交互线程创建每次默认 Standard 模式**；单次可用 `--fast`（`--features fast` 的别名）开启。<https://ampcode.com/docs/cli/execute-mode>
- **远端执行选项**：`-ox` 把提示发到 Amp 服务器上的 orb 执行，CLI 打印新线程 URL 后立即退出（agent 继续在后台工作）；`--executor runner:<id>` 把线程发到你自己运行的 runner 上，同样打印 URL 后退出；`--runner-dir <abs-path>` 换目录；`--attach <path>` 上传文件并把附件 URL 加进消息（可重复）。<https://ampcode.com/docs/cli/execute-mode>
- **插件就绪等待（针对 execute 模式的精细控制）**：若插件依赖 `agent.start`/`agent.end` 事件，用 `--plugin-ready-timeout` 让 execute 模式等插件就绪再跑该回合；不带数字默认等最多 10 秒，可指定秒数，**最大 300，设为 0 关闭等待**；插件就绪后立即开始回合。这解决的是"回合在插件加载完成前就启动、导致这些事件被跳过"的竞态。<https://ampcode.com/docs/cli/execute-mode>
- **CI 集成**：文档明确面向"脚本与 CI/CD 管道"给出 `AMP_API_KEY` 用法。<https://ampcode.com/docs/cli/execute-mode>

### 9.9 可观测 / Hooks

- **不是 hook 而是插件事件**（5 个）：`session.start`、`agent.start`、`tool.call`、`tool.result`、`agent.end`。插件是 TypeScript/JavaScript 模块，用 `amp.on(...)` 注册。<https://ampcode.com/docs/customize/plugins>
- **`tool.call` 的四种返回值**（见 9.3）与 `tool.result` 的观察/修改（示例：`if (event.status === 'error') ctx.ui.notify(...)`）。<https://ampcode.com/docs/customize/plugins>
- **`agent.end` 返回 `continue` 可驱动多轮**（含 5 次连续上限与 `maxContinuations` 提升），文档给出一个 `/goal` 式的长任务插件示例。<https://ampcode.com/docs/customize/plugins>
- **插件内可调用 AI 与向用户提问**：文档有 "Ask the User for Input" 与 "Use Thread-Scoped AI" 两节——即插件不只做旁路，还能作为 agent 的一部分参与。<https://ampcode.com/docs/customize/plugins>
- **可观测**：stream-json 逐条给出 usage 与缓存计数（见 9.1）；workspace 侧有 feed（可按时间/状态/作者/项目过滤与搜索）与 thread visibility。<https://ampcode.com/docs/threads>
- **诊断与支持**：有 "Bug Reports & Diagnostics" 文档页（收集并分享诊断信息）；企业侧有 agent effectiveness dashboard 与 cost-and-productivity 页面。<https://ampcode.com/docs/support/reporting-bugs>

### 9.10 别人没有 / 做得特别细的点

1. **默认不请求批准，把权限交给插件**，且 `tool.call` 提供 `allow`/`reject-and-continue`/`modify`/`synthesize` 四种返回语义——把"工具策略"提升为可编程接口而非配置档位。<https://ampcode.com/docs/tools> · <https://ampcode.com/docs/customize/plugins>
2. **Oracle 第二意见模型 + 按模式差异化路由 + 明确拒绝强制使用**：把"更贵更慢但更强"的推理资源做成显式工具，公开它在各模式下对应的具体模型，并解释为什么不强迫主 agent 总是调用。<https://ampcode.com/docs/tools>
3. **模式（Dial）不可中途更改，理由是 prompt cache**：把"每个模式有独立 system prompt 与工具定义、切换会重写并使缓存失效"直接作为产品约束的依据写出来。<https://ampcode.com/docs/the-dial>
4. **系统模型分层（System Models）**：把压缩上下文、理解图片/PDF/音视频、生成与编辑图片、命名线程这些"支撑性工作"交给专门的模型，与主 agent 与专家子代理形成三层结构。<https://ampcode.com/docs/models-and-subagents>
5. **`--plugin-ready-timeout` 解决插件加载与回合启动的竞态**，并给出默认 10s、可配、上限 300s、0 关闭的完整参数语义。https://ampcode.com/docs/cli/execute-mode
6. **AGENTS.md 的 `globs` frontmatter 惰性包含 + 子树按需加载 + 明确声明"不适用于子代理/Puck/自定义 agent"**。<https://ampcode.com/docs/customize/agents-md>

---

## 10. 跨产品共性能力（入场券）

以下 21 项在 9 个产品中出现 6 次以上。**"入场券"的含义是：缺了它，产品在销售/竞标里会被直接判定为"不是同类产品"，而不只是"功能少一个"。** 每项后列出具备该能力的产品与证据；括号内为实现差异，用于判断 daluo 该做"有"还是做"好"。

1. **项目级规则文件**（9/9）。Claude Code 的 `CLAUDE.md`、Codex / Factory / OpenCode / Amp / Cursor 的 `AGENTS.md`、Gemini 的 `GEMINI.md`、Cline 的 `.clinerules/`、Aider 的 `CONVENTIONS.md`。https://docs.claude.com/en/docs/claude-code/memory · https://learn.chatgpt.com/docs/agent-configuration/agents-md · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md · https://aider.chat/docs/usage/conventions.html
2. **分层 / 嵌套规则加载**（8/9，Aider 靠手工 `--read`）。差异在于"拼接还是覆盖"：Claude Code 全量拼接、根到叶顺序；Codex 每层最多一个文件、从根向下拼接、越靠近 cwd 越靠后；Factory 从 cwd 向上到 git root 并含三个上下文目录；Amp 父目录总是包含、子树按需。https://docs.claude.com/en/docs/claude-code/memory · https://learn.chatgpt.com/docs/agent-configuration/agents-md · https://docs.factory.ai/harness/agents-md · https://ampcode.com/docs/customize/agents-md
3. **文件读取 + 精确字符串编辑工具**（9/9）。编辑语义有共同骨架：给定"旧文本/新文本"，要求唯一匹配（Claude Code 三道校验 + `replace_all`；Gemini `replace` 默认恰好一处 + `allow_multiple`）。https://docs.claude.com/en/docs/claude-code/tools-reference · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/file-system.md
4. **命令执行工具**（9/9）。名字各异：`Bash`（Claude Code / Codex / Amp）、`run_shell_command`（Gemini）、`Execute`（Factory）、`Shell`（Cursor 权限维度）、bash 权限键（OpenCode）。https://docs.claude.com/en/docs/claude-code/tools-reference · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/shell.md · https://docs.factory.ai/droid-cli/cli-reference
5. **grep / glob 搜索工具**（8/9）。Gemini 的 `grep_search` 与 `glob` 还暴露 `respect_git_ignore`、`max_matches_per_file`、`total_max_matches` 等边界参数。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md
6. **非交互 / 脚本入口**（9/9）。`claude -p`、`codex exec`、`opencode run`、`droid exec`、`gemini -p`、`agent -p`、`cline "prompt"`、`amp -x`、`aider --message`。https://docs.claude.com/en/docs/claude-code/headless · https://learn.chatgpt.com/docs/developer-commands · https://docs.factory.ai/droid-exec/overview · https://ampcode.com/docs/cli/execute-mode
7. **结构化输出（JSON / NDJSON）**（7/9；Aider 与 OpenCode 未见文档）。Claude Code `--output-format json|stream-json`；Codex `--json` NDJSON；Factory `json`/`stream-json`/`stream-jsonrpc`；Gemini `json` + 事件类型细分；Cursor `json` / `stream-json`；Cline `--json`；Amp `--stream-json`。OpenCode 走 HTTP API 而非 stdout。https://docs.claude.com/en/docs/claude-code/headless · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md · https://cursor.com/docs/cli/reference/output-format
8. **非交互下的程序化凭据**（6/9）。`CURSOR_API_KEY`、`AMP_API_KEY`（且拒绝短命 session token）、`-k/--key`（Cline）、API key 体系（Claude Code / Codex / Gemini）。https://cursor.com/docs/cli/headless · https://ampcode.com/docs/cli/execute-mode
9. **权限 / 审批分档**（7/9）。Claude Code 六档、Codex `read-only`/`workspace-write`/`danger-full-access` × `on-request`/`never`、OpenCode `allow`/`ask`/`deny`、Factory 四档 autonomy、Gemini `allow`/`deny`/`ask_user`、Cursor allow/deny token、Cline 八项 auto-approve 矩阵。**Amp 与 Aider 没有档位**（Amp 默认不审批、Aider 靠 git 兜底）。https://docs.claude.com/en/docs/claude-code/permissions · https://learn.chatgpt.com/docs/sandboxing · https://docs.factory.ai/autonomy-and-safety/auto-run · https://opencode.ai/docs/permissions
10. **命令级规则语法**（8/9）。形态差异很大：Claude Code `Bash(git log *)` 通配；Codex Starlark `prefix_rule`；OpenCode 末次匹配胜出的模式对象；Factory 三层名单；Gemini policy TOML + 优先级；Cursor `Shell(curl:*)`；Cline `CLINE_COMMAND_PERMISSIONS` JSON glob；Amp 走插件代码。https://docs.claude.com/en/docs/claude-code/permissions · https://learn.chatgpt.com/docs/agent-configuration/rules · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md
11. **子代理 / 委派**（8/9，Aider 无）。共同骨架：独立上下文窗口、独立工具集、返回汇总结论而非中间输出。Claude Code、Codex、OpenCode、Factory、Gemini、Cursor、Cline、Amp 均有。https://docs.claude.com/en/docs/claude-code/sub-agents · https://docs.factory.ai/harness/subagents · https://cursor.com/docs/subagents · https://docs.cline.bot/features/subagents
12. **生命周期 hook / 插件事件**（8/9，Aider 无）。最少 5 个事件（Amp），最多约 36 个（Claude Code）。共同的最小集合是：会话开始/结束、工具调用前/后、回合结束。https://docs.claude.com/en/docs/claude-code/hooks · https://ampcode.com/docs/customize/plugins · https://learn.chatgpt.com/docs/hooks
13. **hook 可用决策阻塞动作**（7/8：Gemini `BeforeTool`、Claude Code `PreToolUse` exit 2、Codex `PreToolUse`、Factory `PreToolUse`、Cursor `preToolUse`、Cline `tool_call_before`、Amp `tool.call` 返回 reject）。例外：Cursor 的 `preCompact` 明确**不能**阻塞。https://docs.claude.com/en/docs/claude-code/hooks · https://docs.factory.ai/harness/hooks · https://docs.cline.bot/sdk/plugins · https://ampcode.com/docs/customize/plugins
14. **MCP 客户端接入**（8/9，Aider 无）。https://docs.claude.com/en/docs/claude-code/mcp · https://learn.chatgpt.com/docs/extend/mcp · https://ampcode.com/docs/customize/mcp
15. **Skills 机制**（8/9）。Claude Code、Codex、OpenCode、Factory、Gemini（`activate_skill`）、Cursor、Cline、Amp；共同点是"按需加载的流程知识 + 逐步披露以省上下文"。https://docs.claude.com/en/docs/claude-code/skills · https://docs.cline.bot/customization/skills · https://ampcode.com/docs/customize/skills
16. **自定义 slash 命令**（8/9）。https://docs.claude.com/en/docs/claude-code/slash-commands · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/custom-commands.md · https://docs.factory.ai/harness/custom-slash-commands
17. **会话恢复（resume / continue）**（8/9，Aider 未见文档）。https://docs.claude.com/en/docs/claude-code/sessions · https://learn.chatgpt.com/docs/developer-commands · https://docs.cline.bot/cli/cli-reference
18. **改动可回滚**（8/9，Amp 未见文档）。实现分四路：**影子/内部 git 仓库**（Gemini 写 `~/.gemini/history/<project_hash>`；Cline 写影子仓库并捕获未被 git 跟踪的文件；OpenCode 用内部 git 仓库做 snapshot，默认开启、`snapshot: false` 可关且关闭后 UI 无法回滚）；**快照 + rewind 菜单**（Claude Code 五种 rewind 动作；Cursor `/rewind`）；**自动 git 提交**（Aider 默认 `--auto-commits`）；**只用 git 建议**（Codex 文档建议「任务前后建立 Git checkpoint 以便回滚」，属最佳实践而非内建机制）。https://docs.claude.com/en/docs/claude-code/checkpointing · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md · https://docs.cline.bot/core-workflows/checkpoints · https://opencode.ai/docs/config · https://aider.chat/docs/git.html · https://learn.chatgpt.com/docs/codex/cli
19. **自动上下文压缩 / 摘要**（8/9）。唯一例外是 Aider：**明确拒绝**（"从不主动施加 token 限制，只报告提供方的超限错误"）。这是"共性"里唯一一个有产品刻意不做的，本身值得作为设计选项记录。https://aider.chat/docs/troubleshooting/token-limits.html · https://docs.cline.bot/features/auto-compact · https://opencode.ai/docs/config
20. **OS 级沙箱**（5/9：Claude Code、Codex、Factory、Gemini、Cursor）。这是分水岭：有沙箱的 5 家都支持 macOS Seatbelt + Linux bwrap/Landlock 这条线。没有的 4 家（OpenCode、Cline、Amp、Aider）分别用"无"、"仅有环境变量名"、"远端机器隔离"、"git 兜底"替代。https://docs.claude.com/en/docs/claude-code/sandboxing · https://learn.chatgpt.com/docs/sandboxing · https://docs.factory.ai/autonomy-and-safety/sandbox · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md · https://cursor.com/docs/agent/security/run-modes
21. **企业级集中配置（managed settings）+ 遥测**（8/9，Aider 无）。Claude Code（managed settings + OTel）、Codex（requirements.toml / Team Config + OTel）、Factory（org > project > user 层级 + 审计日志）、Gemini（enterprise 配置 + Telemetry）、Cursor（team-admin 策略层）、Cline（remote configuration + OpenTelemetry + prompt storage）、Amp（workspace entitlements / MCP registry allowlist / 数据保留控制）、OpenCode（企业部署可禁用或限制 share、自托管）。https://docs.claude.com/en/docs/claude-code/monitoring-usage · https://learn.chatgpt.com/docs/enterprise/managed-configuration · https://docs.cline.bot/enterprise-solutions/monitoring/opentelemetry · https://opencode.ai/docs/share

**补充：出现 4–5 次、处于"半入场券"状态的能力**（值得单列，因为它们正在快速变成标配）：
- **不可中途更改的配置**（Amp 的模式锁定；Claude Code 的模型/effort 切换会付缓存代价）。
- **凭证 / secret 处理**（Claude Code 的凭证保护与遮蔽、Factory 的 MCP 最小环境、Codex 的记忆 secret 脱敏、Amp 的 orb secrets、Cline 的 secrets 合作方）。
- **计划模式**（6/9：Claude Code plan、Codex `/plan`、OpenCode plan agent、Factory spec mode、Gemini plan mode、Cline plan/act）。https://docs.factory.ai/autonomy-and-safety/specification-mode · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/plan-mode.md
- **git worktree 隔离**（Claude Code、Factory、Cursor；Codex 通过 Dev Containers/工作区边界）。https://docs.factory.ai/factory-app/worktrees · https://cursor.com/docs/configuration/worktrees

---

## 11. 少数产品才有的差异化能力（拉开差距的地方）

按维度分组。每项标注"谁有"与"缺的人怎么替代"，便于判断 daluu 是"必须补"还是"可以绕过"。

### 11.1 上下文管理

- **"压缩后逐机制生存表"**（仅 Claude Code）：把系统提示、CLAUDE.md、auto memory、plan、path 规则、嵌套 CLAUDE.md、5 个最近文件重读、skill 正文（单 5k / 总 25k token 上限）、后台任务、hook 注入内容逐条列明"压缩后还在不在"，并指出 skill **描述列表不重新注入**。缺的人：只说"会摘要"或完全没有文档。**这是最容易被用户感知为"上下文莫名其妙丢了"的地方，也是最能建立信任的文档。** https://docs.claude.com/en/docs/claude-code/context-window
- **压缩阈值作用域可切换 `total` / `body_after_prefix`**（仅 Codex）：把统计对象从"完整上下文"改为"扣掉已携带压缩前缀后的增量"，直接针对反复压缩场景。https://learn.chatgpt.com/docs/config-file/config-reference
- **压缩阈值默认在 50% 且是比例**（仅 Gemini）：`model.compressionThreshold` 默认 `0.5`，示例值 0.2/0.3；同时把工具输出截断阈值（默认 40000 字符）独立暴露。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/settings.md
- **压缩降级路径的主动披露**（仅 Cline）：明确"其它模型即使开了 Auto Compact 也会回退到基于规则的截断"，并说明此前正是截断导致丢上下文。https://docs.cline.bot/features/auto-compact
- **Repo Map（符号级仓库地图 + 按重要性裁剪）**（仅 Aider）：把整个 git 仓库的关键类/函数/类型/调用签名做成简洁地图随每次请求发送，并被纳入 prompt cache 布局。https://aider.chat/docs/repomap.html
- **"系统模型"分层承担压缩与多模态**（仅 Amp）：压缩上下文、理解图片/PDF/音视频、生成/编辑图片、命名线程统一切给专门的模型，与主 agent、专家子代理构成三层。https://ampcode.com/docs/models-and-subagents
- **MCP 工具按需加载以省上下文**（Claude Code 的 tool search 与 Amp 的 "打包进 skills"）：Claude Code 默认只把 MCP 工具名放进前缀、schema 延迟加载，并用 `ENABLE_TOOL_SEARCH=auto|false` 调策略；Amp 建议把 MCP server 打进 skills 的 `mcp.json` 只在需要时加载。https://docs.claude.com/en/docs/claude-code/mcp · https://ampcode.com/docs/customize/mcp
- **显式拒绝自动上下文管理**（仅 Aider）：把 token 决策权完全留给用户，并把两类超限（输入撑爆窗口 / 输出达上限）分开诊断。https://aider.chat/docs/troubleshooting/token-limits.html
- **Prompt cache 失效清单 + 双 TTL 桶**（仅 Claude Code）：列出"切模型/改 effort/开 fast mode/deny 整个工具/压缩/累积图片/升级版本"等会打掉前缀缓存的动作，主对话与子代理分属不同 TTL 桶且可配。https://docs.claude.com/en/docs/claude-code/prompt-caching
- **缓存保活 ping**（仅 Aider）：`--cache-keepalive-pings N` 每 5 分钟 ping 以维持 5 分钟 TTL。https://aider.chat/docs/usage/caching.html
- **把缓存成本写成交互约束的理由**（仅 Amp）：模式不可中途更改，理由之一是各模式有独立 system prompt 与工具定义、切换会使缓存失效并让线程更贵。https://ampcode.com/docs/the-dial
- **逐条输出缓存读写计数**（Amp 的 `usage.cache_creation_input_tokens`/`cache_read_input_tokens`；Claude Code 的 statusline `prompt_cache` 对象与 `/usage` 的命中比例）。https://ampcode.com/docs/cli/streaming-json · https://docs.claude.com/en/docs/claude-code/prompt-caching

### 11.2 工具集与编辑协议

- **编辑格式作为一等抽象 + 按模型适配**（仅 Aider）：五种格式（`whole`/`diff`/`diff-fenced`/`udiff`/…）并为常见模型预配置最优格式；`diff-fenced` 专为"Gemini 系常不遵守围栏约定"、`udiff` 专为抑制 GPT-4 Turbo 的偷懒省略倾向。https://aider.chat/docs/more/edit-formats.html
- **编辑的三道校验 + 拒绝理由**（仅 Claude Code）：精确匹配、唯一性、read-before-edit，并定义"哪些 Bash 查看命令算读过文件"。https://docs.claude.com/en/docs/claude-code/tools-reference
- **编辑唯一性约束 + `allow_multiple`**（Gemini）：默认必须恰好一处，多处替换须显式开启；要求 `instruction` 描述变更语义。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/file-system.md
- **Bash 超时自动转后台 + 三段式输出预算 + exit 1 白名单**（仅 Claude Code）：超时不杀进程而转后台并写入 task id 与输出文件路径；成功内联约 30k 字符（超出给路径 + 2k 预览）、失败 10k head+tail 且不给路径；exit 1 只在 grep/find/diff/test/git diff/git grep 上算正常；Linux/WSL 可用 memory cgroup 限内存。https://docs.claude.com/en/docs/claude-code/tools-reference
- **死循环检测 `doom_loop`**（仅 OpenCode）：同一工具调用以完全相同输入重复 3 次即触发（默认 `ask`）。https://opencode.ai/docs/permissions
- **命令安全判定由模型逐条打标而非固定 allowlist**（仅 Cline）：模型基于命令与参数给 `requires_approval` 标记，示例明确标注"是示例不是保证"。https://docs.cline.bot/features/auto-approve
- **专有推理/检索/生成工具**（仅 Amp）：`oracle`（第二意见，超高推理档，各模式路由不同模型，且明确不强制使用）、`librarian`（搜索全部 GitHub 公开代码 + 你的私有仓库）、`painter`（图像生成与编辑，透明背景须靠 `background` 选项而非 prompt）。https://ampcode.com/docs/tools
- **plan mode 做成工具而非开关**（仅 Gemini）：`enter_plan_mode` / `exit_plan_mode` 是模型可调用的工具，Plan Mode 下 `web_fetch` 需显式确认。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md
- **自文档查询工具**（仅 Gemini）：`get_internal_docs` 让模型访问 Gemini CLI 自身文档以准确回答关于自身能力的问题。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/tools.md

### 11.3 权限、规则与沙箱

- **Starlark 规则引擎 + tree-sitter 复合命令拆分**（仅 Codex）：`prefix_rule` 按参数列表匹配、支持字面量并集、`match`/`not_match` 内联自测、`codex execpolicy check` 预检；对 `bash -lc` 在"纯字面词 + 安全操作符"时可安全拆成独立命令逐条评估，并对"何时不拆分"给出明确边界。https://learn.chatgpt.com/docs/agent-configuration/rules
- **网络双开关的语义矩阵**（仅 Codex）：`sandbox_workspace_write.network_access`（是否给出网）与 `features.network_proxy`（是否按域名策略强制）正交，并明确"加域名规则不会自动开启 proxy"。https://learn.chatgpt.com/docs/agent-approvals-security
- **审批人可外包给 reviewer 子代理**（仅 Codex）：`approvals_reviewer = "auto_review"` + `auto_review.policy` 本地 Markdown 策略。https://learn.chatgpt.com/docs/agent-approvals-security
- **三层命令名单 + blocklist 解析真实程序**（仅 Factory）：allow / deny / **block**（永不执行、无审批提示、`--skip-permissions-unsafe` 也不能绕过），且 blocklist 会先解析出实际被调用的程序，明确挡住 `bash -c`、绝对路径、引号技巧与命令替换。https://docs.factory.ai/autonomy-and-safety/auto-run
- **沙箱作用域 `per-command` vs `whole-process`**（仅 Factory）：后者把整个进程（含 MCP 传输、子代理、自身网络请求）放进边界，**无法建立则拒绝启动**。https://docs.factory.ai/autonomy-and-safety/sandbox
- **hook 本身也在沙箱内执行**（仅 Factory）：沙箱无法建立时 hook 被阻止而非在宿主机运行。https://docs.factory.ai/autonomy-and-safety/sandbox
- **`sandbox.json` 多源合并规格**（仅 Cursor）：per-user < per-repo < team-admin < hardcoded 的优先级链 + 逐项合并规则（路径并集、网络 allow 在 team-admin 存在时被替换、deny 永远并集、限制性布尔 true 胜）+ 默认阻断 RFC1918 与 `169.254.169.254` 防 SSRF + "URL 路径被忽略只匹配域名/IP" + CIDR 支持。https://cursor.com/docs/reference/sandbox
- **硬编码保护路径清单（含"哪些配置目录反而可写"）**（仅 Cursor）：防的是"改策略"（`.cursor/*.json`、`.claude/*.json`、`.git/config`、`.cursorignore` 写保护）而不是"加能力"（`.cursor/rules`、`commands`、`worktrees`、`skills`、`agents` 可写）。https://cursor.com/docs/reference/sandbox
- **五种 OS 级沙箱实现**（仅 Gemini）：Seatbelt / Docker-Podman / Windows 原生 / gVisor-runsc / LXC-LXD（实验），配自定义 flags、UID-GID 处理与沙箱检视工具。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/sandbox.md
- **重定向默认禁止且豁免逐规则**（仅 Gemini）：检测到 `>`、`>>`、`<` 等即要求确认，**即使规则已命中该命令**；规则可置 `allowRedirections = true`，且链式命令中每条拆出的命令都要各自许可。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md
- **策略引擎带优先级与子代理维度**（仅 Gemini）：规则取"命中中优先级最高"者；`subagent` 字段让规则只作用于某子代理发出的调用；`denyMessage` 返回给模型解释原因；另有 `interactive` 区分交互/非交互环境。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/reference/policy-engine.md
- **参数级权限匹配**（仅 Claude Code）：deny/ask 可按工具输入参数匹配，如 `Agent(model:opus)`、`Agent(isolation:worktree)`、`Bash(run_in_background:true)`，并明确**不可**匹配主内容字段（`command`/`file_path`/`url`）及原因（可用复合命令绕过）。https://docs.claude.com/en/docs/claude-code/permissions
- **权限提示可加注释**（仅 Claude Code）：在 Yes/No 上按 Tab 输入注释；选 Yes 时注释在动作执行后发给模型，选 No 时注释作为拒绝理由发给模型。https://docs.claude.com/en/docs/claude-code/permissions
- **工作区外部路径作为独立权限域**（仅 OpenCode）：`external_directory` 与工作区语义解耦，home 展开只是写法糖、不改变边界；被允许的外部目录继承工作区默认值。https://opencode.ai/docs/permissions
- **"always 批准"的范围由工具申报**（仅 OpenCode）：不是 UI 猜测未来会批准哪些模式，而是工具提供的建议模式集合。https://opencode.ai/docs/permissions
- **默认不请求批准，权限完全交给可编程插件**（仅 Amp）：`tool.call` 返回 `allow` / `reject-and-continue` / `modify` / `synthesize` 四种语义，构成工具级策略接口。https://ampcode.com/docs/tools · https://ampcode.com/docs/customize/plugins
- **能力声明 ≠ 安全边界的明确表态**（仅 Factory）：文档明说 skills 的 `allowed-tools` **不可作为安全边界**，要强制工具访问须用带工具策略的 custom droid。https://docs.factory.ai/harness/skills
- **Auto-review 不是安全边界的免责声明**（仅 Cursor）：文档用独立小节声明。<https://cursor.com/docs/agent/security/run-modes>
- **三档名单的组织级不可削弱语义**（Factory）：组织级 deny 不能被用户的 Allow always 覆盖，提示会标注 `(organization policy)`。https://docs.factory.ai/autonomy-and-safety/sandbox

### 11.4 会话、回滚与并行

- **fork 与 resume 的语义区分**（4/9，最清晰的是 Claude Code 与 Factory）：Claude Code `--fork-session`/`/branch` 把历史**复制到新 session ID 而原会话不变**，resume 则在同 ID 下续写；Factory `--fork <id>` 复制成新副本再续跑。https://docs.claude.com/en/docs/claude-code/sessions · https://docs.factory.ai/droid-cli/cli-reference
- **rewind 的五种粒度动作**（仅 Claude Code）：Restore code and conversation / Restore conversation / Restore code / Summarize from here / Summarize up to here，并明确 rewind 覆盖不到 Bash 改动、子代理编辑、外部改动、回合中插入的消息、符号链接。https://docs.claude.com/en/docs/claude-code/checkpointing
- **checkpoint 会"重新提议原工具调用"**（仅 Gemini）：`/restore` 还原文件 + 恢复对话 + **把当时那个工具调用重新摆出来**，让你选择重跑、修改或忽略；并明确 rewind 只覆盖编辑类工具、不覆盖手动编辑与 shell 改动，**且能跨聊天压缩点工作**。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/checkpointing.md · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/rewind.md
- **checkpoint 捕获未被 git 跟踪的文件 + 跨编辑器会话持久 + 主动提示代价**（Cline）。https://docs.cline.bot/core-workflows/checkpoints
- **`preCompact` 暴露"将摘要多少条消息"与"是否首次压缩"**（仅 Cursor）：`messages_to_compact`、`is_first_compaction`，并诚实声明该 hook 不能阻止压缩。https://cursor.com/docs/hooks
- **子代理的嵌套深度是显式参数**（Claude Code 3 层 + `CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH`；OpenCode `subagent_depth` 默认 1、可 0/1/2；Gemini 与 Factory **明确禁止嵌套**）：这是一个真实的架构分歧点。https://docs.claude.com/en/docs/claude-code/sub-agents · https://opencode.ai/docs/config · https://docs.factory.ai/harness/subagents
- **子代理并发上限与槽位规则**（仅 Claude Code）：默认 20，`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可改，并说明 `/subtask` 的 fork 占槽但不被限、resume 不检查上限。https://docs.claude.com/en/docs/claude-code/sub-agents
- **子代理输出扫描（prompt-injection 形状检测）**（仅 Claude Code）：对最终报告插入反斜杠 + 命中指令形状时加标记行，且明确"不判断是否恶意、不替代权限检查"。https://docs.claude.com/en/docs/claude-code/sub-agents
- **子代理禁止提问**（仅 Factory）：`AskUser` 对子代理禁用、`Task` 对子代理不可用，遇阻塞就回报——把"子代理不能变成人机对话入口"写死。https://docs.factory.ai/harness/subagents
- **子代理模型暴露给 hook 以便做成本/策略拦截**（仅 Cursor）：`subagent_id`、`subagent_type`、`subagent_model`。https://cursor.com/docs/hooks
- **子代理工具隔离作为架构级特性 + 内联专属 MCP**（仅 Gemini）：明确"让 Gemini CLI 脱离单一全局工具注册表"，可在 agent 定义里用 `tools` 精确授权、并在 frontmatter 内联只属于该 agent 的 MCP servers。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md
- **内置子代理的设计动机被写出来**（仅 Cursor）：Explore / Bash / Browser 三个内置代理明确说明是"基于对触达上下文上限的 agent 对话的分析"而设计，并逐个解释为何该操作适合被隔离。https://cursor.com/docs/subagents
- **worker/validator 双角色 + 分别指定模型与推理档**（仅 Factory Mission Mode）。https://docs.factory.ai/droid-cli/cli-reference
- **远端执行作为一等模式**（Amp 的 `-ox` / `--executor runner:<id>` / `--attach`；Cursor 的 `/in-cloud`、`/autopilot`；Factory 的 droid-computers）：Amp 把"在服务器上跑"与"在你自己的 runner 上跑"都做成单 flag，且立刻返回线程 URL。https://ampcode.com/docs/cli/execute-mode · https://cursor.com/docs/subagents
- **线程跨端续接与分享可见性**（仅 Amp）：`amp threads continue T-…`、`--visibility unlisted`、`amp threads visibility private`、workspace feed 可按时间/状态/作者/项目过滤并搜索。https://ampcode.com/docs/threads
- **分布式协作（多人同一线程 + 语音视频）**（仅 Amp）：Multiplayer 与 Space 文档页。https://ampcode.com/docs/collaborate/multiplayer

### 11.5 记忆与规则

- **自动记忆（auto memory）机制**（仅 Claude Code）：Claude 自行把跨会话有用信息写成 `~/.claude/projects/<project>/memory/` 下的 `MEMORY.md` 索引 + 主题文件，记忆分 `user`/`feedback`/`project`/`reference` 四类（写进 frontmatter `type`）；启动加载 `MEMORY.md` 前 200 行或 25KB；接近上限时提醒精简、超限则写入成功但返回"重写索引"错误；主题文件按需读取；**机器本地、不跨机器同步**；写入时记 `modified` ISO 时间戳。https://docs.claude.com/en/docs/claude-code/memory
- **记忆生成的节流与卫生**（仅 Codex）：异步后台生成、等待会话空闲、跳过活跃/短命会话、字段级 secret 脱敏、按剩余限额百分比跳过（`memories.min_rate_limit_remaining_percent`）、外部上下文会话不参与生成（`disable_on_external_context`）、可分别指定抽取模型与合并模型；并明确"必需规则放 AGENTS.md，记忆只当辅助召回层"。https://learn.chatgpt.com/docs/customization/memories
- **记忆按归属路由到三个层级、且显式禁止跨层重复**（仅 Gemini）：共享项目指令 → 仓库 `GEMINI.md`、私有项目笔记 → 按项目的 private memory 目录、跨项目个人偏好 → 全局 `~/.gemini/GEMINI.md`；用 `write_file`/`replace` 直接编辑 Markdown，自动纳入层级上下文。与 Claude Code 的 auto memory（独立的 memory 目录 + 索引 + 主题文件）相比，Gemini 复用了同一套 GEMINI.md 层级，代价是记忆与规则文件共用一套加载/预算逻辑。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/tools/memory.md
- **规则文件的"惰性包含"由 frontmatter globs 驱动**（仅 Amp）：被 `@` 提及的文件带 `globs` 时，**只有 Amp 已读取匹配该 glob 的文件后才包含它**；globs 隐式加 `**/` 前缀，除非以 `../` 或 `./` 开头（相对被提及文件解析）。https://ampcode.com/docs/customize/agents-md
- **明确声明某类指引不适用于哪些 agent**（仅 Amp）：工作区级 Global AGENTS.md "不适用于子代理、Puck 或原始自定义 agent"，且"先工作区、后个人与仓库"的包含顺序被写死。https://ampcode.com/docs/customize/agents-md
- **规则体积的显式字符预算**（仅 Factory）：初始 AGENTS 风格指引 80,000 字符、动态 Read-path 指引 40,000 字符，并强调"是上限不是目标"。https://docs.factory.ai/harness/agents-md
- **规则文件的字节上限与截断语义**（Codex `project_doc_max_bytes` 默认 32 KiB，达到即停止追加；Claude Code CLAUDE.md 单文件 4 MiB 超出则整份跳过）。https://learn.chatgpt.com/docs/agent-configuration/agents-md · https://docs.claude.com/en/docs/claude-code/memory
- **规则引用可用远程 URL**（仅 OpenCode，5 秒超时）+ **AGENTS.md 的 `@file` 引用不被自动解析这一限制的明说**。https://opencode.ai/docs/rules
- **JIT 上下文文件**（仅 Gemini）：工具访问某文件/目录时，CLI 自动扫描该目录及向上到可信根的祖先中的 `GEMINI.md`，让细分指令只在需要时出现。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md
- **`/memory show` 打印拼接后的完整记忆**（仅 Gemini）：可直接核对究竟给了模型什么。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/gemini-md.md
- **"能力声明 vs 安全边界"与"兼容文件名不是建站清单"的诚实表态**（Factory）：后者指"不要每个兼容文件名都建，跨名重复规则只浪费上下文"。https://docs.factory.ai/harness/agents-md
- **官方背书的"方法论"式记忆**（仅 Cline Memory Bank）：以结构化 markdown 文件约定（`projectbrief.md` → `productContext`/`systemPatterns`/`techContext` → `activeContext`/`progress`）+ 自定义指令实现，并明确"让 Auto Compact 处理日常上下文管理，手工 update memory bank 留给重要检查点"。https://docs.cline.bot/best-practices/memory-bank

### 11.6 非交互、输出与退出码

- **退出码把输入错误与轮数超限单列**（仅 Gemini）：`0` 成功、`1` 一般错误/API 失败、**`42` 输入错误**、**`53` 超出轮数限制**。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/cli/headless.md
- **退出码规范 + fail-fast 不做部分修改的契约**（仅 Factory）：`0`/`1`/`2` 三值表；超出自主任级别的动作**立即停止、返回非零、不做任何部分修改**。https://docs.factory.ai/droid-exec/overview
- **stream-json 三类 assistant 事件的去重判据表**（仅 Cursor）：用 `timestamp_ms` 与 `model_call_id` 的有无区分"新文本 / 工具前缓冲 flush（重复）/ 回合末最终 flush（重复）"，并给出"只读 result 可跳过全部 assistant 事件"的建议。https://cursor.com/docs/cli/reference/output-format
- **非交互凭据会主动拒绝短命 token**（仅 Amp）：CLI 拒绝 `amp login` 存的 session token（一小时过期且无法从环境变量刷新），要求用 `sgamp_` 开头的 access token。https://ampcode.com/docs/cli/execute-mode
- **插件加载与回合启动的竞态有专门开关**（仅 Amp）：`--plugin-ready-timeout`（不带数字默认 10s，可指定，上限 300，`0` 关闭），避免 `agent.start`/`agent.end` 被跳过。https://ampcode.com/docs/cli/execute-mode
- **重定向 stdout 即自动进入非交互模式**（仅 Amp）：`echo "..." | amp > response.txt` 不需要显式 flag。https://ampcode.com/docs/cli/execute-mode
- **失败时不输出格式良好 JSON 的明确承诺**（仅 Cursor）：`json` 格式下失败即以非零码退出并写 stderr、**不发出任何格式良好的 JSON 对象**——让下游解析器不需要处理半成品。https://cursor.com/docs/cli/reference/output-format
- **CI 里的 flag/环境变量成对文档化**（Aider 每个脚本 flag 都标注对应环境变量；Codex 建议 `--json` 配 `--output-last-message` 分别拿进度与结论）。https://aider.chat/docs/scripting.html · https://learn.chatgpt.com/docs/developer-commands
- **非交互的失败语义进入权限模型**（Claude Code）：resume 一个已被 EndConversation 终止的会话会报错并以 1 退出，避免脚本把已结束的运行当成功。https://docs.claude.com/en/docs/claude-code/headless
- **把 HTTP API 而非 stdout 作为主集成面**（仅 OpenCode）：`serve` 提供带认证与事件流的完整 API（Sessions / Messages / Tools(Experimental) / LSP, Formatters & MCP / Events / Logging 等端点组）。https://opencode.ai/docs/server
- **底层 JSON-RPC 控制面**（仅 Factory）：`stream-jsonrpc` 双向、逐行请求/响应，把 Droid 当长驻子进程驱动；成熟度上官方另提供 TypeScript 与 Python SDK。https://docs.factory.ai/droid-exec/overview · https://docs.factory.ai/droid-cli/cli-reference

### 11.7 Hooks 与可观测

- **hook 事件数量与覆盖面**（Claude Code 约 36 个）：独有事件如 `PostToolBatch`（一批并行工具调用全部落定后）、`PreModelSwitch`/`PostModelSwitch`、`WorktreeCreate`/`WorktreeRemove`、`InstructionsLoaded`、`CwdChanged`、`DirectoryAdded`、`FileChanged`、`TeammateIdle`、`ConfigChange`、`MessageDisplay`、`Elicitation`/`ElicitationResult`。https://docs.claude.com/en/docs/claude-code/hooks
- **hook 覆盖到模型调用与工具选择层**（仅 Gemini）：`BeforeModel`（可改 prompt、**换模型、mock 响应**）、`AfterModel`（可过滤/脱敏）、`BeforeToolSelection`（**在 LLM 选工具之前过滤可用工具集**）。这是"能改模型行为本身"的 hook 层次，多数竞品只到工具前后。https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/hooks/index.md
- **hook 执行策略可配**（仅 Cline）：`mode`（blocking/async）、`timeoutMs`、`retries`、`retryDelayMs`、`failureMode`（`fail_open`/`fail_closed`）、`maxConcurrency`、`queueLimit`，并建议策略强制类 hook 用 `fail_closed`。https://docs.cline.bot/sdk/plugins
- **hook 的 matcher 支持矩阵 + 并发启动语义**（仅 Codex）：逐事件列出 matcher 过滤什么、哪些事件**不支持** matcher（`UserPromptSubmit`/`Stop`/`Interrupt`），并明确"同一事件的多个命令 hook 并发启动，一个 hook 无法阻止另一个启动"。https://learn.chatgpt.com/docs/hooks
- **hook 输入字段把"当前权限模式"传进来**（Codex 的 `permission_mode`；Amp 的 plugin ctx；Factory 的决策语义按事件区分）：Codex 明确 `permission_mode` 取值 `default`/`acceptEdits`/`plan`/`dontAsk`/`bypassPermissions`。https://learn.chatgpt.com/docs/hooks
- **hook 输出契约的逐事件例外表**（Claude Code 的 "exit code 2 behavior per event" 与 "decision control"）：并明确"exit 2 的阻塞 JSON 无法覆盖"、"`continue`/`stopReason`/`suppressOutput` 对 `PreToolUse` 不支持、传了会把该次 hook 标为失败"。https://docs.claude.com/en/docs/claude-code/hooks · https://learn.chatgpt.com/docs/hooks
- **hook 能驱动多轮并带防环兜底**（仅 Amp）：`agent.end` 返回 `continue` 可追加用户消息开新一轮，**Amp 在连续 5 次后停止链式**，插件可用 `maxContinuations` 提高。https://ampcode.com/docs/customize/plugins
- **cloud 环境不支持某 hook 的逐条原因说明**（仅 Cursor）：`sessionStart`/`sessionEnd`/`beforeMCPExecution`/`afterMCPExecution`/Tab hooks 各自给出为何推迟或不适用。https://cursor.com/docs/hooks
- **第三方 hook 事件名映射表**（仅 Cursor）：把别家事件名映射到自家事件名并标注支持情况。https://cursor.com/docs/reference/third-party-hooks
- **hook/插件的分发路径**（Claude Code 的 plugins 仅本地路径加载；Codex 的 plugin-bundled hooks + marketplace；Factory 的企业内部 marketplace；Amp 的 global workspace plugin 与 global plugins & skills；Cline 的 `--hooks-dir`/`CLINE_HOOKS_DIR`）。https://docs.claude.com/en/docs/claude-code/plugins · https://learn.chatgpt.com/docs/developer-commands · https://ampcode.com/docs/customize/global-plugins-and-skills
- **企业级 prompt 存储**（仅 Cline）：`enterprise-solutions/monitoring/prompt-storage`。https://docs.cline.bot/enterprise-solutions/monitoring/prompt-storage

### 11.8 值得单独标注的三条"产品立场型"差异

这三条不是功能多寡，而是**设计取向**上的分歧，做差距分析时最应先对齐：

1. **默认是否审批**。Amp 默认**不请求批准**（要控制就写插件）；Aider 默认**自动改文件并自动 git 提交**（靠 git 兜底）；其余七家默认最少也要审批文件修改或命令。见 11.3 与 11.4 相关条目。https://ampcode.com/docs/tools · https://aider.chat/docs/scripting.html
2. **上下文是否自动管理**。八家做自动压缩/摘要，Aider 明确拒绝（"只报告提供方的超限错误"）；Cline 额外披露非适配模型会回退到规则截断。https://aider.chat/docs/troubleshooting/token-limits.html · https://docs.cline.bot/features/auto-compact
3. **子代理能否嵌套**。Claude Code 默认 3 层、OpenCode 默认 1 层且可配；**Factory 与 Gemini 明确禁止**（Gemini 甚至声明"即使授予 `*` 通配符也看不到其它 agent"）；Cline 明确禁止子代理用 MCP/浏览器/嵌套。https://docs.claude.com/en/docs/claude-code/sub-agents · https://opencode.ai/docs/config · https://docs.factory.ai/harness/subagents · https://raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/core/subagents.md

---

## 附录：抓取范围与"未见文档"索引

### A.1 本文档中各产品"未见文档"的条目汇总
用于避免把"文档没写"误判为"产品没有"，也便于后续补充调研时优先复核：

- **Claude Code**：无重大缺口（上下文/工具/权限/沙箱/会话/子代理/记忆/MCP/非交互/hooks 十项均有文档）。
- **Codex CLI**：是否保留最近 N 轮；prompt cache 处理；`apply_patch` 的匹配算法与失败回退；Bash 输出截断/超时/后台任务；会话落盘格式与恢复语义；压缩后能否恢复；子代理嵌套限制；CLI 退出码（仅 `codex login status` 有说明）。
- **OpenCode**：压缩触发阈值；是否保留最近 N 轮；prompt cache；`edit` 的匹配算法与失败回退；bash 输出截断/超时/后台任务；OS 级沙箱；会话落盘格式与 fork/分支（snapshot 会话内回滚已有文档）；压缩后能否恢复；子代理隔离方式与结果回传形态；显式记忆工具；JSON 输出与退出码；调试能力；是否双向（作为 MCP server）。
- **Factory Droid**：是否保留最近 N 轮；prompt cache；`ApplyPatch`/`Edit` 的匹配算法与失败回退；bash 输出截断/超时/后台任务；会话落盘格式；压缩后能否恢复；显式记忆工具；是否双向（作为 MCP server）。
- **Gemini CLI**：是否保留最近 N 轮；`replace` 失败时的回退行为；会话历史落盘格式；部分实验特性（plan mode、subagents、remote agents 标 🔬，文档可能不完整）。
- **Cursor CLI**：压缩阈值配置；是否保留最近 N 轮；prompt cache；`edit`（writeToolCall）的匹配算法与失败回退；bash 输出截断/超时/后台任务；Read 工具的截断上限值；会话落盘格式；压缩后能否恢复；子代理嵌套；显式记忆工具；具体退出码取值表；是否双向（作为 MCP server）。
- **Cline**：Auto Compact 的触发阈值；是否保留最近 N 轮；编辑与命令工具的具体语义；bash 输出截断/超时/后台任务；`CLINE_SANDBOX` 的沙箱实现与策略语法（仅见变量名）；fork/分支；JSON 之外的输出格式；退出码；显式记忆工具；是否双向。
- **Aider**：是否保留最近 N 轮（立场上不存在）；Bash 工具；会话恢复；fork/分支；子代理（无，且无相关概念）；AGENTS.md/CLAUDE.md 式规则发现（改为手工 `--read`）；显式记忆工具；MCP；JSON 输出；退出码；hooks；是否双向。
- **Amp**：压缩阈值；是否保留最近 N 轮；`edit_file` 的匹配算法与失败回退；bash 输出截断/超时/后台任务；OS 级沙箱（以远端 orb / self-hosted orb 替代）；fork/分支；线程落盘格式；压缩后能否恢复；子代理嵌套；显式记忆工具；退出码；是否双向。

### A.2 抓取方式
- **Markdown 原生页**：Mintlify 系站点（`docs.claude.com`、`cursor.com/docs`、`docs.cline.bot`、`docs.factory.ai`、`ampcode.com/docs/markdown/…`、`opencode.ai/docs/…`）在页面 URL 后加 `.md`；OpenAI 文档站加 `.md`；Gemini CLI 取 `raw.githubusercontent.com/google-gemini/gemini-cli/main/docs/…`。
- **HTML 转文本**：Aider（`aider.chat`，mkdocs 风格，抓 `<article>` 后去标签）。
- **注意**：`docs.claude.com/en/api/agent-sdk/overview` 的 markdown 孪生位于 `code.claude.com/docs/en/agent-sdk/overview.md`；Codex 文档的 canonical Markdown 位于 `learn.chatgpt.com/docs/<slug>.md`。
