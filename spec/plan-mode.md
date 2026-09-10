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

## Out of Scope

计划文件持久化（.daluo/plans/*.md）；计划编辑器/UI；用户侧权限模式切换（/plan 斜杠）；自动接受档位；TUI plan 模式呈现。
