# 工具结果统一预算（回炉0 —— dispatch 层结果管线）

> 状态：**accepted（已实现，typecheck 0 错 + 预算模块/集成 14 用例全绿 + 全量 250 绿）**。对齐 claudecode 工具结果三层护栏（工具内自限语义 + dispatch 统一字符预算落盘 + 每批聚合预算），取代当前「各工具自封顶贴片」（bash capOutput 200k / read 大文件拒绝是贴片）。本计划见 `spec/refactor-plan.md` 回炉0。
> 前置：读 `spec/tool-loop.md`（dispatch step 语义）、`spec/tools.md`（Tool 契约）、CLAUDE.md 三原则。

## Problem Statement

现在结果预算散在工具 run 内各自封顶：
- bash `capOutput`（200k 截断提示）是**工具层贴片**——预算不统一、不可配、与 dispatch 无关；且 bash `execFile maxBuffer 10MB` 会先于 cap 把超长 stdout 截成 error（**失真点在工具层最底，dispatch 管不到**）。
- 其它工具（grep 返回对象、read 行切片）无统一预算，超长结果直接整段序列化进 `tool/result` 事件 → fold→to-llm 一次灌爆上下文。
- `tool/result.output` 是 `z.unknown()`，无预算语义。

目标：**预算收敛到 dispatch 统一管线**（`executeCall`/`budgetTurn`），按字符限额；超限结果不丢——落盘到 agent 可读的文件 + 事件正文替换成有界 stub（含路径与预览，模型可 read 续读）。

## 领域语言

- **结果预算（result budget）**：对单个工具产物序列化的**字符**限额；超限不再让模型看到全文（全文移出上下文，经文件可续读）。单位用字符（对齐 claudecode，不用 token——daluo 无 tokenizer，字符即序列化长度）。
- **持久化 stub（persisted-output stub）**：超限结果正文替换成的有界内容：声明输出过大 + 完整内容已存到的**绝对路径** + **头尾预览**（中段省略，见 §4）。模型据此用 read_file 续读完整输出。
- **内联省略（inline elide）**：产物根不可用 / 落盘失败时退化的截断：保留头 + 有界尾注（无文件引用）。
- **工具结果根（tool-results root）**：溢出文件落盘目录（agent 自己的 read_file 能读到的位置）。经 ctx 装配（RunInput→StepContext，与 readSet 同 seam）。

## 三原则 reconcile（本 spec 的豁免声明）

- **事件日志存有界 stub = agent 决策真相**：`tool/result.output` 落的是**预算后的内容**（全文 ≤ 限额，或 stub/省略）。重放日志 → fold → to-llm 与 LLM 当时所见**完全一致**（stub 由 full 确定性导出），可复现决策。原则①「从日志重放重建」对**会话领域态**成立。
- **溢出文件是可丢弃派生缓存**：它只是 full 序列化的一份磁盘拷贝，**不是会话真相**——不进 fold / snapshot / compaction / to-llm，进程死或清理可丢，不承诺恢复（full 可让模型重跑工具再得）。CLAUDE.md 原则①豁免：**能由日志/工具重放重建的派生态**。
- 本设计**不改契约**：`output` 仍是 `z.unknown()`（stub 就是一段 string 内容）——零 schema 演进。测试证明：给定 full → stub 确定性；事件含 stub 重放同态。

## Design Decisions

### 1. 常量与工具声明

```ts
export const DEFAULT_MAX_RESULT_SIZE_CHARS = 50_000   // 单结果限额（A 级，对齐上游 min(声明,50k)）
export const MAX_BATCH_RESULTS_CHARS = 200_000         // 每批（一轮 dispatch 的并行结果）聚合限额（B 级）
export const PREVIEW_CHARS = 2_000                      // stub 预览字符（对齐上游 2KB）
export const RESULT_ELIDE_TAIL_CHARS = 300              // 内联省略尾注长度上限
```

- `Tool` 接口加可选 **`maxResultSizeChars?: number`**：
  - 缺省 → 生效限额 = `DEFAULT_MAX_RESULT_SIZE_CHARS`。
  - 声明更小（如 grep 20_000，上游 Grep 小预算）→ 生效 = `min(声明, DEFAULT)`（上游 `min(声明,全局)`）。
  - **`Infinity` = 该工具绝不走持久化预算**（只 read——内容即代码本体，落盘再让模型 Read 会「读→落盘→再读」成环；read 由自身语义护栏限尺寸，见下）。
  - 该字段是**执行旋钮，不喂 LLM**（不进 `parameters` schema、不进 description）。

### 2. 三级护栏（budget 职责边界）

| 级 | 位置 | 职责 |
|---|---|---|
| 工具内自限（语义） | 各工具 run | 工具自身语义护栏：read 整读大小预检/offset/limit/二进制、grep 结果条数上限等——**结果内容本身的合理边界**，不是上下文预算。**保留**（回炉2 再逐工具补厚）。 |
| A 级·单结果预算 | **dispatch 统一**（新 `agent/tool-result-budget.ts`） | 对每个产物：序列化长度 > 生效限额 → 落盘 + stub。**吸收** bash/read 之前的上下文预算贴片。 |
| B 级·每批聚合预算 | **dispatch 统一**（同模块） | 一轮 dispatch 内**未落盘**结果序列化总长 > `MAX_BATCH_RESULTS_CHARS` → 逐个落盘最大的直到落在限额内（对齐上游「单消息聚合」；dispatch 已知本轮将 append 的整批结果，等价于 per-turn 聚合）。 |

### 3. 产物规范化（measure/persist/text）

对 `tool.run` 成功产物 `output`：
- **measure**（预算尺寸）= `JSON.stringify(output).length`（string/object 一律序列化长度）——to-llm 对 `output` 一律 `JSON.stringify`（`tool role` 内容），**模型实际可见长度即此**；string 因引号/换行转义会比 raw 略大，预算按可见长度计（I2 对齐，不多算也不少放）。
- **persist text**（落盘内容）：string → 原文（read 友好）；object/其它 → **pretty `JSON.stringify(output, null, 2)`**（多行 → read_file 的 offset/limit 行切片可续读，防 >256KB 单行 JSON 读不出的 D3）。
- 限额判定用 measure 值；A/B 超限落盘 persist text；stub 预览 = persist text 的**中段截断**（head+tail，`truncateMiddle`，多行时两侧都按新行边界切）。

### 4. 持久化 stub 模板

```text
<persisted-output>
Output too large (X KB, M lines). Full output saved to: {绝对路径}

Preview (head+tail of 2.0 KB chars; the middle is omitted):
{头 PREVIEW_CHARS/2 字符}
…[省略 N 字符]…
{尾 PREVIEW_CHARS/2 字符}
...
</persisted-output>
```

- 路径 = `join(toolResultsRoot, <sessionId>, '<toolCallId>.txt')`（toolCallId 在 session 内唯一，稳定可重放；session 命名空间防跨会话撞名）。
- **预览 = 中段截断（head+tail）**，本仓 2026-09-21 改（参考 codex `utils/string/src/truncate.rs` 的
  `truncate_middle_chars` 与 `utils/output-truncation/src/lib.rs` 的 `formatted_truncate_text`）：
  **为什么必须留尾**——工具的**结论与报错几乎总在输出末尾**（stack trace 末行、`FAIL`/`error:` 汇总行、
  测试的 `N passed / M failed`、`nothing to commit`），只留头等于把最有用的部分丢掉（本仓此前正是只留头）。
  预算 **50/50 对分**（同 codex `split_budget`），两侧**尽量切在换行边界**（本仓既有取舍，codex 不做这件事）；
  中段插**省略标记并报出实际省略量**（对齐 `format_truncation_marker`）。
- **自证规模**：stub 头部报**尺寸 + 总行数**（对齐 codex 的 `original token count / Total output lines`，本仓
  无 tokenizer 故按字符）——模型据此决定「值不值得 read_file 补全」，而不是看到一个模糊的「太大了」。
- stub 确定性：同一 full + path → 同 stub（测试断言）。

### 5. 内联省略（无产物根/写失败 fallback）

无 `ctx.toolResultsDir`、产物根 mkdir 失败或写失败 → 不产生文件引用，正文 = 有界内联截断（仍把「大头」移出上下文，语义向上游 bash 内联 30k 看齐）：

```text
{头 limit/2 字符}
…[省略 N 字符]…
{尾 limit/2 字符}
…[输出过大：原文共 {N} 字符 / {M} 行，中段省略 {K} 字符（首尾已保留）。完整输出未落盘——请改用更窄命令 / offset+limit 分段获取；不要从这段部分输出推断整体结论。]
```

- **尾注是自证**：原文规模 / 行数 / 省略量 / 下一步怎么做，四件都报（对齐 codex 自证头，改成本仓尾注形态、
  token 口径换字符）；末句**反推断警示**取自 Tianshu `tool-result-truncate.ts`——部分输出最危险的用法
  就是被当成全局事实。**没超限就别贴这条尾注**（`inlineElide` 对未超限输入原样返回，贴假尾注会让模型
  以为有东西被丢了）。

- limit = 生效限额。内容有界、确定性。错误结果（`{error}` message）同样走 A 级预算（bash error detail 大也截）。
- **写失败/内联项标为不可再压（rawLen=null）**：绝不把全量原文静默留在上下文（D1），也不把已截断文本当 full 再落盘（I3）。
- **产物根 mkdir 失败 → 整批退化 A-only**（dir=undefined：A 级仍逐项内联省略，每项自限）。

### 6. read 例外（Infinity + 自身语义护栏）

- read 声明 `maxResultSizeChars: Infinity` → dispatch 永不落盘 read 产物。
- read 自身护栏**补输出字符预算**：单次读返回文本 > `MAX_READ_OUTPUT_CHARS`（100_000，≈25k tokens，对齐上游 token cap）→ **截断到行边界 + 返回续读信封**（见下条）。整读仍在 256KB 字节预检之内，但字符预算兜住「宽行分段读把 250KB 级内容整进上下文」的洞。
- **按预算读 + 精确续读坐标（演进 2026-09-21，G2-32）**：旧行为是**直接 error**「请缩小 limit」——
  有引导、**没有坐标**：模型改多大？还剩多少？读到哪了？只能重试或瞎猜，而这正是「**以为读完了**」的温床
  （漏读比多读贵得多）。现在超预算时返回**成功结果 + 信封**（`TruncatedReadEnvelope`）：

  | 字段 | 作用 |
  |---|---|
  | `truncated: true` | 结构化截断标记（不靠正文里的文本提示） |
  | `content` | 本次正文，**切在行边界**（不含半行） |
  | `offset` / `lines` | 本次覆盖的行范围 |
  | `nextOffset` | **精确续读坐标**（`=== offset + lines`）：下一次 `offset=nextOffset` 接力 |
  | `totalLines` / `totalTokens` | 全文规模自证（行数精确 ✅ / token 是 4 字符/token **估算**，工具层不引 session 侧自适应估算器） |
  | `remainingLines` / `remainingTokens` | 还剩多少 |
  | `hint` | 派生人话：本段范围 + 剩余量 + 下一句该怎么调（字段的呈现，非第二份真相） |

  **判据是「无重叠无空洞」**：反复按 `nextOffset` 接力读到装得下的最后一块（纯文本）为止，
  各段 `content` 以 `\n` 相接**等于全文经行尾归一化后的结果**（`read-file.test.ts` 两条测试真跑到底：
  LF 逐字相同 / **CRLF 则除 `\r\n`→`\n` 外逐字相同**——行尾归一化是既定口径，与既有 offset/limit
  分段读同源，改前就是 `join('\n')`；**不假装字节相同**）。
  行口径单点定义在 `lineModel`（`'a\nb\n'` = 2 行；`''` = 0 行）——不这样定，
  每个以换行结尾的文件都会凭空多出一行，续读坐标就会指到不存在的行上。
- **`hint` 不许指向一步必错的操作**：截断点后面就是超宽单行（行粒度切不开）时，`hint` 必须**说出来**
  （「第 N 行是超宽单行」+ 可执行替代：grep 定位 / bash `head -c`·`cut` 切成多行 / `offset=N+1` 跳过）——
  `hint` 是模型会盲抄的字段，不提示等于把它指向那次必然报错的读取。
- **超宽单行（minified/单行 JSON）行粒度切不开** → **仍 error**，且**不假装截断**：截了也给不出「无空洞」的
  续读坐标（切点在某行中间，下一段无法用行坐标表示）。报错文案给**全文规模自证**（字符数 / 行数 / token 估算）
  + 出口（先 grep 定位 / bash `head -c`·`cut` 切成多行后再读 / 缩 limit 读到它前面）。
  段中间遇到超宽单行同理：前一段截在它**之前**，`nextOffset` 指向它，下一次读它就是这条 error（边界一致）。

### 7. 装配（产物根怎么到 dispatch）

- `StepContext` 加可选 `toolResultsDir?: string`；`AgentRunner.run` 的 `RunInput` 加 `toolResultsDir?: string` → ctx 透传。CLI（run/chat）设 `cwd/.daluo/tool-results/`（`mkdir -p`；在 policy cwd 内 → read_file 放行 → agent 可续读）。
- **子代理复用主会话产物根**：subagent 工厂 closure 把 `input.toolResultsDir` 透传给 `runSubagent` → 子 run 同根（子代理共享主 policy cwd，读放行）。
- **产物根按 sessionId 嵌套**（dispatch 侧 `join(ctx.toolResultsDir, <sessionId>)`）：防跨会话同名 toolCallId 覆盖溢出文件（旧 stub 路径不再被新会话顶掉）。
- 缺省/无根（测试、服务端未配）→ **A 级照跑（内联省略，每项自限 ≤ 限额）**；**B 级批聚合需产物根**（落盘是唯一释放途径）——无根不强制批预算（每项已被 A 各自主限；产品 CLI/chat 装配总有根，真实场景批预算生效）。spec 诚实语义，非「B 照跑」。

### 8. dispatch 接线（tool-dispatch step）

- `executeCall` 不再负责截断：policy/schema/工具语义门过后跑 `tool.run` → 返回**原始产物** + toolName/toolCallId（供 A 判定）。
- dispatch 段2（append 前）：`budgetTurn(results, { dir })` 一步做 A+B：
  1. `mkdir(产物根)`（失败 → 整批退化 A-only）。
  2. 逐 result：measure；工具非 Infinity 且 > 生效限额 → 落盘转 stub。
  3. 剩余未落盘 raw 结果 measure 总和 > 批限额 → 从最大者起逐个落盘，直到总长落限额内（tie 按 toolCallId 序稳定）；某项落盘失败 → 该项内联省略（有界）+ 不可再压，继续压下一个（**绝不静默放行超预算批次**）。
  4. 返回预算后 output 列表 → 原串行 append 不变。
- 并行执行（段1）保持；预算与落盘在 append 前串行做（事件有序真相不变）。

## Testing Decisions

- **好测试的样子**（budget 模块纯函数/带临时目录）：
  1. `buildStub`：full + path → stub 含路径/预览/尺寸；预览按新行边界切；确定性。
  2. A 级：>限额 string → 落盘文件存在 + stub 内容 = 模板；≤限额 → 原样不动。
  3. A 级内联：无 dir → 内联省略有界 + 无文件。
  4. B 级：多个各自 < A 限额但总和 > 批限额 → 最大的被落盘转 stub，其余保留；总和 ≤ 限额 → 全保留。
  5. read 例外：read 产物永不落盘（Infinity），stub 不产生。
- **集成**（tool-dispatch，ctx.toolResultsDir 注入临时目录 + mock 工具返回超限额 string/多结果）：事件日志 output 含 stub + 路径；重放后 output 仍 stub（确定性）。
- **工具回归**：bash 无工具层 cap——超长输出真实到达 dispatch 预算（不再在工具内截）；read 大文件 offset/limit 语义保留 + 超预算**截断信封 + 续读坐标**（超宽单行才 error）。
- **在哪测**：`packages/core/test/agent/tool-result-budget.test.ts`（新）+ 改 `bash-cap.test.ts`（迁 dispatch 语义）+ `read-file.test.ts`（加字符上限）+ tool-dispatch 集成。
- **判据**：单条 > 预算、多条聚合 > 预算、无根内联、read 例外四路都到有界 stub/省略；typecheck 0 错；全量测试绿。

## Out of Scope

- grep `head_limit` 参数化 / 输出模式、bash 超时默认值、read 去重 stub、write read-first 门——**回炉2**（工具语义）逐工具补。
- token 精确估算 / context 预算触发 compaction——**回炉3**。
- 溢出文件清理策略（产物根在 `.daluo`，随会话留存；清理工具另定）。

## Further Notes

- **2026-10-14（`G2-67`，终端输出的裁剪口径对齐）**：`terminal` 工具自带一个 **32 KiB 的内部 cap**
  （`TERMINAL_TOOL_MAX_RESULT_CHARS`），而且**只留头** —— 两处都跟本节相反：① 本节明写「为什么不是工具内 cap」，
  ② 本节与 `terminal/session.ts` 都是**保尾/首尾保留**（会话层 `delta.slice(-maxReadBytes)`）。后果是
  **把会话层刚保住的最新输出又丢掉**（终端输出里尾部才是最有用的一段）。本片只改口径不改机制：
  `clipTerminalOutput` 改为**头尾保留 + 中段省略 + 如实报原文长度 + 给可行动的下一步**（`action=read` +
  `offset/limit` 分页重读），并保证返回值**不超上限**（否则统一预算会再裁一次）。判据 2 条、变异 1/1 真红
  （改回只留头 ⇒ 尾标记与「中段省略」双双落空）。**残余（如实记）**：这是「**改对了哪一端**」，
  不是「**取消了工具内 cap**」—— 把 cap 交给统一预算要先把 `action=read` 的默认页大小与落盘后的可读性定下来，
  见 `TODO.md` 的 `G2-67` 残余条。
- **为什么不是工具内 cap**：预算语义（「模型最多看 X 字符」）是**上下文属性**，只有统一出口（dispatch→append→to-llm 一条链）能保证每类产物都守同一边界；工具内 cap 各自为政、无 B 级聚合、失真点下沉。
- 对齐锚点：claudecode `toolResultStorage.maybePersistLargeToolResult`（A 级落盘 + persisted-output 模板 + 预览）+ query `enforceToolResultBudget`（单消息聚合）。

## 演进：工件的**完整性校验**（2026-10-14，`G2-34` 第四格 + `G2-36`）

**缺口**：溢出产物（`.daluo/tool-results/<toolCallId>.txt`）被**外部改写 / 磁盘截断 / 手滑覆盖**时，
`read_file` 读到的是一份「看起来正常的另一份内容」——**没有任何一层知道**（读到不同的字节，却当成原文用）。
上游把这条叫 `ArtifactCorruptionError`，并要求读侧明说「重读源头」。

**落法**：

- **落盘时记指纹**（`工具结果落盘的两处在同一处收口`）：产物旁边写一份侧车
  `<id>.txt.meta.json` = `{ sha256, bytes, lines }`（`fileHash` = sha256 前 16 位，与增量失效同一口径）；
- **读侧比一次**（`read_file`）：侧车在 ⇒ 拿**整份文件**（读侧本来就整读，再切片）算指纹比对，不符就返回
  **「工件损坏：… 与落盘时记下的指纹对不上（记的是 X，现在是 Y）——别拿它当依据：重跑产生它的那条工具命令
  （或改用源头文件）再读」**；
- **切片读也验**：校验读的是整份文件、**不随 `offset/limit` 跳过**（大产物只能切片读，那正是最需要验的一档；
  判据里有一条专钉它）；
- **没有侧车就不验**（老产物 / 普通文件）：这条判据只在**有指纹**的地方生效，不假装能验天下所有文件；
- **指纹侧车跟着主件走**（`spec/session-gc.md` 那一侧同步改）：孤儿产物被 `daluo gc` 收时侧车**一起收**；
  半截产物（侧车在、主件不在）单独收 —— 否则 `shapeOk` 会把侧车当「没形状的垃圾」**拒删**并每轮报一次。

**这不是安全机制**（如实记）：指纹与文件都在本地，不做防篡改承诺 —— 它挡的是**意外损坏**，
不是「有人故意改了再改回指纹」（那需要签名与密钥，本仓没有也不打算有）。

## 演进（2026-10-31）：中段截断按 **Unicode 码点**边界（P2 小加固，上游 kimi `eb1205c40`）

**缺陷**：`truncateMiddle` / `truncateMiddleParts` 用 UTF-16 下标切 head/tail，一个代理对
（`😀` 占 2 个 UTF-16 单元）会被劈成两个**孤立 surrogate**——落进日志/终端就是乱码；
`inlineElide` 的「原文规模」按 UTF-16 数、省略量却按保留部分算，两侧口径还不一致。

**落法**：切分改在**码点数组**上（`Array.from`），省略量与 `inlineElide` 的「原文共 N 字符」
同为码点口径（保证尾注里「保留 + 省略 = 原文」算得平）；`text.length <= limit` 的**快路径保留**
（UTF-16 都不超限 ⇒ 码点更不超），但**码点 ≤ limit 而 UTF-16 超限**时原样返回——不假截断。
本仓 `session/title.ts`（按码点累加）、`terminal/session.ts`（按字节边界）早已是这条纪律，
本次把最后一块（工具结果/预览）补齐。

**判据**（`core/test/agent/tool-result-budget.test.ts`，新增「中段截断按码点边界（2026-10-31）」3 条）：
① 400 个 `😀` + limit 100 ⇒ 头 50 + 尾 50 码点、无孤立 surrogate、省略量 300；
② 6 个 `😀`（12 UTF-16）limit 10 ⇒ 原样返回；③ `inlineElide` 的规模/省略量同为码点，ASCII 行为逐字不变。
改动前该 3 条**全红**；变异（把切分改回 UTF-16 下标）⇒ 3 条全红后还原。
