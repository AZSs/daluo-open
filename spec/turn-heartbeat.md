# turn 心跳与硬顶

> 状态：**已落**（`P0-03` 四件套的第四件[^1]，`3913b8b`，`P0-03` 四件至此**齐**）。对齐 tianshu
> `agent/turn-heartbeat.ts:1-40`，见 `.scratch/agent-gap-research/E-tianshu-source-map.md` §3#5。
>
> [^1]: 四件套口径：静默判死阈值推导 / 看门狗续跑配额 / **本件（心跳硬顶）** / 超时开枪次序。
>   前三件在 `spec/stall-watchdog.md`，第四件在 `spec/timeout-ladder.md`。

## Problem Statement

上游点名的「**非协作 await 盲区**」：turn 边界那一段编排（上游：postTurn → compaction → prewarm
→ perception）**既不 tick 心跳、也不复检 abort signal**——卡在那里会让 UI 显示**过期的
「still working」并无视 Ctrl+C**。

**本仓的对应形态**（本笔亲读）：`runner.run` 主循环之后的**边界段**（目前是自动记忆提取）是一次
LLM 调用；它**拿到了 `input.signal`**（Ctrl+C 那半不缺），但**没有任何东西会发现它慢**——
用户看到的是一个「还在跑」的界面，而这一段的耗时只由 LLM 客户端自己的超时兜着
（那份超时是**内层**，见下）。

## 决策

- **两条阈值、两条轴**（不合并）：

  | 阈值 | 行为 | 为什么不合并 |
  |---|---|---|
  | `silentMs`（缺省 15s） | **只提示**（不改行为、不中止） | 慢不等于死；先让人看见，而不是直接开枪 |
  | `hardStallMs`（缺省 240s） | **硬顶，一次** → 调方中止该 turn | 中止是**动作**，重复发没有意义还会刷屏 |

- **定时器驱动**（本件的核心）：心跳**不依赖任何协作点**——判据里「一次 `tick` 都不给、只推进时钟」
  也照样先提示后硬顶。这正是「非协作 await 盲区」的治法：协作式心跳对这类 await 天然无效。
- **`tick()` 复位什么、不复位什么**：复位**静默计时**与**提示**（有进展 ⇒ 重新武装提示）；
  **不复位硬顶**——一次 turn 只一次（中止是单向动作）。两条都有判据。
- **`stop()` 幂等且此后一次都不回调**（run 结束/边界段结束就停；一个还在跑的定时器会在已结束的
  turn 上乱发中止）。
- **配置 fail loud**：`hardStallMs` 必须 **> `silentMs`**（否则两条轴没有意义）、非有限值/非正数一律抛。
- **与超时阶梯的关系**：硬顶是**最外层**（它要能把所有内层都等完）——装配时按
  `spec/timeout-ladder.md` 的 `checkTimeoutLadder` 校验（内层 + grace）。
- **缺省不装**：`RunInput.turnHeartbeat` 不给就完全走老行为（判据里有一条钉这个）。
- **回调只有一个来源**：`onSilent`/`onHardStall` 直接转发给装配方（提示怎么显示、要不要中止是调用方的事）。

## 接线（本仓消费方）

`runner.run` 把边界段抽成 `边界段(log, signal)` 并在**心跳看护下**执行：
- 需心跳时才建一条**自己的 controller**，与 `input.signal` 用 `AbortSignal.any` 合并
  ⇒ **Ctrl+C 与硬顶都算数**；
- `onHardStall` 转发给装配方**之后**再 `abort()`——硬顶是动作，不是通知；
- `finally` 里 `stop()`（边界段一结束就停，不留跑着的定时器）。

## Testing Decisions

**9 条判据**（`core/test/agent/turn-heartbeat.test.ts` 7 条 + `turn-heartbeat-wiring.test.ts` 2 条）：

| # | 判据 | 要的性质 |
|---|---|---|
| 1 | ★ **一次 tick 都不给**也照样先提示后硬顶 | 定时器驱动（本件的核心） |
| 2 | ★ 硬顶只触发一次（再久也只发一次） | 「一次」是纪律 |
| 3 | ★ 硬顶**不因 tick 重新武装**（来了进展也不再来一次） | 中止是单向动作 |
| 4 | ★ 提示有界：同一段静默只提示一次；`tick()` 后重新武装 | 不刷屏 + 有进展就重新武装 |
| 5 | ★ 一直有 tick ⇒ 既不提示也不硬顶 | 慢 ≠ 死 |
| 6 | ★ `stop()` 幂等、此后一次都不回调 | 不留幽灵中止 |
| 7 | ★ 配置 fail loud（`hardStallMs` ≤ `silentMs` / 非正 / NaN） | 不静默夹取 |
| 8 | ★ 接线：边界段卡住 ⇒ 硬顶把那次 await **真按停**（run 正常返回、提示 ≥1 次、硬顶恰 1 次）；不装心跳 ⇒ 老行为（只靠外部 signal） | 真路径 |

**变异 4 条 + 1 条如实记**（退出码均 1；还原后两个源文件 `shasum -a 256` 与原始一致）：

| 变异 | 结果 |
|---|---|
| M1 tick 把硬顶也重新武装 | 首轮 **0 红**（缺判据 3）⇒ 补判据后 1 红 |
| M2 退回「只在 tick 时判定」（非定时器驱动） | **4 红**（正是本件要治的盲区） |
| M3 把提示改成硬顶（`silentMs` 就中止） | **2 红** |
| M4 `stop()` 只清 handle、不停定时器 | 1 红 |
| M5 接线处 `onHardStall` 不 `abort()` | 1 红（判据超时——边界段永不返回） |

**如实记**：**M1 首轮 0 红**——「硬顶是否会被 tick 重新武装」当时没有判据
（`tick` 的语义只在注释里）；补了判据 3 并写明语义之后才红。

**验证**：`npm run check` 退出码 **0**，全量 **3268 passed / 7 skipped**（本笔 +9）。

## 诚实边界

- **只罩边界段**（`runner.run` 主循环之后那段 = 目前的自动记忆提取）。主循环内部各步
  （工具调用 / LLM 请求）由**各自的超时与停顿看门狗**兜（`spec/stall-watchdog.md`）——
  本件不重复罩它们。
- **消费面只到 core**：CLI/TUI **还没把 `onSilent` 显示出来**（`RunInput.turnHeartbeat` 需要装配方显式传；
  chat/tui 的接线是另一笔）。
- **`工作区/工具链` 侧还有一个已知的非协作 await**：`workspace/worktree.ts` 的 git 调用**没有超时**
  （`snapshot.ts` / `git-commit.ts` 都有，本笔未一并补）——它属「内层超时必须存在」那一类，
  已登记在 `TODO.md`（触发条件 = 下一次动 worktree 那一片）。
