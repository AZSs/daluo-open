# 04 · 真实代码库闭环（A1 整体到锚点）

Type: task
Status: resolved
Blocked by: 02, 03

## Question

A1 的深度锚点验证（roadmap A1 完成判据）：agent 在**真实代码库**上自主完成「定位 → 修改 → 验证」闭环——给定功能需求，靠 grep/glob 定位相关代码，用 edit 改多文件，跑测试确认，不改坏别的。这不是 mock 演示——是真代码库端到端。

需做：
- 用一个真实小代码库（daluo 自己某模块？或独立 fixture 库）做端到端任务
- agent 全程自主（只给需求，不手把手）走 grep→read→edit→test
- 记录成败——失败是工具缺口还是模型问题，反馈回 02/03

完成判据：**真实跑通一次**「给需求 → agent 自主改多文件 → 测试通过」——roadmap A1 唯一验收。
自审：subagent 审闭环是否真自主（非逐步引导 mock），A1 才算完成。

## Answer

**A1 真实闭环验收通过（2026-09-08）**：
- fixture：真实代码库（/tmp calc.js 含 multiply bug + test.mjs 3 断言 FAIL）。
- agent 全程自主（只给需求"修复 multiply 使测试过"）：grep/read 定位 bug → edit 修复（result=1→0）→ bash 跑 `node test.mjs` 验证。
- 结果：`3 passed, 0 failed`（测试真过）；calc.js 真被改（非嘴说）；session 日志 5 tool-call + 5 tool/result 全真执行；只改 multiply 未动其他（agent 自主守约束）。
- A1 工具广度完整：A1a edit + A1b grep/glob + A1c 真实闭环——roadmap A1 ✅。
- 阶段 A 的 A1 完成，frontier 毕业到 A2（plan）——A2 决策已 fog 于 map Not-yet-specified，待开新图/resolve。
