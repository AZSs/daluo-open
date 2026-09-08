# 02 · edit 工具实现（A1a，按 01 语义选型）

Type: task
Status: resolved
Blocked by: 01

## Question

按 01 定的 edit 语义选型，实现改代码工具（edit / 可能 apply_patch）。深度锚点（roadmap A1a）：agent 能对真实代码库做**结构化局部修改**（非整写覆盖），diff 表达、改后可验证。

需实现：
- edit 工具（find→replace，按 01 选型确定形态）
- 工具循环里改代码 → 读回验证 → 失败可重试（LLM 看错改）
- 与 write_file 边界清晰（整写 vs 局部 edit 场景分工）
- dispatch schema 校验 + policy（路径 cwd 内）+ sandbox 兼容（新工具进 daluoTools）

完成判据：单测（edit 正确替换/缺 find 串 error/多 edit）+ 在真实小代码文件上改成功。
自审：subagent 对照 dsh/sirius edit 语义审——是否真结构化修改非「简化整写覆盖伪装成 edit」。

## Answer

edit 工具实现完成（spec/edit-tool.md accepted）：
- `edit(path, old_string, new_string, replace_all?)`：old_string 唯一（0 次 not found / >1 次 ambiguous / replace_all 全换）；纯函数工具。
- **read-first 只读门**（dispatch 层）：StepContext 加 `readSet`；executeCall 里 read_file 成功记 path、edit 检查 path ∈ readSet 否则 error「需先 read_file」（不调工具）。
- readSet 单 AgentRunner.run 内 tool 循环共享，跨 run 重新 read（防过期，比跨 run 保留更安全）。
- daluoTools 注册 edit；edit 5 单测 + read-first 门 2 集成用例全绿；typecheck 0 错。
- 完成判据满足（真实临时文件替换成功 + 门拦截/放行验证）。
- A1a 完成，解锁 ticket 04（真实闭环仍需 03 grep/glob）。
