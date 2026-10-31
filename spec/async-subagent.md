# subagent 异步 spawn（多 agent 编排批 7）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 codex `spawn_agent`（异步 + wait + interrupt）、dsh continuable subagent（持久子会话）。对齐批 5 bash `run_in_background` 的「进程内 registry + 查询」模式。

## Problem Statement

subagent 现在是同步阻塞（`await` 子代理完成）。面对「spawn 多个长任务子代理，稍后统一收结果」的场景，同步会串行等待。需要：`subagent run_in_background` 异步 spawn → 返回 agentId → `subagent_query` 查状态/结果 → `subagent_stop` 停止。

## 关键决策

1. **异步 subagent = 进程内运行态（原则①豁免）**：`AsyncAgentRegistry`（agentId → 状态 + reply）进程死即灭、豁免进日志。对齐批 5 `BackgroundRegistry`（bash 后台）模式——同一类「异步任务 registry」，但任务类型是「子代理」非「child 进程」，故独立 registry 不泛化（bash/subagent 执行器差异大）。

2. **结果经查询回主**（对齐批 5 `task_output`）：后台完成后**只更新 registry，不 annotate `subagent/report`**——后台完成时主 EventLog 可能已跨 run 过时（旧实例 snapshot 的 seq 会撞新 run 已 append 的事件）。结果经 `subagent_query` 的 tool/result 进日志可回放。`subagent/start`（发起）仍落日志（发起即留痕）。**已知风险：异步结果不保证落日志**——LLM spawn 后若从不 query，结果只存 registry（进程死即灭），日志留悬空 `subagent/start`（发起有痕、结果无痕）。这是「进程内运行态豁免」的固有边界，不是 bug。

3. **subagent 加 `run_in_background` 参数**：true 时 spawn 异步返回 agentId（不 await）；false 走现有同步 await + `subagent/report`（start/report 成对语义不变）。

4. **`subagent_query`/`subagent_stop` 配套工具**：静态工具（访问单例 registry），**随 `enableSubagent` 装配（不进 `daluoTools`——producer 不在时是死工具）**。query 查状态 + reply（running=运行中 / 完成=reply / stopped/不存在=提示）；stop 标记 stopped。

5. **stop 真 abort**：标记 `stopped` + 触发 `AbortSignal`（贯穿 `AgentRunner.run` → request step → LLM `fetch` abort）——子代理 LLM 调用真被打断（非继续跑完）。abort 信号经 `AbortSignal.any` 与内部超时 controller 合并，外部 abort 传播 AbortError，request step catch 识别「被打断」→ 静默结束（不落错误事件、不触发 overflow/error 自愈）。**也贯穿工具执行**：`Tool.run(input, signal?)` 增可选 signal，tool-dispatch 从 `ctx.signal` 传入；bash 工具把 signal 透传给 `execFile`（stop 打断长 bash 如 npm install，不再等工具跑完）。

6. **主动引导**：subagent 工具标 `capability: 'subagent'`，request-step 装配 `SUBAGENT_PROMPT`（并行探索用 subagent + 长任务用 run_in_background 异步 + 续写用 subagent_send）——否则 LLM 不会主动想起异步（同步会阻塞，对齐批 5 bash run_in_background 的引导教训）。`subagent_query`/`subagent_stop`/`subagent_send` 随 `enableSubagent` 装配（不进 daluoTools——producer 不在时会是死工具）。

7. **resume 续写（subagent_send）**：给异步子代理发消息续跑——子代理 session 持久（`SUBAGENTS_DIR` 可寻址 logFile，非 mkdtemp 临时）。**两态语义**：
   - **已完成**：同 logFile 再 `runSubagent`（restore 已有 session + append user + 继续，上下文保留），同步 await 返回续跑 reply。
   - **运行中**：消息**入队消息邮箱**（registry `send`），子代理 `request step` 每轮 request 前 `takeMessage` 取一条 → append 为 `message/user`（下一轮 request 看到新指令，中途改方向/补充）。异步投递不阻塞主代理；子代理在「下一轮 request」软实时看到（不打断 LLM fetch 中的当前轮）。
   - 结果经 subagent_send 的 tool/result 进日志（已完成）或 subagent_query（运行中）。logFile 进程内持久（进程死即灭由 OS 清理）。

## 契约影响

**无新 SessionEvent**——异步 subagent 复用 `subagent/start`（发起）+ 查询 tool/result（结果）；registry 豁免进日志（进程内运行态）。

## Testing 判据

spawn 异步返回 agentId（不阻塞）；query 运行中 / 完成 + reply；stop 标记 stopped；registry 豁免（日志只有 subagent/start + tool/result，无异步任务专属事件）。
**+8（2026-09-22，G5-04）**：并发上限与槽位规则——见下节「演进」的判据清单。

## Out of Scope

异步结果自动 annotate `subagent/report`（seq 撞风险，走查询）；wait 阻塞 / 完成即推送通知（codex `wait_agent` 的「等完成再继续」、dsh `sendMessage` 推回）；子代理并发上限。
> **修订（2026-09-22，G5-04）**：「子代理并发上限」**已落地**（见下节），从本清单移出。
> 余下两条（自动 annotate report / wait 通知）仍不做，理由不变。

## 演进：后台子代理**并发上限与槽位规则**（2026-09-22，G5-04）

> 原状「Out of Scope」；触发条件是路线图工作流④ 第一批（并行/交付）——「让并行真正能交付，
> 而不是多一层不确定性」。上游口径见 `.scratch/agent-gap-research/C-competitors.md:51,918`。

**缺陷对象**（本笔亲读）：`AsyncAgentRegistry.spawn()` **没有任何上限**——`subagent(run_in_background)`
一次返回就撒手，模型可以一口气起几十个后台子代理，每个都在跑 LLM 请求 + 写自己的 JSONL ⇒
并发槽 / 身份与速率上限 / 磁盘一起炸，而且**没有人看得见**（`task_list` 能查，但没人会去数）。

**做法**：
1. **默认 20**（`DEFAULT_MAX_CONCURRENT_SUBAGENTS`，对齐 claudecode 的「同一会话 20 个并发」）；
   `DALUO_MAX_CONCURRENT_SUBAGENTS` 可改；构造参数可显式注入（判据用）。
2. **超限 fail loud**：`SubagentLimitError`（具名）+ **文案只有一处来源**（`capacityError()`）——
   工具层据此转成人话 `{kind:'error'}`（工具错误是**结果**不是崩溃），文案里点明两条自救路
   （`subagent_stop` 停掉不再需要的 / `task_list task=subagent:<id>` 等它完成）。
3. **槽位只由 `running` 占**（`runningCount()`）：终态（completed/failed/stopped）**自动释放**。
4. **工具层在 annotate 之前预检**：超限时不能留下「一条 `subagent/start` 却没有对应任务」的**半截状态**
   ——审计面与运行态必须对得上（有判据钉这条顺序：把预检挪到 annotate 之后 ⇒ 判据红）。
5. **只约束后台**：前台子代理是内联跑的、不经过本 registry ⇒ 既不占槽也不受限（有判据钉）。

**与上游三句的逐条对号**（不照抄，写明差异）：

| 上游（claudecode 文档） | 本仓 |
|---|---|
| 默认同会话 20 并发、`CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` 可改 | ✅ 同形（20 + env） |
| 超限报 `Concurrent subagent limit reached` | ✅ 同形（具名错误 + 可行动文案） |
| `/subtask` 的会话内 fork **占槽但不被限** | **本仓无对等物**：我们没有「用户发起的会话内 fork」这条路径（前台子代理压根不经过 registry）⇒ **不做**；触发条件 = 真出现该路径 |
| resume 已完成子代理**不检查上限** | **本仓无 resume 那一路**（`TODO.md` 的 `G5-06`）⇒ 其对等物是「**终态释放槽位**」，已落并有判据 |

**异常值口径**（写在代码里，这里同步）：未设 / 空串 = 用默认；写了但**不是 ≥1 的整数**
（`abc` / `0` / `-3` / `2.5`）= **抛**，**不静默回落默认**——静默回落会让「我明明设了 2 怎么还在跑 20 个」
变成一个查不出来的谜（与 `tool-dispatch` 的「非法并发上限 fail loud」同款纪律）。

**未做（如实记）**：agent **team** 那边是另一套 registry（`team/service.ts`，
key 空间与 `SUBAGENTS_DIR` 绑定的原因见其注释），**没有**同款上限——它是另一个原语，
要不要同款闸属另一笔（`G5-21` 编排的并发闸）。

**判据（+8）**：
- `core/test/agent/async-agent.test.ts` 6 条：★默认 20（起满 20 → 第 21 个抛 `SubagentLimitError` +
  文案含 20/`subagent_stop`/`task_list`）/ 构造参数可注入 + 非法值抛 / ★env 可配 + 非数字抛 + 空串=默认 /
  ★**终态释放槽位** / stop 释放槽位 / ★文案只有一处来源（`capacityError()` 与抛出的是同一条）。
- `core/test/agent/async-subagent.test.ts` 2 条：★超限 → **error 结果**（不是抛）+ **不留半截任务**
  （`subagent/start` 只留第一个、registry 不新增）/ ★上限只约束后台（占满后前台照样跑且不占槽）。

**变异（5 条，退出码均 1；还原后两个源文件 `shasum -a 256` 与原始逐一一致）**：
- **M1** `capacityError()` 恒返回 `undefined`（= 没有上限）⇒ **5 红**；
- **M2** `runningCount()` 数**全部任务**（不只看 running）⇒ **2 红**（终态释放那两条）；
- **M3** env 非法值静默回落默认 ⇒ **1 红**；
- **M4** 工具层去掉预检（只剩 registry 抛）⇒ **1 红**（错从 `tool.run` 里逸出——即工具错误没变成结果）；
- **M5** 预检挪到 `annotate` **之后** ⇒ **1 红**（半截状态被抓）。

## 演进（2026-10-31）：`subagent_stop` 交出**部分产出**（P1-6，kimi-code `93137cad2`）

**缺陷对象**（本笔亲读）：`AsyncAgentRegistry.stop()` 只置 `stopped` + `abort()`，
`subagent_stop` 只回一句「已停止子代理 X」——子代理被打断前**已经产出的最后一轮回复**
（可能正是它花了十分钟调研出的结论）只留在子会话 JSONL 里，主代理看不到、用户以为白跑了。
上游 kimi-code 从子事件收集部分文本（按**码点**保留最近 32K），settle 前写入 output 并标
`[partial output] … incomplete and unverified`；stop 回执还带 output 路径与 resume 提示。

**落法**（比上游省事：daluo 的子会话本来就是持久 JSONL，不需要挂事件总线）：

1. **读子会话日志**（`agent/partial-output.ts`，`readPartialOutput(logFile, limit?)`）：
   `EventLog.restore` 后**逆序**找最后一条 `message/assistant`，拼接它的 text 块；
   按**码点**截取最近 `PARTIAL_OUTPUT_LIMIT`（32_000，对齐上游）——UTF-16 下标会劈开代理对，
   与 `tool-result-budget` 的同款纪律。**fail-safe + 不静默**：读不到 / 解析失败 ⇒ 停止动作本身照常成功（与 `compactSession` 的
   「摘要不成为新故障点」同一条），但**回执必须点名「部分产出不可用」+ 原因**——
   静默丢弃产出违反 `spec/corruption-policy.md` 的 Corrupt-Truth Loud；该读点在 `TRUTH_READ_PATHS` 有登记
   （末行残行由 `EventLog.restore` 截断并落修复账）。
2. **回执带来源与续跑路径**：停止成功且有部分产出时——正文 + 明确标注
   **「未完成、未经验证」** + 子会话日志路径 + `daluo chat --resume <logFile>` 提示。
   没有产出 / 非运行中 / 不存在 ⇒ **原有文案逐字不变**（可选信息不改变既有判据）。
3. **不新增父会话事件类型**：它经 `subagent_stop` 的 tool/result 落日志（可回放）——
   与「异步结果经查询回主」同一个选择（决策 2），不为它发明 `subagent/partial`。

**为什么必须带「未完成、未经验证」**：部分产出是**被打断时**的最后一次模型自述，没有经过子代理的
收尾自检、也没有 `subagent/report` 的语义——把它当最终答复复用会直接踩产品自己的
「完成判据」红线。标注是**契约的一部分**，不是文案润色。

**判据**（`core/test/agent/async-subagent.test.ts` +6）：
- ★ 停止后回执含部分产出正文 + 「未完成、未经验证」标注 + 子会话日志路径与 resume 提示；
- ★ 子会话没有 assistant 文本 / 日志读不到 ⇒ 只回「已停止」，**不编造**标注（不出现假的部分产出）；
- ★ 超长（> 32_000 码点）⇒ 只保留**最近** 32_000 码点，且**不劈开代理对**（无孤立 surrogate）+ 截断提示；
- 恰好 32_000 码点 ⇒ 不截断、不提示；
- ★ 子会话日志**损坏**（残行）⇒ 停止照常成功、只回「已停止」（fail-safe，不编造产出）；
- 非运行中 / 不存在 ⇒ 原位文案逐字不变。

**变异**（写进实现 commit）：①不读部分产出（回执只有「已停止」）⇒ 2 红；②按 UTF-16 截断 ⇒
代理对那条红；③读日志失败不兜底（异常逸出工具）⇒ 那条红。
