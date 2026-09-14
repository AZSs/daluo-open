# 回炉作战计划（块级重构施工清单）

> 状态：**active（2026-09-09）**。用户判定前几轮「简单件 + 贴片补丁」不够——read_file offset/limit、bash capOutput 是往旧工具上贴小改。本计划改为**管线/能力块级重构**：放开改接口与行为、不保留旧兼容位、靠测试定义新行为、全量重测。
> 方法纪律：spec 先行 + 与实现同 commit；每块 TDD；`tsc --noEmit` 0 错 + vitest 全绿才 commit；一次到位不铺空壳。现有测试若断言旧行为，**允许按新语义重定义**（非向后兼容——本计划明确放开兼容位）。
> 参考仓库：claudecode（官方，当教材读实现不整搬）、sirius / sirius-base。daluo 只做语义对齐。
> 完成即从本清单对应节标 ✅ + 勾 TODO.md「待办（回炉工程）」区——TODO 是进度追踪入口，本清单是范围/参考语义/判据。

## 对照口径

- 「浅件」判据：贴片补丁（各工具自封顶）、单一档位（policy/sandbox/compaction 模板）、无预算/无重试、语义未对齐上游。
- 回炉不改三原则（事件真相/决策点/声明式编排）——**但**会触碰「tool/result 里存什么才算真相」的边界，每块须在 spec 里显式声明豁免（如 overflow 文件 = 可丢弃派生缓存）。

## 施工队列

### 回炉 0：工具结果统一预算管线 —— ✅ 完成（`9ff1f7a`，spec 落 `spec/result-budget.md`）

- **现状浅点**：
  - 预算散在各工具自封顶：bash `capOutput`（MAX_BASH_OUTPUT_CHARS 200k，tools/bash.ts）；read_file 大文件整读拒绝 + offset/limit 引导（tools/read-file.ts）——`executeCall`/dispatch 层无统一结果预算。
  - bash `execFile maxBuffer: 10MB` 会先于任何 cap 把超长 stdout 截成 error（stdout 丢失），与「统一预算」冲突——工具层先失真，dispatch 层管不到。
  - `tool/result.output` 是 `z.unknown()`，任意大对象直接 JSON 序列化进事件日志 → 一次 bash 输出就可能灌爆后续 fold→to-llm 上下文。
- **上游锚点（claudecode 已实读）——三层护栏，统一预算在 dispatch 包装层，单位字符**：
  1. **A 级·单结果预算**：工具声明 `maxResultSizeChars`（多数 100k / Grep 20k / Read Infinity），生效阈值 = `min(声明值, 全局 50_000)`；在**统一 execute/dispatch 包装**（`toolResultStorage.maybePersistLargeToolResult`）执行——算字符数超阈值 → 内容**原样落盘** `{项目}/.claude/.../tool-results/{toolUseId}.json` + 正文替换 `<persisted-output>` 模板（绝对路径 + 2KB 预览）。
  2. **B 级·每消息聚合预算**：单条消息内 tool_result 之和 > 200_000 字符 → 最大「新鲜」结果逐个落盘压到预算内（按 tool_use_id 记账保跨轮一致 → 保 prompt cache）；在 query 发送前执行。
  3. **工具内自限语义层保留**：Read **绝不落盘**（落盘→让模型再 Read 会成环，`maxResultSizeChars: Infinity`）——超 256KB（未给 limit）→ 抛错引导 offset/limit；bash 内联前 30_000 字符 + `... [output truncated - XKB removed]`，全量落 tool-results 给 `<persisted-output>`；grep 默认 `head_limit` 250（模型可控）分页，超 20k 字符落盘。
  - 模板：`<persisted-output>\nOutput too large (X KB). Full output saved to: {绝对路径}\n\nPreview (first 2.0 KB):\n{预览}\n...</persisted-output>`；落盘失败 → 原样放行不替换。
  - 结论：**工具内自限（语义）+ 统一 dispatch 包装层（字符预算落盘）+ 每消息聚合（发送前）** 三级；纯 stub 用哨兵文本，不加协议字段。
- **重构目标（映射到 daluo + 三原则 reconcile）**：
  1. **统一结果预算模块**（dispatch 层）：`executeCall` 内对 `tool.run` 产物做字符预算（默认阈值 50k；工具可声明更小如 grep 20k）→ 超限把**序列化全文**落盘 + 内容替换为 `<persisted-output>` stub（含预览 + 路径，模型可 read 续读）。`tool/result` 事件存**有界 stub = agent 决策真相**（可重放、与 LLM 所见一致）；溢出文件是**可丢弃派生缓存**（声明豁免：不进 fold/snapshot/compaction，进程死/清理可丢不承诺）。schema 的 `output` 仍是 unknown（stub 就是一段 string 内容）——**契约零改动**。
  2. **B 级聚合预算在 dispatch 批次内做**（本轮并行 results 序列化总长超 200k → 逐个落盘最大的）：dispatch 已知整批将 append 的结果，等价 claudecode「单消息聚合」；to-llm 保持纯函数不动。
  3. **吸收贴片 cap**：删 bash `capOutput`（预算归 dispatch）；bash `maxBuffer` 提到高上限防 execFile 先截断失真（预算层之前不失真）。
  4. read_file 的 offset/limit 大文件预检 + 二进制探测 = **read 自身语义**（对齐上游 Read Infinity 不落盘——整读超限引导分段），保留在 read 内。
  - **产物目录 × read 路径白名单耦合**：溢出文件须在 agent 可读处。设计：产物根经 **ctx 装配**（RunInput→StepContext，与 readSet 同 seam）注入，CLI 设为 `cwd/.daluo/tool-results/`（在 policy cwd 内 → read_file 放行）；缺 ctx 或写失败 → **内联截断 fallback**（仍保 stub 有界，无文件引用）。子代理复用主会话产物根（共享 policy cwd）。
- **判据**：单条 > 预算的 bash/grep 输出 → dispatch 统一 stub（`<persisted-output>` + 路径）；同批多结果聚合 > 预算 → 最大者落盘；事件日志只含有界 stub、重放同态（stub 由 raw 确定性导出，测试证明）；模型可 read_file 续读完整；bash 去掉工具层 cap 后仍不灌爆。
- **涉及**：新 `agent/tool-result-budget.ts`（预算+落盘+stub 模板，纯函数部分可单测）、tool-dispatch.ts、tools/bash.ts、runner.ts/StepContext（ctx 产物根）；spec: tool-loop.md、tools.md（本计划回炉 0 节落成 spec）。
- **现有测试将变**：bash-cap.test（工具级截断断言 → dispatch 级 stub）、read-file.test 护栏部分（大文件预检语义保留则不动）；新增预算/聚合/fallback 用例。

### 回炉 1：transport 回炉（retry/退避/fallback/超时） —— ✅ 完成（`3409a23`，spec 演进节落定）

- **现状浅点**：LlmClient.request 单次 fetch + 固定 120s AbortController 超时；HTTP 非 2xx → throw；无重试/退避/jitter/错误码分类/provider fallback；流式无 idle watchdog；usage 只透传非流式、流式聚合丢弃。
- **上游锚点（claudecode 已实读）**：
  - 重试中枢 `services/api/withRetry.ts`：`shouldRetry()` 判 retryable（**408/409/>=500/529/APIConnectionError**；429 分 tier；4xx 硬错不重试）；**指数退避 500ms×2^(n-1) cap 32s + 均匀 jitter 0–25%**，`Retry-After` 秒数直取；`DEFAULT_MAX_RETRIES=10`（11 次尝试）；每轮开头查 abort、sleep abort-aware。
  - fallback：529 连续 3 次 + 显式 `fallbackModel` → **同 provider 内模型切换整轮重发**（清 assistant/tool 消息重算），不级联；另有**流式→非流式同模型 fallback**（非迁移 provider）。
  - 超时：SDK 整体 timeout（默认 10min，只盖首字节）；**流式 idle watchdog 90s**（无 chunk → abort 走 fallback）+ stall>30s 仅日志。
  - 无幂等键：每尝试现算同 body 重发（半截流式可能重复执行 tool——用「关非流式 fallback」规避）。
  - usage/cost：流式 message_delta 累计 usage；cost 按模型价格表算。
- **重构目标（对齐 + 定取舍）**：
  1. `request`/流式收包加 retryable 错误分类 + 指数退避 + jitter + `Retry-After` + 次数上限（可配置，env zod 扩展 `maxRetries`）。
  2. 流式 idle watchdog（无 chunk 超时 abort → 上层拿清晰错误）。
  3. 分阶段/超时细化：整体超时保留 + 流式 watchdog；connect/read 分拆只在 SDK 语义里才有，fetch 层用整体 + watchdog 两层即可（对齐上游「没有独立 connect/read」结论）。
  4. 同 provider **模型 fallback 链**（`fallbackModels` 可选项，529×N 触发模型切换整轮重发）；不迁移 provider/baseUrl fallback（daluo 单 baseUrl 语义）。
  5. 重试幂等：每尝试同 body（无幂等键，与上游一致）；abort-aware sleep。
  6. usage 流式累计补上（cost 表 Out of Scope——daluo 无定价诉求，usage 字段已够）。
  - **明确不移植**：订阅用户 429 不重试、fast-mode cooldown、Persistent 无人值守无限重试、跨 provider（Bedrock/Vertex）故障转移、SDK 特有 400 max-tokens 自愈（daluo 无 max_tokens）。
- **判据**：mock fetch 注入序列（429→成功 / 5xx×N→耗尽 / 4xx 不重试直接抛）断言退避次数、jitter 区间、Retry-After、abort 中断；流式无 chunk → watchdog 抛清晰错；fallbackModels 529×N → 换模型重发一次成功。
- **涉及**：llm/client.ts、llm/env.ts（`retry.maxRetries`、`fallbackModels`、`streamIdleTimeoutMs` 等可配置）；spec/llm-transport.md；llm.test/streaming.test 扩展。

### 回炉 2：工具集语义补厚 —— ✅ 完成（`60b5cbd` 2a 文件门 + `9e30972` 2b 工具语义）

- **现状浅点**：read 无去重/空文件/越界提示；write 无「已存在须先 read」门与 mtime 防陈旧；bash 默认超时 30s 过短、stdout/stderr 合并无法区分 exit；grep 上限硬编码 250 静默截断无提示、无 sort/输出模式、无 no-match 文案、固定 flags 少；glob 上限静默 slice 无提示、无 mtime 排序语境。
- **上游锚点（claudecode 已实读，逐工具）**：
  - **Read**：offset 1 起始默认 1 / limit 可选；**同文件同 offset/limit + mtime 未变 → `file_unchanged` stub**（提示直接引用此前读结果）；空文件 → warning；offset 越界 → 提示实际行数；不存在 → 带 cwd note + 建议；大小/token 双护栏（256KB 文件级 / 25k token）；**读后不触发 lsp**。
  - **Write**：已存在**必须先 Read 否则拒**（errorCode 2）；自上次读后 mtime 变 → 拒（code 3，防覆盖过期）；引导「既有文件小改优先 Edit，Write 只建新文件/整体重写」；输出 schema `create|update`，create 给"File created successfully"，update 给 patch 摘要；不强制 cwd 内（准入归 permission 层）。
  - **Bash**：默认超时 **120s**、最大 600s（env 可覆盖）；命令经 shell quote 拼接 `bash -c`；stderr 与 stdout 合并进同一输出（"interleaved"）；非零退出且判错 → throw（stderr 通道）；stdout 内联 30k 上限 + persisted-output 落盘（块1 吸收预算部分）。
  - **Glob**：**按 mtime 排序**（rg `--sort=modified`）+ `--hidden`；上限默认 100，超限尾部附 "(Results are truncated. …)"；路径统一相对化回 cwd 省 token。
  - **Grep**：`output_mode` 三档（默认 `files_with_matches` 每文件一行 / `content` 绝对路径:行号:内容 / `count` 带汇总）；files 模式**按 mtime 降序（最新在前）**；`head_limit` 默认 250、`0`=无限（**模型可控参数**），截断尾附 `[Showing results with pagination = limit: N]`；无匹配 → "No files found"/"No matches found"；rg 固定 `--hidden --max-columns 500` + VCS 排除；rg exit 0/1 都成功、20s 超时抛 `RipgrepTimeoutError`。
  - **Edit（本快照已无 MultiEdit，单 hunk 精确替换）**：唯一性约束同 daluo（不唯一非 replace_all → 拒 code9）；read 强制（读过的 partial view 也算未满足 → code6）；mtime 新于读时 → code7；**弯引号归一化 + 替换时回灌引用风格**；replace_all 用 replaceAll；new_string 为空 + old 末尾 `\n` → 整行删除特判；old==new 拒。
  - **描述引导**：路径 schema 标绝对；Bash prompt 明列 tool-preference（Glob 非 find/ls、Grep 非 grep/rg、Read 非 cat、Edit 非 sed/awk、Write 非 echo>…）防模型走 shell 裸干。
- **重构目标（对齐 + 定取舍，逐工具 spec 落定）**：
  1. **文件状态追踪 run 态**（新，替代纯 readSet 布尔）：`ctx.fileState: Map<path, {mtimeMs}>`——read 成功记录，供 read 去重、write/edit 防陈旧、edit read-first 升级为「须完整 read」；read-first 门保留 bool 版语义（放行），只增 mtime 校验。**这是本块地基，read/write/edit 共享**。
  2. read_file：去重 stub（同 offset/limit + mtime 未变 → 哨兵提示用上文）；空文件/越界 offset/不存在提示（带 cwd note）；偏移语义已对齐。
  3. write_file：已存在文件**须先 read_file**（本 run 内），否则拒；mtime 比 read 时新 → 拒（防覆盖过期）；description 引导「既有小改用 edit、write 建新/整体重写」。
  4. bash：默认超时 30s→120s（max 600s 入 schema）；stderr/stdout 合并保留（对齐上游 interleaved，不拆）；exit code 结构化进 error detail 已有。
  5. grep/glob：grep 加 `head_limit` 参数（默认 250、0=无限）替代硬编码截断 + 截断提示 + no-match 文案 + files 模式按 mtime 降序（rg `--sort=modified` + 翻转）+ 固定 `--hidden`；glob 加 mtime 排序 + 截断提示（`truncated` 标记）；返回结构 daluo 保留结构化 matches（其 grep→edit 流程依赖，比上游 text 更结构化——**取舍：不搬 text 输出，搬排序/上限/文案语义**）。
  6. edit：`old==new` 拒；new_string 空 + old 以 `\n` 结尾 → 整行删除特判；弯引号归一化（取舍：先评估真实需求，低优先可跳过——daluo 尚无弯引号 bug 实证）。
- **判据**：读同文件两遍（未变）第二次 → stub；write 未 read 覆盖 → 拒；bash 跑长命令不因 30s 误杀；grep `head_limit` 参数生效且截断有提示、mtime 降序稳定；glob 截断有提示。
- **涉及**：tools/read-file.ts、write-file.ts、edit.ts、grep-glob.ts、bash.ts（超时）、tool-dispatch.ts（fileState run 态）；spec: tools.md、edit-tool.md、grep-glob.md（各自同 commit 更新）。
- **现有测试将变**：read-file.test（加去重/提示）、write-file/edit 测试（加 read-first 覆盖门/防陈旧）、grep-glob.test（head_limit/排序/文案）。

### 回炉 3：compaction 模板细化 + token 预算驱动 —— ✅ 完成（`7d1589d`）

- **现状浅点**：触发只按**消息条数**（runner autoCompact.maxMessages 40），无 token/context 预算；ruleSummary 是确定性 200 字符首尾截断（无 LLM 摘要选项接线）；compaction 在 runner.run **结束后**触发（当轮/长 tool 循环内不生效——超预算发生在 request 组装时已灌满）；保留窗口 keepMessages 只是尾部消息数，未显式保 tool-call/result 配对。
- **上游锚点（claudecode 已实读）**：
  - **触发 = 每 query 前按 token 预算阈值**（`autoCompact.ts`）：effective = contextWindow − min(maxOutput, 20k)（给摘要输出预留）；threshold = effective − 13k（`AUTOCOMPACT_BUFFER_TOKENS`）；另档 warning/error 阈值多留 20k；**熔断：连续 3 次失败本会话放弃**（防 prompt_too_long 死循环）；递归守卫：querySource ∈ {session_memory, compact} 不触发；估算 `tokenCountWithEstimation`（无真 tokenizer 的近似）。
  - **摘要提示模板**（`compact/prompt.ts` BASE_COMPACT_PROMPT）：前置「只准 TEXT 禁任何 tool call」；9 段结构——Primary Request / Key Technical Concepts / **Files+Code Sections（文件名+全代码段 verbatim）** / Errors and fixes（尤其用户纠正）/ Problem Solving / **All user messages（非 tool result 的每条用户消息都列全，防意图漂移）** / Pending Tasks / Current Work / **Optional Next Step 贴最近原话**；`<analysis>`（草稿）包 `<summary>`，落上下文前剥 analysis。
  - **压缩后保留**（`compact.ts`）：boundaryMarker → summary → messagesToKeep → attachments → hookResults；全量路径**重建附件**（最近读文件 ≤5 个 / 总 50k token / 每文件 5k、skill 附件、工具 delta 重新宣告）；summary 带 **transcriptPath**——「要精确细节读完整 transcript」。
  - **partial compact（手动 /compact）**：direction `up_to` = 只摘要 pivot 之前的消息、保留之后；`from` = 反向。
- **重构目标（映射到 daluo + 定取舍）**：
  1. **触发改 token 预算估算**：注入估算器（无 tokenizer → `chars/4` 近似 + 可注入 usage 精确值）；阈值配置（默认 contextWindow 假设可注入，如 64k，threshold = effective − 预留）；**request step 发送前预算检查**：估算 chatMessages 超阈值 → 先 compact 再重建 messages 重发（对齐上游「每 query 前」）；熔断连续失败。
  2. **LLM 摘要选项接线**：compaction 增可选 `summarize`（工厂注入 llm）——用上游 9 段模板生成摘要存 `compaction/summary.summary`；ruleSummary 保留为无 llm 兜底。模板落 `session/compact-prompt.ts`（对齐 9 段：全 user 消息 verbatim、代码段、当前工作/下一步）。
  3. **保留窗口保配对**：keepMessages 窗口内完整保留 assistant tool-call + 其 tool/result（向上取整到完整 tool 轮），shadowed 清理规则不变。
  4. autoCompact 触发位置：从 run 末移入 request step 发送前（同 1）；run 末的按消息数兜底删除（被预算取代）。
  - **取舍/不移植**：附件重建（文件/skill 附件——daluo 无 attachment 体系）；boundaryMarker/session-memory-compact/partial direction（daluo 无多段 pivot 场景）。
- **判据**：构造超预算会话 → 下一 request 发送前自动 compact → fold=摘要+保留窗口且 tool 配对完整；重放同态；LLM 摘要模板产出含 9 段要求（mock llm 断言）；熔断生效。
- **涉及**：session/compaction.ts（+compact-prompt.ts）、agent/request-step.ts、agent/runner.ts、agent/chat.ts；spec/compaction.md、session-event.md；compaction.test 扩展 + chat 测试。

### 回炉 4：policy / sandbox 多档 Profile + bash 规则 DSL —— ✅ 完成（`1aedcb3`）

- **现状浅点**：createPolicy 单档（cwd 白名单 + DEFAULT_FORBIDDEN **子串** + ask paths/commands 子串）；子串匹配脆弱（`rm -rf /` 子串防不住变体，如 `rm -rf --no-preserve-root /` 带参数重排）；无 Profile 档位概念；sandbox-exec 黑名单单档写死（禁写破坏面 + 禁网），无读白名单/域名放行参数。
- **上游锚点（sirius 已实读 + claudecode 对照）**：
  - **三件套**（`permission.ts`）：`Action = allow|ask|deny`；`Profile = read-only | workspace-write | danger-full-access`；Rule = 按工具维度 path→Action，**优先级 = JSON key 顺序 findLast（后写胜）**。
  - **Profile 是 allow 决策的黄金法则 gate**（`sandbox-policy.ts`）：danger-full-access（默认）→ allow 仅凭 `userExplicitlyApproved` 放行；workspace-write / read-only → **须 OS 沙箱激活才 auto-approve，否则降级 AskUser**（执行层与规则面同代码路径，差异在用户想配出的规则）。Profile 不自动生成每工具规则。
  - **bash_rules DSL**（`bash-rules.ts`）：`{ program, args?: (string|string[])[] , action }`；匹配 = **token 前缀匹配**——`tokens[0]` 精确等 program、`args[i]` 对 tokens[i+1]（string=精确 / string[]=任一）；无 args = 任意调用该程序命中（前缀，命令可更长）；命令短于 program+args 不算命中；**first-match wins**（声明顺序即优先级）；分词用 shell-quote，**含操作符/未知 entry 一律不分词→不命中**（保守）。与粗粒度 bash 通配 Rule 正交。
  - **ask 分支收窄**：先 `isSafeReadOnly` 只读安全白名单自动放行（cat/cd/echo/grep/ls/pwd/… + 条件旗标判定 git 只读子命令/find/sed `-n Np`/rg），再 DSL，再 AskUser——把「问用户」面收窄到真副作用处。
- **重构目标（对齐 + 定取舍）**：
  1. `PolicyConfig` 加 **`profile?: 'read-only' | 'workspace' | 'danger-full'`**（danger-full 默认）→ allow 决策 gate：workspace/read-only 且 OS sandbox 未激活 → 该 allow 降级 ask（对齐 sirius「沙箱强制才 auto」）；darwin sandbox-exec 激活视为沙箱在位。
  2. **命令规则 DSL 替代纯子串**：新 `BashRules = { program, args?, action }[]` token 前缀 first-match（命令分词：含 `|&;<>` 等操作符 → 不分词保守）；DEFAULT_FORBIDDEN 字面量改写为等价 program 规则（rm/mkfs/dd/… 带危险 args）+ 保留字符串兜底；ask.commands 同理迁 DSL 或留子串（paths 子串已够）。C1 ask 哨兵契约不变。
  3. **只读安全命令自动放行集**（可选起步）：cat/cd/ls/pwd/echo + git 只读子命令 → 直接 allow（省 ask）；先落地白名单集，危险旗标判定随触发场景。
  4. sandbox profile 生成加**参数化**（读白名单 / 网络域名放行），从 policy 档派生——v1 保持黑名单默认，参数化接口留出（C4 扩展）。
- **判据**：profile=workspace 且 sandbox 关 → allow 降 ask、sandbox 开 → allow；DSL `{program:'rm', args:['-rf']}` 命中 `rm -rf x` 但放行 `rm file`（子串时代误伤消除）；命令含 `|` → DSL 不命中回落 ask；只读白名单命中自动放行不进 ask。
- **涉及**：agent/policy.ts（+bash-rules 分词模块）、tools/sandbox.ts、cli-shared applyDefaultPolicy（profile 档 + DSL 装配）；spec/policy.md（+c1 演进节）；policy/sandbox 测试重写。compat-sirius 施工队列 #4。
- **现有测试将变**：policy.test / policy-loop / permission-ask 的禁命令断言从子串语义改 DSL 语义。

### 回炉 5：memory recall 预算滤噪 —— ✅ 完成（`c945f9d`）

- **现状浅点**：recall 是大小写不敏感子串检索（key/content 含 query 即中），无相关性排序、无结果上限/预算、无单条截断——project 记忆多后命中一堆噪音全文灌给 LLM；无「本次已见去重」。
- **上游锚点（claudecode memdir 已实读 + sirius 对照）**：
  - **检索 = LLM 相关性排序**（`findRelevantMemories.ts`）：扫 frontmatter manifest（≤200 文件）→ 默认 Sonnet sideQuery 挑**最多 5 个**「确信有用」（max_tokens 256 + JSON schema）；拿不准就不选，空列表合法；**已 surface 过的/已 Read 的不选**（名额花新候选）；全量内容不预读，只读选中 ≤5 个正文。
  - **防灌爆预算**（`attachments.ts`）：每文件截断 **200 行 / 4096B**（截断提示用工具读全）；每轮注入 ≤5×4KB≈20KB；整会话 **60KB 上限**，命中即停 prefetch；附件头带**新鲜度/陈旧提示**让主模型判漂移。
  - **对照 daluo**：recall 子串检索 + 无上限；写侧裸 key/content。
- **重构目标（定取舍：不引 sideQuery LLM——daluo 保确定性检索，预算滤噪对齐）**：
  1. **相关性排序**（确定性）：key 命中 > content 命中；key 前缀/精确命中 > 子串；query 分词命中次数多的在前。
  2. **结果预算**：top-N 上限（默认 8）+ 每条截断（默认 ~600 字符 + `…`）+ 总量上限；超限尾部附「另有 M 条未显示，收窄 query」；单条大 content 截断提示（如 read 某 key 覆盖记忆需显式 read？daluo 记忆在 .daluo/memory.jsonl，read 会 policy 允许——截断提示指向全文文件可读）。
  3. **会话内已见去重**（可选，若需防模型反复 recall 同几条约定的噪音，recall 工具带 per-run 已返 key 记忆滤除）——低优先，随真实反复场景。
- **判据**：构造多条命中 → 返回排序 top-N + 截断 + 超限提示；key 命中排在 content 命中前；决定性测试。
- **涉及**：memory/memory.ts（recall 排序/预算）、tools/memory.ts（文案）；spec/a4-memory.md 演进节；memory.test/memory-tools.test 扩展。

## 审视后补充的浅件（候选，随触发场景择机）

- **overflow 已接真实触发源**（2026-09-09，独立能力非回炉块）：request-step catch context-length 400 → detect-overflow → compact step 真 compactSession → 回归 request；熔断 2 fail-loud。detect-text-loop **已于 2026-09-14 进主链**（原「无真实多段重复源」的前提被 completion-guard 的纠正循环证伪，见 `spec/scheduler.md` §3.1）。
- **on/error 决策点只包 LLM 错误**：工具执行错误直接进 result 不进 on/error（工具错误是 LLM 的输入，语义成立，不改）。
- **run/server 无 ask 确认通道**（fail-safe deny 是意图）：产品层「run 给 `--yolo`/`-y` 之类显式放行」随触发场景，不在核心回炉范围。
- **文件状态 run 态（fileState）**：见回炉 2 #1，作为 read/write/edit 共享地基，随回炉 2 落地（非独立块）。

## 顺序与交接

按伤害排序：回炉 0（结果预算，防灌爆——最直接伤害）→ 回炉 1（transport）→ 回炉 2（工具语义）→ 回炉 3/4/5（compaction/policy/memory 各成块）。每块完成后向用户汇报再继续下一块。sirius×daluo 对照清单（compat-sirius.md）不动——本计划是「已实现件的厚化」，两清单并行：新能力走 compat 队列，厚化走本清单。已对照研究报告（2026-09-09 实读 claudecode + sirius）逐块定锚。
