# Compaction v1（长会话上下文裁剪）

> 状态：**accepted（已实现，typecheck 0 错 + compaction 4 用例全绿）**。chat 多轮后 LLM 上下文随历史增长会超限（foldToLlmMessages 喂全部历史）。compaction 折叠旧消息为摘要 + 保留最近窗口，**裁剪喂给 LLM 的消息**，让长会话可续。
> **核心定位澄清**：compaction 解决「LLM 上下文超限」，**不解决 fold 重放变慢**——事件日志真相完整，fold 仍全量重放（含被 compaction 遮蔽的旧行，见 Further Notes）。

## Problem Statement

chat 100 轮后，foldToLlmMessages 把 100 轮完整历史（含所有 tool result）喂给 LLM → 超 deepseek 上下文窗口。需要压缩：折叠旧轮为摘要、保留最近窗口，让 LLM 只看压缩后的会话（摘要 + 最近 N 轮），继续工作而不丢会话骨架。

## Solution

**compaction 事件入日志**（append-only 不变）：新增事件 `compaction/summary`，内含 `summary`（规则摘要文本）+ `keepMessages`（保留最近 N 条）+ `shadowedToolCallIds`（被摘要覆盖的 tool result）。fold 遇它：messages 替换为 [摘要消息] + 保留最近 N 条，清被遮蔽 toolCalls。foldToLlmMessages 喂压缩后消息 → 上下文裁剪。

### 领域语言

**compaction**：折叠旧会话历史为摘要的动作，产生一个 compaction/summary 事件。
_Avoid_: 物理截断日志文件（违背 append-only 真相不可变）。

**shadowed tool result**：被摘要覆盖的旧轮工具结果（fold 后从 toolCalls 清掉，不再回 LLM）。

## User Stories

1. 作为核心，我想达到阈值时触发 compaction append compaction/summary 事件，以便 LLM 上下文被裁剪。
2. 作为核心，我想 fold 遇 compaction 用摘要替换旧消息、保留最近窗口，以便 fold 态 messages 是压缩后形态。
3. 作为 agent，我想被压缩的旧轮工具结果不再喂 LLM，以便上下文不超限。
4. 作为用户，我想压缩后会话骨架仍在（摘要 + 最近轮），以便长任务能续。

## Implementation Decisions

### 1. compaction/summary 事件（契约加成员）

给 SessionEvent 契约加一个事件类型（遵循「契约只加不改」演进法则）：
```ts
// schema.ts SessionEvent union 加：
const CompactionSummarySchema = BaseEventSchema.extend({
  type: z.literal('compaction/summary'),
  summary: z.string(),           // 规则摘要文本
  keepMessages: z.number().int().nonnegative(),  // 保留最近 N 条原消息
  shadowedToolCallIds: z.array(z.string()),      // 被摘要覆盖的 tool result id
})
```
- **契约变更 → 先改 spec/session-event.md + schema 测试**（CLAUDE.md 红线：契约是石头）。

### 2. fold 处理 compaction/summary

fold.ts foldEvent 加 case：
- messages = [摘要消息] + 原 messages 保留最近 keepMessages 条。
- 摘要消息：`{ role: 'assistant', content: [{ type: 'text', text: '[前文摘要] ' + summary }] }`。
- 删 shadowedToolCallIds 的 toolCalls（旧轮结果不再存在 → foldToLlmMessages 不回 LLM）。
- 摘要消息自身 append 时当作普通 assistant？——不，摘要消息是 fold 投影产物非事件（事件是 compaction/summary）。fold 生成摘要消息入 messages，但**不 append 对应 assistant 事件**（真相是 compaction/summary 事件）。

### 3. 触发——已实现（原语 + AgentRunner 自动接入）

`compactSession(log, { keepMessages, summary? })`（session/compaction.ts）：
- append compaction/summary 事件（含 `ruleSummary` 规则摘要 + keepMessages + `shadowedToolIds` 被遮蔽 toolCallIds）。
- `ruleSummary`：确定性规则摘要（role 前缀 + 文本截断 200 字），不依赖 LLM；`shadowedToolIds` 从将折叠消息的 tool-call 块提取。

**AgentRunner 自动接入（首个调用方）**：`AgentRunner.run` 接受可选 `autoCompact: { maxMessages, keepMessages }`——每轮结束消息数超 `maxMessages` 自动 `compactSession(log, { keepMessages })`。chat 传配置即长会话自愈（低阈值集成测试验证：3 轮后 messages 有界 + 日志含 compaction/summary）。不传则不 compact（不隐式改会话）。**（此「按消息数 run 末兜底」已被演进节「发送前 token 预算驱动」取代并删除——保留为 v1 历史记录。）**

### 4. to-llm 只喂压缩后消息

foldToLlmMessages 已消费 log.state.messages——compaction 后 messages 是摘要+保留窗口，自动裁剪。无需改 to-llm。

## Testing Decisions

- **测什么**：compaction 事件 fold 语义 + 触发。
- **好测试的样子**：①schema 加 compaction/summary 合法 parse；②fold 遇 compaction/summary → messages 变 [摘要]+保留 N、shadowed toolCalls 清空；③完整会话 compaction 后 foldToLlmMessages 只含摘要+保留轮（上下文裁剪）；④契约演进：既有事件 fixture 仍绿（加成员不改旧的）；⑤触发函数 append 正确事件。
- **在哪测**：`packages/core/test/session/event/schema.test.ts`（+compaction 事件）+ `packages/core/test/session/fold.test.ts`（+fold case）+ `packages/core/test/session/compaction.test.ts`（集成）。
- **seam 确认**：契约/fold/触发各测公共接口。

## Out of Scope

- **fold 重放加速**（compaction 不使 fold 跳行——真相完整，fold 全量重放；真加速需快照机制，违背逐行真相，未来另议）。
- LLM 摘要（规则摘要 v1，智能摘要后续——enableLlmSummary 选项已接）。
- 自动 context-overflow 触发 → **已接**（2026-09-09，见 scheduler.md 决策 3 演进：LLM context-length 400 → request-step 置 ctx.overflow 路由 detect-overflow → compact step 跑真 compactSession → 回归 request）。
- 物理日志截断/归档。

## Further Notes

- **compaction 后 fold 仍全量重放**（含被遮蔽旧行）——fold 态 messages 是压缩后形态，但 fold 过程重放了所有事件。这保证真相完整可审计，代价是 fold 不加速（LLM 上下文裁剪才是价值）。
- 摘要消息是 fold 投影产物，非事件——真相是 compaction/summary 事件，重放时 fold 再生成摘要消息。
- compaction 触发点：发送前 token 预算（request step，演进节）为常态自动触发；**context-overflow 400 恢复触发已接**（compact step，2026-09-09——见 scheduler.md 演进）；其他调用方可直接用 `compactSession` 原语。

## 演进（token 预算驱动 + LLM 摘要，commit 见 TODO）

- **触发改 token 估算**：不再按消息条数。`session/context-budget.ts`：4 字符/token 近似（可注入）；阈值 =
  effective − buffer，effective = contextWindow − reserve（对齐上游 autoCompact 语义）。runner `RunInput.compact`
  / StepContext.compactBudget 携带 {contextWindowTokens, reserveOutputTokens, bufferTokens, keepMessages, enableLlmSummary}。
- **发送前检查**：request step 组装消息后估算历史（**排除固定 system 前缀**），超阈值 → compactSession → 重建消息再发；
  breaker 上限 3（防连续压缩死循环）。
- **LLM 摘要选项**：`session/compact-prompt.ts` 9 段模板（任务/概念/文件代码/错误修正/全部用户消息 verbatim/待办/当前工作/下一步）+ analysis 剥除；
  compactSession 加 summarize 回调，失败回落 ruleSummary（摘要不成为故障点）。enableLlmSummary 开启用 llm 生成，缺省规则摘要。
- **保留窗口 tool 配对**：事件序单调下 tool/result 恒晚于其 assistant tool-call，tail-keep 不拆配对；shadowed 清理覆盖被移除 call（机制沿用）。
- 原「按消息数 run 末兜底压缩」已删除（被发送前 token 预算取代）。产品默认见下「活锁改判」节（2026-09-15 起：窗口 1M / 保留 40 条）。

## 演进（token 自校准估算，commit 见 TODO）

- `session/token-estimator.ts`：自适应 tokens/字符 比值——每次真实响应 `usage.promptTokens ÷ 发送字符` 做 EMA(α=0.3) 平滑，
  供下一轮压缩阈值估算，替代固定 4 字符/token 粗估；比值夹 [0.05,1] 防异常。
- request step：阈值估算用 `ctx.tokenEstimator`（有则 estimate，无则固定 /4）；每次 llm.complete 成功后喂 usage。
- runner 缺省每 run 新建估算器（run 内多 request 已校准）；chat 共享单例跨轮累积（TokenEstimator 经 core index 导出）。
- 非词表级精确（provider 不给 BPE），是自校准近似；测试 token-estimator 3 + 集成 1（usage 反馈抬升比值）。

## 演进：产品缺省压缩预算**五入口统一**（2026-09-14 真跑复核后）

**缺口（实读，逐条命令）**：产品有五个入口，压缩预算的装配却是「两处各写一份字面量 + 三处一个都没有」：

| 入口 | 现状（证据） |
|---|---|
| `chat.ts` | ✅ `compact: { contextWindowTokens: 64_000, keepMessages: 8 }`（`chat.ts:242`） |
| `server.ts` | ✅ `opts.compact ?? { contextWindowTokens: 64_000, keepMessages: 8 }`（`server.ts:125`） |
| **`run.ts`** | ❌ `grep compact packages/cli/src/run.ts` **为空** |
| **`tui.ts`** | ❌ `grep compact packages/cli/src/tui/tui.ts` **为空** |
| **`mcp-agent.ts`** | ❌ `grep compact packages/cli/src/mcp-agent.ts` **为空** |

**为什么这次要修**：`daluo run` 是「跑真实大项目」最自然的入口（本仓三次 opencode 真跑都用的它）。
没有主动压缩时，长会话只能靠**溢出恢复**兜（LLM 返 context-length 400 → `detect-overflow` → `compact`），
而那条路的熔断原为 **fail-loud throw**（`steps/overflow.ts`，见下「关联决策」；2026-09-14 已改判优雅停）——
即：本该「每 ~15 轮主动折叠一次」的自愈，变成了「撞墙后才抢救，抢救失败即抛错」。

**决策**：新增**单一常量** `SESSION_COMPACT_BUDGET`（`session/context-budget.ts`），五入口共用；
CLI 三入口经 `setupSession` 一处装配（对齐 `budget` 的既有做法，避免再出现「各写一份 → 漏一处」）。
**库入口不设默认**（`RunInput.compact` 缺省仍为「不压缩」）——嵌入方自决，与 budget 的分层理由一致。

### 活锁改判：窗口 64k → 1M、保留 8 → 40 条，并开 env 旋钮（2026-09-15 真跑事故）

**事故**：daluo 自审跑（读本仓源码 → 写一份长文档，只读快照，同任务书）**200 轮跑满预算、22 分钟、
`write_file/edit/multiedit` 调用 0 次**，交付物一个字节没动。日志实测：
- `compaction/summary` **215 次**（第 8 轮就开始，中位**每轮 1 次**，103/200 轮发生，单轮最多 3 次）；
- `read_file` **158 次 / 仅 15 个不同文件** ⇒ **91% 是重复读**（`check-docs-site.ts` 27×、任务书 25×）；
- **200 轮里 assistant 文本全为空**（纯 tool-call 循环）；
- 它自己的 todo 一直停在「深读源码面」`in_progress`，「重写 style.css / index.html」始终 `pending`
  ⇒ **不是不想写，是永远攒不齐写所需的材料**。

**根因**：触发阈值 = `窗口 − 预留 20k − buffer 13k`。旧默认 64k ⇒ **阈值只有 31k tokens**，
而本任务工作集（任务书 + 标准 + 若干 400–900 行源码 + 大工具输出）一开始就超过它 ⇒
**每轮都压缩**；规则摘要又有损 + `keepMessages: 8` ⇒ 上一轮读进来的东西下一轮就没了（连任务书都被压掉）
⇒ 再读一遍 ⇒ 又超阈值。这是**活锁**，不是停顿。

**取值依据（区分实测与确认）**：
- **实测下界**：向该 hub 发 **480,030 prompt tokens** 的请求被**正常接受**（`usage.prompt_tokens` 如实回报，未报错、未截断）⇒ 旧默认至少小 7.5 倍。
- **窗口 1M**：**用户确认**（模型 `deepseek-v4-flash-ga-260731`）。两条廉价探针都量不出上限：该 hub **不校验 `max_tokens`**（传 `99999999` 照常回答）、`/models/<id>` 不返回 context 字段；要触顶必须真发 ~1M tokens，代价不值。故此项标注为**用户确认**，非实测。
- 自洽性：`1M − 20k − 13k = 967k` 阈值，加 20k 输出仍 < 1M。
- 保留条数 8 → 40：8 条时模型连任务书都保不住（事故里任务书被重读 21–25 次）。

**窗口改由客户声明（2026-09-15 用户裁定，取代「产品定个默认值」）**：
窗口是**模型/提供商属性**，随 provider 而变，故走既有的 `DALUO_LLM_*` 可选旋钮模式
（与 `DALUO_LLM_TIMEOUT_MS` 同款，见 `llm/env.ts`）：

- **`DALUO_LLM_CONTEXT_WINDOW_TOKENS`**（正整数 token）：**在配置 provider 时由客户声明**——
  `daluo config` 会问（第 4 问，可留空），也随三键一起可存**用户级配置**
  （`resolveLlmEnv` 的优先级链 `process.env > 用户配置 > 项目 .env` 对它同样生效）。
  **未声明 ⇒ 按保守兜底压缩**：`SESSION_COMPACT_BUDGET.contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS`
  （128k，仓库既有常量，不是本次新拍的数）。阈值随之 = 128k − 20k − 13k = **95k**（旧默认只有 31k）。
- **`DALUO_SESSION_KEEP_MESSAGES`**（≥3 整数）：保留条数，属**压缩策略**而非模型属性，故留产品缺省（40）+ env。
- **`DALUO_SESSION_KEEP_TOKENS`**（≥1000 整数）：保留窗口的 token 上限（与条数取小，`G1-53`），缺省 20000。
- **`DALUO_SESSION_LLM_SUMMARY`**（只认 `1`/`0`）：**自动**压缩的摘要来源，缺省 **`0` = 规则摘要**
  （`G1-15` 的产品入口，刀28——此前 core 里 `enableLlmSummary` 谁都设不了）。手动 `/compact` **不受它管**：
  用户显式敲的那一下，摘要一律走 LLM（那边理由见 spec/tui.md 刀17e）。
- 以上非法值均 **fail loud**（与 `sessionBudgetFromEnv` 同口径），不静默取默认。
- **所有入口（run/chat/tui/mcp/serve）一律经 `sessionCompactBudget` 接线，不得直用 `SESSION_COMPACT_BUDGET`
  兜底**——兜底只在「客户未声明窗口」时由 `sessionCompactBudget` 内部回落；直用常量会绕过客户声明的值
  （真实漂移：`mcp-agent.ts` 曾直用 `{ ...SESSION_COMPACT_BUDGET }`，声明 1M 窗口仍按 128k 压缩）。

**为什么不给窗口定产品默认值**：猜小就是这次事故；猜大则可能撞窗口 400。
**为什么必须可声明**：事故暴露的不只是「64k 这个数错了」，而是**没有任何手段按模型/任务调整**
（`run.sh` 无从覆盖，只能改代码）。超窗仍由溢出恢复路径兜（400 → compact → 重发，熔断已优雅停）。

**残留（诚实标注）**：未声明时的兜底 128k 仍可能小于某些模型的真实窗口 ⇒ 对「读代码写长文档」这类
大工作集任务仍会压缩（只是不再每轮）。彻底消除要求客户显式声明——这条只能靠**文档与配置流程**推动，
不是闸能兜住的。

**Testing 判据**：`context-budget.test.ts` +4（★回归：45k 历史在旧默认 31k 阈值下必压、新默认下不压 /
★默认值 1M·40 / env 覆盖 / ★env 非法 fail loud）。详见 TODO。

**关联决策（2026-09-14 改判：throw → 优雅停）**：`steps/overflow.ts` 的「经 N 次压缩仍超限」原为
**fail-loud throw**，注释理由是*end 会让 run 无回复静默成功，CLI 拿不到真相*。该理由**已被覆盖**——
本仓后来确立的「业务闸优雅停 + `stopReason` + 说明写进返回文本」（budget/denial/repeat/plan 四闸同款）
让 caller 拿得到真相，故改判为 `{next:'end'}` + `ctx.compactionStop` → runner 置
`stopReason: 'compaction-failed'` + `describeCompactionStop` 写进返回文本。

- **阈值 2 → 3**（对齐三家实读）：claudecode `MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3`
  （`src/services/compact/autoCompact.ts:70`，到顶 `return { wasCompacted: false }` **不再重试但会话继续**）、
  sirius `MAX_COMPACTION_FAILURES = 3`（`packages/sirius/src/session/compaction-breaker.ts:15`）、
  codex 报错后发 turn error 事件再 `return Ok(None)` 优雅结束（`codex-rs/core/src/session/turn.rs:534-544`）。
  顺带兑现了代码里早先记下的边界：`maxCompactions=3` 时 keep 窗口 8 → 4 → 2，`minKeepMessages=2` 才可达。
- **改判的触发不是「撞到现场」**（三次真跑都没撞到）而是**判据失效 + 三家一致**——原注释的反对理由
  正是本仓后来自己补上的那套机制。这条改动**不影响现有行为**（未熔断路径逐字节不变），只是把
  唯一一条「会抛异常让 run 崩」的收尾路径收敛成与其余四闸一致的形态。

**Testing 判据**：`session-setup.test.ts` 断言 `setupSession().compact` = 共享常量（覆盖 CLI 三入口的**行为**）；
结构门断言五入口**都引用了压缩预算**（防「又漏一处」，与 `task-list.test.ts` 的「无残留」同类）；
机制本身由既有 `continue.test.ts`（runner 层：真超阈值 → 真 append `compaction/summary`）覆盖。

**演进：摘要那次调用复用暖前缀（2026-09-21；口径与实测见 `spec/llm-transport.md` 演进3）**。
摘要的输入是**整份历史**——会话里最贵的一段，而压缩恰在最贵时触发。旧写法（另拼一份「你是会话压缩器」
system + 把历史拍平成一段文本塞进新 user）**必然 0 命中**；现在改成**与主请求逐字节相同的消息序列 +
尾部一条指令**（`session/compact-prompt.ts` 的 `SUMMARY_INSTRUCTION`），并在调用前**先注入动态 context 块**
（否则前缀在块的位置就断——实测出来的，不是想出来的）。工具 schema 照传（它在 token 流前部，变了就全失效），
靠指令约束不调用；真调了 ⇒ 拿不到正文 ⇒ 回落 `ruleSummary`（既有兜底，摘要永不成新故障点）。
判据：`agent/prefix-cache.test.ts` 的 ③ 两条 + 活体冒烟 `prefix-cache.smoke.test.ts`。

## 演进：压缩后重注的**显式清单**（P0-2，2026-09-21）

**为什么单独立一节**：压缩会 `toolCalls.delete(shadowedToolCallIds)` + `messages` 替换 ⇒ 模型**丢掉它刚
读过的文件正文**。上游 claudecode `compact.ts` 的对策是**重建附件**（最近读文件 ≤5 个 / 总 50k token /
每文件 5k token）；本仓此前**没有任何重注动作**——用户最容易感知为「上下文莫名其妙丢了」。
本节把「谁重新注入 / 谁不重新注入」写成一张**可核对的清单**，并给出每项的预算与理由。

### 清单（逐项 + 依据）

| 项 | 压缩后 | 依据 |
|---|---|---|
| 静态 system（环境信息 + `AGENTS.md`/`CLAUDE.md` 项目规范） | **自动在**（不需重注） | 每请求从磁盘重算，不进 `messages`（`spec/system-prompt.md`） |
| `goal` / `planMode` / `todos` / `profile` / `inbox` | **自动在**（不需重注） | fold 自有字段，**不被 compaction 触碰**（`fold.ts` 各分支注释逐条写明） |
| 动态 context 块（日期 / 技能目录 / 工作区 / 自动召回 / 计划-目标-待办提醒） | **自愈**（不需专门重注） | 逐字去重只认「**最后一条** `source='context'`」⇒ 块被压掉就会重新 append。**已有变异验证过的判据**（`spec/llm-transport.md`：「①把摘要恢复成另拼一份 prompt ⇒ ③ 两条红；②不补回 context 块 ⇒ ③ 红」，并记着「这条一开始**没红**——暴露出『丢块』没人管，补了判据才算覆盖」） |
| **最近读过/改过的文件正文** | **重注**（新，本节） | 唯一「丢了就得重新花 token 读回来」的东西；上游同款 |
| 已激活 skill 正文 | **不重注** | 上游亦**故意不重注** `skill_listing`（`postCompactCleanup.ts:70-74` 原话：重注整份列表 ~4K token **纯属 cache_creation**，且模型手里仍有 `SkillTool` schema）；本仓技能目录在动态块里，本就有自愈路径 |
| 后台任务 / 子代理 / 询问通道 | **不重注** | 它们是 fold 自有字段或进程内运行态，按需经工具查询（本仓的 `task_list` 等），塞进上下文等于造第二份真相 |

### 实现

- **契约**：`compaction/summary` 增两个**可选**字段（零迁移）——
  `attachments: {path, content, truncated}[]` + `attachmentsSkipped: {path, reason}[]`。
  **为什么放进压缩事件而不是另发 `context/injected`**：重注的内容必须在日志里（原则①「模型可见 ⟺ 已记录」）；
  挂在压缩事件上，**压缩与它带来的重注是同一条事实**，重放时一起重建、不可能对不上。
- **来源**：`recentTouchedPaths(log)` —— 扫**日志里的 assistant tool-call**（`read_file`/`write_file`/`edit`/
  `multiedit` 的 `path` / `paths`），新→旧去重。**不读进程内 readSet**：那是运行态，而「模型当时碰过哪些文件」
  是日志事实，重放可复算。
- **预算**（本仓字符口径，数值**不照抄上游**）：≤5 个文件（同上游）/ 每文件 ≤8k 字符（≈2k token）/
  总额 ≤40k 字符（≈10k token）。理由：上游是 token 口径且面向「把正文基本塞回去」；本仓无 tokenizer，
  且重注的目的是**让模型认出这些文件、不必立刻重读**（要看全文它自己有 `read_file`）——故按本仓既有
  `chars ≈ 4 × tokens` 口径收紧，并压在本仓单条工具结果预算（50k 字符）之下，不喧宾夺主。
- **投影**：渲染进**摘要消息的追加段**（`renderCompactionAttachments`，单一来源，fold 与测试共用）。
  **有意不新增 `source`、不改 `messages` 形态**（仍是 `[摘要]+保留窗口`）——那样就不与动态 context 块的
  「最后一条逐字去重」耦合。
- **失败与截断一律如实记账**：读失败（`ENOENT` 等）/ 空文件 / 超总额度 → 进 `attachmentsSkipped` 并在渲染里
  列出「未重注：<路径>（<原因>）」；单文件超限 → 截断并在渲染里**明说「只重注前 N 字符」**（不假装是全文）。
  **压缩本身绝不因为重注失败而失败**（摘要/压缩不能成为新故障点）。
- **提示语**：重注段自带「**要看全文自己读**，别凭这段推断」——与工具结果截断那条同源（部分输出最危险的
  用法就是被当成全局事实）。

### 判据与变异

- 判据 +7（`core/test/session/compaction.test.ts`）：★压缩后正文与路径都回来 / 单文件超限截断且明说 /
  最多 N 个且同文件去重（新→旧）/ 读失败进 skipped 且压缩仍成功 / 总量超限后续进 skipped /
  只认文件类工具（`bash` 不算）/ **零迁移**（无 `attachments` 的旧事件 fold 逐字一致）。
- 变异（「规则必红过」）：**M-A** 去掉重注（等于改前行为）⇒ **3 红**；**M-B** 去掉单文件与总量预算 ⇒ **2 红**；
  **M-C** 投影侧不渲染附件（只有事件里有）⇒ **3 红**。三者 vitest 退出码均 **1**，还原后逐字节一致、11 全绿。

## 演进：token 预算的**来源分级**（2026-09-21，G1-26）

**缺口**：判据只看字符估算（`chars/4` 或 `tokenEstimator` 的全局比值），**已经拿到的 provider 实测值不再被使用**——
长会话里上半截早就是实测的，却每轮按估算重算一遍；而中文按 4 字符/token 是**低估**（本文件头部自认），
于是压缩触发偏晚、撞窗口 400 靠恢复兜底。参考：opencode `session/overflow.ts:9-33`
（只信 provider 回的 `tokens.{input,output,cache.read,cache.write}`）。

**修法**：`measureContextTokens()`（`session/context-budget.ts`，纯函数）——

| 来源 | 何时 | 怎么算 |
|---|---|---|
| `provider-anchored` | 日志里**最后一条带 usage 的 assistant** 且它在**最后一次 `compaction/summary` 之后** | `promptTokens − overheadTokens + 锚点之后的增量（估算）` |
| `estimate` | 没锚点 / 锚点找不到归属 / 压缩后 / 算出来是负数 | `chars(历史)/4`（或 tokenEstimator 比值）——**与改前逐字同口径** |

- **锚点为什么成立**：提示是**只追加**构造的（`request-invariant.ts` 逐条比对重建结果）⇒
  「上一请求的 `promptTokens`」精确量的是当前投影的一个**前缀**。
- **为什么扣 `overheadChars`**：`promptTokens` 含**静态 system + 工具定义**，而阈值只判历史（既有口径
  `slice(1)`）——扣减量用同一套字符估算；这两个都是会话内基本不动的常数，扣得准。
- **为什么以「最后一次压缩」为界**：压缩会改写历史头（摘要替掉旧消息），压缩前的锚点不再对应当前投影。
  压缩发生后**本轮后续判定回落估算**（同一轮里只压一次，不会拿老锚点压到 breaker 上限）。
- **坏锚点宁可不用**：负数/找不到归属 → 回落估算。**宁可晚压一次，也不能因为一个坏账永不压**（那直接撞 400）。
- **`source` 是出口不是装饰**：判据直接断言它，且「为什么这轮压了/没压」由此可答。

**顺带（同一缺口的因）**：流式请求此前不要 usage（`spec/streaming.md` 演进节）——没有实测源，
分级就无从谈起。

### 判据与变异

- 判据 +14：`measureContextTokens` 5 条（无锚点=纯估算且只判历史 / ★有锚点=实测+只估增量（锚点那条 assistant
  自己也算增量）/ 锚点比开销还小 → 回落估算 / 无 assistant 归属 → 回落估算 / 锚点即末条）；
  `continue.test.ts` 3 条（★实测超阈值 ⇒ 压缩——估算远够不着，证明**接线过**，且同一轮**只压一次**（锚点作废）/
  不回 usage ⇒ 不压缩（对照）/ ★老锚点（压缩之前）不许再用）；`streaming.test.ts` 3 条
  （★请求体带 `stream_options.include_usage` / 可关 / 末块 usage 被解析）；`env.test.ts` 3 条（缺省无键 / 显式关 / 乱值 fail loud）。
- 变异（「规则必红过」）：**M-I** 永远不用锚点 ⇒ **3 红**；**M-J** 不写 `stream_options` ⇒ **1 红**；
  **M-K** 压缩后不作废锚点 ⇒ **1 红**；**M-L** 不校验「锚点在最后一次压缩之后」 ⇒ **1 红**。四者 vitest 退出码均 **1**，
  还原后逐字节一致。

## 演进：reclaim 闸——回收必须大于重建热前缀的成本（2026-09-21，G1-32）

> **补一维：缓存冷热（2026-10-14，`G1-57`）。** 原来两个地板只回答「**回收量够不够大**」，从不问
> 「**现在的前缀缓存还是热的吗**」——而这道闸的全部理由就是「别炸暖前缀」。冷的时候前缀**反正要重建**
> （空闲超窗、服务端 TTL 过期），那次重建不是我们这次清理造成的 ⇒ 相对地板失去意义，**只守绝对地板**
> （回收不到 2k token 连摘要调用的钱都不值，与冷热无关）。落法：`shouldCommitReclaim` 收一个 `cacheCold`；
> 冷热由 `prefixCacheCold(sinceLastAssistantMs, SERVER_CACHE_WINDOW_MS=5min)` 判 —— 间隔从**日志末条
> assistant 的 `ts`** 推（不加新状态），**无从得知一律按「热」**（保守方向永远是不动地板）。
> 判决里带 `reclaim-cache-cold`：**说清楚「这次是靠缓存已冷过的」，不是回收量够大**（否则读者会以为
> 相对地板被悄悄废了）。上游对应物：claudecode `services/compact/timeBasedMCConfig.ts:1-21`（gap 超 60min
> ⇒ 服务端缓存必然过期）+ `microCompact.ts:245-262`（时间触发短路优先，且显式跳过「编辑式微压缩」——
> 编辑的前提正是缓存还热）。判据 +3（冷热判定三档 / 热⇒拒·冷⇒放行且标明 / 绝对地板与冷热无关）。
> **残余更新（2026-10-14 晚，`G1-03` 落地后）**：显式缓存断点已经做出来了（`DALUO_LLM_CACHE_BREAKPOINTS=1`，
> 缺省关），而它用的断点类型**只有一个** —— `ephemeral`（5min）。所以本条的常量与之**同口径**，
> 不再是一处「等别人来接」的悬空常量。**剩下的**：真要接 1h TTL 的 provider，得先有**第二种断点类型**
>（`cache_control` 的 ttl 档）—— 那要等真实消费方，触发条件是「实测某家 1h TTL 窗口下清早了/清晚了」。

**缺口**：`compactSession` **无条件提交**候选。可压缩的收益是「少带点历史」，成本是「历史头一改、
热前缀缓存全失效」（`spec/llm-transport.md` 缓存节实测：前缀中间改一个词 ⇒ 命中 0）。收益小于成本时提交
＝花钱买负收益。参考实现 Tianshu `compact/reclaim-estimate.ts:1-16` 记的正是这类事故：session `2c1186f5`
里若干次重写只回收 617–1,701 token，却每次炸掉 20 万 token 的暖前缀。

**闸的位置**：**候选产出之后、历史替换之前**（摘要那次 LLM 调用已经付过钱了——但不能因为付过钱就再赔一次
缓存重建：付掉的是小钱，负收益是持续的大钱）。

**判定**（`session/reclaim-gate.ts`，纯函数 + 纯常量）：

| 情形 | 结论 |
|---|---|
| 候选与原文**没变** | 永不提交（连 `force` 也不行：提交只会抬基线、动标记，收益零） |
| 回收 **≤ 0**（候选比原文还长） | 不提交（`no-reclaim`） |
| 回收 < `MIN_RECLAIM_TOKENS`（2k）**或** 回收占比 < `MIN_RECLAIM_RATIO`（5%） | 不提交（`below-reclaim-floor`） |
| 两个地板都过 | 提交（`reclaim-above-floor`） |
| `force` 且回收 > 0 | 提交（`forced`）——越过地板 |

- **口径**：token 走 `context-budget` 的 `estimateMessagesTokens`（`ceil(字符/4)`）——**与压缩阈值的口径不同源**：
  阈值/上下文账用 `measureContextTokens`，它带一截 provider 实测锚点、且 `TokenEstimator` 的自校准比值可低到 0.05
  （`token-estimator.ts:10-14`）。所以 `CompactVerdict.estimate` 的数字**不能**与调用方手里的 `账().tokens` 直接比
  （2026-09-21 自审点名：绝对地板 2000 在中文/宽字符会话里等效门槛可达 ~4×）。本版**有意保守**（不引第二套状态），
  但这是已知的口径差，不是"同一个估算器"（此前 spec 那句写错了，已改）。
- **候选怎么算**：**复用真 fold**（`foldEvent` 干跑在浅拷贝上）再走 `foldToLlmMessages` 投影，
  与现状投影逐条比 —— 不另写一份「压缩后会变成什么样」的推演（那种推演必然与 fold 漂移，而 fold 才是真相）。
  「变了」按**逐条字节**判（只比引用会把「重建出相同内容」的候选误判成变了）。
- **`force` 的口径**（自审 M5 修正）：①**溢出/撞窗口 400 的紧急恢复**（`steps/overflow.ts`）——替代方案是这一轮
  直接失败，地板在此放行；②`CompactOptions.force` 给库层调用方（本仓今天仍只有溢出这一处真调用方）。
  **用户可触发的压缩入口在 2026-10-16 有了**（TUI 的 `/compact`，`packages/cli/src/tui/compact.ts`，spec/tui.md 刀17e）——
  它**故意不 force**：force 的正当理由只有「替代方案是 API 直接失败」，而手动压缩的替代方案只是「先别压」，
  闸判「省不了多少」时正确行为就是不压 + 把原因说出来。所以此前写在 `council/tools.ts` 的
  「用户显式请求 ⇒ force」仍然是**错的**；而席位会话是**项目级持久、跨场复用**的（`runner.ts`）——场末用 force 把它的
  历史头重写一遍，恰是在炸**下一场**要用的暖前缀（正是这道闸要防的形状）⇒ **已改成不 force，交给闸判**
  （判据：席位会话小到回收不够时场末**不压**、历史逐条不变）。
  **紧急路径也拦「没变小」**——那种提交不解决问题，且要把「压不动」如实报给上层。
- **紧急路径的裁决必须被消费**（自审 S1 修正）：`steps/overflow.ts` 现在读返回值——没提交 ⇒ **不计入**
  「已压缩 N 次」、**不再回 request 原样重发**，直接优雅停 + 文案说「回收不足」（此前它丢弃裁决，
  报「已连续压缩 3 次」而日志里 0 条压缩事件，还把同一份超长 prompt 重发了 3 次：文案与事实相反）。
- **`unchanged` 的口径**（自审 M8）：比的是**投影级**（`foldToLlmMessages` 的逐条字节），不是日志级；
  集成层近乎不可达（候选总会 prepend 一条摘要消息 ⇒ 长度必不同），它主要是纯函数层的不变量。
- **图片未计入**（自审 M9）：`foldToLlmMessages(log.state)` 不含工具结果图（那要 `planToolImages`，异步且依赖视觉声明）
  ⇒ 图像为主的会话**低估回收**、可能误拒。本版如实记，不假装算了。
- **拒绝 ⇒ 不重试**：`request-step` 的压缩循环在 `committed === false` 时**直接退出**——同一份历史再压一次
  只会得到同一结论，而每轮重试还要白烧一次摘要 LLM 调用（有判据数摘要调用次数：拒绝时恰好 1 次）。
  **已知未治**（2026-09-21 自审 M2）：这只在**同一轮**内成立——历史每轮都在长，账目仍超阈 ⇒ **下一轮会再走一遍**
  （实测 4 轮会话打了 3 次摘要 LLM 调用，0 次落盘）。治法是「历史头未变前记住已判拒」或「先用规则摘要做零成本预判」，
  尚未落笔（见 `TODO.md` 的追加差距节）。
- **两个地板是工程阈值，不是成本模型**（自审 M4）：真成本 ≈ 被作废的**整段前缀**（≈ `beforeTokens`），
  而规则只要求 `回收 ≥ max(2000, 5%)`。阈值 95k 处实际门槛 4.75k ⇒ 对**紧随其后的那一轮**是约 20:1 的负收益，
  要后续 ≥20 轮才回本；本模块对「还剩几轮」「缓存读/写价差」无概念。**没有 MAX 上限、没有剩余轮数项**——
  如实记在这里（补成本模型是另一笔的事）。
- **返回值**：`compactSession` 从 `void` 改成 `CompactVerdict`（`{committed, reason, estimate}`）——
  调用方要据此决定「重建还是别动」。

### 判据与变异

- 判据 +11：纯函数 7（回收为正过闸 / ★没变永不提交（含 force）/ ★回收 ≤ 0 / ★绝对地板（617 token 事故量级）/
  ★相对地板 / ★force 越地板 / 常量自洽）+ E2E 4（★回收不够 ⇒ **不落盘**且报原因、折叠态未被动过 /
  ★真回收 ⇒ 提交并报回收量 / ★force ⇒ 提交 / ★空历史 + force ⇒ 仍拒绝）。
  另 `continue.test.ts` +1（★拒绝后摘要调用只打一次）与 13 条**既有夹具**改成"真够长的历史"
  （旧夹具一条 prompt 起会话，折叠了只会更长 ⇒ 被闸拦下——它们原本测的是「压缩无条件发生」）。
- 变异（「规则必红过」）：**M-Q** 不看地板 ⇒ **3 红**；**M-S** force 不越地板 ⇒ **2 红**；
  **M-T** 不拦「没变小」 ⇒ **2 红**；**M-R** `compactSession` 不过闸 ⇒ **3 红**。四者 vitest 退出码均 **1**，
  还原后逐字节一致。
- **变异记录更正（2026-09-21 自审复查）**：G1-26 那笔记的「**M-K** 压缩后不作废锚点 ⇒ 1 红」**已失效**——
  锚点作废原先靠 `request-step` 里一句 `锚点 = undefined` 手工做，而「压缩后只压一次」这个现象也能由
  **reclaim 闸的 break** 产生（复核实测：删掉那行，E2E 判据照样绿）。修法是把规则**下沉成纯函数**
  `contextAnchorTokens`（`session/context-budget.ts`）：压缩一发生即作废此前的锚点，只认它之后的 usage——
  删掉边界检查，它的**单测**直接红（复核 **M-L′ ⇒ 2 红**，退出码 1），与闸无关。
- 本笔新增的变异：**M-Y** 紧急路径丢弃裁决 ⇒ **2 红**；**M-Z** 场末压缩又 force ⇒ **1 红**；
  **M-AA** 压不动也报「已连续压缩 3 次」 ⇒ **1 红**。三者退出码均 1。

## 演进：reclaim 闸的**裁决留痕**（2026-09-22，工作流② 自审后续 M6，`b502511`）

> 来源：G1-32（reclaim 闸）自审 M6「闸拒绝不可见」——`committed/reason/estimate` 在生产代码里
> **只有 `request-step` 读一眼 `committed`**（`if (!verdict.committed) break`），没有事件、没有 hint。

**缺陷对象**：闸的主张是「回收不够就不值得炸热前缀」——可**拒绝这件事本身在产物里一点痕迹都没有**。
用户看得出「压了」，看不出「被拦下了、历史是原样的」，而这两种状态对下一轮失败原因的判断完全不同
（S1 那类「报了 3 次其实 0 次」正是由此而来）。拒的那一支尤其要紧：**它什么都没发生，但摘要那次
LLM 调用已经付过钱了**——跨轮反复被拒的代价也吃这个数据（后面那条「拒绝的跨轮冷却」正好要接它）。

**做法**：裁决点落一条 **`compaction/reclaim`** 事件（`ignorable: true`）：
`committed` / `reason`（与 `reclaim-gate.ts` 的**词表同源**：3 个 skip + 2 个 commit）/
`beforeTokens` / `afterTokens` / `reclaimedTokens` / `reclaimRatio` / `changed`。**提交与拒绝都记**
（同一个事件类型，`committed` 区分）——提交那支也一样有 `estimate`，是压缩经济学审计的原料。

**两个必须写下来的细节**：
- **落点次序**：`compaction/summary` 事件的 seq 在闸之前就分配好了 ⇒ **提交那一支必须先落摘要、再落诊断**，
  否则诊断先抢走 seq、摘要事件撞号（本笔实测踩到，见变异 M4）。
- **口径更新（有意改掉两条既有判据）**：`reclaim-gate.test.ts` 原先钉的是「拒绝**不落盘**」与
  「拒绝**不消耗 seq**」——现在拒绝**会**落一条诊断、**会**推进一个 seq。判据改成钉**真正要保的性质**：
  「拒绝**不落 `compaction/summary`**、历史逐条不变、投影不变」+「只推进那一条诊断的 seq，下一条事件照样接得上」。

**判据（+5）**（`core/test/session/compaction-reclaim-visibility.test.ts`）：
★ 拒绝留痕（reason + estimate 四个数字与裁决一致 + **`ignorable` 信封**）/ ★ 提交也留痕 /
★ `force` 通道如实记原因 / ★ 纯诊断（不进 fold 投影、不改会话消息）/ ★ 记事件不改行为
（`compaction/summary` 仍是唯一动历史的那个，各恰好一条）。

**变异 4 条**（退出码均 1；还原后 `shasum -a 256` 与原始一致）：
**M1** 只在提交时记（拒绝不记）⇒ **3 红**；**M2** 事件不带 estimate 数字 ⇒ **5 红**（schema 拒）；
**M3** 去掉 `ignorable` 信封 ⇒ 1 红（信封是跨版本读的契约，fold 判据抓不到它）；
**M4** 提交那一支的落点次序反了 ⇒ **2 红**（摘要事件 seq 撞号）。

## 演进：拒绝后的**跨轮冷却**（2026-09-22，工作流② 自审后续「拒绝无跨轮冷却」，`8e83be9`）

> 数据来源：上一条演进落的 `compaction/reclaim` 裁决留痕——**那笔的四个数字在这里正好兑现**
> （不需要新状态：能从日志推出的就别另存）。

**缺陷对象**：闸拒了之后**下一轮还会再试**，而摘要那次 LLM 调用是**在闸之前**付的
（候选必须先产出才能估回收量）⇒ **每轮白烧一次**。实测：4 轮里 3 次。

**做法**（`reclaimCooldown`，纯函数 + `compactSession` 里的前置检查）：
- **门槛 = 上次拒绝时的 `beforeTokens` + 一层绝对地板**（`RECLAIM_COOLDOWN_GROWTH_TOKENS = MIN_RECLAIM_TOKENS`）：
  只有历史又长了**相当于一层地板的量**，「再回收一次就能过地板」才成为可能；在那之前再试只会得到同一个判决。
  **为什么不用「冷却 N 轮」**：轮数是拍出来的数，而「长了一层地板」是**可解释、可核算**的判据。
- **检查必须在调 `summarize` 之前**——这条功能的意义就是**省钱**，判据就钉这一点
  （冷却期间摘要函数**零调用**；变异 M4 把检查挪到摘要之后 ⇒ 当场红）。
- **`commit` 不冷却**；**`force`（紧急恢复）绕过冷却**——那时替代方案是 API 直接失败。
- **冷却本身也留痕**：`compaction/reclaim` 增 `reason: 'cooling-down'` + `coolingUntilTokens`
  （「还要长到多少才值得再试」）。**口径**：这一档**没有候选**，故数字字段记的是**当时的历史规模**
  （`beforeTokens === afterTokens`、`reclaimedTokens: 0`、`changed: false`）——不是候选估算。

**判据（+7）**（`core/test/session/reclaim-cooldown.test.ts`）：
★ 拒绝 ⇒ 冷却到门槛；越过（含**正好等于**）即放行 / ★ 上次提交或没有上次 ⇒ 不冷却 /
★ `force` 绕过冷却 / 门槛可注入且缺省 = 绝对地板 /
★ **端到端**：第一次拒绝后第二次**连摘要函数都不调**（`summarize` 仍只被调 1 次），且冷却也留痕 /
★ 历史真的长过门槛 ⇒ 放行再试 / ★ `force` 在冷却期间照样试。

**变异 4 条**（退出码均 1；还原后两个源文件 `shasum -a 256` 与原始一致）：
**M1** 冷却恒不生效 ⇒ **3 红**；**M2** 边界用 `>` 而不是 `>=` ⇒ **2 红**；
**M3** `force` 不绕过 ⇒ **2 红**；**M4** 检查挪到 `summarize` **之后** ⇒ 1 红
（**这是最要紧的一条**：钱已经付了——`summarize` 被调 2 次）。

## 演进：降级路径**主动披露**（2026-10-14，`TODO.md` 的 `G1-43`）

**缺陷对象**：LLM 摘要**不可用**（回调抛错 / 返回空）时，`compactSession` **静默**回落规则摘要
—— 用户与日志都看不出「这次的摘要其实是首尾截断，不是语义摘要」。兜底本身是对的
（摘要绝不能成为会话新故障点），但**兜底必须留痕**。

**落法（两处，同一条纪律「降级 + 出声」）**：

1. **事件记来源**：`compaction/summary` 新增可选 `summarySource`，**四态闭集**：
   `explicit`（调用方给的）· `llm`（LLM 产出的）· `rule`（**没给** LLM 摘要，规则兜底——**常规路径**）
   · `rule-degraded`（**给了** LLM 摘要但它不可用，回落规则兜底——**降级**）。
   **为什么把后两者分成两个值**：合成一个 `rule` 的话，读侧（`--debug`、复盘、将来任何消费方）
   就分不出「这次坏掉了」还是「这次本来就没用 LLM」——那正是 `G10-25` 的纪律
   （**边界要用可表达的类型写出来**，别靠旁路信号猜）。可选 ⇒ 既有日志零迁移。
2. **出声**：真降级时经 `warnSummaryDegraded`（`[压缩] 摘要降级：<原因>`，缺省 `console.warn`、
   `warn` 可注入）——**常规规则兜底不出声**（否则噪音淹没真信号）。

**消费方**：① 事件本身（`daluo log` 可见、可审计）；② `daluo run/chat --debug` 多一类
「压缩降级 · 规则摘要（LLM 摘要不可用）」（`spec/b1-cli.md` 演进节那一条同步改成**四类**）。

**判据（6 条）**（`core/test/session/compaction-summary-source.test.ts`）：显式 ⇒ `explicit` 且不出声 /
LLM 成功 ⇒ `llm` 且不出声 / **抛错** ⇒ `rule-degraded` + 出声一条（含原因）/ **返回空** ⇒ 同样降级 + 出声 /
**没给** LLM 摘要 ⇒ `rule` 且**不出声** / 旧事件无该字段照读（零迁移）。
另 `cli/test/debug-channel.test.ts` +1 条：只报降级那档，`rule`/`llm`/`explicit`/缺字段一律**不报**。

**变异（真跑）**：**M1** 抛错分支不记 `rule-degraded` ⇒ **1 红**；**M2** 抛错分支不调
`warnSummaryDegraded` ⇒ **1 红**；**M3** 把降级也算成 `rule`（两值合一）⇒ **2 红**；
**M4** 让「没给 summarize」也出声 ⇒ **1 红**（正常路径的噪音正是本条要避免的）。

## 演进：保留窗口的 **token 预算**（2026-10-14，`G1-53`）

**缺陷**：保留窗口一直是**条数**口径（`DALUO_SESSION_KEEP_MESSAGES` 缺省 40）。而 40 条里可能塞着
**一条巨大的 tool result**（`read_file` 全文 / 一次 build 日志）⇒ **压完仍在阈值之上**：摘要那次调用
付了钱、历史头被重写（暖前缀炸了），问题却没解决。上游 codex 的做法是「按 token 预算重放，
单条超限即收手」——本片把这把尺子补上。

**落法**：`compactSession` 多收一个 `keepTokens`（`DALUO_SESSION_KEEP_TOKENS`，缺省 **20000** ——
与本文档那笔「预留 20k」同量级，也是上游用的数）；保留窗口长度 = **条数上限与 token 预算取小**，
结果**写进 `compaction/summary` 事件的 `keepMessages`**（于是「压缩后投影长什么样」仍是**事件的纯函数**
——fold 不自己重算预算，重放确定性不受估计器版本变更影响）。

**三条边界（都有判据）**：

1. **逐条代价必须含 tool result 正文**：工具结果在 fold 态里挂在 `toolCalls` 上、**不是独立消息**，
   只量 `messages` 会完全漏掉本条要修的那个情形（实测：同一份 fixture 里，只量 messages ⇒ 回收
   **−37 token**（还变大了）⇒ 被 reclaim 闸正确地拒掉；含 tool result ⇒ 回收 **9969 token**）。
2. **至少保留最新一条**（除非显式 `keepMessages: 0`）：投影里不能没有「当前这一步」。
3. **单条自己就超预算 ⇒ 保留它**（宁可超，也不让当前步消失）；被推出的那些仍在**摘要**里，不是无声丢失。

**消费方**：主循环（`request-step`）与**紧急恢复通道**（`overflow` 的撞窗口 400 / 溢出重试——那里
正是「压完仍撞窗口」的现场）。

**判据**：`core/test/session/compaction.test.ts` 3 条（取小 / 至少一条 + 显式全折叠 / **E2E 巨 tool result
被推出窗口**）+ `context-budget.test.ts` 1 条（缺省 20000、可覆盖、非法 fail loud）。**变异**见
`TODO-archive/2026-10.md` 的对应批。

---

# 演进（2026-10-14 第 105 批）：压缩族 11 条的逐条核对（只读收口）

一次把 `G1` 里压缩相关的 11 条摆到台面上（每条都给了**今天的证据**；真缺口的给触发条件）。

| 条目 | 今天的证据 / 裁定 |
|---|---|
| `G1-13` 阈值是**比例**（缺省 50%）而非绝对 token | **形态不同且更贴风险**：本仓 `threshold = effective − buffer(13k 绝对)`（`context-budget.ts`），与上游 claude-code 的 `AUTOCOMPACT_BUFFER_TOKENS` **同一个口径**。比例口径在**大窗口上白扔上下文**（200k 窗口按 50% 只用 100k）；而真正的风险是「下一轮会长出多少」——那是**绝对余量**能答的问题。**触发条件**：真出现「某 provider 的窗口语义与我们假定不同（例如 input+output 共享）⇒ 比例式更稳」的实测证据 |
| `G1-14` 阈值作用域可切 total / body_after_prefix | **固定的**：阈值只判**会话历史**（`chatMessages.slice(1)` 口径），并把静态 system + 工具定义作为 `overheadChars` **扣掉**（`request-step.ts` 的注释与实现）—— 因为静态那两块**压不动**，把它们算进阈值只会让触发点提前而**无助于**解决问题。**触发条件**：真出现「静态部分巨大到单独就顶窗口」的现场 |
| `G1-15` 压缩提示词可换（内联或文件加载） | **可换，走注入**：`compactSession({ summary?, summarize? })`（显式摘要优先，其次注入的 LLM 摘要回调，再次规则兜底）；提示词本体在 `session/compact-prompt.ts`（`SUMMARY_INSTRUCTION`），并且**能用 `budget.enableLlmSummary` 整条关掉**（关了就全走规则摘要）。**没有**「放个文件就换」那条路 —— **触发条件**：真出现「不同产品/租户要各自的压缩提示词」的现场（那时先定「谁读那个文件、怎么定位」）。**已知缺口已落地（2026-10-16 记，spec/tui.md 刀17e；同日晚**刀28**补上入口）**：`enableLlmSummary` 此前**没有任何产品入口设置它**（`setupSession` 的 compact 预算里就没这一项）⇒ 五个入口的**自动**压缩全走规则摘要；手动 `/compact` 从不走它（用户显式敲的那一下，摘要一律走 LLM）。**刀28 的落法**：`sessionCompactBudget` 多读一个 env 旋钮 **`DALUO_SESSION_LLM_SUMMARY`**（只认 `'1'`/`'0'`，非法 fail loud，同 `KEEP_*` 口径）并把它随那个四字段预算一起返回，五个入口照旧各自传递（类型面同步到 `cli-shared` / `tui` / `serve`）。**缺省仍是规则摘要**（不是把默认打开）：自动压缩可能**每轮**都触发——缺省不该悄悄多打一次用户看不见的调用（**2026-10-31 更新**：那次调用的 **usage 现在已经记账**——`compaction/summary` 带可选 `usage`/`model`，读侧经 `sumSideCalls` 进 `daluo usage` 的旁路口径；缺省仍关的**理由不变**，因为缺省的价值不只是钱，还有「用户看不见的调用」与延迟。见 `spec/session-event.md` 2026-10-31 演进节）想要「压过之后模型仍读得懂」的部署显式 `=1`。另修一处同族缺陷：`compactBudgetForModel` 原先在「客户声明了窗口」这条**正常路径**上新造一个两字段对象，把装配时那份里的 `keepTokens` / `enableLlmSummary` 一并洗掉（`serve` 入口的旋钮等于没接）——改成只覆盖窗口与条数、其余随 fallback 带过去（与本文件的 `childCompactBudget` 同一条「只做合并」语义）。**判据**：`core/test/session/context-budget.test.ts`（缺省 false / `1` 开 / `0` 关 / 四个非法值 fail loud）+ `cli/test/session-setup.test.ts`（真装配：缺省关、`=1` 开、非法值 reject）+ `cli/test/serve.test.ts` + `cli/test/mcp-agent.test.ts`（各入口的预算对象逐字钉住含新字段）+ `server/test/provider-models.test.ts`（按模型重算不洗掉旋钮）。**变异验证 2/2**：① 让 `llmSummaryFromEnv` 恒返回 `false`（旋钮读了但没用）⇒ 单测「`=1` 开」与 `setupSession` 那条红；② 把 `compactBudgetForModel` 改回新造两字段对象 ⇒ `provider-models` 那条红。都已还原。 |
| `G1-16` 压缩前后 hook 可观测（含 manual/auto 区分） | **前后都留痕**：前 = `compaction/reclaim`（`committed` + **7 值 reason 闭集** + estimate 四数）；后 = `compaction/summary`（`summarySource` 四态 + `keepMessages` + **重注清单** + `attachmentsSkipped`）。**auto 侧已分因**（阈值驱动 vs 溢出强压 `force: true` ⇒ `reason: 'forced'`）；**manual 侧的生产者 2026-10-16 落地**（TUI `/compact`）——它写的是**同一对事件**、走**同一个引擎入口**（`compactSession` 的调用面仍然只有一处，R2 闸钉着），差别只有「谁触发」与「不 force」；因此**仍然不加 `trigger` 字段**：加了也只有一处消费者（TUI 回执自己知道是谁按的），而 auto 侧那两种原因已由 `reason` 分开了。**触发条件**：真出现「同一事件流的读者需要区分手动与自动」的现场。**插件钩子**（上游 Pre/PostCompact）今天也不做：观测面是**事件**（append-only、可回放、`daluo log`/UI 都看得到）—— 先有观测再谈钩子 |
| `G1-17` 压缩执行者被建模成**具名 agent** | **不做**：我们的压缩是一次**纯补全**（不是子代理/会话），它的账记在事件里（`summarySource` + reclaim 裁决）。「具名 agent」的价值是「谁干的、可寻址、可单独设权限/预算」—— 单调用形态下没有这个对象。**触发条件**：真需要「压缩由某个具体 agent 干并对它单独设权限/预算」时 |
| `G1-18` 压缩模型可指定（same 或具体 ID） | **今天的形态 = 同一条 `llm`**（同 provider/model），且**这是有理由的**：①那次调用与主请求**逐字节同提示**（`spec/llm-transport.md` 决策 7 换来的性质）⇒ 它**命中暖前缀缓存**，换个模型会让这次调用不再命中任何缓存；②换模型=另一份定价与另一套提示适配。**触发条件**：真出现「摘要贵得心疼或质量明显不够」的现场（先看成本占比与质量证据） |
| `G1-25` 压缩后摘要**保真核验**（源-摘要一致性） | **不做 LLM 判官**，我们的替代是结构性的三条：①被压掉的内容**仍在日志里**（压缩只 append；`daluo rewind` / 回放都取得到）；②`summarySource` 四态**如实标注**（`rule-degraded` 与 `rule` 分得开）；③reclaim 闸「只裁不涨」+ 干跑 ≡ 真折叠。**触发条件**：真出现「压完模型答不上压掉的事实」的现场 ⇒ 第一步做**结构化摘要**（点名必须保留的锚点：当前目标 / 未决问题 / 改过的文件），而不是加一个主观打分的判官 |
| `G1-31` 分提供商压缩策略（cache-preserving/balanced/aggressive）+ 窗口分档 | **窗口分档已在**（`compactBudgetForModel(provider, model, …)`：窗口/保留按**模型**取；`DALUO_LLM_CONTEXT_WINDOW_TOKENS` 可覆盖）；**按提供商分策略不做** —— 只有一个通用形态时那是过早抽象。**触发条件**：真出现「某个 provider 的缓存/窗口语义不同 ⇒ 同一策略明显更差」的**实测差异**（按差异分档，不按厂商名分） |
| `G1-34` 多策略压缩阶梯（collapse / code-fold / semantic-prune / agent-diet / micro / boundary-archive） | **我们已有的阶梯是四档**：reclaim 闸（先试小回收）→ `compactSession`（摘要 + 保留窗口）→ 规则摘要兜底（LLM 失败）→ 溢出**强压**（撞 400 后 `force`）。**多做几档不做**：每一档都要「压什么 / 怎么压 / 怎么验」三件，而**压错不可回**。**触发条件**：真出现「单一摘要策略在某些会话形态下明显不够」⇒ 先量（`compaction/reclaim` 的 `estimate` 与 `no-reclaim` 计数就是现成的账），再决定加哪一档 |
| `G1-45` 「系统模型」分层承担压缩与多模态（主 agent / 系统模型 / 专家子代理三层） | **形态不同**：本仓的分层是「主 agent + 子代理/团队/议会」，**压缩是一次纯补全**（不是第三个模型角色）—— 理由同 `G1-18`（暖前缀 + 定价透明）。**触发条件**：同 `G1-18` |
| `G1-46` **显式拒绝**自动上下文管理（只报告 provider 超限错误） | **已支持「拒绝」这一档**：`request-step` 的自动压缩在 `if (budget && llm)` 之内 —— **不传 `compactBudget` 就完全不自动管**（嵌入方可选）；而我们自己**默认做**自动管理，因为撞窗口 400 是**该轮彻底失败**（用户只看到报错，且不会自愈）。两条路都不静默：不做自动管理的调用方会拿到 provider 的真实错误，做了的那一侧每次都有 `compaction/reclaim` 的账 |

---

# 演进（2026-10-14 第 107 批）：冷热守卫的**接线**（`G1-33`）

`G1-57` 落的是判据**口径**：热前缀下两个地板都要过（回收量 + 回收占比），**冷**的时候前缀反正要重建，
只守绝对地板。纯函数层的判据早就在（`core/test/session/reclaim-gate.test.ts` 的 `cacheCold` 三条，
`G1-57` 那笔）。但**生产路径有没有真把「距上一条 assistant 的间隔」算出来喂进闸**一直没人钉 ——
这条接线断掉的表现是**静默**的：一切照旧跑，只是「冷 ⇒ 放松相对地板」那一支永远走不到，代价是
**隔天回来 / 挂着很久的会话被无谓地拒掉回收**（而拒掉的每一次都已经付过摘要那次调用）。

本片补一条**同一份历史、只换 ts** 的端到端判据（`reclaim-gate.test.ts` 新增 describe）：

- 末条 assistant 早于 `SERVER_CACHE_WINDOW_MS`（5min）⇒ 在「回收过**绝对**地板、占比低于**相对**地板」的形态下
  **提交**，且判决 `reason = 'reclaim-cache-cold'`（**不冒充** `reclaim-above-floor` —— 判决本身要说明白
  这次是靠「缓存已冷」过的）；
- 同一份历史、末条 assistant 就在刚才 ⇒ **拒**（`below-reclaim-floor`），历史逐条不动，只多一条裁决诊断。

**变异 2/2 真红**：① 把 `cacheCold: prefixCacheCold(...)` 换成 `false` ⇒ 冷那半红；
② 把 `SERVER_CACHE_WINDOW_MS` 归零 ⇒ 热那半红。判据与读数的口径见 `spec/llm-transport.md` 的缓存节
（服务端 TTL 保守取 5min：宁可当热，也不轻易越地板去炸一个还热的前缀）。

## 演进：压缩策略的**单一来源**（2026-10-15，红线③的机械化）

**缺陷（实测）**：`compactSession(` 有 **3 处**直接调用，各自带一份**硬编码缺省**：

| 驱动路径 | 位置 | 原写法 |
|---|---|---|
| 预算主动压（发送前按 token 阈值） | `agent/request-step.ts` | `keepMessages: budget.keepMessages ?? 8`、`while (compacted < 3 …)` |
| 溢出紧急压（撞窗口后的恢复） | `scheduler/steps/overflow.ts` | `?? 3` / `?? 8` / `?? 2` + 自算逐次减半 |
| 议会**场末压**（席位会话折叠） | `agent/council/tools.ts` | `keepMessages: compactKeepMessages ?? 6` |

同一个业务事实（「压完保留几条」「连续压几次熔断」「逐次减半的地板」）散成**三份值**（8 / 8 / 6），
清场后的「自动记忆去重 + 累计预算」重置也写了**两遍**。改一处必漂 —— 这正是红线③
「它们是 **Step**，不是 **if**」与「同一能力不许两处实现」共同要防的形状。

**落法**：新 `packages/core/src/session/compaction-policy.ts` = 策略的单一来源：
`MAX_COMPACTIONS` / `DEFAULT_KEEP_MESSAGES` / `MIN_KEEP_MESSAGES` / `COUNCIL_KEEP_MESSAGES`（具名，
**有意不同**于缺省 8：席位会话项目级持久、跨场复用，压得更凶）+ `keepForBudget` /
`keepForOverflowAttempt(base, attempt, floor)` / `resetMemoryAfterCompaction` / **唯一的引擎调用面
`compactOnce`**。三条路径的**语义差异留在各自调用方**（带不带 LLM 摘要、要不要 `force`、是否逐次减半）
—— 不合成一个函数，否则差异会变成隐藏参数。**行为不变**（值逐一对应搬迁）。

**判据**：`test/session/no-hardcoded-loop-branch.test.ts` 的 **R2** 按处数钉住（引擎调用面 1 处、
四个常量各定义 1 次）；受影响的 `session` + `council` + `scheduler` 面 **877 条判据全绿**（值未变，
故既有行为判据无需改动）。红线③的机械闸与射程边界见 `spec/scheduler.md` 的演进节。

## 演进：规则摘要**取的是什么内容**（2026-10-21，`P1-31` 的「200 字符硬切」那半）

**怎么发现的**：`TODO.md` 的 `P1-30`（尾巴可寻址）取证时，顺手扫了本仓真实会话里 6 次
`compaction/summary`，结果 **6/6 全是噪音**：

```
seq=183 摘要: "assistant: [前文摘要] assistant: [前文摘要] user: 你好 | user: [context:date] 当前日期…"
seq=223 摘要: "assistant: [前文摘要] assistant: [前文摘要] assistant: [前文摘要] user: 你好 |…"
```

一次真对话都没进去。**长会话一旦压缩，模型看到的前文就是「当前日期 + 技能列表」的片段**——
等于失忆，而它自己不知道（摘要看起来是有内容的）。

**为什么 6/6 都是 `rule`（不是偶然）**：`budget.enableLlmSummary` 由环境变量
`DALUO_SESSION_LLM_SUMMARY` 控制，**不设就是 `false`**（`context-budget.ts` 的 `llmSummaryFromEnv`）。
也就是说：**规则摘要是压缩的默认主路径，不是兜底**。本片修的是 99% 情况下唯一在用的那条路。

这个默认值本身值得另议（LLM 摘要要在「上下文最贵」的时刻再发一整份历史，成本不低；但规则摘要
再修也只是「首尾各 400 字」的骨架）。本片**不动那个默认**——它是一次独立的产品决策，
该配现场数据（压缩频率 × 单次补发成本 × 摘要质量的提升）来定，不该夹在 bug 修复里顺手改。

**三个叠加根因**（都在 `ruleSummary`）：

| # | 缺陷 | 后果 |
|---|---|---|
| ① | 不看 `source` 字段，把 `context/injected` 的动态上下文块当成用户说的话 | 真实会话里 35 条消息中 **14 条**是 context 块；首条 `[context:skill]` 就把 200 字预算全吃掉 |
| ② | 超上限时 `slice(0, 200)` **只取头部** | 头部是「最早、最不相关」的那段；最近说过的话（通常最相关）被最先丢掉 |
| ③ | 上一条摘要（`[前文摘要] …`）被当普通 assistant 文本再次摘要 | 每压一次多一层 `assistant: [前文摘要] assistant: [前文摘要] …`（实测三层） |

**落法**：
- 排除 `source === 'context'`（该字段早就在 `fold.ts` 的 `context/injected` 里标了，只是摘要没用它）；
- 超上限改**首尾各取一半**（`RULE_SUMMARY_MAX_CHARS = 800`，从 200 提到 800：被折叠的是几万 token，
  400 token 的摘要仍是「极小」那档）；
- 识别并剥掉 `[前文摘要]` 前缀后并入，不再嵌套。前缀常量提到 `session/summary-mark.ts`
  （`fold.ts` 与 `compaction.ts` 互相 import 会成环，常量单独一处，两边单向依赖）。

**修前 / 修后（同一份真实会话，压缩前 fold 态）**：

```
旧: user: 你好 | user: [context:date] 当前日期：2026-10-19 [context:skill] 可用技能（用 skill 工具…
新: user: 你好 | assistant: 你好！我是 daluo（大罗）… | …**主线 roadmap.md**：eval 不作为独立能力排期…
```

**判据**（`packages/core/test/session/compaction.test.ts` 新增 5 条）：context 块不进摘要 /
超上限首尾各半 / 上一条摘要不嵌套 / 确定性 / **端到端**（真 `compactSession` 的摘要里有真对话、
无 `[context:`）。

**变异 3/3 真红**：① 去掉 `source === 'context'` 排除 ⇒ 2 条红（单测 + 端到端）；
② 截断改回只取头部 ⇒ 1 条红；③ 去掉 `[前文摘要]` 识别 ⇒ 1 条红。

**取舍（如实记）**：800 字比 200 字长，压缩后投影也更大 ⇒ `estimateReclaim` 的 `afterTokens`
略微上升，理论上可能让某些「刚好够格」的压缩被拒。判断是**方向正确**：宁可摘要长一点，
也不要一份零信息的摘要（后者让压缩本身失去意义）。若将来真撞到「因摘要变长而拒压」的现场，
再按现场数据讨论上限，不预先调参。

**仍不做**：保真核验（压缩前后等价性在此处无从定义）、语义摘要（那是 `options.summarize` 那条
LLM 路的事）。`P1-30` 的「尾巴可寻址」也没在本片做——它的前提是摘要已经**有内容**，
先修这个才有意义。

## 演进：摘要不再腰斩单条、也不再丢掉中段（2026-11-10，`G-2`）

**缺陷对象**：800 字上限一直用「拼完之后整体首尾各半」实现，两个方向都盲：
① **单条长消息被腰斩** —— 一条 900 字的提问，头 399 只覆盖它的前半，而「后来才说清的关键信息」
在后半 ⇒ 这条消息**自己的中段**就丢了；② **条数多时中间整条消失** —— 头尾各半保住的永远是最早
几句和最近几句，中间的几十条不是被截短，是**完全不可见**（模型不知道聊过这些，也就不会想到去检索）。

**现场（2026-11-03 演示）**：60 轮对话，第一轮的暗号埋在一句 745 字提问的末尾；压缩后摘要里没有它。
「原话被折叠」是设计（边界提示 + 检索兜底），但**摘要里连线索都没有**就是缺陷。

**落法**（总预算 800 不变，不拿保留窗口的 token 换召回率）：
1. **单条先压**（`RULE_SUMMARY_PER_MESSAGE_CHARS = 240`）：拼之前每条压到 240 字（首尾各半）——
   关键信息常在开头点题、末尾收口，腰斩时至少两头都在。
2. **条数过多改均匀采样**（`RULE_SUMMARY_SAMPLE_WHEN_MORE_THAN = 8`）：压完仍超限且条数 > 8 时，
   按 8 个名额均匀取样（含首尾），每条 97 字。宁可每条只留一句，也要让「中间聊过哪些事」有代表。
   阈值 8 取自「800 ÷ 每条 ~100 字」。
3. 条数 ≤ 8 时仍走原来的整体首尾各半 —— 那档里「中间」本就窄，采样反而更碎。

**判据**（`compaction.test.ts` 新增 3 条）：单条长消息的暗号活下来 / 120 条时相邻命中间隔 < 总条数
1/3（旧行为留 `112` 的空洞）/ 短会话一字不改。**变异 2/2 真红**：去掉单条压条 ⇒ 只有第 1 条红
（`to contain '紫电青霜'` 失败）；短路采样分支 ⇒ 只有第 2 条红（`expected 112 to be less than 40`）。

**判据自身被变异逼着改了三版**（如实记，这是最容易假绿的地方）：v1「757 字 < 800」⇒ 整体截断压根
不触发，去不去压条输出逐字相同；v2「后续 6 条 114 字」⇒ `slice(-399)` 取的是全字符串的尾，把第一条
的尾巴又捞回来了；v3「条数 21」⇒ 走进了采样分支，采样本身就把第一条捞回来，变成在测采样而不是测
压条；v4（采用）总量 1423 字、后续 > 399、条数 2（≤ 8）—— 三条约束各自排除一种假绿。

**仍不做**：关键信息落在**单条正中间**（首尾各 120 字都够不着）时仍会丢，那要按句采样，属下一层
复杂度；本条只保证「两头 + 条间有代表」。采样密度 8 条是经验值，未做现场调参。

## 演进：阈值公式里那两笔扣减的**产品出口**（2026-10-21，`P1-29` 的「阈值可配」那半）

**缺陷对象**：阈值一直是 `contextThresholdTokens = max(max(窗口 − 预留 20k, 0) − buffer 13k, 0)`。
`ContextBudget` **一直有** `reserveOutputTokens` / `bufferTokens` 两个字段，`contextThresholdTokens`
**一直读**它们，但**唯一的产品出口** `sessionCompactBudget` 不返回这两个字段
⇒ 五个入口（run / chat / tui / serve / mcp-agent）拿到的预算里没有它们 ⇒ **产品侧一律按 20k + 13k 算**。
`context-budget.ts` 第 6 行那句「这里 reserveOutputTokens/buffer 可配」当时**只对库调用方成立**。

**为什么这不是理论缺口**：两笔扣减是**常数**，窗口却是客户声明的任意值（实测声明过 1M）。

| 声明窗口 | 缺省扣减下的阈值 | 实际效果 |
|---|---|---|
| 8k / 16k / 32k / 33k | **0** | `account.tokens > 0` 恒真 ⇒ **每轮都尝试压缩** |
| 64k | 31k | 2026-09-15 那次事故的形态 |
| 128k | 95k | 正常 |

小窗口那两个（本地模型、声明 16k/32k 的提供方）**没有任何路**能让阈值离开 0：
`DALUO_SESSION_KEEP_MESSAGES` 管的是**压完留多少**，不是**何时压**；窗口也没法虚报（那是模型属性）。
这与 09-15 那次活锁**同一个失败形态**（每轮压缩 ⇒ 上一轮读的下一轮就丢 ⇒ 再读一遍），
只是更极端：那次靠「抬窗口默认值」绕开了，小窗口模型**没有一个默认值可抬**。

**修法**（三层，缺一不可）：

1. **出口**：`SESSION_COMPACT_BUDGET` 补上 `reserveOutputTokens: 20_000` / `bufferTokens: 13_000`，
   `sessionCompactBudget` 返回它们 ⇒ `contextThresholdTokens(sessionCompactBudget(...))` 从此
   **就是产品真正用的阈值**（此前它算的是缺省值，与产品真正用的值恰好相同，所以从没人发现）。
2. **旋钮**：`DALUO_SESSION_RESERVE_OUTPUT_TOKENS`（下限 1000）/ `DALUO_SESSION_COMPACT_BUFFER_TOKENS`
   （下限 **0**）。两者下限**故意不同**：输出预留为 0 等于不给模型留输出空间（必然撞 `max_tokens`），
   而 buffer 为 0 是**合法取舍**（压缩贴着窗口边触发，省 token 但抖动余量变小）。
   非法值 fail loud，与 `KEEP_MESSAGES` / `KEEP_TOKENS` 同口径。
3. **装不下就 fail loud**：`预留 + buffer ≥ 窗口` 的组合阈值必然是 0 ⇒ **拒绝启动**，错误消息直接给出
   该调哪个旋钮。判断依据：**静默跑一个每轮压缩的会话，比开不起来更糟** —— 用户会看到「AI 老是忘事」
   而永远查不到原因。

**顺带修掉的一处顺序缺陷**（`tui.ts` 的 `/model`）：`switchModel` 的步骤 ③ 注释写着
「再换运行件（纯内存，**不会抛**）——顺序是「能失败的事先做」，不留「日志说换了、其实没换」」。
新的组合校验让它**会抛**，而它抛在 `setSessionModel` 写完之后 ⇒ 正好制造那注释禁止的状态。
修法是把 `sessionCompactBudget` 提到步骤 ①（连同 `loadLlmConfig` 一起，在日志一个字都没写之前算）。
现在换到一个装不下的模型：**日志不动、TUI 弹错误、旧模型照用**。

**返回类型也一并收口**：`serveCompactBudget` / `runAgentCompactBudget` 原来手抄字段表
（前者漏了这两个、后者只声明了两个字段）。改成 `ReturnType<typeof sessionCompactBudget>` ——
手抄会漂，而**壳读类型声明来推断能力**：声明窄了，能力在壳眼里就等于不存在（`serve.ts` 的注释
早就写过这个坑，只是又发生在 `sessionCompactBudget` 自己身上一次）。

**判据**（`core/test/session/context-budget.test.ts` 3 条 + `cli/test/serve.test.ts` 1 条）：

- 缺省不变：128k 窗口阈值仍是 **95k**（手算 128000 − 20000 − 13000，不从被测函数反推）
- 小窗口**三层**：纯函数算得出 0（伤害真实）→ 产品入口 `toThrow(/装不下/)`（拒绝）→
  调小两笔后阈值 **26k**（手算 32000 − 4000 − 2000，救得回来）
- 非法值 fail loud；buffer 的 `0` **合法**而 reserve 的 `0` 非法
- 产品层（serve 入口）：声明 32k 抛错，调小两笔后预算里**真的带着** 4000/2000

**变异 3/3 真红**：① 两笔退回写死的 20000/13000（等价于改前）⇒ 2 条红；
② 去掉「装不下」校验 ⇒ 1 条红；③ buffer 下限从 0 抬到 1000 ⇒ 1 条红。

**边界（如实记）**：

- 本片**只**解决「什么时候压」。P1-29 另外三样（**压缩提示词**、**单独的压缩模型**、**按作用域配置**）
  没做：提示词不可配是有意的（`SUMMARY_INSTRUCTION` 是一条被判据钉住的契约，不是用户偏好）；
  单独的压缩模型要动 `llm.complete` 的模型选择面（现在复用主模型，见 `request-step.ts` 的暖前缀论证）；
  作用域配置要等 `settings.json` 长出压缩段——**旋钮进 settings 而不是 env** 是另一件事。
- 「装不下就拒绝」是**行为变更**：声明 ≤33k 窗口的现有配置升级后会**开不起来**（此前是静默恒压）。
  这是有意的：错误消息给出可操作的下一步（调 buffer / 声明更大窗口）。

## 演进：压缩边界给模型**一个坐标**（`P1-30` 的「尾巴可寻址」那半，2026-10-21）

**取证起点**：`P1-30` 原注写着「先修摘要（`P1-31`），本条按现场数据再定」——那一半已于同日落地
（见上一节），于是按约定回来看本条。取证结论是**「尾巴不可寻址」为真、但伤害不在存储层**：

- 压缩后模型看到的投影只有 `[前文摘要] <正文>`（`session-mark.ts:11` 的 `SUMMARY_PREFIX`）。
  **它不知道自己被折叠掉了多少、原文还在不在、该怎么找回。**
- `SESSION_SEARCH_PROMPT` 此前把检索定位成「**跨**会话」——模型压缩后不会想到「本会话被折叠的部分
  也能搜」，而 `session_search` 工具**一直没有排除当前会话**（`session-search.ts` 的 `run` 不传
  `excludeFile`，`searchSessions` 缺省包含）。能力在、但没人知道它在。
- 长会话里的后果是两种坏行为：**凭摘要猜细节**（摘要本身有损），或把早期结论**当新问题重新探索**
  （重读文件 / 重问用户）——而真相一直躺在日志里。

**修法（三处，都不新增存储）**：

1. `fold.ts` 的 `compaction/summary` 分支：拼摘要文本时追加一行
   `〔压缩边界〕本次折叠了 N 条消息（原文仍在本会话日志里）。需要早期细节就检索回来 ——
   session_search 的检索面**包含本会话**，按关键词搜即可。`
   `N = 压缩前 `messages.length` − 事件里的 `keepMessages``。
2. `summary-mark.ts` 新增标记 `FOLDED_NOTE_MARK` + `foldedNote(n)` —— **一处定义、两个消费者**
   （与 `SUMMARY_PREFIX` 同族，避免 `fold ↔ compaction` 循环 import）。
3. `compaction.ts` 的 `ruleSummary`：并入上一条摘要时**把标记及其后整段剥掉**（`剥掉折叠边界`）。
   不剥的话每压一次摘要就多一句「本次折叠了 N 条」——与上一节修掉的 `[前文摘要]` 嵌套是同一类
   逐层累积噪音。
4. `SESSION_SEARCH_PROMPT` 补一句「本会话被压缩掉的旧历史同样在检索面内」，并点名那个信号的形状
   （「摘要末尾会写明本次折叠了 N 条消息」），反面写清「别凭摘要猜、也别重问用户」。

**为什么坐标从投影算而不是落进事件**：`N` 只由「压缩前消息条数 − `keepMessages`」决定，是 fold 的
纯函数 ⇒ **老日志重放同样得到**，零迁移、不新增字段（`summarizedSource.upToSeq` 那种字段是给
**跨会话**摘要留出处的，本处不需要）。`keepMessages ≥ messages.length` 时不追加（没折掉东西）。

**判据**（`core/test/session/compaction.test.ts` 3 条 + `core/test/agent/prompt.test.ts` 1 条）：

- 5 条消息保留 2 条 ⇒ 文本含「本次折叠了 **3** 条消息」（手算 5 − 2）、「原文仍在本会话日志里」、
  `session_search`、「**包含本会话**」
- `keepMessages: 0`（全折叠）⇒ 条数 = 全部消息数
- 连压两次：把第一次的投影消息原样喂 `ruleSummary`（下一次压缩正是这么读的）⇒ 新摘要**不含**
  `〔压缩边界〕`、不含「本次折叠了」，但含旧摘要正文与之后的话
- 指引：含「本会话被压缩掉的旧历史同样在检索面内」+「折叠了」+「别凭摘要猜」

**变异 4/4 真红**：① fold 不拼这一行 ⇒ 4 条红；② `剥掉折叠边界` 退化为 `trim()` ⇒ 累积那条红；
③ `N` 不扣 `keepMessages` ⇒ 2 条红（3 被算成 5）；④ 指引退回「跨会话」措辞 ⇒ prompt 2 条红。

**边界（如实记）**：

- 给的是**规模 + 手段**，不是逐条 `seq` 坐标。精确坐标需要把「消息 → 产生它的事件 seq」建映射，
  而投影消息与事件**不是一一对应**（`tool/result` 不产消息、`message/assistant` 可能多条 delta）
  —— 算错坐标比没有坐标更糟（模型照着错坐标去读会读到别的内容）。模型的寻址手段是**关键词检索**，
  这也正是 `session_search` 的形态。
- `boundary-archive.ts`（条目点名的那个文件）**不做**：把被折叠段落另存一份 = 同一份事实的第二份
  副本，与「真相只有事件日志」冲突（`spec/no-second-truth.md`）。
- 这一行**每次压缩只出现一次**（新的），不是累积的历史坐标 —— 上一层的条数已经被更早的摘要吸收了。

## 演进：压缩旋钮的**设置面**（`P1-29` 第二批，2026-10-21）

上一批（本节上方「阈值公式里那两笔扣减的产品出口」）修的是**出口**：`sessionCompactBudget` 开始返回
`reserveOutputTokens` / `bufferTokens`，于是五个产品入口拿得到真阈值。这一批修的是**来源**：
五个旋钮原本只有 env，现在加了一层设置面（`compaction.*`），优先级 **设置 > env > 产品缺省**。

**买到的不是「按项目分档」**（这句初稿写错，同日复核推翻）：设置文件是**用户级单份**
（`globalSettingsFile()`），和 env 一样给不了「两个项目两个值」。真实收益是
**持久 + 可发现 + 可审计**——env 要么每次启动前 export，要么写进 shell rc（于是整台机器一起变，
且仓里没有任何地方能回答「现在是多少」）。「按项目分档」曾是独立缺口，**同日已落地**：
`<cwd>/.daluo/settings.json` 覆盖层 + `可项目级键` 白名单（12 键：压缩五个 + 外观七个），
默认拒绝、被忽略的键如实告知。详见 `spec/settings.md` 的「作用域缺口」段。

**改动面**（都在装配层，core 的判定只有一处）：

- `sessionCompactBudget(window, env, 设置值?)` —— 第三参就是 `settings.values`。**设置值不设 ⇒ 与改动前
  逐字等价**（判据用 `toEqual` 钉两条路径相等）。
- 每个旋钮的解析变成「设置（有就用，非法就抛）→ env（同款校验）→ 常量」。env 那边的四个解析函数
  从 `sessionCompactBudget` 里抽成独立函数，两边共用同一套校验——否则「env 下限 3、设置下限 2」
  这种漂迟早发生。
- 装配层递设置：`cli-shared`（run/chat/tui 三入口）与 `tui.ts` 的两处（`/model` 换模型重算预算、
  按会话记录恢复模型）。**TUI 每次现读设置文件**——那份文件随时可能被手改，而重算预算本来就在换模型
  这条少走的路上，读一次是常数开销。

**判据（5 条 + 2 条装配层）**：五个旋钮都认设置 / 设置压过 env 且**只覆盖写了的那些** /
不设时与只给 env 逐字等价 / 坏值 fail loud 且点名**设置键**（含字符串 `'12'` 这种手滑）/
组合检查走**生效值**（设置把输出预留抬到 30k 时 40k 窗口要抛）/ 装配层真穿透（core 认参数 ≠ 入口递了进去）/
装配期坏值抛。**变异 4/4 真红**：① 不读设置的 `keepMessages` ⇒ 3 条红；② 坏值静默回缺省 ⇒ 1 条红；
③ 组合检查用缺省值而不是生效值 ⇒ 2 条红；④ 装配层不传 `设置.values` ⇒ 2 条红。

**看得见才叫可配**（同日补）：`/context` 面板（`spec/tui.md` 刀92）多两行——
**压缩阈值**（`窗口 − 输出预留 − buffer`，手算钉住）与**摘要来源**（规则 / LLM），`note` 里写明
「这四项可在设置 `compaction.*` 里改，同名 env 兜底（设置优先）」。
理由：旋钮可配之后，改完只能靠「感觉比以前少压了」判断，等于没配。阈值那行用的是 core 的
`contextThresholdTokens`（算式只一处），壳里那份手挑的 `{messages,tokens}` 副本同时换成整份预算
——那份副本加了字段没人跟着改，已经漂过三次。

**边界（如实记）**：
- ~~**`daluo serve` / `daluo mcp` 只认 env**~~：**已收口（2026-10-23，见下节）**——两个入口现在与 TUI
  同一份合并读（`packages/cli/src/compact-settings.ts`）。
- **压缩模型（用哪个模型写摘要）仍不可配**：摘要沿用会话模型。可配它要先回答「摘要模型的窗口
  跟谁走」「它的用量算不算进成本账」——`P1-29` 的「压缩模型」那半留在这里。
- 设置改了**不从当前会话热生效**：下一次装配起（`/compact` 手动压缩用当前预算，不重读）。

## 演进：压缩前的**模型可见预警**（GitHub issue #2 后半，2026-10-22）

**缺口的确切形状**：压缩对**模型和宿主都是静默的**。模型在下一轮突然发现「早先的对话变成了摘要」，
而它此前完全可以用一句话把要紧的东西落盘（写文件、写 todo、写进回复）；宿主则只能等压缩真的发生
（`compaction/summary` 落日志）才知道水位到了。**预警的价值全在「提前」二字上**——压缩之后再提示，
要保的东西已经被摘要吃掉了。

**做法**（`agent/request-step.ts`）：
- 常量 `CONTEXT_WARN_RATIO = 0.9`：`account.tokens > threshold * 0.9` 时注入预警。
  取 0.9 而不是 1.0：100% 那条线一到就压，等于没有提前量；0.9 留出的空间恰好是一轮正常回复的大小。
- `CONTEXT_WARN_BLOCK` 是**静态字符串**，经既有的 `context/injected` 事件注入（与其它上下文注入同一通道
  ⇒ 模型看到它的方式是 `role:'user', source:'context'` 的消息，与 `shouldInjectContext` 的去重口径一致）。
- **必须是静态的**（这条是本节的判据核心）：`shouldInjectContext` 靠**逐字/前缀比对**去重；
  文案里一旦掺进「当前 92,341 / 100,000 token」这种动态数字，每一轮的字符串都不同
  ⇒ **每轮都判为「没注入过」⇒ 每轮注入** ⇒ 缓存前缀每轮重算一次，预警自己把缓存打穿。
  静态文案只在跨过 0.9 后的**那一次**注入，之后不再重复。
- 顺序在压缩 `while` **之前**：先给模型留出这一轮的出手机会，再考虑压。

**判据（`packages/core/test/agent/context-report.test.ts` 6 条）**：跨线注入且**只注入一次**（再跑一轮不重复）/
预警文本能在 fold 投影里找到（真的进了历史，不是只在内存里） / 远低于阈值时不注入（阴性对照） /
`CONTEXT_WARN_RATIO` 有独立字面量判据（防止它被悄悄改成 1.0 而判据仍绿）。
**口径备注（踩过的坑）**：预警判据吃的是**字符估算**（`chars / 4`），不是 mock 回的 `usage`
——第一版判据拿 mock 的 `prompt_tokens` 推阈值，怎么调都进不了区间；改成真塞 `'x'.repeat(368_000)`
（≈92k token，落在 90%–100% 之间）才成立。
**变异 5/5 真红**：①阈值改成 `1.0`；②`shouldInjectContext` 去重撤掉（每轮注入）；③不给
`context/injected` 落事件（只在内存里改 `chatMessages`）；④预警挪到压缩 `while` 之后；⑤比例常量内联改 0.95
而不改判据（判据里那条独立字面量）。
其中**一次假绿**要如实记：`-t context` 这层过滤把名字不含 "context" 的预警用例筛掉了 ⇒ 去掉过滤重跑才见红。

**边界**：预警是**一发**，不是持续提醒——跨过 0.9 之后如果模型没动作，下一轮不会再说一遍
（重复注入的代价是缓存，而「说了一遍没人听」的正确补法是压缩本身，不是复读）。

## 演进：设置面 **三个入口同源**（`P1-29` 收官，2026-10-23）

上一节「边界」的第一条自己写明了要开的一刀：*「`daluo serve` / `daluo mcp` 只认 env……接上要另开一刀，
先把 `configHome` 递进 `serveCompactBudget` / `runAgentCompactBudget`」*。这一刀就是它。

**缺陷对象（先取证再动手）**：同一个 `compaction.keepMessages`，TUI 认、`daluo serve` 不认
（`serve.ts` 的 `serveCompactBudget` 装配体是 `sessionCompactBudget(window, env)`，两参），
`mcp-agent.ts` 的 `runAgentCompactBudget` 同款。后果不是「少一个功能」，而是**最难查的那类现场**：
用户在 `settings.json` 里设了值、在 TUI 里看见阈值变了、换个入口跑就变回去，**且没有任何一处说出来**
——正是 `settings-schema.ts` 头注点名的「键设了但读方没读 ⇒ 用户以为设上了」。

**落法（一处决定，三个入口共用）**：新增 `packages/cli/src/compact-settings.ts` 的
`压缩设置读数({ settingsFile?, cwd? })` → `{ values, 被忽略 }`。

- **递的是「文件句柄 + cwd」，不是 `configHome`**（上一节那句话的写法在这里被推翻，如实记）：
  `serve` / `mcp` 都跑在 CLI 进程里，`globalSettingsFile()` 直接可用；真正需要注入的是**测试**
  （否则判据会读开发机的真设置，`P1-11` 那次假绿就是同类）。于是 `settingsFile` 是可注入的缺省值。
- **给了 `cwd` 才合并项目级**（`serve` 用 `--workspace-root`、`mcp` 用 `deps.cwd`）；没给 = 只认用户级。
  这不是降级：项目级文件不存在时结果一样，而 `--cwd` 缺省时工作区根由服务端按设置决定（那时确实算不出）。
- **`serve` 启动时把「项目级被忽略的键」打到 stderr**（复用 core 的 `项目级忽略提示`，与 TUI 起手
  `bootNotices` 同一条纪律）：安全面键被项目级写、又不许生效，不说是最坑的。
- **TUI 也换成它**：`tui.ts` 原来内联 `loadSettingsForProject(settingsFile, cwd).values`，现在改成
  同一个函数 —— 「同源」的判据才立得住（否则三处各抄一次，漂是时间问题）。

**判据（`packages/cli/test/compact-settings.test.ts`，7 条）**：用户级读得到 / 文件不存在给空（不抛）/
项目级白名单键生效且安全面键进「被忽略」/ ★ `serve` 认设置且**设置压过 env** / 项目级在 `serve` 生效、
不给 `cwd` 够不着 / 阴性：无设置时返回面**全字段**与只吃 env 逐字一致 / `mcp` 入口同款 + 非法值 fail loud
（错误消息点设置键）。

**变异 3/3 真红**：① `serveCompactBudget` 回到只吃 env ⇒ 2 条红；② `压缩设置读数` 忽略 `cwd`
（只认用户级）⇒ 3 条红；③ 顺序反了（env 压过设置）⇒ ★ 那条红。

**边界（如实记）**：

- **调用点「有没有把 cwd 递进去」没有机械判据**（要起真 serve / 真 MCP 会话）。缓解是两件事：
  缺省行为（只读用户级）**不会错到有害**，只是项目级覆盖够不着；`serveCompactBudget` /
  `runAgentCompactBudget` 本身是被判据直接调的纯函数，函数内的三件事（读、合并、优先级）都钉住了。
- **压缩模型（用哪个模型写摘要）仍不可配**：`P1-29` 的最后一件，不变。
- 设置改了**仍不从当前会话热生效**（下一次装配起），不变。

# 演进（2026-10-31）：摘要请求的 `max_tokens` **按剩余窗口夹紧**（P2 小加固，上游 kimi `68a283894`）

**旧决策**（保留其一半）：摘要请求**不传** `max_tokens`——怕被截断后把压缩关键路径逼回规则摘要
（正常路径确实不需要上限）。**它漏的那一头**：接近窗口上限时 provider 按默认上限生成，可能
**超过剩余上下文** ⇒ 400 ⇒ 同样回落规则摘要，但这一路是**静默降级**且白付一次请求——
恰在最需要智能摘要（历史很长）时发生。

**落法**（两段式，正常路径逐字不变；实现 `session/compact-prompt.ts` 的 `摘要maxTokens`）：

- 剩余窗口 = `contextWindowTokens - estTokens(当前 prompt 字符) - SUMMARY_WINDOW_SAFETY_TOKENS(1024)`；
- 剩余 ≥ `SUMMARY_MAX_TOKENS_CLAMP_BELOW`(8192) ⇒ **不设上限**（旧决策保留，正常路径与改动前等价）；
- 剩余 ∈ [256, 8192) ⇒ 传 `max_tokens = floor(剩余)`（夹紧到剩余，不是固定上限）；
- 剩余 < 256 ⇒ **不发这次请求**（`摘要maxTokens` 返回 `0`，summarize 抛错走 `compactSession` 的
  规则兜底 + 既有降级出声）——一次必 400 的调用不该发。

**一个如实记的边角**：若部署把 `reserveOutputTokens`/`bufferTokens` 都显式设 0（threshold = 整个窗口），
压缩只会在「历史已超窗口」时触发——那时摘要 prompt 必然放不下，语义摘要一律走规则兜底。这与改动前
的**结果**相同（旧行为是 provider 400 后回落规则摘要），只是不再白付那次必 400 的请求；要语义摘要
就留出输出预留与缓冲（缺省 20k/13k 正是为此）。

**判据**：`core/test/session/compact-prompt.test.ts`（4 条纯函数口径）+ `core/test/llm/generation.test.ts`
两条真 E2E：①窄窗口（12k）下摘要体里出现 `max_tokens` 且为正、< 剩余窗口；②窗口小到摘要放不下（1500）
⇒ **一个摘要请求都不发**、`compaction/summary.summarySource === 'rule-degraded'`、warn 含「摘要降级」。
改动前：纯函数 4 红 + 夹紧 E2E 红。变异验证 2/2：①`摘要maxTokens` 恒返回 `undefined`（等于回退旧行为）
⇒ 4 红；②去掉 < 256 的 `0` 档（照发）⇒ 2 红（skip 两条）。均已还原。
