# 01 · edit 工具语义选型（diff 表达锚点）

Type: grilling
Status: open
Blocked by:

## Question

daluo 要加改代码工具（roadmap A1a），核心决策是 **edit 的 diff 语义选型**——sirius-base 有 edit.ts（正则替换）、apply-patch.ts（统一 diff patch）、multiedit.ts（多文件批量）三种，选哪种作为 daluo 的锚点？（daluo 是自研，参考作锚点非复制）

关键取舍：
- **单点替换型**（str-replace：find 精确串 → replace）：简单、确定性、LLM 好生成；但大改动要多次调用、无 diff 视图。
- **统一 diff patch 型**（apply-patch：整文件 diff hunk）：一次大改、有完整 diff；但 LLM 生成 patch 易错（行号/上下文不匹配要重试）。
- **多文件批模型**（multiedit：一次多文件多 edit）：省往返但参数复杂、LLM 易错。

深度锚点（roadmap 判据）：「agent 能自主定位代码 → 改 → 验证」，非单文件玩具。edit 语义要支持真实代码库多文件改动 + 可验证（改完能跑）。

需定：
1. 单点替换 vs diff patch vs 混合（推荐：混合——单点替换为主 + 支持多 edit 批量，diff patch 作为后续增强？）
2. 改动的可验证性：edit 成功如何让 agent 确认（改后读/跑测试）
3. 与 write_file 重叠（整写 vs 局部 edit 边界）
