# plan 模式（工具对齐批次 4）

> 状态：**accepted（已实现，typecheck 0 错 + 全量测试绿）**。参考 claudecode EnterPlanMode/ExitPlanMode、dsh & sirius-base plan/exit_plan_mode。契约演进加入 `plan/mode` 事件。

## Problem Statement

agent 面对复杂任务时，需要「先只读探索制定计划，用户/自身确认后再动手改」的两阶段工作流。需要一个 plan 模式：活跃时只读（不写文件不改代码），退出时提交计划。

## 关键决策

1. **plan/mode 必须进事件日志**（`plan/mode {active}` → `state.planMode`）：跨回合状态（「第1轮先出计划，第2轮批准」跨 run），同比 todo 理由（ctx 每 run 重建即丢；compaction 会擦「从 tool-call 反推」的路）。
2. **只读约束经决策点（非硬编码分支）**：`ToolPreExecution.mode`（dispatch 从 `log.state.planMode` 镜像）→ `policy` 的 plan 分支：只读工具放行、bash 仅 `SAFE_READONLY_PROGRAMS` 放行（余 ask）、其它有副作用工具 deny。**「只读」= 无外部世界副作用（不写文件/网络/进程）**——故仅 append 会话事件的元数据工具（goal/todo）也放行（在计划模式里照常产出 todo 步骤清单/目标），write/edit/multiedit/remember/subagent 仍 deny。**声明：护栏非安全边界**（bash 重定向等残余，真边界是沙箱/OS 权限）。
3. **工具对**：`enter_plan_mode` / `exit_plan_mode({plan})`（工厂注入 append plan/mode）。exit 直接退出返回 plan 文本（不做 askQuestion 审批——计划文本已在 tool-call input 可重放）。
4. **指引分两层**：主动引导走静态 system（`PLAN_PROMPT`，`capability: 'plan'` 装配——引导 agent「大改动先 enter_plan_mode」）；状态提醒走动态 context 块（kind `plan-mode`，`state.planMode` 活跃时才注入，不进静态 system——静态前缀字节稳定）。

## 契约影响

`plan/mode` 事件（schema + fold `state.planMode` + spec/session-event.md + 测试同 commit）。

## Testing 判据

enter→exit 投影翻转（含 exit 空 plan 默认文本）；plan 活跃时 write 被 deny（policy 挂载）、goal/todo 放行（会话元数据写非外部副作用）；跨轮 planMode 持久化。

## 演进：收敛压力（plan-guard，2026-09-14 真跑后加）

**问题（真跑复现，非推演）**：拿真需求在 `opencode`（6095 文件）上跑「只读探索 + 出计划」——
模型**第 3 轮就自主 `enter_plan_mode`**（护栏生效：写类调用 0 次尝试、0 次写入，方向也对：
ground truth 的 5 个关键文件命中 4 个），但**到 60 轮预算耗尽都没调用 `exit_plan_mode`**：
**一份计划都没提交**，60 轮里 assistant 文本产出 **0 段**。

**根因**：所有「该收尾了」的压力都装在**文本出口**（`completion-guard` 只在文本出口触发），
而纯 tool-call 循环**永远走不到文本出口**。这与 `f028d16` 修的「只调工具的 run，所有结束闸都够不着」
是**同一个根**，只是这次表现为「计划出不来」而非「run 崩掉」——它撞上的是轮次预算，而不是「你该交计划了」。

**决策：加 `plan-guard` step**（`session/scheduler/steps/plan-guard.ts`，装配位置
`tool-dispatch → repeat-guard → denial-guard → plan-guard → budget-guard`，每批工具结果看一次）：

- **计数从哪来**：`log.state.planMode` 为真时，数**最近一次 `plan/mode{active:true}` 之后的
  `message/assistant` 条数**（从事件日志推导，不新增状态；跨轮/续跑天然正确）。
- **两档提醒 + 封顶**（对齐 `denial-guard` 的既有形态）：`turns === 8` / `=== 14` 各注入一条
  `[system 纠正]`（点名「已 N 轮、仍未 exit_plan_mode，请立刻收敛提交计划」）；
  `turns >= 20` → `end`，`reason:'plan-unconverged'` → `stopReason:'plan-unconverged'` +
  终止说明写进返回文本（对齐 budget/denial/repeat 的优雅停语义）。
- **阈值理由（诚实标注：我们的选择，非抄来的数）**：事故形态是 **57 个 plan 轮不收敛**；
  20 轮 ≈ 40 次工具调用，仍允许充分探索，同时把「无边界探索」变成有界且可解释的停。
  Tianshu 的 `exploration-stall`（只读连续 12 提醒/15 硬拦，`src/agent/exploration-stall.ts`）是相邻参照，
  但它按「只读轮」计、与 plan 模式无关，故不照搬其数值。配置接缝：`createPlanGuardStep({ nudgeAt, planMaxTurns })`。
- **退出即重置**：`exit_plan_mode` 后 `planMode=false` → guard 直通（再次进入才重新计数）。
- **不强制退出**：guard 不替模型调 `exit_plan_mode`（计划必须由模型产出）；它只做「提醒 + 有界止损」。

**Testing 判据**：纯逻辑 `planTurnsSinceEnter`（无 plan/mode → 0；active 后计入；exit 后归零；再次 enter 重新计）；
step（plan 未激活 → 直通；8、14 各提醒一次且不重复；20 → `end` + `planStop`；非法阈值 fail loud）；
**E2E**：mock LLM 进 plan 后无限只读探索 → 提醒落盘 2 条、`stopReason='plan-unconverged'`、
返回文本含「未收敛」；**对照**：进 plan 后按时 exit → 无提醒、无 stopReason。

## Out of Scope

计划文件持久化（.daluo/plans/*.md）；计划编辑器/UI；用户侧权限模式切换（/plan 斜杠）；自动接受档位；TUI plan 模式呈现。
