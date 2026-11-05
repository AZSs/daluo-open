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

### 决策 2：`pause` / `resume` 用**用户挂起**语义（2026-11-05 用户裁定接入）

原决定「不接 pause/resume」已由用户明确要求推翻（Web 模块 18：「需要暂停和恢复」）。接入的是
**用户语义**，不是 dsh 的轮次驱动器 arm/disarm：

- `Goal.status` 增加 `paused`（唯一契约变更，`schema.ts` + `spec/session-event.md` 同改）；
- 暂停 = 写 `goal/set status='paused'`（同 goalId）：目标在投影里仍可见，但 `completion-guard`
  只认 `status==='active'`，所以暂停期间不再把「完成」退回请求；恢复写回 `active`；
- 与 `blocked` 的区别：`blocked` 是「声明不再推进」的终态（完成门也认它），`paused` 是
  「暂时搁置、随时恢复」；
- **模型面的 `goal` 工具仍只有 active/completed/blocked**——暂停/恢复是用户动作
  （避免模型自己把目标挂起绕过完成门）。

### 决策 3：`clear` 用**墓碑事件**（dsh 同语义）

`goal/cleared { goalId }`——对齐 dsh "Clear the current goal while **retaining a durable tombstone
and history**"（`:426`）。`goal/set` 是 upsert，表达不了「不再有目标」，故另立一个事件；
fold 只在与**当前** `goalId` 一致时置空（**不静默清错目标**；写入侧由 `clearGoal` 先拒）。

`editGoal` 只改 `objective`/`criteria`、**不动状态**（对齐 dsh `edit` 的
"Edit objective and/or round cap **without changing phase**"，`:322`）。

## Testing Decisions

1. `createGoal` → 目标在（`active`）；**再 create → 抛**（唯一目标；改内容用 `editGoal`，重立先 `clearGoal`）。
2. `editGoal` 改内容/判据 → **状态不变**；两者都不给 → 抛；无目标 → 抛。
3. `setGoalStatus`：`completed`/`blocked` 生效；**同状态幂等**（不写冗余事件）；
   `pauseGoal`/`resumeGoal` 写 `paused`/`active`，暂停期间 `goalUnconfirmed` 为 false、恢复后为 true。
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

1. **HTTP 端点**（`POST /goal`、`POST /plan-mode`）：**已落**（2026-11-05，Web 模块 18）——
   端点在 `packages/server/src/goal-routes.ts`，是 core 分操作面的薄壳（跑中 409）。
3. **目标的分步驱动 / round cap**：那是 dsh 驱动器那一层，daluo 的 A2 决策明确不引入。
4. **多目标**：会话目标唯一（既有契约，`spec/goal.md`）。
