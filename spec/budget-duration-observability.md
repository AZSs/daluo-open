# 时长预算的可观测性：名字说清「预算」、停止回报耗时与超限、快到时预警

> 状态：**accepted（2026-12-02）**。来源：下游审查清单 #6——`maxDurationMs` 是**回合边界**判据，不是闹钟
> （`spec/budget.md` 决策 8：只在发下一轮请求之前检查，实测超限 +14.5%，工具密集任务要留 20–30% 余量）。
> 文档没问题，问题是**名字与输出对外部编排者的暗示是错的**：旋钮叫 `MAX_MINUTES`，停止时编排器拿不到实际耗时，
> 按字面设成硬超时就会出现「软停还没到就被外杀」。机检闸：`scripts/check-spec-scenarios.ts`。

## 要解决什么

编排器给沙箱设时长预算，今天只能看到三样：旋钮名（`DALUO_SESSION_MAX_MINUTES`，暗示硬上限）、run 结束后的
`reply` 文本里一句「已达运行预算」、以及 CLI 结构化输出里的 `budgetMs`。**走 HTTP 的编排器连 `budgetMs` 和
`stopReason` 都拿不到**（`/chat` 的 JSON 结果不带它们），也无从知道「已经用了八成」。

参考 Claude Code 源码（本机 checkout `src/main.tsx:2838-2839`）：上限只有 `maxTurns` / `maxBudgetUsd` 两种，
都按「数的是什么」命名，主循环里没有墙钟上限——不承诺一个做不到的精度。

## 决策

1. **旋钮新名 + 旧名别名**：`DALUO_SESSION_DURATION_BUDGET_MINUTES`（主会话）与 `DALUO_VERIFY_DURATION_BUDGET_MINUTES`
   （验证者）。旧名 `DALUO_SESSION_MAX_MINUTES` / `DALUO_VERIFY_MAX_MINUTES` **仍有效**；两个都设且值不同 ⇒ fail loud
   并点名两个旋钮。`RunBudget.maxDurationMs` 这个内部字段不改名（注释已写清是回合边界判据）。
2. **停止时回报事实**（`RunOutput`）：`elapsedMs`（实际墙钟，有预算状态就有）、`budgetOverrunMs`
   （只在 `budget-time` 停止且设了时长预算时出现，= `elapsedMs − budgetMs`）。`budgetMs`、`stopReason` 保持原语义。
3. **阈值预警**：预算守卫在回合边界检查时，若已用 ≥ 80%（`BUDGET_TIME_WARNING_RATIO`）且未超限，宿主回调
   `onBudgetWarning` 带 `limitMs / elapsedMs / remainingMs / threshold`。serve 把它广播成 `/live` 的一帧
   `{ budget: { kind: 'warning', … } }`；三个 CLI 入口（`run` / `chat` / TUI 两种模式）都接。不设时长预算 ⇒ 永不触发。
   **去重分两层**：守卫内一层（一个预算周期一次）、`runner.run` 一层（整次 run 一次）——queued 会让 `runInner` 递归、
   每个回合新建守卫，只靠内层会在一次 run 里报多次（2026-12-02 对抗审查实测 2 次）。
4. **HTTP 面**：`POST /chat`（非流式）的结果带 `stopReason?` / `turns?` / `elapsedMs?` / `budgetMs?` / `budgetOverrunMs?`
   （没发生的字段不出现）；`/live` 的 done 帧带 `stopReason?` / `elapsedMs?`。
5. **行为不变**：不打断正在跑的工具、检查点不变、`budget-time` 的判定不变——本片只改「看得见什么」。

## 用户故事

- 作为**给沙箱设时长预算的编排器**，我要**旋钮名说清它是回合边界预算、停止时拿到实际耗时与超限、快到时收到预警**，以便**不把外部硬超时设成等于预算而把任务外杀**。（优先级：P1）

**独立测试**：`packages/core/test/budget-duration.test.ts`（解析、输出字段、守卫 step 的纯函数判据）、
`packages/server/test/budget-observability.test.ts`（HTTP 结果与 `/live` 帧）、`packages/cli/test/budget-notice.test.ts`（CLI 提示行与接线）。

## 验收场景

- AC-1：假设设了 `DALUO_SESSION_DURATION_BUDGET_MINUTES=5`，当解析主会话预算，则 `maxDurationMs` 为 300000；当设的是旧名 `DALUO_SESSION_MAX_MINUTES=5`，则同样生效；当两个都设且值不同，则抛错并点名两个旋钮；当两个都设且值相同，则照常生效。
- AC-2：假设 run 因 `budget-time` 停止且设了时长预算，当组装 `RunOutput` 的预算字段，则带 `budgetMs`、`elapsedMs`（≥ `budgetMs`）与 `budgetOverrunMs`（等于 `elapsedMs − budgetMs`）。
- AC-3：假设 run 正常结束（不是预算停），当组装 `RunOutput` 的预算字段，则带 `elapsedMs` 与 `budgetMs`（若设了），不带 `budgetOverrunMs`。
- AC-4：假设 run 设了时长预算且在某个回合边界已用到 ≥ 80% 但未超限，当预算守卫检查，则宿主回调 `onBudgetWarning` 恰好触发一次，带 `limitMs`、`elapsedMs`、`remainingMs`、`threshold: 0.8`；之后的边界不再触发；当未设时长预算，则永不触发。
- AC-5：假设通过 HTTP 调 `POST /chat`（非流式），当 run 结束，则响应里有 `stopReason`、`turns`、`elapsedMs`（没发生的 `budgetMs` / `budgetOverrunMs` 不出现）；`/live` 的 done 帧带 `stopReason` 与 `elapsedMs`。
- AC-6：假设流式 run 触发了时长预警，当宿主是 serve，则 `/live` 广播一帧 `{ budget: { kind: 'warning', limitMs, elapsedMs, remainingMs, threshold } }`。
- AC-7：假设 `daluo run` 的 run 触发了时长预警，当宿主是 CLI，则 stderr 打一行提示，含已用 / 上限 / 剩余与「到点在回合边界停、不中途打断」。
- AC-8：假设设了 `DALUO_VERIFY_DURATION_BUDGET_MINUTES`，当解析验证者预算，则与旧名 `DALUO_VERIFY_MAX_MINUTES` 同效；当两者都设且值不同，则抛错并点名两个旋钮。
- AC-9：假设没有设任何时长预算，当 run 结束，则输出里没有 `budgetMs` / `budgetOverrunMs`（不写 0），`elapsedMs` 仍给出。
- AC-10：假设一次 run 里有 queued 续跑（两个回合各花一段墙钟），当 run 结束，则 `runElapsedMs` 是**整段**墙钟且显著大于最后一段的 `elapsedMs`（差值约等于前面回合的耗时）。
- AC-11：假设第一回合结束时预算已耗尽（`maxTurns` / `maxDurationMs` 任一命中）且队列里还有待发项，当 run 结束，则**不再开启新回合**（只发一次请求）、`stopReason` 如实为命中的那个预算原因、`reply` 说明为什么没继续；对照：预算充足时同样队列会续跑。
- AC-12：假设一次 run 跨 queued 两个回合、两个回合都在回合边界越过 80% 阈值，当 run 结束，则 `onBudgetWarning` 在**整次 run 里只触发一次**（每个预算周期各自一次的去重不够）。

## 边界情况

- **预警的精度与停止相同**：都发生在回合边界——工具密集的一回合里预警会「晚到」，与停止超限是同一个原因，不另造定时器。
- **一次 run 只预警一次**（跨 queued 回合也是）：重复提醒没有信息量；要更细的进度看 `/live` 的工具事件。
- **`elapsedMs` 是「最后一段」、`runElapsedMs` 才是整段**：queued 续跑时每段各有一份预算状态，`elapsedMs − budgetMs`
  只在同一段内成立；编排器算外部硬超时余量要看 `runElapsedMs`。
- **预算耗尽后不再开新回合**：queued 各计预算是既有语义（`spec/input-queue.md`），但「已经因为预算停了还接着跑一段」
  会让调用方看到「成功」，所以续跑前主动求值一次预算（不看 `state.stop`——无工具的单轮回复不经过守卫）。
- **`elapsedMs` 从预算状态起点算**：即本次 run 的起点，不含会话日志恢复的时间。

## 非目标（明确排除）

- **硬超时 / 中途打断**：本仓刻意不做（改了一半的文件会不一致）；外部硬超时请按决策 8 留 20–30% 余量。
- **可配置的预警阈值**：80% 是经验值，先不开旋钮；有第二个用例再议。
