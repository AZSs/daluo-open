# 01 · 架构与主循环

> 取证口径：只静态读源码 + spec，未跑任何测试。带数字的结论都附可复现 grep；「有/没有某行为」都带 `path:line`。
> 相对路径基准：若存 = `/Users/zhangzhi/Documents/myproject/RuoCun`，大罗 = `/Users/zhangzhi/Documents/myproject/daluo`。

## 0. 一句话结论

**主循环形状大罗代差领先**（游标驱动的 10–11 个 step 的表 vs 一个 567 行 while 里的 95 个 `if`/`elif`、32 个 return 点），**而崩溃一致性与「未知副作用怎么处置」若存更硬**（副作用前先落执行意图、能区分「未执行 / 已部分执行」、未知结果确认前会话拒写）。差距性质是**双向**：大罗缺的是能力（预写意图、回合让出、子代理前台→后台交接），若存缺的是判据（恢复逻辑以 if 链长在循环体里，没有落成可组合单元）。**不是同一把尺上的强弱，是两代取舍各缺一块。**

## 1. 若存怎么做（证据）

### 1.1 主循环 = 一个 while + 状态码分支

- 主循环实体是 `loop.py:291` 的 `while not ctx.signal.is_set():`，整个回合（请求→派发工具→回请求）都在一个函数里；函数 docstring 自述「执行一轮会话的核心循环」`src/ruocun/agent/loop.py:1`。
- 恢复/自愈全是循环体内的顺序 `if`：上下文超限→压缩重试（`loop.py:423-431`，上限 `context_retries < 2`）、限流→交互询问/换账号/退避（`loop.py:432-436` + `230-266`）、瞬时失败→重试一次后落终止说明（`loop.py:437-442` + `268-289`）、空回答→带收尾提示重试（`loop.py:456-468`）、强制工具不被接受→降级（`loop.py:443-447`）、预算/轮数（`loop.py:293-302`）、轮内压缩（`loop.py:303-308`）。
- 量化：`grep -cE "^\s+(if|elif) " src/ruocun/agent/loop.py` → **95**（567 行）；`grep -c 'TurnResult("' loop.py` → **32 个返回点、10 个状态**（complete/failed/cancelled/waiting/turn_limit/budget_limit/context_limit/compaction_failed/model_unavailable/outcome_unknown）。
- 调度器再按状态码分支：`session_scheduler.py:266-283` 对 `cancelled/interrupted`、`waiting`、`!=complete` 逐条 if；状态字面量六态 `idle|running|waiting|paused|closed|recovering`（`session_scheduler.py:24`）。
- 代价的实证：`loop.py` 里每个自愈都是闭包 + 同一层 `return`，要加一类自愈只能继续往函数里塞。**这不是「糙」，是形态上限**——它把「编排」和「业务自愈」放在同一层。

### 1.2 会话真相 = SQLite 里的检查点快照（不是事件流）

- 单库六表：`meta / runs / events / tools / decisions / checkpoint_operations`（`src/ruocun/session/durable_store.py:71-100`）。
- 会话态存在 `meta.checkpoint` 一条记录里，内容是**全量 messages 快照** + `accepted_inputs` + `pending_event_ids` + usage + 后台态（`durable_store.py:282-303` 解码；结构定义 `src/ruocun/session/contract.py:197-215`）。⇒ **恢复靠「读最新快照」，不是「重放全部历史」**。
- 写入协议很硬：revision CAS + 幂等操作回执，同事务写快照、归档投影、事件投递位、操作表（`durable_store.py:1169-1229`：`current != expected_revision` 即拒；同 operation_id + digest 重放返回原 revision）。
- 打开前做身份/版本/完整性校验，坏库 fail loud（`durable_store.py:117-149`：identity/format/storage_version + `PRAGMA quick_check` + `validate_projection`）。

### 1.3 崩溃一致性 = 写前意图 + 结果未知阻断

- 副作用工具**先记执行意图再调处理器**：`tool_batch.py:1-5` 自述「通过校验和审批后，先记录执行意图，再调用处理器，以便中断后核实结果」；调用点 `tool_batch.py:224-230`（`journal.intent(...)` 在 handler 之前），意图结构含脱敏参数 + sha256 摘要 + 审批引用 + policy 版本 + owner_epoch（`contract.py:121-137`）。
- 工具记录三态 `started | result_committed | outcome_unknown`（`contract.py:144-153`）。⇒ 恢复时**能分辨**：无意图记录 = 未执行（不自动重放）；有意图无结果 = 结果未知（必须核实、禁止自动重试）。判定在 `src/ruocun/session/recovery.py:50-74`（三分支文案就在 `:66-70`）。
- 有副作用的工具「结果未确认 / 执行异常」直接升 `UnknownToolOutcome` 停轮（`tool_batch.py:252-258`、`:276-281`），随后会话进入 `blocked`：**拒绝提交新上下文、拒绝新工具意图**（`conversation.py:447-448`、`:570-571`；置位在 `:494`、`:538`）。CLI 以退出码 74 收场（`agent/runtime.py:2073-2077`）。

### 1.4 中断 / 续跑 / 排队输入

- 取消用 `threading.Event` + 代次围栏：`is_current(generation)` 三条件同时成立才允许写/发显示事件（`session_scheduler.py:141-143`）；在飞工具不硬杀，等收尾并落回执（`tool_batch.py:311-319`）。
- 排队输入是**检查点里的账本**：`queue_user` 与当前检查点同事务提交、确认后才给回执（`conversation.py:228-236`）；`consume_user` 只在调度器安全边界消费，先要求工具配对完整、再追加 user 消息并提交（`conversation.py:238-267`）；边界在主循环每轮开头（`loop.py:309-310` → `runtime.py:1995-1996` → `session_scheduler.py:227-240`）。
- 注意 `input_broker.py`（1270 行）**不是**这一层：它管终端输入所有权（草稿/模态审批/重绘，`src/ruocun/agent/input_broker.py:1-5`），会话级队列在 `conversation.py` + `session_scheduler.py`。
- 检查点里还保存 `foreground_state`，恢复时按它回放 `waiting/paused`（`session_scheduler.py:415-443`）。

### 1.5 子代理：前台→后台交接 + 恢复材料

- 前台子代理被取消时**转后台继续同一次运行**（`run_agent.py:527-556`：`handoff_boundary` → `foreground.claim_handoff()` → `manager.launch_handoff`，返回「已转后台(id)」），不是丢弃。
- 运行记录/检查点由 `_AgentJournal` 管：保存前校验**工作区身份**（worktree/workspace identity 变了就拒绝并保留原检查点，`run_agent.py:160-166`），并按轮递减 `turnsRemaining`（`:154-157`）。
- 恢复材料是一份身份摘要：model/agentType/definitionVersion/worktree identity/permissions/toolRosterDigest/mcpConfigDigest/budget/turnLimit（`resume_agent.py:24-58`）；恢复时逐项比对。
- fork 子代理：继承父消息前**校验工具调用配对**（`fork_agent.py:44-45`），且「可见前缀必须与父请求来源一致」否则拒绝派发（`run_agent.py:443-450`）。
- 子代理终态归一：`complete/cancelled/outcome_unknown/其它` → `completed/canceled/unknown/failed` 由一处纯函数映射（`src/ruocun/agent/agent_lifecycle.py:11-24`；模块自述「供等待、恢复和结果交付判断任务是否结束」`:1`）。
- 隔离用 Git 工作树（`openAgentWorktree`/`finishAgentWorktree`，`run_agent.py:429-433`、`:588-592`）。

### 1.6 扩展点 = 外部进程 hooks

- 五个事件 `PreToolUse / PostToolUse / UserPromptSubmit / SessionStart / SessionEnd`（`src/ruocun/hooks/hooks.py:173-179`）。
- hook 是**外部命令**（子进程 + JSON stdin/stdout），回执可 `block`、`permissionDecision`（取最强）、`updated_input`（改参数）、`additional_context`（`hooks.py:265-293`）。⇒ 扩展在进程外，能力受 JSON 协议限制但天然隔离。

## 2. 大罗怎么做（证据）

### 2.1 主循环 = 游标驱动的 step 表（无业务分支）

- 调度器本体 250 行：`for(;;)` 取当前 step → run → `outcome.next` 移游标 → `'end'` 停；全文 5 个 `if` 全是护栏/注册校验/终止判断，无业务分支（`packages/core/src/session/scheduler/scheduler.ts:233-249`；`grep -cE "^\s+(if|else) "` → 5）。
- 护栏 `MAX_STEPS = 5000` 且明确要求「必须远超任何业务闸」（`scheduler.ts:203-211`，附 2026-09-14 事故形态）。
- 真实装配 **10 个常驻 step + 1 个条件 step（完成契约）**：budget-guard → request → tool-dispatch → detect-overflow → compact → repeat-guard → denial-guard → plan-guard → detect-text-loop → recover-text-loop（→ completion-guard）→ 游标回归（`packages/core/src/agent/runner.ts:1051-1093`）。
- 业务分支落在 step 返回值里：如 overflow 由 request-step catch 400 置信号再路由 `detect-overflow`→`compact`→回 request（`spec/scheduler.md:93`、`packages/core/src/session/scheduler/steps/overflow.ts:22`、`:94`）。

### 2.2 会话真相 = append-only JSONL + fold

- append 严格「先落盘（fsync）后投影（增量 fold）」，并前置多重校验（seq 单调/sessionId 一致/runtime schema/孤儿 result 拒收）（`packages/core/src/session/event-log.ts:240-301`；写入门串行化 `spec/event-log.md:66-71`）。
- 投影是纯函数 reduce，未知事件 fail loud（`spec/fold.md:61-66`）；`FoldedSession` 当前持有 messages/toolCalls/todos/planMode/goal/title/model/provider/workingDirectory/policy 等（`packages/core/src/session/fold.ts:140-180`）。
- 契约 48 个事件类型（`grep -h "type: z.literal(" packages/core/src/session/event/*.ts | wc -l` → 48；分布在 `schema.ts` / `schema-assistant.ts` / `schema-telemetry.ts`）。

### 2.3 工具执行编排

- 批内并发上限缺省 10（`tool-dispatch.ts:452-454`），exec 结果**执行完再串行 append** `tool/result`（`tool-dispatch.ts:607-631`），批边界另落一条 `tool/batch`（`tool-dispatch.ts:559-569`）。
- 写安全靠两层：同批同路径写直接拒（`tool-dispatch.ts:529-543`，防「两边都报成功」）+ 单路径「读-改-写」串行队列（`packages/core/src/agent/tools/atomic-write.ts:92`）。
- 决策点三阶段插拔（执行前/around/执行后）+ 请求前 + 错误上抛前，共五个命名点，`@daluo/cordis` 的 `waterfall` 派发（`packages/core/src/hooks/decision-points.ts:83-95`）。

### 2.4 中断 / 续跑 / 排队输入

- 跨进程写者锁：`run()` 外层 `claimWriterLockOrThrow`，本轮期间对外宣告「我在写」（`runner.ts:568`；语义见 `spec/session-lifecycle.md:134-137`）。
- 续跑 = 同一 logFile 再 `run()`：`EventLog.restore` 全量重放 → `ensureSession` 续 sessionId → **先闭合撕裂 turn** 再 append user（`runner.ts:578-597`）。
- 撕裂 turn 的语义级闭合：把悬空 tool-call 补成 `tool/result{code:'tool-outcome-unknown'}` + 一条 `context/injected` 中断提示（`packages/core/src/session/recovery.ts:104-158`），**幂等**；人类面另有「重跑/修改/忽略」报告（`:159-178`）。
- 排队输入是日志事实：`inbox/queued|edited|removed|requeued` + `message/user.inboxId` 回执，投影 `pending = queued − removed − delivered`（`spec/input-queue.md:27-45`）；steering 由 request-step 每轮取一条 append 成 user（`packages/core/src/agent/request-step.ts:122-135`）；queued 则**当新一回合**递归 `runInner`，上限 16 条（`runner.ts:1263-1285`）。

### 2.5 子代理

- `runSubagent` 复用 `this.run` 跑独立子会话（子 run 不 enableSubagent/Workflow ⇒ 单层防递归），预算缺省 200 轮，`requireGoalCompletion:false` 但验证核验继承（`runner.ts:665-738`）。
- 可选 `isolation:'worktree'` 真隔离工作目录（`runner.ts:722-736`，实现 `packages/core/src/workspace/worktree.ts`，369 行）。
- 异步 subagent 是**进程内 registry**（明确按原则①豁免）——结果只更新 registry、不 annotate 日志，已知风险「spawn 后从不 query ⇒ 日志悬空」（`spec/async-subagent.md:11-26`）。

### 2.6 spec 与实现一致性核对（一处文档滞后，其余一致）

1. `spec/agent-runner.md` **仍停在 v1 单轮**：`agent-runner.md:64` 明写「不做多轮/tool/overflow 编排——v1 单轮」，Out of Scope 也列着 tool 循环/多轮（`:105-107`）；而实现是 10 步循环（`runner.ts:1051-1093`），补充 spec 在 `spec/tool-loop.md` 与 `spec/scheduler.md`。这不是矛盾（分层 spec），但主文件没有任何指向后者的指针——读者单读 agent-runner 会得到错的事实。
2. `spec/scheduler.md:143` 说「runner 无条件加两 step」与实现一致（`runner.ts:1064`、`:1069`）。其余抽查（event-log/fold/decision-points 的状态行与用例数）与实现一致。

## 3. 对照表

| # | 关注点 | 若存 | 大罗 | 判定 |
|---|---|---|---|---|
| 1 | 主循环形状 | `while` + 32 return / 10 状态 / 95 if（`loop.py:291`） | 游标 step 表，10 常驻 step（`scheduler.ts:233-249`、`runner.ts:1051-1093`） | **大罗优（代差）** |
| 2 | 分支落点 | 自愈逻辑长在循环闭包里 | 每类自愈是具名 step，可单测可换 | **大罗优** |
| 3 | 会话真相 | SQLite 检查点全量快照 + revision CAS（`durable_store.py:71-100`、`:1169-1229`） | JSONL 事件 + fold（`event-log.ts:240-301`） | **大罗优（模型）/ 形态不同** |
| 4 | 崩溃一致性 | 副作用前落 intent，结果未确认停轮（`tool_batch.py:224-230`、`:252-281`） | 执行后才落 result，恢复靠事后闭合（`tool-dispatch.ts:607-631`、`recovery.ts:104-158`） | **若存优（缺能力）** |
| 5 | 「未执行」vs「已部分执行」 | 可分辨（intent 有无 + 三态，`recovery.py:66-70`） | 明写分不出（`recovery.ts:20-33`） | **若存优** |
| 6 | 未知结果后会话状态 | `blocked`：拒提交/拒新意图（`conversation.py:447-448`、`:570-571`） | 无会话级 blocked 态（`fold.ts:140-180` 无该字段） | **若存优** |
| 7 | 工具批编排 | 只读并行 8；副作用串行屏障；前批 exec 失败即跳过后续副作用（`tool_batch.py:32-35`、`:351-363`） | 全批并发 10 + 同批同路径写拒 + 单路径串行写（`tool-dispatch.ts:530-553`、`atomic-write.ts:92`） | **若存优（危险副作用面）** |
| 8 | 中断/取消 | Event + 代次围栏；在飞工具等收尾（`session_scheduler.py:141-143`、`tool_batch.py:311-319`） | AbortSignal 贯穿；中断后下一 run 闭合（`runner.ts:568/597`） | 打平（形态不同） |
| 9 | 回合让出等待 | `TaskWait` → `waiting` 态，后台事件/用户输入唤醒（`loop.py:510-516`、`session_scheduler.py:270-278`） | 无等价物（后台靠查询类工具） | **若存优（缺能力）** |
| 10 | 排队输入 | 检查点账本，边界消费（`conversation.py:228-267`） | 日志事件 + steer/queue 两种 placement（`input-queue.md:27-45`） | 打平（大罗可跨进程编辑） |
| 11 | 子代理 | 前台→后台交接 + 恢复材料身份摘要 + fork 前缀校验（`run_agent.py:527-556`、`resume_agent.py:24-58`） | 复用 run + worktree 隔离 + 异步 registry（`runner.ts:665-738`、`async-subagent.md:11-26`） | **若存优（交接/身份校验）** |
| 12 | 扩展点 | 外部进程 hook 5 事件（`hooks.py:173-179`） | cordis 决策点 5 点 in-process（`decision-points.ts:83-95`） | 形态不同 |
| 13 | 分支可测性 | `tests/test_mvp_loop.py` 27 例逐分支锁（计数 `grep -c "def test_"` → 27） | 7 个 scheduler step 测试文件 + 各 step 单测 | 打平 |

## 4. 大罗该学的（按优先级）

**P0-1 副作用前先落「执行意图」，把「未执行 / 已部分执行」分开。**
- 学什么：若存的判据是「副作用工具先写 intent（含参数摘要、审批引用、policy 版本）再调处理器」（`tool_batch.py:224-230`），恢复时 intent 有无即答案（`recovery.py:66-70`）。大罗自己的注释承认分不清（`recovery.ts:20-33`）——这是可补的缺口。
- 落点：`packages/core/src/session/event/schema.ts` 加 `tool/intent` 事件；`packages/core/src/agent/tool-dispatch.ts` 在 `executeCall` 前 append；`packages/core/src/session/recovery.ts` 闭合时按有无 intent 分两个 code（`tool-not-started` / `tool-outcome-unknown`）；同步 `spec/session-event.md` + `spec/session-lifecycle.md`。
- 可验证判据：两条日志反例单测——(a) 有 tool-call 无 intent ⇒ 闭合写 `tool-not-started`；(b) 有 intent 无 result ⇒ 写 `tool-outcome-unknown`；且第二次调用闭合为幂等 no-op。另需一条「append 在工具执行之前」的顺序断言（防退化成 result-sourced）。

**P0-2 未知副作用未确认前，不得静默推进同一批副作用。**
- 学什么：若存在结果未确认时让会话 `blocked`，拒提交/拒新意图（`conversation.py:447-448`、`:570-571`），把「要不要重试」交给人；大罗现状是闭合后模型自由续跑，可能直接重跑未知副作用。
- 落点：`packages/core/src/session/fold.ts` 投影 `unknownOutcome` 态 + `packages/core/src/agent/runner.ts` 开新 run 时按它拒（或要求显式 `--resolve-unknown`）；与 P0-1 同批落。
- 可验证判据：日志含 `tool-outcome-unknown` 且未处置时 `run()` 返回结构化 `stopReason:'unknown-outcome'`，且不 append 任何 `tool/result`；处置后同一日志可继续。

**P1-1 副作用工具串行 + 前批失败即跳过后续副作用。**
- 学什么：若存把 `write/exec` 从并行组里摘出来做屏障串行，且前面 exec 失败后同批副作用直接标 `已跳过:本批前一个命令失败`（`tool_batch.py:32-35`、`:351-363`）。大罗全批并发（`tool-dispatch.ts:530-553`），同批「read 失败 + write 继续」是可能的。
- 落点：`packages/core/src/agent/tool-dispatch.ts` 的分组/并发段。
- 可验证判据：一批 `[bash(失败), write_file]` ⇒ write 得 `skipped:prior-failure` 且文件未变；只读批次仍并行（墙钟/并发计数断言）。

**P1-2 子代理「前台 → 后台」交接。**
- 学什么：若存前台子代理被取消时转后台继续（同一 run 记录、后续可查/可等），大罗只有「spawn 即后台」或「同步阻塞」两种（`runner.ts:665-738`）。
- 落点：`packages/core/src/agent/runner.ts` 的 runSubagent 出口 + `packages/core/src/agent/async-agent.ts`。
- 可验证判据：前台子代理运行中取消 ⇒ 返回 agentId、`subagent_query` 可读到最终 reply、日志里 `subagent/start` 与后续 report 不丢。

**P1-3 子代理续跑前校验「身份摘要」。**
- 学什么：若存恢复前比对 worktree/workspace identity、权限规则、toolRoster digest、预算与轮限，变了就拒绝恢复并保留现场（`run_agent.py:160-166`、`resume_agent.py:24-58`）。大罗同 logFile 即续，没有这层。
- 落点：`packages/core/src/agent/runner.ts`（子 run 入口）+ `packages/core/src/session/event/schema.ts`（`subagent/start` 载荷补摘要）。
- 可验证判据：把同一子会话 logFile 换 cwd/换工具集后续跑 ⇒ 结构化拒绝，日志不新增事件。

**P2 回合让出（waiting）。**
- 学什么：若存 `TaskWait` 让出回合、由后台事件或用户输入唤醒（`loop.py:510-516`、`session_scheduler.py:270-278`）；大罗后台只能轮询查询。
- 落点：`packages/core/src/session/scheduler/steps/` 新 `wait` step + 进程内等待 registry（按原则①豁免）。
- 可验证判据：mock 后台任务 → run 以 `stopReason:'waiting'` 返回，任务完成后再 run 能带上结果继续（不丢上下文）。

## 5. 大罗不该学的 / 口径不同

| 若存做法 | 为什么大罗不学 |
|---|---|
| SQLite 单库当会话真相（`durable_store.py:71-100`） | 大罗红线：JSONL 是唯一真相、禁另存真相快照。**可学的是它的写法**——revision CAS + operation-id 幂等在 JSONL 上的等价物是「append 校验 + 已存在操作的幂等回执」，不是「搬 SQLite」。 |
| 主循环 while + 状态码 if 链（`loop.py:291`，95 个 if） | 大罗红线③已判过：分支必须是 Step。若存这条路靠 27 例测试锁住，但形态上限在——加自愈只能继续塞。**不回退。** |
| 外部进程 hooks（子进程 + JSON 协议，`hooks.py:238-293`） | 大罗唯一 DI 是 `@daluo/cordis`，再引一套进程外拦截渠道 = 第二套分发器（红线）。**可学的是回执语义**：`block` / 最强 permissionDecision / updated_input / additional_context 四件套，可映射为决策点返回类型。 |
| 单进程 + 单写者作业模型（`open_or_claim`/owner_epoch） | 若存是单机 CLI；大罗有 server/多端，写者锁 + 单写者纪律已覆盖（`runner.ts:568`）。不必学它的 DB owner 围栏形态。 |
| 「一轮 = 一个用户输入、检查点全量覆盖」 | 大罗的 run 边界语义更细（queued 输入=新回合、steer=当轮注入，`input-queue.md:53-57`）。**保留大罗口径**。 |

## 6. 未核实清单

1. **若存真跑行为全部未核实**：所有结论来自静态读码；27 例 loop 测试只数了用例名，未执行。
2. **若存 SQLite 在并发/崩溃的真实表现未核实**：只读到 owner/代次/CAS 的设计，没有崩溃注入或双进程实测。
3. **大罗 MAX_STEPS=5000 与业务上限的实际余量未实测**：只读了 spec 的事故说明（`spec/scheduler.md:76-81`），未跑打转会话。
4. **大罗「没有回合让出」的结论只覆盖 core + CLI 工具面**：`packages/team`、`packages/server` 是否有等价的等待/唤醒路径，未穷尽核查（只 grep 了 core 与 tools 目录）。
5. **若存 hooks 生态未核实**：只读了内置事件集合与回执合并逻辑，未看真实第三方 hook 样例。
6. **大罗「副作用前无意图事件」的结论基于 `tool-dispatch.ts:607-631` 与 schema 的无 `tool/intent` 类型**；若有其它模块在别处先落一条等价事件（如 workspace 快照 `checkpointBeforeMutation`，`tool-dispatch.ts:511-519`），它不是「工具意图」——语义不同，但我未逐一排查所有旁路。
7. **若存压缩与主循环的耦合**（`compact` 回调由 `context_runtime` 提供）只看了调用点，未读 `context_runtime.py` 的失败语义细节。

> 一句话可借鉴项：P0 副作用前落执行意图事件（分清未执行/已部分执行）；P0 未知结果未确认前拒推进；P1 副作用串行+前批失败跳过；P1 子代理前台转后台交接；P1 续跑前校验身份摘要；P2 回合让出 waiting。
