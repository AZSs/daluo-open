# MCP server 侧：把 daluo 的工具面暴露给别的 agent

> 状态：**accepted（已实现，2026-09-13）**。能力差距审计 B2——审计原话：「MCP 只有 client，无 server 侧 → daluo 的能力不能被其它 agent 消费」。
> 实现：`packages/core/src/mcp/server.ts`（协议）+ `packages/cli/src/mcp.ts`（`daluo mcp`）+ `packages/cli/src/mcp-agent.ts`（`run_agent`）+ `executeCall` 导出（同一条执行路径）。

## Problem Statement

daluo 一直是 MCP **client**（消费别人的 MCP server，`spec/mcp-client.md`），但它自己**不能被消费**：编辑器/其它 harness 无法把 daluo 的工具挂进自己的 agent 循环。参照实读：claudecode 同时有 client 与 `mcp serve`（`src/entrypoints/mcp.ts:47-105`），dsh 有独立的 `@deepseek-ai/dsh-sdk-jsonrpc-server`，codex 的 Python SDK 走 `codex app-server` 的 JSON-RPC——**三家都把自己暴露出去**，只有 daluo 是单向的。

## Solution

一个 MCP server（stdio）：`daluo mcp`。**不需要 LLM 凭证**（它是工具服务，不是 agent 会话）——故与 `ls`/`config` 同列，放在首启引导与 trust 之外/之前的同段处理。

### 决策

| # | 决策 | 理由 |
|---|---|---|
| 1 | **暴露面 = 宿主装配面**（`assembleTools()` 的产物），**不另列清单** | 否则出现「MCP 声称有 X，agent 拿不到 X」的谎报；且工具清单两处维护必然漂移（审计 2026-09-13 已证实这类漂移真发生过：CLI `assembleTools` 与 `server.ts` 各写一份） |
| 2 | **`tools/call` 走同一条 dispatch**（复用 `executeCall`，agent 循环用的那一个） | policy / 文件门 / 去重 / 结果预算都在那条链上——**暴露出去的调用绕不过策略**。直接 `tool.run()` 会绕过 policy，是错的 |
| 3 | **缺省只读收窄**（只暴露 `readOnly` 工具）；`--all-tools` 才放开 | 外部 agent 不该一上来就能在用户机器上跑 bash / 改文件。收窄与放开都是**显式**的 |
| 4 | 暴露面是**白名单边界**：`tools/call` 对不在暴露面的名字一律拒（`-32602`），不落到执行器 | 安全边界不能建立在「模型不会去调」上（与 team/task 的授权检查同源） |
| 5 | **协议严格镜像本仓 client**（NDJSON JSON-RPC；`initialize` → `notifications/initialized` → `tools/list` → `tools/call`；`tools/list` 回 `{tools:[{name,description,inputSchema}]}`，`tools/call` 回 `{content:[{type:'text',text}],isError?}`） | **对手方现成**：端到端验收直接拿 `McpStdioClient` 打本 server，协议一致与否由它判，不是我自说自话 |
| 6 | **stdout 只写 JSON**；坏行回 `-32700` 不影响后续 | claudecode `structuredIO` 的教训（非 JSON 噪音污染流） |
| 7 | `serverInfo.version` **读本包 package.json**（单一来源） | 参照 dsh 的反面教训：它 `serverInfo.version` 硬编码 `'0.0.1'` 且客户端不校验，等于写假版本号 |
| 8 | `readSet`/`fileState` 在**服务生命周期内共用一份** | 否则「先 read 再 write」的 read-first 门对外部客户端**永远不可通过**（每次调用都当新会话 = 永远首次读） |
| 9 | 退出时 `registry.disposeAll()` + `assembly.close()` | 装配会拉起 LSP server / MCP client / 检索索引——不关就是孤儿子进程（真实事故类型已在 PEERS_DIR/sqlite 上出现过） |
| 10 | **`run_agent` 无条件入册**（`tools` 数组里恒有），靠 `readOnly: false` + 缺省只读收窄自动挡住，`--all-tools` 才暴露 | 暴露边界**复用既有语义**，不为它新加开关；也不需要「默认清单 / 全量清单」两处维护（那正是决策 1 要避免的漂移） |
| 11 | **请求串行、通知不排队**：`tools/call` 进串行队列，`notifications/*` 立即处理 | 第一版是「读到一条就 `await` 一条」——读循环卡在在飞长任务上，`notifications/cancelled` 读不进来，**取消形同虚设**（run_agent 可能跑几分钟）。串行队列同时保住工具调用之间不并发交错共享的 `readSet`/`fileState` |

### `run_agent`：把 daluo 当 **agent** 用（B2 的另一半）

前面几条把 daluo 当**工具提供者**；`run_agent` 反过来——外部 harness 把「跑一次 daluo 会话」当成一个工具调。四条命脉（缺一条就不可用）：

| # | 决策 | 理由 |
|---|---|---|
| 12 | **凭证惰性**：`DALUO_LLM_*` 缺失不在启动时报错，而是**调用时**回可读错误 | `daluo mcp` 是工具服务，纯列工具/调只读工具**不需要 key**；启动即 fail loud 会把「只想用它的 grep」的客户端一起挡在门外 |
| 13 | **进度外发**：工具的 call/result 经 MCP `notifications/message` 通知客户端（`⚙/⚠`，与本仓 CLI 同一信号源） | 长任务里客户端只能干等数十秒（与 G2 工具进度同因）；通知无 id，客户端忽略也无害 |
| 14 | **取消**：`ctx.signal` 贯穿到 `runner.run`，客户端发 `notifications/cancelled` 即止损（并回一条中继通知，不留空白等待） | 长任务不能停 = 不可用（用户按了停止却还在烧 token/改文件） |
| 15 | **会话复用**：`session_file` 指定已有会话 → 续跑（上下文保留）；**路径必须落在本项目 `.daluo/sessions/` 内**，否则拒 | 白名单是安全边界：不做校验，外部客户端就能让 agent 往任意路径追加写入。缺省不传 → `makeNewSessionLogFile` 生成新会话 |
| 16 | 它**不走 policy 那条 dispatch**（按次构造、直接 `tool.run`），但**内部自己带着 policy**：会话里的 `decision` 就是同一份 `applyDefaultPolicy` 的 Context | 它执行的不是一个工具调用，而是一整个会话——会话内的每次工具调用仍受策略约束；把它塞进外层 `executeCall` 反而会叠加文件门/去重（外层状态与内层会话无关） |

### 暴露边界（刻意）

**只暴露 `assembleTools()` 的产物**，即「这台机器上的工具面」（read_file/grep/glob/…）。

**不外露 runner 注册的循环内建**：`todo_write` / `goal` / `plan` / `verify_work` / `declare_unverifiable`——它们是**agent 循环的脚手架**（进度清单、目标契约、完成核验），外部 agent 有自己那套；把 daluo 的循环纪律强加给别的 harness 没有意义。

### 顺带修：`web_fetch` 的 `readOnly` 标错（契约冲突 + 安全后果）

`web-fetch.ts` 原标 `readOnly: true`，而契约（`agent/tool.ts:19`）写明「只读 = 无外部世界副作用（**不写网络**）」。**真实后果**：`policy.ts:127` 对 `readOnly` 工具在 `read-only` profile 下**自动放行** → 「只读档」实际允许向任意 URL 发请求（数据可编码进 URL 外泄）；同时 MCP 默认只读暴露面会把它透给外部 agent。做 B2 清点暴露面时暴露 → 改为 `false`（该工具既无注释说明该标记，`spec/web-fetch.md` 也未提，判为疏漏而非有意取舍）。**连带影响**：read-only profile 下改为走 ask/deny；plan 模式不再放行（PLAN_PROMPT 的只读探索只列 read/grep/glob）；它开始计入「动过手须声明完成」。

## Testing 判据

- **单元**（`packages/core/test/mcp/server.test.ts` 13 例）：`exposedTools` 收窄；`initialize` 回 protocolVersion/capabilities/serverInfo；通知不回包；`tools/list` 形状；`tools/call` 成功/`isError`/白名单拒绝（**且执行器不被调用**）/放开后可调；`-32601/-32602/-32603/-32600`；stdio 逐行处理 + 坏行 `-32700` + **每行都是合法 JSON**；**在飞长任务能被 `notifications/cancelled` 中止**（且中途有进度通知、取消有中继通知、请求仍有响应）；单条请求抛错不阻断后续。
- **单元**（`packages/cli/test/mcp-agent.test.ts` 5 例）：`readOnly: false`（默认收窄必须挡住它）；`prompt` 必填/过长；`session_file` 越界（项目外 / 路径穿越 / 项目内但不在 sessions）一律拒**且先于凭证检查**；合法 `session_file` → 走到「缺 LLM 凭证」；无 `session_file` → 同样惰性报错。
- **E2E**（`packages/cli/test/mcp-server.test.ts` 8 例，**用本仓 `McpStdioClient` 打自己的 server**）：只读收窄（write_file/edit/multiedit/bash/web_fetch 均不出现）；`read_file` 真读到文件；未暴露工具被拒（`bash` / `write_file`）；`--all-tools` 后 `bash` 真跑；握手 + 列工具成功；`run_agent` 默认不在暴露面且调用被拒；**`--all-tools` 下 `run_agent` 真跑一次会话**（本地 mock LLM HTTP server）→ 回回复、给会话文件线索、会话日志落盘在本项目 `.daluo/sessions/`；缺凭证回可读错误。
- 真实进程：E2E 里 `process.execPath packages/cli/src/run.ts mcp --trust`（子进程 + 真 stdio），不是内存 mock；`run_agent` 那条连 LLM 都是真 HTTP（只是服务端是本地 mock），不是桩。

### 变异验证（取消链路）

把通知也塞进串行队列（即退化成第一版「读到一条 await 一条」）→ 「在飞长任务能被取消」用例**超时红**（5s timeout，任务永远不结束）。证明该用例钉的正是「通知不被长任务挡住」这条性质，不是摆设。

## Out of Scope

- **MCP 的另外两个原语**（resources / prompts）：v1 只做 tools。
- **HTTP/SSE 传输**：v1 只做 stdio（编辑器嵌入的主形态）。
- **鉴权**：stdio 由宿主进程边界隔离，不做额外鉴权；HTTP 传输时再说。
- **`run_agent` 的 `--resume` 同源语义**：当前续跑靠显式传 `session_file`（客户端自己记），不做服务端会话列表/自动恢复——那要 server 侧持有会话注册表，等有真实需求再定。

## 演进：stdin 里的合法 JSON 标量 + 末行无换行（2026-11-16，issue #34 / #35）

> 这一节已迁出（2026-11）：正文见 `mcp-server-history.md`（同名小节）。
