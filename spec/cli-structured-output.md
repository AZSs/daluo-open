# CLI 结构化输出（`--output-format text|json|stream-json`）

> 状态：**accepted（2026-09-29）**。roadmap 工作流⑦「产品壳与集成」首批 `G9-02`。
> 完成判据（roadmap ⑦）：**能被脚本、CI、IDE、SDK 稳定消费** + **集成面有明确契约和错误语义**。
> 本条只解「**stdout 的编码格式**」这一格：把已经稳下来的会话事件日志，按脚本能吃的形式交出去。

## Problem Statement

`daluo run "<prompt>"` 是唯一面向脚本/CI 的非交互入口，但它的 stdout 是**给人看的两行**：

- `packages/cli/src/run.ts:263-264` —— `console.log(`\n${reply}\n`)` + `console.log(`日志: ${logFile}`)`。

于是**脚本拿不到任何可解析的结论**：回复要自己从排版里抠、`会话 id`/`耗时`/`token 账`/`stopReason`
一律没有、`日志:` 那行还会混进「回复正文」里。更根本的是：daluo 的会话真相是**事件日志**
（CLAUDE.md 原则①），可它只落在磁盘上，**进程外没有任何实时通道**——想边跑边看进度只能去 tail 文件。

（`--output-format` 这个 flag 全仓 **0 命中**：`grep -rnE "output-format|outputFormat" packages/ spec/`
只有 MCP 的 stdio 协议与本 spec 自己。）

## 参考语义（逐条带出处）

上游教材见 `.scratch/agent-gap-research/C-competitors.md`（本仓入库的调研文档）：

| # | 出处 | 事实 |
|---|---|---|
| 1 | `C-competitors.md:70` | Claude Code：`claude -p` 支持 `--output-format text\|json\|stream-json`；另有 `--json-schema` 与 `--include-partial-messages` |
| 2 | `C-competitors.md:420` | Gemini CLI：`--output-format json` 返回**单个 JSON 对象**，schema = `response`（最终答案）/ `stats`（token 用量与延迟）/ `error`（可选） |
| 3 | `C-competitors.md:421` | Gemini CLI streaming：JSONL 事件流，事件类型 `init` / `message` / `tool_use` / `tool_result` / `error` / `result`，**事件类型划分比多数同类产品更细** |
| 4 | `C-competitors.md:514-516` | Cursor：`text`（默认）/ `json`（成功后**单个对象**）/ `stream-json`（NDJSON，每条助手消息一行）；json 字段 `type`/`subtype`/`is_error`/`duration_ms`/`duration_api_ms`/`result`/`session_id` |
| 5 | `C-competitors.md:833` | 9 家横向小结：结构化输出是**共同骨架**，`7/9` 家已有（Aider / OpenCode 未见文档） |
| 6 | `C-competitors.md:952` | Cursor 的**失败承诺**：`json` 格式下失败即非零码退出 + 错误写 stderr、**不发出任何格式良好的 JSON**（下游解析器不必处理半成品）——本仓取它作为 §失败语义 |
| 7 | `C-competitors.md:155` | Codex：`--json` 输出**逐行 NDJSON 事件**（每个状态变化一行）；文档建议与「最终自然语言结论」配对使用 |

**本仓已经有的两件半**（所以这不是从零造）：
- 事件日志本身就是**逐行 JSON**（`packages/core/src/session/event-log.ts:125` 的 `append` → `storage/jsonl.ts`），
  形状天然就是 NDJSON —— 缺的只是把它接到 stdout 上；
- 收尾语义已经结构化：`RunStopReason` + `errors.ts` 的 `STOP_REASON_EXIT_CODES`（`G9-03` 刚把它收成一张表）；
- `RunOutput` 已经带 `reply` / `logFile` / `turns` / `usage` / `stopReason`（`agent/runner.ts:367-384`）
  —— 本片给它补上 **`sessionId`**（见 §2）：`--resume` 时只有 runner 知道恢复出来的**历史** id。

## Solution

### 1. `--output-format <text|json|stream-json>`（只对 `daluo run` 有效；缺省 `text`）

| 档 | stdout | stderr |
|---|---|---|
| `text`（缺省） | **现状不变**：`\n<reply>\n` + `日志: <path>`（`--stream` 的增量也在 stdout） | 工具进度 / 中断提示 / 未完成说明 / `daluo: <错误>` |
| `json` | **恰好一个** JSON 对象（运行到终态时一次性写出） | 同上 + **`日志:` 那行**（改道） |
| `stream-json` | **NDJSON**：每行 = 会话日志里**本次进程新写入**的一条事件（逐字、同序）；**末尾追加一行** `result` 对象 | 同上 + **`日志:` 那行**（改道） |

`--stream` 的**模型增量**在 `text` 档仍走 stdout（现状），在结构化两档**改走 stderr**（它属「人读渲染」——
否则 stdout 会被插进一行正文，「恰好一个 `result`」当场不成立；见 §4 与 §边界 2）。

**⚠️ `text` 档刻意不动**（含 `日志:` 留在 stdout）：既有脚本/测试依赖它，`--output-format` 是**新增**能力，
不借机改老档（本仓允许破坏性变更，但**没有理由时不做**）。

### 2. `result` 对象（`json` 的全部 stdout / `stream-json` 的最后一行）

```jsonc
{
  "type": "result",
  "subtype": "success" | "<RunStopReason>",   // 没有 stopReason ⇒ "success"
  "is_error": false,                          // = exitCodeForStopReason(stopReason) !== 0（与进程退出码**同源**）
  "session_id": "s-…",
  "log_file": "/abs/path/s-….jsonl",
  "result": "<最终回复文本>",
  "turns": 3,                                 // 只在配了预算时带（不编造）
  "duration_ms": 1234,
  "usage": { "promptTokens": …, "completionTokens": …, "cachedTokens": …, "reasoningTokens": … },
  "stop_reason": "budget-turns",              // 只在非 success 时带（= subtype）
  "context_tokens": 37400,                    // 上下文**水位**（2026-10-22 加）：最后一次请求实测 prompt，且晚于最后一次压缩
  "context_window": 128000                    // 窗口（**分母**）：与压缩判定同一份（SessionCompactBudget.contextWindowTokens）
}
```

- 字段名取 **snake_case**（`session_id` / `log_file` / `duration_ms` / `stop_reason` / `is_error`）——
  与上游（出处 4）逐字对齐，脚本作者不必再学一套命名。
- `usage` 的键沿用本仓既有命名（`usage` 由 `runUsage` 有且仅有一处收口：`agent/runner.ts:447-453`；
  类型是 `llm/client.ts` 的 `LlmUsage`），**不**改成 `input_tokens` 那套：同一份数据在本仓只有一套名字。
- `duration_ms` 是**进程内**这一轮的墙钟耗时（`Date.now()` 差），不是 provider 侧延迟（后者本仓没有独立口径）。
- **水位与累加是两个字段，不许混**（2026-10-22，GitHub issue #2）：`usage` 是**所有请求的累加**
  （多步工具 = 多次请求，每次重发整份上下文），`context_tokens` 是**此刻上下文有多满**（最后一次请求的实测
  prompt）。宿主算「还剩多少」只认后者 ÷ `context_window`；拿 `usage` 除窗口会算出 249% 那种数（刀50 的老账）。
  两个字段**有才带**：一次请求都没发成 ⇒ `context_tokens` 不出现（**不写 0**——「没量到」不是「量到 0」）。

### 3. `stream-json` 的不变式：**流 ≡ 日志**

`stream-json` 的每一行就是该会话日志文件里对应那一行的**逐字**内容（`JSON.stringify` 结果相同、顺序相同、
条数相同），末尾**多**一行 `result`。⇒ 它不是一个「第二套事件词汇」，而是**同一份真相的实时通道**。

- **⚠️ 唯一的一处不吐**：日志文件的**首行是格式版本头** `{"$daluoFormat":1}`
  （`storage/jsonl.ts:17-18`、`appendLines` 在 size===0 时补写），它不是事件、是**文件格式**的实现细节
  ⇒ **不进流**。精确表述：**流的事件行 ≡ 日志文件里的事件行（跳过首行版本头）**。
- **「逐字」到哪一格**：日志每一行是 `storage/jsonl.ts:33` 的 `serializeEvent` 序列化出来的
  （`JSON.stringify({ ...event, $sha256: eventChecksum(event) })`）⇒ 流的事件行**也带 `$sha256`**（每行的存储校验和）。
  这不是遗漏而是**实现方式**：流与日志用**同一个序列化器**，另起一份 `JSON.stringify` 迟早会在字段顺序 / 校验和 /
  将来新增的字段上漂开（「同一语义只有一张表」）。要校验和的下游正好能拿它验「收到的这行没被动过」，与日志侧同口径。
- 接缝（三截，各管一段）：① `EventLog` 新增可选 `onAppend` 钩子（`session/event-log.ts:44`；`create`/`restore`
  都可传），在**每次 append 成功落盘之后**触发，载荷是**那个事件对象**（`restore` 重放历史不触发）；
  ② `RunInput.onEvent`（`agent/runner.ts:319`）把它透出——`run.ts` **只在这一档**接上；
  ③ `run.ts` 自己**不编码**，用存储层的 `serializeEvent` 写出那一行。
  ⇒ 事件行**不可能**与日志不同：同一个函数、同一个对象、同一顺序。
- **只流本次进程新写入的事件**：`restore` 重放的历史**不**触发（历史本来就在日志文件里，重放一遍只会让流变噪声）。
- ⚠️ 事件**不做裁剪**：`prompt/system`（含完整 system 提示）也照原样逐字进流。
  「流 = 日志」这条不变式比「流要小」重要；要收窄是下游的事（见 §边界 1）。

### 4. stdout 卫生

`json` / `stream-json` 下 stdout **只**承载上面的结构化数据。所有人读信息一律走 **stderr**：
工具进度行（`run.ts` 的 `onToolCall`/`onToolResult`）、**`--stream` 的模型增量**（同文件的 `onModelDelta`
——它是人读渲染，见 §边界 2）、中断提示、崩溃残行告知、`daluo: <错误>` + hint、
`本次 run 未完成（<stopReason>）`、以及 `日志:` 那一行（只有非 `text` 档改道）。
（本片把 `runner.run` 的那串回调整体下移过几行，故此处按**名字**引——`run.ts:NNN` 会立刻过期。）

上面说的是**自家代码**的规矩。**不是自家代码写的行**（依赖库 / 插件 / 将来的遗漏点）由 `G9-06` 的
**stdout 卫生守卫**兜底：结构化档下 `process.stdout.write` 被包住，非 JSON 行**改道 stderr** 并打
`[stdout-guard]` 标记（`spec/cli-stdout-guard.md`）⇒ 「stdout 只有 JSON」从**约定**变成**性质**。

### 5. 失败语义（= `G9-09` 的承诺）

**抛出的致命错误**（分类器那 9 档）时（**2026-10-22 改判**，见 §6 与演进节）：结构化档 stdout
**恰好一行** `error` 对象（`type: "error"`），人话仍只进 stderr，退出码按 `classifyCliError`（`G9-03` 的 `EXIT`）。
⇒ 下游解析器**不必**处理半成品（半成品 = 「像 `result` 却缺字段」；`error` 行是**完整的终态记录**）。
出处 6 那条「失败不发出任何格式良好的 JSON」的**用意**（别给下游半成品）保留，**形态**改了：什么都没给
的年代，宿主只能正则 stderr —— 那是一个真实缺口（issue #3）。

**「致命错误」含命令行用法错**（`code: "usage"`）：未知命令、缺 prompt、flag 缺值/非法值
——它们此前各自 `console.error + process.exit` 绕开分类器，是 0.1.1 真装验收量到的漏（见演进节 2026-10-22 晚）。

### 6. `error` 对象（结构化档失败时 stdout 的**唯一**一行）

```jsonc
{
  "type": "error",
  "code": "config",        // 稳定闭集（CliErrorKind）：config / corrupt / network / timeout / interrupted / usage / rate-limit / auth / unknown
  "retryable": false,      // **宿主视角**：换个时刻拿同样输入再跑一次有没有机会成功
  "detail": "配置有误：未配置 DALUO_LLM_BASE_URL / …"   // 与 stderr 上那句 `daluo: …` 同源
}
```

- **`code` 是分类器的产物，不是新逻辑**：`classifyCliError` 早就把错误分成 9 档（`cli/src/errors.ts`），
  此前只印成人话、`kind` 被丢掉 ⇒ 宿主只能对 stderr 做正则（真实踩过：`"responseTime":0.401` 被当 401）。
- **`retryable` 与 core 的 `retryable` 不是同一个问题**，两者不可互抄：
  core（`llm/error-classify.ts`）答的是「**进程内立刻**重发有没有用」（超时 ⇒ `false`，fail fast 防卡循环）；
  这里答的是「**宿主换个时刻**再跑一次有没有机会」（超时 ⇒ `true`，与 CLI 那句「请求超时，可重试」的 hint 一致）。
  取值只来自 `errors.ts` 的 `HOST_RETRYABLE`（`Record<CliErrorKind, boolean>` 穷尽表：新增一档 tsc 当场报错）。
- **与「没干完」是两条路**：跑到底但没干完 ⇒ `result`（`is_error: true` + `stop_reason`，§5 下半段）；
  中途崩掉 ⇒ `error`。两者**互斥**，宿主按 `type` 分流，不必猜。

**注意与「没干完」区分**：`stopReason` 非成功（如撞轮数预算）是**运行到终态**了 ⇒ `json` **照常**输出
`result` 对象（`is_error: true` + `stop_reason`），进程退出码**仍非 0**（`53` 等）。
两条路都有明确的机器可判信号，不是二选一。

## 边界（如实记，不静默）

1. **事件不裁剪**（见 §3）：`prompt/system` 会把完整 system 提示（含工具定义摘要、项目规范）逐字吐到 stdout。
   想收窄的下游自己过滤 —— 本仓**不**替它决定哪些事件「不重要」。
2. **`--include-partial-messages`（token 级增量）不做**：本仓的 LLM 增量通道是 `--stream` + `onModelDelta`
   （`run.ts`），它服务**渲染**、不服务**事件化**；把它事件化是另一条（`G9-02` 要的是「逐行**事件**流」）。
   ⚠️ **`--stream` 与 `--output-format` 正交**：前者管 LLM 增量渲不渲染，后者管 stdout 编码格式，可同时用。
   **「可同时用」的确切含义**：结构化档下增量**改走 stderr**（它与人读信息同类）——否则 stdout 会被插进
   一行正文，「恰好一个 `result`」当场不成立。⇒ 本条与 §4 两条口径联合起来只有这一个解。
3. **`--json-schema`（结构化返回 / `structured_output` 字段）不做** —— 属另一条。
4. **`--input-format`（多轮 JSON 输入）不做** —— 属 `G9-01` 范畴。
5. **只有 `daluo run` 认这个 flag**；`chat` / `tui` 不认（它们是人机交互面，不是脚本面）。
6. **不做 `stream-jsonrpc`**（双向 JSON-RPC 控制面）—— 那是 `G9-11`。
7. `turns` 沿用本仓既有口径：**只在配了预算时才有**（`runner.ts:1225-1226` 的注释：不编造）。

## Testing Decisions

**在哪测**：`packages/cli/test/output.test.ts`（纯函数）+ `packages/cli/test/structured-output-e2e.test.ts`
（失败语义那条路另在 `packages/cli/test/exit-code-e2e.test.ts` 的真子进程上钉：`config` / `network` 两档 + text 档阴性对照）
（**真子进程**，复用 `exit-code-e2e.test.ts` 的 `runCli` harness 与 `fixtures/mock-llm.mjs`）+
`packages/core/test/session/event-log.test.ts`（`onAppend` 语义）。

**判据（★ = 最关键）**：

- 纯函数（`output.ts`）：`parseOutputFormat` 三档 + 缺省 `text` + 非法值抛错；`buildResultPayload` 的
  `subtype`/`is_error`/`stop_reason` 三态（无 stopReason / `plan-submitted` / `budget-turns`）；`ndjsonLine` 以 `\n` 收尾且**不含内嵌换行**。
- **★ `stream-json` 的「流 ≡ 日志」**：真起 `daluo run "写一句话" --trust --output-format stream-json`（mock `text` 档）
  ⇒ ① stdout 每行都能 `JSON.parse`；② **事件行与 `.daluo/sessions/*.jsonl` 逐行同序同内容**（`toEqual` 逐字，含 `$sha256`）；③ 末行 `type === 'result'`；④ exit 0。
- **★ `json` 的「恰好一个对象，stdout 别无他物」**：真起 `--output-format json` ⇒ `stdout.trim().split('\n').length === 1`、
  可 parse、`result` 含 mock 的回复、`is_error === false`、**不含 `日志:`**、exit 0。
- **★ 失败不留半成品**（出处 6）：无凭证 + `--output-format json` ⇒ exit 3 且 **`stdout === ''`**。
- **★ `--stream` 与结构化档正交**（§4/§边界 2）：`--stream --output-format json` ⇒ stdout 仍**恰好一行** `result`，
  增量落在 stderr。这条**能打到改动上**：假 provider 回普通 JSON，`llm/client.ts:413` 的**非流式回退仍发一次** `onDelta`。
- `--output-format` **缺值** ⇒ exit 42；**非法值**（如 `yaml`）⇒ exit 42（与 `--resume` 缺值同档）。
- `text` 档**回归对照**：不带这个 flag 时 stdout 仍含 `日志:`（证明老档没被顺手改掉）。
- core：`EventLog` 的 `onAppend` **只在新 append 时触发**、`restore` 历史**不**触发（同一文件 append 两次 ⇒ 恰好两次回调）。

**为什么用真子进程**：`--output-format` 的价值**全在「进程 stdout 长什么样」**上——纯函数单测证明不了
`run.ts` 真的把 stdout 让给了结构化数据（`G9-03` 那片的教训：分类器有单测而退出码没被真进程钉过）。

## Out of Scope

- `--include-partial-messages`（token 级增量）、`--json-schema`、`--input-format`、`stream-jsonrpc`（见 §边界 2-6）。
- `chat` / `tui` / `serve` 的结构化输出（人机交互面；`serve` 的机器面是 HTTP API = `G9-10`）。
- 事件裁剪/过滤开关（见 §边界 1；真要就另立，带重启条件）。
- NDJSON 的**输出卫生守卫** —— 已由 `G9-06` 落地（`spec/cli-stdout-guard.md`，2026-10-08）：结构化档下
  `process.stdout.write` 被包住，非 JSON 行改道 stderr 并打 `[stdout-guard]`（它守卫的正是本片产出的流）。

## 演进

### 2026-09-29：`G9-02` 结构化输出（`--output-format text|json|stream-json`）

**问题**：`daluo run` 是唯一的非交互入口，但 stdout 只有给人看的两行；会话事件日志只落磁盘、进程外无实时通道。
九家同类里 `7/9` 已有结构化输出（出处 5），本仓 **0 命中**。

**做法**：① `EventLog` 加 `onAppend` 钩子（**只对本次进程新写入**的事件触发），经 `RunInput.onEvent` 透出；
② 新增 `packages/cli/src/output.ts`（`OutputFormat` 解析 + `result` 对象构造 + 两种行编码）为**纯函数**；
③ `run.ts` 接 `--output-format`，`json`/`stream-json` 下把 stdout 让给结构化数据，`日志:` 与 `--stream` 的
增量改走 stderr；④ `args.ts` 的 `VALUE_OPTIONS` 改为导出（`output-format` 是 `run` 的带值选项，缺值 ⇒ 42）；
⑤ `RunOutput` 补 **`sessionId`（必填）**。事件行**不自己编码**，复用存储层的 `serializeEvent`（见 §3）。

**关键不变式**：`stream-json` 的每行 ≡ 会话日志的对应行（同序同内容）+ 末尾一行 `result`
⇒ 结构化流不是第二套词汇，而是同一份真相的实时通道。

**破坏性变更**：**一处**——`RunOutput.sessionId` **必填**。理由：`--resume` 时「本次入参的 id」与
「实际恢复出来的历史 id」不同，后者只有 runner 知道；做成可选就得在 CLI 侧写 `?? <新 id>` 的兜底，
那是**静默用错 id**（本仓禁止）。代价 = 6 个测试替身文件共 **31 处**返回对象补 `sessionId: 'x'`
（纯机械；`typecheck` 是唯一把关者——缺字段 vitest 抓不到）。其余无：`text` 档逐字保持现状，
公开面（`api-surface.json`，355 导出）未变（给既有 interface 加字段不改符号清单）。

**边界如实记**：见 §边界 7 条（事件不裁剪 / 不做 token 级增量 / 不做 `--json-schema` / 不做 `--input-format` /
只有 `run` 认 / 不做 `stream-jsonrpc` / `turns` 只在配了预算时带）。

### 2026-10-22：宿主面补齐两件（GitHub issue #2 / #3）

**起因**：外部宿主把 daluo 当子进程管（`spawn` + 读 `stream-json`，单次任务 20 分钟到十几小时），提了两条
issue。复核后确认**都是真缺口**，而且发现它们其实是同一类事的两个面——**运行时已经把事实算出来了，但没交出去**。

**① `result` 补 `context_tokens` + `context_window`（issue #2）**
- 缺口的确切形状：**分子有、分母没有**。每次请求的实测用量一直在 `message/assistant.usage` 里（流里就有），
  而「窗口」与「此刻水位」宿主拿不到 ⇒ 只能拿累加的 `usage` 去猜，而 `usage` 是**累加**、水位是**此刻**。
- 做法：`RunOutput.contextTokens` **早就有了**（`agent/run-output.ts`，刀50 的口径：最后一次请求实测 prompt
  且晚于最后一次压缩），只是 `result` 载荷没透它；窗口取 `SessionCompactBudget.contextWindowTokens`
  ——**与压缩判定同一份**，不在 CLI 另算（否则「宿主算的剩余」和「运行时压不压」会变成两个数）。
- 为什么只做收尾、不做流中：接口面已备好（`isStructuredFormat` + 载荷构造），流中信号要新增事件类型
  （schema + fold 透明性 + 满仓闸），那是**另一刀**（见下「未做」）。

**② 新增 `error` 对象（issue #3）**
- 缺口的确切形状：`classifyCliError` 早把错误分成 9 档，但顶层 catch **只把它印成人话**，`kind` 被丢掉；
  退出码上 `auth`/`rate-limit`/`timeout`/`network` **全是 1** ⇒ 宿主只能对 stderr 做正则
  （宿主那边真实误匹配过 `"responseTime":0.401`）。
- 做法：`output.ts` 加 `buildErrorPayload`（纯函数）；`run.ts` 的 `main().catch` 在结构化档**先**吐一行，
  再走人话；档位从 argv 重扫（错误可能抛在 `parsed` 建好之前，甚至抛在参数解析本身里）。
  `retryable` 来自新表 `HOST_RETRYABLE`（`Record<CliErrorKind, boolean>` ⇒ 新档 tsc 当场报错）。
- **契约改判（原 §5）**：原承诺「失败 ⇒ stdout 一个字节都不写」。用意（别给下游半成品）保留，
  形态改了——什么都不给的年代宿主只能正则 stderr，而那正是缺口。半成品的定义收窄成
  「像 `result` 却缺字段」；`error` 行是**完整的终态记录**，靠 `type` 与 `result` 分流。
  ⇒ 既有判据 `structured-output-e2e.test.ts` 里那条「stdout 一个字节都没有」**当场反转**
  （改成「恰好一行 error、且不许出现 result」）——这是**有意的契约变更**，不是判据松动。

**判据（4 条）**：①`result` 带两个字段、名字是 snake_case；②没量到就不带（`context_tokens` 不写 0）；
③`error` 行的 `type`/`code`/`retryable`/`detail` 四格 + 与 `result` 靠 `type` 分得开；④真子进程两档
（`config` retryable:false / `network` retryable:true）+ text 档阴性对照（老档一个字不动）。
**期望值独立来源**：`context_tokens` 取 mock LLM 真回的 `usage.prompt_tokens`（=5）；
`context_window` 取 `SESSION_COMPACT_BUDGET.contextWindowTokens`（压缩预算那张表，不是 `result` 的组装代码）。
**变异 6/6 真红**：①`HOST_RETRYABLE.timeout` 改 false；②`auth` 在出口硬编码 `true`（表与产物各说一套）；
③result 不传 `contextTokens`；④窗口写死 `200_000`；⑤catch 不吐错误行；⑥字段名漂成 camelCase。

**如实记三条边界**：
- **`code` 是「哪种失败」，不是「哪一步失败」**：同一档 `network` 不区分「连不上 provider」与「MCP 子进程死了」。
  要分辨得把分类器往下扩一层——不在本条（本的判据是「宿主敢不敢自动重试」，那已经够用）。
- **退出码没动**：`auth`/`rate-limit`/`timeout`/`network` 仍是 1。宿主用 `code` 分流；**刻意不**新增码值
  （既有脚本/CI 依赖「非 0 = 没干完」，改码值就是无声破坏）。
- **`detail` 是人话**：宿主若想按它分支就是在做我们刚劝退的那件事（正则）。机器面只有 `code` + `retryable`。

**未做（留给下一刀）**：流中的 `context/report`（每次请求一行，让宿主在 run 结束**之前**就能收窄）、
压缩前的**模型可见预警**（现在压缩对模型和宿主都是静默的）、以及 issue #1 的「等待语义」
（口径已定：`重复 = 同指纹 且 未声明在等`；`unchanged` 只认工具**自报**、不做 `readOnly` 兜底推断——
那会重新引入 2026-09-14 那次事故的形态）。

### 2026-10-22（晚）：usage 档也走同一条错误行（0.1.1 真装验收暴露）

**触发**：0.1.1 发到 registry 后拿真装产物做验收，`daluo run "hi" --output-format bogus` 量到
`exit=42` 而 **stdout 一个字节都没有**——即 issue #3 的 `error` 行只覆盖了「运行期失败」，
**命令行用法错**整类漏在门外。这不是文档缺口，是契约「所有失败都给机读那一行」的实际漏洞。

**缺口的确切形状**：5 处用法出口当时各自 `console.error(...) + process.exit(EXIT.input)`，
**绕开了顶层 catch 的分类器** ⇒ 分类器从没跑到，`buildErrorPayload` 自然没机会。
更隐蔽的一处：`structuredFromArgv` 用 `raw === undefined` 同时表示「flag 没出现」与
「flag 出现但没给值」，而 `parseOutputFormat(undefined)` **回落到缺省 `text`**——于是
`--output-format` 缺值这条**永远判成非机读**，只印 stderr。

**做法**：
- `errors.ts` 加 `CliUsageError`，`classifyCliError` 里**排在最前**判它（优先于 `DALUO_LLM_`
  文案匹配：作者/用户完全可能把某个参数写成 `DALUO_LLM_` 开头，按文案匹配会给出「去配凭证」的误导 hint）。
  该档**不设 `message` 覆盖**——`detail` 落回 `error.message`（用法错的原文本来就是给人看的，
  再抄一份就是「同一件事两处各说一套」）。
- `run.ts` 的 5 处出口一律 `throw new CliUsageError(...)`；顶层 catch 统一出
  `{"type":"error","code":"usage","retryable":false,"detail":…}` + 退出码 42（`EXIT.input`）。
- `structuredFromArgv` 拆出 `见过` 标记：flag 出现但没给值 ⇒ 也算「要机读」
  （他既然敲了这个 flag，缺什么由 usage 那一行说出来）。

**判据（3 层）**：①单测 `classifyCliError(CliUsageError)` ⇒ `kind`/`exitCode`/`retryable` 三件
且 `message` 为 undefined；②真子进程两条 usage 出口（非法值 / 缺值）各 measure 一行 + exit 42；
③源码级「出口清单 ↔ `throw new CliUsageError(` 计数一致 + 附近不许 `process.exit`」
——防止新增用法错时又退回 stderr-only。
**期望值独立来源**：`code` 取分类器口径（`usage`）、退出码取 `EXIT.input`（不写 42 字面量）、
`retryable` 取 `HOST_RETRYABLE.usage`。
**变异 5/5 真红**：①`formatMissing` 出口退回 `process.exit`；②非法值出口退回 `process.exit`；
③`structuredFromArgv` 非法值 → `false`；④缺值分支撤掉（→ `false`）；⑤删 `classifyKind` 的 usage 分支。
其中 ①/④ 是**第一版判据的盲区**：原本只有「非法值」一条 e2e，把缺值那条出口改回 `process.exit`
判据照样绿——补了缺值 e2e + 源码级出口清单才钉住（假绿形态第 6 种「绕过装配跳」的镜像：**只钉了一条路径**）。

**如实记**：`code` 仍是 `usage` 一档，不细分「未知命令 / 缺 prompt / flag 缺值」——细分要靠 `detail`
（人话），而宿主按 `detail` 分支就是刚劝退的那件事。真要机器可辨，得在载荷里加结构化字段，那是另一刀。

### 2026-10-22（晚）：流中的水位（issue #2 后半的宿主面）

上一节末尾「未做」第一条（流中的 `context/report`）已兑现：新增事件 `context/report`
（契约见 `spec/session-event.md` 同名演进节），`ignorable: true` ⇒ 自动进 `stream-json`
（流 ≡ 日志的不变式不需要为它做任何特例），宿主在**每轮请求后**就能拿到此刻水位，
不必等 run 收尾。

**宿主怎么读**：`type === 'context/report'` 的行就是水位快照，字段 `tokens` / `window?` / `threshold?` /
`compactions?`；最后一轮的那条与 `result` 的 `context_tokens` / `context_window` **逐字相同**
（同源判据，见 `structured-output-e2e.test.ts`）。缺 `window`/`threshold` 意味着这次运行没接预算
（例如某些子运行），读到就别拿它算剩余——**没量到就不显示**，而不是当 0。

**为什么不做成一个 `result` 的「进度行」**：`result` 是终态记录（`type` 是分流键），往里塞中间态会让
「一行 result = 一次完整 run」这条契约失效；而事件行本来就有 `type` 前缀，加一个类型是这套机制的正常用法。

**边界**：它只报**水位**，不报「还剩几轮」「预计何时压缩」——这些要靠模型行为预测，我们不做估算
（`spec/token-meter.md` 的「不估算」口径）。
