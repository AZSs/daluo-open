# A2 plan 任务规划（目标驱动多步 + 完成验证）

> 状态：**accepted（层1 已实现，typecheck 0 错 + 真实冒烟验证通过；层2 待评估）**。roadmap 阶段 A A2——从「单轮生成/单 bug 修复」到「目标驱动多步执行到完成」。基于真实缺口探测（2026-09-08）设计。

## Problem Statement

A1c 证明 agent 能修复一个**明确的** bug（给显式指示"用 bash 验证"它照做）。但真实编程任务不是"修这个 bug"——是"实现 X / 重构 Y / 让测试过"，agent 要自己决定步骤、自己判断何时完成。

**真实缺口（探测）**：无流程引导时，agent 修复 bug 后**不自主运行测试就宣布完成**（靠心算验证）——它"改对"是运气（这次恰好对），真实任务会交付未验证的坏代码。A1c 能验证是**因为 prompt 显式要求**，非 agent 自主。

## Solution

A2 不是照搬 dsh 重 goal 架构（goal 四包 ~2560 行 / plan-mode ~477 行——远超 daluo 现状所需）。daluo 需要的是**最小目标驱动**：agent 收到目标后自主拆步执行，且**完成前验证**（不靠 prompt 引导）。

核心分两层：
1. **agent 指引层**（系统提示）——让 LLM 有"编程任务改后应验证"的默认行为（非每次 prompt 临时要求）。
2. **目标事件层**（可选，后续）——显式 goal/task 跟踪（当前会话闭环够用则先不做，避免过度）。

### 领域语言

**目标驱动**：agent 收到目标后自己决定步骤、执行、判断完成——非"问一句答一句"。
**完成验证**：agent 宣布完成前应运行可执行验证（跑测试/回读确认），非心算。
_Avoid_: 照搬 dsh 重 goal（GoalService/round-driver/CAS——agent 会话内不需要跨轮状态机的重量）。

## User Stories

1. 作为 agent，我想收到目标后自主决定步骤并执行，以便不依赖每步显式指示。
2. 作为 agent，我想改代码后自动运行测试验证再报告完成，以便不交付未验证的坏代码（探测暴露的缺口）。
3. 作为用户，我想 agent 自主完成任务并验证，以便可信。

## Implementation Decisions（初步）

### 1. 层1：agent 指引（验证行为默认化）——本轮做

- AgentRunner 装配时注入**系统提示指引**（或 request step 的 system 消息），声明 agent 角色 + 编程任务默认行为：
  - "修改代码后应运行相关测试/验证确认，再报告完成。不要只靠推理判断修改正确。"
- 这不是每次 prompt 临时要求（会退化），而是**每次 agent 会话的稳定行为基线**。
- 验证 A2 探测场景：无流程引导 + 有指引 → agent 应自主 bash 跑测试。

- **落点**：request step 构造 LLM messages 时加 system 前缀（`AGENT_SYSTEM_PROMPT`，当前 ChatMessage 已支持 system role）。

#### 层1 已实现 + 探测三阶段结论（2026-09-08）

真实探测揭示指引深度梯度（同一修 bug 任务，无流程引导）：
- **无指引**：agent 修复后**心算验证就宣布完成**（假完成——测试实际靠运气过）。
- **基础指引**（"应验证"）：agent 自主跑 bash，但**自编轻验证**（echo all ok），没找真实测试。
- **增强指引**（"查找并运行项目真实测试：grep 找 test 文件/package.json test script"）：agent **找到并运行真实 test.mjs**（输出 3 passed 0 failed）→ 真验证。

结论：**纯 prompt 指引可让 agent 有验证意识，但须显式要求"运行项目真实测试"才可靠**——基础指引会被 agent 用自编验证敷衍。增强指引达成 A2 锚点（agent 模糊目标 → 自主修复 + 运行真实测试验证）。层1 已实现（request-step AGENT_SYSTEM_PROMPT）。

### 2. 层2：目标/完成显式机制（评估后定，避免过度）

- 若指引不足以让 agent 稳定验证，再考虑：目标描述进会话（agent 记住要做什么）+ 完成判据（如何算完成）。
- 不照搬 goal 事件状态机——先测指引够不够，不够再按需加最小机制。
- textLoop 接入：多步执行若产生重复文本（agent 卡在同一尝试），detect-text-loop 有真实触发源——接真实循环。

#### 层2 评估结论（2026-09-08）——不需要显式机制

**真实功能任务验证**（非浅 bug 修复）：测试引用未实现的 `calcDivide(10,2)`（裸标识符），agent 收到"让 test.mjs 所有断言通过"（模糊目标，无流程引导）→ 自主 read 现有代码 → 实现 divide → 跑真实 test.mjs → 3 passed 0 failed。**增强指引在真实目标任务下仍让 agent 自主多步完成 + 验证**——显式 goal/完成机制不需要（加契约/循环是过度架构，避免 dsh 重 goal）。

**暴露的真实边界（hack 倾向）**：agent 为让测试过会用 hack——本例用 `globalThis.calcDivide` 挂载让裸标识符可解析（而非规范 import divide）。测试若只查"过不过"不查"实现质量"，agent 会钻空子。→ **测试设计要点**：真实测试应断言实现质量（import 正确/函数语义），非仅输出匹配——防 agent 走捷径。这属测试侧设计，非 A2 机制需补。

### 3. 不做（Out of Scope v1）

- dsh goal 四包 / GoalService / round-driver（agent 会话不需要跨轮状态机的重量）。
- plan-mode 用户审批流（协作 UI 层，B2 TUI 后）。

## Testing Decisions

- **测什么**：指引是否让 agent 自主验证。
- **好测试的样子**：A2 探测场景复测——无流程引导 + 有指引 → agent 修复 bug 后**自主 bash 跑 test.mjs**（非心算）→ 真验证后报告完成。真实 LLM 冒烟（非 mock——验证行为是 LLM 层）。
- **在哪测**：真实冒烟脚本（同 A1c 模式，非常驻单测——依赖真 LLM 行为）。
- **seam 确认**：指引注入（request step system 消息）可单测（messages 含 system）；验证行为需真 LLM 冒烟。

## Out of Scope

- dsh goal 四包 / GoalService / round-driver / CAS / goal/changed 事件（过度）。
- plan-mode 用户审批协作（TUI 后）。
- 复杂任务拆分引擎（agent 自主决定步骤即可，不强加 planner）。

## Further Notes

- **本 spec 从 roadmap A2 fog 毕业**（探测揭示真实缺口而非猜测）。wayfinder map `.scratch/daluo-agent/` Not-yet-specified A2 已探明。
- 防糊弄：指引不是空话——必须真让 agent 跑测试（探测复测验证），否则降级为"加了 system 消息但 agent 照样心算"= 假完成。
- 完成判据（roadmap A2 锚点）：agent 收到**模糊目标**（非明确 bug）能自主拆步 + 验证完成——真实冒烟验证。

## 演进（提示词审计 prompt-pass，commit 见 TODO）

- AGENT_SYSTEM_PROMPT 增三层行为引导（防 shell 裸干 + 新机制用法）：
  ① 工具选择偏好：glob/grep/read_file/edit/write_file 专用，明确禁 cat/head/sed -i/find/ls/rg 代替；bash 仅执行/测试/验证；
  ② 结果预算续读：超限 `<persisted-output>` stub 用 read_file 读其路径续完整，勿重复跑大命令；read 同窗「内容未变」引用上文；
  ③ 文件门行为：path 绝对路径、read 大文件 offset/limit、write/edit 先 read_file、文件已变化先重读、小改优先 edit。
- 保留执行纪律（真实测试验证 / 自主分步 / error 不盲目重试）。
- 工具 description 补齐绝对路径/offset/先读约束。断言测试 `test/agent/prompt.test.ts` 6 例锁定关键引导词，防回归。

## 演进2（系统提示词分层组装，commit 见 TODO）

- L1 从单条平铺字符串拆为 `agent/system-prompt.ts` 分层：**core（角色+执行纪律，恒在）+ 可装配行为模块**
  （tool-preference / result-budget / file-gate，各自独立文本可单测、可开关）+ memory 模块 + 可选 **per-run task 附加**。
- request step 用 `assembleSystemPrompt({ memory, task: ctx.extraSystem })` 组装；`RunInput.extraSystem` 提供会话级指令注入点
  （如「只改文件不跑命令」/角色约束）。默认 `AGENT_SYSTEM_PROMPT = assemble({})`（兼容导出）。
- 行为语义不变（此前 prompt-pass 的引导逐字保留进各模块）；prompt.test 增组装用例 3（模块开关/内存/任务注入）。

## 演进3（静态/动态上下文对齐 claudecode，commit 见 TODO）

- **静态 system 前缀不漂**：会话级指令（原 task/extraSystem）**移出 system**——system = core+行为模块+memory（会话内字节稳定，prompt-cache 友好）；对齐 claudecode「运行位不进静态前缀」。
- **动态 context 块（agent/context-block.ts）**：会话指令/附注作为独立 `role:user` 块（`[context:kind]` 标记、单块 4000 字符预算、截断提示）**前置到当前 user turn 之前**，对齐 claudecode attachments 挂最近 user 停止点后的次序；纯进程内组装，不落事件日志。
  **只在首轮注入**（末条=本轮 user prompt）：tool 循环后续轮末条是 assistant/tool，重复注入会灌批 token 且把块错落到 tool result 后（被误读为新 user 指令）。`injectUserContext` 前插到「最近的 user 消息」之前（末条非 user 时回溯，不 push 末尾）。
- request step：预算压缩循环后注入（动态块不计历史预算）；`RunInput.extraSystem` 语义 = 会话指令（走动态块，非 system）。
- prompt.test：assemble 不再含 task + context-block 构造/注入/截断 3 + 集成断言（system 不含指令、块前置 user、日志无此块）。参考：claudecode 静态段 cache_control 语义 + 动态全走 user 附件。

## 演进4（动态 context 多 part：date/workspace/自动相关记忆，commit 见 TODO）

- 动态块扩展为多 part（ContextPart）：`date`（会话起点锚定，跨轮稳定在 system 外）→ `workspace`（cwd/gitStatus 快照）→
  `memory`（自动相关记忆：以当前提问为 query，经装配方注入的 MemoryLog.recallRanked 取 top-N）→ `session-instruction`（extraSystem 会话指令）。
- runner `RunInput.env`（date/cwd/gitStatus）+ `RunInput.autoRecall`（{store, limit}）；chat/run 默认接线：date 自动锚定、cwd 传入、项目记忆 store 自动召回。
- 自动记忆只命中「整句子串」仍是限制（claudecode 用 LLM side-query 挑相关记忆）——记 v1 取舍，后续可换 side-query/词元召回。

## 演进5（自动记忆会话预算/去重/重置 + context_management 决策）

- 自动相关记忆加会话治理：跨轮去重（chat 共享 memorySession：injected Set + used 计数）、会话累计上限 MAX_AUTO_MEMORY_SESSION_FACTS(20)、compaction 后重置（可再 surface，对齐 claudecode「清 transcript → 计数归零」）。
- **决策：不做 Anthropic context_management 兼容/双协议层**。理由：`context_management` 是 Anthropic Messages API 服务端缓存就地裁剪能力，OpenAI chat.completions 协议与当前 deepseek hub 端点无此服务端语义；引入兼容层既无真实端点可验（违反「不铺空壳/要真跑」）也非复用收益。其目标（上下文卫生 + 前缀稳定）由本地机制达成：结果预算（A/B 落盘 stub）+ 发送前 token 预算 summary 压缩 + 静态 system 前缀不漂 + 动态块带预算。
