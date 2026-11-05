# goal：会话目标（工具对齐批次 4）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh & sirius-base get/create/update_goal。契约演进加入 `goal/set` 事件。

## Problem Statement

agent 需要一个「会话目标」的显式记录（回答「为什么做」），区别于 todo 的步骤清单（「怎么做」）。

## 关键决策

1. **goal/set 必须进事件日志**（`goal/set {goalId,objective,status,criteria?}` → `state.goal` upsert 覆盖）：同比 todo/planMode 理由。
2. **单工具 operation 判别**（get/create/update，沿用 lsp 工具先例）。
3. **不推翻 A2**：A2 否掉的是 goal 驱动的循环/round-driver（重型状态机 + CAS + goal 事件）；本 goal 定位为 (a) 投影存档 (b) 动态 context 提醒（kind `goal`）。目标**只由模型/用户建立**（2026-09-16 起 harness 不再从 prompt 代建，见演进7）。
   - **演进（2026-09-12，A2b 显式完成契约）**：新增 `completion-guard` step 读 `state.goal.status` 改控制流——目标活跃时 request 的文本出口不再等于完成（有界回归 request，直到显式 `completed`/`blocked`）。这**不恢复** A2 否掉的 round-driver/CAS/goal 事件状态机（均未引入），只加「完成必须是显式动作」的最小契约。见 `spec/a2-plan-goal.md` A2b 节。
4. **语义边界**：goal = 一个会话目标（唯一，为什么做）；todo = 有序步骤清单（多条，怎么做）。
5. **主动引导**：goal 工具标 `capability: 'goal'`，request-step 装配 `GOAL_PROMPT`（引导 agent「开工前若目标明确先 goal create」）——区别于被动动态 context 提醒（`state.goal` 存在时才提醒「当前目标」）。二者互补：主动引导让工具被用起来，被动提醒让目标跨轮不丢。
   - **改判（2026-09-16，`spec/a2-plan-goal.md` 演进7）**：**工具与这条指引都随「目标模式」注册/注入**——
     模式缺省关（用户显式开启：网页 `ui.goalMode=on` / `DALUO_GOAL=1` / `RunInput.requireGoalCompletion: true`）。
     关着时工具面与系统提示里一个字都不提目标：普通问答不该被工具描述与行为指引推着去建目标。

### 演进（2026-11-05）：`paused` 状态（用户挂起）

用户明确要求「暂停 / 恢复」（Web 模块 18）。`Goal.status` 枚举扩为
`active | paused | completed | blocked`：
- `paused` = **用户**主动挂起目标（不是 dsh 轮次驱动器的 arm/disarm——daluo 的 goal 不是驱动器）：
  目标在投影里仍可见，但 `completion-guard` 只认 `active`，暂停期间不再要求「完成必须显式表态」；
- 恢复写回 `active`（同一 `goalId`）；与 `blocked` 的区别：blocked 是「声明不再推进」的终态，
  paused 是「暂时搁置、随时恢复」；
- **模型面的 `goal` 工具仍只接受 active/completed/blocked**——暂停/恢复是用户动作
  （`spec/goal-ops.md` 决策 2 演进）。

## 契约影响

`goal/set` 事件（schema + fold `state.goal` + spec/session-event.md + 测试同 commit）。

## Testing 判据

create→get→update 状态流转；update 未设目标 error；非法 operation/status error；get 回显含 criteria；跨轮 goal 持久化。

## Out of Scope

goal 驱动的**自动续跑/round-driver/CAS/跨目标状态机**（A2 保持；注意 `completion-guard` 不是 round-driver——它只在文本出口做一次有界回归，不主动发起轮次）；多目标并行（v1 单目标）。
