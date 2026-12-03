# 真实工具集 v1（bash / read / write）

> 状态：**accepted（已实现，typecheck 0 错 + 工具单测 11 用例全绿）**。让 agent 能真实做事的最小工具集（tech-stack 定案：最小集起步，按需长）。
> **工具放 core 内 `packages/core/src/agent/tools/`，与核心同仓同版、不独立发版**——发版考量：工具与核心当前强耦合（Tool 接口/契约/循环互相拉扯），独立包发版协调成本 > 收益；等接口稳定、确有第三方自写工具/产品选装工具集需求时再评估拆包（届时 Tool 接口已在 core 稳定，拆是顺手）。
> **执行隔离（2026-11-19 补正）**：v1 时「真实执行不沙箱、凭 env key 授权」；现缺省已挂 OS 沙箱（`spec/sandbox.md`），
> 权限策略走 before/tool 决策点（`spec/policy.md`）。两层的边界：policy 判「允许与否」，sandbox 管「执行怎么受限」。

## Problem Statement

AgentRunner 目前只会纯文本对话——LLM 说要"读文件"但没有真工具去读。需要真实工具（bash 子进程 / read / write 文件系统），让 agent 能改变现实。tech-stack 定案最小集：bash/read/write。

## Solution

core 内 `agent/tools/`：Tool 接口 + 三个真实工具。工具执行真实子进程/文件系统，失败返回结构化 error（不 throw——工具错误是结果的一部分，回给 LLM 让它决定）。

### 领域语言

**Tool**：一个可被 LLM 调用的具名能力，声明式描述（name + description + JSON schema 参数），执行器真实做事。
_Avoid_: 把工具参数校验放执行器里（用 schema 声明，LLM 按 schema 生成）。

## User Stories

1. 作为 agent，我想调 `read(path)` 读文件内容，以便看到代码再决策。
2. 作为 agent，我想调 `write(path, content)` 写文件，以便产出代码/文本。
3. 作为 agent，我想调 `bash(command)` 跑命令（读 stdout/stderr/exit code），以便执行/验证。
4. 作为核心，我想每个工具带 JSON schema 参数声明，以便喂给 LLM 的 tools 参数。
5. 作为核心，我想工具失败返回结构化结果而非 throw，以便 LLM 能看错误继续（工具错误是输入不是崩溃）。

## Implementation Decisions

### 1. Tool 接口（core 内，`agent/tool.ts`）

```ts
export interface Tool {
  name: string
  description: string
  /** 参数 JSON schema（OpenAI tools 格式 parameters 部分，喂 LLM 用）。 */
  parameters: Record<string, unknown>
  /** 执行；成功 {kind:'success',output}，失败 {kind:'error',message}。 */
  run(input: Record<string, unknown>): Promise<ToolOutcome>
}

/** 工具执行结果（区别于 schema.ts 的 ToolResult——那是 tool/result 事件类型，命名避开歧义）。 */
export type ToolOutcome =
  | { kind: 'success'; output: unknown }
  | { kind: 'error'; message: string }
```

- Tool 接口在 core（tool-dispatch step 要调用/注册工具）——**核心定义抽象，不反向依赖实现**。
- **文件状态门（演进，spec/refactor-plan 回炉2 地基 + `agent/file-gate.ts`）**：dispatch 层统一文件门（readSet + fileState run 态）——
  **read 去重**（同 offset/limit + 文件未变 + 非 dirty → 返回「内容未变」stub 引用上文，对齐上游 file_unchanged）；
  **write 覆盖已存在文件须先 read**（新文件直接写）；**edit/write 防陈旧**（读后 mtime 变 → 拒，对齐上游 code3/7）。
  我方 write/edit 成功更新 stamp + dirty（去重失效、链式 edit 可续）。工具 run 不再自判 read-first（门在 dispatch）。
- **「必须是普通文件」判据（2026-09-14 加，有实测复现）**：门里对**已存在**的路径要求 `stat().isFile()`，
  目录 / **FIFO** / 设备等特殊文件一律 `deny`（read/write/edit 三态都拒）。
  **为什么**：`fs/promises` 的 read/write **不认 AbortSignal**，对 FIFO 这类特殊文件会**永久阻塞**——
  读（无写端）与写（无读端）都实测阻塞，`readFile`/`writeFile` 3–4s 探针均未返回（`spec/compat-guards.md` §3）。
  在 `Tool.timeoutMs`（dispatch 级截止）就位后，阻塞不会拖死**主循环**，但仍有两处代价：
  ①要等满 30s 才报错（用户等一个本可立刻判定的错）；②那次悬空读**拖住进程退出**
  （真跑实测：探针脚本不显式 `process.exit` 就永不退出）——故在门前**快速拒绝**，超时只作未知形态的兜底。
  新文件（不存在）不受影响：write 仍可直接创建。
- **结果预算声明（演进，spec/result-budget.md）**：`Tool` 增可选 `maxResultSizeChars`（字符）——dispatch 层统一字符预算（A 级单结果 + B 级每批聚合），超限额落盘 `tool-results/` + persisted-output stub（模型可 read 续读完整）；缺省 50k、声明更小取 min、**Infinity = 永不落盘**（read，自身语义护栏限尺寸）。执行旋钮，不喂 LLM。工具不再各自截断（bash capOutput 贴片已移除）。
- 三工具实现同放 `core/src/agent/tools/`，同仓同版。

### 2. 三工具（`core/src/agent/tools/`）

- `open_file(path, line?)`：**只发一条界面请求**（右栏预览 / TUI 预览面），不读文件内容；路径须在工作区内且是
  普通文件，没有 UI 订阅者（SDK/headless）时返回可读错误。看内容仍用 `read`（见 `spec/open-file-request.md`）。
- `read(path)`：fs.readFile utf8。EACCES/ENOENT → error result。
- `write(path, content)`：fs.writeFile（mkdir 父目录 recursive）。
- `bash(command, { cwd?, sandbox? })`：child_process.execFile('/bin/bash', ['-c', command])，capture stdout/stderr/exit。超时（默认 120s，上限 600s）kill。**sandbox 可选**：给定 workspace（+ macOS）→ sandbox-exec 黑名单隔离（见 spec/sandbox.md）。

### 3. 执行方式

- bash 用 execFile('/bin/bash', ['-c', cmd]) 非 shell 字符串拼接（防注入 self；sandbox 给定则经 sandbox-exec）。
- sandbox 经 input 注入（装配方/策略层填，非 LLM 在 parameters 里发）——dispatch 校验用 passthrough 保留该键。
- 失败（fs 错误 / **表外**非零 exit / 超时 / spawn 失败）→ `{ kind:'error', message }`，**不 throw**。
  表内命令的「否定退出码」不算失败（见 Further Notes「退出码不是布尔」）。

### 4. 目录（core 内，非独立包——见头部发版说明）

```
packages/core/src/agent/tool.ts          # Tool 接口
packages/core/src/agent/tools/read-file.ts
packages/core/src/agent/tools/write-file.ts
packages/core/src/agent/tools/bash.ts
packages/core/src/agent/tools/index.ts    # 导出 daluoTools 数组
```

## Testing Decisions

- **测什么**：三工具的真实行为（真实临时文件/子进程），不 mock。
- **好测试的样子**：①read 读存在的文件返回内容；②read 读不存在文件 → error result（不 throw）；③write 写文件后可读到；④write 自动建父目录；⑤bash echo 返回 stdout；⑥bash 非零 exit → error result 带 code；⑦bash 超时 → error；⑧bash `grep` 无匹配（exit 1）→ **成功**结果 + `exitSemantics`（G2-20）。
- **在哪测**：`packages/core/test/agent/tools/*.test.ts`（mkdtemp 临时目录，真实 fs/exec）。
- **seam 确认**：只测 Tool.run 公共接口 + schema 声明存在。

## Out of Scope

- 沙箱/路径白名单/权限（before/tool 决策点后续接）。
- 更多工具（search/grep/web——按需长）。
- LLM 集成 / tool 循环（tool-loop spec）。
- 独立工具包/发版（接口稳定后再评估）。

## 工具清单（`assembleTools` 的对照表；结构性闸 `check:tools-table`）

> **口径**：只列 `assembleTools` 在**最小配置**（无 LSP、无 MCP、检索索引关）下返回的工具。
> runner 另装的子代理 / 工作流 / 任务查询与等待 / 待办 / 目标 / 计划 / 工作目录等工具**不在本表**
> （它们依赖 run 运行态，见 `spec/a3-subagent.md`、`spec/async-subagent.md`）。
> 表里 `readOnly` 必须与 `Tool.readOnly` 元数据**逐行一致**——加/删工具或改只读属性，必须同 commit 改表，
> 否则 `check:tools-table` 当场红（防 spec 漂移，`P2`）。
>
> **条件注册的工具不在本表**：`web_search` 只在配了 `DALUO_WEB_SEARCH_URL` 时才注册（`spec/web-fetch.md`
> 演进节）。本闸只跑**一种** env（固定的最小配置），所以把它写进表里不是「时绿时红」，而是**恒红**
> （表里有、装配没有）——结论一样：不进表。

| 工具 | readOnly | 说明 |
|---|---|---|
| `read` | true | 读文件（含去重/防陈旧门，见 file-gate 节） |
| `open_file` | true | 请求界面打开文件/行号（不读内容；见 `spec/open-file-request.md`） |
| `send_file` | true | 把产物**交付**给用户（预览/下载；不读内容、不渲染；见本节「交付文件」） |
| `write` | false | 写/建文件（新文件可直接写；覆盖须先读） |
| `bash` | false | 跑命令（沙箱/权限在装配层；后台分支 `run_in_background`） |
| `edit` | false | 精确替换（须先读） |
| `multiedit` | false | 批量替换 |
| `grep` | true | 内容检索（索引/回退扫描） |
| `glob` | true | 路径模式找文件 |
| `web_fetch` | false | 抓取一个 URL（SSRF 防护内置于 net/） |
| `task_stop` | false | 停一个 bash 后台任务 |
| `session_search` | true | 跨会话检索（只读派生索引） |
| `docs_search` | true | 文档检索（只读派生索引；命中给 `path:line`，见 `spec/doc-retrieval.md`） |
| `session_read` | true | 按 seq 读回会话原始事件（原文回查） |
| `git_commit` | false | 会话归属收窄的唯一 git 写动作（无 push） |
| `repo_graph` | true | 代码结构图查询（只读派生索引） |
| `desktop_verify` | false | Playwright `_electron` 驱动桌面应用并截图（按需加载；见 `spec/verify.md` §3） |
| `web_verify` | false | Playwright 驱动网页并截图（按需加载；没装给安装命令，见 `spec/verify.md` §3） |
| `report_findings` | true | 提交结构化评审发现（`data.findings`；整批校验、空数组拒绝，见 `spec/code-review.md`） |
| `worktree` | false | 工作树 list/add/remove（`P2` 编排类；不切换 cwd） |
| `notify` | true | 桌面通知（`P2` 编排类；无通道时报错不假装成功） |
| `monitor` | true | 等文件 mtime/size 变化（`P2` 编排类；替代反复读轮询） |

## 演进：编排类工具面（`P2`，2026-11-19）

**缺口（研究结论）**：本仓工具面偏"单次动作"（读写/搜索/命令），**长任务/多会话编排类**能力只有 CLI
（`daluo worktree`）或宿主人读的其它面，模型面拿不到；若存的定时/工作树/通知/monitor 等工具面更宽。
本次补三类模型可直接用的编排工具，并把「工具表漂移」变成结构闸。

**新增工具**（全部在 `assembleTools` 装配，表见上节）：
- **`worktree`**：`list` / `add` / `remove` 并行隔离工作树；只允许建/删 `<cwd>/.daluo/worktrees/` 下，
  **不做 enter/exit**——模型进程 cwd 是装配定的，假装切目录会让后续工具在错的根上干活；拿到路径后用
  `working_directory` 或 bash 的 `cwd` 参数在那边执行。`remove` **不加 `--force`**（脏工作树失败并如实报）。
- **`notify`**：桌面通知（macOS `osascript` / Linux `notify-send`，注入面供宿主替换）；**没有通道就报错**
  并让人别假定已提醒——"通知发出去了"是断言，发不出去必须让模型知道。标题/正文截断（桌面通知不是结果载体）。
- **`monitor`**：等文件 `mtime`/`size` 变化（进程内 100ms 轮询、零 LLM 往返）；超时如实返回"没变" +
  等待时长；路径不存在立即报错（"等一个不存在的东西"没有意义）；上限 10 分钟（再长该走回合让出）。

**闸**：`check:tools-table`（进 `check` 链、注册表逐条红证明）——解析「## 工具清单」表，与
`assembleTools` 在**最小配置**（无 LSP/MCP、索引关）下实际注册集合逐行比对 **name + readOnly**；
多一行/少一行/只读属性不符都红；表行数 < `MIN_工具行` 或装配抛错 ⇒ exit 2。加/删工具必须同 commit 改表。

**边界（如实记）**：①**定时任务（schedule）未做**——它需要"到点自动开启一轮"的宿主唤醒面（与
`waiting` 的 v1 不自动续跑同一边界），工具层只能假装有；先把「不假装」写进边界。②`monitor` 只看文件
元数据，不读内容、不 tail 日志（内容差异用 `read`）。③编排工具不进 runner 运行态的那张表
（子代理/工作流/任务查询/待办/目标/计划/工作目录仍由 runner 装配，口径见本节表格前说明）。

## Further Notes

- 工具错误是**输入不是崩溃**：error result 回 LLM 让它决策（重试/换法/告诉用户）。
- 风险声明（v1）：bash 真实执行无沙箱——本地个人用，env key 即授权边界。
- **发版决策记录**：工具与核心强耦合期同 core 同版；拆独立 `@daluo/tools` 推迟到 Tool 接口稳定、确有独立消费方时。
- **参数校验收敛（已落地）**：tool-loop 接入后已收敛——删三工具 run 内 typeof 缺参校验，dispatch 层（tool-dispatch）执行前用 `tool-schema.ts` 的 `parametersToZod` 从 tool.parameters（唯一来源，喂 LLM + 校验同源）生成 zod 校验器，缺参/错型 → error result「参数校验失败」回 LLM。`parametersToZod` 支持数值约束（JSON schema minimum/maximum，如 bash timeoutMs minimum:100 会 enforce，自审补）。工具 run 假设 input 已校验。Tool 接口不增 schema 字段（无 tools.md 双写）。
- **退出码不是布尔（演进 2026-09-21，G2-20）**：`grep`/`egrep`/`fgrep`/`rg`/`git grep` 的 1 = **无匹配**、
  `diff`/`git diff` 的 1 = **有差异**、`test`/`[`/`[[`（bash 扩展）的 1 = **条件为假**——这些是「答案是否定」，
  不是故障。**工具 description 里点名的程序必须都在表内**（描述是模型可见面，说假话与漏判同样有害）——
  有判据直接扫描述文本对照表。
  新的 `agent/command-semantics.ts` 持有这张表 + 判定 `interpretNonZeroExit(command, code)`；
  bash 命中否定时返回 **`kind:'success'`**：正文是**人话文本**（stdout/stderr + 一行
  `[exit 1：无匹配（grep 退出码 1：…）]`），语义另走**事件级** `tool/result.exitSemantics = {code, label}`
  ——后者**不过结果预算**，故超限被换成 stub 时判定仍成立（见 `spec/session-event.md` 的演进节；
  曾把语义挂在正文形状上，被预算冲掉 ⇒ 假通过，自审抓出后改）。
  表外一律照旧算失败，**killed（超时/被杀）优先于语义表**——超时不是「否定答案」。
  **`find` 有意不在表里**：它的 1 是**歧义码**（「部分目录不可访问」与「`-exec … +` 子命令失败」共用；
  实测 `find . -exec false {} +` → `$?=1`）——对模型断言「不是失败」会是假话，对验证门还会放过
  `find … -exec npm test {} +` 这类真失败。歧义码的代价（顶多重试一次）远小于把真失败说成「不是失败」。
  **保守边界**：①只看**末段**程序，且**末段被 `&&` 短路时不判否定**——`A && B` 里 A 失败则 B 根本不跑，
  `$?` 是 A 的，于是「`npm run build && grep -q x f` 的 1」可能来自 build 真失败；按末段说成「无匹配、
  不是失败」＝对模型说反话（真跑：`false && grep -q zzz /etc/hosts` → `$?=1`）。
  反向同样不认：`grep x f && npm test` 的 1 可能是测试真失败。**`;` 与 `||` 不歧义**（无条件顺序执行 /
  左边成功则整体为 0），照常判定；
  ②**末段成功 ≠ 整条管道成功**（`npx vitest run | tail -5` 失败也返回 0，会被当验证证据）——这是已知盲区，
  要治得上 `set -o pipefail`，本版不治、如实记在这里；③程序名走**透明 wrapper 剥离**
  （`env`/`command`/`nice`/`nohup`/`time`/`timeout`/`stdbuf`/`ionice` + `git` 全局选项如 `--no-pager`/`-C`），
  **不剥 `sudo`**（它的 1 是权限失败，剥了会把「没权限」说成「无匹配」）、不剥 `xargs`/`sh -c`/`busybox`。
  **这不是权限门**（policy 的命令门继续用 `bash-rules.ts` 的保守分词器）；分段是启发式
  （claudecode 原注释亦写明不得用于安全判断）。
  **消费方**：①完成门（`spec/a2-plan-goal.md` A2b）——否定退出码**既不算验证失败也不算验证通过**
  （否则一条没找到任何东西的 `grep` 会假通过）；②后台任务（`spec/bash-background.md`）——前台修好的
  语义在后台同款，否则同一个 `grep` 前台成功、后台报「失败」；③团队义务核验
  （`agent/team/service.ts` 的 `unmetObligations`：声明义务须「跑过且 exitCode=0」）——**有意不接**
  否定语义：义务问的是「通过没通过」，一条没找到任何东西的 `grep -q` 永远不构成通过。此处不改。
  **为什么做表**：此前只有「killed (timeout)」一类粗判，模型把「无匹配」当工具故障而重试
  （`C§1.2`、`C§11.2`）；本仓 `tools/grep-glob.ts:82` 早有同款语义，只是没长成命令类工具共用的判定。
  **参考实现**：claudecode `tools/BashTool/commandSemantics.ts:1-40`（数值口径一致；我们多登记
  `egrep`/`fgrep`/`git grep`、多一层「第三种态」，`find` 反而**不登记**，理由见上）。

## 演进：`cat` 看过也算「读过」（2026-10-14，`G2-10`）

> 这一节已迁出（2026-11）：正文见 `tools-history.md`（同名小节）。

## 一、图片：不是「不支持」，而是**交给视觉那条管道**（`G2-23`）

`read` 现在按扩展名认四种图（`.png` / `.jpg` / `.jpeg` / `.gif` / `.webp`）并把它们登记进
**`tool/result.images`** —— 这条路本来就是为这件事存在的（MCP 截图工具走的就是它），
`read` 只是补上了「本机文件」这个源头：

- 登记的是**引用**（`path` 就是那份文件本身，不复制、不 base64），真正读盘攒 data URL 的是
  `planToolImages`（按「模型声明不声明视觉」决定发不发，判据早已钉住那条管道）；
- 正文里**如实说清**这件事：模型没声明视觉时那张图**不会被发出去**，请求里会带一条说明
  （「配 `DALUO_LLM_VISION=1` 后重试」）；
- **超上限不缩图**（缩图要引图像库）：明确报「图片过大」并给一条能跑的命令（`sips` / `convert`）；
- **不做 OCR**（正文里直说）：要文字先转文本。

## 二、PDF：**不解析**，但**指路**（`G2-04`）

PDF 是二进制 + 压缩流 + 排版指令，硬解出来的是「一堆碎片化的行」—— 喂给模型**比不给更坏**
（它会拿碎片当正文推理）。所以 `read` 对 `.pdf` 明确报「不解析 PDF」并给出可执行出口
（`pdftotext <file.pdf> - | head -200` / `mutool draw -F txt`），转出来的文本再读。

同一口径铺到 **`web_fetch` 的非文本响应**：以前只有一句「仅文本类」，现在按**是什么**给各自的出口
—— PDF ⇒ 先下载再转文本；图片 ⇒ 下载到磁盘再 `read`（那条路会把它当图像附件）；
别的 ⇒ 看文本形态或下载后用能处理它的工具转。

**判据**（`packages/core/test/agent/tools/read-attachments.test.ts` 7 条）：图片带附件且 `path` 是本体 /
四种图各认 / 不认的格式仍走二进制那条路（含 `strings` 出口）/ 过大报错且给缩图命令 /
`.pdf` 点名不解析并给转文本出口 / web_fetch 的三类响应各给各自的出口。
**变异 5/5 真红**（不认图片 / 认了不给附件 / 过大照给 / 去掉 PDF 分支 / web_fetch 回到一句「仅文本类」）。

**notebook 那半（如实记）**：`.ipynb` 本来就是 **JSON 文本** —— `read` 现在就能读；
「按 cell 编辑」是**结构化编辑**的事，归 `G2-30`（那条还开着），本片不越过它。


## 演进：会话级 shell 快照（`S-01`，2026-11-25）

**缺口**：`bash` 每条命令都是新的 `bash -c`，于是 ① 模型写的 `alias`/函数/`shopt`/`set -o` 只活在**那一条命令**里；
② 用户 rc 里的别名与函数在 `-c` 下**从不加载**——模型看到的 shell 与用户日常那套不是一回事（`ll` 在终端能用、
在这里 command not found）。

**落法**：会话开始时**生成一次**快照（把 rc 的 **alias 与函数** dump 成脚本，落在
`~/.config/daluo/shell-snapshots/<cwd 哈希>.sh`），之后每条命令前面 source 它（`shell-snapshot.ts`）。

**八条纪律**：

1. **只 dump「别名 + 函数」**：`alias -p` / `declare -f` 进快照。**`export -p` 不进**（密钥落明文，与 `env-scrub.ts`
   同一动机）；**`set +o` / `shopt -p` 也不进**（第一轮独立审查 P1-1）：那会把 rc 的 `set -e` / `set -u` /
   `noclobber` / `noglob` / `failglob` / `dotglob` 等**改语义**的选项注进每一条命令——模型的 `a; b; c` 会变成
   「a 失败就停」。**别名与函数是「用户习惯」，选项是「会话机制」**，只复制前者。
   另：**交互式破坏性别名要滤掉**（`filterInteractiveAliases`）——`rm -i` / `cp -i` / `mv -i` / `ln -i`
   在用户终端里是保护，在我们的子进程里（`stdin` 是 ignore）会变成「**不执行却退出 0**」，即静默假成功。
2. **prelude 必须静默且不改变失败语义**：`if [ -r ... ]; then read 首行; case *标记* 才 source; fi` ——
   快照坏了不能把用户的命令变成失败；退出码仍是**命令自己**的（判据：坏快照下 `exit 3` 仍报 `exit code: 3`）。
   prelude **不用 `&&` 串命令**（那会在快照不可读时把用户的命令整条吞掉），也**不 fork**（`read` 是内建）。
3. **快照放用户配置目录**（`~/.config/daluo/shell-snapshots/<cwd 哈希>.sh`），**不在工作区里**：
   这个文件会被**每条命令 source**，而工作区是**可写**的——放里面就是一个跨命令注入点，与 `env-scrub.ts`
   的威胁模型相悖；放配置目录后沙箱下**不可写**（写权限只给 workspace），也不往用户仓里塞 `.daluo`。
   按 **cwd 哈希**分文件：不同工作区的 rc 可能不同（如实记：这等于「每 cwd 一次」，不是「全局一次」）。

4. **快照带版本标记**（`SNAPSHOT_VERSION_MARK`），**只有带当前标记的文件才 source**，其它（旧版 / 手写 / 半截）
   一律重新生成；**prelude 每次 source 前也校验第一行**（bash 内建 `read`，不 fork）——文件在每条命令间可能被换掉。
   为什么必须有：一份坏快照能把整条命令带死——实测旧版用 `set -o` 的表格行
   `history  off` 被 source 时，`history` 报 `numeric argument required` 并**终止整个非交互 shell**，
   模型看到的是「命令没输出、退出码 1」，完全不知道发生了什么（这就是 `set +o` 与版本标记的由来）。
5. **非交互 shell 默认不展开别名**：`bash -c` 下 `expand_aliases` 是关的，快照里的 alias 只有
   `shopt -s expand_aliases` 才生效，**且必须放在 source 之后**（万一快照残留 `shopt -u expand_aliases`，
   先开会被它抵消）。这是本模块唯一一处改变 shell 默认行为的地方。
6. **每个工作区一次，但 rc 变了就重建**：文件在且 rc 不比它新就复用（生成有 5s 硬超时）；**任一份 rc 的 mtime
   晚于快照 ⇒ 重新生成**（否则往 `~/.bashrc` 加了别名永远不生效——第一轮审查 P1-3）。**失败记住**（进程内 Map），
   免得 rc 每次都失败时每条命令都白等一次超时。写入走**原子 rename**（多会话共用一份文件，半截文件被 source
   是「命令没输出」的经典死法）。
7. **降级要出声、但不阻断**：没有快照时命令照跑，并在 stderr **每个 workspace 只说一次**
   「本会话没有 shell 快照：<原因>」。`DALUO_SHELL_SNAPSHOT=off` 关掉整条。

**判据**（`core/test/agent/tools/shell-snapshot.test.ts` **22 条**）：脚本只含行为（**不含 `export -p`**）/
`set +o` 而非 `set -o` / prelude 只允许一处 `&&` 条件且带 `|| :` / 路径含单引号与空格时正确转义 /
`off` 大小写不敏感 / 真跑一次并落盘、第二次不重跑 / rc 抛错 ⇒ `skipped` 且不重试 / rc 无内容 ⇒ 不写空快照 /
关掉时零调用 / **真跑 bash：快照里的 alias 与函数在同一条命令里真能用** / 没有快照时命令照常跑 /
**坏快照不影响命令退出码** / **没有版本标记的旧快照被重新生成** / 带标记的直接复用 /
**端到端：真生成脚本产出的快照 ⇒ rc 的 alias 与函数在真命令里都生效**（这条是第一轮审查的 P0：此前全用手写快照，
于是「生成器 dump 出 `shopt -u expand_aliases` 抵消 prelude」这种致命 bug 全绿）。

**边界（如实记）**：
- 只支持 POSIX `bash`（Windows 走 PowerShell 是另一条路，本刀不碰；Windows 上生成被跳过，命令照常跑）。
- 不改 `PATH`（那是环境不是行为）；**模型自己在一条命令里写的 alias 仍然只活在那条命令**——本刀给的是
  「rc 里的别名/函数可用」，不是「跨命令持久化模型定义的东西」。
- 生成器走 `前台执行`（与普通命令同一条进程组纪律，超时连整组收掉），避免 rc 子进程成孤儿。
- **沙箱**：快照目录以**只读根**绑进 seatbelt/bwrap（`readOnlyRoots`）——快照在 `~/.config` 下，而 bwrap
  的白名单不挂 `$HOME`，不绑就是「Linux 上静默失效」（第一轮审查 P1-1；seatbelt 对读不限制，所以只有 Linux 会踩）。
- 平台：Windows 跳过生成，但**出声一次**（别名不可用这件事要说）；`DALUO_SHELL_SNAPSHOT=off` 关掉整条。
- **生成用交互 shell（`-i`）**：Ubuntu 等默认 `.bashrc` 顶部有「非交互就 return」的守卫，用 `-c` 会得到空快照
  （第二轮审查 P1）。`snapshotShellArgs()` 是这条的唯一出处，判据直接钉它。
- **前后台一致**：后台命令同样 source 快照（第二轮审查 P1-4）——前后台行为不该漂。
- **`expand_aliases` 是语义接管**（警示）：打开后用户别名可以 shadow 内建命令、改退出码——这是「用用户的 shell
  语义」的代价，与假绿检测天然有张力；我们只保留别名与函数（不留选项），并把交互式破坏性别名滤掉。
- 快照文件可被用户手改（配置目录在用户手里）：版本标记只防「旧格式被当成新格式」，**不防伪**——
  能改用户配置目录的人本来就能改 rc。

## 演进：`repl` / Code Mode（`R-01`，2026-11-26）

新工具 `repl`（`packages/core/src/agent/tools/repl.ts`），设计与边界见 `spec/repl-tool.md`。这里只记**装配面**四条：

1. **缺省关**：`DALUO_REPL=1` 才注册（`packages/core/src/agent/repl-register.ts` 的 `replEnabled`）——
   与 `web_search` 同口径：新能力没真机数据前不改变默认行为。所以 `check:tools-table` 的最小配置表**不含**它。
2. **只在 `danger-full` 档**：装配面不给（模型看不见）+ `policy.ts` 的 `pre-execute` 再判一次
   （会话中途 `/danger off` 到下一轮工具表重算之间仍有一次调用能进来）。
3. **`readOnly: false`**：它能跑任意脚本 ⇒ 不能静态说只读；后果如实接受（plan 模式拒、MCP 默认不暴露）。
4. **内层调用不产生事件**：`tool-call` 的事实来源是 assistant 消息，脚本里的调用没有它可挂；
   硬造 `tool/result` 就是孤儿。故外层 `tool/result` 带 `trace`（工具名 + 参数摘要 + 成功/失败），
   且**第一版只收只读四件**（`REPL_TOOL_NAMES`）——内层没有副作用，「完成门/rewind 看不到内层动作」才不是问题。
   放开写类必须先在 `spec/repl-tool.md` 决策 5 里补新事件契约。

**依赖缝**：工具声明 `replScoped`，由 `tool-dispatch.ts` 注入会话级 `state` 与「执行一次内层调用」的回调
（内层走**同一个** `executeCall`：policy / guardian / ask 一个不少；**显式不传 `onIntent`**）。
注入缺失 ⇒ 工具**报错**，不静默降级成「只能跑纯 JS」。

**判据**：`packages/core/test/agent/repl-tool.test.ts`（19 条）+ `repl-wiring.test.ts`（3 条）。

## 演进：`send_file` —— 把产物**交付**给用户（`T-02`，2026-11-26）

**缺口**：模型产出报告/截图/表格之后，只能写一句「我放在 `out/report.md`」——用户得自己去文件树里扒。
CC 有 `SendUserFile`，本仓没有出口（`open_file` 是「顺便看一眼某个位置」，不是「这把活儿的产物拿走」）。

**落法**：新工具 `send_file`（`packages/core/src/agent/tools/send-file.ts`），走**与 `open_file` 并列的第二条
界面流**（`界面交付流()`，`interface-requests.ts`）：

- **两条流而不是一条**：打开文件是「定位」，交付是「产物拿走」——两种生命周期，混一个流会让每个订阅方
  都在同一个回调里判两种语义（而 Web/TUI 恰恰按语义分流）。
- **结构化请求**：`{ requestId, 会话, path(绝对), 相对路径, 大小, at }`；`requestId` = 发起它的 tool-call id，
  同一次调用只该被展示一次。
- **逐条 fail loud**：工作区外 / 不是普通文件 / 不存在 / 超过 `SEND_FILE_MAX_BYTES` / **没有任何宿主 UI** ——
  五种情况各给可行动的话，**不假装已交付**。上限是 **16 MiB**，与 Web `/file/raw` 的 `MAX_RAW_BYTES` 对齐——
  设大就会出现「交付成功但下载必 413」（第二轮独立审查 P1）。
- **不返回文件内容**，且**不许说「用户已收到」**：结果是「已交付：`out/report.md`（1.2 MB）——已交给界面
  （TUI 直接打开预览；Web 在页面连上后展示，可在预览栏下载）」。Web 的界面订阅是**进程级常驻**的，
  页面没连上时请求只是**排队**（第一轮独立审查 P1：写成「用户已收到」是对模型的假声明）。

**界面侧**：TUI 订阅后**直接开预览面**（不额外往消息区写回执——工具结果本身就是那条记录，用户口径
「不该有的文字不要有」）；Web 的 `/live` 发 `{ ui: { kind: '交付文件', path, rel, size } }`。

**两条队列，不共用**（第二轮审查 P1）：`open_file` 与 `send_file` 各有一张待发表、各自的上限与丢弃计数，
丢弃帧带 `uiDroppedKind`（页面的提示要说得对——共用一个 8 条 FIFO 会让「打开文件」把「交付」挤掉，
而交付是这次活儿的产物）。页面复用同一条预览通道，并在预览栏给**下载**（`<a download>` → `/file/raw`）。

**判据**：`packages/core/test/agent/tools/send-file.test.ts` **12 条**（结构化请求含真实大小 / 不返回内容且
**不说「用户已收到」** / 工作区外 / 不存在 / 目录 / 超限且**不发出请求** / 无界面 / headless / **真流程走真通道真订阅** /
元数据 / `文件大小文本` 三档 / **上限与 `/file/raw` 对齐 16 MiB**）+ `packages/server/test/live-hub-ui-queue.test.ts`
**4 条**（两类各排各的 / 各自溢出发 `uiDroppedKind` / 取走即删 / 有订阅者时直接广播且帧里真有 `rel`+`size`）+
`packages/web/test/liveFrames.test.ts`（交付帧解析 + 丢弃帧带种类）+ `packages/web/test/downloadLink.test.ts`
**3 条**（encode / basename / 空路径退回 `file`）。

## 演进：`powershell` —— Windows 上没有 Git Bash 时的命令面（`T-03`，2026-11-26）

**缺口**：`defaultShell()` 在 Windows 上返回 `bash.exe`（Git for Windows / MSYS 提供），干净机器没有它
⇒ `bash` 工具直接 ENOENT，模型没有任何命令工具。而 bash 的语义（`sleep`、`/dev/null`、单引号）硬套到
PowerShell 上只会错。

**落法**：新工具 `powershell`（`packages/core/src/agent/tools/powershell.ts`）：

- **条件注册**：`resolvePowershell()` 只在 **win32** 自动探测（`pwsh.exe` → `powershell.exe`）；
  非 win32 **不自动启用**（用户装没装 pwsh 不该改变工具面），`DALUO_POWERSHELL` 是显式逃生口（任何平台都认，
  指了但不存在 ⇒ 不注册，不猜）。没有 PowerShell ⇒ 工具**不在表里**（模型看不到），不是「注册了再报错」。
- **argv**：`-NoProfile -NonInteractive -EncodedCommand <base64(UTF-16LE)>`（不加载用户 profile：那会让同一条命令
  在不同机器上行为不同）。**为什么不用 `-Command "<原文>"`**：Windows 上的命令行是一个字符串再交给 PowerShell
  重新解析，Node 的转义与 PS 的引号规则是两套——命令里带双引号 / 尾部反斜杠会被**剥掉一层**
  （`Get-Content "a b.txt"` 变成两个参数）。编码绕开这一层，顺带解决中文与特殊字符。
  命令前加一条 prelude 把 `[Console]::OutputEncoding` 设成 UTF-8（中文 Windows 缺省 GBK，按 utf8 解会乱码），
  prelude 自己 `try/catch`，失败不影响命令。
- **执行纪律与 bash 同一条**：走 `前台执行`（`process-group.ts`）⇒ 超时连**整组**收掉、孤儿账本一笔、
  可交后台；子进程环境走 `scrubbedParentEnv()`；声明 `cwdScoped` 让 dispatch 注入**会话目录**
  （模型自带的 `cwd` 不许生效）；声明 `guardianReview` 让 Guardian 与 bash 同等地审它。
- **失败如实**：缺命令 / 找不到 PowerShell / 超时（带部分输出）/ 非零退出（带 stderr）/ 空输出（明说「没有输出」）。
- **policy 三档**（本节即口径；`spec/policy.md` 不另写一份）：`read-only` 拒（任意代码执行面）·
  `workspace` **逐次问** · `danger-full` 放行。**不做按段授权**——PowerShell 的 `;` / 对象管道 / `$env:` / `&`
  调用符与 bash 不同，本仓的链式与前缀判定器一个都不能复用；判不准就不预先批准。
  **分支位置**：在 bash 那套扫描（禁命令 / 逃逸 / 凭据 / 危险模式）**之前**——否则它会被 bash 语法误判
  （第一轮审查 P1）。`plan` 模式**直接拒**：PS 不接 OS 沙箱，而 bash 在 plan 下的处置是「放行任意命令 +
  把沙箱切只读档」，那条放行对它等于不设限（第一轮审查 P0）。
  **与语法无关的两条硬墙在 `danger-full` 也生效**（第二轮审查 P0）：「禁命令子串」与「凭据短名单」——
  它们不依赖 bash 分词。凭据那一条用 `疑似凭据文本()`（先归一 `\`→`/`、边界放宽到空白/引号），
  因为 `凭据类路径` 那条正则要求路径从行首或 `/` 开始（那是给单个路径字符串用的）。
  **危险命令模式表**（`rm -r -f` 的 argv 组合）依赖分词，PS 上无法可靠套用——**如实记为缺口**。
  **规则**：用户写的 `{tool:'powershell', prefix:…}` 或 `{tool:'*', prefix:…}` 仍会被 `问()` 里那条
  allow 规则匹配到（`shell: true`）——那是用户**显式**写的，不叫「我们做了按段授权」。

**工具表闸要平台稳定**（第二轮审查 P1）：`check:tools-table` 钉 `platform: 'linux'` 跑装配——
否则 Windows 开发者的 pre-commit 会因为「装配多了一行 powershell」恒红。`assembleTools` 因此收 `platform` 入参。
- **没有 OS 沙箱**：seatbelt/bwrap 只覆盖 macOS/Linux。这条写进工具描述，不靠用户猜。

**判据**：`packages/core/test/agent/tools/powershell.test.ts` **25 条**（平台矩阵 3 / 执行与失败 6 / policy 三档 3 /
**第一轮审查 6**：cwd 注入 / plan 拒 / env 脱敏 / Guardian 声明 / 编码可解 / 超时如实 +
**第二轮审查 7**：signal 真的传下去 / 全权档硬墙也生效（禁命令 + 凭据 + 阴性对照）/ win32 收树结构 /
装配条件注册 2 条）。
**变异验证 13 处**逐个变红后还原：read-only 放行 / workspace 自动放行 / 非 win32 也探测 / 去掉 `-NoProfile` /
plan 期间放行 / PS 分支退回 bash 扫描之后 / 不脱敏 env / 去掉 `cwdScoped` / 回退 `-Command` / 去掉 `guardianReview` /
去掉全权档硬墙 / 凭据检测退回路径形态 / 去掉 win32 收树。

**边界（如实记）**：①**开发机是 macOS，没有在真 Windows 上跑过**（平台、可执行文件、编码都靠注入判据钉住）；
②不支持 `run_in_background`（那是 bash 那条路的属性）；③Windows 上若 `bash.exe` 与 PowerShell 都在，两个工具
**都在**（模型自己选；提示词里没有强制偏好）；④`workspace` 档每次都要人批——这是「判不准就不预先批准」的直接后果。

## 演进：bash 对抗性测试（2026-11-27，`U-10`）

按 `grep` 那套做法给审查者一个**能真跑的探针**（直接调 `bashTool.run`，打完整结果形状），
用 Claude Code 以「敌对用户 + 真跑」挑错。**一轮就挖出 6 条 P1 + 1 条 P0 + 6 条 P2** ——
而此前 `bash` 有 43 个测试文件、66 次真调用，**全部是绿的**。

### 已修（4 条，各有判据 + 变异全红）

**① `task_stop` 报「已停止」，忽略 SIGTERM 的孙进程却活着（P0 级）**
真机：后台 `bash -c 'trap : TERM; while true; …' & sleep 30`，`task_stop` 返回 `{stopped:true}`、
`task_list` 显示 `已停止`，而孙进程以 **PPID=1 活着**（`ps` 实证）。两处根因：
- `stop()` 只 `kill(-pgid, TERM)`，**没有子孙快照**（job control 另开组的 `kill(-pgid)` 收不到，
  组长一死 PPID 链就断了）—— 前台 `process-group.ts` 早有这道，后台没有；
- `close` 回调 `清Stop账()` 里 **`clearTimeout` 了 SIGKILL 定时器**，而组长往往**先于**
  TERM-immune 的孙进程退出 ⇒ **补刀在最需要它的场景里永远不触发**。

修法：`stop()` 杀之前拍 `子孙pid快照`；SIGKILL 用「当下捕获的 pid + 快照」**无条件**补刀
（不看已被清掉的账本）；定时器自清账；`shutdown()` 也拍子孙快照。
判据落在 **`ps`** 上（不是 task_list 的状态）—— 状态说 stopped 而进程还活着正是这个 bug 的形态。
**已知边界**：未捕到 SIGTERM 之类不可捕获信号以外的极端情形。

**② 重定向里的 `&` 被当段分隔符（P1）**
`grep -q x f 2>&1` 被切成 `… 2>` + `1` ⇒ 末段程序成了 `1`（认不出 ⇒ 判失败）。
**同一语义加不加 `2>&1` 结论相反**，而工具描述明说「grep 的 1 不是失败」—— 模型在**最常见的写法**下
看不到那句话，只会重试同一条命令。修法：`&` 紧跟 `>` 或紧接 `>` 之前 ⇒ 属于重定向（`&&`/裸 `&` 仍是分隔符）。

**③ wrapper 的带值选项没跳过（P1）**
`timeout -s KILL 5 grep …` 的末段被认成 `KILL`、`env -u FOO grep …` 认成 `FOO` ⇒ 判不出 grep ⇒
把「无匹配」说成故障。修法：给六个透明 wrapper 各一张「带值选项」表，连值一起跳。

**④ spawn 失败 / 被信号杀死，都伪装成 `exit code: …`（P1）**
| 真实情况 | 第一版文案 | 修后 |
|---|---|---|
| 命令**根本没起来**（cwd 不存在 / 不是目录 / ARG_MAX） | `exit code: ENOENT` | `命令**没能启动**（ENOENT）—— 检查 cwd 是否存在/是目录、参数是否超长` |
| 被信号杀死（OOM / 段错误 / `kill`） | `exit code: null` | `被信号 SIGKILL 终止` |
| 正常退出但码非 0 | `exit code: N` | 不变 |

**⑤ 多字节字符在 chunk 边界被切断（P2，静默数据损坏）**
每 chunk 独立 `toString()` ⇒ CJK/emoji 被切时两边都成 U+FFFD（实测 30 万「中」字里 70 个替换符）。
修法：前台与后台都改用 `StringDecoder`（把不完整的多字节尾巴留到下一个 chunk）。

### 第二轮至第四轮对抗审查的产出（同一项 `U-10`）

审阅者是 Claude Code（真跑探针，不是读代码）。每修一组都让它复测一次，四轮共挖出 **20+ 条**真缺陷。
下面按「修了什么 / 判据怎么钉的」记，**不按轮次记**（轮次只是过程）。

**已修（每一条都有能变红的判据）**

| 缺陷 | 修法 | 变异验证 |
|---|---|---|
| `task_stop` 后忽略 SIGTERM 的孙进程仍活着（P0） | 杀之前拍子孙快照 + SIGKILL 无条件补刀（不看已清掉的账本） | 红 |
| `2>&1` / `&>` 里的 `&` 被当段分隔符 | 重定向里的 `&` 不算分隔符（`&&`/裸 `&` 仍是） | 红 |
| wrapper 带值选项没跳（`timeout -s KILL` 认成 `KILL`） | 六个透明 wrapper 各一张带值选项表 | 红 |
| spawn 失败 / 信号退出伪装成 `exit code:` | 三分类：没能启动（ENOENT/ENOTDIR/ARG_MAX）· 被信号 SIGxxx 终止 · 退出码 N | 红 |
| 多字节在 chunk 边界被切断（静默数据损坏） | 前台与后台都改 `StringDecoder` | 红 |
| **管道式验证被当成验证通过**（`npm test \| tail` 里失败也报 0） | `hasUnquotedPipe` + 完成门跳过 + `pipedRuns` 计数 + 提醒文案 | 红 |
| 表内命令的**真错误**被当成否定答案（非 git 目录的 `git diff --quiet`） | `interpretNonZeroExit` 接 stderr，**只对 git** 认行首 `fatal:`/`error:` | 红 |
| 后台把**合并输出**当 stderr | 后台单独攒 `stderr累计`（与前台同口径） | 红 |
| 后台 stderr **不进 `output`**（纯 stderr 失败显示「(无输出)」） | `appendErr` 同时写 `output` | 红 |
| 长 stderr 的**滑窗裁掉早期硬错** | sticky `硬错样本`（首条命中的硬错行永远带着） | 红 |
| **超时交接被当成验证通过** | 事件新增 `handedOff: true`；`isGenuinePass` 拒收 | 红 |
| 引号里的真实管道漏判（`bash -c '…|…'` / `$(…)` / 反引号） | `hasUnquotedPipe` 认这三种；`-c` 只认 shell 名（`grep -c 'a|b'` 不误判） | 红 |
| `sandbox.readOnly` 单独给出 ⇒ **静默失效**（fail-open） | fail loud 并点明缺 `workspace` | 红 |
| 后台 + 非法 workspace ⇒ **抛异常**（前台是 error result） | 沙箱装配 try 住，返回 error | 红 |
| 后台读 stdin 的命令**永远等不到 EOF** | `stdio: ['ignore','pipe','pipe']`（与前台对齐） | 红 |
| 超时文案说「已超过 **0s**」+ 不说「超时」 | 点名 `⏱ 超时（300ms…）` + 明说「这条命令**没有跑完**」 | 红 |
| 模型传的 `cwd` 被 policy **静默覆盖** | policy 记 `cwd被覆盖`，bash 在结果里如实说一句 | 红 |
| 波次门与完成门**不同源**（管道只在完成门被拒） | `evaluateWaveGate` 同样拒管道（同一条判据的第二个调用点） | 红 |

**仍未修（如实记，都在 TODO 的 `U-10` 里，各有理由）**

| 缺陷 | 为什么 |
|---|---|
| 管道门只治 `|`，同类「退出码不可信」还有 `;` / `||` / 裸 `&`（`test -f x; echo done` 会算通过） | 判据从「有没有管道」扩成「有没有掩盖退出码的运算符」会连带把 `a; b` 这类**正常**写法也拒掉；需要先想清口径（`&&` 是安全的），属独立决策 |
| `-lc` / `-ec` / `eval` / `ssh host '…|…'` 里的管道漏判 | 与上一条同族；`-c` 只认 shell 名是为了不误伤 `grep -c`，再放宽要更细的语法判断 |
| 交接（adopt）丢了**超时前**的 stderr 判定 | 前后台同语义在这条路径上仍破（实测：`fatal:` 在前台判 error、交接后判 completed）；要改 `process-group` 交接时把已收的 stderr 传出去 |
| `cwdNote` 只覆盖普通前台路径（**后台启动 / 超时转后台 / plan 模式放行支**仍静默） | 三处出口都要接，改动面比一条 note 大 |
| `wave-gate` 与 `completion-guard` 各维护一份 shell `-c` 正则 | 会漂；应收成一份 |
| 后台合并输出**无段头**（stdout/stderr 交错顺序不保证） | 诊断时读不出哪段是谁的 |


## 演进：薄覆盖四件套对抗测试（2026-11-27，`U-18`）

`monitor` / `notify` / `task_stop` / `worktree` 是全仓**真调用最少**的四个（各 1–2 次）。
它们面小，但错都属于「工具不报错、模型却按错的假设往下走」那一类。一起测，挖出 7 条。

### `monitor`：超上限静默截断，还劝一句做不到的话

传 `MONITOR_MAX_MS + 999999`（约 26 分钟）⇒ 静默按 10 分钟等，**真等满 600 秒**，然后回
「要更长等待请加大 timeoutMs」—— **而它已经在顶点，这句话不可执行**。
负数同理：`-5` 被 `Math.max(0,…)` 变成 0，回「0ms 内没有变化」，模型不知道自己传错了。
**修法**：超上限 **报错**并解释「没有偷着按上限等」（那会让你以为在等 26 分钟、实际只等 10 分钟）；
负数报错；到上限时的超时文案改成「已在上限，要等更久就分多次接力」。

### `notify`：截断不告知

`send` 会把标题截到 80、正文截到 400，而工具只回「已发桌面通知：T」——
模型写了一份 1000 字的正文，**永远不知道 600 字被丢了**。**修法**：回执里点明
「内容被截断：标题 200→80、正文 1000→400」，并回显**截断后**的标题（回显全文既吵、又误导）。
另修：只判 `body === ''` ⇒ 纯空白照发（「别发空气球」这条判据，空白与空是同一回事）。

### `task_stop`：ID 形态不一致 + 失败是 success

`task_list` 的 `task=` 用 **`bash:task-1`** 形态，而 `task_stop` 只认裸 `task-1` ——
模型把看到的 ID 直接传进来，得到一句轻描淡写的「不存在」且 **`kind: success`**，
它会以为「停过了 / 它早不在了」而不去查。空串更糟：回「任务  不存在」也照样 success。
**修法**：宽容 `bash:` 前缀；空 ID 与「不存在」都 **报错**（并指路 `task_list`）；
「已非运行中」如实带上当前状态，不假装这次调用做了什么。

### `worktree`：错误里端 argv，且把噪音当原因

脏树 remove 失败时，第一版上抛 `execFile` 的 error ⇒ 模型看到
`worktree: git 操作失败——Command failed: git worktree remove /…`
—— **命令本身占满消息，而 git 那句 `fatal:` 被截掉了**（与 `git_commit` / `glob` 同一类）。
更细的一层：即使改取 stderr，**首行是进度噪音**（`Preparing worktree…`），结论在后面的 `fatal:` 行。
**修法**：优先挑 `fatal:`/`error:` 行，跳过 git 的进度前缀；脏树单独归因并说明「有意不加 `--force`」。
另修：`add` 回显 `/tmp/…` 而 `list` 给 `/private/tmp/…`（同一棵树两个路径）⇒ `add` 改回显 **realpath**。

### 判据与变异

`orchestration-tools.test.ts` 新增 `[AC-34]`~`[AC-37]` 共 10 条。**变异 9 处逐个实跑变红**，
其中 **2 处第一版不红**（判据太弱，已补钉）：
`toContain` 在 `/private/tmp` vs `/tmp` 上会假通过（改成**按整行**比）；
脏树那条走不到「端 argv」的分支（补一条**非脏**的 git 失败：分支已存在）。

**未修（如实记）**：`monitor` 盯目录也算「变化」（目录 mtime 会因为增删条目变，语义上成立，但没在描述里说清）；
`notify` 空 title 仍会被替成 `daluo`（默认值，有文档）。

## 演进：会话面与界面请求面四件套对抗测试（2026-11-27，`U-20`）

`session_read` / `session_search` / `open_file` / `send_file` 是最后一批。**当时我用自己的探针得出「无真缺陷」的结论
—— 那是错的**：补一轮 Claude Code 敌对视角（批测）后，这批连同 `glob`/`repo_graph`/`git_commit`/`task_stop`
一起被挖出 **1 条 P0 + 5 条 P1**（见 `U-23`）。教训：**自己的探针会沿着自己的假设走**，
它能证明「我想到的那些形态没问题」，证明不了「没有别的问题」。

### 探过什么、看到了什么（记下来免得重查）

| 工具 | 探的形态 | 结果 |
|---|---|---|
| `open_file` / `send_file` | **软链指到工作区外**（`link-out.txt`）、**软链目录**（`link-dir/secret.txt`）、绝对路径越界（`/etc/passwd`） | **全拒**：`isWithinDir` 会**解析软链**，不是只比字面路径 |
| `send_file` | 没有界面通道 | 报错并指路（「产物路径写在回复里即可」），不假装已交付 |
| `send_file` | 单文件上限 | 超限报错并给替代（「换更小的产物，或把路径写在回复里」） |
| `session_read` | 从 1 读 / 不存在 / `from_seq` 超出末尾 / `to_seq < from_seq` / **路径穿越**（`../../etc/passwd`） | 正常出原文；不存在明说；越界**报出该会话最大 seq**（`最大 seq = 3`）；倒置拒；穿越拒（「只接受文件名」） |
| `session_search` | 空 query / 召回面 | 空 query 拒；**召回面如实回显**（「只扫了最近 N 个 / 共 M 个」——缺了这句，「没搜到」会被读成「历史上没有」） |

### 补的判据（防回归，而不是修缺陷）

`send-file.test.ts` 新增 `[AC-39]` 4 条：工作区内放行（正控）· **软链两种形态 × 两个工具都拒** ·
绝对路径越界拒 · 无通道报错不假装交付。**变异 3 处实跑变红**：
`isWithinDir` 换成字面前缀比较（软链逃逸立刻显形）· 不查通道 · 不查大小上限。

**这条判据的价值在「钉住一个防得很好的性质」**：`isWithinDir` 一旦有人「优化」成字符串比较，
界面就会去预览/下载工作区外的文件 —— 而那种改动在正常用例上完全看不出来。

## 演进：批测补出的 1 条 P0 + 5 条 P1（2026-11-27，`U-23`）

收口时我不甘心只凭自己的探针，补了一轮 **Claude Code 敌对视角**（一次覆盖 11 个工具的接口面）。
它挖出的东西直接推翻了我此前「这几个没有真缺陷」的结论。

### P0：`task_stop` 不按会话收窄（能停别人的后台任务）

`task_list` **早就**按会话收窄了（`createTaskSources(..., sessionId)` 只列本会话的），
而 `task_stop` 没接这个身份 —— 于是它能把**别的会话**的后台任务停掉。
taskId 是顺序号（`task-1`/`task-2`…），不是猜不到的随机串，所以「看不到就停不了」这个假设不成立。
**修法**：`provenanceScoped: true`，拿得到 sessionId 就只许停自己的；任务没记 `sessionId`（无主）时不拦。

### P1 五条

| 缺陷 | 现场 | 修法 |
|---|---|---|
| `session_read` 省 `to_seq` **只读一条**，且**不给续读点** | 参数说明写「缺省 = from_seq + 一步分页」，实现是 `: from`；而「续读点」只在区间内算 ⇒ 模型照说明省略，拿到 `#1`、没有下一步 | 缺省走「一步分页」边界，续读点自然落在区间外判定里 |
| `glob` **兜底路径不验搜索根** | 没有 rg 时「路径不存在」回 `success []`，rg 路径回「搜索路径不存在」—— **两条实现路径口径分叉** | 兜底先 `stat` 根，不是目录 ⇒ error |
| `glob` **兜底丢默认排除说明** | 没有 rg 时 `node_modules/**` 回空、**一句解释都没有**（而 `walkFiles` 硬跳过那两个目录，兜底根本进不去） | 如实说清能力边界：「兜底不进入 node_modules/.git，查不到不等于没有」 |
| `repo_graph` 把「索引里的叶节点」当**磁盘事实** | 索引说 A 是叶节点，磁盘上新增了 `new-importer.ts` 依赖 A ⇒ 仍回「没有仓内文件直接依赖它（叶节点）」**且无过期提醒**（陈旧检测只哈希答案点到的文件，新增的依赖方不在答案集里） | 改成「**索引里**没有」+ 索引生成时间 + 说清「之后新建的文件不在索引里，所以『没人依赖』可能是假象」 |
| `git_commit` 钩子归因**两头都错** | ①假阳性：仓库里**存在**可执行钩子就把任意失败归咎钩子（磁盘满/索引锁也这么说）；②假阴性：husky / `core.hooksPath` 把钩子放别处，真钩子失败落到「git 没给原因」 | 判据改成「stderr 明确提到钩子」或「stderr 空 **且** 存在可执行钩子」，并支持 `core.hooksPath` |

### 判据与变异

`[AC-40]` 2 条 + `[AC-41]` 2 条（`orchestration-tools.test.ts` / `grep-glob.test.ts`）。
**变异 6 处逐个实跑变红**。

### 这条方法论教训（写进本 spec 是因为它比缺陷本身更值钱）

**自己的探针会沿着自己的假设走**。我给 `session_read` 写探针时，脑子里想的是「seq 边界、路径穿越」，
所以探了那些、都没问题；而「**省略可选参数**」这个最普通的用法，我一次都没试过 ——
参数说明和实现对不上，就这么留着。
**所以「我探过了没问题」不等于「没有问题」**；收一个跨工具的批量面时，值得再请一个不带我假设的审阅者看一眼。

## 真机验收：拿本仓库当靶子逐条复验（2026-11-27，`U-24`）

单测与变异证明「判据能红」，但不证明「产品路径上真的好了」。收口后又做了一轮**真机验收**：
不造夹具，直接拿**本仓库**（真实源文件、真实会话日志、真实 git 仓、真实网络栈）把这次修的每一条
逐个复验。**26 条通过、0 条失败**，并在过程中**又抓出 1 条之前漏修的缺陷**。

### 通过的 26 条（按工具）

| 工具 | 复验内容 | 实测证据 |
|---|---|---|
| `read` | 续读拼接逐字节还原 | `grep-glob.ts` 原文 43731 / 拼回 **43731** |
| `glob` | 非法模式 ⇒ 可行动错误（不带 `Command failed`）· 路径不存在 ⇒ 点出路径 | 「glob 模式写错了：`[`（rg 说：…）」 |
| `glob` 兜底 | 无 rg 时路径不存在也报错 · 点名排除目录要说破 | 「兜底**不进入** node_modules / .git…」 |
| `session_read` | 省 `to_seq` 不只读一条 | 真会话 `s-popo-…jsonl` 返回 2 条 |
| `task_stop` | 拒停别的会话 · 空 ID 报错 · 接受 `bash:` 前缀 | 「是**别的会话**的后台任务…不替你停别人的」 |
| `edit` | 降级+尾换行不吞行 · `$&` 字面量 · 认不出编码拒绝且**一字节不动** | `"X\nNEXT_LINE\ntail\n"` / `"A = $&0\n"` |
| `write` | 悬空软链拒绝且链接还在 · 444 只读拒绝且内容不变 · **umask 022/077 下权限都保住 755** | 全过 |
| `bash` | `grep … 2>&1` 仍判「不是失败」· cwd 不存在说「没能启动」· 超时交接带 `handedOff` 且点名超时 · **忽略 SIGTERM 的孙进程收干净（`ps` 残留 0）** | 全过 |
| `git_commit` | 认 husky 钩子（`core.hooksPath`）并点名 · 非钩子原因的失败不归咎钩子 | 「被仓库钩子拦下了（pre-commit）」/ 「git add 失败：fatal: Unable to create …lock」 |
| `web_fetch` | **真网络**拒 `169.254.169.254` 与 `127.0.0.1` · 非 2xx 带响应正文 | 「SSRF 拦截：IP 169.254.169.254 为私网/保留地址」 |
| `repo_graph` | 四种路径形态（裸/`./`/绝对/尾斜杠）都查得到 · `stats` 披露 636 条未解析 · 不再把「叶节点」当磁盘事实 | 全过 |

另有 `bench:tools` 真机对照（真实 LLM + 真仓，5 道读类题）：**daluo 5/5 对，28.7s / 11 次工具调用**；
claudecode 5/5，22.6s / 10 次。

### 真机验收又抓出一条（单测没覆盖到）

`git add 失败：git add 失败：fatal: Unable to create '…index.lock'` —— **双前缀**。
根因：`分类提交失败` 的通用分支自己拼了 `git X 失败：`，而两个调用点各自又拼了一遍。
已修（分类器**只回原因本身**），并补 `[AC-32]` 一条判据把「前缀只出现一次」钉住，变异变红。

### 为什么必须有这一层

变异测试证明的是**判据与代码同步**；真机验收证明的是**代码在真实输入下真的对**。
两者都不做，就可能出现「判据全绿、产品仍错」——这次双前缀就是后者：
单测里我用的是自己造的消息样本，没走过「真 git 在真仓里报 EEXIST」这条路径。

## 演进：真机验收正式入闸（2026-11-27，`U-25`）

`U-24` 那轮真机验收原本是**临时脚本**（`/tmp/verify/real-verify{,-2,-3}.mjs`）——
它抓出了单测没覆盖的「双前缀」，却**不随仓库走**，下次谁也不会再跑。所以正式收成闸：
`scripts/check-verify-tools.ts` + `npm run check:verify-tools`，**进 `check` 链**。

### 判据是行为，不是代码文本

20 条检查，每条都用**真文件 / 真会话日志 / 真 git 仓 / 真网络栈**，断言可观测结果
（字节数、`ps` 残留、退出码、消息里有没有那句人话）。它**不重复**单测已覆盖的东西：
单测验「给定输入 ⇒ 给定输出」，这里验「给定**真实世界** ⇒ 结果是真对」。

### 三个防止「闸退化成永远绿」的设计

1. **跑成条数下限**（`MIN_通过 = 15`）：前置条件塌陷时不是「全通过」而是 `exit 2`。
   这个数的依据是**源码里可跳过分支的条数（5 条）**，而不是拍脑袋；
   `check-verify-tools.test.ts` 会**重算**可跳过条数并与下限比 —— **以后谁再加一条可跳过分支而没调下限，测试就红**。
2. **`--fault=<id>` 故障注入**：`gate-registry` 的 G2 靠它证明「这闸真能红」。
   违反它的用法只有一种：把它当「跳过某条检查」的开关。
3. **注册进闸注册表**：`check:gates` 的 G1 三向穷尽（脚本文件 ⇄ 注册表 ⇄ `check` 链）会拦住
   「写了闸却没登记」；`MIN_注册表` 棘轮随之 23 → 24。

### 三个退出码（与其它闸同款）

| 码 | 含义 |
|---|---|
| `0` | 20 条检查全过（或合法跳过，且跑成数 ≥ 下限） |
| `1` | 有检查失败（**抓住人**） |
| `2` | 闸门自身失效：根不像本仓 / 跑成数低于下限 |

### 它的边界（如实记）

- **依赖本仓的真实数据**：`.daluo/sessions/`（会话日志）与 `.daluo/index/code-graph.json`（代码图索引）
  不在仓库里 ⇒ 新克隆上那 3 条会**跳过**（跳过不算通过，输出里会点名）。这是有意的：
  与其在缺数据时假装验过，不如说清「这次没验到」。
- **`web_fetch` 的两条不联网**：`169.254.169.254` 与 `127.0.0.1` 在 `resolvePublicHost` 阶段就被拒，
  走不到真实 I/O ⇒ 可在离线环境跑。真想验「成功抓取」仍需网络，那部分留在 `bench:tools`。
- **不含 LLM**：需要真模型的对照（`bench:tools`）仍不进 `check`，同 `test:smoke` 的纪律。

## 演进：四核心工具的**跨工具契约**（2026-11-27，`U-29`）

对 `read` / `write` / `edit` / `bash` 跑了一轮**全量回归型**对抗审查。两件事分开说：

### 一、回归：27 条已修缺陷**没有一条退步**

审查者逐条真机复核（`U-10`/`U-11`/`U-12`/`U-13`/`U-26`/`U-27` 的全部修复），**27/27 仍成立**，
官方判据套件 129 tests 全绿。这条要留着：它证明「多轮修复之后没有互相踩」。

### 二、跨工具契约冲突：5 条 + 1 条描述自相矛盾（这是新面）

前六轮都是**单工具内部**的缺陷。这一轮第一次专门验「**工具之间**对同一份文件的共识」，
于是挖到了单工具视角看不见的东西。共同形态：**模型照着工具 A 看到的内容、原样喂给工具 B，磁盘就变了。**

| # | 级别 | 冲突 | 现场 | 修法 |
|---|---|---|---|---|
| ① | **P0** | `read` 认编码 / `edit` 保编码 / **`write` 没有编码概念** | GBK 的 HTML（`<meta charset="gbk">`）读成正确中文 → 原样 `write` 写回 ⇒ 磁盘变 **UTF-8**、meta 还说 gbk ⇒ **自相矛盾文件**，再读是 `涓枃`。UTF-16 被静默转 UTF-8、UTF-8 BOM 被丢 | `write` 与 `edit` 同款：读得出来且支持写回 ⇒ **原编码 + 原 BOM**；认不出（GBK 等）⇒ **fail loud、一字节不动**；新建 ⇒ UTF-8 无 BOM |
| ② | P1 | `read(分段)` + `edit` 对 CRLF 的分歧 | 分段读给 LF 归一化正文；模型照抄做 `old_string` ⇒ 落行级降级 ⇒ `splice` 用 LF 拼 ⇒ `"a\r\nBETA\nz\r\n"` **混合行尾**（对 `.bat`/Windows 源码是真实破坏） | `edit` 先判文件**主导行尾**，替换内容（含 `new_string` 内层换行）统一转成它；LF 文件不受影响 |
| ③ | P1 | `bash cat` 与 `read` 看到的**不是同一份** | `renderOutput` 用 `stdout.trim()` ⇒ 吃掉**前导空白**：`"  lead\nmid\n\n"` → `"lead\nmid"`，模型照抄 `old_string` 失配 | 改成**只剥尾部换行**（shell 惯例），保住前导空白与缩进。**已知边界**：尾部空行与 BOM 仍会丢 —— 要字节原文就用 `read` |
| ④ | P2 | `write` 能写、`read` 读不回来 | 写含 NUL 的内容 ⇒ 再读时被判「二进制」拒绝 ⇒ **往返不可逆** | `write` 拦 NUL 并说清「要写二进制请用 bash」 |
| ⑤ | P2 | 空文件的两种读法不一致 | 整读返回哨兵串 `(空文件——无内容可读)`、分段读返回 `""` | **未修**（模型把哨兵写回去是模型错；改哨兵会动既有文档口径）。**如实记为已知边界** |

另外一条**描述自相矛盾**：`read` 的 description 同时写着「逐字节切片」和「行尾归一化为 `\n`」
——两句互斥，对 CRLF 只有后半句成立。已改成把两种读法的差异摆在明面：
**分段/截断读 = 按行切片 + 行尾统一 `\n`；整读 = 原文（CRLF/BOM 保真）**。

### 三、这轮教给我的（比缺陷更值钱）

**单工具审查看不见跨工具契约。** 前六轮我用的是「这个工具的各种形态」，
而这一轮的问题是「两个工具对同一份文件的共识」——那是**另一个维度**，
不会因为单工具审得再细而暴露。所以 `spec/adversarial-review.md` 的提问模板里
已加入「跨工具契约」这一类：改任何一个写读工具，都要问一句**其它工具看到的还是同一份吗**。

**判据**：`[AC-48]`（编码与行尾 5 条）+ `[AC-49]`（`cat` 与 read 同源）。**变异 6/6 全红**，
其中「edit 精确路不规整行尾」第一版**不红**（形态 B 靠「补尾换行」就过了）⇒ 补了「`new_string`
内含多行 LF」那条才红 —— 又一个「判据看着严、其实没钉住」的例子。

## 演进：其余 14 个工具的跨工具契约（2026-11-27，`U-30`）

继四核心工具之后，对**其余 14 个工具**做着同样的「工具 A 的输出能不能原样喂给工具 B」核查。
这一轮挖出的**两条 P0 都不是某个工具算错了什么，而是「基准各说各的」**。

### 根因只有一个：谁解释相对路径

| 环节 | 用什么基准 | 后果 |
|---|---|---|
| `glob` 的输出 | **`searchPath`**（随 `path` 形态而变） | `path` 给绝对目录时返回 `sub/x.ts` ⇒ `read` 按 cwd 解 ⇒ `ENOENT` |
| `grep` / `glob` 的搜索根 | `process.cwd()`（**忽略 poliy 注入的 `cwd`**） | 会话在别处时会列出**工作目录之外**的文件 |
| `read` / `edit` / `write` / `multiedit` 的输入 | **`process.cwd()`**（根本没有「会话工作目录」概念） | HTTP server 的 `opts.cwd` ≠ 进程 cwd 时，它们在错的目录里干活**且不报错** |
| `git_commit` 的归属比对 | `injected.cwd ?? config.cwd`，而它**没声明 `cwdScoped`**（拿不到会话工作目录）⇒ 退回 `config.cwd` | 会话改 `ws/x.ts`、提交 `paths:['x.ts']` ⇒ **会话的劳动成果没被提交**，用户看到「没有可提交的改动」；根下同名文件若被别人改过就会被**静默提交错的那一份** |

### 修法：一个共享解析器 + 一个标志

新增 `packages/core/src/agent/tools/agent-path.ts`：
`会话工作目录(input)` 取 dispatch 注入的 `cwd`（取自 fold，**与 policy 的执行基点是同一个值**），
`解析路径(path, input)` 绝对路径原样、相对路径以它为基点。

- `read` / `edit` / `write` / `multiedit` / `git_commit` 全部声明 **`cwdScoped: true`**，
  并走 `解析路径`——**这是它们此前缺的那个概念**；
- `grep` / `glob` 的搜索根与**输出**统一到同一个基点：落在基点外面就返回**绝对路径**
  （宁可变长，也不能给一个下游会解错的相对路径）；
- `glob` 把**解析后的绝对 `searchPath`** 传给 rg（原来传原始 `path`，`path:'.'` 时 rg 会去搜**进程 cwd**）。

### 附带修掉的两处

- `write` 的「读编码 → 编码 → 原子写」**必须整段在串行锁内**：第一版把读编码放在锁外，
  并发的多份写各自先读、再依次拿锁 ⇒ 终态不再等于「最后提交的那份」
  （`atomic-write.test.ts` 的并发整份写当场抓到：第 9 版 vs 第 11 版）。
- `check:verify-tools` 里判 `ps` 残留的那条**改成轮询**（原来是「等 1.6 秒」）：`check:gates` 并发跑 25 个闸时
  固定睡眠不够，正控会拿到 `exit 1`——**固定睡眠是拿常数赌机器，轮询才是判据本身**。

### 判据

`[AC-50]`（glob 三种 `path` 形态的输出逐条喂 `read` · 工作目录外必须给绝对路径）+
`[AC-51]`（`git_commit` 提交的是会话工作目录那份 · **结构门：声明了 `cwdScoped`**）。
**变异 4/4 全红**。

`[AC-51]` 的结构门是**必须**的：第一版只写了行为判据，而我在写它时手动传了 `cwd`
——即使源码里那个标志**根本没加上**，测试也全绿。这正是「判据看着严、其实没钉住」的又一例。

### 未修（如实记，下一轮）

- `monitor` 的 `path` 仍按自己的 `{cwd}` 解，未走同一个解析器；
- `repo_graph` 的路径是**索引根相对**，`working_directory` 切换后与 `read` 分叉（至少该在输出里声明基准）；
- `subagent_stop` 不认 `task_list` 的 `subagent:<id>` 前缀，且失败时报 `kind=success`（与 `task_stop` 的修法不一致）；
- `worktree` 描述里「用 bash 的 cwd 参数在那边执行」与 policy 的强制覆盖矛盾，应改成「先 `working_directory set`」。

## 演进：`U-30` 留下的 4 条遗留 + `fsync` 开关（2026-11-27，`U-31`）

`U-30` 的跨工具契约核查里我如实记了 4 条未修。这一轮全做掉，并在过程中挖出**第 5、6 条**。

| # | 遗留 | 修法 |
|---|---|---|
| ① | `monitor` 没走共享路径解析器 | 接 `解析路径` + 补 **`pathScoped`**（它此前连**路径门**都不走！）+ `cwdScoped`；注入优先、回退 `opts.cwd`（SDK 直调用法不变） |
| ② | `repo_graph` 是索引根相对，切工作目录后与 `read` 分叉 | `cwdScoped` + 相对路径**先按会话工作目录解析成绝对**、再剥索引根前缀；描述里点明两种基准 |
| ③ | `subagent_stop` 不认 `subagent:<id>` 前缀，且失败报 `success` | 剥前缀（与 `task_stop` 认 `bash:` 同一口径）；没停到改 **`error`** 并区分「不存在」与「已非运行中」 |
| ④ | `worktree` 描述让模型用 `bash` 的 `cwd`，而 policy 会**强制覆盖** | 改成只教真生效的 `working_directory`，并**明说 bash 的 cwd 会被覆盖** |

**`fsync` 开关（用户拍板）**：`DALUO_FSYNC`（`1`/`true`/`on` 开）。走「写 → `fsync` → 关 → `rename`」——
**`fsync` 必须在 `rename` 之前**（先 rename 再 fsync 不保证目录项落盘）。默认关：它是高频操作，
每写都付一次磁盘同步；发布产物/账本这类才值得付。

### 顺带挖出的第 5、6 条

**⑤ 孤儿账本清账不是原子写**（这是**今天三次提交被拦里两次的直接成因**）：
收尸器用 `writeFile`（**就地截断再写**），并发读（每条 CLI/serve 启动都读一遍账本）会撞上「文件是空的」
那几毫秒；进程若恰在那刻崩，**整本账都没了**。改成同目录 tmp + `rename`。

而测试的轮询条件也错：「死 pid 不在」——**空文件也不含它**，于是读到一次空档就 break，
下面「活着的不许动」必然失败。改成「账本非空 **且** 死 pid 不在」。另给测试清理加 `rm` 的
`maxRetries`（删目录与在写目录的固有竞态）。

**⑥ 真机验收闸的 `--fault` 依赖 git 状态**：它靠「清空台账 + 取 `v<上个标签>..HEAD` 的变更文件」造违规，
而**刚发版的瞬间那个范围是空的** ⇒ 清空台账也不产生未覆盖项 ⇒ 闸拿到 `exit 0`，
`check:gates` 报 `red-missing`。改成注入一个**合成的必做面文件**，与 tag 位置无关。

### 判据与变异

`[AC-52]`（fsync 开关：只认 1/true/on、开/关都逐字节正确、**决定真的传到写路径**）·
`[AC-53]`（`subagent_stop`：空/非字符串报错、不存在报 error、前缀与裸 id **逐字同一结果**）·
`[AC-54]`（清账原子性：一边清一边读，**40 轮清账期间读者一次都没读到空**）。**变异 5/5 全红**。

其中 3 处**第一版变异不红**，都是判据不够严：
- 「不接 fsync」——只验内容对不对，关掉 fsync 内容照样对 ⇒ 补观测钩子（照 `setRgProbe` 先例）；
- 「不剥前缀」——`toContain('chr-9')` 对 `subagent:chr-9` 也成立 ⇒ 改成**两条消息逐字相同**；
- 「清账回就地写」——`serve.test.ts` 的轮询已容忍瞬时空档 ⇒ 补一条**直接**验原子性的判据。

## 演进：`U-31` 的**第二轮**对抗审查（2026-11-27）—— 它推翻了我的「变异 5/5 全红」

`U-31` 做完后用户问「做过对抗性测试吗」。**没有** —— 又是 `U-26` 那个漏。补跑之后，审查者**点名推翻**了我
commit message 里的结论：

> 我复现到的是「删 sync 绿、挪序绿、回退 monitor 绿、回退 repo_graph 绿、回退清账 2/8 绿」。

也就是说我那 5 个变异**选得太挑食**：全是我自己觉得「这里会错」的地方。补强后 **8/8 全红**。

### 它抓到的 3 条 P1

| # | 问题 | 现场 |
|---|---|---|
| 1 | **`repo_graph` 相对路径基准回归** | 我上一版**无条件**按会话工作目录 join ⇒「仓库相对」这条本来支持的形态在子目录会话里**回归**（`packages/core/x.ts` 被拼成 `<会话>/packages/core/x.ts` ⇒ 剥不掉根）。修法：**已经是索引键就直接用**；join 结果**只在真命中索引时**采用（否则报错里会出现模型没写过的怪路径） |
| 2 | **`fsync` 的持久化语义不完整** | ① `chmod` 在 `sync` **之后** ⇒ 「数据已落盘、权限位还在页缓存」的窗口；② 只 sync 了 tmp 的数据，**没 sync 目录项**（掉电后可能「文件名没了」）⇒ 补尽力而为的目录 `fsync`（照 `atomic-file.ts` 先例）；③ `config-registry` 里「发布产物、**账本**这类」不成立（账本追加不受这个旋钮管）⇒ 文案收窄 |
| 3 | **判据强度**（最要紧的一条） | 见下表：6 项里有 5 项「改坏也不红」 |

### 「改坏也不红」的清单与补法

| 改动 | 改坏方式 | 修前 | 补法 |
|---|---|---|---|
| ① fsync | 删掉 `fh.sync()` | **绿** | 探针**裹住调用本身**（`触发('sync', () => fh.sync())`）——删掉调用探针也就没了 |
| ① fsync | 把 sync 挪到 rename 之后 | **绿** | 断言**完整阶段顺序** `决定 → sync前/后 → rename前/后` |
| ① fsync | fsync 分支漏 `chmod` | 无判据 | 补「开着时 755 仍保住」 |
| ② monitor | 整段回退旧 `resolve(opts.cwd)` | **绿** | 补「注入的会话目录优先于 `opts.cwd`」 |
| ② monitor | 摘掉 `pathScoped` | 无判据 | 补**结构门**（断言 `pathScoped`/`cwdScoped` 为真） |
| ③ repo_graph | 无条件采用 join 结果 | **绿** | 补「两个都查不到时报错里是模型真写的路径」 |
| ⑤ 清账 | 回退 `writeFile` | 概率性 6/8 | 已有 `[AC-54]` 兜住（本轮重跑红了） |

### 判据

`[AC-55]`（`repo_graph` 两种基准 + 只在命中时采用 join）· `[AC-56]`（`monitor` 的两个声明门 + 注入目录优先）
+ `[AC-52]` 扩充（阶段顺序、关着不许有 sync、权限位）。**变异 8/8 全红**。

### 教训（写在这里，因为它比缺陷值钱）

**变异测试的质量取决于「你选了哪些变异」**。我上一轮 5 个变异全红，读起来很扎实，但它只证明
「我想到的那 5 种错法会被抓到」。**审查者选的是「最自然的 5 种改坏方式」**——删掉一行系统调用、
把两行换个顺序。那些才是最可能被将来的改动引入的错法。

所以：**变异要选「别人会怎么改坏它」，不是「我会怎么改坏它」**。

## 演进：工具名向单字对齐（2026-12-03，`T-04`）

**决定**：`read_file` → `read`、`write_file` → `write`。常量标识仍是 `READ_FILE`/`WRITE_FILE`
（工具名单一来源 = `packages/core/src/agent/tools/names.ts`，值变了、引用点不变）。

**依据**（2026-12-03 直接读参考项目源码，**不含 Tianshu**）：

| 能力 | claudecode | codex | dsh | pi | opencode |
|---|---|---|---|---|---|
| 读 | `Read` | 无（`exec_command` 读） | `read` | `read` | `read` |
| 写 | `Write` | 无（`apply_patch` 改） | `write` | `write` | `write` |

读/写用单字的是 4/4 有该能力的项目；`read_file`/`write_file` 是少数写法。跨 harness 的模型先验
（尤其 Claude Code 的 `Read`/`Write`）落在本仓原本就是「未注册工具」。

**旧名兼容（只读侧；旧名不再注册）**：

- `LEGACY_READ_FILE` / `LEGACY_WRITE_FILE` + `规范工具名(name)`：把旧名映射回规范名，认不出原样返回。
- 接入点（都只在**读旧数据**时用，不参与新调用的派发）：`permission.rules` 匹配、技能 `allowed-tools`、
  `DALUO_TOOL_GROUPS`、压缩「最近写过的文件」、完成门 `collectCalls`、`session-files` 所有权、
  turn-changes、嵌套 `AGENTS.md` 注入、**外挂钩子 matcher**（`hooks/external.ts` 的 `matchesTool`）、
  **agent 档 `tools`**（`profile.ts` 解析期）、技能 `disallowed-tools` 的渲染、`auth stats` 聚合、
  Web 汇总类别。
- **为什么必须做**：`write_file` 是**会改文件**的工具名。旧日志里认不出它 ⇒ 完成门的「改过文件要独立验证」
  静默失效；用户手写的 `deny write_file` 旧规则认不出新名 ⇒ 直接绕过权限。宁可多一条映射，不要静默失效。

**不做**：通用大小写折叠（不区分大小写地查工具名）。MCP / 插件工具可以真的只差大小写（例如 `Read` 与 `read`
同时存在），折叠会静默执行错工具；参考的 5 家没有一家这么做——它们用**显式别名表** + 未命中时的
did-you-mean / 教学提示（见 `spec/tool-registry.md` 的未知工具口径）。

**判据**：`check:tools-table`（22 个工具与 `assembleTools` 最小配置逐行一致）· `npm run typecheck` 0 错误 ·
`tool-names.test.ts` / `permission-rules` / `session-files` / `completion-guard` / `tool-groups` 的旧名用例。
