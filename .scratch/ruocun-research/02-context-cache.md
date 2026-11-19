# 02 · 上下文压缩 / 前缀缓存 / 召回

## 0. 一句话结论

两边都「能压、不丢真相、缓存有账」，差距性质是**互补的缺能力**而非代差：若存多出一道「先裁历史工具结果再摘要 + 原文按归档 ID 精确回查 + 预算按真实外发请求体算」的工程闭环；大罗多出「压缩代价闸（reclaim）+ 逐工具级缓存断裂归因」。缺省摘要质量上若存明显更强：若存自动压缩**默认走 LLM 摘要**（`src/ruocun/agent/context_runtime.py:271-287`、`:379-381`），大罗缺省是**800 字规则截断**（`packages/core/src/session/compaction.ts:216`、`packages/core/src/session/context-budget.ts:113-119`）。

## 1. 若存怎么做（证据）

### 1.1 请求预算：按「真要发出去的那份请求体」算

- 预算从模型窗口切三块：输出上限、headroom（8% 的 `available`，夹在 32–65536）、阈值 `min(0.8×window, available−headroom)`，保留窗口取 `available` 的 16%：`src/ruocun/agent/compaction_policy.py:46-72`。
- 估算对象是**最终 Chat / Responses 请求体**，含 messages 结构、tools schema、instructions：`src/ruocun/agent/compaction_policy.py:88-100`；请求体由客户端同一套 `buildRequestBody` / `buildResponsesRequest` 构造，避免「估的」与「发的」两套形状：`src/ruocun/agent/context_runtime.py:167-182`。
- 触发有三处：轮边界 `should_compact`（`src/ruocun/agent/loop.py:303-308`）、每请求前的 preflight（`src/ruocun/agent/loop.py:329-337` → `src/ruocun/agent/context_runtime.py:184-201`）、服务端 context-length 400 后最多补压 2 次（`src/ruocun/agent/loop.py:423-431`）。
- 实际外发请求的输出上限也被预算反向约束（`prepare_request` 把 `budget.output_limit` 写回请求）：`src/ruocun/agent/context_runtime.py:150-165`。
- token 估算是粗估：字符数/3，UTF-16 计长，图片按 100 字符（`src/ruocun/agent/compact.py:25-39`）；请求级按「每条 +4 + 工具 schema + instructions」：`src/ruocun/agent/compaction_policy.py:75-100`。

### 1.2 分级回收：先裁工具正文，够用就不做摘要

- 第一级：单条 tool result 正文 > 8192 字符 ⇒ 留前 4096 + 后 1024，中段标记省略，尾附 `[原文归档:<id>；用 ArchiveRead 读取完整结果。]`：`src/ruocun/agent/compact.py:127-154`；逐条替换并把 archive id 记进候选：`src/ruocun/agent/compact.py:157-176`。
- 裁剪后若已低于阈值，直接提交 pruned 候选，不发摘要调用：`src/ruocun/agent/compact.py:201` + `:217-218`。
- 仍需摘要时按 token 累加选切点（默认保留 ≈16% available），切点**避开未配对的工具调用/结果**（回退到工具组边界）：`src/ruocun/agent/compact.py:95-115`、`:226-238`。
- 摘要请求读的是**原始连续前缀** `messages[:cut]`，注释明写「让模型服务有机会命中缓存」：`src/ruocun/agent/compact.py:246-249`；摘要替换旧段且必须严格缩小（否则拒绝）：`src/ruocun/agent/compact.py:252-256`。
- 旧摘要不永久追加、而是随被折叠区段一起重整（旧摘要在 history 里被再次摘要）：`src/ruocun/agent/compact.py:78-81`、`:219-222`。
- 摘要请求沿用主请求的 model/tools（同模型时），只剥 `tool_choice`/输出上限；换摘要模型时显式丢 tools 并注明「原模型 KV 缓存无法复用」：`src/ruocun/agent/context_runtime.py:289-322`。
- 失败语义最严：摘要空/截断/超预算/取消/保存未确认 ⇒ 抛 `CompactionFailed`、原视图保留、本轮停止（`src/ruocun/agent/context_runtime.py:53-54`、`:363-419`、`src/ruocun/agent/loop.py:205-219`）。另有熔断：连续 3 次摘要失败 + 5 分钟冷却（`src/ruocun/agent/context_runtime.py:121-123`、`:274-287`）。
- 提交是事务性的：候选必须与「准备时那份投影」逐字一致才允许发布，否则拒绝过期候选：`src/ruocun/session/conversation.py:339-350`。

### 1.3 前缀缓存：静态头 + 尾部追加快照 + 逐请求审计

- 系统提示是唯一静态头；**目录事实**这类易变信息作为 user 消息**追加在尾部**，且只在变化时追加：`src/ruocun/agent/runtime_context.py:18-25`、`src/ruocun/agent/context_runtime.py:203-208`。
- 记忆启动快照「每个进程在启动时固定一份」，避免任务期反复改系统头：`src/ruocun/agent/runtime.py:600-603`；系统头重建只发生在换模型/切账号、切语言、resume：`src/ruocun/agent/runtime.py:690-696`（调用点 `:1778`、`:1898`、`:2093`）。
- 每请求都记一条缓存审计（usage 命中/未命中 + sys/tools/tail 指纹 + 变更维度 + 首个分歧偏移与样本），落 `cache.jsonl`：`src/ruocun/session/cache_audit.py:79-95`、`:108-154`；主/子代理请求在 `src/ruocun/agent/loop.py:390-403` 接线。
- 运行时告警：命中率从 ≥50% 掉到再降 ≥0.5 且 prompt ≥4000 时出声：`src/ruocun/session/session.py:70-83`（接线 `src/ruocun/agent/runtime.py:638-641`）。
- 报告侧给出「/audit」式诊断，含「四维稳但空闲超 TTL」的启发式判定：`src/ruocun/session/cache_audit.py:180-201`；`/context` 给系统/工具/技能/历史/请求粗估与阈值：`src/ruocun/agent/context_runtime.py:483-506`。
- **对外可复现对标**：五道同题缓存命中 99.34% vs dsh 99.07%，给了公式（命中 token ÷ 总输入 token、先加分子分母）、逐题表、以及口径限制（各一次有效试次、推理力度不同、协议不同）：`docs/benchmark/README.md:29-39`。

### 1.4 原文回查：归档 ID + 分页 + 血缘

- 摘要与裁剪消息里都内嵌归档 id 指针：`src/ruocun/agent/compact.py:149-153`、`:252-254`。
- 归档读取可重建派生消息背后的**原文列表**（summary/prune 展开其 sources，按 `raw_seq` 排序），并支持 offset/limit 分页（默认 4096、上限 16000）：`src/ruocun/session/archive.py:344-400`。
- 回查工具 `ArchiveRead` 绑定当前执行范围、只收归档 ID（拒绝路径/其它会话）、分页 1–16000：`src/ruocun/tools/archive_read.py:13-37`。
- 上游血统自述：压缩参考 dsh 固定提交的 `compaction-basic`（完整请求预算 / 近期原文保留 / 工具结果头尾裁剪 / 旧摘要重整）：`NOTICE.md:9`、`docs/context-management.md:5-16`。
- 验证规模：上下文/缓存/归档相关测试函数共 97 个（14 个测试文件，口径 `grep -c "def test_"`；如 `tests/test_summary_prefix_runtime.py` 6、`tests/test_advanced_context_compact.py` 13）。

## 2. 大罗怎么做（证据）

### 2.1 触发与预算

- 阈值 = `window − reserveOutput(20k) − buffer(13k)`，两笔均可配且 `reserve+buffer ≥ window` 时 fail loud：`packages/core/src/session/context-budget.ts:339-345`、`:185-220`。
- 但阈值判的是**会话历史**（`slice(1)`），静态 system 与工具定义不计入阈值、只在估算里当 `overheadChars` 扣掉：`packages/core/src/session/context-budget.ts:412-433`、`packages/core/src/agent/request-step.ts:396-412`。→ 判据口径与若存的「整请求」不同（见 §3）。
- 估算来源分级：provider 实测 `promptTokens` 当锚点、只估锚点之后的增量；锚点被压缩作废（`compaction/summary` 之后重算）：`packages/core/src/session/context-budget.ts:381-391`、`packages/core/src/agent/request-step.ts:401-406`。
- 自校准：实测 tokens/字符 用 EMA 修正固定 4 字符/token 的粗估：`packages/core/src/session/token-estimator.ts:14-37`，每轮观测 `packages/core/src/agent/request-step.ts:642-646`。
- 发送前最多连压 3 次（`MAX_COMPACTIONS`），不提交就 break：`packages/core/src/agent/request-step.ts:435-453`、`packages/core/src/session/compaction-policy.ts:21`。
- 服务端 400 恢复走 step 而非 if：`request-step.ts` 置 `ctx.overflow` → detect-overflow → compact step，保留窗口逐次减半、紧急通道 `force`，压不动则如实停（`ineffective`）：`packages/core/src/session/scheduler/steps/overflow.ts:18-30`、`:85-127`。

### 2.2 压缩内容与它的取舍

- 压缩是事件（`compaction/summary` + 诊断 `compaction/reclaim`），投影由 fold 生成「摘要 + 保留窗口」，被遮蔽的 tool-call 从保留消息重新推导、不信写入方自报清单：`packages/core/src/session/compaction.ts:402-547`、`packages/core/src/session/fold.ts:511-529`。
- 缺省规则摘要（无 LLM）：总 800 字、单条先压到 240 字、条数 >8 改均匀采样、剥掉上一条摘要与折叠边界标记：`packages/core/src/session/compaction.ts:216-238`、`:286-327`。
- LLM 摘要（`DALUO_SESSION_LLM_SUMMARY=1` 才开，缺省关）复用**与主请求逐字节相同**的前缀 + tools + `toolChoice:'none'`，只在尾部追加摘要指令：`packages/core/src/agent/request-step.ts:352-394`；失败/返回空回落规则摘要且**出声**（`warnSummaryDegraded`）：`packages/core/src/session/compaction.ts:200-205`、`:449-471`。
- 保留窗口二维取小：条数（缺省 40）+ token 预算（缺省 20k），至少留最新一条：`packages/core/src/session/compaction.ts:340-360`、`packages/core/src/session/context-budget.ts:151-156`。
- 压缩后重注最近读/改过的文件正文（≤5 个、单文件 8k 字符、总量 40k 字符），读失败如实记账：`packages/core/src/session/compaction.ts:34-42`、`:71-150`。
- 回收代价闸：回收 <2000 token 或占比 <5% 不提交；拒绝后按「历史又长了一层地板」冷却；服务端缓存冷（>5 分钟无 assistant）时只守绝对地板：`packages/core/src/session/reclaim-gate.ts:17-20`、`:42-100`、`packages/core/src/session/compaction.ts:405-438`、`:507-512`；裁决与估算四数落日志（可复盘「差点多少」）：`packages/core/src/session/compaction.ts:523-545`。

### 2.3 前缀缓存：结构上「只追加」，断裂只认实测

- 动态上下文块**落日志**（`context/injected` 事件）而不是每轮插到「最后一个 user 之前」，位置固定 ⇒ 请求是「日志纯函数 + 尾部追加」：`packages/core/src/agent/request-step.ts:237-242`；整块逐字去重（比最近 K 条，防 A/ A+提醒 来回追加）：`:312-331`。判据直测前缀：`packages/core/test/session/context-injected.test.ts:90`（块不变 ⇒ 两次请求逐条前缀相同）、`:116`（块变 ⇒ 追加尾部、旧前缀逐字节保留）。
- 记忆块顺序有缓存理由：常驻索引在正文**前**，否则每轮块非前缀 ⇒ 每轮白追加并炸前缀：`packages/core/src/agent/memory-context-parts.ts:10-14`。
- 断裂归因：指纹按 system / tools / **逐工具 schema 拆 description+parameters 两半** / model / 历史条数 / 历史头 / 历史整体 hash：`packages/core/src/agent/cache-break.ts:21-47`；触发只认「provider 真回的 cachedTokens 真降」（降 ≥2000 且 <0.95×上轮），指纹只当解释，压缩/回收造成的下降标 `expected`：`:68-69`、`:118`、`packages/core/src/agent/request-step.ts:589-618`；无基线时落 `cacheUnattributed` 标记而不是算 0：`request-step.ts:486-488`。
- 稳态命中率口径：排除首冷、缺账不摊 0、平均 prompt <512 判「短前缀不可判」、稳态不足 2 轮不判异常：`packages/core/src/session/cache-observability.ts:25`、`:89-96`、`spec/cache-observability.md:40-78`（含 M-A…M-H 变异验证）。
- 显式缓存断点只对 Anthropic 系、缺省关、只装饰发出那一份（不进日志/指纹/ fold）：`packages/core/src/llm/cache-breakpoint.ts:1-27`、`:35-60`、接入 `request-step.ts:509-528`。
- 实测规模：78 个真实会话、1253 条 tool/result、2.6 亿 prompt token，稳态命中 99.0%，6 条断裂全是压缩改写历史头：`spec/llm-transport.md:443-452`。

### 2.4 原文回查：靠事件日志 + 关键词检索

- 真相是 append-only 事件日志，压缩不改日志（fold 才折叠），摘要消息带「折叠了多少条 + 原文仍在本会话日志里、用 session_search 找回」的指路行：`packages/core/src/session/summary-mark.ts:15-39`、`packages/core/src/session/fold.ts:515-529`。
- 检索实现只索引 **user/assistant 文本**，明确「不含 tool/result」：`packages/core/src/session/search.ts:54-69`；默认包含当前会话（`excludeFile` 可选、缺省包含）：`:49`、`:166-179`。命中以 `file#seq` 指回日志、可用 `--resume` 查看：`packages/core/src/agent/tools/session-search.ts:25-26`。
- 大工具结果在写入时有预算：单条 50k 字符、每批 200k 字符，超限落盘成带路径的 `<persisted-output>` stub，模型据此 `read_file` 续读：`packages/core/src/agent/tool-result-budget.ts:21-26`、`:214-229`。
- **缺**：被压缩折叠掉的普通 tool result 没有给模型的可寻址指针（日志里仍有 seq，但没有「按 seq 读回」的工具出口），而 `session_search` 又不索引 tool/result ⇒ 模型拿不到「按 ID 取回原文」这条路（这是相对若存的实质缺口，也指向 `summary-mark.ts:37-39` 那句指路对工具结果过度承诺）。

## 3. 对照表

| 关注点 | 若存 | 大罗 | 判定 |
|---|---|---|---|
| 触发时机 | 轮边界 + 每请求 preflight + 400 后补压 2 次 | 发送前预算循环（≤3）+ overflow step（减半重试 ≤3） | 打平（形态不同；大罗分支是 step） |
| 预算口径 | 真实外发请求体（messages+tools+instructions） | 只判历史，静态 system/工具面当 overhead 扣掉 | **若存优**（判据更完整，见 §4 P1） |
| token 估算 | 字符/3 + UTF-16 + 图片标称 | chars/4 + 图片标称 + provider 实测锚点 + EMA 自校准 | **大罗优**（有实测闭环） |
| 保留窗口 | 单维 token（available 的 16%） | 条数 ∩ token 两维取小（40 / 20k） | **大罗优** |
| 分级回收 | 先裁历史工具正文（8k→4k+1k+指针），够用不发摘要 | 只有摘要一条路（规则或 LLM） | **若存优**（缺能力） |
| 缺省摘要质量 | 默认 LLM 摘要（逐轮调摘要模型） | 默认 800 字规则截断，LLM 摘要需开 env | **若存优**（召回质量差一档） |
| 摘要请求前缀连续性 | 原始连续前缀 + 原 tools（换摘要模型才丢 tools） | 与主请求逐字节相同 + tools + toolChoice none | 打平（都做对；大罗更严） |
| 压缩失败语义 | 保留原视图、停本轮（绝不丢细节） | 降级规则摘要并出声、继续（可用性优先） | 形态不同（各让一头） |
| 回收代价闸 | 无（只要求候选变小） | 2k/5% 地板 + 冷却 + 冷热判定 + 裁决留痕 | **大罗优**（缺判据） |
| 切点/工具组完整性 | 显式避让未配对工具（切点后退） | fold 重新推导 toolCalls，结构上不会断配对 | 打平（大罗形态更省心） |
| 压缩后重注 | 锚点（system+hook）+ 置顶 todo | 最近读改文件正文 + fold 自有 goal/plan/todos | 打平（重注对象不同） |
| 前缀布局 | 静态系统头 + 目录快照追加尾部 | 静态系统头 + `context/injected` 落日志 + 块去重 + 判据钉前缀 | **大罗优**（有测试钉住） |
| 断裂归因粒度 | model/sys/tools/tail + 首个分歧偏移 + 审计文件 | 逐工具 schema 两半 + 历史头/条数 + 实测降幅 + expected 归因 | **大罗优**（更细更准） |
| 命中率度量 | 累计命中率 + 运行中 0.5 降幅告警 | 稳态口径（排首冷/缺账/短前缀/单轮）+ 变异验证 | **大罗优**（口径更硬） |
| 对外可复现对标 | 五题 vs dsh 99.34%/99.07%，给公式与限制 | 仅自家 78 会话 99.0%，无跨框架同题表 | **若存优** |
| 原文回查 | 归档 ID + 分页 + 血缘重建（含 tool result） | 关键词检索（不索引 tool/result）+ 大结果落盘路径 | **若存优**（缺能力） |
| 压缩可观测 | SQLite 归档/审计文件派生 | `compaction/summary` + `compaction/reclaim` 事件（replay 可复算） | **大罗优** |
| 工具结果预算 | dispatch 时 16k 落盘 + 压缩时再裁 | dispatch 时 50k/批 200k 落盘 stub | 打平（若存多一道历史裁剪） |

## 4. 大罗该学的（按优先级）

### P0-A 自动压缩缺省走语义摘要，规则摘要退为降级
- 学什么：LLM 摘要已是现成路径（`packages/core/src/agent/request-step.ts:352-394`），只差缺省打开；成本顾虑可用「摘要 usage 落 `compaction/summary`」消解（字段已存在，`packages/core/src/session/compaction.ts:490`）。
- 落点：`packages/core/src/session/context-budget.ts:110-119`（`DALUO_SESSION_LLM_SUMMARY` 缺省）、`packages/core/src/session/compaction.ts:449-471`。
- 可验证判据：一条含「暗号」的长会话自动压缩后，摘要里仍含该名词/路径（可用 `packages/core/test/session/long-context-demo.test.ts` 那套演示做正控）；且 `compaction/summary.usage` 非空、成本进账。

### P0-B 加一级「先裁历史工具结果」的回收
- 学什么：超过阈值的会话先裁旧 tool result（>8k 字符留头 4k+尾 1k + 可回查指针），裁剪后已低于阈值就不发摘要（若存 `src/ruocun/agent/compact.py:127-176`、`:201`、`:217-218` 的阶梯）。
- 落点：`packages/core/src/session/compaction.ts` 候选产出处（`compactSession` 之前）+ 复用 `packages/core/src/session/reclaim-gate.ts` 的闸。
- 可验证判据：单条 30k 字符 tool result、历史刚过阈值 ⇒ 注入的 `summarize` 零调用、投影 token 显著下降、reclaim 闸仍过、`compaction/summary` 里能看出是裁剪而非摘要。

### P0-C 让折叠/裁剪掉的历史可寻址回查（召回）
- 学什么：给被折叠区间留可寻址指针（seq 范围即可），提供按指针分页读原文的能力；至少让 `session_search` 覆盖 tool/result（若存用归档 ID + 分页 `src/ruocun/session/archive.py:344-400`、`src/ruocun/tools/archive_read.py:13-37`）。
- 落点：`packages/core/src/session/summary-mark.ts:15-39` 的指路行、`packages/core/src/session/search.ts:54-69`（索引面）、`packages/core/src/agent/tools/`（读回出口）。
- 可验证判据：压缩后按摘要里的指针取回原文，逐字节等于日志原事件（含 tool result）；`session_search` 能命中折叠前的工具结果关键词。**顺带修掉 `summary-mark.ts:37-39` 对工具结果的过度承诺。**

### P1-D 预算口径纳入静态开销
- 学什么：阈值应按「总请求压力」判（历史 + 静态 system + 工具面），或把 overhead 显式计入阈值，而不是只判历史（若存整请求口径 `src/ruocun/agent/compaction_policy.py:88-100`）。
- 落点：`packages/core/src/session/context-budget.ts:339-345`（`contextThresholdTokens`）+ `packages/core/src/agent/request-step.ts:435`。
- 可验证判据：构造 window 128k + 工具面 ≈30k token + 历史 ≈70k 的会话，压缩应触发（现口径下不触发，只能等 provider 400）。

### P1-E 保留窗口内的超长工具结果也裁剪
- 学什么：`keepTokens` 之外，对保留窗口里单条超长 tool result 做头尾裁剪（不摘要），保住「最近这一步」的协议完整性。
- 落点：`packages/core/src/session/compaction.ts` 候选产出 / `packages/core/src/session/fold.ts` 投影。
- 可验证判据：保留窗口含 40k 字符 tool result 时压缩后投影降 ≥30k 字符，且请求协议自证仍过（`packages/core/src/agent/request-step.ts:526-527`）。

### P2-F 补一份对外可复现的缓存命中对标
- 学什么：把 `cachedTokens` 纳入 eval 每任务列 + 同一模型同题的跨框架（含 dsh）命中率对照与口径说明（若存 `docs/benchmark/README.md:29-39`）。现有只是自家聚合（`spec/llm-transport.md:443-452`）。
- 落点：`spec/eval-harness.md` + eval 产物列（复用 `packages/core/src/session/cache-observability.ts` 的稳态口径）。
- 可验证判据：一份跑批产物同时给每任务 prompt/cached/命中率与汇总口径（排首冷、缺账单列），且任何人可用产物复算。

## 5. 大罗不该学的 / 口径不同

- **SQLite 归档当会话真相**：若存的归档在 SQLite（`src/ruocun/session/archive.py:344-400`），对大罗踩红线（`spec/derived-index.md:1-5`）。要学的是「ID 可寻址 + 分页 + 血缘」这条**判据**，落点在大罗事件日志（seq 区间/内容指纹），不引第二真相。
- **「压缩失败即停本轮」**：若存严格保真（`src/ruocun/agent/context_runtime.py:363-419`），但大罗产品目标是长会话可续，已有「降级 + 出声」（`packages/core/src/session/compaction.ts:200-205`）更合适；停本轮只该做显式档。
- **兼容层包袱**：若存的 JS Number / UTF-16 对齐解析（`src/ruocun/agent/context_runtime.py:65-95`、`src/ruocun/agent/compact.py:20-39`）是为与其 Node 参考语义对齐的历史包袱；大罗原生 TS，不应搬进 token 估算。
- **死函数**：若存 `shouldCompact(ratio=.85)` 只被测试调用（`src/ruocun/agent/compact.py:42-43`；`src/` 内无调用点）。大罗若加分级回收，阈值必须复用同一套预算（大罗红线③同源要求），不要新增第二个阈值函数。
- **Windows-only / 单进程 CLI 形态**：若存发布为 Windows x64 wheel（BRIEF §2），该形态本身不是大罗要学的东西。

## 6. 未核实清单

- 若存五题缓存数字的公平性未核实：两侧推理力度/原生协议不同、各一次有效试次、缓存随请求自然累积是 README 自述（`docs/benchmark/README.md:39`），无法复跑（禁止 pip/跑测试）。
- 「若存归档确实保留了被折叠的 tool result 原文」只读到重建逻辑（`src/ruocun/session/archive.py:344-400`）与推导入参（`src/ruocun/agent/context_runtime.py:408-411`），未端到端跑通链路。
- 大罗 `session_search` 是否默认包含当前会话：`excludeFile` 缺省包含（`packages/core/src/session/search.ts:49`、`:166-179`）、工具未传该参数（`packages/core/src/agent/tools/session-search.ts:44-49`），但**装配层是否另有排除**未核实。
- 大罗是否有「按 seq 读会话原文」的其它出口未核实（`session_search` 只回 `file#seq` 文本片段，未找到按 seq 分页读回的工具）。
- `DALUO_INVARIANTS` 请求不变式检查缺省关（`packages/core/src/agent/request-step.ts:491-506`），生产/CI 是否开启未核实。
- 若存缓存审计缺省开启（`src/ruocun/session/cache_audit.py:165-172`，除非 `CACHE_AUDIT=0`/`AUDIT=0`），发布版默认环境是否关未核实。

> 一句话可借鉴项：P0 默认语义摘要；P0 先裁工具结果再摘要；P0 折叠区间可寻址回查；P1 阈值纳入静态开销；P1 保留窗口也裁长结果；P2 对外缓存对标表。
