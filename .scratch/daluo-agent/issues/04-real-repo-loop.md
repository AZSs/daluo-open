# 04 · 真实代码库闭环（A1 整体到锚点）

Type: task
Status: open
Blocked by: 02, 03

## Question

A1 的深度锚点验证（roadmap A1 完成判据）：agent 在**真实代码库**上自主完成「定位 → 修改 → 验证」闭环——给定功能需求，靠 grep/glob 定位相关代码，用 edit 改多文件，跑测试确认，不改坏别的。这不是 mock 演示——是真代码库端到端。

需做：
- 用一个真实小代码库（daluo 自己某模块？或独立 fixture 库）做端到端任务
- agent 全程自主（只给需求，不手把手）走 grep→read→edit→test
- 记录成败——失败是工具缺口还是模型问题，反馈回 02/03

完成判据：**真实跑通一次**「给需求 → agent 自主改多文件 → 测试通过」——roadmap A1 唯一验收。
自审：subagent 审闭环是否真自主（非逐步引导 mock），A1 才算完成。
