# B1 CLI 完整形态（会话列表 + 错误分类 + 参数完善）

> 状态：**accepted（实现验证 2026-09-09）**。roadmap 阶段 B B1——产品壳第一块。从「run/chat 单会话薄壳」到「能管理多会话的 CLI」。
> 完成判据（roadmap）：**CLI 能管理多会话**（`daluo ls` 列出历史会话 + 输出 logFile 供 `chat --resume` 续跑）。自审：产品壳真用上核心能力（ls 摘要经 EventLog.restore fold 态，非空壳重造）。

## Problem Statement

当前 `daluo` 只有 `run "<prompt>"` 与 `chat [--resume <log>]`——会话落在 `.daluo/sessions/s-<ts>.jsonl` 后没有视图：用户不知道有哪些历史会话、哪个在续跑什么任务；遇到错误只有一行 message，无法区分「缺配置 / 日志损坏 / 网络挂了 / 用法错了」，排障全靠猜。需要 CLI 完整形态：能**列出/管理多会话**，**错误分类给出可操作提示**，**参数/usage 完善**。

## Solution

### 1. `daluo ls`：会话列表（判据核心——管理多会话）

列出 `cwd/.daluo/sessions/*.jsonl` 的每个会话：

```
$ daluo ls
s-1690000000000.jsonl  会话 s-1690000000000  12 事件  2026-09-09T10:00  「读 data.txt 并告诉我内容」
s-1690000000001.jsonl  会话 s-1690000000001   3 事件  2026-09-09T09:30  「帮我写个脚本」    [corrupt]
```

- 每会话：logFile（basename）、sessionId、事件数、lastActive（mtime）、摘要（fold 态末条消息——user 原句或 assistant 文本，截断）。
- **摘要经 `EventLog.restore` fold 态取**（真用核心——不是自己 parse JSONL 拼凑）；单个会话损坏（restore throw）→ 标 `[corrupt]` 继续列其他，不中断整表。
- sort：lastActive desc。无会话 → 提示「无历史会话（.daluo/sessions 空）」。
- ls 输出 logFile 名供 `daluo chat --resume <logFile>` 续跑——闭环「管理多会话」。

### 2. 错误分类 + exit codes

CLI 顶层统一分类，每类可操作 hint + 稳定退出码（脚本可判）。**码表单一来源 = `packages/cli/src/exit-codes.ts` 的 `EXIT`**——上游教材是 **gemini-cli headless**（`.scratch/agent-gap-research/C-competitors.md:422`，出处 `docs/cli/headless.md`）：`0` 成功 / `1` 一般错误或 API 失败 / **`42` 输入错误** / **`53` 超出轮数限制**；本仓另加三个更细的档（都属「非 0 = 失败」，与上面四个不冲突）：`3` 配置 / `4` 日志损坏 / `130` 用户中断。

| kind | 识别 | exit | hint |
|---|---|---|---|
| `usage` | **输入错误**：缺命令/缺 prompt/未知命令/未知动作/参数非法（含带值选项缺值） | **42** | usage 文本 |
| `config` | zod 缺 `DALUO_LLM_*`（loadLlmConfig throw 的 issue path） | 3 | 项目根 `.env` 或环境配 `DALUO_LLM_BASE_URL/API_KEY/MODEL` |
| `corrupt` | session log 损坏 / format version（EventLog restore throw） | 4 | 日志文件损坏（路径）；可忽略/删 |
| `network` | fetch 失败 / ECONNREFUSED / 连接 | 1 | 检查网络 / base URL |
| `timeout` | **`LlmTimeoutError`（按类名）** / `TimeoutError` / 超时文案 | 1 | 重试或调大超时 |
| `interrupted` | `AbortError` / `user-interrupt`（**用户中断，不是超时**） | 130 | 不提示重试（那是误导） |
| `rate-limit` | 429（消费 `classifyLlmError`，2026-09-28 加） | 1 | 稍后重试；可换模型 |
| `auth` | 401 / 403 | 1 | 检查 API Key |
| `model-output` | `LlmToolArgsError`：模型吐的**工具参数**不是合法 JSON（2026-10-22，issue #5） | 1 | 重跑一次（采样抖动，**不是**配置问题） |
| `truncated` | `LlmToolArgsError` 且 `finish_reason=length`：输出**被 max_tokens 截断**（2026-10-23，issue #9） | 1 | 调大输出上限（**不要**自动重试：同配置还会断） |
| `unknown` | 其他 | 1 | 错误 message |

- 纯函数 `classifyCliError(error)` 可测；`main` 接线统一打印 `daluo: <分类消息>` + hint，`process.exit(code)`。
- **识别按类名，不按文案**（2026-09-21 订正）：超时那条原先只认 `TimeoutError` + 文案里的 `timeout`，
  而两条超时路径只有一条的文案恰好含 `timeout`——流式 idle watchdog 的原文是
  `LLM streaming: idle 超过 Xms 无数据（watchdog）`（一个 timeout 字样都没有）⇒ 落到 `unknown`：
  退出码仍是 1，但 kind 与 hint 全错（用户看不到「可重试」）。**文案匹配只留作兜底。**
  （上表里 `interrupted` 那一行也据此补上——原先写成 `timeout | AbortError`，与「中断必须与超时分开」自相矛盾。）
- **端到端判据**（`packages/cli/test/exit-code-e2e.test.ts`，2026-09-21 加）：真起子进程量 **network(1)
  / timeout(1) / config(3)** 三档。此前只有纯函数单测——「`run` 这条路真的把错误抛到顶层、
  `main().catch` 真的按分类退出」一句都没被钉住（TODO 里那条「致命错误仍 exit 0」正是因此
  既无法复现也无法防回归）。变异（把 `process.exit(classified.exitCode)` 改成 `process.exit(0)`）三档全红。
- **仍未定（口径项，证据与复现见 `.scratch/llm-exit-code/README.md`）**：
  ① **子运行**里的致命错误（子代理超时）被 `subagent.ts:227` 当作**普通工具失败**吸收 ⇒
  主 run 正常收尾 ⇒ 进程 **exit 0**（已复现：主 run 派子代理 → 子代理请求挂住 → 主 run 继续收尾）；
  ② `daluo run` 现在**完全不看 `stopReason`** ⇒ 被预算截断 / 目标未确认完成 / 循环熔断这些
  「没真正干完」的收尾也都是 0。两条都要不要映射成非 0（以及会不会带来「模型重试成功也非 0」的假红），
  是**产品口径**，未自作主张。

### 2.1 `daluo run` 的**收尾退出码**：按**终态**判（2026-09-21 定，依据上游实读）

**口径**：`run` 收尾时按结构化 `RunStopReason` 决定退出码——**唯一算成功的档是 `plan-submitted`**
（有意收尾：已交计划）；**`budget-turns`（轮数耗尽）单列成 `53`**（上游 gemini-cli headless 把
「超出轮数限制」单列，见 §2 码表），其余各档（预算 token/时间 / 目标未确认 / 循环熔断 / 计划未收敛 /
溢出熔断）仍 **1**；没有 `stopReason` = 正常跑完 = 0。致命错误仍走上面的分类器（42/1/3/4/130）。

**上游依据（逐行读过，不凭记忆）**——claudecode 是本仓指定的教材：

| 上游位置 | 事实 |
|---|---|
| `src/cli/print.ts:965` | 退出码由**终态**定：`lastMessage?.is_error ? 1 : 0`（不是「进程有没有崩」） |
| `src/QueryEngine.ts:853` | `error_max_turns` 那个 result **`is_error: true`** ⇒ 轮次耗尽 = 非 0 |
| `src/QueryEngine.ts:1085` | `error_during_execution`（终态无效）⇒ 非 0 |
| `src/utils/queryHelpers.ts:56` | `isResultSuccessful`：终态是「assistant 文本/思考」或「整条 user 全是 tool_result」或 `stop_reason === 'end_turn'` 才算成功 |

⇒ 两条推论都按上游结掉（此前 TODO 里那半条「口径待定」）：
1. **「没干完」也是非 0**（轮次/预算耗尽在上游就是 `is_error`）——daluo 此前**完全不看 `stopReason`**，
   于是这类收尾全是 0，现按 `errors.ts` 的 `STOP_REASON_EXIT_CODES` 映射成 1。
2. **子运行里的失败被模型吸收、而整轮以有效终态收尾 ⇒ 仍是 0**（上游判的是终态，不是「过程中报没报过错」；
   `isResultSuccessful` 那段注释里专门给「子代理结果回来的那一轮模型没话可说」开了 carve-out）。
   daluo 与之一致 ⇒ **不改**。子运行失败的事实由日志承担可见性（`subagent/report` 事件 + 工具失败行），
   不靠退出码表达。

**「新档必须显式站队」是类型闸**：映射写成 `Record<RunStopReason, number>`（`packages/cli/src/errors.ts`），
将来给 `RunStopReason` 加一档而不在这里表态 ⇒ `npm run typecheck` 报 TS2741（**已验红**：临时加一档 ⇒
`error TS2741: Property '"fake-new-reason-for-gate-check"' is missing…`）。不靠自觉、也不靠运行期抽查——
默认值会把新档**静默**归进某一侧，而漏报失败正是这条要防的事。

**判据**：`packages/cli/test/errors.test.ts`（映射表逐档钉 + 唯一成功档是 `plan-submitted`）、
`packages/cli/test/exit-code-e2e.test.ts`（**真子进程**：撞轮次预算 ⇒ 1 + 一行说明；**阴性对照**：
正常收尾 ⇒ 0，防「修成一律非 0」）。**变异**：把 `run` 里的映射去掉 ⇒ 预算那条红
（`expected +0 to be 1`，与 09-14 那条 TODO 的症状**同一签名**）、另三条致命错误判据仍绿（判据有区分度）。

### 3. 参数/usage 完善

- usage 文本列全命令：`daluo run "<prompt>"` / `daluo chat [--resume <log>]` / `daluo tui` / `daluo ls` /
  **`daluo usage [<会话文件>]`**（2026-09-14 加：会话 token 用量表，消费 `message/assistant.usage`——
  见 spec/session-event.md 演进节）/ `daluo mcp` / `daluo config`。
- run 无 prompt、未知命令 → usage（exit 42，fail loud——现状已如此，整理进 usage）。
- **flag 语义（2026-09-15 补）**：未知 `--flag` 按**布尔语义**处理、**不消费**后续位置参数
  （`--dry-run dir` 的 `dir` 仍是位置参数——只有显式注册的带值选项才吃值）；
  带值选项（如 `--resume`）**缺值一律报错 exit 42**，不静默降级成 flag
  （否则 `daluo run "问" --resume` 会静默开新会话，丢了 resume 意图——对齐 chat 的
  `--resume 文件不存在 → fail loud` 精神）。`parseCliArgs` 接受按命令注入的 `valueOptions`
  （如 workspace 的 `--title`/`--before`），子命令不另起第二套解析器。
- **`--version` / `-V`（2026-11-01 补）**：只报版本号（`daluo <version>`，版本号单一来源是
  `packages/cli/src/version.ts`）后 exit 0，**不触发凭证引导**——与 `ls`/`usage`/`doctor` 同属
  「只读、无参数、不碰配置」的命令。此前只认子命令，`daluo --version` 落「未知命令 · --version」
  exit 42（0.1.4 真实安装实测），装完无法核对版本。
- **`--help` / `-h`（2026-11-01 补）**：把用法打到 **stdout** 后 exit 0——**显式求助不是错误**；
  此前落「未知命令 --help」exit 42，`daluo --help | less` 会直接断。**未知命令**仍是
  stderr + exit 42（用法文本只此一份，`用法()` 由两条路共用）。
- **`--permission-mode <default|acceptEdits|bypassPermissions|plan|dontAsk>`（2026-11-25 补，同日补齐五档）**：
  命令行权限档（对齐 claudecode 的同名 flag 集合）。
  `default` = **完全按 env**（`DALUO_PROFILE` + `DALUO_DANGER`；缺省已是 `danger-full`）——这一档不改任何东西，
  写了它等于没写（但**会**压过 `--permission-mode` 之外的其它来源，语义要清楚：它是显式选择「按 env」）；
  `acceptEdits` = `workspace` 档 + **文件写自动**
  （`PolicyConfig.autoApproveEdits`）；`bypassPermissions` = **危险模式**（不挂 Guardian + 档位固定
  `danger-full`，与 `DALUO_DANGER=1` 同义）**并且不再问**——所有走到 `问()` 的确认直接放行
  （`PolicyConfig.autoApproveAsks`），**硬墙一个不少**（禁命令 / 跨根写 / 凭据短名单仍在 `问()` 之前 return）；
  **重复调用确认也不挂**（否则「又在原地打转」的那一下仍会弹）。
  **`plan`** = 无条件进计划模式（`planMode: 'always'`），提交计划后**继续实现**——与 `--plan` 的区别是后者设
  `planOnly`（只要计划、交完即收尾）。**注意它的实现阶段沿用 env 档**：缺省 env（`danger-full`）下
  `--permission-mode plan` = 「只读规划 → 全自动实现」；要「规划 + 逐条问」就同时给
  `DALUO_PROFILE=workspace`。**`dontAsk`** = **不弹、直接拒**（`PolicyConfig.autoDenyAsks`）：
  CI 里配只读工具最实用——需要确认的动作立刻失败并给「换一个不需要确认的做法」的指引，而不是等人超时。
  **它不改档位**（档位与危险模式都照 env）：这一档只承诺「不弹」——本来要问的直接拒，本来不问的照常放行；
  所以 CI 的正确用法是**组合** `DALUO_PROFILE=read-only --permission-mode dontAsk`。该档下三条侧路
  （Guardian 确认 / 「原地打转」确认条 / `escalate` 工具）与 CUA 的首次同意**都不挂**，且 `setupSession`
  会把 `confirm` 从返回值摘掉（入口天然不递通道 ⇒ 插件返回的 ask 也 fail-closed）。
  `PolicyConfig` 上 `autoApproveAsks` 与 `autoDenyAsks` 同给时 **deny 优先**（保守；CLI 的两个枚举值互斥，
  给不出这种组合，这里是给直接构造 `PolicyConfig` 的调用方的口径）。缺值 / 非法值一律 fail loud（42）。
  **命令行压过 env**（`default` 除外——它就是「按 env」；`dontAsk` 只压「问的行为」，不压档位）。
- **裸命令 `daluo`（2026-11-25 补）**：**交互式终端里 = 进 TUI**（等价 `daluo tui`；信任门与
  凭证引导照旧先走，它们位于 tui 分支之前）。**非 TTY 仍是用法错 42**，但消息改成「缺少命令」
  而不是 `未知命令 undefined`——没有终端就起不了面板，把「忘了给子命令」静默变成挂起等输入
  才是更糟的失败。

### 配置管理的最小落点

roadmap B1 列「配置管理」——v1 落成**错误分类的 config 分支**（缺 key 给可操作的 `.env` 指引）。独立 `daluo config` 子命令/查看/编辑 UI 超判据，不做（记 Out of Scope）。

## Testing Decisions

- **在哪测**：`packages/cli/test/ls.test.ts`（7 用例）+ `packages/cli/test/errors.test.ts`（6 用例）（纯函数；vitest 根跑已含 cli）。
- **ls 测试**：seedSession（EventLog.append）造 2 会话 → listSessions 按 lastActive desc + fold 态末条消息摘要正确（末条 assistant text / user 原句两况）；空目录/目录不存在 → []；损坏文件 → 标 corrupt 且不中断其它会话；非 .jsonl 忽略。
- **错误分类测试**：真实错误形态——`loadLlmConfig({})` zod throw（config, exit 3）、`EventLog.restore` 损坏日志 throw（corrupt, exit 4）、`new Error('fetch failed', {cause: ECONNREFUSED})`（network, exit 1）、AbortError（interrupted, exit 130）、unknown（exit 1）；非 Error 字符串兜底不崩。
- **接线**：run.ts 顶层 catch 用 classifyCliError 打印 hint + `process.exit(exitCode)`；usage（无命令/无 prompt/未知命令）exit 42。chat 的 `--resume` 文件不存在仍 throw → unknown（参数/文件环境错，不做 usage 特判）。
- **seam 确认**：listSessions(sessionsDir)/summarize/truncate + classifyCliError(error) 纯函数——不碰 process.cwd/exit，可注入可测；printSessions 是薄打印壳。

## Out of Scope

- TUI（B2）、server（B3）。
- 独立 `daluo config` 子命令（配置管理=config 错误提示，编辑 UI 后续）。
- ls 的全文 fold 摘要/过滤/分页（v1 末条消息采样够管理；大目录性能优化后续）。
- 会话删除/归档命令（roadmap 判据「管理多会话」= 列出 + 续跑，删除 **②排低**）。

## Further Notes

- **真用核心**：ls 摘要经 EventLog.restore（fold/snapshot/state），不是空壳重造解析；corrupt 单会话容错是管理视图该有的韧性（ls 不该被一个坏会话炸掉整表）。
- 防糊弄：ls 测试断言「会话 A 的摘要 = A 会话 fold 态末条消息」，证明真从日志重放而非假列。

## 演进

> 这一节已迁出（2026-11）：正文见 `b1-cli-history.md`（同名小节）。

## 演进：产品壳与集成面十八条（`G9-01`/`04`/`05`/`08`/`09`/`11`/`18`/`29`/`30`/`31`/`42`/`44`/`45`/`46`/`47`/`48`/`52`/`55`，2026-10-14 第 123 批）

> 这一节已迁出（2026-11）：正文见 `b1-cli-history.md`（同名小节）。

## 演进：`--version` / `--help`（2026-11-01）

> 这一节已迁出（2026-11）：正文见 `b1-cli-history.md`（同名小节）。

## 演进：`daluo run --workflow <流程名>`（2026-11-09）

> 这一节已迁出（2026-11）：正文见 `b1-cli-history.md`（同名小节）。


## 演进：`--resolve-unknown`（`P0-2`，2026-11-19）

续跑一条「上一回合有结果未知调用」的日志时，`run` / `chat` / `tui` 缺省**拒绝推进**：
非 0 退出（`stopReason: 'unknown-outcome'` → `EXIT.error`，见 `errors.ts` 的 `STOP_REASON_EXIT_CODES`），
stdout 给出「先查实际状态、再用 `--resolve-unknown` 重跑」的指引，日志不写任何事件。
带 `--resolve-unknown` ⇒ 把这些调用按「结果未知」登记进日志（`P0-1` 的 `tool-outcome-unknown`）
并正常跑完。结构化输出里 `stopReason` 让脚本能把它与预算/网络类失败分开（退出码同属 1）。
