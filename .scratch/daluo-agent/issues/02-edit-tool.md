# 02 · edit 工具实现（A1a，按 01 语义选型）

Type: task
Status: open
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
