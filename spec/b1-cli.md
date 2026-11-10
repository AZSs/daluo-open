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
  此前落「未知命令 --help」exit 42，`daluo --help | less` 会直接断。无参数 / 未知命令仍是
  stderr + exit 42（用法文本只此一份，`用法()` 由两条路共用）。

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

### 2026-09-29：退出码规范化（`G9-03`）——输入错误 `42` / 轮数超限 `53` 单列

**问题**：`run` 收了尾但「没干完」时，`budget-turns`（轮数耗尽）与一般错误同为 `1` ⇒ 脚本/CI **分不出
「撞了轮数上限」和「网络挂了」**；而「输入错误」当时是 `2`，其码值只是本仓约定，不是从上游取的契约。
上游 gemini-cli headless 把这两类**单列**（`42` / `53`）。

**做法**：把码值收敛成**一张表**——新增 `packages/cli/src/exit-codes.ts` 的 `EXIT`
（`ok` 0 / `error` 1 / `config` 3 / `corrupt` 4 / `input` 42 / `turnLimit` 53 / `interrupted` 130），
`errors.ts`（含 `STOP_REASON_EXIT_CODES`）与八个子命令模块（`run` / `auth` / `memory-grants` / `queue` /
`rewind` / `session` / `workspace` / `worktree`）**一律改为引用常量**，不再散落字面量。

**破坏性变更（干净，不留兼容层）**：
- 输入错误的码 **`2` → `42`**（顶层 usage 与各子命令的用法错一并改，避免「同一语义两个码」）。
- `budget-turns` 的码 **`1` → `53`**；其余 stopReason 仍 `1`。
- 其余档（`0` / `1` / `3` / `4` / `130`）**值不变**，只在语义上明确它们同属「非 0 = 失败」这一族。

**边界（如实记）**：
- 不是所有 `2` 都属于本仓 CLI 退出码：`bash` 工具里被调命令的 `2`（`spec/bash-background.md`）、
  打包/闸脚本自身的 `2`（`spec/sandbox.md` / `spec/completeness-gate.md` / `spec/tech-stack.md`）
  **都不是 CLI 退出码**，一个都没动。
- `packages/cli/src/tui/keys.ts` 里那个 `return 2` 是 **UTF-8 字节长度**，不是退出码 —— 不动。

**判据**：`packages/cli/test/errors.test.ts`（`EXIT` 表逐值钉 + `budget-turns` → 53 + 其余档 → 1 +
唯一成功档 `plan-submitted`）、`packages/cli/test/exit-code-e2e.test.ts`（真子进程：撞轮次预算 → **53**；
**新**：无 prompt 的用法错 → **42**）。

### 2026-09-29：`run` 新增 `--output-format`（`G9-02`，结构化输出）

`daluo run` 多一个**带值选项** `--output-format <text|json|stream-json>`（缺省 `text`）。
契约、`result` 对象 schema、`stream-json` 的「**流 ≡ 日志**」不变式、stdout 卫生与失败语义
（失败不写半成品 JSON）**全文在 `spec/cli-structured-output.md`**，本节不重复。

对本文件的两点影响：
- §3 的 **flag 语义**多一个带值选项：`--output-format` **缺值 / 非法值一律 exit 42**（与 `--resume` 缺值同档），
  由 `parseCliArgs(args, { valueOptions: [...VALUE_OPTIONS, 'output-format'] })` 处理（`args.ts` 的
  `VALUE_OPTIONS` 改为**导出**，供子命令增量注册——不再抄第二份带值选项清单）；usage 文本同步列上。
- **`text` 档（缺省）行为逐字不变**（含 `日志: <path>` 仍在 stdout）——老档没有被顺手改掉。

### 演进：`--debug` 调试通道（2026-10-13，`TODO.md` 的 `G8-09`）

上游三家都有 debug 入口（claudecode `--debug`、`/debug-config`；codex `debug *`）。daluo 此前**没有统一的调试开关**——
要看「这一轮用的哪个模型、烧了多少 token、缓存为什么断」得去翻会话日志（`daluo log`）或自己 parse `stream-json`。

- **落法：只复用既有信号，不新开诊断源。** 那些事实**已经**在事件流里（`message/assistant.model` / `.usage`、
  `prompt/cache-break`、`session/model-changed`、以及 2026-10-14 追加的 `compaction/summary.summarySource`
  ——**压缩降级**那一档，`G1-43`）。`--debug` 走 `RunInput.onEvent`——**与 `--output-format stream-json`
  用的是同一条接缝**——把它们翻成一行一条写 **stderr**（`packages/cli/src/debug-channel.ts` 是纯格式化器，可单测）。
- **两条硬边界（有意）**：
  ① **不出正文 / 思维链**——只出模型名、token 计数、缓存断裂的**指纹**；调试通道一旦能出内容，它就成了泄漏面。
  ② **不认识的事件不发声**（`debugLine` 对其余类型返回 `undefined`）——否则它会慢慢长成「第二份阅读视图」，
     而本仓明令禁止同一语义两张表（`spec/session-log-inspect.md` 的同一条理由）。
- **通道卫生**：诊断行**只写 stderr**。与 `stream-json` **可叠加**（那条仍只写 stdout）；`text` 档 stdout 逐字不变。
- **缺省关**：不开 `--debug` 时**一行都不多**（阴性对照已入判据）。
- **判据**：`packages/cli/test/debug-channel.test.ts`（6 条：模型 + 计数、含缓存命中；**不出正文**；没账不编；
  模型切换 / 缓存断裂各一行；**压缩降级才出声**（`rule-degraded` 报一行，`rule`/`llm`/`explicit`/缺字段一律不报）；
  其余事件不发声）+ `packages/cli/test/debug-e2e.test.ts`（**真子进程**：`[debug]` 只在 stderr、
  stdout 干净、不开 `--debug` 时零行）+ `packages/cli/test/chat.test.ts` 一条（`chatLoop` 直驱：
  诊断写**调试出口**、不进正常输出 `write`）。
- **覆盖面（2026-10-13 追加）**：`daluo run`（真子进程判据）与 **`daluo chat`**（`chatLoop` 直驱判据）都已接。
  `chat` 走**独立调试出口** `writeDebug`（缺省 stderr），与 `write`（正常输出）分开。
  **仍未接**：`tui`（有自己的渲染器；它不是上游点名的 debug 入口，属统一性上的欠账，**如实记**）。
  > 试过给 `chat` 写子进程判据，**跑不通也不该跑通**：非 TTY 下 `chat` 不跑回合（mock 收到 0 个请求）
  > ⇒ 那类判据只能是假的。改走 `chatLoop` 直驱（同 `chat.test.ts` 的既有范式）。

### 演进：`/debug-config` —— 把「生效配置」摊开（2026-10-13，`G8-09`）

上游点名的第二个 debug 入口。此前「我这次到底用的哪个模型 / 什么档位 / 有没有定价 / 预算多少」**只能靠回忆**
（`daluo doctor` 说的是日志落点与环境健康，`daluo usage` 说的是用量——都不是「生效配置」）。

- **内容**（`packages/cli/src/debug-config.ts`，**纯函数**）：模型 / 权限档 / **定价（没配要连带说清后果：
  成本列不出现、`maxCost` 会在装配期报错）** / 运行预算（只列设过的维度，一个都没设 ⇒ 明说「无限制」）/
  上下文窗口与保留条数 / 计划模式 / 目标模式 / 项目规范是否读到。
- **注册在装配处、不进 core 的内置集**：它的内容**宿主专属**（要模型 / env 档位 / 预算 / 定价），
  而 core 的内置集会被 Web 面（`/commands` 端点）复用——那边的「配置面」不是同一回事。宿主用
  `describeConfig` 注入渲染器；**没注入就如实说「本入口没有可展示的配置面」**，不编。
- **值来自真装配**（`llm.model` / `s.profile` / `s.budget` / `s.pricing` / `s.compact` / `s.planMode` / `s.goalMode`），
  不另读一遍环境——否则「打印的配置」与「实际跑的配置」会漂。
- **判据**：`packages/cli/test/debug-config.test.ts`（3 条纯函数：摊开生效值；**没配定价要说清后果**；预算只列设过的维度）+ `chat.test.ts` 一条（宿主渲染器真被调到，且**只发 1 次 LLM 请求**——斜杠命令是宿主动作）。
- **边界**：**空会话不能执行**（registry 既有语义：还没身份）；Web 面**没有**这个命令（见上一条理由）。

---

## 演进：产品壳与集成面十八条（`G9-01`/`04`/`05`/`08`/`09`/`11`/`18`/`29`/`30`/`31`/`42`/`44`/`45`/`46`/`47`/`48`/`52`/`55`，2026-10-14 第 123 批）

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G9-01` 非交互 / 脚本入口（`-p`、`exec`、`run`、`-x`、`--message`） | **已在（入口名不同）**：`daluo run`（一次性、非交互是**缺省**）+ `daluo chat`（交互）+ `--output-format text|json|stream-json` 结构化档；**没有** `-p`/`-x`/`--message` 这些上游别名（多一个别名就多一条「它和谁等价」的说明）。判据：`cli/test/run-args.test.ts` + `structured-output-e2e.test.ts` |
| `G9-04` 非交互下的程序化凭据（API key 环境变量；主动拒绝短命 session token） | **已在（形态不同）**：凭据链 = **`process.env` > 用户配置 > 项目 `.env`**（`resolveLlmEnv`），`DALUO_LLM_API_KEY` 是程序化入口；「短命 session token」在上游是**用会话令牌冒充 API key** 的形态 —— 本仓的 `launchToken` 只用于**网页侧**鉴权（与 LLM 凭据是两套，互不相干）⇒ 不存在那种混用 |
| `G9-05` CI 集成与 GitHub Actions 专门文档 | **不做**：`.github/` 已于 2026-11-10 删除（最后剩的 `pages.yml` 在私有仓库 + 免费 plan 下必然 422），**CI 更早就按用户决定撤销**（`spec/product-v1.md` 记过）；专门文档要配一套**真跑过**的流水线，否则就是「文档里有的流程没人跑」。**触发条件**：真恢复 CI（或用户要一份可复制的流水线模板）时 ⇒ 先跑通一条最小流水线再写文档 |
| `G9-07` 插件加载与回合启动的竞态开关（默认 10s、上限 300、0 关闭） | **已落（本片真改动）**：见 `spec/plugin-system.md` 第 123 批（`loadPlugins` 的 `deadlineMs` + `DALUO_PLUGIN_LOAD_TIMEOUT_MS`（10s / 300s 上限 / 0 关）+ 登记 + 判据 + 变异 3/3 真红） |
| `G9-08` 重定向 stdout 即自动进入非交互模式 | **形态不同**：本仓由**命令**决定形态（`run` 非交互、`chat`/`tui` 交互），不按「stdout 是不是 TTY」猜 —— 猜错的两个方向都糟（管道里冒出交互 UI / 终端里少画界面）。判据：`stdout-guard.test.ts`（`daluo run` 的 stdout 只有结果与 `日志:` 两行） |
| `G9-09` 失败时不输出格式良好 JSON 的明确承诺 | **已在（有判据）**：`--output-format json` 下**失败不留半成品** —— 缺凭证 ⇒ `exit 3` 且 **stdout 一个字节都没有**（判据「失败不留半成品：缺凭证 ⇒ exit 3 且 stdout 一个字节都没有」）；轮数超限 ⇒ 仍给一个 `result`（`is_error=true` + `stop_reason`）且退出码非 0。**承诺的原文**就在 `spec/cli-structured-output.md` |
| `G9-11` 底层双向 JSON-RPC 控制面（把 agent 当长驻子进程驱动） | **已在（形态不同）**：`daluo mcp` 把 agent **作为 MCP server** 暴露（stdio 上的**双向 JSON-RPC**，`run_agent` 等工具）⇒ 「别的程序把 agent 当子进程驱动」这条已经成立，且**走的是生态标准协议**（MCP）而不是自定义 JSON-RPC。判据：`mcp server 侧` 的 E2E（`--all-tools` 真跑一次会话） |
| `G9-18` 内核不感知 UI（UI 通过协议订阅事件） | **已在**：core **不依赖任何 UI 包**（架构闸钉 6 个包的**包级边**，UI 依赖 core 而不是反过来）；UI 面走**事件**（`GET /events` SSE）+ `GET /page` + 轨迹视图。判据：`check:architecture` + `ui-refs`/`ui-markdown` 那族 |
| `G9-29` 斜杠命令面（声明 90+ vs 文档可枚举约 30，口径不一致） | **形态不同**：本仓的斜杠命令是 **TUI 的命令面**（数量由实现决定），而「声明 90+」是上游的口径问题（声明与可枚举不一致）—— 我们**不复制**那种「先声明一个大数」的做法。**触发条件**：真出现「用户找不到某条命令」的实例 ⇒ 那时做 `daluo help <topic>` 式的**可枚举清单**，而不是先凑数量 |
| `G9-30` 自定义 slash 命令 | **不做**：TUI 命令面由产品定义；用户想扩展应走**插件**（进程内决策点）或**技能**（预写指令集），而不是让用户往产品里塞命令。**触发条件**：真出现「必须让用户加一条自己的斜杠命令」的实例 ⇒ 那时定**来源与信任**（同外部 hook 的取舍） |
| `G9-31` Shell 补全（bash / zsh / fish / PowerShell 四套） | **不做**：四套补全要跟着命令面与参数面**持续同步**（每加一个 flag 都要改四处），而收益是「少敲几个字」。**触发条件**：真出现「用户手敲子命令经常错」的实例 ⇒ 那时先做 **bash/zsh 两套**（覆盖绝大多数），并把它**生成**自同一份命令表（不手写四份） |
| `G9-42` 鉴权常量时间比对 + 免鉴权白名单（先比长度再 `timingSafeEqual`，异常一律 false） | **已在**：`server.ts` 与 `trust.ts` 都用 `node:crypto` 的 `timingSafeEqual`，且**先比长度**（长度不同会抛，而长度不是秘密）；免鉴权白名单 = `/health` 与 `/auth`（其余先过信任围栏 + 会话 cookie）。判据：`server/test/trust.test.ts` + `server.test.ts` 的 401 路径 |
| `G9-44` 队列语义（busy 即入队 + 把 queued 回给调用方 + 超限抛错不静默丢） | **已在（形态不同）**：**会话在跑时**再发 ⇒ 服务端 **409 明拒**（不把它正在用的资源拆一半）；**输入队列**是另一条面（`daluo queue` + `spec/input-queue.md`：入队/查看/摘除，超限报错）。判据：`server.test.ts`（409）+ `cli/test/queue.test.ts` |
| `G9-45` abort 两级语义（在跑 ⇒ abort 并 await；在队列 ⇒ 只摘除），aborted 不被 finally 覆盖 | **已在（形态不同）**：**在跑 ⇒ abort** 全链路已接（`/interrupt`、`/runs/:id/cancel`，signal 透到 bash / 子代理 / workflow / 成员）；**未开跑**的不会被冒充成已处理（输入队列在消费前才摘）；**中断收尾走显式路径**（`closeInterruptedTurn`：闭合悬空工具调用 + 注入「结果未知」的中文提示），不会被 `finally` 覆盖成「正常结束」 |
| `G9-46` `forceStop` = 清队列 + **先同步落盘** + 再 abort，并用 `persistedMessageId` 回执 | **半在**：**已落盘的不丢** ✓（事件 append 即落盘 + fsync，abort 不改已写的行）；**清队列 + 回执 id** ✗（本仓没有「强制停止」这个组合动作：停止 = 中断在跑的 run，输入队列各自管理）。**触发条件**：真做桌面端那个「强制停止」按钮时 ⇒ 一起定「回执 id 给谁、清队列要不要留痕」 |
| `G9-47` 落盘串行化 + 显式注释「不要 await 下一条会死锁」 | **已在（形态不同）**：写路径是**单写者 + 跨进程 writer lock**（`session/writer-lock.ts` 的 `claimWriterLock`）+ append-only；「不要 await 下一条会死锁」在本仓表现为**同一条纪律**（写锁持有者才写、写完即放），且 `EventLog` 的 append 已串行化（`chain`） |
| `G9-48` 状态唯一写入口（改状态自动触发广播，二者不可分叉） | **已在（构造性）**：状态的唯一真相是**事件日志**，投影（fold）是纯函数派生 ⇒ 「改状态」与「广播」不是两件事（`GET /events` 订阅的是**日志**；`request-invariant` 每请求真跑「模型可见 ⟺ 已记录」）。判据：`fold.test.ts` + `request-invariant` + SSE 族 |
| `G9-52` 全局配置 / 密钥 / 日志布局分离（配置深度合并、密钥单文件、日志目录） | **已在（形态不同）**：**一个用户级目录**（`userConfigDir`：`XDG_CONFIG_HOME` 或 `~/.config` + `daluo`，**只有一条规则**）；`settings.json`（界面偏好/定价/授权，**未知键与别人的键原样保留**）、`config.json`（提供方与凭据）、`sessions/`（会话日志）、`index/`（派生索引，可丢弃）分文件分目录；「深度合并」不做（合并规则越多越容易出「我的配置被谁改了」的悬案） |
| `G9-55` 编辑器级报错回流（LSP 诊断注入 agent 上下文） | **已在**：编辑/写入后 LSP 诊断**后置注入**（`spec/c3-lsp.md` + `lsp` 工具的 `diagnostics` 操作，`G2-62`）；诊断超时/失败**如实标注**（`G2-58`：不许把「没答」当「没问题」） |

---

## 演进：`--version` / `--help`（2026-11-01）

- **为什么**：0.1.4 装好后 `daluo --version` 落「未知命令 · --version」exit 42（真实安装探针实测）——
  用户没法核对装的是哪个版本，提 issue / 对照 CHANGELOG 都缺一个最基础的锚点；
  同一次探针还量到 `daluo --help` 也是「未知命令 · --help」exit 42（显式求助被当成出错）。
- **裁定**：两者都与 `ls`/`usage`/`doctor` 同族，放在**凭证引导之前**（不碰配置、不需要 key）。
  `--version` 输出 `daluo <version>`；`--help` 把**同一份**用法文本（`用法()`）打到 **stdout**，
  两者都 exit 0。版本号的单一来源仍是 `packages/cli/src/version.ts`（`mcp` 的 `serverInfo.version`
  与 TUI 落款共用），不在这里另读一次 `package.json`。
- **边界**：只认「整条命令就是 `--version` / `-V` / `--help` / `-h`」；`daluo --version foo` 仍走
  未知命令（exit 42）——多余参数静默忽略会把脚本错误藏起来。无参数 / 未知命令保持「stderr + 42」，
  与「显式求助 = stdout + 0」分开。
- **判据**：`packages/cli/test/version-flag.test.ts`（真起子进程：版本输出、help 走 stdout、
  无参数仍 42、多余参数仍 42、不触发凭证引导）。

---

## 演进：`daluo run --workflow <流程名>`（2026-11-09）

`spec/workflow.md` 的「项目级流程注册表」有了注册/增删改，但它的消费面此前只有**模型**（让 agent
自己调 `workflow` 工具按名跑）。固定编排（一条 check / 发布 / 文档批量产出）交给模型跑的代价是：
每轮都要「读注册表 → 选名字 → 调工具」，主控 token 白烧，且不保证照做。本片给出一条**不经模型**的入口。

- **语义**：`--workflow <流程名>` 直跑一条**已注册**的项目级流程（`cwd/.daluo/workflows.jsonl`）。
  主控**不发任何 LLM 请求**；node 内部仍是真子会话（子代理的活一点没少，只是主控不再是模型）。
- **flag 语义**（§3 同档）：带值选项，**缺值 exit 42**；与 prompt **互斥**（直跑没有模型能读的 prompt，
  同给即 42，既不猜也不静默丢一个）；名字**未注册 exit 42** —— 且校验在 `setupSession` **之前**，
  不建会话、不碰凭证。
- **退出码**：node 完成 ⇒ `0`；有 node 失败 ⇒ `1`（`EXIT.error`）。判定读**日志真相**
  （最后一条 `workflow/end` 的 `results` 里有 `status: 'failed'`），**不解析回复正文** —— 正文会过结果
  预算、是给人/模型看的；退出码要挂在不会被改写的事实上。
- **日志形状**：直跑的会话日志是**编排轨迹本身**（`workflow/start` → `subagent/*` → `workflow/end`），
  **没有** `message/user` / `message/assistant`（没有模型回合，就没有那两条）。与模型自己调工具时逐字同形
  ⇒ 回放器不需要认得第二种形状。
- **接缝**：`RunInput.runWorkflow`（core），执行体在 `packages/core/src/agent/workflow/direct-run.ts`
  （复用 run 内装配好的 `runSubagent` 闭包 —— 在 CLI 另起一套就变成第二条派活路径）。`enableWorkflow`
  不为 true 时**装配期抛**（不静默落到「空 prompt 发一次请求」）。
- **边界（如实记）**：直跑**不参与**计划模式 / 目标模式 / 完成契约（没有模型回合可收敛，`planMode` 恒 `off`）；
  「有 node 失败」只给退出码，不新增 `RunStopReason`（那会扩散到 TUI / server / 结构化输出的文案面）；
  直跑不读 `--resume` 之外的会话状态（等同于新起一份只含编排轨迹的日志）。
- **判据**：`packages/cli/test/workflow-cli-e2e.test.ts`（真子进程 + mock LLM：真跑 exit 0 且 stdout 是
  node 汇总；日志含 `workflow/start`/`workflow/end` 且**不含** `message/user`；mock 收到的请求数
  **= node 数**（1）而不是 1+主控那轮；未注册 / 互斥 / 缺值三条 42）+
  `packages/core/test/agent/workflow-direct-run.test.ts`（成功透传、工具 error 必抛、中断信号透传）。

