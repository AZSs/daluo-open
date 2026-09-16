# 目标的分操作面（goal-ops）

> 状态：**proposed（2026-09-15）**。`TODO.md` 里程碑 **M2-10b**（原 M2-10 的另一半）。

## Problem Statement

daluo 的 goal 是**单工具 operation 判别**（`agent/tools/goal.ts` 的 `get/create/update`），
而 dsh 侧是 **6 个 `@Remote`**（`packages/goal/goal/src/index.ts:276,328,351,363,390,432`：
`get/edit/pause/resume/complete/clear`）。缺的不是「工具数」，是**宿主/UI 按操作调用的面**：
UI 要「改目标」「标完成」「清掉」各自一个动作，而不是自己拼 `{operation:'update', status:…}`。

## Solution

### 决策 1：分操作面在**宿主侧**（core 助手），模型面**仍是单工具**

`packages/core/src/session/goal-ops.ts`：`getGoal` / `createGoal` / `editGoal` / `setGoalStatus` /
`completeGoal` / `blockGoal` / `clearGoal`——唯一校验源（落盘前先拒），CLI/HTTP/MCP 都是薄壳。

**为什么模型面不跟着拆成 6 个工具**：dsh 那 6 个是给宿主/UI 的 RPC，不是「给模型加 6 个工具」的理由——
工具越少，模型的选择越稳（本仓已有同款判断：`tool-registry` 的收窄面）。两面共用同一份状态与校验。

### 决策 2：**不接 `pause` / `resume`**（如实记，不假装对齐）

dsh 的语义是 "Pause an active goal and **disarm automatic continuation**" / "**arm** a stopped goal …
while its round budget still has capacity"（`:328`/`:351`）——它们是 dsh **轮次驱动器**的开关。
daluo 的 goal **刻意不是驱动器**（`tools/goal.ts` 头注：「不跑 round-driver/CAS（不推翻 A2）」），
**只搬动词而没有那个机制就是空壳**（`spec/roadmap.md:18`/`CLAUDE.md:12` 的红线）。
「显式说明不再推进」已由 `blocked` 承载，且完成门认它（判据 8）。

### 决策 3：`clear` 用**墓碑事件**（dsh 同语义）

`goal/cleared { goalId }`——对齐 dsh "Clear the current goal while **retaining a durable tombstone
and history**"（`:426`）。`goal/set` 是 upsert，表达不了「不再有目标」，故另立一个事件；
fold 只在与**当前** `goalId` 一致时置空（**不静默清错目标**；写入侧由 `clearGoal` 先拒）。

`editGoal` 只改 `objective`/`criteria`、**不动状态**（对齐 dsh `edit` 的
"Edit objective and/or round cap **without changing phase**"，`:322`）。

## Testing Decisions

1. `createGoal` → 目标在（`active`）；**再 create → 抛**（唯一目标；改内容用 `editGoal`，重立先 `clearGoal`）。
2. `editGoal` 改内容/判据 → **状态不变**；两者都不给 → 抛；无目标 → 抛。
3. `setGoalStatus`：`completed`/`blocked` 生效；**同状态幂等**（不写冗余事件）。
4. `clearGoal` → `getGoal` 变 `undefined`，且**墓碑在日志里**（`goal/cleared`）+ 历史 `goal/set` 仍在。
5. `clearGoal` 无目标 → 抛（不写空墓碑）。
6. **fold 的防错**：手写一条 `goalId` 与当前目标**不一致**的 `goal/cleared` → **状态不动**（不静默清错目标）。
7. 空 `objective` → 抛（未落盘）。
8. **完成门的语义（这条是动 status 的风险面）**：`goalUnconfirmed` —— `active` → 要求显式表态；
   `completed` / `blocked` → 不要求；**`clearGoal` 之后 → 不要求**（没有目标）。

**变异记录**（断言式：命中恰好 1 次 + 还原核 md5 + 前后基线）：
① `clearGoal` 不校验有无目标 → 判据 5 红；② fold 不比对 `goalId` → 判据 6 红；
③ `editGoal` 顺带把状态改成 `active` → 判据 2 红；④ `setGoalStatus` 不做幂等 → 判据 3 红。

## Out of Scope（本文不排，附理由）

1. **`pause`/`resume`**：见决策 2（没有可 arm 的机制）。
2. **HTTP 端点**（`POST /goal` 等）：与 UI 批次同做（M1-2/M1-3/M2-1 同款结论）。
3. **目标的分步驱动 / round cap**：那是 dsh 驱动器那一层，daluo 的 A2 决策明确不引入。
4. **多目标**：会话目标唯一（既有契约，`spec/goal.md`）。
