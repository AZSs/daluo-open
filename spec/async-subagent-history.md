# async-subagent.md 的演进记录（2026-11 从 `spec/async-subagent.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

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
