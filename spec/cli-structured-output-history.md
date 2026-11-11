# cli-structured-output.md 的演进记录（2026-11 从 `spec/cli-structured-output.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
