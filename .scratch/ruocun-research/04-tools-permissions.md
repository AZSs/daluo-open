# 04 · 工具 / 权限 / 沙箱

> 取证口径：若存路径相对 `/Users/zhangzhi/Documents/myproject/RuoCun`，大罗路径相对 `/Users/zhangzhi/Documents/myproject/daluo`。只读静态分析（未跑任何测试/构建）；「没做某行为」均指**本仓源码/文档内未找到**，不指运行时探测。

## 0. 一句话结论

**大罗在权限协议与沙箱执行两层明显更强**（结构化选项表 / 改后批准 / 会话授权账本 / 请求来源 / 事件级审计 / 多后端探针 + fail-closed），**若存在工具面宽度、危险命令覆盖、Windows 受管沙箱、Hook 事件面、裁决统计上更全**；差距性质以「缺能力 / 缺判据」为主，不是「实现糙」——两边都是精写实现，只是取舍不同。

## 1. 若存怎么做（证据）

### 1.1 工具面：宽、带快照与延迟加载

- 静态注册约 42 个内置工具：`createScheduleTools()` 4 个（`src/ruocun/tools/schedule_tool.py:25`）+ 31 个（`src/ruocun/agent/runtime.py:256-264`）+ web 2 个（`runtime.py:267-268`）+ 配置/技能/记忆/归档 5 个（`runtime.py:559-564`）；LSP 条件挂（`runtime.py:1491`），MCP 工具动态注册（`src/ruocun/mcp/mcp.py:472,524,561`）。
- 注册表可按「本次发给模型的工具清单」冻结 `ToolSnapshot` 供分叉使用（`src/ruocun/tools/registry.py:56-66`）；延迟工具在未激活前只发截断描述、参数 schema 置空（`registry.py:110-118`），由 `ToolSearch` 激活并回传完整参数（`registry.py:129-146`）；MCP 工具同样惰性激活、名字带 `mcp__` 前缀（`registry.py:84-100`）。
- 参数校验不只是报错：会尝试修补被截断的 JSON 并摘要（`registry.py:198-229`），缺必填参数时给「接受的参数表 + 最小调用示例」（`registry.py:174-184`）。
- 工具实现抽样：`read_file` 5MB 上限 + offset/limit + 图片 5MB（`src/ruocun/tools/read_file.py:52-60`）；`edit_file` 有相似字符诊断（`src/ruocun/tools/edit_file.py:38-60`）、读基线校验（`edit_file.py:89`）；`write_file` 强制先读（`src/ruocun/tools/write_file.py:33`）。

### 1.2 结果预算与工具审计

- 预算只有**单次调用上限**：spill 默认 16000 字符、头 9600 / 尾 6400 + 落盘指针（`src/ruocun/tools/spill.py:10-29`；`src/ruocun/tools/exec_shell.py:88-103`），后台输出 24000（`src/ruocun/agent/background_runtime.py:211`），grep 16000（`src/ruocun/tools/grep_files.py:68-70`）。**未找到按批/按轮聚合的预算层**（全仓 `16000/24000` 命中点均为单调用上限）。
- 逐工具审计：`tool_audit.py` 记 call/成功/耗时/参数（`src/ruocun/tools/tool_audit.py:15-27`），并有按工具的调用数/错误率/耗时统计类型（`tool_audit.py:29-40`）。

### 1.3 权限判定链（模式 × 规则 × 分类器）

- 四个模式 `default / auto / bypassPermissions / plan`（`src/ruocun/permissions/settings.py:12-14`），缺省 `auto`（`src/ruocun/permissions/runtime.py:316`）。
- `_base` 顺序：deny 规则 → 危险命令 ask → bypass 全放 → 敏感目标 ask → ask 规则 → allow 规则（auto 下过宽 allow 降 ask）→ 只读命令 allow → plan 只读判定 → auto 名单/编辑放行 → 默认 ask/allow（`src/ruocun/permissions/engine.py:72-103`）。`decide()` 在 auto 下还有一层二次放行（`engine.py:106-114`）。
- 规则语法 `Tool(specifier)`，Bash 支持 `:*` 前缀、`xargs` 同形、glob；WebFetch 支持 `domain:`（`src/ruocun/permissions/rules.py:39-102`）。Bash 多段命令逐段判、段内任一 deny 即整条拒（`rules.py:151-166`）；复杂语法交给 AST 解析，解析判 `too-complex` 时**即使 auto 也 ask**（`rules.py:178-193`）。
- Bash 文本预处理：剥安全 env / 包装器（`src/ruocun/permissions/bash_preprocess.py:7-78`），deny 侧剥掉全部前置 env 赋值。
- 敏感面：源/写敏感正则（`.ssh`/`id_rsa`/`.aws`/`.npmrc`/`/etc/...`）（`engine.py:27-28`），敏感目标在写/执行路径升 ask（`engine.py:54-62`）。
- `auto` 模式**装配了分类器时**先分类、分类器不放行再转人工（`src/ruocun/permissions/gate.py:99-120`）；分类器两阶段（64 → 4096 token）且只认 `<block>` 明确放行（`src/ruocun/permissions/classifier.py:140-153`）。连续/累计拒绝熔断 3 / 20，30 分钟重置，触发后强制人工（`gate.py:49-66`）。

### 1.4 危险命令与「过宽 allow 规则」

- 危险模式 20+ 条且**每条返回中文理由**：rm 递归删根、写裸盘、mkfs、chmod/chown 递归、/etc 覆盖、truncate、shred、find -delete/-exec rm、git push --force / reset --hard / clean -fdx、kill -1、killall、pkill -9、sudo、eval、curl|sh、fork bomb（`src/ruocun/permissions/bash_safety.py:21-79`）。
- 只读命令判定用白名单 + 拒绝重定向/替换/后台（`bash_safety.py:82-102`）。
- **过宽 Bash allow 规则**（`*`、`python`、`node`、`bash`、`npm run`、`sudo` 等）被识别出来，在 auto 下把「规则放行」降级成 ask（`src/ruocun/permissions/dangerous_patterns.py:5-12`；调用点 `engine.py:84-91`、`88-90`）。
- **不可逆操作的执行前兜底**：Bash 命令里出现 db 后缀文件时，执行前自动复制同名 `*.ruocun-backup`、并把备份位置写进工具结果（`src/ruocun/tools/exec_shell.py:48-75,162-163,209-210`）；备份写入同样受沙箱路径策略约束（`:57-60`）。

### 1.5 审批通道：布尔 + 一次性/始终，无「仅本会话」

- 终端通道 `y`/`a`/`n`；`dangerous` 或 `noPersist` 只能「仅本次」（`src/ruocun/approval/stdin_prompt.py:10-25`）；TUI 模态同为 y/n/a（`src/ruocun/tui/app/modals.py:86-91`），broker 只回 `always/once/deny`（`src/ruocun/agent/input_broker.py:1098`）。
- 类型里存在 `session`（`src/ruocun/approval/types.py:8`），`gate` 也处理它（`src/ruocun/permissions/gate.py:124`），但**三条审批通道都不产出 `session`**（上列三处；`runtime.py:2302` 的 `session` 是 `/session` 命令）⇒ 会话级授权是「有分支、无生产者」。
- `always` 会写成项目本地规则（`gate.py:126-129` → `permissions/runtime.py:339-340` 写 `.ruocun/settings.local.json`）。
- 审批请求自带 `sensitive / dangerous / noPersist` 标记（`approval/types.py:16-25`），供通道降级选项（`stdin_prompt.py:17-18`）。

### 1.6 裁决审计

- 每次裁决写 `perm-trace.jsonl`（工具/能力/模式/决定/来源 rule|classifier|human）（`src/ruocun/permissions/perm_audit.py:30-47`），并按**询问率**排序输出建议（`perm_audit.py:56-99`）；写/执行另记工作区 `audit.log`（`src/ruocun/permissions/audit.py:13-25`，调用点 `permissions/runtime.py:415-426`）。

### 1.7 沙箱：默认关，Windows 走受管外部 CLI

- **默认不开**：仅 `RUOCUN_SANDBOX=1` 生效（`src/ruocun/platform/sandbox_policy.py:64`；`src/ruocun/platform/sandbox.py:35`）。
- Windows 用固定版本 Codex CLI 的 MXC 子命令，校验 `codex.exe` SHA256，缺失/摘要不符/宿主 MXC 不可用即失败（`docs/windows-sandbox.md:5-13`）；mac seatbelt 用「`deny file-write*` + allow workspace/tmp/dev」白名单式写法（`platform/sandbox.py:47-56`），linux bwrap 只读绑根 + bind cwd（`platform/sandbox.py:58-77`）；禁网需 `RUOCUN_SANDBOX_NO_NET=1`（`platform/sandbox.py:38,60`；`docs/windows-sandbox.md:17`）。
- 沙箱准备失败**拒绝执行**（`SandboxUnavailable`，`platform/sandbox.py:87-113`）；受保护根优先于可写根（`sandbox_policy.py:45-59`）；路径必须规范化绝对路径（`sandbox_policy.py:20-26`）。
- 额外可写目录要用户逐次批准、绑定该次执行计划（`permissions/runtime.py:511-559`；`tools/sandbox.py:15-34`）；模型可见 `dangerouslyDisableSandbox`，Windows 开启沙箱时禁止整次绕过（`tools/exec_shell.py:106-111,148-155,245`）。

### 1.8 Hooks 与批执行

- Hook 事件 PreToolUse / PostToolUse / UserPromptSubmit / SessionStart / SessionEnd（`src/ruocun/hooks/hooks.py:152,176`），可回 `deny/ask/allow` + `updatedInput` + `additionalContext`（`hooks.py:55-62,85-112`）；先落 intent 再执行、结果带回执 digest 防重放（`src/ruocun/hooks/journal.py:42-74`）。
- 批执行：只读并行（并发 8）、有持久副作用/Hook 的调用串行、执行失败设屏障跳过后续副作用（`src/ruocun/tools/tool_batch.py:27-32,343-364`）；先登记 intent 再进 handler（`tool_batch.py:223-230`），Hook 决定先于审批合并（`tool_batch.py:162-197,338-341`）。

## 2. 大罗怎么做（证据）

### 2.1 工具面与元数据

- 内核装配 = `daluoTools` 9 个（`packages/core/src/agent/tools/index.ts:17`）+ 会话检索/提交/结构图 3 个（`packages/core/src/agent/assembly.ts:91-101`），再加 LSP/MCP 注入（`assembly.ts:86-94`）；runner 另注册子代理 / 工作流 / 任务查询 / 待办 / 计划模式 / 目标 / 工作目录等约 10 个（`packages/core/src/agent/runner.ts:746-1016`）。Agent Teams 13 个工具已拆到 `@daluo/team`（`packages/core/src/agent/tools/names.ts:51-53` 注释）。
- Tool 元数据声明式：`readOnly` 必填，`pathScoped/shell/fileAccess/ownershipScoped/provenanceScoped/toolCallScoped/cwdScoped`（`packages/core/src/agent/tool.ts:10-90`）；模型面只投影 name/description/parameters（`packages/core/src/agent/tool-registry.ts:78-84`），参数 schema 是喂 LLM 与 dispatch 校验的**同一份**源（`packages/core/src/agent/tool-schema.ts:1-41`）。
- 注册表是 prototype 链（父/子层 nearest-wins、`restrict` 过滤），不是 DI 分发器（`tool-registry.ts:16-99`）。

### 2.2 结果预算：A 级 + B 级 + 落盘指纹

- 单结果缺省 50k、全局上限环境变量、每批 200k、stub 预览 2KB（`packages/core/src/agent/tool-result-budget.ts:21-27`）；`DALUO_TOOL_RESULT_MAX_CHARS` 解析坏值 fail loud（`:90-98`）；read 声明 Infinity 例外（`:272-276`）。
- 超限落盘为 `<callId>.txt` + persisted-output stub，并写 `sha256/bytes/lines` 侧车（`:205-226,283-295`）；落盘失败退内联省略且标不可再压，绝不留全量原文（`:291-295,330-334`）；中段截断按码点、切行边界（`:148-175`）；空结果补占位防协议事故（`:43-65`）。

### 2.3 权限策略链

- 三档 profile `read-only / workspace / danger-full`，缺省 `danger-full`（`packages/core/src/agent/policy.ts:20`；`packages/cli/src/cli-shared.ts:91-94`）。
- plan 模式是独立只读护栏：外部访问工具一律 deny、只读工具放行、shell 有沙箱→只读档放行 / 无后端→ask（`policy.ts:445-517`）；唯一写例外是 `<cwd>/.daluo/plans/*.md`（`policy.ts:165-171,514-516`）。
- bash 门顺序：禁命令子串（`policy.ts:522-526`）→ 逃逸检测（`policy.ts:530-536`）→ 凭据短名单 deny（`policy.ts:545-549`）→ bash 规则 DSL 逐段/逐层/递归、deny 优先（`policy.ts:553-566,320-344`）→ ask 规则 → 档位 gate（`policy.ts:574-598`）。
- 危险命令缺省只有 4 条字符串（`mkfs` / `dd if=` / `shutdown` / fork 炸弹）+ 2 条 program 规则（`policy.ts:95-112`）；只读白名单 9 个程序（`policy.ts:115`，用户可追加 `:131-135`）；危险参数表目前只有 `rg --pre` 与 `tail -f/-F/--follow`（`packages/core/src/agent/unsafe-flags.ts:33-58`）。
- bash 结构分析（段/去壳/内层命令/提权）在本仓**明确声明不是安全边界**（`packages/core/src/agent/bash-command-scan.ts:18-20`）；逃逸判不了 → ask（`policy.ts:534-536`）。
- **spec 与实现不一致（点出）**：`spec/tools.md:5` 的状态行仍写「真实执行不沙箱（用户拍板 v1）」，而实际缺省挂 OS 沙箱（`packages/core/src/plugin/builtins.ts:144`；`spec/sandbox.md:3` 已 accepted）⇒ 该行是过时状态行，建议改成「沙箱见 spec/sandbox.md」。

### 2.4 结构化 ask 协议（本维度大罗最强的一块）

- 选项由**请求方**投影：`allow-once / allow-session / allow-persist / modify / deny`，`critical` 砍 `allow-session`（`packages/core/src/agent/permission-options.ts:98-131`）；未知 `optionId` 不猜、按拒收尾（`:162-176`）。
- ask 唯一收口：选项补齐、改后批准必须**重过 policy + schema**、上限 3 轮、与 run 中止赛跑（`packages/core/src/agent/permission-ask-flow.ts:28,58-176`）；无任何通道 → fail-safe deny 且不写事件（`:83-85`）。
- 会话授予走 S-01 账本（三态 allow/deny/`null` 清除、两作用域、来源、可枚举/可撤销）（`packages/core/src/authorization/session-grants.ts:14-80`）。
- 请求自带来源 `origin`（子代理 / workflow node / 团队成员）+ `parentToolCallId`（`spec/permission-provenance.md:52-77`；接线 `permission-ask-flow.ts:131-133`）。
- 审批是**事件真相**：`ask/requested` + `ask/answered`，超时/中止分别以 `reason:'timeout'/'abandoned'` 收口（`packages/core/src/session/ask-channel.ts:9,132-172`）。
- 用户规则表 `permission.rules`：deny 优先、判不准不命中、可带自证样例 `match/notMatch`（`packages/core/src/agent/permission-rules.ts:1-66`）；allow 只挂在 `问()` 收口，撬不动任何 deny 硬墙（`policy.ts:393-412`）。

### 2.5 拒绝熔断与 Guardian

- 拒绝计数：连续 3 / 累计 20 → 给模型的纠正提醒（`packages/core/src/agent/denial.ts:41-45,60-105`；`session/scheduler/steps/denial-guard.ts:50-68`），完成门也读它（`steps/completion-guard.ts:564-567`）。
- Guardian LLM 审查：`approve/deny/review` 闭集 + 断路器 fail-closed（`packages/core/src/agent/guardian.ts:21-33,31-62`），CLI 缺省挂（`packages/cli/src/cli-shared.ts:570-580`），有 `review` 时问人、无通道则 error（`guardian.ts:253-276`）。

### 2.6 沙箱：缺省开、多后端、探针、fail-closed

- 平台链 `darwin:[seatbelt] / linux:[bwrap,unshare] / win32:[]`（`packages/core/src/agent/tools/sandbox.ts:41-45`），enforcement 如实标 `partial/full`（`:47-58`）；探针实测后选举，全失败 → `backend:'none'`（`:431-466`）。
- `DALUO_REQUIRE_SANDBOX=1` 时无沙箱即**拒绝执行**（fail-closed，`:686-694`；接入 `agent/tools/bash.ts:89,110`）。
- seatbelt 注入前校验路径（防 SBPL 注入，fail loud，`sandbox.ts:545-553`）与符号链接解析（`sandbox.ts:537-543`）；workspace 写放行必须写在 deny 之后（后写覆盖，`spec/sandbox.md:44-54`）。
- 子进程环境脱敏：名字命中 `*KEY*/*SECRET*/*TOKEN*/*PASSWORD*` 的变量不进子进程（`packages/core/src/agent/env-scrub.ts:20-26,62-92`），显式放行走授权账本/环境变量逃生门（`:40-58`）。
- plan/只读档把「不许写」交给 OS 强制，而不是命令级白名单（`policy.ts:497-507`）；沙箱请求了但无后端时，ask 文案明说「批准后将以**无约束**方式执行」并升一档风险（`policy.ts:194-199,245-249,420-423`）。
- 沙箱参数由装配注入、不进模型可见 parameters，也没有模型可填的「关闭沙箱」参数（`spec/tools.md:73`；全仓 grep `dangerouslyDisable` 无命中）。

### 2.7 决策点（架构层）

- 三阶段 waterfall：`tools/pre-execute`（policy，同步）/ `tools/execute`（Guardian 等 async around）/ `tools/post-execute`（后置诊断），全部经 `@daluo/cordis` 原生事件（`packages/core/src/hooks/decision-points.ts:1-140`）。外部命令 Hook 排在水位线最前、可改 input，再进 policy（`decision-points.ts:108-121`）。

## 3. 对照表

| 关注点 | 若存 | 大罗 | 判定 |
|---|---|---|---|
| 工具面宽度 | ~42 内置 + MCP 动态（runtime.py:256-268；mcp.py:472） | 内核约 22 + MCP/LSP + team 13（tools/index.ts:17；runner.ts:746-1016） | 若存优（数量与任务编排面） |
| 工具元数据/模型投影 | 有 snapshot/延迟加载/双语描述（registry.py:56-118） | 元数据声明式、模型面严格三字段（tool.ts:10-90；tool-registry.ts:78-84） | 大罗优（结构性） |
| 参数校验提示 | 截断 JSON 修补 + 最小示例（registry.py:174-229） | zod 单源校验，错误直接回模型（tool-schema.ts:29-41） | 若存优（提示质量） |
| 结果预算 | 单调用 16k/24k，无批聚合（spill.py:10；grep_files.py:68） | A 50k + B 200k + 落盘指纹 + 旋钮（tool-result-budget.ts:21-27,205-226） | 大罗优 |
| 读写文件门 | 先读后写 + 读基线 + 相似字符诊断（write_file.py:33；edit_file.py:38-60,89） | 文件门在 dispatch（read 去重/read-first/防陈旧）（tool.ts:fileAccess；tool-dispatch.ts:298-315） | 打平（大罗集中、若存提示更细） |
| 不可逆操作兜底 | Bash 执行前自动备份 db 文件并告知路径（exec_shell.py:48-75） | 只在 write/edit/multiedit 前拍快照，不覆盖 bash（mutation-checkpoint.ts:1-30；tool-dispatch.ts:514-519） | 形态不同（互补，大罗缺 bash 面） |
| 权限档位 | default/auto/bypass/plan（settings.py:12-14） | read-only/workspace/danger-full + plan（policy.ts:20,445） | 形态不同（大罗按 profile 建模更正交） |
| 规则表达力 | Tool(specifier) + glob + `:*` + domain（rules.py:39-102） | permission.rules 两态 + bash token 前缀 + 自证样例（permission-rules.ts:1-66） | 大罗优（deny 优先 + 可自证） |
| 危险命令覆盖 | 20+ 条模式、每条带理由（bash_safety.py:21-79） | 4 条字符串 + 2 条 program 规则（policy.ts:95-112） | **若存明显优** |
| 过宽 allow 规则 | 识别并降 ask（dangerous_patterns.py:5-12；engine.py:84-91） | 允许宽前缀（头注提醒用户「自己清楚」，permission-rules.ts:45-46） | 若存优（判据） |
| 判不准的 bash | AST `too-complex` → ask（rules.py:188-191） | 结构扫描声明非边界，danger-full 下歧义命令可放行（bash-command-scan.ts:18-20；policy.ts:578-598） | 若存优（保守） |
| 敏感/凭据门 | 源/写敏感正则 + ask（engine.py:27-28,54-62） | 凭据短名单跨根读 deny + 逐段 argv 判（policy.ts:259-305,545-549） | 打平（大罗更硬，若存更宽） |
| LLM 参与审批 | auto 模式分类器**代替人工放行**（gate.py:99-120；classifier.py:140-153） | Guardian **审查高风险**、不代替 policy（guardian.ts:21-33） | 形态不同（大罗把 LLM 放在确定性策略之后） |
| 审批选项 | y/n/a 布尔（stdin_prompt.py:10-25；modals.py:86-91） | 五个结构化选项 + 改后批准 + 写设置（permission-options.ts:98-131） | **大罗明显优** |
| 会话级授权 | 类型有、通道无生产者（types.py:8；gate.py:124） | allow-session 真写账本、可枚举可撤销（session-grants.ts:14-80） | 大罗优 |
| 请求来源/审计 | perm-trace.jsonl 记来源 + 询问率汇总（perm_audit.py:30-47,56-99） | ask/requested/answered 进事件日志 + origin + 账本（ask-channel.ts:132-172） | 形态不同（大罗可重放，若存有统计面） |
| 拒绝熔断 | 分类器 3/20 熔断→强制人工（gate.py:49-66） | 3/20 → 模型纠正提醒（denial.ts:41-45） | 若存对「人」更硬，大罗对「模型」更细 |
| 沙箱缺省 | 默认关，需 env 开（sandbox_policy.py:64） | 真实会话缺省带 OS 沙箱（plugin/builtins.ts:144） | 大罗优（更安全缺省） |
| 沙箱后端/诚实度 | Windows MXC + mac/linux 原生（docs/windows-sandbox.md:5-13） | 三平台链 + 探针 + enforcement 标注 + REQUIRE 门（sandbox.ts:41-58,686-694） | 大罗优（工程化），若存优在 Windows 面 |
| Hook 事件面 | 5 类 + journal 回执（hooks.py:176；journal.py:42-74） | Pre/PostToolUse 外部 hooks + 内部决策点（decision-points.ts:108-140） | 若存优（事件面） |
| 环境变量脱敏 | 未找到子进程 env 脱敏层 | scrubbedParentEnv + 授权放行源（env-scrub.ts:20-92） | 大罗优 |

## 4. 大罗该学的（按优先级）

### P0 · 危险命令模式覆盖（安全缺口，最便宜的一块）

- **学什么**：把「危险命令」做成**带理由的模式表**（若存 20+ 条：rm 递归、dd 写裸盘、mkfs、chmod/chown 递归、/etc 覆盖、truncate、shred、find -delete、git push -f/reset --hard/clean -fdx、kill -1、killall、sudo、eval、curl|sh、fork bomb，`src/ruocun/permissions/bash_safety.py:21-79`），而不是只有 4 条字符串（`packages/core/src/agent/policy.ts:95-112`）。
- **落点**：`packages/core/src/agent/policy.ts` 的 `DEFAULT_FORBIDDEN` / `DEFAULT_FORBIDDEN_RULES` 区域 + `spec/policy.md`；每条返回中文理由进 deny/ask 文案。
- **可验证判据**：表内每条至少 1 个正例（命中 deny）与 1 个反例（不误伤）的 vitest；再断言 deny 文案包含该条理由字符串。

### P0 · Windows 沙箱缺口要在运行时可见，且学它的依赖校验判据

- **学什么**：若存把 Windows 沙箱做成「固定版本 + SHA256 校验 + 缺失即失败」的显式依赖（`docs/windows-sandbox.md:5-13`）——**学判据不学依赖**：大罗 `win32` 是空链（`sandbox.ts:44`），目前只在 spec 里记缺口（`spec/sandbox.md:142-148`）。
- **落点**：`packages/core/src/agent/tools/sandbox.ts` 的 `SANDBOX_CHAINS` + `spec/sandbox.md`；产品入口在 win32 下给出可见告警（或把 `DALUO_REQUIRE_SANDBOX` 做成产品缺省）。
- **可验证判据**：win32 下 `sandboxAvailability()` 返回 `backend:'none'` 且 ask 文案含「无 OS 隔离」；REQUIRE=1 时 bash 拒绝执行的用例。

### P1 · 过宽 allow 规则的降级判据

- **学什么**：若存识别 `Bash(*)/Bash(python:*)/Bash(bash:*)` 这类覆盖整类解释器/包装器的 allow 规则，在自动档降为 ask（`dangerous_patterns.py:5-12` + `engine.py:84-91`）。大罗现在把「宽前缀 = 永久免问」写在头注里交给人自觉（`permission-rules.ts:45-46`）。
- **落点**：`packages/core/src/agent/permission-rules.ts`（规则宽度校验）+ `policy.ts` 的 `问()` allow 分支。
- **可验证判据**：写 `{action:'allow', tool:'bash'}`（无 prefix）时，一条本应 ask 的用例**仍是 ask**（变异：去掉宽度校验则该用例变绿=放行，即测试红）。

### P1 · Hook 事件面 + 幂等回执

- **学什么**：若存的 5 类 hook（含 SessionStart/SessionEnd/UserPromptSubmit）与「先 intent、结果带回执 digest」的防重放（`hooks.py:176`；`journal.py:42-74`）。
- **落点**：`packages/core/src/hooks/external.ts` + `spec/external-hooks.md`。
- **可验证判据**：同一 run 重放（恢复）后 Hook 外部副作用只发生一次；SessionStart 事件能触发一次且可审计。

### P1 · 权限裁决统计（把询问率变成可行动信息）

- **学什么**：若存按工具统计 allow/deny/ask-approved/ask-denied 并输出**询问率排序**（`perm_audit.py:56-99`）：询问率高 = 该加 allow 规则。
- **落点**：从事件日志派生（新 CLI 命令，如 `daluo auth stats`）+ `packages/core/src/authorization/ledger.ts` 的视图。
- **可验证判据**：给定一条含 5 次 ask/1 次 deny 的会话日志，命令输出该工具的询问率与计数（纯派生、可重放）。

### P1 · bash 破坏性操作的执行前快照/备份

- **学什么**：若存在 bash 执行前对「命令里出现的 db 文件」做自动备份（`src/ruocun/tools/exec_shell.py:48-75`），并有「备份不自动清理（无法确认同名文件归属）」的诚实边界（`exec_shell.py:78-84`）。大罗快照只覆盖 write/edit/multiedit（`packages/core/src/workspace/mutation-checkpoint.ts:1-30`；接入 `agent/tool-dispatch.ts:514-519`），bash 破坏性命令不在内。
- **落点**：`packages/core/src/workspace/mutation-checkpoint.ts`（或在 bash 执行前后加同款判据）+ `spec/sandbox.md` / `spec/result-budget.md` 之外的独立小 spec。
- **可验证判据**：一条 `sqlite3 db.sqlite 'delete ...'` 的 bash 调用后，备份文件存在且工具结果点名备份路径；备份失败时**出声**不静默。

### P2 · 工具面补编排类能力

- **学什么**：若存的定时任务（`schedule_tool.py:25`）、工作树 enter/exit、monitor、notify、`message_parent` 等「长任务/多会话」工具面（`runtime.py:256-264`）。
- **落点**：`packages/core/src/agent/tools/` + `packages/core/src/agent/assembly.ts`（或拆能力包，照 LSP/MCP 的注入面做法）。
- **可验证判据**：装配后 `spec/tools.md` 的工具表与 `assembleTools` 实际注册集合一致（结构性闸，防 spec 漂移）。

## 5. 大罗不该学的 / 口径不同（附理由）

1. **把 LLM 分类器当缺省放行器**：若存 `auto` 缺省（`permissions/runtime.py:316`）先让分类器放行副作用操作（`gate.py:99-120`）。大罗的红线是确定性 policy 先行、LLM 只做审查（`policy.ts` 硬墙 + `guardian.ts`），把「批不批」交给同一模型会削弱可解释性。
2. **`session` 只在类型里**：若存 `session` 有分支没生产者（`types.py:8` vs 三条通道），大罗别回退成「布尔 + 未接通档」；现有 allow-session 已真写账本。
3. **单次调用 16k 硬预算、无批聚合**（`spill.py:10`）：大罗 A+B 预算 + 落盘 stub + 指纹更完整，不要为对齐而削。
4. **把第三方固定版本 CLI 当沙箱底座**（`docs/windows-sandbox.md:7-10`）：那是若存「Windows-only wheel + 可接受外部二进制」的产品形态；大罗要学的是「摘要校验 + 缺失即失败」判据，不是引一个外部依赖当沙箱（红线：参考不是依赖）。
5. **plan 模式一刀切拒 shell**：若存 plan 下 Bash 一律 deny（`permissions/runtime.py:207-208`；`permissions/engine.py:95-96`），大罗把「不许写」交给 OS 只读档、只读探索仍可跑命令（`policy.ts:497-507`）——后者是更强取舍，别为对齐退回一刀切。
6. **TUI 模态式审批（y/n/a）**：`modals.py:86-91` 是人机交互形态，大罗的协议化选项表（HTTP/UI 共用）适用面更广，不要为「像若存」把协议收窄成布尔。

## 6. 未核实清单

- **若存 `session` 是否还有别的生产者**：已读三条通道（`stdin_prompt.py`、`input_broker.py:1098`、`modals.py:86-91`），但 `managed_deck` 的 `deck.approve` 实现未读全 ⇒ 不能断言「全仓无 session 生产者」。
- **若存 bash AST 解析器质量**：只读了 `rules.py:178-193` 的调用面，`permissions/bash/` 下 `parser.py`/`bash_ast.py` 的实现未读 ⇒ 「too-complex 判定是否可靠」未核实。
- **大罗外部 hooks 是否也有幂等回执**：只读了 `decision-points.ts:108-140` 与 `hooks/external.ts` 的调用面，未读其落盘/回放实现 ⇒ 「大罗 hook 重放会不会二次副作用」未核实。
- **大罗 MCP 工具是否带 `meta`（policy 能否按能力门控）**：未读 `mcp/assembly.ts` 的 Tool 构造 ⇒ 未核实。
- **大罗 win32 是否真有未记录的后端**：只据 `sandbox.ts:33-45` 的注释与 `SANDBOX_CHAINS` 空链判断，未在 Windows 真跑 ⇒ 静态结论。
- **若存分类器在 run/headless 入口是否 bind**：只在 TUI/broker 装配路径读到 `bindClassifier`（`agent/runtime.py:1535`），headless 分支未核 ⇒ 「非交互默认是否也走分类器」未核实。
- **双方沙箱的真实强制边界**未验证（未跑 `sandbox-exec`/`bwrap`）；本报告只引用各自源码与 spec 的**声明**。

> 一句话可借鉴项：P0 补宽危险命令模式表（每条带理由）；P0 win32 沙箱缺口运行时可见 + 依赖摘要校验判据；P1 过宽 allow 规则降 ask；P1 Hook 加 SessionStart/End 与幂等回执；P1 bash 破坏性操作前快照/备份；P2 补定时/工作树/通知工具面。
