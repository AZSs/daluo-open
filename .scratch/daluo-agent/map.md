# 地图：daluo 阶段 A——agent 执行深度（daluo-agent）

## Destination

让 daluo agent 从「应答器」变「执行器」——能自主完成一个编程任务（改真实代码库、目标驱动多步执行、派子代理并行）。roadmap 阶段 A（spec/roadmap.md）。到达「A1-A4 全部能力到锚点场景、agent 能自主完成一次真实代码任务」即止；产品壳（CLI/TUI）是阶段 B 另一张图。

## Notes

- **domain**：从"会话链路完整的内核"长出 agent 执行能力。核心张力 = 别把「能跑一次会话」误当「能自主完成编程任务」——每个能力到深度锚点才算数（roadmap 防糊弄三件套：锚点/判据/自审）。
- **防偷懒简化是头等关注**（用户明确）：sirius 主仓 912 commit 半成品是活标本。每个 ticket resolve 后必须开独立 subagent 自审「还差的语义」，对照 dsh 真实语义。宁缺毋滥，不铺空壳。
- **参考（锚点非基座）**：sirius-base `packages/sdk/src/tool/`（edit/apply-patch/glob/grep/multiedit——真实改代码工具语义）、dsh（工具 runtime、goal 投影）。只对齐能力语义，不复刻。
- **skill**：resolve 决策 ticket 用 grilling + domain-modeling；能力实现按 roadmap「spec 先行 + tdd + 独立自审」。
- **本地 tracker**：map = 本文件；child = `issues/NN-<slug>.md`；`Type:`/`Status:` 行；`Blocked by:` 行；frontier = 无未 resolved 阻塞且未 claim 的最小号。
- 语言：中文。

## Decisions so far

<!-- 每个 resolved ticket 一行（gist + link） -->

- [edit 工具语义选型](issues/01-edit-tool-semantics.md)：edit = 简单精确替换（old_string 唯一 + replace_all）、read-first 强制、edit 只管改（view 归 read_file）；多文件批量用多次顺序 edit，不引入 multiedit/apply_patch。对齐 sirius edit.ts / Claude Code 思路。
- [edit 工具实现](issues/02-edit-tool.md)：A1a 完成（spec/edit-tool.md accepted）——edit 工具 + read-first 只读门（dispatch readSet：read_file 记、edit 检查）+ daluoTools 注册；7 用例全绿。frontier = 03（grep/glob）。
- [grep/glob 工具实现](issues/03-grep-glob.md)：A1b 完成（spec/grep-glob.md accepted）——ripgrep 子进程 grep（结构化 match）/glob（文件列表），忽略 node_modules/.git（`!**/node_modules/**` 递归）；4 用例全绿 + 真实冒烟。frontier = 04（A1c 真实代码库闭环，前置 03 已解）。
- [真实代码库闭环](issues/04-real-repo-loop.md)：**A1 唯一验收通过**——agent 自主修复真实 bug（grep/read→edit→bash test，3 passed 0 failed，5 工具调用全真）。**A1 工具广度完整（A1a/b/c）**。阶段 A 的 A1 毕业 → 下一 frontier 是 A2（plan）决策（当前在 Not-yet-specified fog，待规划）。

## Not yet specified

<!-- fog：frontier 推进后逐渐 graduate -->

- **A2 plan 任务规划**：**层1 已落地**（spec/a2-plan-goal.md）——request-step `AGENT_SYSTEM_PROMPT` 让 agent 无引导时自主运行项目真实测试（探测三阶段：无指引=心算假完成 → 基础=自编轻验证 → 增强=跑真实 test.mjs 验证，达成锚点）。**层2 评估完成：不需要显式机制**（真实功能任务验证——agent 自主实现 divide 使测试过；hack 边界记录——测试应断言实现质量防钻空）。textLoop 自愈随 A2 多步执行获真实触发源（待接入）。
- **A3 子代理并行**：契约加 subagent descriptor + 报告事件；子代理是否独立 AgentRunner/session；主代理 fork 决策点。大架构决策，A2 后毕业。
- **A4 记忆**：显式项目知识（非聊天历史——EventLog 已有）；存哪/怎么检索/跨会话如何引用。依赖前面能力成型后更清晰。

## Out of scope

<!-- 超 destination 的工作：此处关闭，永不 graduate -->

- 阶段 B 产品壳（CLI 完整形态 / TUI / server）——另一张图。
- 阶段 C 生态（MCP / LSP / 跨平台沙箱 / ask-user）——roadmap 已列，非本图。
- desktop / vscode-extension（roadmap Out of Scope——对齐能力语义非壳数量）。
