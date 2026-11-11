# session-replay.md 的演进记录（2026-11 从 `spec/session-replay.md` 迁出）

主文件只留**当前契约**；每次改动追加的「为什么这么改 / 实测读数 / 哪条判据变红」逐字保留在这里。

**这不是删除**：原文每一行要么原样留在主文件、要么原样出现在本文件。判据见
`.scratch/spec-slim/对账.ts`（标题逐条保留 + 逐行多重集对账，零豁免）。

读法：主文件那节只剩「标题 + 2 行指针」，在**本文件里搜那个标题**就落到原文。

---

## 演进


- **2026-10-10（本片）**：`replayFile` + `renderSession` 落地；`daluo ls` / `daluo usage` 由
  `EventLog.restore` 改走只读入口 —— **只读命令第一次真的不改文件**；「会话真相 = 事件日志」第一次有
  **真数据**的端到端验收（此前只在两条手写事件上验过）。

### 2026-10-23：`ignored` 变成**返回值**（「只读 ≠ 不报」此前只兑现了一半）

**前提更正（先取证再动手）**：`TODO.md` 那条（`G1-04` 自审 L5）写「`onIgnored` 全仓零接线」——
**不成立**。2026-10-13 第 9 批已把 `RunInput.onIgnored` 接到六个有用户当场看着的入口
（`run.ts:393` / `chat.ts:192` / `tui/session.ts:259` / `mcp-agent.ts:175` /
`server.ts:1333` / `log.ts:210` 的尾读）。实测覆盖率是 **6 / 47** 处 `EventLog.restore`
（`lifecycle.ts` 4 处、`server.ts` 另 16 处、`tui/tui.ts` 3 处、`session.ts` 4 处…全无）。
所以真实缺口不是「零接线」，而是「**汇总视图那一侧**没有任何出口」。

**问题**：边界那条写的是「torn tail / ignorable 仍要**看得见**，从『写盘 + 吞掉』变成『返回值里如实带出』」
——`truncated` 兑现了（`ls` / `usage` 都印 `[torn-tail]`），`ignored` 没：它**只有** `onIgnored`
回调这一个出口，而 `daluo ls` / `daluo usage` 是**没有"用户看着一行日志"这种通道**的汇总视图，
回调在那里无处可接。于是「日志比代码新」在汇总视图上不可见 —— `prompt/cache-break` 那类 `ignorable`
事件整条消失，`daluo usage` 上只表现为「这条会话没断过」，而 `jsonl.ts` 的注释还写着
「不给回调就等于静默丢，本仓不允许」。

**修法**：跳过的事实**默认收集进返回值**，回调降级为附加通道（41 处不必逐个补回调）。
- **收集点只有一个**：`loadEventsDetailed` 的返回值加 `ignored: IgnoredEventInfo[]`（顺手把回调处那 6 行
  对象字面量提成一个 `项`，净 0 行 —— `jsonl.ts` 正卡在预算 ceiling 上）。两处重复的 `ignored.push` 是
  同一概念的**第二份表达式**，不收拢的话以后加第三个读入口还得记得再写一遍。
- `EventLog.ignored` 与 `ReplayResult.ignored` 都是**透传**（`EventLog` 额外 `Object.freeze`，
  与 `deepFreeze(events)` 同一条「交出即只读」纪律）；两者**必填**，干净日志 = `[]`；
- 两个读侧出口印 `[ignored N: 类型]`（与 `[torn-tail]` / `[corrupt]` 并列，同一行）：
  `daluo usage` 的 `UsageReport.ignored` + `formatIgnored`（**标记文案单点定义**，`ls.ts` 复用它，
  不写第二份表达式）、`daluo ls` 的 `SessionMeta.ignored`。`UsageReport.ignored` 并进已有的
  `truncated` 分片（同族标记），不新开第 5 个声明合并块。

**为什么是「默认收集」而不是「注释要求调用方传」**：6/47 就是这么来的 —— 契约放在注释里、
违约没有任何信号，接不接全凭那个调用点有没有用户当场看着。放进返回值则「拿到 log / 拿到 replay
结果」就必然拿到它。

**判据**（core 2 + cli 2，各带正控）：
1. `forward-compat.test.ts` — ★ 不传 `onIgnored` ⇒ `log.ignored` 上仍有那条（干净日志 `[]`，正控）；
2. `replay.test.ts` — ★ 不传回调 ⇒ 返回值 `ignored` 里仍有那条（干净日志 `[]`，正控）；
3. `usage.test.ts` — ★ 输出含 `[ignored 1: telemetry/heartbeat]` 且账照算（`prompt 100` 正控）；
   干净日志**不含** `[ignored`（标记不许常驻）；
4. `ls.test.ts` — ★ `SessionMeta.ignored` 有明细 + 输出含同一标记；干净会话 `ignored === undefined`。

**变异（4/4 真红，一处变异同时打穿四条 —— 因为收集点只有一个）**：
① 去掉 `jsonl.ts` 的 `ignored.push(项)` ⇒ 上述 1–4 **全红**；
② 两个命令的 `{ ignored }` 字段去掉 ⇒ 3/4 红；
③ 字段保留但渲染改为 `''`（「有字段、读侧不印」的旧缺陷形态）⇒ 3/4 也红。

**未做（如实记）**：`readTailEvents` 仍只经 `onIgnored` 告知 —— 它当前**生产零调用点**（只有测试），
故不改签名；注释已写明「将来有生产调用点先改成返回 `{ events, ignored }`」。
那六个已接线的入口**不动**（它们要的是"当场提示"，不是汇总标记）。TODO 里那句「顺带修 `server.ts`
的『下标即 seq-1』密度假设」**前提已废**：`server.ts` 现在（`server.ts:1983/2314`）已一律走
`log.nextSeq()`，是 P0-6 那一轮就修掉的。

## 演进：**录制会话回放**夹具 + 所有权约定（`G10-10`，2026-10-13）


上游（dsh `test-support/session-snapshot` + `pnpm run test:snapshot`（真 profile 启动、**keyless 重放**）
+ `snapshots/AGENTS.md` 的**所有权约定**）要两件事。本仓**不引新框架**，落成：

### 决策 1：一份**冻结的真日志**当夹具（就是「录制」）

- 夹具：`packages/core/test/fixtures/session-recorded-v1.jsonl` —— 由 `scripts/record-session-fixture.ts`
  用**真 `AgentRunner` + 脚本化 LLM**（离线、**不要 key**）跑出来的**一次真会话**，含一轮真正的
  工具往返（read → write → 收尾），并且走的是 `env.cwd` 的真实装配路径。
- **为什么是「一次真跑的冻结件」而不是可复算的产物**：事件 `ts` 取自真实时钟
  （`new Date().toISOString()`）⇒ **重录必然得到不同字节**。所以夹具的价值就是**冻住一份老日志**。
- **固定工作区路径**（`/tmp/daluo-recorded-fixture`，不是 `mkdtemp`）：夹具会记下 workspace 路径与工具结果里的
  文件名，随机临时目录会让冻结件带上「谁在哪台机器上录的」这种噪音。

### 决策 2：判据钉三件事（`core/test/session/recorded-replay.test.ts`，4 条）

1. ★ **夹具没被顺手改**：sha256 前缀对得上；要重录就跑脚本并**显式更新常量**（顺手改夹具当场红）。
2. ★ **零迁移可读**：`EventLog.restore` 成功 + 事件序列与 `seq` 链逐条对得上（只读向前兼容的**真数据回归**）。
3. ★ **重放 ≡ 当时**：`foldToLlmMessages` 折出的请求与原会话一致 —— 角色序列、用户原话、**动态上下文块**
   （`context/injected` 折成的 user 侧消息）、两次工具调用的**原参数**、最终文本，且两次调用都有配对结果（请求合法）。
4. ★ **规范化重序列化 ≡ 磁盘正文**：`renderSession(replayFile(f).events)` 与磁盘去掉版本头后**逐字相同**
   （「重放没有在理解的过程中改写它」）。

### 决策 3：所有权约定（就近放，仓根不堆「快照大锅」）

- **夹具放读它的判据旁边**（`packages/core/test/fixtures/`），**owner = 读它的那条判据**；
  上游那句「顶层目录留给会话驱动用例、其他期望输出归 owner-local」在本仓的等价物就是这条**就近原则**。
- **重录姿势写进判据的注释里**（`node scripts/record-session-fixture.ts --write` → 更新 sha 常量 → 提交说明写清为什么重录）。
- 本仓**没有**共享的快照目录：期望类文件（`core/api-surface.json` / `protocol/surface.json` /
  `scripts/source-budget.json` 等）本来就**各在自己 owner 的包/脚本旁边**，且各自有对账判据 —— 不另立一套。

### 边界（如实记）

**不做「真 provider 的录制回放」**：那要先花一次真 key、并把 provider 的原始响应冻进仓；
本仓的 mock 是**手写的脚本化 LLM**（形状照真 provider）。这条判据的价值**不在**「复现某次线上回答」，
而在「**冻住一份真会话，证明将来的改动没有把老日志读坏/折坏**」。

**变异（真跑，两条全红）**：**M1** 改夹具一个字节 ⇒ **4 条全红**（sha / 零迁移 / 重放 / 对账都看得见）；
**M2** 让 `renderSession` 丢掉行校验和 ⇒ **对账那条红**。
