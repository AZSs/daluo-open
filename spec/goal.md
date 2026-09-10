# goal：会话目标（工具对齐批次 4）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 dsh & sirius-base get/create/update_goal。契约演进加入 `goal/set` 事件。

## Problem Statement

agent 需要一个「会话目标」的显式记录（回答「为什么做」），区别于 todo 的步骤清单（「怎么做」）。

## 关键决策

1. **goal/set 必须进事件日志**（`goal/set {goalId,objective,status,criteria?}` → `state.goal` upsert 覆盖）：同比 todo/planMode 理由。
2. **单工具 operation 判别**（get/create/update，沿用 lsp 工具先例）。
3. **不推翻 A2**：A2 否掉的是 goal 驱动的循环/round-driver；本 goal 仅 (a) 投影存档 (b) 动态 context 提醒（kind `goal`），**无任何 step 读它改控制流**。
4. **语义边界**：goal = 一个会话目标（唯一，为什么做）；todo = 有序步骤清单（多条，怎么做）。
5. **主动引导**：goal 工具标 `capability: 'goal'`，request-step 装配 `GOAL_PROMPT`（引导 agent「开工前若目标明确先 goal create」）——区别于被动动态 context 提醒（`state.goal` 存在时才提醒「当前目标」）。二者互补：主动引导让工具被用起来，被动提醒让目标跨轮不丢。

## 契约影响

`goal/set` 事件（schema + fold `state.goal` + spec/session-event.md + 测试同 commit）。

## Testing 判据

create→get→update 状态流转；update 未设目标 error；非法 operation/status error；get 回显含 criteria；跨轮 goal 持久化。

## Out of Scope

goal 驱动的循环/round-driver/CAS（A2 保持）；多目标并行（v1 单目标）。
