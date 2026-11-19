# 超时开枪次序（timeout ladder）

> 状态：**已落**（`P0-03` 四件套的第四件，`920e604`；对齐 tianshu `agent/timeout-ladder.ts:25`，
> 见 `.scratch/agent-gap-research/E-tianshu-source-map.md` §3#3）。

## Problem Statement

内层与外层各有超时，但**没有人校验次序**。两种真实形态：

1. **外层早于内层开枪** ⇒ 内层那条*可诊断*的错误（`LlmTimeoutError` / 退出码）被换成笼统的
   「没进展」，并且**部分产出被丢**。上游事故原话：外层（tool pipeline）必须**严格晚于**内层
   （worker-session budget），否则 `delegate` 工具调用被 reject、partial 输出全部丢失。
2. **内外层等值** ⇒ 谁先开枪是**竞态**。本仓实测到过：新增的停顿看门狗默认阈值 120s 与
   `LLM_FIRST_BYTE_TIMEOUT_MS = 120s` **完全相等**（同一毫秒两枪齐发）。

## 决策

- **按链校验**（`TimeoutChain`），不是一条扁平数组。**为什么**：扁平会把**兄弟层**当嵌套层——
   本笔当场踩到：`BASH_DEFAULT_TIMEOUT_MS` 与 `LLM_FIRST_BYTE_TIMEOUT_MS` **都是 120s**，
   但它们从不相嵌套（一个是命令、一个是模型请求，在不同步骤里）。分链后只比**同一链内**的相邻层。
- **声明方向是契约**：每条链**从内到外**（`layers[0]` 最内）。方向写错会被判违规——
   把「我以为的层级」写错也当场报出来，而不是静默通过。
- **严格晚于 + grace**：外层 ≥ 内层 + grace（缺省 `DEFAULT_GRACE_MS = 30_000`，对齐上游
   `WORKER_EXIT_GRACE_MS`）。**等值算违规**（那就是竞态）；**边界取等号算合规**（≥）。
- **只比相邻层**：相邻合规 ⇒ 全序合规（传递性）。
- **`outerFloorMs` 负责「抬」**：外层阈值 = `max(内层) + grace`。用它把外层**抬**到合规位置，
   而不是让每个装配方自己记得加 grace（那就是下次漏掉的地方）。
- **非法值 fail loud**：层毫秒数非正、grace 非有限值一律抛（不静默夹取）。
- **`assertTimeoutLadder` 供装配期用**：把**全部**违规一次列出来（不是报第一条就停）。

## 与阈值推导的关系

看门狗是**外层**，它包着子代理里真正会先开枪的那几层：
`[LLM 流式 idle 90s, LLM 首字节 120s, bash 命令超时 120s]`。
所以 `deriveStallThreshold` 收 `innerTimeoutsMs` 并把结果**抬到** `max(内层) + grace`
（见 `spec/stall-watchdog.md` 的同名小节）：小任务从「120s == 内层」抬到 630s，
大任务本就更大时也仍要过这道闸（**不因为「公式够大」就跳过阶梯校验**）。

**同一份数字**：内层那三层取常量（`LLM_STREAM_IDLE_MS` / `LLM_FIRST_BYTE_TIMEOUT_MS` /
`BASH_DEFAULT_TIMEOUT_MS`），不各写一份。

## Testing Decisions

**8 条判据**（`core/test/agent/timeout-ladder.test.ts`）：

| # | 判据 | 要的性质 |
|---|---|---|
| 1 | ★ 等值也算违规（120s vs 120s）——**本仓实测到的那一例** | 「等值即竞态」 |
| 2 | ★ 外层早于内层 ⇒ 违规（说清谁抢先、差多少） | 形态① |
| 3 | ★ **grace 带**：外层只多 20s（< 30s grace）也算违规 | 严格晚于 + grace |
| 4 | ★ 合规阶梯不报；边界取等号算合规 | 不误杀 |
| 5 | ★ **兄弟层互不比较**（bash 120s 与 LLM 120s 各在一条链 ⇒ 无违规） | 分链的意义 |
| 6 | ★ `assertTimeoutLadder` 装配期 fail loud；单层链不报 | 装配期闸 |
| 7 | 非法输入 fail loud（层毫秒数非正 / grace 非有限值） | 不静默夹取 |
| 8 | ★ `outerFloorMs = max(内层) + grace`；空链 ⇒ 0；坏值当场拒 | 把外层抬到合规 |

另在 `stall-watchdog.test.ts` 有一条：★ 内层被抬进阈值（小任务 120s→630s；内层小则公式值生效；
不传内层 ⇒ 老行为），在 `subagent-stall.test.ts` 有一条 ★ 接线（内层 500ms + grace 0 ⇒ 文案里
出现「阶梯下限」与 500ms）。

**变异 5 条**（退出码均 1，除 M5 为**等价变异**；还原后四个源文件 `shasum -a 256` 与原始一致）：

| 变异 | 结果 |
|---|---|
| M1 放宽成「外层只要更大就行」（丢掉 grace 带） | 首轮 **0 红** ⇒ 补了判据 3 之后 1 红 |
| M2 退回扁平（把兄弟层当嵌套层） | 1 红（判据 5） |
| M3 阶梯下限不参与推导 | 1 红 |
| M4 工具侧不传内层 | 1 红（接线判据） |
| M5 工具侧内层改成**抄字面量** `120_000` | **0 红——等价变异**（今天两者相等），如实记 |

**如实记的两处**：
- **M1 首轮 0 红**：当时的判据只覆盖「等值」与「外层更小」，**漏了 grace 带**（外层更大但不足 grace）
  ——补判据 3 之后才红。这是「判据看着有、其实没打到改动上」的又一例。
- **M5 是等价变异**：本片无法用判据区分「引用常量」与「抄同一个数字」——要治得上**结构性守卫**
  （剥注释扫字面量一类），本片不做；触发条件 = 这三个常量真被改过而某处没跟着改。

**验证**：`npm run check` 退出码 **0**，全量 **3259 passed / 7 skipped**（本笔 +10：本文件 8 条 + 阈值推导侧 1 条 + 接线 1 条）。

## 接线更正：装配期校验接在 turn 心跳（issue #66，2026-11-19）

`assertTimeoutLadder` 此前**生产零调用**（只活在测试里），与本文「供装配期用」的声明不符。
现在 `AgentRunner` 装配 turn 心跳时校验 `[silent（内层）, hardStall（最外层）]` 这条真实嵌套链：
配置把 hardStall 写到离 silent 不足 grace（默认 30s）时，**装配期 fail loud**，不等线上超时才暴露。
判据：`runner.test.ts` 心跳一组（违规配置 ⇒ run rejects「超时开枪次序违规」；合规配置照常跑）。
grace 缺省 30s；`RunInput.turnHeartbeat.graceMs` 是**判据用小阈值的注入缝**（生产别传）。
